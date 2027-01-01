/**
 * Call for a check (GM tool). The GM picks the roll (Perception, a skill, a Lore or a save), what it's for, the DC and
 * who rolls. One public card lists everyone: players get a prompt and roll their own (with their own roll dialog),
 * NPCs are rolled by the GM's client, and each result lands on that card with its total, its result and the roll's
 * breakdown on hover. Hero Points reroll from the card; the GM can adjust a result or roll for anyone still waiting.
 *
 * Also: a GM's inline check link (@Check) in chat gets a "Pick who rolls" button, and Alt+click on any inline check
 * link (chat or journal) opens the same window filled in from the link.
 *
 * "Roll in secret" in the window hands the request to the secret roll tool (secret-rolls.js).
 */

import { MOD, setting, t, warn, esc, onAsk, onGM, asGM, isActiveGM, DEGREES } from "./util.js";
import { ACTIONS, statisticOptions, statLabel, candidates, rollerFor, requestSecretRoll } from "./secret-rolls.js";

const on = () => setting("enabled") !== false && setting("groupChecks") !== false;
const FLAG = "groupCheck";
const engine = () => globalThis.NurochEngine ?? null;

const degreeLabel = (outcome) => {
    const fn = engine()?.degreeLabel;
    if (fn) return fn(outcome);
    const loc = game.i18n.localize(`PF2E.Check.Result.Degree.Check.${outcome}`);
    return loc.startsWith("PF2E.") ? outcome : loc;
};

