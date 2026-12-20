/**
 * Where save results come from, and what happens with them.
 *
 * A save against an item can show up as its own chat card (a player's roll) or be written onto the item's card by
 * PF2e Nuroch's Spell Automation, Class Automation, or a Target Helper. Each result is handed once to the affliction,
 * end-of-turn save and immunity automation. If the result changes later (a Hero Point reroll, the GM adjusting it), what
 * was created for the old result is removed and the new result is used.
 */

import { MOD, SPELL_MOD, CLASS_MOD, MARK, DEGREES, log, warn, isActiveGM, rawDescription } from "./util.js";
import * as Afflictions from "./afflictions.js";
import * as Ongoing from "./ongoing.js";
import * as Immunity from "./immunity.js";
import * as Abilities from "./abilities.js";
import { undoOutcome } from "./results.js";

const seen = new Map();

function keyOf(itemUuid, tokenId) {
    return `${itemUuid}|${tokenId}`;
}

/** The DC of a save against this item */
function dcFor(item, fallback = null) {
    if (typeof fallback === "number") return fallback;
    const fromSpell = item?.spellcasting?.statistic?.dc?.value;
    if (typeof fromSpell === "number") return fromSpell;
    const m = rawDescription(item).match(/@Check\[(?:fortitude|reflex|will)[^\]]*?\bdc:(\d+)/i);
    if (m) return Number(m[1]);
    const classDC = item?.actor?.system?.attributes?.classOrSpellDC?.value ?? item?.actor?.attributes?.classDC?.value;
    return typeof classDC === "number" ? classDC : null;
}

/** GM: one save result */
export async function handleResult({ item, token, degree, dc, source, messageId, reroll = false }) {
    if (!isActiveGM() || !item || !token?.actor || degree < 0) return;
    const key = keyOf(item.uuid, token.id);
    const prev = seen.get(key);
    const t0 = Date.now();
    if (prev) {
        const sameMessage = prev.messages.has(messageId);
        const recent = t0 - prev.at < 20_000;
        if (prev.degree === degree && (sameMessage || recent) && !reroll) {
            prev.messages.add(messageId);
            return;
        }
        if (sameMessage || recent || reroll) {
            // the result changed: take back what the old one did
            await undo(token, prev);
        }
    }
    const entry = { degree, at: t0, messages: new Set([messageId]), created: [], records: [] };
    seen.set(key, entry);
    const args = { item, token, degree, dc: dcFor(item, dc), source };
    for (const fn of [Afflictions.onInitialSave, Ongoing.onInitialSave, (a) => Immunity.onResult({ ...a, kind: "save" })]) {
        try {
            const id = await fn(args);
            if (id) entry.created.push(id);
        } catch (err) {
            warn("Save result", err);
        }
    }
    // What the ability's text says happens on this result
    try {
        const record = await Abilities.onSave({ ...args, messageId });
        if (record) entry.records.push(record);
    } catch (err) {
        warn("Save result", err);
    }
}

async function undo(token, prev) {
    for (const record of prev.records ?? []) await undoOutcome(record);
    const actor = token.actor;
    const ids = prev.created.filter((id) => actor.items?.has?.(id) ?? actor.items?.get?.(id));
    if (ids.length) await actor.deleteEmbeddedDocuments("Item", ids).catch((err) => log("Undo:", err?.message));
}

/** GM: a saving-throw card (a player's or an NPC's roll) */
export async function onSaveMessage(message) {
    const ctx = message.flags?.pf2e?.context;
    if (ctx?.type !== "saving-throw" || (ctx.options ?? []).includes(MARK) || message.flags?.[MOD]) return;
    const origin = message.flags?.pf2e?.origin;
    if (!origin?.uuid) return;
    let item = null;
    try {
        item = await fromUuid(origin.uuid);
    } catch {
        item = null;
    }
    const token = message.token ?? (ctx.token ? canvas?.scene?.tokens?.get?.(ctx.token) : null) ?? message.actor?.getActiveTokens?.(false, true)?.[0];
    const source = origin.actor ? await fromUuid(origin.actor).catch(() => null) : item?.actor ?? null;
    await handleResult({ item, token, degree: DEGREES.indexOf(ctx.outcome ?? ""), dc: ctx.dc?.value ?? null, source, messageId: message.id, reroll: !!ctx.isReroll });
}

/** Saves written onto an item's card by other modules */
function storedOn(message) {
    const out = {};
    const add = (tokenId, outcome, dc = null) => {
        if (outcome && DEGREES.includes(outcome)) out[tokenId] = { outcome, dc };
    };
    for (const scope of [MOD, SPELL_MOD, CLASS_MOD]) {
        for (const [id, s] of Object.entries(message.flags?.[scope]?.saves ?? {})) add(id, s?.success ?? s?.outcome, s?.dc?.value ?? s?.dc ?? null);
    }
    for (const [id, s] of Object.entries(message.flags?.["pf2e-toolbelt"]?.targetHelper?.saves ?? {})) add(id, s?.success);
    for (const [id, s] of Object.entries(message.flags?.["pf2e-target-helper"]?.saves?.targets ?? {})) add(id, s?.outcome);
    return out;
}

/** GM: an item's card was created or updated */
export async function onCard(message) {
    const stored = storedOn(message);
    const ids = Object.keys(stored);
    if (!ids.length) return;
    const item = message.item?.isOfType?.("consumable") && message.item.embeddedSpell ? message.item.embeddedSpell : message.item;
    if (!item) return;
    const scene = game.scenes?.get?.(message.speaker?.scene) ?? canvas?.scene;
    for (const id of ids) {
        const token = scene?.tokens?.get?.(id) ?? [...(scene?.tokens ?? [])].find((tk) => tk.id === id);
        if (!token) continue;
        await handleResult({ item, token, degree: DEGREES.indexOf(stored[id].outcome), dc: typeof stored[id].dc === "number" ? stored[id].dc : null, source: message.actor ?? item.actor ?? null, messageId: message.id });
    }
}
