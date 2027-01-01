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
 * - Follow my targets: your newest save or damage card takes the creatures you target, until a save is rolled,
 *   damage is applied, an area picked its targets, or you used Set targets.
 * - Saving throw on an item: a GM button on feat and ability sheets adds a save to an item whose text has none.
 */

import * as ClassGate from "./class-gate.js";
import { automationOn } from "./per-character.js";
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

/** The save behind this damage, if any: { request, group, item } (basic or not) */
function basicSave(message) {
    const group = groupFor(message);
    if (!group) return null;
    const request = E()?.saveRequestsOf(group)?.[0];
    return request ? { request, group, item: group.item ?? message.item ?? null } : null;
}

const DEGREE_HEAD = { criticalSuccess: "Critical Success", success: "Success", failure: "Failure", criticalFailure: "Critical Failure" };

/** A save that isn't basic: the damage for a result, read from that result's line ("half damage", "unaffected") */
export function damageFromText(item, result) {
    const html = String(E()?.rawDescription?.(item) ?? item?.system?.description?.value ?? "");
    const head = DEGREE_HEAD[result];
    if (!head) return null;
    const m = html.match(new RegExp(`<strong>\\s*${head}\\s*</strong>([\\s\\S]*?)(?=<strong>\\s*(?:Critical Success|Success|Failure|Critical Failure|Heightened)|<hr|$)`, "i"));
    if (!m) return null;
    const line = m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toLowerCase();
    if (/\bunaffected\b|\bno damage\b|\btakes? no\b/.test(line)) return "none";
    if (/\bhalf (?:the )?damage\b/.test(line)) return "half";
    if (/\bdouble (?:the )?damage\b/.test(line)) return "double";
    if (/\bfull damage\b|\btakes? (?:the )?damage\b/.test(line)) return "full";
    return null;
}

const isHealingRoll = (roll) => !!roll?.kinds && !roll.kinds.has?.("damage") && roll.kinds.has?.("healing");

/** The card's rolls: the main damage, and splash damage for creatures next to the target (bombs) */
export function rollsOf(message) {
    const rolls = message.rolls ?? [];
    const mainIndex = Math.max(0, rolls.findIndex((r) => !r?.options?.splashOnly));
    const splashIndex = rolls.findIndex((r) => r?.options?.splashOnly);
    return { main: rolls[mainIndex], mainIndex, splash: splashIndex >= 0 ? rolls[splashIndex] : null, splashIndex };
}

/** Splash targets: the creatures within 5 feet of the Strike's target (or the target alone for a bomber's "splash only the target") */
export function splashTargets(message) {
    if (!rollsOf(message).splash) return [];
    const own = message.flags?.[MOD]?.splashTargets;
    if (Array.isArray(own)) return E()?.resolveTokens(own) ?? [];
    const target = fromUuidSync(ctxOf(message)?.target?.token ?? "");
    if (!target) return [];
    const options = new Set(ctxOf(message)?.options ?? []);
    if (options.has("splash-main-target")) return [target];
    const near = (tok) => {
        try {
            const d = tok.object?.distanceTo?.(target.object);
            return typeof d === "number" ? d <= 5 : false;
        } catch {
            return false;
        }
    };
    return (target.parent?.tokens?.contents ?? []).filter((tok) => tok !== target && tok.actor && !tok.hidden && near(tok));
}

/** One row's state: the save result, the suggested button and what was applied */
export function rowState(message, token, save = basicSave(message), splash = false) {
    const roll = splash ? rollsOf(message).splash : rollsOf(message).main;
    const applied = message.flags?.[MOD]?.[splash ? "splashApplied" : "applied"]?.[token.id] ?? null;
    if (splash) return { result: null, applied, suggested: "full", waiting: false };
    const result = save ? E()?.saveFor(save.group, token)?.outcome ?? null : null;
    let suggested;
    if (isHealingRoll(roll)) suggested = "heal";
    else if (!save) suggested = "full";
    else if (!result) suggested = null;
    else suggested = save.request.basic ? FROM_SAVE[result] : damageFromText(save.item, result);
    return { result, applied, suggested, waiting: !!save && !result && !isHealingRoll(roll) };
}

/** What players may see of a row: the name (the system's name visibility) and the result (metagame setting) */
function nameFor(token) {
    if (game.user.isGM || token.isOwner || !game.pf2e?.settings?.tokens?.nameVisibility) return token.name;
    return token.playersCanSeeName === false ? t("Rows.Unknown") : token.name;
}
const seeResult = (token) => game.user.isGM || token.isOwner || game.pf2e?.settings?.metagame?.results !== false;

