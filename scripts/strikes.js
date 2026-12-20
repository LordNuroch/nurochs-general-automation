/**
 * What happens after a Strike hits, read from the notes the system puts on the damage roll:
 *
 * - Critical specialization (sword: off-guard, hammer: prone unless a Fortitude save, sling: stunned…), the weapon's
 *   own group text or an alternate one a feat grants.
 * - Property runes (Fearsome: frightened 1, Thundering, Frost…) and any other note for that result.
 * - Monster Strikes that list Grab, Knockdown, Push or another ability: the monster's owner is offered the follow-up
 *   (Grab and Improved Grab roll the Grapple, Knockdown a Trip, Push a Shove; other abilities apply their text).
 *
 * A note that needs a save ("unless it succeeds at a Fortitude save", "must succeed … or be stunned 1") has the target
 * roll it (players are asked), then the failure's text is applied. Notes that only describe something ("electricity
 * arcs to two creatures of your choice") are left on the card.
 *
 * Also: a "next melee attack" off-guard (Feint's success) is used up by the first melee Strike against that creature.
 */

import { MOD, DEGREES, setting, t, warn, esc, isActiveGM, tokenOf, slugOf, rollSave, askOwner, onAsk } from "./util.js";
import * as Results from "./results.js";
import * as Rules from "./rules.js";
import * as Items from "./items.js";
import * as ActionEffects from "./action-effects.js";

const on = (key) => setting("enabled") !== false && setting(key) !== false;
const done = new Set();

function docOf(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

function localize(text) {
    const s = String(text ?? "");
    if (/^[A-Z][A-Za-z0-9]+(?:\.[A-Za-z0-9-]+)+$/.test(s)) {
        const v = game.i18n.localize(s);
        return v === s ? "" : v;
    }
    return s;
}

/** A save in a sentence: "@Check[fortitude|dc:24] … or be X", "unless it succeeds at a @Check[reflex|against:class] save" */
export function saveGate(sentence) {
    const m = sentence.match(/@Check\[([a-z]+)([^\]]*)\]/i);
    if (!m) return null;
    const plain = Results.plainOf(sentence);
    if (!/\b(?:or be|or become|or is|or are|or fall|or it|or they|unless (?:it|they|the target) succeeds?|must succeed|has to succeed)\b/i.test(plain)) return null;
    const dc = Number(m[2].match(/\bdc:(\d+)/)?.[1]) || null;
    const against = m[2].match(/\bagainst:([a-z-]+)/)?.[1] ?? (dc ? null : "class");
    const traits = (m[2].match(/\btraits:([^|]+)/)?.[1] ?? "").split(",").filter(Boolean);
    return { statistic: m[1].toLowerCase(), dc, against, traits };
}

/** The failure's text from a save-gated sentence */
export function failureText(sentence) {
    let s = sentence
        .replace(/\s*\((?:or [^)]*)?on a critical failure\)/i, "")
        .replace(/\s*unless (?:it|they|the target) succeeds? at an? @Check\[[^\]]*\](?:\{[^}]*\})?(?: save)?(?: against your [a-z ]+DC)?/i, "")
        .replace(/\b(?:has to|must) succeed at an? @Check\[[^\]]*\](?:\{[^}]*\})?(?: save)?(?: against your [a-z ]+DC)?\s*or\s*(?:be|become)\b/i, "becomes")
        .replace(/^(?:on a critical hit|when you critically hit[^,]*),\s*/i, "");
    if (!/^(?:the target|it|the creature)\b/i.test(Results.plainOf(s))) s = s.replace(/^the target\b/i, "The target");
    return s;
}

function dcOf(gate, actor, item) {
    if (gate.dc) return gate.dc;
    const classDC = actor?.classDC?.dc?.value ?? actor?.attributes?.classDC?.value ?? actor?.system?.attributes?.classDC?.value;
    if (typeof classDC === "number") return classDC;
    const spell = actor?.spellcasting?.base?.dc?.value;
    if (typeof spell === "number") return spell;
    return item?.actor?.system?.details?.level?.value ? 14 + item.actor.system.details.level.value : null;
}

