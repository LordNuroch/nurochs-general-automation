/**
 * Damage and targets on chat cards (what PF2e Target Helper did, folded in):
 *
 * - Damage rows: a damage card gets a row per target with ½, ×1, ×2 and Heal buttons. When the damage comes with a
 *   basic save (a spell, Breath Weapon, any action or feat with a basic @Check), each row's suggested button follows
 *   that creature's result. Rows say when damage was applied (by a button, Spell Automation or auto-apply). Area
 *   damage gets a total once every row is applied. The system's own damage buttons are hidden while rows show.
 * - Auto-apply damage: off, the GM's rolls only, to NPCs only, or everything. It waits for a basic save's result.
 *   Spells are left to Spell Automation.
 * - Strike damage on a hit: rolled for the attacker (everyone, NPCs only, or NPCs with players asked).
 * - Secret actions with saves: a blind or GM-only action card from a visible token posts a public stand-in, so the
 *   saves can still be shown and rolled.
 * - Set targets: the GM (or the card's author) can change the targets of a damage or save card after it's posted.
 * - Saving throw on an item: a GM button on feat and ability sheets adds a save to an item whose text has none.
 */

import { MOD, SPELL_MOD, CLASS_MOD, setting, t, esc, warn, isActiveGM, asGM, onGM, isPlayerCreature } from "./util.js";

const E = () => globalThis.NurochEngine;
const ctxOf = (m) => m?.flags?.pf2e?.context ?? null;
const MULT = { half: 0.5, full: 1, double: 2, heal: -1, none: 0 };
const FROM_SAVE = { criticalSuccess: "none", success: "half", failure: "full", criticalFailure: "double" };

/* -------------------------------------------- */
/*  Which damage cards, which targets           */
/* -------------------------------------------- */

const isDisplay = (m) => !!(m?.flags?.[MOD]?.display || m?.flags?.[SPELL_MOD]?.display || m?.flags?.[CLASS_MOD]?.display);

export function isRowCard(message) {
    if (ctxOf(message)?.type !== "damage-roll" || isDisplay(message)) return false;
    if (message.item?.type === "condition") return false; // persistent damage at the end of a turn
    return !!message.rolls?.[0];
}

/** The card that started it (the spell cast, the action or feat card) */
export function groupFor(message) {
    const engine = E();
    if (!engine) return null;
    if (engine.isSpellMessage(message)) {
        const group = engine.groupOf(message);
        return group === message ? null : group;
    }
    return engine.groupOfAny(message) ?? null;
}

const isStrike = (message) => ["weapon", "melee"].includes(message.item?.type) && !message.item?.system?.area;

/** Targets of a damage card: changed by hand, the Strike's target, else the card that started it, else at roll time */
export function rowTargets(message) {
    const engine = E();
    if (!engine) return [];
    const own = message.flags?.[MOD]?.rowTargets;
    if (Array.isArray(own)) return engine.resolveTokens(own);
    const ctxTarget = ctxOf(message)?.target?.token;
    if (isStrike(message) && ctxTarget) return engine.resolveTokens([ctxTarget]);
    const group = groupFor(message);
    const fromGroup = group ? engine.targetsFor(group, group) : [];
    return fromGroup.length ? fromGroup : engine.targetsFor(message, message);
}

/** The basic save behind this damage, if any: { request, group } */
function basicSave(message) {
    const group = groupFor(message);
    if (!group) return null;
    const request = E()?.saveRequestsOf(group)?.[0];
    return request?.basic ? { request, group } : null;
}

/** One row's state: the save result, the suggested button and what was applied */
export function rowState(message, token, save = basicSave(message)) {
    const result = save ? E()?.saveFor(save.group, token)?.outcome ?? null : null;
    const applied = message.flags?.[MOD]?.applied?.[token.id] ?? null;
    const suggested = save ? (result ? FROM_SAVE[result] : null) : "full";
    return { result, applied, suggested, waiting: !!save && !result };
}

/* -------------------------------------------- */
/*  Applying                                    */
/* -------------------------------------------- */