/* -------------------------------------------- */
/*  Applying                                    */
/* -------------------------------------------- */

/** GM: apply one row ("half", "full", "double", "heal", "none"); addend from Shift-click; shield from the row's toggle */
export async function applyRow({ messageId, tokenUuid, how, splash = false, addend = 0, shield = false }) {
    const message = game.messages.get(messageId);
    const token = fromUuidSync(tokenUuid);
    const { main, splash: splashRoll } = message ? rollsOf(message) : {};
    const roll = splash ? splashRoll : main;
    const rowKey = splash ? "splashApplied" : "applied";
    if (!message || !token?.actor || !roll || !(how in MULT)) return false;
    const engine = E();
    if (how === "none") {
        await engine?.markApplied(message, token, { amount: 0, how, rowKey });
        return true;
    }
    if (how === "heal") {
        const amount = Math.max(0, Math.abs(roll.total) + (Number(addend) || 0));
        const taken = await engine?.captureTaken(token.actor, () => token.actor.applyDamage({ damage: -amount, token, skipIWR: true, rollOptions: new Set(), shieldBlockRequest: false }), { row: message });
        await engine?.markApplied(message, token, { amount: -amount, how, taken, rowKey });
        return true;
    }
    const plus = Number(addend) || 0;
    const damage = MULT[how] === 1 && !plus ? roll : roll.alter(MULT[how], plus);
    await engine?.applyRoll(damage, token, { message, how, shield, rowKey });
    return true;
}
onGM("ngaApplyRow", applyRow);

/** GM: undo what a row applied (the system's own undo on its "damage taken" card) */
export async function undoRow({ messageId, tokenId, splash = false }) {
    const message = game.messages.get(messageId);
    const rowKey = splash ? "splashApplied" : "applied";
    const entry = message?.flags?.[MOD]?.[rowKey]?.[tokenId];
    if (!entry) return false;
    const taken = entry.taken ? game.messages.get(entry.taken) : null;
    const applied = taken?.flags?.pf2e?.appliedDamage;
    if (applied && !applied.isReverted) {
        const actor = fromUuidSync(applied.uuid);
        await actor?.undoDamage?.(applied);
        await taken.update({ "flags.pf2e.appliedDamage.isReverted": true });
    }
    await message.update({ [`flags.${MOD}.${rowKey}.-=${tokenId}`]: null });
    return true;
}
onGM("ngaUndoRow", undoRow);

/** GM: change a card's targets ({ messageId, targets: [token uuids], mode: "add" | "replace", splash }) */
onGM("ngaRetarget", async ({ messageId, targets, mode = "replace", splash = false, follow = false }) => {
    const message = game.messages.get(messageId);
    if (!message || !Array.isArray(targets)) return false;
    if (follow && !followable(message)) return false; // a save came in meanwhile
    // Set targets by hand: the card keeps that list from now on
    const update = follow ? {} : { [`flags.${MOD}.targetsFixed`]: true };
    if (isRowCard(message)) {
        const current = (splash ? splashTargets(message) : rowTargets(message)).map((tok) => tok.uuid);
        const list = mode === "add" ? [...new Set([...current, ...targets])] : targets;
        update[`flags.${MOD}.${splash ? "splashTargets" : "rowTargets"}`] = list;
    } else {
        const current = message.flags?.[MOD]?.targets ?? [];
        const list = mode === "add" ? [...new Set([...current, ...targets])] : targets;
        update[`flags.${MOD}.targets`] = list;
        // Saves of creatures no longer targeted come off the card
        const keep = new Set(list.map((u) => fromUuidSync(u)?.id).filter(Boolean));
        for (const id of Object.keys(message.flags?.[MOD]?.saves ?? {})) if (!keep.has(id)) update[`flags.${MOD}.saves.-=${id}`] = null;
    }
    await message.update(update);
    return true;
});