/** Apply one note's text to the target */
async function applyNote(text, { actor, token, target, item, title, record, outcome }) {
    for (const sentence of Results.sentencesOf(text)) {
        const plain = Results.plainOf(sentence);
        // choices, damage to gear and conditional riders are left on the card
        if (/\byou (?:can|may)\b|\bof your choice\b|\byou choose\b|\b(?:armor|shield)\b[^.]*\btakes?\b/i.test(plain) && !/\b(?:knock|move)\b[^.]*\bfeet\b/i.test(plain)) continue;
        if (/^(?:if|when (?!you critically hit)|whenever)\b/i.test(plain) && !/^when you critically hit/i.test(plain)) continue;
        const gate = saveGate(sentence);
        if (gate) {
            const dc = dcOf(gate, actor, item);
            if (!dc) continue;
            const degree = await rollSave(target, { statistic: gate.statistic, dc, label: title, traits: gate.traits });
            if (degree === null || degree >= 2) continue;
            const body = failureText(sentence);
            const crit = sentence.match(/\((?:or )?([^)]*) on a critical failure\)/i)?.[1];
            const html = `<p><strong>Failure</strong> ${body}</p><p><strong>Critical Failure</strong> ${crit ? body.replace(/\bfor (\d+|a|an|one) (round|minute|hour|day)s?\b/i, crit) : body}</p>`;
            await Results.applyOutcome({ item: { name: title, img: item?.img }, degree, side: "save", self: actor, selfToken: token, other: target.actor, otherToken: target, html, record });
            continue;
        }
        const body = sentence.replace(/^(?:on a critical hit|when you critically hit[^,]*),\s*/i, "");
        const html = `<p><strong>Success</strong> ${body}</p>`;
        await Results.applyOutcome({ item: { name: title, img: item?.img }, degree: "success", side: "check", self: actor, selfToken: token, other: target.actor, otherToken: target, html, record, roll: { degreeOfSuccess: DEGREES.indexOf(outcome) } });
    }
}

/** Notes that aren't effects to apply: system reminders and things other parts already do */
function skipNote(note) {
    const text = `${note.title ?? ""} ${note.text ?? ""}`;
    return /PF2E\.(?:Actions|SpecificRule\.(?:Strike|Damage))|Effect: |persistent damage you deal|PF2E\.Item\.Weapon\.Rune\.Property\.(?:Note\.)?Ghost/i.test(text);
}

/** GM: a Strike's damage roll — its critical specialization, runes and other notes */
export async function onDamage(message) {
    if (setting("enabled") === false || !isActiveGM()) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (ctx.type !== "damage-roll" || !["success", "criticalSuccess"].includes(ctx.outcome) || done.has(message.id)) return;
    const item = message.item;
    if (!item || !["weapon", "melee"].includes(item.type)) return;
    const actor = message.actor;
    const target = docOf(ctx.target?.token) ?? (ctx.target?.actor ? tokenOf(docOf(ctx.target.actor)) : null);
    if (!actor || !target?.actor || target.actor === actor) return;
    if (message.flags?.[MOD]?.flatCheck?.passed === false) return;
    done.add(message.id);
    const token = message.token ?? tokenOf(actor);
    const record = { steps: [], summary: [] };
    for (const note of on("strikeNotes") ? ctx.notes ?? [] : []) {
        if (skipNote(note)) continue;
        if (Items.SPECIAL_NOTES.test(String(note.text ?? ""))) {
            await Items.specialNote(note, { message, actor, token, target, item }).catch((err) => warn("Strike note", err));
            continue;
        }
        const text = localize(note.text);
        if (!text) continue;
        const title = localize(note.title) || item.name;
        await applyNote(text, { actor, token, target, item, title, record, outcome: ctx.outcome }).catch((err) => warn("Strike note", err));
    }
    if (record.summary.length) await Results.announce(record, { actor, title: t("Strike.Title", { name: item.name }) });
    await ActionEffects.applyRider({ actor, token, target, outcome: ctx.outcome }).catch((err) => warn("Strike rider", err));
    await Rules.run(ctx.outcome === "criticalSuccess" ? "crit" : "hit", { item, self: actor, selfToken: token, other: target.actor, otherToken: target }).catch((err) => warn("Rules", err));
    if (ctx.outcome === "criticalSuccess") await Rules.run("hit", { item, self: actor, selfToken: token, other: target.actor, otherToken: target }).catch((err) => warn("Rules", err));
    await monsterFollowUps(message, { actor, token, target, item }).catch((err) => warn("Monster Strike", err));
}

