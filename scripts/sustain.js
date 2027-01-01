/**
 * Sustain, on its own (it doesn't need the action tracker). During a creature's turn, a small window lists what it's
 * Sustaining: spell effects with a sustained duration that it gave (on itself or anyone on the scene) and placed
 * areas that can be Sustained. Each has a Sustain button (it spends the action on a short card, resets a sustained
 * area's timer and deals a spell's "when you Sustain" damage); a Sustained one shows a tick (click to take it back).
 * The system's own Sustain action, a card's Sustain button and Effortless Concentration count too. At the end of the
 * turn, anything not Sustained is offered to end (care.js asks). With the action tracker showing, the same rows are in
 * the tracker instead of a window of their own.
 *
 * The GM's client keeps what was Sustained, on the combatant, for this turn only, so everyone sees the same.
 */

import { MOD, SPELL_MOD, setting, t, warn, esc, isActiveGM, onGM, asGM, slugOf } from "./util.js";

const FLAG = "sustain";
const PANEL_ID = "nga-sustain";
export const on = () => setting("enabled") !== false && setting("sustainTracking") !== false;

function turnKey(combat = game.combat) {
    return combat?.started ? `${combat.id}:${combat.round}:${combat.turn}` : null;
}

/* -------------------------------------------- */
/*  What a creature is Sustaining               */
/* -------------------------------------------- */

const cleanName = (name) => String(name ?? "").replace(/^(?:Spell )?Effect:\s*/i, "");

/** [{ key, name, kind: "effect" | "area", uuids, region }] this creature keeps going */
export function sustainables(actor) {
    if (!actor) return [];
    const out = new Map();
    const scene = canvas?.scene;
    const actors = new Set([actor]);
    for (const tok of scene?.tokens ?? []) if (tok.actor) actors.add(tok.actor);
    for (const a of actors) {
        for (const effect of a.itemTypes?.effect ?? []) {
            if (!effect.system?.duration?.sustained) continue;
            const origin = effect.system?.context?.origin?.actor ?? (a === actor ? actor.uuid : null);
            if (origin !== actor.uuid) continue;
            const name = cleanName(effect.name);
            const key = `sustain:${name}`;
            const entry = out.get(key) ?? { key, name, kind: "effect", uuids: [], region: null };
            entry.uuids.push(effect.uuid);
            out.set(key, entry);
        }
    }
    for (const region of scene?.regions ?? []) {
        const placed = region.flags?.[MOD]?.placed ?? region.flags?.[SPELL_MOD]?.placed;
        if (!placed?.sustainable || placed.caster !== actor.uuid) continue;
        const name = region.name ?? t("Tracker.Area");
        const key = `sustain:${name}`;
        const entry = out.get(key) ?? { key, name, kind: "area", uuids: [], region: null };
        entry.kind = "area";
        entry.region = region.uuid;
        out.set(key, entry);
    }
    return [...out.values()];
}

/** What's been Sustained on this combatant's current turn */
export function doneKeys(combatant) {
    const state = combatant?.flags?.[MOD]?.[FLAG] ?? null;
    return new Set(state && state.key === turnKey(combatant?.combat ?? game.combat) ? state.done ?? [] : []);
}

/** GM: mark (or unmark) one as Sustained this turn */
export async function mark(combatant, key, done = true) {
    if (!combatant || !key) return false;
    const keys = doneKeys(combatant);
    if (done) keys.add(key);
    else keys.delete(key);
    await combatant.setFlag(MOD, FLAG, { key: turnKey(combatant.combat ?? game.combat), done: [...keys] });
    return true;
}
onGM("ngaSustainMark", async ({ combatant, key, done }) => mark(await fromUuid(combatant), key, done !== false));

/** GM: count a spell as Sustained this turn without an action (Effortless Concentration) */
export async function markSustained(combatant, name) {
    return mark(combatant, `sustain:${cleanName(name)}`, true);
}

function currentFor(actor) {
    const c = game.combat?.started ? game.combat.combatant : null;
    return c?.actor && (c.actor === actor || c.actor.id === actor?.id) ? c : null;
}

