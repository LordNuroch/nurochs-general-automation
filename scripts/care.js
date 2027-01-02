/**
 * Between the big automations: the small things a table forgets.
 *
 * - Recovery checks: at the start of a dying creature's turn its player is asked to roll the recovery check (the
 *   system applies the result). NPCs roll on the GM's screen.
 * - Sustain: at the end of a caster's turn, a spell effect they're Sustaining that wasn't Sustained this turn is
 *   brought up; they end it or say they did Sustain it.
 * - Dropped when knocked out: see extras.js.
 * - End of an encounter: one prompt for the GM to clear what only lasts the fight (stances, round-long effects,
 *   Raise a Shield, lasting areas).
 * - Assisted recovery: persistent damage cards get buttons for help: an extra flat check (DC 15, or DC 10 for
 *   particularly appropriate help), or the help just ends it.
 */

import { MOD, SPELL_MOD, setting, t, warn, esc, isActiveGM, onAsk, onGM, askOwner, asGM, traitsOf } from "./util.js";
import * as Turns from "./turns.js";
import * as Sustain from "./sustain.js";
import * as NpcDying from "./npc-dying.js";
import { automationOn } from "./per-character.js";

const on = (key) => setting("enabled") !== false && setting(key) !== false;
const DialogV2 = () => foundry.applications?.api?.DialogV2;
const fromUuidQuiet = (uuid) => {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
};

/* -------------------------------------------- */
/*  Recovery checks                             */
/* -------------------------------------------- */

const dyingOf = (actor) => (actor?.itemTypes?.condition ?? []).find((c) => c.slug === "dying");

/** GM: the start of a turn */
export async function onStartTurn(combatant) {
    if (!on("recoveryChecks") || !isActiveGM()) return;
    const actor = combatant?.actor;
    if (!automationOn(actor, "general")) return;
    const dying = dyingOf(actor);
    if (!dying || typeof actor.rollRecovery !== "function") return;
    const dc = 10 + (dying.value ?? dying.system?.value?.value ?? 1);
    // an NPC the GM made die like a PC: roll it, and apply the result
    if (NpcDying.diesLikePC(actor)) {
        await NpcDying.recover(actor).catch((err) => warn("Recovery check", err));
        return;
    }
    if (!actor.hasPlayerOwner) {
        await actor.rollRecovery().catch((err) => warn("Recovery check", err));
        return;
    }
    await askOwner(actor, { kind: "recoveryCheck", actor: actor.uuid, dc }, 300_000);
}

onAsk("recoveryCheck", async ({ actor, dc }) => {
    const doc = fromUuidQuiet(actor);
    if (!doc) return false;
    const roll = await DialogV2()?.wait({
        window: { title: t("Care.RecoveryTitle", { name: doc.name }), icon: "fa-solid fa-heart-pulse" },
        content: `<p>${esc(t("Care.RecoveryAsk", { dc }))}</p>`,
        buttons: [
            { action: "roll", label: t("Care.RecoveryRoll"), icon: "fa-solid fa-dice-d20", default: true, callback: () => true },
            { action: "later", label: t("Care.Later"), callback: () => false },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (roll) await doc.rollRecovery?.();
    return !!roll;
});

/* -------------------------------------------- */
/*  Sustain                                     */
/* -------------------------------------------- */

/** Spell effects this caster is Sustaining, by spell name, that were in place before this turn */
function sustainedBy(actor, combatant) {
    const out = new Map();
    const worldTime = game.time?.worldTime ?? 0;
    for (const tok of canvas?.scene?.tokens ?? []) {
        for (const effect of tok.actor?.itemTypes?.effect ?? []) {
            if (!effect.system?.duration?.sustained) continue;
            const origin = effect.system?.context?.origin?.actor ?? null;
            if (origin !== actor.uuid && !(origin === null && tok.actor === actor)) continue;
            // Cast this turn: nothing to Sustain yet
            const start = effect.system?.start ?? {};
            if (start.value === worldTime && (start.initiative ?? null) === (combatant?.initiative ?? null)) continue;
            const name = String(effect.name ?? "").replace(/^(?:Spell )?Effect:\s*/i, "");
            const list = out.get(name) ?? [];
            list.push(effect.uuid);
            out.set(name, list);
        }
    }
    return out;
}

/** GM: the end of a caster's turn */
export async function onEndTurn(combatant) {
    if (!on("sustainCheck") || !isActiveGM()) return;
    const actor = combatant?.actor;
    if (!actor || !automationOn(actor, "general")) return;
    const spells = sustainedBy(actor, combatant);
    if (!spells.size) return;
    const done = new Set([...(Turns.stateOf(combatant)?.done ?? []), ...Sustain.doneKeys(combatant)]);
    const forgotten = [...spells.entries()].filter(([name]) => !done.has(`sustain:${name}`));
    if (!forgotten.length) return;
    const answer = await askOwner(actor, { kind: "sustainCheck", actor: actor.uuid, spells: forgotten.map(([name]) => name) }, 120_000);
    const ended = Array.isArray(answer) ? answer : [];
    const lines = [];
    for (const [name, uuids] of forgotten) {
        if (!ended.includes(name)) continue;
        for (const uuid of uuids) await fromUuidQuiet(uuid)?.delete?.().catch(() => {});
        lines.push(`<li>${esc(name)}</li>`);
    }
    if (lines.length) {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor }),
            content: `<div class="nga-note"><div class="nga-note-title">${esc(t("Care.SustainEnded", { name: actor.name }))}</div><ul class="nga-lines">${lines.join("")}</ul></div>`,
            flags: { [MOD]: { display: true } },
        }).catch(() => {});
    }
}