/** GM: take one creature off a card (Shift+double-click its row) */
onGM("ngaRemoveTarget", async ({ messageId, tokenUuid, splash = false }) => {
    const message = game.messages.get(messageId);
    const token = fromUuidSync(tokenUuid);
    if (!message) return false;
    const update = { [`flags.${MOD}.targetsFixed`]: true };
    if (isRowCard(message)) {
        const list = (splash ? splashTargets(message) : rowTargets(message)).map((tok) => tok.uuid).filter((u) => u !== tokenUuid);
        update[`flags.${MOD}.${splash ? "splashTargets" : "rowTargets"}`] = list;
    } else {
        const engine = E();
        const list = (engine?.targetsFor(message, message) ?? []).map((tok) => tok.uuid).filter((u) => u !== tokenUuid);
        update[`flags.${MOD}.targets`] = list;
        if (token && message.flags?.[MOD]?.saves?.[token.id]) update[`flags.${MOD}.saves.-=${token.id}`] = null;
    }
    await message.update(update);
    return true;
});

export function removeTarget(message, tokenUuid, splash = false) {
    return asGM({ action: "ngaRemoveTarget", messageId: message.id, tokenUuid, splash });
}
if (globalThis.NurochEngine) globalThis.NurochEngine.removeTarget = removeTarget;

/* -------------------------------------------- */
/*  Rendering                                   */
/* -------------------------------------------- */

const canManage = (message) => game.user.isGM || message.isAuthor;
const shieldOn = new Set(); // this user's Shield Block toggles: `${message}|${token}`

/** A "damage taken" card that only repeats a damage card's row stays out of the chat (the row shows it, with undo) */
function hideTaken(message, root) {
    const rowCard = message.flags?.[MOD]?.rowTaken;
    if (!rowCard || setting("hideTakenCards") === false || setting("damageRows") === false) return false;
    if (!game.messages?.get?.(rowCard)) return false; // the damage card is gone: this is the only record
    root.classList.add("nga-taken-hidden");
    root.style.display = "none";
    return true;
}

export function onRender(message, html) {
    if (setting("enabled") === false) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    if (hideTaken(message, root)) return;
    try {
        if (isRowCard(message) && setting("damageRows") !== false) renderRows(message, root);
        else renderRetarget(message, root);
    } catch (err) {
        warn("Damage rows", err);
    }
}

function rowHtml(message, token, save, splash, manage) {
    const state = rowState(message, token, save, splash);
    const label = (how) => t(`Rows.${how}`);
    let tag = "";
    if (state.result && seeResult(token)) tag = `<span class="nga-chip nga-chip-${esc(state.result)}">${esc(E()?.degreeLabel(state.result) ?? state.result)}</span>`;
    else if (state.waiting) tag = `<span class="nga-save-quiet nga-save-wait">${esc(t("Rows.Waiting"))}</span>`;
    const amount = state.applied?.amount ?? 0;
    const done = state.applied
        ? `<span class="nga-applied-amount${amount < 0 ? " nga-heal" : ""}" data-tooltip="${esc(t("Rows.Applied", { n: amount }))} (${esc(label(state.applied.how ?? "full"))})">${amount < 0 ? `+${Math.abs(amount)}` : `−${amount}`}</span>`
        : "";
    let buttons = "";
    if (manage) {
        const shieldKey = `${message.id}|${token.id}`;
        const hasShield = !splash && !!token.actor?.attributes?.shield?.itemId;
        buttons = ["half", "full", "double", "heal"].map((how) => `<button type="button" class="nga-save-button${state.suggested === how ? " nga-suggested" : ""}" data-nga-row="${how}" data-tooltip="${esc(`${label(how)}. ${t("Rows.ShiftHint")}`)}">${esc(t(`Rows.Short.${how}`))}</button>`).join("");
        if (hasShield) buttons += `<button type="button" class="nga-save-button nga-icon${shieldOn.has(shieldKey) ? " nga-on" : ""}" data-nga-shield data-tooltip="${esc(t("Rows.Shield"))}" aria-label="${esc(t("Rows.Shield"))}"><i class="fa-solid fa-shield-halved"></i></button>`;
        if (state.applied && game.user.isGM) buttons += `<button type="button" class="nga-save-button nga-icon" data-nga-undo data-tooltip="${esc(t("Rows.Undo"))}" aria-label="${esc(t("Rows.Undo"))}"><i class="fa-solid fa-rotate-left"></i></button>`;
    }
    const src = token.texture?.src ?? token.actor?.img ?? "";
    return `<li class="nga-save-row nga-row${state.applied ? " nga-applied" : ""}" data-token="${esc(token.uuid)}" data-splash="${splash ? 1 : ""}">
<div class="nga-save-line"><img class="nga-save-avatar" src="${esc(src)}" alt=""><div class="nga-save-who"><strong class="nga-save-name">${esc(nameFor(token))}<i class="fa-solid fa-signal-stream nga-ping-row" data-tooltip="${esc(t("Saves.Ping"))}"></i></strong>${tag ? `<div class="nga-save-tag">${tag}</div>` : ""}</div><div class="nga-save-total">${done}</div></div>
${buttons ? `<div class="nga-save-buttons">${buttons}</div>` : ""}
</li>`;
}

