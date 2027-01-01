/**
 * Monster auras with a save: Frightful Presence, stenches, despair and the like. When a creature enters the aura, or
 * starts or ends its turn in it (whichever the text says), it saves: players are asked, NPCs are rolled. The result's
 * text is applied, and "temporarily immune" is recorded so it isn't asked again until that runs out.
 *
 * By default only the aura owner's enemies are affected (a setting makes it every creature, as written).
 */

import { MOD, DEGREES, setting, t, warn, isActiveGM, traitsOf, rollSave, tokenOf, slugOf } from "./util.js";
import * as Outcomes from "./outcomes.js";
import * as Immunity from "./immunity.js";
import * as Results from "./results.js";

const on = () => setting("enabled") !== false && setting("monsterAuras") !== false;

/** Who was inside each aura: auraKey → Set of token ids */
const inside = new Map();
/** Once per trigger per round: key → true */
const asked = new Set();

/** An aura item's save and timing, or null */
export function auraOf(item) {
    if (!item || !traitsOf(item).includes("aura") || item.type === "spell") return null;
    const html = Results.expandText(item.system?.description?.value ?? "");
    const check = html.match(/@Check\[([a-z]+)\|([^\]]*)\]/i);
    if (!check) return null;
    const dc = Number(check[2].match(/\bdc:(\d+)/)?.[1]) || null;
    const plain = Results.plainOf(html).toLowerCase();
    const radius = Number((item.system?.rules ?? []).find((r) => r.key === "Aura")?.radius) || Number(plain.match(/^\s*(\d+) feet\b/)?.[1]) || Number(plain.match(/\b(\d+)-foot (?:aura|emanation)/)?.[1]) || null;
    if (!radius) return null;
    const when = {
        enter: /\benters?\b|\bentering\b|\bmoves? into\b/.test(plain),
        start: /\b(?:starts?|starting|begins?|beginning) (?:its|their) turn\b/.test(plain),
        end: /\b(?:ends?|ending) (?:its|their) turn\b/.test(plain),
    };
    if (!when.enter && !when.start && !when.end) when.enter = true;
    return { statistic: check[1].toLowerCase(), dc, radius, when, traits: traitsOf(item) };
}

/** Distance in feet between two tokens (edge to edge, as the system measures it) */
function distance(a, b) {
    try {
        if (a.object?.distanceTo && b.object) return a.object.distanceTo(b.object);
    } catch {
        /* fall back */
    }
    const size = canvas?.grid?.size ?? 100;
    const per = canvas?.scene?.grid?.distance ?? 5;
    const dx = Math.max(0, Math.abs(a.x - b.x) - ((Math.max(a.width, b.width) - 1) * size));
    const dy = Math.max(0, Math.abs(a.y - b.y) - ((Math.max(a.height, b.height) - 1) * size));
    return Math.round(Math.max(dx, dy) / size) * per;
}

function enemies(a, b) {
    if (a.actor?.isAllyOf && b.actor) return !a.actor.isAllyOf(b.actor) && a.actor !== b.actor;
    return a.disposition !== b.disposition;
}

/**
 * A spell's aura kept on its caster: an effect flagged with the save and what it gives.
 * - Bane, Malediction: `effectUuid`, an effect for a failed save; only the caster's enemies.
 * - Repulsion: `outcomes`, an effect for each degree ({ name, text, move }); every creature (`who: "all"`). Each
 *   creature's result is kept for the casting (`results`: token id → degree).
 * Options for `outcomes` auras:
 * - `who`: "enemies" (default), "allies" or "all".
 * - `noSave`: no save; everyone it affects gets `outcomes.failure` while inside (Destructive Aura, Divine Aura).
 *   `self`: the caster gets it too.
 * - `onTurnStart`: a creature starting its turn inside saves then, if it hasn't yet (Overflowing Sorrow).
 * - `repeat`: a new save each time (at most once a round), and a timed effect that doesn't end on leaving
 *   (Nymph's Grace).
 * - `outcomesUndead`: different effects for undead creatures (Reaper's Lantern).
 * An outcome can carry rule elements (`rules`) and a `duration`.
 */
