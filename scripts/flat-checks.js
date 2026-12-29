/**
 * Concealed and hidden targets. "When you target a creature that's concealed from you, you must attempt a DC 5 flat
 * check before you roll to determine your effect" (DC 11 for hidden). Area effects don't need one.
 *
 * - Attacks (Strikes, spell attacks, blasts) and targeted skill actions (Trip, Demoralize…): the flat check is rolled
 *   as the roll is posted, and a failed one turns the result into a miss, written on the card.
 * - Targeted spells without an attack: each concealed or hidden target gets its own flat check; a target that fails
 *   it is taken off the spell's targets, so it isn't asked for a save and takes no damage.
 *
 * DC: the target's concealed (5), hidden, undetected or invisible (11) condition, or the attacker's dazzled (5) or
 * blinded (11), whichever is highest. Blind-Fight: no check for concealed, DC 5 for hidden (and for undetected
 * creatures of your level or lower). Steps aside when PF2e Flat Check or PF2e Perception is on.
 */

import { MOD, setting, t, warn, esc, hasFeat, DEGREES } from "./util.js";

const OTHER_MODULES = ["pf2-flat-check", "pf2e-flat-check", "pf2e-perception"];
const on = () => setting("enabled") !== false && setting("flatChecks") !== false && !OTHER_MODULES.some((id) => game.modules.get(id)?.active);

/** Recent failed flat checks: a reroll of the same attack (Hero Point) doesn't get a new flat check */
const recentFails = new Map();
/** Targets taken off a spell, so its later cards (damage) leave them out too */
const spellFails = new Map();

function uuidActor(uuid) {
    try {
        const doc = uuid ? fromUuidSync(uuid) : null;
        return doc?.actor ?? (doc?.documentName === "Actor" ? doc : null);
    } catch {
        return null;
    }
}

/** The flat check's DC for this attacker targeting this creature (0: none) */
export function flatCheckFor(attacker, target) {
    if (!attacker || !target || attacker === target) return { dc: 0, reason: null };
    let dc = 0;
    let reason = null;
    const raise = (value, why) => {
        if (value > dc) {
            dc = value;
            reason = why;
        }
    };
    const has = (actor, slug) => !!actor?.hasCondition?.(slug);
    if (has(target, "concealed")) raise(5, "concealed");
    if (has(attacker, "dazzled")) raise(5, "dazzled");
    for (const slug of ["hidden", "undetected", "invisible"]) if (has(target, slug)) raise(11, slug);
    if (has(attacker, "blinded")) raise(11, "blinded");
    if (dc && hasFeat(attacker, "blind-fight")) {
        if (dc === 5) return { dc: 0, reason: null };
        const higher = Number(target.level ?? 0) > Number(attacker.level ?? 0);
        if (reason === "hidden" || reason === "blinded" || !higher) dc = 5;
    }
    return { dc, reason };
}

/** A d20 rolled right now (the message is still being made, so this can't wait) */
function rollD20() {
    try {
        const roll = new Roll("1d20");
        roll.evaluateSync({ strict: true });
        return { value: roll.total, roll };
    } catch {
        const value = Math.max(1, Math.ceil((CONFIG.Dice?.randomUniform?.() ?? Math.random()) * 20));
        return { value, roll: null };
    }
}

function line(check) {
    const why = t(`Flat.Reason.${check.reason}`);
    return `<div class="nga-flat ${check.passed ? "pass" : "fail"}"><i class="fa-solid fa-eye-slash"></i> ${esc(
        t(check.passed ? "Flat.Passed" : "Flat.Failed", { dc: check.dc, value: check.value, why, target: check.targetName ?? "" }),
    )}</div>`;
}

function actionOf(options) {
    return options.map((o) => o.match(/^action:([a-z0-9-]+)$/)).find((m) => m && m[1] !== "cost")?.[1] ?? null;
}

/** The roller's client, while the card is being made */
export function onPreCreate(message, userId) {
    if (userId !== game.user.id || !on()) return;
    const ctx = message.flags?.pf2e?.context ?? null;
    try {
        if (selfChecks(message, ctx)) return;
        if (ctx?.type === "attack-roll" || (ctx?.type === "skill-check" && actionOf(ctx.options ?? []))) checkTargetedRoll(message, ctx);
        else spellTargets(message, ctx);
    } catch (err) {
        warn("Flat check", err);
    }
}

const IGNORES_CONCEALED = ["incredible-aim", "incredible-ricochet", "ignore-concealed", "ignores-concealed", "ignore-concealment"];