function renderRows(message, root) {
    const visible = (list) => list.filter((tok) => game.user.isGM || !tok.hidden);
    const targets = visible(rowTargets(message));
    const splash = visible(splashTargets(message));
    if (!targets.length && !splash.length) return;
    const save = basicSave(message);
    const manage = canManage(message);
    const { main, splash: splashRoll } = rollsOf(message);
    const retarget = (isSplash) => (manage ? `<span class="nga-head-tools"><button type="button" class="nga-retarget" data-splash="${isSplash ? 1 : ""}" data-tooltip="${esc(t("Rows.RetargetHint"))}"><i class="fa-solid fa-crosshairs"></i> ${esc(t("Rows.Retarget"))}</button></span>` : "");
    const head = (title, meta, isSplash) => `<header class="nga-saves-head"><h3>${esc(title)}</h3><span class="nga-saves-meta">${esc(meta)}</span>${retarget(isSplash)}</header>`;
    let total = "";
    const area = !!(groupFor(message)?.item?.system?.area ?? message.item?.system?.area);
    if (area && setting("damageTotal") !== false && targets.length) {
        const applied = targets.map((tok) => message.flags?.[MOD]?.applied?.[tok.id]).filter(Boolean);
        if (applied.length === targets.length) total = `<span>${esc(t("Rows.Total", { n: applied.reduce((a, b) => a + Math.max(0, b.amount ?? 0), 0), each: main.total }))}</span>`;
    }
    const applyAll = manage && targets.length + splash.length > 1 ? `<button type="button" class="nga-apply-all" data-tooltip="${esc(t("Rows.ApplyAllHint"))}">${esc(t("Rows.ApplyAll"))}</button>` : "";
    const section = document.createElement("section");
    section.className = "nga-saves nga-damage-rows";
    let body = "";
    const statLabel = save ? game.i18n.localize(CONFIG.PF2E?.saves?.[save.request.statistic] ?? save.request.statistic ?? "") : "";
    const meta = save ? t(save.request.basic ? "Rows.BasicSave" : "Rows.Save", { save: statLabel }) : "";
    if (targets.length) body += `${head(t("Rows.Title"), meta, false)}<ul class="nga-saves-list">${targets.map((tok) => rowHtml(message, tok, save, false, manage)).join("")}</ul>`;
    if (splash.length) body += `<div class="nga-splash">${head(t("Rows.SplashTitle"), t("Rows.SplashMeta", { n: splashRoll.total }), true)}<ul class="nga-saves-list">${splash.map((tok) => rowHtml(message, tok, save, true, manage)).join("")}</ul></div>`;
    const foot = total || applyAll ? `<div class="nga-saves-foot">${total || "<span></span>"}${applyAll}</div>` : "";
    section.innerHTML = `${body}${foot}`;
    const content = root.querySelector(".message-content") ?? root;
    content.append(section);
    if (setting("hideSystemDamageButtons") !== false) for (const el of root.querySelectorAll("section.damage-application")) el.style.display = "none";
    E()?.rowListeners?.(section, message, ".nga-row");
    section.addEventListener("click", async (event) => {
        const button = event.target.closest("button");
        if (!button) return;
        event.preventDefault();
        event.stopPropagation();
        if (button.classList.contains("nga-retarget")) return retargetFromSelection(message, { replace: event.shiftKey, splash: !!button.dataset.splash });
        if (button.classList.contains("nga-apply-all")) return applyAllRows(message);
        const row = button.closest(".nga-row");
        if (!row) return;
        const tokenUuid = row.dataset.token;
        const isSplash = !!row.dataset.splash;
        if (button.hasAttribute("data-nga-shield")) {
            const key = `${message.id}|${fromUuidSync(tokenUuid)?.id}`;
            if (shieldOn.has(key)) shieldOn.delete(key);
            else shieldOn.add(key);
            button.classList.toggle("nga-on", shieldOn.has(key));
            return;
        }
        if (button.hasAttribute("data-nga-undo")) return asGM({ action: "ngaUndoRow", messageId: message.id, tokenId: fromUuidSync(tokenUuid)?.id, splash: isSplash });
        const how = button.dataset.ngaRow;
        if (!how) return;
        let addend = 0;
        if (event.shiftKey) {
            addend = await askAddend(how === "heal");
            if (addend === null) return;
        }
        const shield = shieldOn.has(`${message.id}|${fromUuidSync(tokenUuid)?.id}`);
        asGM({ action: "ngaApplyRow", messageId: message.id, tokenUuid, how, splash: isSplash, addend, shield });
    });
}