/* -------------------------------------------- */
/*  Sustaining                                  */
/* -------------------------------------------- */

/** The window's button (the caster's owner or the GM): spend the action, and Sustain it */
export async function sustainNow(combatant, entry) {
    const actor = combatant?.actor;
    if (!actor || !entry) return false;
    await asGM({ action: "ngaSustainMark", combatant: combatant.uuid, key: entry.key, done: true });
    // a short card: it's the action (the action tracker counts it), and everyone sees it
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor }),
        content: `<div class="nga-note"><div class="nga-note-title"><i class="fa-solid fa-hourglass-half"></i> ${esc(t("Sustain.Card", { name: actor.name, spell: entry.name }))}</div></div>`,
        flags: { [MOD]: { sustainCard: { name: entry.name, key: entry.key } } },
    }).catch((err) => warn("Sustain card", err));
    // a sustained area: its timer restarts, and its "when you Sustain" effects happen (Spell Automation's damage…)
    if (entry.region) {
        const region = fromUuidSync(entry.region);
        const engine = globalThis.NurochEngine;
        if (region && engine?.sustainArea) await engine.sustainArea(region).catch((err) => warn("Sustain area", err));
    }
    return true;
}

/** GM: a chat card from the creature whose turn it is: the system's Sustain action counts */
export async function onMessage(message) {
    if (!on() || !isActiveGM() || message.flags?.[MOD]?.sustainCard) return;
    const item = message.item;
    if (!item || !["action", "feat"].includes(item.type)) return;
    const slug = slugOf(item);
    if (slug !== "sustain" && slug !== "sustain-a-spell") return;
    const combatant = currentFor(message.actor);
    if (!combatant) return;
    const done = doneKeys(combatant);
    const open = sustainables(combatant.actor).filter((s) => !done.has(s.key));
    if (!open.length) return;
    const text = `${message.content ?? ""} ${message.flavor ?? ""}`;
    const named = open.filter((s) => text.includes(s.name));
    // the card doesn't say which: the first one still waiting
    for (const s of named.length ? named : open.slice(0, 1)) await mark(combatant, s.key, true);
}

/** GM: an area was Sustained from its card's button */
export async function onAreaSustained(region) {
    if (!on() || !isActiveGM() || !region) return;
    const placed = region.flags?.[MOD]?.placed ?? region.flags?.[SPELL_MOD]?.placed;
    const caster = placed?.caster ? fromUuidSync(placed.caster) : null;
    const combatant = currentFor(caster);
    if (combatant) await mark(combatant, `sustain:${region.name ?? t("Tracker.Area")}`, true);
}

/* -------------------------------------------- */
/*  The window                                  */
/* -------------------------------------------- */

function position() {
    try {
        return JSON.parse(localStorage.getItem(`${MOD}.sustainPos`) ?? "null");
    } catch {
        return null;
    }
}
function savePosition(pos) {
    try {
        localStorage.setItem(`${MOD}.sustainPos`, JSON.stringify(pos));
    } catch {
        /* storage unavailable */
    }
}

/** Every client: the window for the creature whose turn it is, if this user owns it and it's Sustaining something */
export function render() {
    if (typeof document === "undefined") return;
    let panel = document.getElementById(PANEL_ID);
    const combatant = game.combat?.started ? game.combat.combatant : null;
    const actor = combatant?.actor ?? null;
    const mine = !!actor && (game.user.isGM || actor.isOwner);
    let shown = true;
    try {
        shown = game.settings.get(MOD, "sustainWindow") !== false;
    } catch {
        shown = true;
    }
    // with the action tracker showing, Sustain is in it
    const list = on() && mine && shown && !trackerShowing() ? sustainables(actor) : [];
    if (!list.length) {
        panel?.remove();
        return;
    }
    if (!panel) {
        panel = document.createElement("section");
        panel.id = PANEL_ID;
        panel.className = "nga-tracker nga-sustain";
        document.body.append(panel);
        const pos = position();
        if (pos) Object.assign(panel.style, { left: `${pos.left}px`, top: `${pos.top}px`, bottom: "auto", transform: "none" });
        makeDraggable(panel);
    }
    const done = doneKeys(combatant);
    const waiting = list.filter((s) => !done.has(s.key)).length;
    panel.innerHTML = `<header class="nga-tracker-head"><span class="nga-tracker-name">${esc(t("Sustain.Title", { name: combatant.name ?? actor.name }))}</span>
        <span class="nga-tracker-left">${esc(waiting ? t("Sustain.Waiting", { n: waiting }) : t("Sustain.AllDone"))}</span></header>
        ${rowsHtml(combatant, list)}
        <div class="nga-tracker-why">${esc(t("Sustain.Foot"))}</div>`;
    bindRows(panel, combatant, list);
}

