/**
 * Results of actions, feats and monster abilities, read from their own text (see results.js):
 *
 * - Checks against a target: Demoralize, Feint, Bon Mot, Aid, Treat Poison and every other skill action or feat that
 *   rolls against someone. The result section of its text is applied to the target, or to you ("You are off-guard…").
 * - Saves against an ability that isn't a spell or an impulse: a monster's Breath Weapon or aura, a feat like Stunning
 *   Blows. The saver gets what its result says.
 *
 * Things other parts of the modules do are left to them: maneuvers, Treat Wounds, Battle Medicine, Escape, afflictions,
 * spells (Spell Automation) and kineticist impulses (Class Automation). Class Automation can name more with
 * `api.results.handled(slugs)`.
 */

import { MOD, DEGREES, setting, t, esc, isActiveGM, slugOf, traitsOf, tokenOf } from "./util.js";
import * as Results from "./results.js";
import * as Immunity from "./immunity.js";
import * as Rules from "./rules.js";
import * as ClassGate from "./class-gate.js";

const on = (key) => setting("enabled") !== false && setting(key) !== false;

/** Done elsewhere, or about who sees whom (not something to apply) */
const SKIP = new Set([
    "grapple", "trip", "shove", "disarm", "escape", "reposition", "treat-wounds", "battle-medicine", "administer-first-aid",
    "recall-knowledge", "seek", "sense-motive", "hide", "sneak", "create-a-diversion", "avoid-notice", "point-out",
    "steal", "palm-an-object", "lie", "impersonate", "identify-magic", "identify-alchemy", "decipher-writing", "track",
    "sense-direction", "earn-income", "craft", "repair", "request", "coerce", "make-an-impression", "gather-information",
    "tumble-through", "balance", "climb", "swim", "force-open", "pick-a-lock", "disable-a-device", "conceal-an-object",
    "learn-a-spell", "borrow-an-arcane-spell", "create-forgery", "perform", "squeeze", "cover-tracks", "command-an-animal",
]);
const handledElsewhere = new Set();
export function handled(slugs) {
    for (const s of slugs ?? []) handledElsewhere.add(s);
}

export function skipItem(item) {
    if (!item) return true;
    const slug = slugOf(item);
    if (SKIP.has(slug) || handledElsewhere.has(slug)) return true;
    if (item.type === "spell" || item.type === "weapon" || item.type === "melee") return true;
    if (ClassGate.leaveAlone(item)) return true; // a class ability that isn't automated: left to the table
    const traits = traitsOf(item);
    if (traits.includes("impulse")) return true;
    // afflictions run their own stages
    if (/<strong>\s*Stage 1\b/i.test(item.system?.description?.value ?? "")) return true;
    return false;
}

/* -------------------------------------------- */
/*  One line per card                           */
/* -------------------------------------------- */

const pending = new Map();
function report(key, { actor, title }, lines) {
    if (!lines?.length || setting("announceResults") === false) return;
    const entry = pending.get(key) ?? { actor, title, lines: [], timer: null };
    entry.lines.push(...lines);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
        pending.delete(key);
        Results.announce({ summary: entry.lines }, { actor: entry.actor, title: entry.title }).catch(() => {});
    }, 1200);
    pending.set(key, entry);
}

/* -------------------------------------------- */
/*  Checks                                      */
/* -------------------------------------------- */

/** What each check did: message|target → record */
const checks = new Map();

