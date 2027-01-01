/**
 * Afflictions: poisons, diseases and curses.
 *
 * When a creature fails its save against something with stages, it's afflicted: an effect on it holds the stage, grants
 * that stage's conditions and deals its damage. At the end of each stage's interval it saves again (players roll their
 * own) and the stage moves: −2 on a critical success, −1 on a success, +1 on a failure, +2 on a critical failure.
 * Below stage 1 it's cured; the maximum duration ends it. Onset delays the first stage. Virulent afflictions need two
 * successes in a row to go down a stage. Another failed save against the same poison raises the stage.
 */

import {
    MOD, t, esc, log, warn, setting, isActiveGM, stripTags, rawDescription, slugOf, traitsOf, parseTime, durationFor,
    conditionsIn, grantRules, damageIn, rollDamage, rollSave, note, degreeLabel, now, sectionsOf, inheritsFrom, onGM, asGM,
} from "./util.js";

/** Secret afflictions (GM option): the GM rolls the saves, damage rolls and notes go to the GM only, and the
 * effect is hidden from players (unidentified, no token icon) */
const secret = () => setting("secretAfflictions") === true;
const noteFor = (actor) => ({ actor, owners: !secret() });

/* -------------------------------------------- */
/*  Reading an affliction                       */
/* -------------------------------------------- */

/** Parse an item's affliction (stages, onset, maximum duration, save) or null */
export function parseAffliction(item, { dc = null, statistic = null } = {}) {
    const html = rawDescription(item);
    if (!/<strong>\s*Stage\s*1\s*<\/strong>/i.test(html)) return null;
    const traits = traitsOf(item);
    const stages = [];
    const re = /<strong>\s*Stage\s*(\d+)\s*<\/strong>([\s\S]*?)(?=<strong>\s*Stage\s*\d+\s*<\/strong>|<hr|<p>\s*<strong>\s*(?:Critical Success|Success|Failure|Critical Failure|Heightened)|$)/gi;
    for (const m of html.matchAll(re)) {
        const n = Number(m[1]);
        const body = m[2].replace(/<\/p>\s*<p>\s*$/i, "");
        const plain = stripTags(body);
        // the interval is the last "(…)" of the stage
        const parens = [...plain.matchAll(/\(([^()]*)\)/g)].map((p) => p[1]);
        const intervalText = parens.length ? parens[parens.length - 1] : "";
        const interval = parseTime(intervalText);
        const dice = intervalText.match(/(\d+d\d+)\s*(round|minute|hour|day|week)s?/i);
        stages[n - 1] = {
            n,
            text: plain.replace(/\s*\([^()]*\)\s*\.?\s*$/, "").trim(),
            conditions: conditionsIn(body),
            damage: damageIn(body),
            interval: interval ? interval.seconds : null,
            intervalDice: dice ? { formula: dice[1], unit: dice[2].toLowerCase() } : null,
            death: /\bdeath\b|\bdies\b|\bdead\b/i.test(plain),
        };
    }
    if (!stages.length) return null;
    // "as stage 2": the same effects; a stage without its own interval keeps the one before it
    for (let i = 0; i < stages.length; i++) {
        const s = stages[i];
        if (!s) continue;
        const same = s.text.match(/^as stage (\d+)/i);
        const base = same ? stages[Number(same[1]) - 1] : null;
        if (base) {
            if (!s.conditions.length) s.conditions = [...base.conditions];
            if (!s.damage.length) s.damage = [...base.damage];
        }
        if (!s.interval && !s.intervalDice && i > 0) {
            s.interval = stages[i - 1]?.interval ?? null;
            s.intervalDice = stages[i - 1]?.intervalDice ?? null;
        }
        // no interval written at all: save again each round, so the affliction never gets stuck
        if (!s.interval && !s.intervalDice) s.interval = 6;
    }
    const plain = stripTags(html);
    const onset = parseTime(plain.match(/\bOnset\s+([^;.]+)/i)?.[1] ?? "");
    const max = parseTime(plain.match(/\bMaximum Duration\s+([^;.]+)/i)?.[1] ?? "");
    const check = html.match(/@Check\[(fortitude|reflex|will)[^\]]*?\bdc:(\d+)/i);
    const savingLine = plain.match(/\bSaving Throw\s+(?:DC\s*(\d+)\s*)?(Fortitude|Reflex|Will)(?:\s*save)?(?:\s*DC\s*(\d+))?/i);
    const named = html.match(/<p>\s*<strong>\s*([^<]+?)\s*<\/strong>\s*\((disease|poison|curse)[^)]*\)/i);
    const kind = traits.includes("curse") || named?.[2] === "curse" ? "curse" : traits.includes("disease") || named?.[2] === "disease" ? "disease" : "poison";
    return {
        name: named?.[1] ?? item?.name ?? t("Affliction.Name"),
        slug: slugOf({ name: named?.[1] ?? item?.name ?? "affliction" }),
        kind,
        virulent: traits.includes("virulent") || /\bvirulent\b/i.test(plain.slice(0, 200)),
        traits: traits.filter((tr) => ["poison", "disease", "curse", "virulent", "incapacitation", "inhaled", "ingested", "injury", "contact"].includes(tr)),
        statistic: (check?.[1] ?? savingLine?.[2] ?? statistic ?? item?.system?.defense?.save?.statistic ?? "fortitude").toLowerCase(),
        dc: Number(check?.[2] ?? savingLine?.[1] ?? savingLine?.[3]) || dc,
        onset: onset?.seconds ?? null,
        maxDuration: max?.seconds ?? null,
        stages,
    };
}