/** Shift-click: a number to add to (or take off) the damage before it's applied */
async function askAddend(healing) {
    const value = await foundry.applications.api.DialogV2.prompt({
        window: { title: t(healing ? "Rows.AdjustHealing" : "Rows.AdjustDamage") },
        content: `<div class="form-group"><label>${esc(t("Rows.AddOrSubtract"))}</label><input type="number" name="addend" value="0" autofocus></div>`,
        ok: { label: t("Rows.Apply"), callback: (_event, button) => Number(button.form.elements.addend.value) || 0 },
        rejectClose: false,
    }).catch(() => null);
    return typeof value === "number" ? value : null;
}

/** Apply every row as suggested (rows already applied, or still waiting for a save, are left) */
export async function applyAllRows(message) {
    const save = basicSave(message);
    for (const [list, isSplash] of [[rowTargets(message), false], [splashTargets(message), true]]) {
        for (const token of list) {
            const state = rowState(message, token, save, isSplash);
            if (state.applied || state.waiting || !state.suggested) continue;
            const shield = shieldOn.has(`${message.id}|${token.id}`);
            await asGM({ action: "ngaApplyRow", messageId: message.id, tokenUuid: token.uuid, how: state.suggested, splash: isSplash, shield });
        }
    }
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
        retargetFromSelection(message, { replace: event.shiftKey });
    });
}

function retargetFromSelection(message, { replace = false, splash = false } = {}) {
    const targets = [...(game.user.targets ?? [])].map((tok) => tok.document?.uuid).filter(Boolean);
    if (!targets.length) {
        ui.notifications.warn(t("Rows.NoTargets"));
        return;
    }
    asGM({ action: "ngaRetarget", messageId: message.id, targets, mode: replace ? "replace" : "add", splash });
}

/* -------------------------------------------- */
/*  Follow my targets                           */
/* -------------------------------------------- */

const FOLLOW_LOOKBACK = 20; // messages
const FOLLOW_MINUTES = 10;

/** A card whose targets can still follow its author's: nothing rolled or applied, no area, not set by hand */
function followable(message) {
    const engine = E();
    if (!engine || !message || message.flags?.[MOD]?.targetsFixed || message.flags?.[MOD]?.areaTargets) return false;
    if (message.flags?.[MOD]?.awaitingArea || message.flags?.[SPELL_MOD]?.awaitingArea || message.flags?.[SPELL_MOD]?.noTargets) return false;
    if (Date.now() - (message.timestamp ?? 0) > FOLLOW_MINUTES * 60000) return false;
    if (isRowCard(message)) {
        if (groupFor(message)) return false; // its rows come from the card that asked for saves: that one follows
        if (isStrike(message)) return false; // a Strike's target is the one it hit
        return !Object.keys(message.flags?.[MOD]?.applied ?? {}).length;
    }
    if (!engine.isUseMessage(message) || message.flags?.[MOD]?.proxyOf || !engine.saveRequestsOf(message).length) return false;
    if (Object.keys(engine.storedSaves?.(message) ?? message.flags?.[MOD]?.saves ?? {}).length) return false;
    // Damage already applied from this card's damage rolls
    return !damageCardsOf(message).some((m) => Object.keys(m.flags?.[MOD]?.applied ?? {}).length);
}

/** This user's newest card, if it can still follow their targets */
function followCard() {
    const list = game.messages.contents;
    for (let i = list.length - 1, n = 0; i >= 0 && n < FOLLOW_LOOKBACK; i--, n++) {
        const m = list[i];
        if (!m.isAuthor) continue;
        if (isRowCard(m) && groupFor(m)) return followable(groupFor(m)) ? groupFor(m) : null;
        if (isRowCard(m) || E()?.isUseMessage(m)) return followable(m) ? m : null;
    }
    return null;
}

