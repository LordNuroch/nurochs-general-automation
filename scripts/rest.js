/**
 * Take 10 minutes (GM tool). Asks every party member what they do (Treat Wounds, Refocus, Repair, something else),
 * does it on their own screen (the Treat Wounds automation heals the patients), then moves the world clock 10 minutes
 * on, so effects that run out in that time end. A card lists what everyone did.
 */

import { MOD, setting, t, warn, esc, onAsk, askOwner } from "./util.js";

const on = () => setting("enabled") !== false && setting("tenMinuteRest") !== false;
const DialogV2 = () => foundry.applications?.api?.DialogV2;
let resting = false;

/** Who rests: the party (or, with no party, every player character on the scene) */
function restersOf() {
    const party = game.actors?.party?.members ?? [];
    if (party.length) return party.filter((a) => a.isOfType?.("character", "npc", "familiar"));
    return (canvas?.scene?.tokens ?? []).map((tk) => tk.actor).filter((a) => a?.hasPlayerOwner && a.isOfType?.("character"));
}

export async function takeTenMinutes() {
    if (!game.user.isGM || !on() || resting) return;
    if (game.combat?.started) {
        ui.notifications?.warn(t("Rest.InCombat"));
        return;
    }
    const actors = restersOf();
    if (!actors.length) {
        ui.notifications?.warn(t("Rest.NoOne"));
        return;
    }
    resting = true;
    try {
        ui.notifications?.info(t("Rest.Asking", { n: actors.length }));
        const answers = await Promise.all(actors.map((a) => askOwner(a, { kind: "tenMinutes", actor: a.uuid }, 180_000).catch(() => null)));
        await game.time?.advance?.(600);
        const lines = actors.map((a, i) => `<li><strong>${esc(a.name)}</strong>: ${esc(answers[i] ?? t("Rest.NoAnswer"))}</li>`).join("");
        await ChatMessage.create({
            content: `<div class="nga-note"><div class="nga-note-title">${esc(t("Rest.Title"))}</div><ul class="nga-lines">${lines}</ul><p class="nga-muted">${esc(t("Rest.Clock"))}</p></div>`,
            flags: { [MOD]: { display: true } },
        }).catch(() => {});
    } finally {
        resting = false;
    }
}

/** The character's screen: what do they do? Resolves to a short line for the card */
onAsk("tenMinutes", async ({ actor }) => {
    const doc = await fromUuid(actor).catch(() => null);
    if (!doc) return null;
    const focus = doc.system?.resources?.focus;
    const canRefocus = focus && (focus.max ?? 0) > 0 && (focus.value ?? 0) < focus.max;
    const buttons = [
        { action: "treat", label: t("Rest.TreatWounds"), icon: "fa-solid fa-kit-medical", default: true, callback: () => "treat" },
        ...(canRefocus ? [{ action: "refocus", label: t("Rest.Refocus"), icon: "fa-solid fa-brain", callback: () => "refocus" }] : []),
        { action: "repair", label: t("Rest.Repair"), icon: "fa-solid fa-hammer", callback: () => "repair" },
        { action: "other", label: t("Rest.Other"), callback: () => "other" },
    ];
    const pick = await DialogV2()?.wait({
        window: { title: t("Rest.AskTitle", { name: doc.name }), icon: "fa-solid fa-mug-hot" },
        content: `<p>${esc(t("Rest.Ask"))}</p>`,
        buttons,
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    try {
        if (pick === "treat") {
            const action = game.pf2e?.actions?.get?.("treat-wounds");
            if (action?.use) await action.use({ actors: [doc] });
            else await game.pf2e?.actions?.treatWounds?.({ actors: [doc] });
            return t("Rest.DidTreat");
        }
        if (pick === "refocus") {
            // A bard's Inspirational Focus refills the whole pool
            const full = (doc.itemTypes?.feat ?? []).some((f) => (f.slug ?? f.system?.slug) === "inspirational-focus");
            const next = full ? focus.max : Math.min(focus.max, (focus.value ?? 0) + 1);
            await doc.update({ "system.resources.focus.value": next });
            return t("Rest.DidRefocus", { n: next, max: focus.max });
        }
        if (pick === "repair") {
            const action = game.pf2e?.actions?.get?.("repair");
            if (action?.use) await action.use({ actors: [doc] });
            else await game.pf2e?.actions?.repair?.({ actors: [doc] });
            return t("Rest.DidRepair");
        }
    } catch (err) {
        warn("Take 10 minutes", err);
    }
    return pick === "other" ? t("Rest.DidOther") : t("Rest.NoAnswer");
});

/** The GM's token tools: "Take 10 minutes" */
export function onSceneControls(controls) {
    if (!game.user.isGM || !on()) return;
    const tokens = controls?.tokens ?? controls?.token ?? (Array.isArray(controls) ? controls.find((c) => c.name === "token" || c.name === "tokens") : null);
    if (!tokens?.tools) return;
    const tool = { name: "ngaTenMinutes", title: t("Rest.Tool"), icon: "fa-solid fa-mug-hot", button: true, visible: true };
    if (Array.isArray(tokens.tools)) tokens.tools.push({ ...tool, onClick: () => takeTenMinutes() });
    else tokens.tools.ngaTenMinutes = { ...tool, order: Object.keys(tokens.tools).length, onChange: () => takeTenMinutes() };
}