/** For a spell like Goblin Pox: the stage a degree of success starts at ("afflicted with goblin pox at stage 2") */
export function startingStage(item, degreeKey) {
    const { sections, hasSections } = sectionsOf(rawDescription(item));
    if (!hasSections) return { failure: 1, criticalFailure: 2 }[degreeKey] ?? null;
    let text = stripTags(sections[degreeKey] ?? "");
    const from = inheritsFrom(degreeKey, sections[degreeKey] ?? "");
    if (!/afflicted/i.test(text) && from) text = stripTags(sections[from] ?? "");
    const m = text.match(/afflicted with [^.]*?\bat stage (\d+)/i);
    if (m) return Number(m[1]);
    if (/\bafflicted\b/i.test(text)) return 1;
    return null;
}

/* -------------------------------------------- */
/*  The affliction on a creature                */
/* -------------------------------------------- */

export function afflictionsOn(actor) {
    return (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.affliction);
}

function effectName(state) {
    if (state.onsetUntil) return t("Affliction.OnsetName", { name: state.name });
    return t("Affliction.StageName", { name: state.name, stage: state.stage });
}

function effectData(state, img) {
    const stage = state.onsetUntil ? null : state.stages[state.stage - 1];
    const lines = [`<p><strong>${esc(state.name)}</strong> (${esc(t(`Affliction.Kind.${state.kind}`))}${state.virulent ? `, ${esc(t("Affliction.Virulent"))}` : ""}) — ${esc(t("Affliction.SaveLine", { save: state.statistic, dc: state.dc }))}</p>`];
    for (const s of state.stages) lines.push(`<p>${s.n === state.stage && !state.onsetUntil ? "<strong>" : ""}${esc(t("Affliction.Stage", { n: s.n }))}: ${esc(s.text)}${s.n === state.stage && !state.onsetUntil ? "</strong>" : ""}</p>`);
    return {
        type: "effect",
        name: effectName(state),
        img: img || "icons/svg/poison.svg",
        system: {
            slug: `${MOD}-affliction-${state.slug}`,
            description: { value: lines.join("") },
            duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
            tokenIcon: { show: !secret() },
            unidentified: secret(),
            badge: state.onsetUntil ? null : { type: "counter", value: state.stage, max: state.stages.length },
            rules: stage ? grantRules(stage.conditions) : [],
        },
        flags: { [MOD]: { affliction: state } },
    };
}

/** Replace the affliction effect (GrantItem rules only run when an effect is created) */
async function writeState(actor, old, state, img) {
    if (old) await old.delete().catch(() => {});
    const [created] = (await actor.createEmbeddedDocuments("Item", [effectData(state, img)])) ?? [];
    return created ?? null;
}

async function intervalOf(stage) {
    if (stage.interval) return stage.interval;
    if (stage.intervalDice) {
        try {
            const roll = await new Roll(stage.intervalDice.formula).evaluate();
            const size = { round: 6, minute: 60, hour: 3600, day: 86400, week: 604800 }[stage.intervalDice.unit] ?? 6;
            return roll.total * size;
        } catch {
            return null;
        }
    }
    return null;
}