export function spellAuraOf(effect) {
    const data = effect?.type === "effect" ? effect.flags?.[MOD]?.spellAura : null;
    if (!data?.radius || (!data.effectUuid && !data.outcomes)) return null;
    if (!data.noSave && !data.dc) return null;
    return { statistic: data.statistic ?? "will", dc: data.dc, radius: data.radius, when: { enter: true, start: !!(data.onTurnStart || data.repeat), end: false }, traits: data.traits ?? [], spell: data };
}

const isUndead = (actor) => (actor?.modeOfBeing ?? null) === "undead" || !!actor?.traits?.has?.("undead") || (actor?.system?.traits?.value ?? []).includes("undead");
/** The outcome for a creature and a degree (undead can have their own) */
function outcomeFor(data, actor, key) {
    const map = data.outcomesUndead && isUndead(actor) ? data.outcomesUndead : data.outcomes;
    return map?.[key] ?? null;
}

/** Every aura with a save on a scene: [{ token, item, aura }] */
function aurasOn(scene) {
    const out = [];
    for (const token of scene?.tokens ?? []) {
        if (!token.actor || token.hidden) continue;
        for (const item of token.actor.itemTypes?.action ?? []) {
            const aura = auraOf(item);
            if (aura) out.push({ token, item, aura });
        }
        for (const item of token.actor.itemTypes?.effect ?? []) {
            const aura = spellAuraOf(item);
            if (aura) out.push({ token, item, aura });
        }
    }
    return out;
}

/** The spell's effect on a creature from this caster's aura */
function spellAuraEffects(actor, entry) {
    if (entry.aura.spell.outcomes) return (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.fromAura === entry.item.uuid);
    const want = entry.aura.spell.effectUuid;
    const caster = entry.token.actor?.uuid;
    return (actor?.itemTypes?.effect ?? []).filter((e) => {
        const source = e.sourceId ?? e._stats?.compendiumSource ?? e.flags?.core?.sourceId ?? "";
        const sameSpell = source === want || e.flags?.[MOD]?.fromAura === entry.item.uuid || e.name === entry.aura.spell.effectName;
        const from = e.origin?.uuid ?? e.system?.context?.origin?.actor ?? e.flags?.[MOD]?.auraCaster ?? null;
        return sameSpell && (!from || from === caster || e.flags?.[MOD]?.auraCaster === caster);
    });
}

async function giveSpellAuraEffect(entry, target) {
    if (spellAuraEffects(target.actor, entry).length) return;
    const source = await fromUuid(entry.aura.spell.effectUuid).catch(() => null);
    if (!source) return;
    const data = source.toObject();
    delete data._id;
    data.flags = { ...(data.flags ?? {}), [MOD]: { fromAura: entry.item.uuid, auraCaster: entry.token.actor.uuid } };
    data.system.context = { origin: { actor: entry.token.actor.uuid, token: entry.token.uuid, item: entry.aura.spell.spellUuid ?? null, spellcasting: null, rollOptions: [] }, target: null, roll: null };
    data.system.duration = { value: -1, unit: "unlimited", expiry: null, sustained: false };
    await target.actor.createEmbeddedDocuments("Item", [data]);
}

/** GM: a creature came into a spell aura: affected before → the effect again; saved → nothing; else it saves */
async function spellAuraEnter(entry, target) {
    const data = entry.aura.spell;
    if (data.outcomes && data.noSave) return giveOutcome(entry, target, 1);
    if (data.outcomes && data.repeat) {
        // a new save each time, once a round at most
        const round = game.combat?.started ? `${game.combat.id}:${game.combat.round}` : `t${Math.floor((game.time?.worldTime ?? 0) / 6)}`;
        const key = `${entry.item.uuid}|${target.id}|${round}`;
        if (asked.has(key)) return;
        asked.add(key);
        const degree = await rollSave(target, { statistic: entry.aura.statistic, dc: entry.aura.dc, label: data.name ?? entry.item.name, traits: entry.aura.traits });
        if (degree === null) return;
        return giveOutcome(entry, target, degree);
    }
    if (data.outcomes) {
        const known = data.results?.[target.id];
        if (typeof known === "number") return giveOutcome(entry, target, known);
        const degree = await rollSave(target, { statistic: entry.aura.statistic, dc: entry.aura.dc, label: data.name ?? entry.item.name, traits: entry.aura.traits });
        if (degree === null) return;
        return recordResult(entry.item, target, degree);
    }
    const affected = new Set(data.affected ?? []);
    const saved = new Set(data.saved ?? []);
    if (affected.has(target.id)) return giveSpellAuraEffect(entry, target);
    if (saved.has(target.id) || spellAuraEffects(target.actor, entry).length) return;
    const degree = await rollSave(target, { statistic: entry.aura.statistic, dc: entry.aura.dc, label: data.name ?? entry.item.name, traits: entry.aura.traits });
    if (degree === null) return;
    if (degree <= 1) {
        affected.add(target.id);
        await giveSpellAuraEffect(entry, target);
    } else saved.add(target.id);
    await entry.item.update({ [`flags.${MOD}.spellAura.affected`]: [...affected], [`flags.${MOD}.spellAura.saved`]: [...saved] }).catch(() => null);
}