function checkTargetedRoll(message, ctx) {
    const targetUuid = ctx.target?.token ?? null;
    const target = uuidActor(targetUuid) ?? uuidActor(ctx.target?.actor);
    const attacker = message.actor;
    if (!target || !attacker) return;
    const key = `${attacker.uuid}|${targetUuid ?? target.uuid}`;
    if (ctx.isReroll) {
        const prev = recentFails.get(key);
        if (prev && Date.now() - prev.at < 120_000) markFailed(message, ctx, { ...prev.check, again: true });
        return;
    }
    let { dc, reason } = flatCheckFor(attacker, target);
    // Abilities that ignore the target's concealment (Incredible Aim, Incredible Ricochet…) skip a concealed check
    if (reason === "concealed" && (ctx.options ?? []).some((o) => IGNORES_CONCEALED.includes(o))) dc = 0;
    if (!dc) return;
    const { value, roll } = rollD20();
    const check = { dc, reason, value, passed: value >= dc, targetName: message.target?.token?.name ?? target.name };
    if (check.passed) {
        recentFails.delete(key);
        message.updateSource({ [`flags.${MOD}.flatCheck`]: { ...check, roll: roll?.toJSON?.() ?? null }, flavor: `${message.flavor ?? ""}${line(check)}` });
        return;
    }
    recentFails.set(key, { at: Date.now(), check });
    markFailed(message, ctx, { ...check, roll: roll?.toJSON?.() ?? null });
}

/**
 * Your own conditions: casting while stupefied (DC 5 + its value), an auditory spell while deafened (DC 5; every spell
 * but subtle ones with "All spells are auditory"), a manipulate action or spell while grabbed (DC 5). A failure loses
 * the spell or action: nothing it does is applied. Returns true when it was lost.
 */
function selfChecks(message, ctx) {
    if (setting("selfFlatChecks") === false) return false;
    const actor = message.actor;
    if (!actor?.hasCondition) return false;
    const spell = spellOfMessage(message);
    const origin = message.flags?.pf2e?.origin ?? {};
    const isCast = !!spell && (ctx?.type === "spell-cast" || (!ctx && !(message.rolls?.length > 0) && (origin.rollOptions ?? []).includes("origin:action:slug:cast-a-spell")));
    const item = isCast ? spell : message.item;
    const isAction = !isCast && item && ["action", "feat"].includes(item.type) && (!ctx || ctx.type === "self-effect");
    if (!isCast && !isAction) return false;
    const traits = new Set(item.system?.traits?.value ?? []);
    const checks = [];
    const stupefied = actor.itemTypes?.condition?.find((c) => c.slug === "stupefied")?.value ?? actor.itemTypes?.condition?.find((c) => c.slug === "stupefied")?._source?.system?.value?.value;
    if (isCast && stupefied) checks.push({ dc: 5 + Number(stupefied), reason: "stupefied" });
    const auditory = traits.has("auditory") || (isCast && setting("allSpellsAuditory") && !traits.has("subtle"));
    if (isCast && auditory && actor.hasCondition("deafened")) checks.push({ dc: 5, reason: "deafened" });
    if (traits.has("manipulate") && actor.hasCondition("grabbed")) checks.push({ dc: 5, reason: "grabbed" });
    if (traits.has("concentrate") && (actor.itemTypes?.effect ?? []).some((e) => /synesthesia/i.test(e.slug ?? e.name ?? ""))) checks.push({ dc: 5, reason: "synesthesia" });
    if (!checks.length) return false;
    const lines = [];
    let lost = null;
    for (const c of checks) {
        const { value } = rollD20();
        const check = { ...c, value, passed: value >= c.dc, targetName: message.token?.name ?? actor.name };
        lines.push(`<div class="nga-flat ${check.passed ? "pass" : "fail"}"><i class="fa-solid fa-dice-d20"></i> ${esc(t(check.passed ? "Flat.SelfPassed" : "Flat.SelfFailed", { dc: check.dc, value: check.value, why: t(`Flat.Reason.${c.reason}`), name: check.targetName }))}</div>`);
        if (!check.passed && !lost) lost = check;
    }
    const changes = { flavor: `${message.flavor ?? ""}${lines.join("")}` };
    if (lost) {
        const targets = [...(game.user.targets ?? [])].map((tk) => tk.document?.uuid).filter(Boolean);
        changes[`flags.${MOD}.lost`] = true;
        changes[`flags.${MOD}.flatCheck`] = { ...lost, passed: false, self: true };
        changes[`flags.${MOD}.flatFailed`] = targets;
        if (spell) spellFails.set(`${actor.uuid}|${spell.uuid ?? spell.id}`, { at: Date.now(), failed: targets });
    }
    message.updateSource(changes);
    return !!lost;
}

