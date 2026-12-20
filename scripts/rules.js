/**
 * Rules: "when X happens with Y, do Z". Two kinds share one engine:
 *
 * - Your own rules, made in the rule editor (Configure Settings → Nuroch's General Automations → Rule editor).
 * - Built-in rules that ship with the Nuroch modules (General, Class and Spell Automation register theirs with
 *   `api.rules.register(source, rules)`). They're listed in the editor too, where each can be turned off.
 *
 * A rule has:
 * - trigger: used, check, save, attack, hit, crit, damageTaken, healingTaken, spellCast, selfEffect, itemAdded,
 *   itemRemoved, turnStart, turnEnd
 * - match: an ability, item, spell, weapon or effect name or slug ("*" for anything); `results` for checks, saves and
 *   attacks; an optional `predicate` (roll options the creature must have, as a JSON array)
 * - who: target, self, allies (within `range` feet of the user), party, origin (whoever made the effect or dealt the
 *   damage)
 * - action: text (what happens, written like ability text and read by the same reader), macro, optionOn, optionOff,
 *   badgeUp, badgeDown, removeEffect, removeCondition, effect (a UUID), or fn (a built-in rule's own function)
 */

import { MOD, DEGREES, setting, t, warn, esc, isActiveGM, tokenOf, slugOf } from "./util.js";
import * as Results from "./results.js";

export const TRIGGERS = ["used", "check", "save", "attack", "hit", "crit", "damageTaken", "healingTaken", "spellCast", "selfEffect", "itemAdded", "itemRemoved", "turnStart", "turnEnd"];
export const WHO = ["target", "self", "allies", "party", "origin"];
export const ACTIONS = ["text", "effect", "macro", "optionOn", "optionOff", "badgeUp", "badgeDown", "removeEffect", "removeCondition"];

/** Built-in rules by source module */
const builtIn = new Map();
export function register(source, list) {
    builtIn.set(source, (list ?? []).map((r, i) => ({ ...r, id: r.id ?? `${source}:${r.slug ?? i}`, builtIn: source })));
}

