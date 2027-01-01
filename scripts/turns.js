/**
 * Action tracker. At the start of a creature's turn it gets its actions (3, +1 quickened, less for stunned and
 * slowed); what it does on its turn is counted from the chat (Strikes, spells, actions with a cost, skill actions)
 * and from its token's moves (a Stride per speed's worth of movement). A small panel shows the actions left, why,
 * what was spent, and what's still waiting: Sustaining, Raising a Shield. Anyone who owns the creature can click a
 * pip to correct the count. The GM's client keeps the count (on the combatant), so everyone sees the same.
 */

import { MOD, SPELL_MOD, CLASS_MOD, setting, t, warn, esc, isActiveGM, onGM, asGM, slugOf } from "./util.js";

const FLAG = "tracker";
const on = () => setting("enabled") !== false && setting("actionTracker") !== false;

function turnKey(combat = game.combat) {
    return combat?.started ? `${combat.id}:${combat.round}:${combat.turn}` : null;
}

function conditionOf(actor, slug) {
    return (actor?.itemTypes?.condition ?? []).find((c) => c.slug === slug && c.active !== false) ?? null;
}

/** How many actions the creature gets when its turn starts, and why */
export function actionsFor(actor) {
    const reasons = [];
    const quickened = !!actor?.hasCondition?.("quickened");
    const regained = 3 + (quickened ? 1 : 0);
    if (quickened) reasons.push(t("Tracker.Quickened"));
    const stunned = conditionOf(actor, "stunned");
    const slowed = conditionOf(actor, "slowed");
    let lostToStun = 0;
    if (stunned) {
        const value = Number(stunned._source?.system?.value?.value ?? stunned.value);
        // "Stunned for 1 round" (a timed stun with no value): no actions while it lasts
        lostToStun = value > 0 ? Math.min(value, regained) : regained;
        reasons.push(value > 0 ? t("Tracker.Stunned", { value, lost: lostToStun }) : t("Tracker.StunnedAll"));
    }
    const slowedValue = slowed ? Number(slowed.value) || 1 : 0;
    // Stunned overrides slowed: the actions lost to stunned count toward slowed
    const lost = Math.max(lostToStun, slowedValue);
    if (slowedValue) reasons.push(t("Tracker.Slowed", { value: slowedValue }));
    return { total: Math.max(0, regained - lost), reasons };
}

export function stateOf(combatant) {
    const state = combatant?.getFlag?.(MOD, FLAG) ?? combatant?.flags?.[MOD]?.[FLAG] ?? null;
    return state && state.key === turnKey(combatant?.combat ?? game.combat) ? state : null;
}

async function saveState(combatant, state) {
    await combatant.setFlag(MOD, FLAG, state);
}

/* -------------------------------------------- */
/*  The GM keeps the count                      */
/* -------------------------------------------- */

/** GM: the turn starts (read before Stunned goes down) */
export function onStartTurn(combatant) {
    if (!on() || !isActiveGM() || !combatant?.actor) return;
    const { total, reasons } = actionsFor(combatant.actor);
    const state = { key: turnKey(combatant.combat ?? game.combat), total, used: 0, log: [], reasons, done: [] };
    saveState(combatant, state).catch((err) => warn("Action tracker", err));
}

/** GM: the state for the current combatant, made now if its turn started before the module was on */
function liveState(combatant) {
    const state = stateOf(combatant);
    if (state) return foundry.utils.deepClone(state);
    const { total, reasons } = actionsFor(combatant.actor);
    return { key: turnKey(combatant.combat ?? game.combat), total, used: 0, log: [], reasons, done: [] };
}

function currentFor(actor, token = null) {
    const combat = game.combat;
    if (!combat?.started || !actor) return null;
    const c = combat.combatant;
    if (!c?.actor) return null;
    if (token && c.tokenId && c.tokenId === token.id) return c;
    return c.actor === actor || c.actor?.id === actor.id ? c : null;
}

function isOwnDisplay(message) {
    return [MOD, SPELL_MOD, CLASS_MOD].some((scope) => message.flags?.[scope]?.display || message.flags?.[scope]?.conditionNote);
}

function isItemCard(message) {
    const html = message?.content;
    return typeof html === "string" && /\bchat-card\b/.test(html) && /\b(?:item|action)-card\b/.test(html);
}