/** A failed flat check: the roll misses (an action has no effect) */
function markFailed(message, ctx, check) {
    const changes = { [`flags.${MOD}.flatCheck`]: { ...check, passed: false }, flavor: `${message.flavor ?? ""}${line({ ...check, passed: false })}` };
    const degree = DEGREES.indexOf(ctx.outcome ?? "");
    if (degree >= 2) {
        changes["flags.pf2e.context.outcome"] = "failure";
        changes["flags.pf2e.context.unadjustedOutcome"] = ctx.outcome;
        const rolls = (message.rolls ?? []).map((r, i) => {
            const json = r.toJSON?.() ?? r;
            if (i === 0) json.options = { ...(json.options ?? {}), degreeOfSuccess: 1 };
            return json;
        });
        if (rolls.length) changes.rolls = rolls;
    }
    message.updateSource(changes);
}

function spellOfMessage(message) {
    const item = message.item;
    if (item?.type === "spell") return item;
    if (item?.type === "consumable") return item.embeddedSpell ?? null;
    return null;
}

function isTargetedSpell(spell) {
    if (!spell) return false;
    if (spell.system?.area?.value || spell.system?.area?.type) return false;
    if (spell.system?.defense?.passive?.statistic === "ac") return false; // the attack roll gets the flat check
    return !!String(spell.system?.target?.value ?? "").trim();
}

/** A spell's cards: on the cast, each concealed or hidden target rolls; later cards of the same spell leave out who failed */
function spellTargets(message, ctx) {
    const spell = spellOfMessage(message);
    if (!spell) return;
    const caster = message.actor;
    const key = `${caster?.uuid}|${spell.uuid ?? spell.id}`;
    const origin = message.flags?.pf2e?.origin ?? {};
    const isCast = ctx?.type === "spell-cast" || (!ctx && !(message.rolls?.length > 0) && (origin.rollOptions ?? []).includes("origin:action:slug:cast-a-spell"));
    if (!isCast) {
        const prev = spellFails.get(key);
        if (prev && Date.now() - prev.at < 300_000) message.updateSource({ [`flags.${MOD}.flatFailed`]: prev.failed });
        return;
    }
    spellFails.delete(key);
    if (!isTargetedSpell(spell) || !caster) return;
    const recorded = message.flags?.[MOD]?.targets;
    const uuids = Array.isArray(recorded) ? recorded : [...(game.user.targets ?? [])].map((tk) => tk.document?.uuid).filter(Boolean);
    const failed = [];
    const lines = [];
    for (const uuid of uuids) {
        let tok = null;
        try {
            tok = fromUuidSync(uuid);
        } catch {
            tok = null;
        }
        if (!tok?.actor || tok.actor === caster) continue;
        const { dc, reason } = flatCheckFor(caster, tok.actor);
        if (!dc) continue;
        const { value } = rollD20();
        const check = { dc, reason, value, passed: value >= dc, targetName: tok.name };
        lines.push(line(check));
        if (!check.passed) failed.push(uuid);
    }
    if (!lines.length) return;
    const changes = { flavor: `${message.flavor ?? ""}${lines.join("")}` };
    if (failed.length) {
        changes[`flags.${MOD}.flatFailed`] = failed;
        if (Array.isArray(recorded)) changes[`flags.${MOD}.targets`] = recorded.filter((u) => !failed.includes(u));
        const th = message.flags?.["pf2e-toolbelt"]?.targetHelper?.targets;
        if (Array.isArray(th)) changes["flags.pf2e-toolbelt.targetHelper.targets"] = th.filter((u) => !failed.includes(u));
        spellFails.set(key, { at: Date.now(), failed });
    }
    message.updateSource(changes);
}

/** The roller's client, once the card is there: show the flat check's die (Dice So Nice) */
export function onCreateMine(message) {
    const data = message.flags?.[MOD]?.flatCheck?.roll;
    if (!data || !game.dice3d?.showForRoll) return;
    try {
        game.dice3d.showForRoll(Roll.fromData(data), game.user, true);
    } catch {
        /* just cosmetic */
    }
}

/** Tokens a card's targets leave out (failed flat checks), for the target lists of the other Nuroch modules */
export function failedOn(...messages) {
    return new Set(messages.flatMap((m) => m?.flags?.[MOD]?.flatFailed ?? []));
}