/** GM: a creature left a spell aura: its effect ends while it's out (it's remembered as affected) */
async function spellAuraLeave(entry, target) {
    const effects = spellAuraEffects(target.actor, entry);
    if (!effects.length) return;
    if (entry.aura.spell.outcomes) {
        // timed results (Nymph's Grace's confusion) run their course
        const going = effects.filter((e) => !e.flags?.[MOD]?.auraTimed);
        if (going.length) await target.actor.deleteEmbeddedDocuments("Item", going.map((e) => e.id)).catch(() => null);
        return;
    }
    const affected = new Set(entry.aura.spell.affected ?? []);
    affected.add(target.id);
    await entry.item.update({ [`flags.${MOD}.spellAura.affected`]: [...affected] }).catch(() => null);
    await target.actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id)).catch(() => null);
}

/** GM: the caster Sustained the spell: the aura grows 10 feet and enemies inside that weren't affected save again */
export async function growSpellAura(effect, by = 10) {
    const data = effect?.flags?.[MOD]?.spellAura;
    if (!data) return;
    await effect.update({ [`flags.${MOD}.spellAura.radius`]: (data.radius ?? 10) + by, [`flags.${MOD}.spellAura.saved`]: [] });
    const token = tokenOf(effect.actor);
    if (!token) return;
    const entry = { token, item: effect, aura: spellAuraOf(effect) };
    const now = new Set();
    for (const target of token.parent?.tokens ?? []) {
        if (!affects(token, target, entry.aura.spell)) continue;
        if (distance(token, target) > entry.aura.radius) continue;
        now.add(target.id);
        if (!spellAuraEffects(target.actor, entry).length) await spellAuraEnter(entry, target).catch((err) => warn("Aura", err));
    }
    inside.set(`${token.id}|${effect.id}`, now);
}

function affects(source, target, spell = false, item = null) {
    if (!target?.actor || target.actor === source.actor || target.hidden) return false;
    if (spell) return spell?.who === "all" ? true : spell?.who === "allies" ? !enemies(source, target) : enemies(source, target);
    if ((target.actor.system?.attributes?.hp?.value ?? 1) <= 0 && target.actor.type !== "hazard") return false;
    const mode = setting("auraTargets");
    if (mode === "all") return true;
    if (mode === "text" && item) {
        // As the ability says: "enemies" (or "foes") means enemies; otherwise every creature in the aura
        const text = String(item.system?.description?.value ?? "").replace(/<[^>]+>/g, " ");
        return /\b(?:enem(?:y|ies)|foes?|hostile creatures?)\b/i.test(text) ? enemies(source, target) : true;
    }
    return enemies(source, target);
}

/** GM: one creature's save against one aura */
async function trigger({ token, item, aura }, target, why) {
    const round = game.combat?.started ? `${game.combat.id}:${game.combat.round}` : `t${Math.floor((game.time?.worldTime ?? 0) / 6)}`;
    const key = `${item.uuid}|${target.id}|${round}|${why}`;
    if (asked.has(key)) return;
    asked.add(key);
    if (asked.size > 2000) asked.delete(asked.values().next().value);
    if (Immunity.immuneTo(target.actor, slugOf(item), token.actor.uuid)) return;
    const dc = aura.dc ?? token.actor?.system?.attributes?.classDC?.value ?? null;
    if (!dc) return;
    const degree = await rollSave(target, { statistic: aura.statistic, dc, label: item.name, traits: aura.traits });
    if (degree === null) return;
    await Outcomes.handleResult({ item, token: target, degree, dc, source: token.actor, messageId: `aura:${key}` });
}