/** GM: apply one row ("half", "full", "double", "heal") */
export async function applyRow({ messageId, tokenUuid, how }) {
    const message = game.messages.get(messageId);
    const token = fromUuidSync(tokenUuid);
    const roll = message?.rolls?.[0];
    if (!message || !token?.actor || !roll || !(how in MULT)) return false;
    if (how === "none") {
        await E()?.markApplied(message, token, { amount: 0, how });
        return true;
    }
    if (how === "heal") {
        await token.actor.applyDamage({ damage: -Math.abs(roll.total), token, skipIWR: true, rollOptions: new Set(), shieldBlockRequest: false });
        await E()?.markApplied(message, token, { amount: -Math.abs(roll.total), how });
        return true;
    }
    const damage = MULT[how] === 1 ? roll : roll.alter(MULT[how], 0);
    await E()?.applyRoll(damage, token, { message, how });
    return true;
}
onGM("ngaApplyRow", applyRow);

/** GM: change a card's targets ({ messageId, targets: [token uuids] }) */
onGM("ngaRetarget", async ({ messageId, targets }) => {
    const message = game.messages.get(messageId);
    if (!message || !Array.isArray(targets)) return false;
    const update = {};
    if (isRowCard(message)) update[`flags.${MOD}.rowTargets`] = targets;
    else {
        update[`flags.${MOD}.targets`] = targets;
        // Saves of creatures no longer targeted come off the card
        const keep = new Set(targets.map((u) => fromUuidSync(u)?.id).filter(Boolean));
        for (const id of Object.keys(message.flags?.[MOD]?.saves ?? {})) if (!keep.has(id)) update[`flags.${MOD}.saves.-=${id}`] = null;
    }
    await message.update(update);
    return true;
});

/* -------------------------------------------- */
/*  Rendering                                   */
/* -------------------------------------------- */

const canManage = (message) => game.user.isGM || message.isAuthor;

export function onRender(message, html) {
    if (setting("enabled") === false) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    try {
        if (isRowCard(message) && setting("damageRows") !== false) renderRows(message, root);
        else renderRetarget(message, root);
    } catch (err) {
        warn("Damage rows", err);
    }
}

function renderRows(message, root) {
    const targets = rowTargets(message).filter((tok) => game.user.isGM || !tok.hidden);
    if (!targets.length) return;
    const save = basicSave(message);
    const manage = canManage(message);
    const total = message.rolls[0].total;
    const label = (how) => t(`Rows.${how}`);
    const rows = targets.map((token) => {
        const state = rowState(message, token, save);
        const chip = state.result ? `<span class="nga-chip nga-chip-${esc(state.result)}">${esc(E()?.degreeLabel(state.result) ?? state.result)}</span>` : state.waiting ? `<span class="nga-row-wait">${esc(t("Rows.Waiting"))}</span>` : "";
        const done = state.applied ? `<span class="nga-row-done" data-tooltip="${esc(label(state.applied.how ?? "full"))}">${esc(t("Rows.Applied", { n: state.applied.amount ?? 0 }))}</span>` : "";
        const buttons = manage
            ? ["half", "full", "double", "heal"].map((how) => `<button type="button" class="nga-row-btn${state.suggested === how ? " nga-suggested" : ""}" data-nga-row="${how}" data-token="${esc(token.uuid)}" data-tooltip="${esc(label(how))}">${esc(t(`Rows.Short.${how}`))}</button>`).join("")
            : "";
        return `<div class="nga-row${state.applied ? " nga-applied" : ""}"><img src="${esc(token.texture?.src ?? token.actor?.img ?? "")}" alt=""><span class="nga-row-name">${esc(token.name)}</span>${chip}${done}<span class="nga-row-btns">${buttons}</span></div>`;
    });
    let footer = "";
    const area = !!(groupFor(message)?.item?.system?.area ?? message.item?.system?.area);
    if (area && setting("damageTotal") !== false) {
        const applied = targets.map((tok) => message.flags?.[MOD]?.applied?.[tok.id]).filter(Boolean);
        if (applied.length === targets.length) footer = `<div class="nga-row-total">${esc(t("Rows.Total", { n: applied.reduce((a, b) => a + Math.max(0, b.amount ?? 0), 0), each: total }))}</div>`;
    }
    const retarget = manage ? `<button type="button" class="nga-retarget" data-tooltip="${esc(t("Rows.RetargetHint"))}"><i class="fa-solid fa-crosshairs"></i> ${esc(t("Rows.Retarget"))}</button>` : "";
    const section = document.createElement("section");
    section.className = "nga-damage-rows";
    section.innerHTML = `<header>${esc(t("Rows.Title"))}${retarget}</header>${rows.join("")}${footer}`;
    const content = root.querySelector(".message-content") ?? root;
    content.append(section);
    if (setting("hideSystemDamageButtons") !== false) for (const el of root.querySelectorAll("section.damage-application")) el.style.display = "none";
    section.addEventListener("click", (event) => {
        const button = event.target.closest("button");
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        if (button.classList.contains("nga-retarget")) return retargetFromSelection(message);
        const how = button.dataset.ngaRow;
        if (how) asGM({ action: "ngaApplyRow", messageId: message.id, tokenUuid: button.dataset.token, how });
    });
}

