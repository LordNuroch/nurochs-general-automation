/**
 * Readied actions. When a creature uses Ready, its player says what the trigger is and what they'll do. Their token
 * shows a "Readied" effect, the Ready card shows the trigger and a **Use it now** button, and the effect ends at the
 * start of their next turn if it wasn't used. Using it spends their reaction (Reaction Automation tracks it, and takes
 * the readied action away if their reaction goes on something else first). A readied Strike is rolled from the
 * button; a readied spell or anything else is the player's to do, with the reaction spent.
 */

import { MOD, setting, t, warn, esc } from "./util.js";

const REACT = "pf2e-shield-block-prompt";
const on = () => setting("enabled") !== false && setting("readiedActions") !== false;
const DialogV2 = () => foundry.applications?.api?.DialogV2;
const slugOf = (item) => item?.slug ?? item?.system?.slug ?? String(item?.name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const reactApi = () => (game.modules.get(REACT)?.active ? game.modules.get(REACT).api ?? null : null);
const CHOICES = ["strike", "stride", "spell", "shield", "other"];

const readiedEffect = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.readied);

/** The author's client: a Ready card was posted */
export async function onReadyCard(message) {
    if (!on()) return;
    const item = message.item;
    const actor = message.actor ?? item?.actor;
    if (!item || !actor?.isOwner || slugOf(item) !== "ready" || message.flags?.pf2e?.context?.type) return;
    const answer = await DialogV2()?.wait({
        window: { title: t("Ready.Title", { name: actor.name }), icon: "fa-solid fa-hourglass-start" },
        content: `<div class="form-group"><label>${esc(t("Ready.Trigger"))}</label><input type="text" name="trigger" placeholder="${esc(t("Ready.TriggerHint"))}"></div>
<div class="form-group"><label>${esc(t("Ready.Action"))}</label><select name="action">${CHOICES.map((c) => `<option value="${c}">${esc(t(`Ready.Choice.${c}`))}</option>`).join("")}</select></div>
<div class="form-group"><label>${esc(t("Ready.Detail"))}</label><input type="text" name="detail" placeholder="${esc(t("Ready.DetailHint"))}"></div>`,
        buttons: [
            { action: "ok", label: t("Ready.Save"), default: true, callback: (_e, b) => ({ trigger: b.form.querySelector('[name="trigger"]').value.trim(), action: b.form.querySelector('[name="action"]').value, detail: b.form.querySelector('[name="detail"]').value.trim() }) },
            { action: "cancel", label: t("Ready.Skip"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!answer) return;
    const old = readiedEffect(actor);
    if (old) await old.delete().catch(() => {});
    const what = answer.detail ? `${t(`Ready.Choice.${answer.action}`)}: ${answer.detail}` : t(`Ready.Choice.${answer.action}`);
    await actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("Ready.Effect", { what }),
        img: "icons/svg/clockwork.svg",
        system: {
            description: { value: `<p><strong>${esc(t("Ready.Trigger"))}:</strong> ${esc(answer.trigger || "—")}</p><p><strong>${esc(t("Ready.Action"))}:</strong> ${esc(what)}</p>` },
            duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false },
            tokenIcon: { show: true },
        },
        flags: { [MOD]: { readied: { card: message.id, action: answer.action, trigger: answer.trigger, what } } },
    }]).catch((err) => warn("Ready", err));
    await message.update({ [`flags.${MOD}.readied`]: { actor: actor.uuid, action: answer.action, trigger: answer.trigger, what, state: "waiting" } }).catch(() => {});
}

/** Every client: the trigger and the Use button on the Ready card */
export function onRender(message, html) {
    const data = message.flags?.[MOD]?.readied;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!data || !root || root.querySelector(".nga-ready")) return;
    const actor = fromUuidSync(data.actor);
    const live = data.state === "waiting" && !!readiedEffect(actor);
    const state = data.state === "used" ? t("Ready.Used") : live ? t("Ready.Waiting") : t("Ready.Ended");
    const div = document.createElement("div");
    div.className = "nga-note nga-ready";
    div.innerHTML = `<div class="nga-note-title">${esc(t("Ready.CardTitle"))}</div>
<ul class="nga-lines"><li><strong>${esc(t("Ready.Trigger"))}:</strong> ${esc(data.trigger || "—")}</li><li><strong>${esc(t("Ready.Action"))}:</strong> ${esc(data.what)}</li></ul>
<div class="nga-ready-foot"><span class="nga-chip ${live ? "nga-chip-success" : "nga-chip-neutral"}">${esc(state)}</span>${live && (actor?.isOwner || game.user.isGM) ? `<button type="button" class="nga-save-button nga-ready-use">${esc(t("Ready.Use"))}</button>` : ""}</div>`;
    div.querySelector(".nga-ready-use")?.addEventListener("click", (event) => {
        event.preventDefault();
        useReadied(message).catch((err) => warn("Ready", err));
    });
    (root.querySelector(".message-content") ?? root).appendChild(div);
}

/** Use it: the reaction is spent, a readied Strike is rolled, the effect comes off */
export async function useReadied(message) {
    const data = message.flags?.[MOD]?.readied;
    const actor = data ? await fromUuid(data.actor).catch(() => null) : null;
    if (!actor) return;
    const api = reactApi();
    if (api?.isReactionAvailable && game.combat?.started && !api.isReactionAvailable(actor, "general")) {
        ui.notifications?.warn(t("Ready.NoReaction", { name: actor.name }));
        return;
    }
    const effect = readiedEffect(actor);
    // Mark it used first, so Reaction Automation doesn't treat the spent reaction as losing the readied action
    if (effect) await effect.setFlag(MOD, "readied", { ...effect.flags[MOD].readied, using: true }).catch(() => {});
    await Promise.resolve(api?.markReactionUsed?.(actor, "general", t("Ready.Reaction"))).catch(() => {});
    if (effect) await effect.delete().catch(() => {});
    if (message.isOwner) await message.update({ [`flags.${MOD}.readied.state`]: "used" }).catch(() => {});
    if (data.action === "strike") {
        const strikes = (actor.system?.actions ?? []).filter((s) => s.type === "strike" && s.ready !== false && s.variants?.length).slice(0, 4);
        if (!strikes.length) return;
        const pick = strikes.length === 1 ? strikes[0] : await DialogV2()?.wait({
            window: { title: t("Ready.StrikeTitle"), icon: "fa-solid fa-swords" },
            content: `<p>${esc(t("Ready.StrikeAsk"))}</p>`,
            buttons: strikes.map((s, i) => ({ action: `s${i}`, label: s.label ?? s.item?.name, default: i === 0, callback: () => s })),
            rejectClose: false,
            modal: false,
        }).catch(() => null);
        // Out of your turn, a readied Strike uses your current multiple attack penalty: none
        await pick?.variants?.[0]?.roll?.({ event: new MouseEvent("click") });
    } else if (data.action === "shield") {
        await (game.pf2e?.actions?.raiseAShield?.({ actors: [actor] }) ?? game.pf2e?.actions?.get?.("raise-a-shield")?.use?.({ actors: [actor] }));
    } else {
        await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<div class="nga-note"><p>${esc(t("Ready.UsedNote", { name: actor.name, what: data.what }))}</p></div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    }
}

export const _test = { readiedEffect };