function sluggify(text) {
    return game.pf2e?.system?.sluggify?.(text) ?? String(text ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function actionLabel(slug) {
    if (!slug) return "";
    const action = game.pf2e?.actions?.get?.(slug);
    if (action?.name) return game.i18n.localize(action.name);
    return slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const titleOf = (request) => (request.action ? t("Secret.What", { roll: statLabel(request.statistic, request.lore), action: actionLabel(request.action) }) : statLabel(request.statistic, request.lore));
const isNpc = (actor) => !actor?.hasPlayerOwner;

/* -------------------------------------------- */
/*  The GM's window                             */
/* -------------------------------------------- */

/** Who the GM can pick: the party, plus the actors of the selected tokens (NPCs too) */
function pickable() {
    const list = [...candidates()];
    for (const tk of canvas?.tokens?.controlled ?? []) {
        const a = tk.actor;
        if (a && !list.some((x) => x.id === a.id && !x.isToken)) list.push(a);
    }
    return list;
}

/**
 * Open the window. `prefill`: { statistic, lore, action, dc, showDc } (from an inline check link).
 */
export async function openCheckDialog(prefill = {}) {
    if (!game.user.isGM) return null;
    const actors = pickable();
    const controlled = new Set((canvas?.tokens?.controlled ?? []).map((tk) => tk.actor?.uuid).filter(Boolean));
    const stats = statisticOptions();
    const known = stats.some((o) => o.value === prefill.statistic);
    const chosenStat = known ? prefill.statistic : prefill.statistic ? "lore" : "perception";
    const statSelect = stats.map((o) => `<option value="${esc(o.value)}" ${o.value === chosenStat ? "selected" : ""}>${esc(o.save ? t("Secret.SaveLabel", { save: o.label }) : o.label)}</option>`).join("");
    const actionSelect = [`<option value="">${esc(t("Secret.NoAction"))}</option>`, ...ACTIONS.map((a) => `<option value="${esc(a.slug)}" data-stat="${esc(a.stat ?? "")}" ${a.slug === prefill.action ? "selected" : ""}>${esc(actionLabel(a.slug))}</option>`)].join("");
    const loreValue = prefill.lore ?? (!known && prefill.statistic ? prefill.statistic.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : "");
    const people = actors.length
        ? actors
              .map((a) => {
                  const who = rollerFor(a);
                  const checked = controlled.size ? controlled.has(a.uuid) : !isNpc(a);
                  const note = isNpc(a) ? t("Group.NpcRolls") : who ? who.name : t("Secret.YouRoll");
                  return `<label><input type="checkbox" name="actor" value="${esc(a.uuid)}" ${checked ? "checked" : ""}> ${esc(a.name)} <span class="nga-quiet">(${esc(note)})</span></label>`;
              })
              .join("")
        : `<p class="nga-quiet">${esc(t("Secret.NoCharacters"))}</p>`;
    const dc = prefill.dc ?? (Number(setting("secretLastDc")) || 20);
    const showDc = prefill.showDc ?? setting("showDcToPlayers") === true;
    const content = `<div class="nga-secret-form">
<label class="nga-field">${esc(t("Secret.Roll"))}<select name="statistic">${statSelect}<option value="lore" ${chosenStat === "lore" ? "selected" : ""}>${esc(t("Secret.Lore"))}</option></select></label>
<label class="nga-field">${esc(t("Secret.LoreName"))}<input type="text" name="lore" value="${esc(loreValue)}" placeholder="${esc(t("Secret.LorePlaceholder"))}"></label>
<label class="nga-field">${esc(t("Secret.For"))}<select name="action">${actionSelect}</select></label>
<label class="nga-field">${esc(t("Secret.Dc"))}<input type="number" name="dc" value="${Number(dc)}" min="0" step="1" style="width: 6em"></label>
<fieldset><legend>${esc(t("Secret.Who"))}</legend>${people}</fieldset>
<fieldset><legend>${esc(t("Group.Options"))}</legend>
<label><input type="checkbox" name="showDc" ${showDc ? "checked" : ""}> ${esc(t("Group.ShowDc"))}</label>
<label><input type="checkbox" name="secret"> ${esc(t("Group.Secret"))}</label>
</fieldset>
</div>`;
    const data = await foundry.applications.api.DialogV2.wait({
        window: { title: t("Group.Title"), icon: "fa-solid fa-users" },
        content,
        render: (_event, dialog) => {
            const root = dialog.element ?? dialog;
            const action = root.querySelector?.("select[name=action]");
            const stat = root.querySelector?.("select[name=statistic]");
            const lore = root.querySelector?.("input[name=lore]")?.closest("label");
            const sync = () => {
                if (lore) lore.style.display = stat?.value === "lore" ? "" : "none";
            };
            action?.addEventListener("change", () => {
                const wanted = action.selectedOptions?.[0]?.dataset?.stat;
                if (wanted && stat) stat.value = wanted;
                sync();
            });
            stat?.addEventListener("change", sync);
            sync();
        },
        buttons: [
            {
                action: "request",
                label: t("Group.Request"),
                icon: "fa-solid fa-dice-d20",
                default: true,
                callback: (_event, button) => {
                    const form = button.form;
                    return {
                        statistic: form.elements.statistic.value,
                        lore: form.elements.lore?.value?.trim() ?? "",
                        action: form.elements.action.value,
                        dc: Number(form.elements.dc.value),
                        actors: [...form.querySelectorAll("input[name=actor]:checked")].map((i) => i.value),
                        showDc: !!form.elements.showDc?.checked,
                        secret: !!form.elements.secret?.checked,
                    };
                },
            },
            { action: "cancel", label: t("Secret.Cancel") },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!data || typeof data !== "object") return null;
    if (data.secret) return requestSecretRoll(data);
    return callForCheck(data);
}

/**
 * GM: call for a check. `statistic` is "perception", a skill or save slug, or "lore" with `lore` naming it; `action`
 * an optional action slug; `actors` actor UUIDs; `showDc` whether players see the DC. Returns the card.
 */
export async function callForCheck({ statistic, lore = "", action = "", dc, actors = [], showDc = null }) {
    if (!game.user.isGM) return null;
    if (!Number.isFinite(Number(dc))) {
        ui.notifications?.warn(t("Secret.NeedDc"));
        return null;
    }
    if (!actors.length) {
        ui.notifications?.warn(t("Secret.NeedActors"));
        return null;
    }
    let slug = statistic;
    let loreName = null;
    if (statistic === "lore") {
        if (!lore) {
            ui.notifications?.warn(t("Secret.NeedLore"));
            return null;
        }
        loreName = /\blore\b/i.test(lore) ? lore : `${lore} Lore`;
        slug = sluggify(loreName);
    }
    await game.settings.set(MOD, "secretLastDc", Number(dc)).catch(() => {});
    const rows = {};
    const order = [];
    for (const uuid of actors) {
        const actor = await fromUuid(uuid);
        if (!actor || rows[actor.id]) continue;
        const token = actor.token ?? actor.getActiveTokens?.(true, true)?.[0] ?? null;
        const player = isNpc(actor) ? null : rollerFor(actor);
        order.push(actor.id);
        rows[actor.id] = { actor: actor.uuid, token: token?.uuid ?? null, name: token?.name ?? actor.name, img: token?.texture?.src ?? actor.img ?? "", npc: isNpc(actor), status: isNpc(actor) ? "rolling" : player ? "waiting" : "gm", player: player?.name ?? null };
    }
    const request = { statistic: slug, lore: loreName, action: action || null, dc: Number(dc), showDc: showDc ?? setting("showDcToPlayers") === true, order, rows };
    const message = await ChatMessage.create({
        speaker: { alias: t("Group.Speaker") },
        content: `<div class="nga-group-card">${esc(titleOf(request))}</div>`,
        flags: { [MOD]: { [FLAG]: request, display: true } },
    });
    for (const key of order) {
        const row = rows[key];
        if (row.status === "waiting") askPlayer(message, key).catch((err) => warn("Group check", err));
        else if (row.status === "rolling") rollFor(message, key).catch((err) => warn("Group check", err));
    }
    return message;
}

/** GM: send the prompt to the creature's player, and put the answer on the card */
async function askPlayer(message, key) {
    const request = message.flags?.[MOD]?.[FLAG];
    const row = request?.rows?.[key];
    const actor = row ? await fromUuid(row.actor) : null;
    if (!actor) return;
    const user = rollerFor(actor);
    if (!user) return setRow(message, key, { status: "gm" });
    let result = null;
    try {
        result = await user.query(`${MOD}.ask`, { kind: "groupCheck", messageId: message.id, key, actor: actor.uuid, statistic: request.statistic, lore: request.lore, action: request.action, dc: request.dc }, { timeout: 30 * 60_000 });
    } catch (err) {
        warn("Group check: no answer", err?.message);
    }
    if (result?.success) await setRow(message, key, { ...result, status: "done", by: user.name });
    else if (rowOf(message, key)?.status !== "done") await setRow(message, key, { status: "declined" });
}

const rowOf = (message, key) => (game.messages?.get?.(message.id) ?? message).flags?.[MOD]?.[FLAG]?.rows?.[key] ?? null;

/** GM: write one row (only its own path, so answers arriving together don't overwrite each other) */
async function setRow(message, key, data, { force = false } = {}) {
    const live = game.messages?.get?.(message.id) ?? message;
    const row = live.flags?.[MOD]?.[FLAG]?.rows?.[key];
    if (!row) return false;
    // a second answer (the prompt and the card's button both used): the first stands
    if (row.status === "done" && data.status === "done" && !force) return false;
    await live.update({ [`flags.${MOD}.${FLAG}.rows.${key}`]: { ...row, ...data } });
    return true;
}

/** GM: a result from a player's client (the card's Roll or Hero Point button) */
onGM("ngaGroupCheckRow", async ({ messageId, key, result, reroll = null }) => {
    const message = game.messages.get(messageId);
    const row = message?.flags?.[MOD]?.[FLAG]?.rows?.[key];
    if (!row || !result?.success) return false;
    if (reroll) {
        if (row.status !== "done" || row.rerolled) return false;
        return setRow(message, key, { ...result, status: "done", rerolled: reroll, first: { value: row.value, die: row.die, success: row.success } }, { force: true });
    }
    return setRow(message, key, { ...result, status: "done" });
});

/* -------------------------------------------- */
/*  Rolling                                     */
/* -------------------------------------------- */

/** Roll the check without a chat card of its own; `dialog`: show the roller's own roll dialog */
export async function rollCheck(actor, { statistic, action, dc }, { dialog = false } = {}) {
    const stat = actor?.getStatistic?.(statistic) ?? (statistic === "perception" ? actor?.perception : null) ?? actor?.skills?.[statistic] ?? actor?.saves?.[statistic] ?? null;
    if (!stat?.roll) return { status: "missing" };
    let captured = null;
    const roll = await stat.roll({
        dc: { value: dc },
        ...(dialog ? {} : { skipDialog: true }),
        createMessage: false,
        extraRollOptions: action ? [`action:${action}`] : [],
        callback: (r, success, rollMessage) => {
            captured = { roll: r, success, flags: rollMessage?.flags?.pf2e ?? {} };
        },
    });
    const r = captured?.roll ?? roll;
    if (!r) return null; // the roll dialog was closed
    const success = captured?.success ?? captured?.flags?.context?.outcome ?? (typeof r?.degreeOfSuccess === "number" ? DEGREES[r.degreeOfSuccess] : null);
    if (!success) return null;
    const die = r.dice?.[0]?.total ?? r.terms?.[0]?.total ?? null;
    return {
        success,
        value: r.total,
        die,
        dc,
        modifiers: (captured?.flags?.modifiers ?? []).filter((m) => m.enabled !== false).map((m) => ({ label: m.label, modifier: m.modifier, slug: m.slug ?? null, type: m.type ?? null })),
    };
}

/** The player's client: a prompt naming the roll, then their own roll */
onAsk("groupCheck", async ({ actor: actorUuid, statistic, lore, action, dc }) => {
    const actor = await fromUuid(actorUuid);
    if (!actor) return null;
    const what = action ? t("Secret.What", { roll: statLabel(statistic, lore), action: actionLabel(action) }) : statLabel(statistic, lore);
    const go = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Group.PromptTitle"), icon: "fa-solid fa-dice-d20" },
        content: `<div class="nga-prompt"><p><strong>${esc(actor.name)}</strong><br>${esc(what)}</p><p class="nga-note">${esc(t("Group.PromptText"))}</p></div>`,
        yes: { label: t("Secret.RollButton", { roll: statLabel(statistic, lore) }), icon: "fa-solid fa-dice-d20", default: true },
        no: { label: t("Secret.NotNow") },
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (!go) return null;
    return rollCheck(actor, { statistic, action, dc }, { dialog: true });
});

/** Whoever clicks: roll for this row (a player for their character, the GM for anyone) */
async function rollFor(message, key, { dialog = false } = {}) {
    const request = message.flags?.[MOD]?.[FLAG];
    const row = request?.rows?.[key];
    const actor = row ? await fromUuid(row.actor) : null;
    if (!actor || row.status === "done") return;
    const result = await rollCheck(actor, request, { dialog });
    if (!result) return;
    if (result.status === "missing") {
        if (game.user.isGM) await setRow(message, key, { status: "missing" });
        else ui.notifications?.warn(t("Secret.Missing"));
        return;
    }
    if (game.user.isGM && isActiveGM()) await setRow(message, key, { ...result, status: "done", by: game.user.name });
    else await asGM({ action: "ngaGroupCheckRow", messageId: message.id, key, result });
}

/** The owner: spend a Hero Point (or Mythic Point) and keep the new roll */
async function reroll(message, key) {
    const request = message.flags?.[MOD]?.[FLAG];
    const row = request?.rows?.[key];
    const actor = row ? await fromUuid(row.actor) : null;
    const eng = engine();
    if (!actor || row.status !== "done" || row.rerolled || !eng?.heroPointsOf) return;
    const points = eng.heroPointsOf(actor);
    if (points.value <= 0) {
        ui.notifications?.warn(t("Hero.None", { name: actor.name }));
        return;
    }
    const again = await rollCheck(actor, request);
    if (!again?.success) return;
    await eng.spendHeroPoint(actor);
    if (game.user.isGM && isActiveGM()) await setRow(message, key, { ...again, status: "done", rerolled: points.key, first: { value: row.value, die: row.die, success: row.success } }, { force: true });
    else await asGM({ action: "ngaGroupCheckRow", messageId: message.id, key, result: again, reroll: points.key });
}

/** GM: adjust one result (a forgotten bonus, a ruling) */
async function adjust(message, key) {
    const eng = engine();
    const row = rowOf(message, key);
    if (!game.user.isGM || !row?.success || !eng?.askAdjustment) return;
    const choice = await eng.askAdjustment({ title: t("Adjust.Title", { name: row.name }), outcome: row.success, total: row.value, dc: row.dc });
    if (!choice) return;
    const result = eng.adjustedResult({ outcome: row.success, total: row.value, dc: row.dc, die: row.die }, choice);
    const adjustedFrom = row.adjustedFrom ?? { value: row.value, success: row.success };
    await setRow(message, key, { value: result.total, success: result.outcome, adjusted: true, adjustedFrom }, { force: true });
}

/* -------------------------------------------- */
/*  The card                                    */
/* -------------------------------------------- */

export function cardHtml(request, { gm = game.user.isGM, owns = () => false, pointsOf = () => null } = {}) {
    const eng = engine();
    const title = titleOf(request);
    const showDc = gm || !!request.showDc;
    const outcomesShown = (game.pf2e?.settings?.metagame?.results ?? true) !== false;
    const hideNpcNumbers = !gm && setting("privateNpcSaves") === true;
    const chip = (r) => `<span class="nga-chip nga-chip-${esc(r.success)}">${esc(degreeLabel(r.success))}</span>`;
    const counts = {};
    let done = 0;
    const rows = (request.order ?? Object.keys(request.rows ?? {})).map((key) => {
        const r = request.rows[key];
        if (!r) return "";
        const mine = gm || owns(r);
        const letter = esc(String(r.name ?? "?").trim().charAt(0).toUpperCase());
        const avatar = r.img ? `<img class="nga-save-avatar" src="${esc(r.img)}" alt="">` : `<span class="nga-save-avatar" aria-hidden="true">${letter}</span>`;
        let tag = "";
        let total = "";
        const buttons = [];
        const notes = [];
        if (r.status === "done") {
            done++;
            counts[r.success] = (counts[r.success] ?? 0) + 1;
            const npcHidden = r.npc && !gm && (hideNpcNumbers || !outcomesShown);
            if (r.npc && !gm && !outcomesShown) tag = `<span class="nga-save-quiet">${esc(t("Group.Rolled"))}</span>`;
            else tag = chip(r) + (npcHidden ? ` <span class="nga-save-quiet">${esc(t("Saves.SecretShort"))}</span>` : "");
            if (!npcHidden) {
                const tip = eng?.breakdownHtml ? eng.breakdownHtml(r, { title: `${title}${r.rerolled ? ` (${t("Saves.Rerolled")})` : ""}`, showDc }) : "";
                total = `<span class="nga-total" tabindex="0" data-tooltip-html="${esc(tip)}" data-tooltip-direction="LEFT">${Number(r.value) || 0}</span>`;
                if (r.rerolled) notes.push(t(r.rerolled === "mythic-points" ? "Hero.MythicRerolled" : "Hero.Rerolled"));
                if (r.adjusted && r.adjustedFrom) notes.push(t("Saves.AdjustedFrom", { from: degreeLabel(r.adjustedFrom.success), to: degreeLabel(r.success) }));
                if (r.die === 20) notes.push(t("Saves.Nat20"));
                else if (r.die === 1) notes.push(t("Saves.Nat1"));
            }
            if (setting("rollTools") !== false) {
                const points = r.rerolled || !owns(r) ? null : pointsOf(r);
                if (points && points.value > 0) buttons.push(`<button type="button" class="nga-save-button" data-nga-group="hero" data-key="${esc(key)}">${esc(t(points.mythic ? "Saves.MythicButton" : "Saves.HeroButton"))}</button>`);
                if (gm) buttons.push(`<button type="button" class="nga-save-button" data-nga-group="adjust" data-key="${esc(key)}">${esc(t("Saves.AdjustButton"))}</button>`);
            }
        } else if (r.status === "missing") {
            tag = `<span class="nga-save-quiet">${esc(t("Secret.Missing"))}</span>`;
        } else {
            const waitText = r.status === "waiting" ? t("Secret.WaitingFor", { player: r.player ?? "?" }) : r.status === "declined" ? t("Secret.Declined") : r.status === "rolling" ? t("Group.Rolling") : t("Group.NotRolled");
            tag = `<span class="nga-save-quiet nga-save-wait">${esc(waitText)}</span>`;
            if (mine && r.status !== "rolling") buttons.push(`<button type="button" class="nga-save-button" data-nga-group="roll" data-key="${esc(key)}">${esc(gm ? t("Secret.RollFor", { name: r.name }) : t("Secret.RollButton", { roll: statLabel(request.statistic, request.lore) }))}</button>`);
        }
        return `<li class="nga-save-row" data-token="${esc(r.token ?? "")}">
<div class="nga-save-line">${avatar}<div class="nga-save-who"><strong class="nga-save-name">${esc(r.name)}${r.token ? ` <i class="fa-solid fa-signal-stream nga-ping-row" data-tooltip="${esc(t("Saves.Ping"))}"></i>` : ""}</strong><div class="nga-save-tag">${tag}</div></div>${total ? `<div class="nga-save-total">${total}</div>` : ""}</div>
${notes.length ? `<div class="nga-save-note">${esc(notes.join(" · "))}</div>` : ""}
${buttons.length ? `<div class="nga-save-buttons">${buttons.join("")}</div>` : ""}
</li>`;
    });
    // players still at their prompt are left to roll; the rest the GM can roll at once
    const waiting = (request.order ?? []).filter((k) => ["declined", "gm"].includes(request.rows[k]?.status)).length;
    const meta = showDc ? `DC ${Number(request.dc)}` : "";
    const rollAll = gm && waiting > 1 ? `<span class="nga-head-tools"><button type="button" class="nga-save-head-btn" data-nga-group="all">${esc(t("Group.RollRest"))}</button></span>` : "";
    // the tally: how the group did (players only see it when results are shown)
    const total = (request.order ?? []).length;
    const tally = (gm || outcomesShown) && done
        ? `<p class="nga-group-tally">${esc(t("Group.Tally", { done, total }))}${DEGREES.slice()
              .reverse()
              .filter((d) => counts[d])
              .map((d) => ` <span class="nga-chip nga-chip-${d}">${counts[d]} ${esc(degreeLabel(d))}</span>`)
              .join("")}</p>`
        : "";
    return `<section class="nga-saves nga-group-check"><header class="nga-saves-head"><h3>${esc(title)}</h3><span class="nga-saves-meta">${esc(meta)}</span>${rollAll}</header><ul class="nga-saves-list">${rows.join("")}</ul>${tally}</section>`;
}

/** Every client: draw the card from its data */
export function onRender(message, html) {
    const request = message.flags?.[MOD]?.[FLAG];
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    if (!request) {
        if (game.user.isGM && on()) addLinkButtons(message, root);
        return;
    }
    const box = root.querySelector?.(".nga-group-card");
    if (!box) return;
    const actorOf = (r) => fromUuidSync?.(r.actor) ?? null;
    const eng = engine();
    // a player's own character; for the GM, any player character (to spend a Hero Point for an absent player)
    const owns = (r) => !r.npc && !!actorOf(r)?.isOwner;
    const pointsOf = (r) => (eng?.heroPointsOf && actorOf(r) ? eng.heroPointsOf(actorOf(r)) : null);
    box.innerHTML = cardHtml(request, { owns, pointsOf });
    for (const button of box.querySelectorAll("[data-nga-group]")) {
        button.addEventListener("click", async (event) => {
            event.preventDefault();
            button.disabled = true;
            const kind = button.dataset.ngaGroup;
            const key = button.dataset.key;
            try {
                if (kind === "roll") await rollFor(message, key, { dialog: !game.user.isGM });
                else if (kind === "hero") await reroll(message, key);
                else if (kind === "adjust") await adjust(message, key);
                else if (kind === "all") {
                    for (const k of request.order ?? []) if (["declined", "gm"].includes(rowOf(message, k)?.status)) await rollFor(message, k);
                }
            } catch (err) {
                warn("Group check", err);
            } finally {
                button.disabled = false;
            }
        });
    }
    const section = box.querySelector(".nga-group-check");
    if (section && eng?.rowListeners) eng.rowListeners(section, message, ".nga-save-row");
}

/* -------------------------------------------- */
/*  Inline check links                          */
/* -------------------------------------------- */

/** What an inline check link asks for: { statistic, lore, action, dc, showDc } */
export function prefillFromLink(link) {
    const d = link?.dataset ?? {};
    const statistic = d.pf2Check ?? null;
    if (!statistic) return null;
    const dc = Number(d.pf2Dc);
    const traits = String(d.pf2Traits ?? "").split(",").map((x) => x.trim());
    const action = traits.find((x) => x.startsWith("action:"))?.slice(7) ?? null;
    const known = statisticOptions().some((o) => o.value === statistic);
    const lore = !known ? statistic.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : null;
    return { statistic, lore, action: ACTIONS.some((a) => a.slug === action) ? action : null, dc: Number.isFinite(dc) && d.pf2Dc !== undefined && d.pf2Dc !== "" ? dc : null, showDc: d.pf2ShowDc ? d.pf2ShowDc === "all" : null };
}

/** The GM's chat: a "Pick who rolls" button after each inline check link */
function addLinkButtons(message, root) {
    const links = root.querySelectorAll?.(".message-content a.inline-check[data-pf2-check]") ?? [];
    for (const link of links) {
        if (link.nextElementSibling?.classList?.contains("nga-group-pick")) continue;
        const button = document.createElement("a");
        button.className = "nga-group-pick";
        button.dataset.tooltip = t("Group.PickHint");
        button.setAttribute("aria-label", t("Group.Pick"));
        button.innerHTML = `<i class="fa-solid fa-users"></i>`;
        button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            openCheckDialog(prefillFromLink(link) ?? {}).catch((err) => warn("Group check", err));
        });
        link.after(button);
    }
}

/** Alt+click on any inline check link (chat, journals, sheets): the GM's window, filled in */
export function installAltClick() {
    if (typeof document === "undefined") return;
    document.addEventListener(
        "click",
        (event) => {
            if (!event.altKey || !game.user?.isGM || !on()) return;
            const link = event.target?.closest?.("a.inline-check[data-pf2-check]");
            if (!link) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            openCheckDialog(prefillFromLink(link) ?? {}).catch((err) => warn("Group check", err));
        },
        true,
    );
}

/** The GM's token tools get a "Call for a check" button */
export function onSceneControls(controls) {
    if (!game.user.isGM || !on()) return;
    const tokens = controls?.tokens ?? controls?.token ?? (Array.isArray(controls) ? controls.find((c) => c.name === "token" || c.name === "tokens") : null);
    if (!tokens?.tools) return;
    const tool = { name: "ngaGroupCheck", title: t("Group.Title"), icon: "fa-solid fa-users", button: true, visible: true };
    if (Array.isArray(tokens.tools)) tokens.tools.push({ ...tool, onClick: () => openCheckDialog() });
    else tokens.tools.ngaGroupCheck = { ...tool, order: Object.keys(tokens.tools).length, onChange: () => openCheckDialog() };
}

export const _test = { setRow, rollFor, reroll, adjust, askPlayer };