/** The caster's screen: which ones end? (Resolves to the names that end) */
onAsk("sustainCheck", async ({ actor, spells }) => {
    const doc = fromUuidQuiet(actor);
    const rows = spells.map((name, i) => `<label class="nga-check-row"><input type="checkbox" name="s${i}" value="${esc(name)}" checked> ${esc(name)}</label>`).join("");
    const result = await DialogV2()?.wait({
        window: { title: t("Care.SustainTitle", { name: doc?.name ?? "" }), icon: "fa-solid fa-hourglass-half" },
        content: `<p>${esc(t("Care.SustainAsk"))}</p><div class="nga-checks">${rows}</div>`,
        buttons: [
            { action: "end", label: t("Care.SustainEnd"), default: true, callback: (_e, button) => [...button.form.querySelectorAll("input:checked")].map((i) => i.value) },
            { action: "keep", label: t("Care.SustainKeep"), callback: () => [] },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => []);
    return Array.isArray(result) ? result : [];
});

/* -------------------------------------------- */
/*  End of an encounter                         */
/* -------------------------------------------- */

const isStance = (e) => traitsOf(e).includes("stance") || /^stance[-:]/i.test(e.system?.slug ?? e.slug ?? "") || /^Stance:/i.test(e.name ?? "");
const isRoundLong = (e) => {
    const d = e.system?.duration;
    return d && d.unit === "rounds" && !d.sustained;
};
const isRaisedShield = (e) => /raise-a-shield|^Effect: Raise a Shield/i.test(e.system?.slug ?? e.slug ?? e.name ?? "") || /Raise a Shield/i.test(e.name ?? "");

/** GM: what the fight leaves behind, by kind */
export function leftovers(combat) {
    const actors = new Set((combat?.combatants ?? []).map((c) => c.actor).filter(Boolean));
    const found = { stances: [], rounds: [], shields: [], areas: [] };
    for (const actor of actors) {
        for (const e of actor.itemTypes?.effect ?? []) {
            if (isRaisedShield(e)) found.shields.push(e);
            else if (isStance(e)) found.stances.push(e);
            else if (isRoundLong(e)) found.rounds.push(e);
        }
    }
    const scene = combat?.scene ?? canvas?.scene;
    for (const region of scene?.regions ?? []) {
        if (region.flags?.[MOD]?.placed || region.flags?.[SPELL_MOD]?.placed) found.areas.push(region);
    }
    return found;
}

/** GM: the encounter ended */
export async function onCombatEnd(combat) {
    if (!on("encounterCleanup") || !isActiveGM()) return;
    const found = leftovers(combat);
    const kinds = Object.entries(found).filter(([, list]) => list.length);
    if (!kinds.length) return;
    const rows = kinds.map(([kind, list]) => {
        const names = [...new Set(list.map((d) => d.name))].slice(0, 6).join(", ");
        return `<label class="nga-check-row"><input type="checkbox" name="${kind}" checked> <span><strong>${esc(t(`Care.Cleanup.${kind}`, { n: list.length }))}</strong><br><span class="nga-muted">${esc(names)}</span></span></label>`;
    }).join("");
    const picked = await DialogV2()?.wait({
        window: { title: t("Care.CleanupTitle"), icon: "fa-solid fa-broom" },
        content: `<p>${esc(t("Care.CleanupAsk"))}</p><div class="nga-checks">${rows}</div>`,
        buttons: [
            { action: "clear", label: t("Care.CleanupGo"), default: true, callback: (_e, button) => [...button.form.querySelectorAll("input:checked")].map((i) => i.name) },
            { action: "keep", label: t("Care.CleanupKeep"), callback: () => [] },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => []);
    if (!Array.isArray(picked) || !picked.length) return;
    let count = 0;
    for (const kind of picked) {
        for (const doc of found[kind] ?? []) {
            await doc.delete?.().then(() => count++).catch(() => {});
        }
    }
    ui.notifications?.info(t("Care.CleanupDone", { n: count }));
}

/* -------------------------------------------- */
/*  Assisted recovery from persistent damage    */
/* -------------------------------------------- */

/** Every client: buttons on the persistent damage card this module applied */
export function onRender(message, html) {
    if (!on("assistedRecovery")) return;
    if (!message.flags?.[MOD]?.persistentApplied) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root || root.querySelector(".nga-assist")) return;
    const conditionUuid = message.flags?.pf2e?.origin?.uuid;
    const condition = fromUuidQuiet(conditionUuid);
    if (!condition?.actor) return;
    // Anyone with a character can help; the GM too
    if (!game.user.isGM && !game.user.character) return;
    const bar = document.createElement("div");
    bar.className = "nga-assist nga-note";
    bar.innerHTML = `<div class="nga-note-title">${esc(t("Care.AssistTitle"))}</div>
<div class="nga-assist-buttons"><button type="button" class="nga-save-button nga-assist-roll" data-dc="15" data-tooltip="${esc(t("Care.AssistRollHint"))}">${esc(t("Care.AssistRoll"))}</button>
<button type="button" class="nga-save-button nga-assist-roll" data-dc="10" data-tooltip="${esc(t("Care.AssistGoodHint"))}">${esc(t("Care.AssistGood"))}</button>
<button type="button" class="nga-save-button nga-assist-end" data-tooltip="${esc(t("Care.AssistEndHint"))}">${esc(t("Care.AssistEnd"))}</button></div>`;
    for (const button of bar.querySelectorAll(".nga-assist-roll")) {
        button.addEventListener("click", (event) => {
            event.preventDefault();
            asGM({ action: "ngaAssist", condition: conditionUuid, mode: "roll", dc: Number(event.currentTarget.dataset.dc) || 15, helper: game.user.character?.name ?? game.user.name });
        });
    }
    bar.querySelector(".nga-assist-end").addEventListener("click", (event) => {
        event.preventDefault();
        asGM({ action: "ngaAssist", condition: conditionUuid, mode: "end", helper: game.user.character?.name ?? game.user.name });
    });
    (root.querySelector(".message-content") ?? root).appendChild(bar);
}

onGM("ngaAssist", async ({ condition, mode, dc = 15, helper }) => {
    const doc = await fromUuid(condition).catch(() => null);
    if (!doc?.actor) {
        ui.notifications?.info(t("Care.AssistGone"));
        return false;
    }
    const actor = doc.actor;
    if (mode === "end") {
        await doc.delete();
        await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<div class="nga-note"><p>${esc(t("Care.AssistEnded", { helper, name: doc.name, target: actor.name }))}</p></div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
        return true;
    }
    const roll = await new Roll("1d20").evaluate();
    const ok = roll.total >= dc;
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `<div class="nga-flavor">${esc(t("Care.AssistFlavor", { helper, name: doc.name, dc }))}: ${esc(ok ? t("Care.AssistSuccess") : t("Care.AssistFailure"))}</div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    if (ok) await doc.delete();
    return ok;
});

export const _test = { sustainedBy, leftovers };