/** GM: a token moved: creatures that came into an aura (or an aura that came onto them) save */
export async function onTokenMoved(doc, changes) {
    if (!on() || !isActiveGM() || !("x" in changes || "y" in changes)) return;
    const scene = doc.parent;
    for (const entry of aurasOn(scene)) {
        if (!entry.aura.when.enter) continue;
        const key = `${entry.token.id}|${entry.item.id}`;
        const before = inside.get(key) ?? new Set();
        const now = new Set();
        for (const target of scene.tokens) {
            if (!affects(entry.token, target, entry.aura.spell ?? false, entry.item)) continue;
            if (distance(entry.token, target) <= entry.aura.radius) now.add(target.id);
        }
        inside.set(key, now);
        if (entry.aura.spell) {
            for (const id of before) if (!now.has(id) && (doc.id === id || doc.id === entry.token.id)) await spellAuraLeave(entry, scene.tokens.get(id)).catch((err) => warn("Aura", err));
            for (const id of now) if (!before.has(id) && (doc.id === id || doc.id === entry.token.id)) await spellAuraEnter(entry, scene.tokens.get(id)).catch((err) => warn("Aura", err));
            continue;
        }
        for (const id of now) {
            if (before.has(id)) continue;
            // the moved token entered, or the aura's owner moved onto someone
            if (doc.id !== id && doc.id !== entry.token.id) continue;
            await trigger(entry, scene.tokens.get(id), "enter").catch((err) => warn("Aura", err));
        }
    }
}

/** GM: the start or end of a creature's turn inside an aura */
export async function onTurn(combatant, which) {
    if (!on() || !isActiveGM()) return;
    const target = combatant?.token ?? tokenOf(combatant?.actor);
    if (!target?.actor) return;
    for (const entry of aurasOn(target.parent)) {
        if (entry.aura.spell) {
            // a spell aura that also asks at the start of a turn (Overflowing Sorrow, Nymph's Grace)
            const data = entry.aura.spell;
            if (which !== "start" || !entry.aura.when.start || !affects(entry.token, target, data)) continue;
            if (distance(entry.token, target) > entry.aura.radius) continue;
            if (!data.repeat && typeof data.results?.[target.id] === "number") continue;
            await spellAuraEnter(entry, target).catch((err) => warn("Aura", err));
            continue;
        }
        if (!entry.aura.when[which] || !affects(entry.token, target, false, entry.item)) continue;
        if (distance(entry.token, target) > entry.aura.radius) continue;
        await trigger(entry, target, which).catch((err) => warn("Aura", err));
    }
}

/** GM: who starts inside each aura when a scene loads (entering is only counted from outside) */
export function seed(scene) {
    if (!scene) return;
    for (const entry of aurasOn(scene)) {
        const now = new Set();
        for (const target of scene.tokens) if (affects(entry.token, target, entry.aura.spell ?? false, entry.item) && distance(entry.token, target) <= entry.aura.radius) now.add(target.id);
        inside.set(`${entry.token.id}|${entry.item.id}`, now);
    }
}