export function customRules() {
    try {
        const list = JSON.parse(setting("customRules") || "[]");
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}
function builtInOff() {
    try {
        return new Set(JSON.parse(setting("builtInRulesOff") || "[]"));
    } catch {
        return new Set();
    }
}
export function builtInRules() {
    const off = builtInOff();
    return [...builtIn.values()].flat().map((r) => ({ ...r, enabled: !off.has(r.id) }));
}
/** Every rule that's on */
export function rules() {
    return [...builtInRules(), ...customRules()].filter((r) => r.enabled !== false);
}

async function saveRules(list) {
    await game.settings.set(MOD, "customRules", JSON.stringify(list));
}

const slugify = (s) => String(s ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Does a rule's match fit one of these items or names? */
export function matches(rule, ...things) {
    const wants = String(rule.match ?? "").split(/\s*[|;]\s*/).map((w) => w.trim().toLowerCase()).filter(Boolean);
    if (!wants.length || wants.includes("*")) return true;
    return things.filter(Boolean).some((x) => {
        const name = String(x.name ?? x).toLowerCase();
        const slug = typeof x === "string" ? slugify(x) : slugOf(x);
        const source = String(x.sourceId ?? x._stats?.compendiumSource ?? "").toLowerCase();
        const traits = typeof x === "string" ? [] : x.system?.traits?.value ?? [];
        return wants.some((w) => w === name || slugify(w) === slug || (source && w === source) || (w.startsWith("trait:") && traits.includes(w.slice(6))));
    });
}

function predicateOk(rule, actor) {
    if (!rule.predicate) return true;
    let list = rule.predicate;
    if (typeof list === "string") {
        try {
            list = JSON.parse(list);
        } catch {
            return true;
        }
    }
    if (!Array.isArray(list) || !list.length) return true;
    const options = new Set(actor?.getRollOptions?.() ?? []);
    const P = game.pf2e?.Predicate;
    if (P) {
        try {
            return new P(list).test(options);
        } catch {
            return true;
        }
    }
    return list.every((o) => typeof o !== "string" || options.has(o));
}

/** Tokens a rule's "who" points at */
function recipients(rule, { self, selfToken, other, otherToken, origin }) {
    const who = rule.who ?? "target";
    if (who === "self") return [[self, selfToken ?? tokenOf(self)]];
    if (who === "target") return other ? [[other, otherToken ?? tokenOf(other)]] : [];
    if (who === "origin") return origin ? [[origin, tokenOf(origin)]] : [];
    if (who === "party") return (game.actors?.party?.members ?? []).map((a) => [a, tokenOf(a)]);
    if (who === "allies") {
        const from = selfToken ?? tokenOf(self);
        const range = Number(rule.range) || 30;
        return [...(from?.parent?.tokens ?? [])]
            .filter((tk) => tk.actor && tk.actor !== self && (self.isAllyOf ? self.isAllyOf(tk.actor) : tk.disposition === from.disposition))
            .filter((tk) => {
                try {
                    return (from.object?.distanceTo?.(tk.object) ?? 0) <= range;
                } catch {
                    return true;
                }
            })
            .map((tk) => [tk.actor, tk]);
    }
    return [];
}

/** One rule's action for one recipient */
async function act(rule, { item, self, selfToken, actor, token, record, ctx }) {
    const action = rule.action ?? "text";
    const name = rule.name || item?.name || t("Rules.Rule");
    if (action === "fn" && typeof rule.fn === "function") return rule.fn({ ...ctx, actor, token, record });
    if (action === "text") {
        if (!rule.text) return null;
        const html = `<p><strong>Success</strong> ${rule.text}</p>`;
        return Results.applyOutcome({ item: { name, img: item?.img }, degree: "success", side: "check", self, selfToken, other: actor, otherToken: token, html, record, roll: ctx.roll ?? null });
    }
    if (action === "effect") {
        const html = `<p><strong>Success</strong> @UUID[${rule.value}]</p>`;
        return Results.applyOutcome({ item: { name, img: item?.img }, degree: "success", side: "check", self, selfToken, other: actor, otherToken: token, html, record, roll: ctx.roll ?? null });
    }
    if (action === "macro") {
        const macro = await fromUuid(rule.value).catch(() => null);
        if (macro?.execute) await macro.execute({ actor, token: token?.object ?? token, item, self, target: actor, trigger: rule.trigger });
        record.summary.push(`<strong>${esc(token?.name ?? actor.name)}</strong>: ${esc(t("Rules.MacroRan", { name: macro?.name ?? rule.value }))}`);
        return null;
    }
    if (action === "optionOn" || action === "optionOff") {
        const [domain, ...rest] = String(rule.value ?? "").split(":");
        const option = rest.join(":");
        if (domain && option) await actor.toggleRollOption?.(domain, option, null, action === "optionOn");
        return null;
    }
    if (action === "badgeUp" || action === "badgeDown") {
        const effect = (actor.itemTypes?.effect ?? []).find((e) => matches({ match: rule.value }, e));
        const badge = effect?.system?.badge;
        if (badge && typeof badge.value === "number") {
            const value = Math.max(0, badge.value + (action === "badgeUp" ? 1 : -1));
            if (value === 0 && action === "badgeDown") await effect.delete();
            else await effect.update({ "system.badge.value": value });
        }
        return null;
    }
    if (action === "removeEffect") {
        const gone = (actor.itemTypes?.effect ?? []).filter((e) => matches({ match: rule.value }, e));
        if (gone.length) await actor.deleteEmbeddedDocuments("Item", gone.map((e) => e.id));
        return null;
    }
    if (action === "removeCondition") {
        for (const slug of String(rule.value ?? "").split(/[,|;]/).map((s) => slugify(s)).filter(Boolean)) {
            if (actor.hasCondition?.(slug)) await actor.decreaseCondition?.(slug, { forceRemove: true });
        }
        return null;
    }
    return null;
}

/**
 * GM: run the rules for a trigger. `item` is what was used (the weapon, the spell, the effect…); `self` its user;
 * `other` the target; `origin` whoever made it (for damage taken: the attacker).
 */
export async function run(trigger, { item = null, self, selfToken = null, other = null, otherToken = null, origin = null, degree = null, names = [], targetsOnly = false, roll = null, extra = {} } = {}) {
    if (!isActiveGM() || setting("enabled") === false || !self) return null;
    const list = rules().filter((r) => r.trigger === trigger);
    if (!list.length) return null;
    const record = { steps: [], summary: [] };
    const degreeKey = typeof degree === "number" ? DEGREES[degree] : degree;
    for (const rule of list) {
        if (!matches(rule, item, ...names)) continue;
        if (rule.results?.length && degreeKey && !rule.results.includes(degreeKey)) continue;
        if (rule.results?.length && !degreeKey && ["check", "save", "attack"].includes(trigger)) continue;
        if (!predicateOk(rule, self)) continue;
        if (targetsOnly && rule.who !== "target") continue;
        const ctx = { item, self, selfToken, other, otherToken, origin, degree: degreeKey, roll, rule, ...extra };
        for (const [actor, token] of recipients(rule, ctx)) {
            if (!actor) continue;
            try {
                await act(rule, { item, self, selfToken, actor, token, record, ctx });
            } catch (err) {
                warn(`Rule ${rule.name}`, err);
            }
        }
    }
    if (record.summary.length) await Results.announce(record, { actor: self, title: t("Rules.Ran", { name: item?.name ?? "" }) });
    return record;
}

/** GM: a creature's turn: rules matching an item or effect it has */
export async function onTurn(combatant, trigger) {
    const actor = combatant?.actor;
    if (!actor) return;
    const list = rules().filter((r) => r.trigger === trigger);
    if (!list.length) return;
    const token = combatant.token ?? tokenOf(actor);
    for (const item of actor.items ?? []) {
        if (!list.some((r) => matches(r, item))) continue;
        await run(trigger, { item, self: actor, selfToken: token, other: actor, otherToken: token });
    }
}

/** GM: damage or healing was applied (the system's "damage taken" card) */
export async function onDamageTaken(message) {
    const applied = message.flags?.pf2e?.appliedDamage;
    if (message.flags?.pf2e?.context?.type !== "damage-taken" || !applied?.uuid) return;
    const actor = await fromUuid(applied.uuid).catch(() => null);
    if (!actor) return;
    const originUuid = message.flags?.pf2e?.origin?.actor ?? null;
    const origin = originUuid ? await fromUuid(originUuid).catch(() => null) : null;
    const item = message.flags?.pf2e?.origin?.uuid ? await fromUuid(message.flags.pf2e.origin.uuid).catch(() => null) : null;
    const token = message.token ?? tokenOf(actor);
    // the taker's own items and effects ("whenever you take damage"), and the item that dealt it
    const trigger = applied.isHealing ? "healingTaken" : "damageTaken";
    const amount = (applied.updates ?? []).filter((u) => /hp\.value$/.test(u.path)).reduce((a, u) => a + Math.abs(u.value ?? 0), 0);
    const names = [item, ...(actor.items ?? [])];
    await run(trigger, { item, self: actor, selfToken: token, other: origin, otherToken: origin ? tokenOf(origin) : null, origin, names, extra: { amount } });
}

/** GM: an item was added to or removed from a creature */
export async function onItem(item, added) {
    if (!item?.actor || !["effect", "condition", "equipment", "consumable", "weapon", "armor", "feat", "action"].includes(item.type)) return;
    await run(added ? "itemAdded" : "itemRemoved", { item, self: item.actor, selfToken: tokenOf(item.actor), other: item.actor, otherToken: tokenOf(item.actor), origin: item.origin ?? null });
}

/* -------------------------------------------- */
/*  The editor                                  */
/* -------------------------------------------- */

const DialogV2 = () => foundry.applications.api.DialogV2;

function opt(list, current, prefix) {
    return list.map((k) => `<option value="${k}" ${current === k ? "selected" : ""}>${esc(t(`${prefix}.${k}`))}</option>`).join("");
}

async function editRule(rule = {}) {
    const degreeBoxes = DEGREES.slice().reverse().map((d) => `<label><input type="checkbox" name="results" value="${d}" ${rule.results?.includes(d) ? "checked" : ""}> ${esc(t(`Results.Degree.${d}`))}</label>`).join(" ");
    const content = `<div class="nga-secret-form nga-rule-form">
<label class="nga-field">${esc(t("Rules.Name"))}<input type="text" name="name" value="${esc(rule.name ?? "")}"></label>
<label class="nga-field">${esc(t("Rules.When"))}<select name="trigger">${opt(TRIGGERS, rule.trigger, "Rules.Trigger")}</select></label>
<label class="nga-field">${esc(t("Rules.Match"))}<input type="text" name="match" value="${esc(rule.match ?? "")}" placeholder="${esc(t("Rules.MatchHint"))}"></label>
<fieldset><legend>${esc(t("Rules.Results"))}</legend>${degreeBoxes}<p class="nga-quiet">${esc(t("Rules.ResultsHint"))}</p></fieldset>
<label class="nga-field">${esc(t("Rules.Who"))}<select name="who">${opt(WHO, rule.who ?? "target", "Rules.WhoList")}</select></label>
<label class="nga-field">${esc(t("Rules.Range"))}<input type="number" name="range" value="${esc(rule.range ?? 30)}" min="0" step="5" style="width:6em"></label>
<label class="nga-field">${esc(t("Rules.Action"))}<select name="action">${opt(ACTIONS, rule.action ?? "text", "Rules.ActionList")}</select></label>
<label class="nga-field">${esc(t("Rules.Text"))}<textarea name="text" rows="3" placeholder="${esc(t("Rules.TextHint"))}">${esc(rule.text ?? "")}</textarea></label>
<label class="nga-field">${esc(t("Rules.Value"))}<input type="text" name="value" value="${esc(rule.value ?? "")}" placeholder="${esc(t("Rules.ValueHint"))}"></label>
<label class="nga-field">${esc(t("Rules.Predicate"))}<input type="text" name="predicate" value="${esc(typeof rule.predicate === "string" ? rule.predicate : rule.predicate ? JSON.stringify(rule.predicate) : "")}" placeholder='["self:trait:undead"]'></label>
<p class="nga-quiet">${esc(t("Rules.TextHelp"))}</p>
</div>`;
    const data = await DialogV2().wait({
        window: { title: rule.id ? t("Rules.Edit") : t("Rules.Add"), icon: "fa-solid fa-wand-magic-sparkles" },
        position: { width: 540 },
        content,
        render: (_e, dialog) => {
            const root = dialog.element ?? dialog;
            for (const name of ["text", "value"]) {
                const field = root.querySelector?.(`[name=${name}]`);
                field?.addEventListener("drop", (event) => {
                    try {
                        const dropped = JSON.parse(event.dataTransfer.getData("text/plain"));
                        if (!dropped?.uuid) return;
                        event.preventDefault();
                        field.value = name === "text" ? `${field.value} @UUID[${dropped.uuid}]`.trim() : dropped.uuid;
                    } catch {
                        /* plain text */
                    }
                });
            }
        },
        buttons: [
            {
                action: "save", label: t("Rules.Save"), icon: "fa-solid fa-check", default: true,
                callback: (_e, button) => {
                    const f = button.form.elements;
                    return {
                        id: rule.id ?? foundry.utils.randomID(),
                        enabled: rule.enabled !== false,
                        name: f.name.value.trim(),
                        trigger: f.trigger.value,
                        match: f.match.value.trim(),
                        results: [...button.form.querySelectorAll("input[name=results]:checked")].map((i) => i.value),
                        who: f.who.value,
                        range: Number(f.range.value) || 30,
                        action: f.action.value,
                        text: f.text.value.trim(),
                        value: f.value.value.trim(),
                        predicate: f.predicate.value.trim(),
                    };
                },
            },
            { action: "cancel", label: t("Secret.Cancel") },
        ],
        rejectClose: false,
        modal: true,
    }).catch(() => null);
    return data && typeof data === "object" ? data : null;
}

function download(name, text) {
    if (typeof foundry.utils?.saveDataToFile === "function") return foundry.utils.saveDataToFile(text, "application/json", name);
    if (typeof globalThis.saveDataToFile === "function") return globalThis.saveDataToFile(text, "application/json", name);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = name;
    a.click();
}

async function importRules(list) {
    const result = await DialogV2().wait({
        window: { title: t("Rules.Import") },
        content: `<div class="nga-secret-form"><input type="file" name="file" accept=".json,application/json"><label><input type="checkbox" name="replace"> ${esc(t("Rules.ImportReplace"))}</label></div>`,
        buttons: [
            { action: "ok", label: t("Rules.Import"), default: true, callback: async (_e, button) => {
                const file = button.form.elements.file.files?.[0];
                if (!file) return null;
                try {
                    const parsed = JSON.parse(await file.text());
                    return { rules: Array.isArray(parsed) ? parsed : parsed.rules ?? [], replace: button.form.elements.replace.checked };
                } catch {
                    ui.notifications?.warn(t("Rules.ImportBad"));
                    return null;
                }
            } },
            { action: "cancel", label: t("Secret.Cancel") },
        ],
        rejectClose: false,
    }).catch(() => null);
    if (!result?.rules) return;
    const incoming = result.rules.filter((r) => r && TRIGGERS.includes(r.trigger)).map((r) => ({ ...r, id: r.id ?? foundry.utils.randomID(), builtIn: undefined }));
    const merged = result.replace ? incoming : [...list.filter((r) => !incoming.some((i) => i.id === r.id)), ...incoming];
    await saveRules(merged);
}

export async function openEditor() {
    if (!game.user.isGM) return;
    let showBuiltIn = false;
    for (;;) {
        const list = customRules();
        const built = builtInRules();
        let picked = null;
        const row = (r, key) => `<tr><td><input type="checkbox" data-toggle="${key}" ${r.enabled !== false ? "checked" : ""}></td><td><strong>${esc(r.name || "—")}</strong><br><span class="nga-quiet">${esc(t(`Rules.Trigger.${r.trigger}`))} · ${esc(r.match || "*")}${r.builtIn ? ` · ${esc(r.builtIn)}` : ""}</span></td><td class="nga-num">${r.builtIn ? "" : `<button type="button" class="nga-save-button" data-edit="${key}">${esc(t("Rules.EditShort"))}</button> <button type="button" class="nga-save-button" data-delete="${key}">${esc(t("Rules.Delete"))}</button>`}</td></tr>`;
        const rows = list.length ? list.map((r, i) => row(r, `c${i}`)).join("") : `<tr><td colspan="3" class="nga-quiet">${esc(t("Rules.None"))}</td></tr>`;
        const builtRows = showBuiltIn ? `<tr><th colspan="3">${esc(t("Rules.BuiltIn", { count: built.length }))}</th></tr>${built.map((r, i) => row(r, `b${i}`)).join("")}` : "";
        const content = `<div class="nga-secret-card nga-rules-list"><table class="nga-secret-table"><thead><tr><th>${esc(t("Rules.On"))}</th><th>${esc(t("Rules.Rule"))}</th><th></th></tr></thead><tbody>${rows}${builtRows}</tbody></table><p class="nga-secret-foot">${esc(t("Rules.Intro"))}</p></div>`;
        const result = await DialogV2().wait({
            window: { title: t("Rules.Title"), icon: "fa-solid fa-wand-magic-sparkles" },
            position: { width: 600, height: "auto" },
            content,
            render: (_e, dialog) => {
                const root = dialog.element ?? dialog;
                root.querySelectorAll?.("[data-edit]").forEach((b) => b.addEventListener("click", () => { picked = { edit: b.dataset.edit }; dialog.close(); }));
                root.querySelectorAll?.("[data-delete]").forEach((b) => b.addEventListener("click", () => { picked = { del: b.dataset.delete }; dialog.close(); }));
                root.querySelectorAll?.("[data-toggle]").forEach((b) => b.addEventListener("change", () => { picked = { toggle: b.dataset.toggle, on: b.checked }; dialog.close(); }));
            },
            buttons: [
                { action: "add", label: t("Rules.Add"), icon: "fa-solid fa-plus", callback: () => "add" },
                { action: "builtin", label: showBuiltIn ? t("Rules.HideBuiltIn") : t("Rules.ShowBuiltIn"), callback: () => "builtin" },
                { action: "export", label: t("Rules.Export"), icon: "fa-solid fa-file-export", callback: () => "export" },
                { action: "import", label: t("Rules.Import"), icon: "fa-solid fa-file-import", callback: () => "import" },
                { action: "close", label: t("Rules.Close"), default: true, callback: () => "close" },
            ],
            rejectClose: false,
            modal: false,
        }).catch(() => null);
        const index = (key) => Number(String(key).slice(1));
        if (picked?.edit) {
            const edited = await editRule(list[index(picked.edit)]);
            if (edited) await saveRules(list.map((r, i) => (i === index(picked.edit) ? edited : r)));
            continue;
        }
        if (picked?.del) {
            const r = list[index(picked.del)];
            const ok = await DialogV2().confirm({ window: { title: t("Rules.Delete") }, content: `<p>${esc(t("Rules.DeleteSure", { name: r?.name ?? "" }))}</p>`, rejectClose: false }).catch(() => false);
            if (ok) await saveRules(list.filter((_r, i) => i !== index(picked.del)));
            continue;
        }
        if (picked?.toggle) {
            if (picked.toggle.startsWith("b")) {
                const off = builtInOff();
                const id = built[index(picked.toggle)]?.id;
                if (picked.on) off.delete(id);
                else off.add(id);
                await game.settings.set(MOD, "builtInRulesOff", JSON.stringify([...off]));
            } else {
                await saveRules(list.map((r, i) => (i === index(picked.toggle) ? { ...r, enabled: picked.on } : r)));
            }
            continue;
        }
        if (result === "add") {
            const added = await editRule({});
            if (added) await saveRules([...list, added]);
            continue;
        }
        if (result === "builtin") {
            showBuiltIn = !showBuiltIn;
            continue;
        }
        if (result === "export") {
            download("nuroch-rules.json", JSON.stringify(list, null, 2));
            continue;
        }
        if (result === "import") {
            await importRules(list);
            continue;
        }
        return;
    }
}

/** Blind rolls: which checks, and the other blind-roll options */
export async function openBlindRolls() {
    if (!game.user.isGM) return;
    const { BLIND_CHOICES, blindList } = await import("./extras.js");
    const current = new Set(blindList());
    const name = (slug) => {
        const action = game.pf2e?.actions?.get?.(slug);
        return action?.name ? game.i18n.localize(action.name) : slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    };
    const boxes = BLIND_CHOICES.map((s) => `<label><input type="checkbox" name="blind" value="${s}" ${current.has(s) ? "checked" : ""}> ${esc(name(s))}</label>`).join("");
    const picked = await DialogV2().wait({
        window: { title: t("Settings.blindRollsMenu.name"), icon: "fa-solid fa-eye-slash" },
        content: `<div class="nga-secret-form"><p class="nga-quiet">${esc(t("Blind.Intro"))}</p><fieldset class="nga-blind-grid">${boxes}</fieldset></div>`,
        buttons: [
            { action: "save", label: t("Rules.Save"), default: true, callback: (_e, button) => [...button.form.querySelectorAll("input[name=blind]:checked")].map((i) => i.value) },
            { action: "cancel", label: t("Secret.Cancel") },
        ],
        rejectClose: false,
    }).catch(() => null);
    if (Array.isArray(picked)) await game.settings.set(MOD, "blindRolls", JSON.stringify(picked));
}

/** Settings menus: they open the dialogs above */
const AppV2 = globalThis.foundry?.applications?.api?.ApplicationV2 ?? class {};
export class RulesMenu extends AppV2 {
    async render() {
        openEditor();
        return this;
    }
}
export class BlindRollsMenu extends AppV2 {
    async render() {
        openBlindRolls();
        return this;
    }
}