function costFromTime(text) {
    const s = String(text ?? "").toLowerCase();
    if (/reaction|free/.test(s)) return 0;
    // cast over minutes, hours or rounds: not a turn's actions
    if (/round|minute|hour|day|week/.test(s)) return 0;
    const m = s.match(/\d/);
    return m ? Number(m[0]) : null;
}

/** What a chat message cost its creature: { label, cost, sustain } or null when it isn't an action */
export function costOf(message) {
    const ctx = message.flags?.pf2e?.context ?? null;
    if (ctx?.isReroll || isOwnDisplay(message)) return null;
    const options = ctx?.options ?? [];
    const costOption = options.map((o) => o.match(/^(?:item:)?action:cost:(\d)$/)).find(Boolean);
    const item = message.item ?? null;
    const type = ctx?.type ?? null;
    if (type === "attack-roll") {
        if (item?.type === "spell" || message.flags?.pf2e?.origin?.type === "spell") return null; // counted with the cast
        return { label: item?.name ?? t("Tracker.Strike"), cost: costOption ? Number(costOption[1]) : 1 };
    }
    if (type === "skill-check" || type === "perception-check") {
        const slug = options.map((o) => o.match(/^action:([a-z0-9-]+)$/)).find((m) => m && m[1] !== "cost")?.[1];
        if (!slug) return null;
        const action = game.pf2e?.actions?.get?.(slug);
        const cost = typeof action?.cost === "number" ? action.cost : ["free", "reaction"].includes(action?.cost) ? 0 : 1;
        const name = action?.name ? game.i18n.localize(action.name) : slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
        return { label: name, cost };
    }
    const origin = message.flags?.pf2e?.origin ?? null;
    const spell = item?.type === "spell" ? item : item?.type === "consumable" ? item.embeddedSpell ?? null : null;
    const castOption = (origin?.rollOptions ?? []).includes("origin:action:slug:cast-a-spell");
    if (spell && (type === "spell-cast" || (!type && castOption && !(message.rolls?.length > 0)))) {
        const cost = costFromTime(spell.system?.time?.value);
        return { label: spell.name, cost: cost ?? 0 };
    }
    if (type === "saving-throw" && options.includes("action:retch")) return { label: t("Sources.RetchLabel"), cost: 1 };
    if (type && type !== "self-effect") return null;
    if (message.rolls?.length > 0 && origin?.type !== "consumable") return null;
    if (!item) return null;
    if (["action", "feat"].includes(item.type) && isItemCard(message)) {
        const actionType = item.system?.actionType?.value;
        if (actionType !== "action") return null;
        const slug = slugOf(item);
        return { label: item.name, cost: Number(item.system?.actions?.value) || 1, sustain: slug === "sustain" || slug === "sustain-a-spell" };
    }
    if (origin?.type === "consumable" && !isItemCard(message)) return { label: item.name, cost: 1 };
    return null;
}

/** GM: a chat message from the creature whose turn it is */
export async function onMessage(message) {
    if (!on() || !isActiveGM()) return;
    const combatant = currentFor(message.actor, message.token);
    if (!combatant) return;
    const spent = costOf(message);
    if (!spent) return;
    const state = liveState(combatant);
    if (spent.cost > 0) {
        state.log.push({ label: spent.label, cost: spent.cost });
        state.used += spent.cost;
    }
    if (spent.sustain) {
        const text = `${message.content ?? ""} ${message.flavor ?? ""}`;
        const open = sustainReminders(combatant.actor).filter((r) => !state.done.includes(r.key));
        const named = open.filter((r) => text.includes(r.name));
        for (const r of named.length ? named : open.slice(0, 1)) state.done.push(r.key);
    }
    if (!spent.cost && !spent.sustain) return;
    await saveState(combatant, state);
}

/** GM: count a spell as Sustained this turn without an action (Effortless Concentration) */
export async function markSustained(combatant, name) {
    if (!combatant || !name) return false;
    const state = liveState(combatant);
    const key = `sustain:${name}`;
    if (!state.done.includes(key)) state.done.push(key);
    await saveState(combatant, state);
    return true;
}

function speedOf(actor) {
    const speed = actor?.system?.attributes?.speed;
    return Number(speed?.total ?? speed?.value) || 25;
}

