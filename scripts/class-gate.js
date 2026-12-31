/**
 * Class abilities that aren't automated are left alone.
 *
 * Class feats, class features and actions with a class trait are only handled when Class Automation says it
 * automates them (by slug, or a whole class such as the kineticist). Everything else is left to the system and the
 * table: the modules don't read its text for results, effects, choices or Strike riders. When such an ability makes
 * Strikes (Hunted Shot, Double Slice, finishers…), that creature's Strikes aren't rolled or applied automatically
 * until the end of its turn, its next action, or a minute, so the ability's own rules (combined damage and so on)
 * can be followed by hand. Explicit rules (the rule editor's, and the built-in rules of the other modules) still run.
 * The system's own self-effect button on a card is still pressed for you: that is the system's automation, not ours.
 */

import { setting, slugOf } from "./util.js";

const automatedSlugs = new Set();
const automatedClasses = new Set();

/** Class Automation: these abilities (slugs) are automated */
export function automated(slugs) {
    for (const s of slugs ?? []) if (s) automatedSlugs.add(String(s));
}
/** Class Automation: every ability of these classes (class traits, such as "kineticist") is automated */
export function automatedClass(traits) {
    for (const s of traits ?? []) if (s) automatedClasses.add(String(s));
}

const classTraits = () => new Set(Object.keys(CONFIG.PF2E?.classTraits ?? {}));
const traitsOf = (item) => item?.system?.traits?.value ?? [];

/** A class ability: a class feat or class feature, or an action (or feat) with a class trait. Spells aren't. */
export function isClassAbility(item) {
    if (!item || item.type === "spell") return false;
    if (item.type === "feat" && ["class", "classfeature"].includes(item.system?.category ?? item.category)) return true;
    if (!["feat", "action"].includes(item.type)) return false;
    const classes = classTraits();
    return traitsOf(item).some((tr) => classes.has(tr));
}

/** Class Automation switched off for this character (the GM's per-character panel): treated as not automated */
const classOffFor = (item) => globalThis.NurochAutomation?.on?.(item?.actor, "class") === false;

export function isAutomated(item) {
    if (classOffFor(item)) return false;
    if (automatedSlugs.has(slugOf(item))) return true;
    return traitsOf(item).some((tr) => automatedClasses.has(tr)) || (traitsOf(item).includes("impulse") && automatedClasses.has("kineticist"));
}

/** Class Automation applies these abilities' damage itself (slugs, or whole classes by trait) */
const damageSlugs = new Set();
const damageClasses = new Set();
export function appliesDamage(slugs = [], classes = []) {
    for (const s of slugs ?? []) if (s) damageSlugs.add(String(s));
    for (const c of classes ?? []) if (c) damageClasses.add(String(c));
}
/** Or decided case by case: fn(item, message) → true when Class Automation applies that damage card */
const damageTests = [];
export function appliesDamageIf(fn) {
    if (typeof fn === "function") damageTests.push(fn);
}
/** Does Class Automation apply this ability's damage (this card)? */
export function classAppliesDamage(item, message = null) {
    if (!item || classOffFor(item)) return false;
    if (damageSlugs.has(slugOf(item))) return true;
    for (const fn of damageTests) {
        try {
            const answer = fn(item, message);
            if (answer === true || answer === false) return answer;
        } catch {
            /* ignore */
        }
    }
    return traitsOf(item).some((tr) => damageClasses.has(tr)) || (traitsOf(item).includes("impulse") && damageClasses.has("kineticist"));
}

/** Should the modules leave this item alone? */
export function leaveAlone(item) {
    if (setting("classGate") === false) return false;
    return isClassAbility(item) && !isAutomated(item);
}

/* -------------------------------------------- */
/*  Strikes made by an ability left alone       */
/* -------------------------------------------- */

const windows = new Map(); // actor uuid -> { item, until, message }
const MAKES_STRIKES = /\b(?:make|makes|attempt) (?:an?|two|three|one|up to \w+|\w+) (?:melee |ranged |unarmed )?Strikes?\b|\bStrikes? (?:against|with)\b|\bthen Strike\b|\bStride\b[^.]*\bStrike\b/i;

/** Every client: a card was posted. An ability left alone that makes Strikes opens a window for its creature. */
export function onCard(message) {
    const actor = message?.actor;
    if (!actor) return;
    const item = message.item;
    const ctx = message.flags?.pf2e?.context?.type;
    if (["attack-roll", "damage-roll", "saving-throw", "skill-check", "perception-check", "flat-check"].includes(ctx)) return;
    // Another action (not a roll) ends the window
    const open = windows.get(actor.uuid);
    if (open && !open.held && open.message !== message.id) windows.delete(actor.uuid);
    if (!item || !leaveAlone(item)) return;
    if (!MAKES_STRIKES.test(String(item.system?.description?.value ?? "").replace(/<[^>]+>/g, " "))) return;
    windows.set(actor.uuid, { item: item.name, until: Date.now() + 60_000, message: message.id });
}

/** Is this creature in the middle of an ability left alone? (its Strikes aren't rolled or applied for it) */
/** Another module holds a creature's Strikes for a moment (a tactic whose Strikes combine their damage) */
export function hold(actor, item, ms = 60_000) {
    if (!actor?.uuid) return;
    windows.set(actor.uuid, { item: item?.name ?? "", until: Date.now() + ms, message: null, held: true });
}

export function release(actor) {
    if (actor?.uuid) windows.delete(actor.uuid);
}

export function inWindow(actor) {
    const w = actor ? windows.get(actor.uuid) : null;
    if (!w) return false;
    if (Date.now() > w.until) {
        windows.delete(actor.uuid);
        return false;
    }
    return true;
}

export function endWindow(actor) {
    if (actor) windows.delete(actor.uuid);
}

export const _test = { windows, automatedSlugs, automatedClasses, MAKES_STRIKES };