/** The rows (a Sustain button each, or "Sustained" to take back): the Sustain window's, or the action tracker's */
export function rowsHtml(combatant, list = sustainables(combatant?.actor)) {
    if (!list.length) return "";
    const done = doneKeys(combatant);
    const rows = list
        .map((s) => {
            const isDone = done.has(s.key);
            const icon = s.kind === "area" ? "fa-draw-polygon" : "fa-wand-sparkles";
            const button = isDone
                ? `<button type="button" class="nga-sustain-done" data-undo="${esc(s.key)}" data-tooltip="${esc(t("Sustain.UndoHint"))}"><i class="fa-solid fa-check"></i> ${esc(t("Sustain.Done"))}</button>`
                : `<button type="button" class="nga-sustain-btn" data-key="${esc(s.key)}" data-tooltip="${esc(t("Sustain.Hint"))}"><i class="fa-solid fa-hourglass-half"></i> ${esc(t("Sustain.Button"))}</button>`;
            return `<li class="nga-sustain-row${isDone ? " done" : ""}"><span class="nga-sustain-name"><i class="fa-solid ${icon}"></i> ${esc(s.name)}</span>${button}</li>`;
        })
        .join("");
    return `<ul class="nga-sustain-list">${rows}</ul>`;
}

export function bindRows(root, combatant, list = sustainables(combatant?.actor)) {
    for (const b of root.querySelectorAll(".nga-sustain-list [data-key]")) {
        b.addEventListener("click", async () => {
            b.disabled = true;
            const entry = list.find((s) => s.key === b.dataset.key);
            await sustainNow(combatant, entry).catch((err) => warn("Sustain", err));
        });
    }
    for (const b of root.querySelectorAll(".nga-sustain-list [data-undo]")) {
        b.addEventListener("click", () => asGM({ action: "ngaSustainMark", combatant: combatant.uuid, key: b.dataset.undo, done: false }));
    }
}

/** Is this user's action tracker showing (then Sustain goes in it, not in a window of its own)? */
export function trackerShowing() {
    try {
        return setting("actionTracker") !== false && game.settings.get(MOD, "trackerPanel") !== false;
    } catch {
        return setting("actionTracker") !== false;
    }
}

function makeDraggable(panel) {
    let start = null;
    panel.addEventListener("pointerdown", (event) => {
        if (!event.target.closest?.(".nga-tracker-head") || event.target.closest?.("button")) return;
        const rect = panel.getBoundingClientRect();
        start = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        panel.setPointerCapture?.(event.pointerId);
    });
    panel.addEventListener("pointermove", (event) => {
        if (!start) return;
        Object.assign(panel.style, { left: `${Math.max(0, event.clientX - start.x)}px`, top: `${Math.max(0, event.clientY - start.y)}px`, bottom: "auto", transform: "none" });
    });
    panel.addEventListener("pointerup", () => {
        if (!start) return;
        start = null;
        const rect = panel.getBoundingClientRect();
        savePosition({ left: rect.left, top: rect.top });
    });
}

let pending = null;
export function scheduleRender() {
    if (pending) return;
    pending = setTimeout(() => {
        pending = null;
        try {
            render();
        } catch (err) {
            warn("Sustain window", err);
        }
    }, 50);
}