/** GM: the creature whose turn it is moved itself (a drag or the keyboard): count Strides */
export async function onTokenMoved(doc, changes, options) {
    if (!on() || !isActiveGM() || setting("trackerCountMoves") === false) return;
    if (!("x" in changes || "y" in changes)) return;
    if (options?.[MOD]?.forced || options?.[CLASS_MOD]?.push || options?.[CLASS_MOD]?.forced || options?.[SPELL_MOD]?.forced) return;
    const method = doc.movement?.method ?? options?.movement?.[doc.id]?.method ?? null;
    if (method && !["dragging", "keyboard"].includes(method)) return;
    const combatant = currentFor(doc.actor, doc);
    if (!combatant) return;
    const feet = movedFeet(doc, changes);
    if (!(feet > 0)) return;
    const state = liveState(combatant);
    const last = state.log.at(-1);
    const speed = speedOf(doc.actor);
    if (last?.move) {
        const before = last.cost;
        last.feet += feet;
        last.cost = Math.max(1, Math.ceil(last.feet / speed));
        state.used += last.cost - before;
    } else {
        const cost = Math.max(1, Math.ceil(feet / speed));
        state.log.push({ label: t("Tracker.Stride"), cost, move: true, feet });
        state.used += cost;
    }
    await saveState(combatant, state);
}

function movedFeet(doc, changes) {
    const movement = doc.movement ?? null;
    const passed = movement?.passed;
    // The cost counts difficult terrain (5 extra feet a square, 10 for greater)
    if (typeof passed?.cost === "number" && Number.isFinite(passed.cost) && passed.cost > 0) return passed.cost;
    if (typeof passed?.distance === "number" && passed.distance > 0) return passed.distance;
    const from = movement?.origin ?? null;
    if (!from) return 0;
    const to = { x: changes.x ?? doc.x, y: changes.y ?? doc.y };
    const grid = canvas?.grid;
    if (grid?.measurePath) {
        try {
            return grid.measurePath([from, to]).distance ?? 0;
        } catch {
            /* fall through */
        }
    }
    const size = grid?.size ?? 100;
    const squares = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) / size;
    return Math.round(squares) * (canvas?.scene?.grid?.distance ?? 5);
}

/** Anyone who owns the creature: fix the count by hand */
onGM("trackerSet", async ({ combatant, used, total, done }) => {
    const doc = await fromUuid(combatant);
    if (!doc) return false;
    const state = liveState(doc);
    if (typeof used === "number") state.used = Math.max(0, used);
    if (typeof total === "number") state.total = Math.max(0, Math.min(6, total));
    if (Array.isArray(done)) state.done = done;
    await saveState(doc, state);
    return true;
});

/* -------------------------------------------- */
/*  What's still waiting                        */
/* -------------------------------------------- */

/** Sustained spells and areas this creature keeps going */
export function sustainReminders(actor) {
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
            const name = String(effect.name ?? "").replace(/^(?:Spell )?Effect:\s*/i, "");
            const key = `sustain:${name}`;
            if (!out.has(key)) out.set(key, { key, name, kind: "sustain" });
        }
    }
    for (const region of scene?.regions ?? []) {
        const placed = region.flags?.[MOD]?.placed ?? region.flags?.[SPELL_MOD]?.placed;
        if (!placed?.sustainable || placed.caster !== actor.uuid) continue;
        const name = region.name ?? t("Tracker.Area");
        const key = `sustain:${name}`;
        if (!out.has(key)) out.set(key, { key, name, kind: "sustain" });
    }
    return [...out.values()];
}

export function reminders(actor, state) {
    const list = sustainReminders(actor);
    const shield = actor?.heldShield ?? null;
    const raised = actor?.attributes?.shield?.raised ?? actor?.system?.attributes?.shield?.raised ?? false;
    if (shield && !raised && !(shield.isBroken || shield.isDestroyed)) list.push({ key: "raise-shield", name: t("Tracker.RaiseShield"), kind: "shield" });
    const done = new Set(state?.done ?? []);
    return list.map((r) => ({ ...r, done: done.has(r.key) }));
}

/* -------------------------------------------- */
/*  The panel                                   */
/* -------------------------------------------- */

const PANEL_ID = "nga-tracker";

function panelPosition() {
    try {
        return JSON.parse(localStorage.getItem(`${MOD}.trackerPos`) ?? "null");
    } catch {
        return null;
    }
}
function savePanelPosition(pos) {
    try {
        localStorage.setItem(`${MOD}.trackerPos`, JSON.stringify(pos));
    } catch {
        /* storage unavailable */
    }
}

