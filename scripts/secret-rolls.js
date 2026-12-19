/**
 * Request a secret roll (GM tool). The GM picks the roll (Perception, a skill, a Lore or a save), what it's for (Seek,
 * Sense Motive, Recall Knowledge…), the DC and who rolls. Each chosen player gets a prompt that names the roll, with a
 * button: they roll it themselves, and see no number, result or breakdown. The results fill one chat card whispered to
 * the GM, with each roll's breakdown on hover. A creature whose player isn't here (or who closes the prompt) gets a
 * "Roll for…" button on that card.
 *
 * Self-contained: spells and other cards don't use this; it's only for the checks a GM asks for.
 */

import { MOD, setting, t, warn, esc, onAsk, DEGREES } from "./util.js";

const on = () => setting("enabled") !== false && setting("secretRolls") !== false;
const FLAG = "secretRoll";

export const ACTIONS = [
    { slug: "seek", stat: "perception" },
    { slug: "sense-motive", stat: "perception" },
    { slug: "recall-knowledge", stat: null },
    { slug: "identify-magic", stat: null },
    { slug: "decipher-writing", stat: null },
    { slug: "sense-direction", stat: "survival" },
    { slug: "hide", stat: "stealth" },
    { slug: "sneak", stat: "stealth" },
    { slug: "avoid-notice", stat: "stealth" },
    { slug: "lie", stat: "deception" },
    { slug: "impersonate", stat: "deception" },
    { slug: "treat-disease", stat: "medicine" },
    { slug: "track", stat: "survival" },
];

const engine = () => globalThis.NurochEngine ?? null;

function degreeLabel(outcome) {
    const fn = engine()?.degreeLabel;
    if (fn) return fn(outcome);
    const loc = game.i18n.localize(`PF2E.Check.Result.Degree.Check.${outcome}`);
    return loc.startsWith("PF2E.") ? outcome : loc;
}

