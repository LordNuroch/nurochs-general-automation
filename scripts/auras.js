/**
 * Monster auras with a save: Frightful Presence, stenches, despair and the like. When a creature enters the aura, or
 * starts or ends its turn in it (whichever the text says), it saves: players are asked, NPCs are rolled. The result's
 * text is applied, and "temporarily immune" is recorded so it isn't asked again until that runs out.
 *
 * By default only the aura owner's enemies are affected (a setting makes it every creature, as written).
 */

import { MOD, DEGREES, setting, warn, isActiveGM, traitsOf, rollSave, tokenOf, slugOf } from "./util.js";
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

/** A spell's aura kept on its caster (Bane, Malediction): an effect flagged with the save and the effect to give */
export function spellAuraOf(effect) {
    const data = effect?.type === "effect" ? effect.flags?.[MOD]?.spellAura : null;
    if (!data?.dc || !data.radius || !data.effectUuid) return null;
    return { statistic: data.statistic ?? "will", dc: data.dc, radius: data.radius, when: { enter: true, start: false, end: false }, traits: data.traits ?? [], spell: data };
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
        if (!affects(token, target, true)) continue;
        if (distance(token, target) > entry.aura.radius) continue;
        now.add(target.id);
        if (!spellAuraEffects(target.actor, entry).length) await spellAuraEnter(entry, target).catch((err) => warn("Aura", err));
    }
    inside.set(`${token.id}|${effect.id}`, now);
}

function affects(source, target, spell = false, item = null) {
    if (!target?.actor || target.actor === source.actor || target.hidden) return false;
    if (spell) return enemies(source, target);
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
            if (!affects(entry.token, target, !!entry.aura.spell, entry.item)) continue;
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
        if (entry.aura.spell) continue;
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
        for (const target of scene.tokens) if (affects(entry.token, target, !!entry.aura.spell, entry.item) && distance(entry.token, target) <= entry.aura.radius) now.add(target.id);
        inside.set(`${entry.token.id}|${entry.item.id}`, now);
    }
}

/** GM: start a spell aura on its caster; who's inside now is counted as inside (the cast's own saves cover them) */
export async function startSpellAura(caster, data) {
    const token = tokenOf(caster);
    const effectData = {
        type: "effect", name: data.name, img: data.img ?? "icons/svg/aura.svg",
        system: { tokenIcon: { show: false }, rules: [], duration: data.duration ?? { value: 1, unit: "minutes", expiry: "turn-start", sustained: false }, slug: `nga-aura-${String(data.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}` },
        flags: { [MOD]: { spellAura: { statistic: "will", affected: [], saved: [], ...data } } },
    };
    const old = (caster.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.spellAura?.spellUuid && e.flags[MOD].spellAura.spellUuid === data.spellUuid);
    if (old.length) await caster.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    const [made] = await caster.createEmbeddedDocuments("Item", [effectData]);
    if (made && token) {
        const now = new Set();
        for (const target of token.parent?.tokens ?? []) if (affects(token, target, true) && distance(token, target) <= data.radius) now.add(target.id);
        inside.set(`${token.id}|${made.id}`, now);
    }
    return made ?? null;
}

export const _test = { inside, asked, distance, aurasOn, trigger };
export { DEGREES, MOD };