/** Every client: show the panel for the creature whose turn it is, if this user owns it (the GM sees every turn) */
export function render() {
    if (typeof document === "undefined") return;
    let panel = document.getElementById(PANEL_ID);
    const combat = game.combat;
    const combatant = combat?.started ? combat.combatant : null;
    const actor = combatant?.actor ?? null;
    const mine = !!actor && (game.user.isGM || actor.isOwner);
    let shown = true;
    try {
        shown = game.settings.get(MOD, "trackerPanel") !== false;
    } catch {
        shown = true;
    }
    if (!on() || !mine || !shown) {
        panel?.remove();
        return;
    }
    const state = stateOf(combatant) ?? { ...actionsFor(actor), used: 0, log: [], done: [] };
    if (!panel) {
        panel = document.createElement("section");
        panel.id = PANEL_ID;
        panel.className = "nga-tracker";
        document.body.append(panel);
        const pos = panelPosition();
        if (pos) Object.assign(panel.style, { left: `${pos.left}px`, top: `${pos.top}px`, bottom: "auto", transform: "none" });
        makeDraggable(panel);
    }
    const total = state.total;
    const used = state.used;
    const left = total - used;
    const pips = [];
    const count = Math.max(total, used);
    for (let i = 0; i < count; i++) {
        const cls = i >= total ? "over" : i < used ? "spent" : "left";
        pips.push(`<button type="button" class="nga-pip ${cls}" data-index="${i}" data-tooltip="${esc(t("Tracker.PipHint"))}"></button>`);
    }
    const why = state.reasons?.length ? `<div class="nga-tracker-why">${state.reasons.map(esc).join(" · ")}</div>` : "";
    const log = state.log?.length
        ? `<div class="nga-tracker-log">${state.log.map((e) => `${esc(e.label)}${e.cost > 1 ? ` ×${e.cost}` : ""}${e.move ? ` (${e.feet} ft)` : ""}`).join(", ")}</div>`
        : "";
    const waiting = reminders(actor, state).filter((r) => left > 0 || r.done);
    const remind = waiting.length
        ? `<ul class="nga-tracker-remind">${waiting
              .map((r) => `<li class="${r.done ? "done" : ""}" data-key="${esc(r.key)}"><i class="fa-solid ${r.kind === "shield" ? "fa-shield-halved" : "fa-hourglass-half"}"></i> ${esc(r.kind === "sustain" ? t("Tracker.Sustain", { name: r.name }) : r.name)}</li>`)
              .join("")}</ul>`
        : "";
    panel.innerHTML = `
        <header class="nga-tracker-head"><span class="nga-tracker-name">${esc(combatant.name ?? actor.name)}</span>
            <span class="nga-tracker-left ${left < 0 ? "over" : ""}">${esc(t("Tracker.Left", { left: Math.max(0, left), total }))}</span>
            <span class="nga-tracker-adjust"><button type="button" data-total="-1" data-tooltip="${esc(t("Tracker.Fewer"))}">−</button><button type="button" data-total="1" data-tooltip="${esc(t("Tracker.More"))}">+</button></span>
        </header>
        <div class="nga-pips">${pips.join("")}</div>${why}${log}${remind}`;
    const send = (data) => asGM({ action: "trackerSet", combatant: combatant.uuid, ...data });
    for (const pip of panel.querySelectorAll(".nga-pip")) {
        pip.addEventListener("click", () => {
            const i = Number(pip.dataset.index);
            send({ used: i < used ? i : i + 1 });
        });
    }
    for (const b of panel.querySelectorAll("[data-total]")) b.addEventListener("click", () => send({ total: total + Number(b.dataset.total) }));
    for (const li of panel.querySelectorAll(".nga-tracker-remind li")) {
        li.addEventListener("click", () => {
            const key = li.dataset.key;
            const done = new Set(state.done ?? []);
            if (done.has(key)) done.delete(key);
            else done.add(key);
            send({ done: [...done] });
        });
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
        const left = Math.max(0, event.clientX - start.x);
        const top = Math.max(0, event.clientY - start.y);
        Object.assign(panel.style, { left: `${left}px`, top: `${top}px`, bottom: "auto", transform: "none" });
    });
    panel.addEventListener("pointerup", () => {
        if (!start) return;
        start = null;
        const rect = panel.getBoundingClientRect();
        savePanelPosition({ left: rect.left, top: rect.top });
    });
}

let pending = null;
/** Re-render soon (many updates arrive together) */
export function scheduleRender() {
    if (pending) return;
    pending = setTimeout(() => {
        pending = null;
        try {
            render();
        } catch (err) {
            warn("Action tracker", err);
        }
    }, 50);
}