function sluggify(text) {
    return game.pf2e?.system?.sluggify?.(text) ?? String(text ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/** The rolls a GM can ask for: Perception, every skill, the saves */
export function statisticOptions() {
    const out = [{ value: "perception", label: game.i18n.localize("PF2E.PerceptionLabel") }];
    for (const [slug, data] of Object.entries(CONFIG.PF2E?.skills ?? {})) {
        out.push({ value: slug, label: game.i18n.localize(typeof data === "string" ? data : data?.label ?? slug) });
    }
    for (const [slug, label] of Object.entries(CONFIG.PF2E?.saves ?? {})) out.push({ value: slug, label: game.i18n.localize(label), save: true });
    return out;
}

export function statLabel(slug, lore = null) {
    if (lore) return lore;
    const opt = statisticOptions().find((o) => o.value === slug);
    if (!opt) return slug;
    return opt.save ? t("Secret.SaveLabel", { save: opt.label }) : opt.label;
}

function actionLabel(slug) {
    if (!slug) return "";
    const action = game.pf2e?.actions?.get?.(slug);
    if (action?.name) return game.i18n.localize(action.name);
    return slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** The player characters the GM can choose from: the party, else every character a player owns */
export function candidates() {
    const party = game.actors?.party?.members ?? [];
    const list = party.length ? party : (game.actors?.contents ?? game.actors ?? []).filter((a) => a.type === "character" && a.hasPlayerOwner);
    return list.filter((a) => a && !a.isToken);
}

/** The player who rolls for this creature (none: the GM rolls) */
export function rollerFor(actor) {
    const players = game.users.filter((u) => u.active && !u.isGM && actor?.testUserPermission?.(u, "OWNER"));
    return players.find((u) => u.character?.id === actor?.id) ?? players[0] ?? null;
}

/* -------------------------------------------- */
/*  The GM's request                            */
/* -------------------------------------------- */

export async function openRequestDialog() {
    if (!game.user.isGM) return null;
    const actors = candidates();
    const controlled = new Set((canvas?.tokens?.controlled ?? []).map((tk) => tk.actor?.id).filter(Boolean));
    const stats = statisticOptions();
    const statSelect = stats.map((o) => `<option value="${esc(o.value)}">${esc(o.save ? t("Secret.SaveLabel", { save: o.label }) : o.label)}</option>`).join("");
    const actionSelect = [`<option value="">${esc(t("Secret.NoAction"))}</option>`, ...ACTIONS.map((a) => `<option value="${esc(a.slug)}" data-stat="${esc(a.stat ?? "")}">${esc(actionLabel(a.slug))}</option>`)].join("");
    const people = actors.length
        ? actors
              .map((a) => {
                  const who = rollerFor(a);
                  const checked = controlled.size ? controlled.has(a.id) : true;
                  return `<label><input type="checkbox" name="actor" value="${esc(a.uuid)}" ${checked ? "checked" : ""}> ${esc(a.name)} <span class="nga-quiet">(${esc(who ? who.name : t("Secret.YouRoll"))})</span></label>`;
              })
              .join("")
        : `<p class="nga-quiet">${esc(t("Secret.NoCharacters"))}</p>`;
    const content = `<div class="nga-secret-form">
<label class="nga-field">${esc(t("Secret.Roll"))}<select name="statistic">${statSelect}<option value="lore">${esc(t("Secret.Lore"))}</option></select></label>
<label class="nga-field">${esc(t("Secret.LoreName"))}<input type="text" name="lore" placeholder="${esc(t("Secret.LorePlaceholder"))}"></label>
<label class="nga-field">${esc(t("Secret.For"))}<select name="action">${actionSelect}</select></label>
<label class="nga-field">${esc(t("Secret.Dc"))}<input type="number" name="dc" value="${Number(setting("secretLastDc")) || 20}" min="0" step="1" style="width: 6em"></label>
<fieldset><legend>${esc(t("Secret.Who"))}</legend>${people}</fieldset>
</div>`;
    const data = await foundry.applications.api.DialogV2.wait({
        window: { title: t("Secret.Title"), icon: "fa-solid fa-eye-slash" },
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
                label: t("Secret.Request"),
                icon: "fa-solid fa-eye-slash",
                default: true,
                callback: (_event, button) => {
                    const form = button.form;
                    return {
                        statistic: form.elements.statistic.value,
                        lore: form.elements.lore?.value?.trim() ?? "",
                        action: form.elements.action.value,
                        dc: Number(form.elements.dc.value),
                        actors: [...form.querySelectorAll("input[name=actor]:checked")].map((i) => i.value),
                    };
                },
            },
            { action: "cancel", label: t("Secret.Cancel") },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!data || typeof data !== "object") return null;
    return requestSecretRoll(data);
}

/**
 * GM: ask for a secret roll. `statistic` is "perception", a skill or save slug, or "lore" with `lore` naming it;
 * `action` an optional action slug; `actors` actor UUIDs. Returns the GM's results card.
 */
export async function requestSecretRoll({ statistic, lore = "", action = "", dc, actors = [] }) {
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
        if (!actor) continue;
        const key = actor.id;
        order.push(key);
        rows[key] = { actor: actor.uuid, name: actor.name, status: rollerFor(actor) ? "waiting" : "gm", player: rollerFor(actor)?.name ?? null };
    }
    const request = { statistic: slug, lore: loreName, action: action || null, dc: Number(dc), order, rows };
    const message = await ChatMessage.create({
        speaker: { alias: t("Secret.Speaker") },
        content: `<div class="nga-secret-card"></div>`,
        whisper: game.users.filter((u) => u.isGM).map((u) => u.id),
        flags: { [MOD]: { [FLAG]: request, display: true } },
    });
    for (const key of order) {
        const row = rows[key];
        if (row.status !== "waiting") continue;
        askPlayer(message, key).catch((err) => warn("Secret roll", err));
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
        result = await user.query(`${MOD}.ask`, { kind: "secretRoll", actor: actor.uuid, statistic: request.statistic, lore: request.lore, action: request.action, dc: request.dc }, { timeout: 30 * 60_000 });
    } catch (err) {
        warn("Secret roll: no answer", err?.message);
    }
    if (result?.success) await setRow(message, key, { ...result, status: "done", by: user.name });
    else await setRow(message, key, { status: "declined" });
}

async function setRow(message, key, data) {
    const live = game.messages?.get?.(message.id) ?? message;
    const request = foundry.utils.deepClone(live.flags?.[MOD]?.[FLAG] ?? null);
    if (!request?.rows?.[key]) return;
    request.rows[key] = { ...request.rows[key], ...data };
    await live.update({ [`flags.${MOD}.${FLAG}`]: request });
}

/* -------------------------------------------- */
/*  Rolling (the player's client, or the GM's)  */
/* -------------------------------------------- */

/** Roll it without showing anything: no chat card, no dice */
export async function rollSecretly(actor, { statistic, action, dc }) {
    const stat = actor?.getStatistic?.(statistic) ?? (statistic === "perception" ? actor?.perception : null) ?? actor?.skills?.[statistic] ?? actor?.saves?.[statistic] ?? null;
    if (!stat?.roll) return { status: "missing" };
    let captured = null;
    const roll = await stat.roll({
        dc: { value: dc },
        skipDialog: true,
        createMessage: false,
        extraRollOptions: ["secret", ...(action ? [`action:${action}`] : [])],
        callback: (r, success, rollMessage) => {
            captured = { roll: r, success, flags: rollMessage?.flags?.pf2e ?? {} };
        },
    });
    const r = captured?.roll ?? roll;
    const success = captured?.success ?? captured?.flags?.context?.outcome ?? (typeof r?.degreeOfSuccess === "number" ? DEGREES[r.degreeOfSuccess] : null);
    if (!r || !success) return null;
    const die = r.dice?.[0]?.total ?? r.terms?.[0]?.total ?? null;
    return {
        success,
        value: r.total,
        die,
        dc,
        modifiers: (captured?.flags?.modifiers ?? []).filter((m) => m.enabled !== false).map((m) => ({ label: m.label, modifier: m.modifier, slug: m.slug ?? null, type: m.type ?? null })),
    };
}

/** The player's client: the prompt names the roll, and a button rolls it */
onAsk("secretRoll", async ({ actor: actorUuid, statistic, lore, action, dc }) => {
    const actor = await fromUuid(actorUuid);
    if (!actor) return null;
    const what = action ? t("Secret.What", { roll: statLabel(statistic, lore), action: actionLabel(action) }) : statLabel(statistic, lore);
    const go = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Secret.PromptTitle"), icon: "fa-solid fa-eye-slash" },
        content: `<div class="nga-secret-prompt"><p><strong>${esc(actor.name)}</strong><br>${esc(what)}</p><p>${esc(t("Secret.PromptText"))}</p></div>`,
        yes: { label: t("Secret.RollButton", { roll: statLabel(statistic, lore) }), icon: "fa-solid fa-dice-d20", default: true },
        no: { label: t("Secret.NotNow") },
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (!go) return null;
    return rollSecretly(actor, { statistic, action, dc });
});

/** GM: the card's "Roll for…" button */
async function rollForThem(message, key) {
    const request = message.flags?.[MOD]?.[FLAG];
    const row = request?.rows?.[key];
    const actor = row ? await fromUuid(row.actor) : null;
    if (!actor) return;
    const result = await rollSecretly(actor, request);
    if (result?.success) await setRow(message, key, { ...result, status: "done", by: game.user.name });
    else if (result?.status === "missing") await setRow(message, key, { status: "missing" });
}

/* -------------------------------------------- */
/*  The GM's card                               */
/* -------------------------------------------- */

export function cardHtml(request) {
    const title = request.action ? t("Secret.What", { roll: statLabel(request.statistic, request.lore), action: actionLabel(request.action) }) : statLabel(request.statistic, request.lore);
    const breakdown = engine()?.breakdownHtml;
    const rows = (request.order ?? Object.keys(request.rows ?? {})).map((key) => {
        const r = request.rows[key];
        if (!r) return "";
        const name = `<td><strong>${esc(r.name)}</strong></td>`;
        if (r.status === "done") {
            const tip = breakdown ? breakdown(r, { title, showDc: true }) : "";
            return `<tr>${name}<td class="nga-num">${Number(r.die) || "—"}</td><td class="nga-num"><span class="nga-total" tabindex="0" data-tooltip-html="${esc(tip)}" data-tooltip-direction="LEFT">${Number(r.value)}</span></td><td><span class="nga-chip nga-chip-${esc(r.success)}">${esc(degreeLabel(r.success))}</span></td></tr>`;
        }
        if (r.status === "waiting") return `<tr>${name}<td colspan="3" class="nga-save-wait">${esc(t("Secret.WaitingFor", { player: r.player ?? "?" }))}</td></tr>`;
        if (r.status === "missing") return `<tr>${name}<td colspan="3" class="nga-save-quiet">${esc(t("Secret.Missing"))}</td></tr>`;
        const why = r.status === "declined" ? `<span class="nga-save-quiet">${esc(t("Secret.Declined"))}</span> ` : "";
        return `<tr>${name}<td colspan="3">${why}<button type="button" class="nga-save-button" data-nga-secret-roll="${esc(key)}">${esc(t("Secret.RollFor", { name: r.name }))}</button></td></tr>`;
    });
    return `<header class="nga-secret-head"><div><div class="nga-secret-title">${esc(t("Secret.CardTitle", { what: title }))}</div><div class="nga-secret-dc">DC ${Number(request.dc)}</div></div><span class="nga-secret-badge"><i class="fa-solid fa-eye-slash"></i> ${esc(t("Secret.GmOnly"))}</span></header>
<table class="nga-secret-table"><thead><tr><th>${esc(t("Secret.Creature"))}</th><th class="nga-num">d20</th><th class="nga-num">${esc(t("Saves.Total"))}</th><th>${esc(t("Secret.Result"))}</th></tr></thead><tbody>${rows.join("")}</tbody></table>
<p class="nga-secret-foot">${esc(t("Secret.Foot"))}</p>`;
}

/** Every client: draw the card from its data (players never get it: it's whispered to the GM) */
export function onRender(message, html) {
    const request = message.flags?.[MOD]?.[FLAG];
    if (!request) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const box = root?.querySelector?.(".nga-secret-card");
    if (!box) return;
    if (!game.user.isGM) {
        box.textContent = "";
        return;
    }
    box.innerHTML = cardHtml(request);
    for (const button of box.querySelectorAll("[data-nga-secret-roll]")) {
        button.addEventListener("click", (event) => {
            event.preventDefault();
            button.disabled = true;
            rollForThem(message, button.dataset.ngaSecretRoll).catch((err) => warn("Secret roll", err)).finally(() => (button.disabled = false));
        });
    }
}

/** The GM's token tools get a "Request a secret roll" button */
export function onSceneControls(controls) {
    if (!game.user.isGM || !on()) return;
    const tokens = controls?.tokens ?? controls?.token ?? (Array.isArray(controls) ? controls.find((c) => c.name === "token" || c.name === "tokens") : null);
    if (!tokens?.tools) return;
    const tool = {
        name: "ngaSecretRoll",
        title: t("Secret.Title"),
        icon: "fa-solid fa-eye-slash",
        button: true,
        visible: true,
    };
    // V13+: tools are a record and a button runs onChange; before that, a list and onClick
    if (Array.isArray(tokens.tools)) tokens.tools.push({ ...tool, onClick: () => openRequestDialog() });
    else tokens.tools.ngaSecretRoll = { ...tool, order: Object.keys(tokens.tools).length, onChange: () => openRequestDialog() };
}