function docOf(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

function actionSlug(ctx) {
    return (ctx.options ?? []).map((o) => String(o).match(/^action:([a-z0-9-]+)$/)?.[1]).find(Boolean) ?? null;
}

/** Aid's bonus by result: +1, +2 (+3 master, +4 legendary), −1 */
function aidSelection(message, degreeKey) {
    if (degreeKey === "success") return 1;
    if (degreeKey === "criticalFailure") return -1;
    if (degreeKey !== "criticalSuccess") return null;
    const ctx = message.flags?.pf2e?.context ?? {};
    const stat = message.actor?.getStatistic?.(ctx.domains?.find?.((d) => message.actor?.skills?.[d]) ?? "");
    const rank = stat?.rank ?? 0;
    return rank >= 4 ? 4 : rank >= 3 ? 3 : 2;
}

/** GM: a check against a target was rolled, or its result changed */
export async function onCheck(message, { changed = false } = {}) {
    if (!on("skillResults") || !isActiveGM()) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (!["skill-check", "perception-check", "check"].includes(ctx.type) || !DEGREES.includes(ctx.outcome)) return;
    if (message.flags?.[MOD]?.flatCheck?.passed === false) return;
    const actor = message.actor;
    if (!actor) return;
    let item = message.item && !["weapon", "melee", "spell"].includes(message.item.type) ? message.item : null;
    const slug = actionSlug(ctx);
    if (!item && slug) item = await Immunity.itemForAction(actor, slug);
    if (!item || skipItem(item) || (slug && (SKIP.has(slug) || handledElsewhere.has(slug)))) return;
    const target = docOf(ctx.target?.token) ?? (ctx.target?.actor ? tokenOf(docOf(ctx.target.actor)) : null);
    if (target?.actor === actor) return;
    const key = `${message.id}|${target?.uuid ?? "-"}`;
    const prev = checks.get(key);
    if (prev) {
        if (!changed || prev.outcome === ctx.outcome) return;
        await Results.undoOutcome(prev.record);
    }
    const record = { steps: [], summary: [] };
    checks.set(key, { outcome: ctx.outcome, record });
    if (checks.size > 300) checks.delete(checks.keys().next().value);
    // a target that's already immune to this from you gets nothing (Immunity posts the note)
    if (target?.actor && Immunity.immuneTo(target.actor, slugOf(item), actor.uuid)) return;
    const degree = DEGREES.indexOf(ctx.outcome);
    const roll = { total: message.rolls?.[0]?.total ?? null, degreeOfSuccess: degree };
    const adjustLink = slugOf(item) === "aid" ? (source) => {
        const value = aidSelection(message, ctx.outcome);
        if (value !== null) foundry.utils.setProperty(source, "flags.system.rulesSelections.aidBonus", value);
        return value !== null;
    } : null;
    await Results.applyOutcome({
        item, degree, side: "check", self: actor, selfToken: message.token ?? tokenOf(actor),
        other: target?.actor ?? null, otherToken: target ?? null, roll, record, adjustLink,
        allies: target ? [target] : [],
    });
    report(message.id, { actor, title: t("Results.Title", { name: item.name, result: t(`Results.Degree.${ctx.outcome}`) }) }, record.summary);
    const ruled = await Rules.run("check", { item, self: actor, selfToken: message.token ?? tokenOf(actor), other: target?.actor ?? null, otherToken: target ?? null, degree });
    if (ruled) record.steps.push(...ruled.steps);
}

/* -------------------------------------------- */
/*  Saves                                       */
/* -------------------------------------------- */

/**
 * GM: a creature's save against an item (called by Outcomes, which undoes this when the result changes). Resolves
 * to the record of what was done.
 */
export async function onSave({ item, token, degree, source, messageId }) {
    if (!isActiveGM() || !token?.actor || !item) return null;
    const self = source ?? item.actor ?? null;
    if (!self || self === token.actor) return null;
    const record = { steps: [], summary: [] };
    const ruled = await Rules.run("save", { item, self, selfToken: tokenOf(self), other: token.actor, otherToken: token, degree });
    if (ruled) record.steps.push(...ruled.steps);
    if (!on("abilityResults") || skipItem(item)) return record;
    await Results.applyOutcome({
        item, degree, side: "save", self, selfToken: tokenOf(self), other: token.actor, otherToken: token,
        roll: { total: null, degreeOfSuccess: degree }, record,
    });
    report(messageId ?? item.uuid, { actor: self, title: t("Results.SaveTitle", { name: item.name }) }, record.summary);
    return record;
}

export const _test = { checks, SKIP, aidSelection };
export { esc };