/** A card that asks for saves: a "Set targets" button for the GM and the card's author */
function renderRetarget(message, root) {
    const engine = E();
    if (!engine || !canManage(message) || setting("retargetButton") === false) return;
    if (!engine.isUseMessage(message) || message.flags?.[MOD]?.proxyOf) return;
    if (!engine.saveRequestsOf(message).length) return;
    const div = document.createElement("div");
    div.className = "nga-retarget-bar";
    div.innerHTML = `<button type="button" class="nga-retarget" data-tooltip="${esc(t("Rows.RetargetHint"))}"><i class="fa-solid fa-crosshairs"></i> ${esc(t("Rows.Retarget"))}</button>`;
    (root.querySelector(".message-content") ?? root).append(div);
    div.querySelector("button").addEventListener("click", (event) => {
        event.preventDefault();
        retargetFromSelection(message);
    });
}

function retargetFromSelection(message) {
    const targets = [...(game.user.targets ?? [])].map((tok) => tok.document?.uuid).filter(Boolean);
    if (!targets.length) {
        ui.notifications.warn(t("Rows.NoTargets"));
        return;
    }
    asGM({ action: "ngaRetarget", messageId: message.id, targets });
}

/* -------------------------------------------- */
/*  Auto-apply                                  */
/* -------------------------------------------- */

const autoApplied = new Set();

/** GM: apply a damage card's rows by the auto-apply setting */
export async function autoApply(message) {
    const mode = setting("autoApplyDamage");
    if (!isActiveGM() || !mode || mode === "off" || !isRowCard(message)) return;
    if (E()?.isSpellMessage(message) && game.modules.get(SPELL_MOD)?.active) return; // Spell Automation applies spells
    if (mode === "gm" && !message.author?.isGM) return;
    const save = basicSave(message);
    for (const token of rowTargets(message)) {
        if (mode === "npc" && isPlayerCreature(token.actor)) continue;
        const key = `${message.id}|${token.id}`;
        if (autoApplied.has(key)) continue;
        const state = rowState(message, token, save);
        if (state.applied || state.waiting || !state.suggested) continue;
        autoApplied.add(key);
        try {
            await applyRow({ messageId: message.id, tokenUuid: token.uuid, how: state.suggested });
        } catch (err) {
            warn("Auto-apply", err);
        }
    }
}

/** Damage cards that belong to this card (to re-render, or to apply once saves are in) */
function damageCardsOf(group) {
    const list = game.messages.contents;
    const start = list.indexOf(group);
    if (start < 0) return [];
    return list.slice(start + 1, start + 40).filter((m) => isRowCard(m) && groupFor(m) === group);
}

/* -------------------------------------------- */
/*  Strike damage on a hit (attacker's client)  */
/* -------------------------------------------- */