/* -------------------------------------------- */
/*  Grab, Knockdown, Push…                      */
/* -------------------------------------------- */

const FOLLOW_UPS = {
    grab: { action: "grapple", free: false },
    "improved-grab": { action: "grapple", free: true },
    knockdown: { action: "trip", free: false },
    "improved-knockdown": { action: "trip", free: true },
    push: { action: "shove", free: false },
    "improved-push": { action: "shove", free: true },
};

async function monsterFollowUps(message, { actor, token, target, item }) {
    const mode = setting("monsterFollowUps") ?? "ask";
    if (mode === "off" || item.type !== "melee") return;
    const effects = item.system?.attackEffects?.value ?? [];
    for (const slug of effects) {
        const follow = FOLLOW_UPS[slug];
        const ability = (actor.itemTypes?.action ?? []).find((a) => slugOf(a) === slug) ?? null;
        const name = ability?.name ?? slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
        if (follow) {
            const go = mode === "always" || (await ask(actor, t("Strike.FollowUp", { ability: name, target: target.name, free: follow.free ? t("Strike.Free") : t("Strike.OneAction") })));
            if (!go) continue;
            await rollManeuver(actor, token, target, follow.action);
            continue;
        }
        // another ability on the Strike (Swarming Bites, a poison…): its text, if it says what happens
        if (!ability) continue;
        const text = Results.expandText(ability.system?.description?.value ?? "");
        if (/<strong>\s*Stage 1\b/i.test(text)) continue; // afflictions run on their own
        const record = { steps: [], summary: [] };
        await applyNote(text, { actor, token, target, item: ability, title: ability.name, record, outcome: "success" });
        if (record.summary.length) await Results.announce(record, { actor, title: ability.name });
    }
}

/** Ask the monster's owner (the GM) whether to use a follow-up */
async function ask(actor, question) {
    const answer = await askOwner(actor, { kind: "ngaYesNo", question }, 60_000).catch(() => null);
    return answer === true;
}

onAsk("ngaYesNo", async ({ question }) =>
    foundry.applications.api.DialogV2.confirm({ window: { title: t("Strike.FollowUpTitle") }, content: `<p>${esc(question)}</p>`, rejectClose: false, modal: false }).catch(() => false));

/** The monster attempts the maneuver (no multiple attack penalty); General's maneuvers apply the result */
async function rollManeuver(actor, token, target, action) {
    const act = game.pf2e?.actions?.get?.(action);
    if (!act?.use) return;
    await act.use({ actors: [actor], target: target.object ?? target, multipleAttackPenalty: 0, rollOptions: [`${MOD}:follow-up`] }).catch((err) => warn(`Could not roll ${action}`, err));
}

/* -------------------------------------------- */
/*  Feint's "next melee attack"                 */
/* -------------------------------------------- */

/** GM: a melee Strike against a creature uses up a once-only off-guard against it */
export async function onAttack(message) {
    if (!isActiveGM()) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (ctx.type !== "attack-roll" || !ctx.target?.token) return;
    const actor = message.actor;
    const item = message.item;
    const target = docOf(ctx.target.token);
    Items.rememberAttack(message);
    if (["failure", "criticalFailure"].includes(ctx.outcome)) ActionEffects.dropRider(actor);
    if (actor && target?.actor) await Rules.run("attack", { item, self: actor, selfToken: message.token ?? tokenOf(actor), other: target.actor, otherToken: target, degree: ctx.outcome }).catch((err) => warn("Rules", err));
    if (!actor || !item || !(item.isMelee ?? item.system?.range === null)) return;
    const used = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.offGuard?.once && e.flags[MOD].offGuard.versus === ctx.target.token);
    if (used.length) await actor.deleteEmbeddedDocuments("Item", used.map((e) => e.id)).catch(() => {});
}

export const _test = { done, FOLLOW_UPS, applyNote, skipNote, localize };