/** Enter a stage: its conditions (through the effect), its damage, and when the next save is due */
async function enterStage(token, old, state, img, { reason }) {
    const actor = token.actor;
    const stage = state.stages[state.stage - 1];
    state.onsetUntil = null;
    const wait = await intervalOf(stage);
    state.dueAt = wait ? now() + wait : null;
    state.successes = state.successes ?? 0;
    const effect = await writeState(actor, old, state, img);
    const source = state.source ? fromUuidSync(state.source) : null;
    for (const formula of stage.damage) {
        await rollDamage(formula, token, { flavor: t("Affliction.DamageFlavor", { name: esc(state.name), stage: state.stage }), origin: source, rollOptions: state.traits.map((tr) => `item:trait:${tr}`), secret: secret() });
    }
    await note(t("Affliction.Entered", { target: esc(token.name), name: esc(state.name), stage: state.stage, text: esc(stage.text), reason }), noteFor(actor));
    if (stage.death) await note(t("Affliction.Death", { target: esc(token.name), name: esc(state.name) }), { actor, owners: false });
    return effect;
}

/* -------------------------------------------- */
/*  A creature saves against an affliction      */
/* -------------------------------------------- */

/** GM: the first save against something with stages */
export async function onInitialSave({ item: given, token, degree, dc, source }) {
    let item = given;
    if (!setting("afflictions") || !isActiveGM() || !token?.actor) return null;
    // a Strike whose attack effect is the poison (Giant Centipede Venom on its jaws)
    if (item && !parseAffliction(item) && item.system?.attackEffects?.value?.length) {
        const owner = item.actor;
        const effect = (owner?.items ?? []).find?.((i) => item.system.attackEffects.value.includes(slugOf(i)) && parseAffliction(i));
        if (effect) item = effect;
    }
    const aff = parseAffliction(item, { dc });
    if (!aff) return null;
    aff.dc ||= dc;
    if (!aff.dc) {
        log("Affliction without a DC:", aff.name);
        return null;
    }
    const degreeKey = ["criticalFailure", "failure", "success", "criticalSuccess"][degree];
    const actor = token.actor;
    const existing = afflictionsOn(actor).find((e) => e.flags[MOD].affliction.slug === aff.slug);
    const start = startingStage(item, degreeKey);
    if (existing) {
        // Another exposure: a poison goes up a stage on a failure (2 on a critical failure); diseases and curses don't stack
        const state = foundry.utils.deepClone(existing.flags[MOD].affliction);
        if (aff.kind !== "poison" || !start) return existing.id;
        if (state.onsetUntil) return existing.id;
        state.stage = Math.min(state.stages.length, state.stage + (degreeKey === "criticalFailure" ? 2 : 1));
        const created = await enterStage(token, existing, state, item?.img, { reason: t("Affliction.Again") });
        return created?.id ?? null;
    }
    if (!start) return null;
    const state = {
        ...aff,
        itemUuid: item?.uuid ?? null,
        level: Number(item?.level ?? item?.system?.level?.value) || null,
        source: source?.uuid ?? null,
        token: token.uuid,
        stage: Math.min(start, aff.stages.length),
        startedAt: now(),
        endsAt: aff.maxDuration ? now() + (aff.onset ?? 0) + aff.maxDuration : null,
        successes: 0,
        onsetUntil: null,
        dueAt: null,
    };
    if (aff.onset) {
        state.onsetUntil = now() + aff.onset;
        const created = await writeState(actor, null, state, item?.img);
        await note(t("Affliction.Onset", { target: esc(token.name), name: esc(aff.name), stage: state.stage }), noteFor(actor));
        return created?.id ?? null;
    }
    const created = await enterStage(token, null, state, item?.img, { reason: t("Affliction.Failed", { result: degreeLabel(degree) }) });
    return created?.id ?? null;
}