export async function onAttackRoll(message, userId) {
    const mode = setting("autoRollStrikeDamage");
    if (!mode || mode === "off" || userId !== game.user.id) return;
    const ctx = ctxOf(message);
    if (ctx?.type !== "attack-roll" || !["success", "criticalSuccess"].includes(ctx.outcome)) return;
    if (!["weapon", "melee"].includes(message.item?.type)) return;
    const npc = !message.actor?.hasPlayerOwner;
    if (mode === "npc" && !npc) return;
    if (mode === "notPc") {
        const targetActor = ctx.target?.token ? fromUuidSync(ctx.target.token)?.actor : null;
        if (!targetActor || isPlayerCreature(targetActor)) return;
    }
    // Give the flat check (concealed, hidden) a moment to land
    await new Promise((r) => setTimeout(r, 400));
    const live = game.messages.get(message.id) ?? message;
    if (live.flags?.[MOD]?.lost || live.flags?.pf2e?.flatCheck?.result === "fail") return;
    const target = ctx.target?.token;
    if (target && (live.flags?.[MOD]?.flatFailed ?? []).includes(target)) return;
    if (mode === "npcAsk" && !npc) {
        const yes = await foundry.applications.api.DialogV2.confirm({
            window: { title: t("Rows.RollDamageTitle") },
            content: `<p>${esc(t("Rows.RollDamage", { item: message.item?.name ?? "" }))}</p>`,
            rejectClose: false,
            modal: false,
        }).catch(() => false);
        if (!yes) return;
    }
    const strike = live._attack ?? live._strike;
    const method = ctx.outcome === "criticalSuccess" ? "critical" : "damage";
    if (typeof strike?.[method] !== "function") return;
    try {
        await strike[method]({ event: null, checkContext: ctx, target: live.target?.token?.object ?? null, altUsage: ctx.altUsage ?? null, mapIncreases: ctx.mapIncreases ?? null });
    } catch (err) {
        warn("Strike damage", err);
    }
}

/* -------------------------------------------- */
/*  Secret actions with saves                   */
/* -------------------------------------------- */

function isSecretCard(message) {
    if (!message.whisper?.length && !message.blind) return false;
    const gmOnly = message.blind || message.whisper.every((id) => game.users.get(id)?.isGM);
    if (!gmOnly) return false;
    const token = message.token;
    return !!token && !token.hidden && !!message.author?.isGM;
}

/** GM: a secret action card that asks for saves gets a public stand-in with the saves on it */
export async function onSecretCard(message) {
    if (!isActiveGM() || setting("secretActionCards") === false) return;
    const engine = E();
    if (!engine?.isUseMessage(message) || message.flags?.[MOD]?.proxyOf || message.flags?.[MOD]?.proxy) return;
    if (!isSecretCard(message) || !engine.saveRequestsOf(message).length) return;
    const traits = (message.item?.system?.traits?.value ?? []).map((tr) => `<span class="tag">${esc(game.i18n.localize(CONFIG.PF2E?.actionTraits?.[tr] ?? CONFIG.PF2E?.featTraits?.[tr] ?? tr))}</span>`).join("");
    const requests = engine.saveRequestsOf(message).map(({ item, ...r }) => ({ ...r, itemUuid: null, itemName: null }));
    const proxy = await ChatMessage.create({
        speaker: { scene: message.speaker?.scene ?? null, alias: t("SecretAction.Someone") },
        content: `<div class="nga-secret-card"><div class="tags paizo-style">${traits}</div><hr><p>${esc(t("SecretAction.Used"))}</p></div>`,
        flags: { [MOD]: { proxyOf: message.id, display: true, targets: message.flags?.[MOD]?.targets ?? [], saveRequests: requests, saves: engine.storedSaves(message) } },
    });
    if (proxy) await message.update({ [`flags.${MOD}.proxy`]: proxy.id });
}

/** GM: keep the stand-in's saves and the secret card's saves the same, both ways */
async function mirrorSaves(message) {
    const engine = E();
    const otherId = message.flags?.[MOD]?.proxy ?? message.flags?.[MOD]?.proxyOf;
    const other = otherId ? game.messages.get(otherId) : null;
    if (!engine || !other) return;
    const mine = message.flags?.[MOD]?.saves ?? {};
    const theirs = other.flags?.[MOD]?.saves ?? {};
    const update = {};
    // The secret card's targets (set when its area is placed) go to the stand-in
    const targets = message.flags?.[MOD]?.proxy ? message.flags?.[MOD]?.targets ?? [] : null;
    if (targets && JSON.stringify(targets) !== JSON.stringify(other.flags?.[MOD]?.targets ?? [])) update[`flags.${MOD}.targets`] = targets;
    if (JSON.stringify(mine) !== JSON.stringify(theirs)) update[`flags.${MOD}.saves`] = mine;
    else if (!Object.keys(update).length) return;
    if (update[`flags.${MOD}.saves`]) for (const id of Object.keys(theirs)) if (!(id in mine)) update[`flags.${MOD}.saves.-=${id}`] = null;
    await other.update(update);
}

/* -------------------------------------------- */
/*  A saving throw on an item (GM)              */
/* -------------------------------------------- */