/** GM: start a spell aura on its caster; who's inside now is counted as inside (the cast's own saves cover them) */
export async function startSpellAura(caster, data) {
    const token = tokenOf(caster);
    const effectData = {
        type: "effect", name: data.name, img: data.img ?? "icons/svg/aura.svg",
        system: { tokenIcon: { show: false }, rules: data.ring ? [{ key: "Aura", slug: `nga-${String(data.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, radius: data.radius, traits: data.traits ?? [], effects: [] }] : [], duration: data.duration ?? { value: 1, unit: "minutes", expiry: "turn-start", sustained: false }, slug: `nga-aura-${String(data.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}` },
        flags: { [MOD]: { spellAura: { statistic: "will", affected: [], saved: [], results: {}, ...data } } },
    };
    const old = (caster.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.spellAura?.spellUuid && e.flags[MOD].spellAura.spellUuid === data.spellUuid);
    if (old.length) await caster.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    const [made] = await caster.createEmbeddedDocuments("Item", [effectData]);
    if (made && token) {
        const now = new Set();
        for (const target of token.parent?.tokens ?? []) if (affects(token, target, { who: data.who }) && distance(token, target) <= data.radius) now.add(target.id);
        inside.set(`${token.id}|${made.id}`, now);
        // no save: everyone inside has it now (and the caster, when it says so)
        if (data.noSave && data.outcomes) {
            const entry = { token, item: made, aura: spellAuraOf(made) };
            for (const id of now) await giveOutcome(entry, token.parent.tokens.get(id), 1).catch((err) => warn("Aura", err));
            if (data.self) await giveOutcome(entry, token, 1).catch((err) => warn("Aura", err));
        }
    }
    // results that came in before the aura started (an NPC's save rolled straight away)
    const pendingKey = `${caster.uuid}|${String(data.name ?? "").toLowerCase()}`;
    const waiting = pendingResults.get(pendingKey);
    if (made && waiting) {
        pendingResults.delete(pendingKey);
        for (const [tokenUuid, degree] of waiting) {
            const target = await fromUuid(tokenUuid).catch(() => null);
            if (target) await recordResult(made, target, degree).catch((err) => warn("Aura", err));
        }
    }
    return made ?? null;
}

/* -------------------------------------------- */
/*  Spell auras with a result per creature      */
/* -------------------------------------------- */

const pendingResults = new Map();

/** The spell aura effect a caster has for a spell (by its uuid or name), or null */
export function spellAuraFor(caster, spell) {
    const uuid = spell?.uuid ?? spell?.sourceId ?? null;
    return (caster?.itemTypes?.effect ?? []).find((e) => {
        const data = e.flags?.[MOD]?.spellAura;
        return data && ((uuid && data.spellUuid === uuid) || data.name === spell?.name);
    }) ?? null;
}

/** GM: the effect a creature gets for its result (replacing an earlier one from the same aura) */
async function giveOutcome(entry, target, degree) {
    const data = entry.aura.spell;
    const key = DEGREES[degree];
    const old = spellAuraEffects(target.actor, entry);
    const spec = outcomeFor(data, target.actor, key);
    if (old.length && old.every((e) => e.flags[MOD].auraOutcome === key) && !spec?.duration) return;
    if (old.length) await target.actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id)).catch(() => null);
    if (!spec) return;
    const caster = entry.token;
    await target.actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: spec.name,
        img: data.img ?? "icons/svg/aura.svg",
        system: {
            slug: `nga-aura-outcome-${key}`,
            description: { value: `<p>${spec.text ?? ""}</p>` },
            tokenIcon: { show: true },
            duration: spec.duration ?? { value: -1, unit: "unlimited", expiry: null, sustained: false },
            rules: spec.rules ?? [],
            context: { origin: { actor: caster.actor?.uuid ?? null, token: caster.uuid, item: data.spellUuid ?? null, spellcasting: null, rollOptions: [] }, target: { actor: target.actor.uuid, token: target.uuid }, roll: null },
        },
        flags: { [MOD]: { fromAura: entry.item.uuid, auraCaster: caster.actor?.uuid ?? null, auraOutcome: key, auraMove: spec.move ?? null, auraTimed: !!spec.duration } },
    }]).catch((err) => warn("Aura", err));
}

/**
 * GM: keep a creature's result against a spell aura and give its effect (if it's inside). `aura` is the aura effect,
 * or { caster, spell } to find it; a result that comes before the aura exists waits for it.
 */
export async function recordResult(aura, target, degree) {
    let effect = aura?.flags?.[MOD]?.spellAura ? aura : spellAuraFor(aura?.caster, aura?.spell);
    if (!effect) {
        if (aura?.caster && target?.uuid) {
            const key = `${aura.caster.uuid}|${String(aura.spell?.name ?? "").toLowerCase()}`;
            const list = pendingResults.get(key) ?? new Map();
            list.set(target.uuid, degree);
            pendingResults.set(key, list);
        }
        return null;
    }
    const token = tokenOf(effect.actor);
    const entry = { token, item: effect, aura: spellAuraOf(effect) };
    if (!entry.aura || !target?.actor) return null;
    await effect.update({ [`flags.${MOD}.spellAura.results.${target.id}`]: degree }).catch(() => null);
    entry.aura = spellAuraOf(effect) ?? entry.aura;
    if (token && distance(token, target) <= entry.aura.radius) await giveOutcome(entry, target, degree);
    return degree;
}

/** GM: a spell aura ended: everything it gave goes */
export async function onItemDeleted(item) {
    if (!isActiveGM() || !item?.flags?.[MOD]?.spellAura) return;
    const token = tokenOf(item.actor);
    const scene = token?.parent ?? canvas?.scene;
    for (const target of scene?.tokens ?? []) {
        const mine = (target.actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.fromAura === item.uuid);
        if (mine.length) await target.actor.deleteEmbeddedDocuments("Item", mine.map((e) => e.id)).catch(() => null);
    }
    if (token) inside.delete(`${token.id}|${item.id}`);
}

/* -------------------------------------------- */
/*  Moving against a spell aura (Repulsion)     */
/* -------------------------------------------- */

/** Feet between a token at a position and another token (grid squares, as the rest of this file counts) */
function distanceAt(doc, pos, other) {
    const size = canvas?.grid?.size ?? doc.parent?.grid?.size ?? 100;
    const per = canvas?.scene?.grid?.distance ?? doc.parent?.grid?.distance ?? 5;
    const a = { x: pos.x ?? doc.x, y: pos.y ?? doc.y, w: doc.width ?? 1, h: doc.height ?? 1 };
    const b = { x: other.x, y: other.y, w: other.width ?? 1, h: other.height ?? 1 };
    const gx = Math.max(0, b.x - (a.x + a.w * size), a.x - (b.x + b.w * size)) / size;
    const gy = Math.max(0, b.y - (a.y + a.h * size), a.y - (b.y + b.h * size)) / size;
    const diag = Math.min(gx, gy);
    return Math.round((Math.max(gx, gy) - diag + diag + Math.floor(diag / 2)) * per);
}

/**
 * Before a token moves (on the mover's client): a creature that failed its save against a caster's Repulsion can't
 * move closer to them inside the area. A player's move is stopped; the GM's goes ahead (forced movement) with a
 * warning. One that succeeded is reminded that those squares are difficult terrain. Returns false to stop the move.
 */
export function checkMove(doc, changes, options = {}) {
    if (setting("enabled") === false || setting("auraMovement") === false) return true;
    if (!("x" in changes || "y" in changes) || !doc?.actor || options?.ngaForced) return true;
    const effects = (doc.actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.auraMove);
    for (const e of effects) {
        let aura = null;
        let caster = null;
        try {
            aura = fromUuidSync(e.flags[MOD].fromAura);
            caster = e.system?.context?.origin?.token ? fromUuidSync(e.system.context.origin.token) : null;
        } catch {
            continue;
        }
        const data = aura?.flags?.[MOD]?.spellAura;
        if (!data || !caster || caster.parent?.id !== doc.parent?.id) continue;
        const before = distanceAt(doc, { x: doc.x, y: doc.y }, caster);
        const after = distanceAt(doc, { x: changes.x ?? doc.x, y: changes.y ?? doc.y }, caster);
        if (after >= before || after > data.radius) continue;
        if (e.flags[MOD].auraMove === "block") {
            if (!game.user.isGM) {
                ui.notifications?.warn(t("Aura.Blocked", { name: doc.name, caster: caster.name, spell: data.name }));
                return false;
            }
            ui.notifications?.warn(t("Aura.BlockedGM", { name: doc.name, caster: caster.name, spell: data.name }));
        } else if (e.flags[MOD].auraMove === "difficult") {
            ui.notifications?.info(t("Aura.Difficult", { name: doc.name, caster: caster.name, spell: data.name }));
        }
    }
    return true;
}

export const _test = { inside, asked, distance, aurasOn, trigger, pendingResults, distanceAt };
export { DEGREES, MOD };