/** GM: check every affliction on a creature (at the end of its turn, or when time passes outside combat) */
export async function tick(token) {
    if (!setting("afflictions") || !isActiveGM() || !token?.actor) return;
    for (const effect of afflictionsOn(token.actor)) {
        const state = foundry.utils.deepClone(effect.flags[MOD].affliction);
        const img = effect.img;
        const t0 = now();
        if (state.endsAt && t0 >= state.endsAt) {
            await effect.delete().catch(() => {});
            await note(t("Affliction.Expired", { target: esc(token.name), name: esc(state.name) }), noteFor(token.actor));
            continue;
        }
        if (state.onsetUntil) {
            if (t0 >= state.onsetUntil) await enterStage(token, effect, state, img, { reason: t("Affliction.OnsetOver") });
            continue;
        }
        if (!state.dueAt || t0 < state.dueAt) continue;
        state.dueAt = null;
        await effect.update({ [`flags.${MOD}.affliction.dueAt`]: null }).catch(() => {});
        const degree = await rollSave(token, { statistic: state.statistic, dc: state.dc, label: t("Affliction.SaveLabel", { name: state.name, stage: state.stage }), traits: state.traits, secret: secret() });
        if (degree === null) {
            // nobody rolled: try again next time
            await effect.update({ [`flags.${MOD}.affliction.dueAt`]: t0 }).catch(() => {});
            continue;
        }
        await applySaveResult(token, effect, state, img, degree);
    }
}

async function applySaveResult(token, effect, state, img, degree) {
    let change = { 3: -2, 2: -1, 1: +1, 0: +2 }[degree];
    if (state.virulent) {
        if (degree === 2) {
            state.successes = (state.successes ?? 0) + 1;
            change = state.successes >= 2 ? -1 : 0;
            if (change) state.successes = 0;
        } else if (degree === 3) {
            change = -1;
            state.successes = 0;
        } else state.successes = 0;
    }
    const next = state.stage + change;
    const result = degreeLabel(degree);
    if (next < 1) {
        await effect.delete().catch(() => {});
        await note(t("Affliction.Cured", { target: esc(token.name), name: esc(state.name), result }), noteFor(token.actor));
        return;
    }
    if (change === 0) {
        // virulent: the first success holds the stage
        const stage = state.stages[state.stage - 1];
        const wait = await intervalOf(stage);
        state.dueAt = wait ? now() + wait : null;
        await effect.update({ [`flags.${MOD}.affliction`]: state }).catch(() => {});
        await note(t("Affliction.Held", { target: esc(token.name), name: esc(state.name), result }), noteFor(token.actor));
        return;
    }
    state.stage = Math.min(state.stages.length, next);
    await enterStage(token, effect, state, img, { reason: t("Affliction.Saved", { result }) });
}

/** GM-side entry for other files */
onGM("afflictionTick", async ({ token }) => {
    const doc = await fromUuid(token);
    if (doc) await tick(doc);
    return true;
});

/* -------------------------------------------- */
/*  For other modules (Cleanse Affliction…)     */
/* -------------------------------------------- */

/** The level of an affliction (its item's level), for counteracting it */
export function levelOf(effect) {
    const state = effect?.flags?.[MOD]?.affliction;
    if (!state) return null;
    if (typeof state.level === "number") return state.level;
    const item = state.itemUuid ? fromUuidSync(state.itemUuid) : null;
    return Number(item?.level ?? item?.system?.level?.value) || null;
}

/** GM: lower an affliction one stage (cured below stage 1); `mark` is remembered on it (e.g. "cleansed") */
export async function reduceStage(token, effect, { reason = "", mark = null } = {}) {
    const state = foundry.utils.deepClone(effect?.flags?.[MOD]?.affliction ?? null);
    if (!state || !token?.actor) return false;
    if (mark) state[mark] = true;
    // in its onset, or already at stage 1: nothing to lower (the mark is still kept)
    if (state.onsetUntil || state.stage <= 1) {
        await effect.update({ [`flags.${MOD}.affliction`]: state }).catch(() => {});
        return false;
    }
    state.stage -= 1;
    await enterStage(token, effect, state, effect.img, { reason });
    return true;
}

/** GM: end an affliction */
export async function cure(token, effect, { reason = "" } = {}) {
    const state = effect?.flags?.[MOD]?.affliction;
    if (!state) return false;
    await effect.delete().catch(() => {});
    await note(t("Affliction.CuredBy", { target: esc(token?.name ?? ""), name: esc(state.name), reason }), noteFor(token?.actor ?? null));
    return true;
}