let followTimer = null;
/** targetToken hook: after a short pause (clicking through several tokens), the newest card takes the targets */
export function onTargetToken(user) {
    if (user !== game.user || setting("enabled") === false || setting("followTargets") === false) return;
    clearTimeout(followTimer);
    followTimer = setTimeout(() => {
        const message = followCard();
        if (!message || !automationOn(message.actor, "general")) return;
        const targets = [...(game.user.targets ?? [])].map((tok) => tok.document?.uuid).filter(Boolean);
        if (!targets.length) return; // clearing targets leaves the card as it is
        const current = (isRowCard(message) ? rowTargets(message) : (E()?.targetsFor(message, message) ?? [])).map((tok) => tok.uuid);
        if (current.length === targets.length && current.every((u) => targets.includes(u))) return;
        asGM({ action: "ngaRetarget", messageId: message.id, targets, mode: "replace", follow: true });
    }, 350);
}

/* -------------------------------------------- */
/*  Auto-apply                                  */
/* -------------------------------------------- */

const autoApplied = new Set();

/** GM: apply a damage card's rows by the auto-apply setting */
export async function autoApply(message) {
    const mode = setting("autoApplyDamage");
    if (!isActiveGM() || !mode || mode === "off" || !isRowCard(message)) return;
    if (!automationOn(message.actor, "general")) return; // switched off for this character: the rows wait for a click
    if (E()?.isSpellMessage(message) && game.modules.get(SPELL_MOD)?.active) return; // Spell Automation applies spells
    if (mode === "gm" && !message.author?.isGM) return;
    if (ClassGate.inWindow(message.actor)) return; // a Strike of a class ability left to the table
    // Class abilities: Class Automation applies the damage of those it automates (kineticist impulses…); the rest are
    // left to the table. Either way, not here.
    const source = groupFor(message)?.item ?? message.item;
    for (const it of [message.item, source]) {
        if (!it || !ClassGate.isClassAbility(it)) continue;
        // Left to the table, or Class Automation applies it: not here. Automated without its own damage (Insta-Ballista): here.
        if (ClassGate.leaveAlone(it) || ClassGate.classAppliesDamage(it, message)) return;
    }
    const opts = ctxOf(message)?.options ?? [];
    if (opts.includes("action:elemental-blast") || opts.includes("item:trait:impulse")) return;
    const save = basicSave(message);
    for (const [list, isSplash] of [[rowTargets(message), false], [splashTargets(message), true]]) {
        for (const token of list) {
            if (mode === "npc" && isPlayerCreature(token.actor)) continue;
            const key = `${message.id}|${token.id}|${isSplash ? "s" : "m"}`;
            if (autoApplied.has(key)) continue;
            const state = rowState(message, token, save, isSplash);
            if (state.applied || state.waiting || !state.suggested) continue;
            autoApplied.add(key);
            try {
                await applyRow({ messageId: message.id, tokenUuid: token.uuid, how: state.suggested, splash: isSplash });
            } catch (err) {
                warn("Auto-apply", err);
            }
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
    if (!mode || mode === "off" || userId !== game.user.id || !automationOn(message.actor, "general")) return;
    const ctx = ctxOf(message);
    if (ctx?.type !== "attack-roll" || !["success", "criticalSuccess"].includes(ctx.outcome)) return;
    if (!["weapon", "melee"].includes(message.item?.type)) return;
    if (ClassGate.inWindow(message.actor)) return; // a Strike of a class ability that isn't automated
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
        content: `<div class="nga-secret-card">${traits ? `<div class="tags paizo-style">${traits}</div>` : ""}<p class="nga-secret-used">${esc(t("SecretAction.Used"))}</p></div>`,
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
    const rowOf = message.flags?.[MOD]?.rowOf;
    if (isActiveGM() && rowOf && changes?.flags?.pf2e?.appliedDamage?.isReverted) {
        const card = game.messages.get(rowOf.message);
        if (card?.flags?.[MOD]?.[rowOf.rowKey]?.[rowOf.token]?.taken === message.id) await card.update({ [`flags.${MOD}.${rowOf.rowKey}.-=${rowOf.token}`]: null });
    }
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

export const _test = { MULT, FROM_SAVE, isSecretCard, basicSave, autoApplied, mirrorSaves, shieldOn };