export function onSheetHeaderButtons(app, buttons) {
    if (!game.user.isGM || setting("itemSaveButton") === false) return;
    const item = app?.item ?? app?.document ?? app?.object;
    if (!item || !["feat", "action"].includes(item.type)) return;
    buttons.unshift({ label: t("ItemSave.Button"), class: `${MOD}-item-save`, icon: "fa-solid fa-dice-d20", onclick: () => openItemSave(item) });
}

export async function openItemSave(item) {
    const current = item.flags?.[MOD]?.save ?? {};
    const stats = ["", "fortitude", "reflex", "will"];
    const statLabel = (s) => (s ? game.i18n.localize(CONFIG.PF2E?.saves?.[s] ?? s) : t("ItemSave.None"));
    const dcValue = current.dc ?? "class";
    const content = `<p>${esc(t("ItemSave.Hint"))}</p>
        <div class="form-group"><label>${esc(t("ItemSave.Save"))}</label><select name="statistic">${stats.map((s) => `<option value="${s}"${(current.statistic ?? "") === s ? " selected" : ""}>${esc(statLabel(s))}</option>`).join("")}</select></div>
        <div class="form-group"><label>${esc(t("ItemSave.DC"))}</label><input type="text" name="dc" value="${esc(dcValue)}" placeholder="class"></div>
        <p class="hint">${esc(t("ItemSave.DCHint"))}</p>
        <div class="form-group"><label>${esc(t("ItemSave.Basic"))}</label><input type="checkbox" name="basic"${current.basic ? " checked" : ""}></div>`;
    const data = await foundry.applications.api.DialogV2.prompt({
        window: { title: t("ItemSave.Title", { name: item.name }) },
        content,
        ok: { label: t("ItemSave.Save"), callback: (_event, button) => new foundry.applications.ux.FormDataExtended(button.form).object },
        rejectClose: false,
    }).catch(() => null);
    if (!data) return;
    if (!data.statistic) {
        await item.unsetFlag(MOD, "save");
        return;
    }
    const raw = String(data.dc ?? "").trim().toLowerCase();
    const dc = /^\d+$/.test(raw) ? Number(raw) : raw === "spell" ? "spell" : "class";
    await item.setFlag(MOD, "save", { statistic: data.statistic, dc, basic: !!data.basic });
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

/** This user's damage card: remember who was targeted when it was rolled (for damage that isn't a Strike) */
export function onPreCreate(message, userId) {
    if (userId !== game.user.id || ctxOf(message)?.type !== "damage-roll") return;
    if (message.flags?.[MOD]?.targets) return;
    const targets = [...(game.user.targets ?? [])].map((tok) => tok.document?.uuid).filter(Boolean);
    if (targets.length > 1) message.updateSource({ [`flags.${MOD}.targets`]: targets });
}

export async function onCreate(message, userId) {
    await onAttackRoll(message, userId).catch((err) => warn("Strike damage", err));
    if (!isActiveGM()) return;
    await onSecretCard(message).catch((err) => warn("Secret action", err));
    if (isRowCard(message)) await autoApply(message);
    // A save card (system save messages): its damage cards may be waiting for it
    if (ctxOf(message)?.type === "saving-throw") {
        const group = groupFor(message);
        if (group) for (const card of damageCardsOf(group)) await autoApply(card);
    }
}

export async function onUpdate(message, changes) {
    if (isActiveGM() && changes?.flags?.[MOD]?.targets && message.flags?.[MOD]?.proxy) await mirrorSaves(message).catch((err) => warn("Secret action", err));
    const saves = changes?.flags?.[MOD]?.saves || changes?.flags?.[SPELL_MOD]?.saves || changes?.flags?.[CLASS_MOD]?.saves;
    if (!saves) return;
    // Everyone: rows on this card's damage cards follow the new results
    for (const card of damageCardsOf(message)) {
        try {
            ui.chat?.updateMessage?.(card);
        } catch {
            /* not rendered */
        }
    }
    if (!isActiveGM()) return;
    await mirrorSaves(message).catch((err) => warn("Secret action", err));
    for (const card of damageCardsOf(message)) await autoApply(card);
}

export const _test = { MULT, FROM_SAVE, isSecretCard, basicSave, autoApplied, mirrorSaves };
