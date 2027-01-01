/**
 * Actions and feats that give an effect to someone else, or let you choose what happens:
 *
 * - An action whose text links an effect for an ally or a target (Bless Ally, Taunt's target, an inspiration feat):
 *   the effect goes on the creatures you have targeted when you use it, or on you when the text says "you".
 *   (Effects the system already applies to you, a stance or Rage, are left to it.)
 * - "Choose one of the following" (Debilitating Strike's debilitations and the like): you're asked which, and it's
 *   applied to your target for the time the text gives.
 *
 * Abilities with a check or a save are handled where the roll is (abilities.js); reactions by the Reaction Automation.
 */

import { MOD, setting, t, warn, esc, isActiveGM, asGM, onGM, tokenOf, slugOf } from "./util.js";
import * as Results from "./results.js";
import { skipItem } from "./abilities.js";
import * as Rules from "./rules.js";
import * as ClassGate from "./class-gate.js";

const on = () => setting("enabled") !== false && setting("actionEffects") !== false;
const handled = new Set();

function docOf(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

/** Effect links for others in the item's text, with who gets them */
export function effectsFor(item) {
    const html = Results.expandText(item?.system?.description?.value ?? "");
    const selfUuid = item?.system?.selfEffect?.uuid ?? null;
    const plain = Results.plainOf(html);
    const forOthers = /\b(?:target|an ally|one ally|that ally|each ally|your allies|allies|a willing|the creature|an enemy|a creature|your taunted enemy)\b/i.test(plain);
    const out = [];
    for (const sentence of Results.sentencesOf(html)) {
        for (const uuid of Results.linksIn(sentence)) {
            if (!/effects?\./i.test(uuid) || uuid === selfUuid || out.some((o) => o.uuid === uuid)) continue;
            const said = Results.plainOf(sentence);
            const to = said.length > 3 ? Results.recipientOf(said, "check") : forOthers ? "other" : "self";
            out.push({ uuid, to: to === "self" && forOthers && said.length <= 3 ? "other" : to });
        }
    }
    return out;
}

/** "Choose one of the following" options: [{ label, html }] and the time they last */
export function choicesIn(item) {
    const html = Results.expandText(item?.system?.description?.value ?? "");
    if (!/\b(?:one of the following|choose one|choose from)\b/i.test(Results.plainOf(html))) return null;
    const list = html.match(/<ul>([\s\S]*?)<\/ul>/i);
    if (!list) return null;
    const options = [...list[1].matchAll(/<li>([\s\S]*?)<\/li>/gi)].map((m) => {
        const body = m[1].replace(/^\s*<strong>[^<]*<\/strong>\s*/i, "");
        return { label: Results.plainOf(body).slice(0, 90), html: body };
    }).filter((o) => o.label);
    if (options.length < 2) return null;
    const intro = Results.plainOf(html.slice(0, list.index));
    return { options, duration: intro };
}

/** The user's client: an action card was posted */
export async function onCard(message) {
    if (setting("enabled") === false || handled.has(message.id) || message.flags?.[MOD]?.lost) return;
    const item = message.item;
    if (!item || !["action", "feat", "consumable", "equipment"].includes(item.type)) return;
    // your own rules for "when it's used"
    const ownTargets = [...(game.user.targets ?? [])].map((tk) => tk.document?.uuid).filter(Boolean);
    if (message.author?.id === game.user.id || message.user?.id === game.user.id) {
        await asGM({ action: "ngaRulesUsed", item: item.uuid, actor: (message.actor ?? item.actor)?.uuid, token: message.token?.uuid ?? null, targets: ownTargets }).catch(() => null);
    }
    if (!on() || !["action", "feat"].includes(item.type) || skipItem(item)) return;
    if (ClassGate.leaveAlone(item)) return; // a class ability that isn't automated: left to the table
    if (item.system?.actionType?.value === "reaction") return;
    // "Make a Strike. If you hit…": remembered for the Strike that follows
    const rider = strikeRiderOf(item);
    if (rider) {
        await asGM({ action: "ngaStrikeRider", actor: (message.actor ?? item.actor)?.uuid, item: item.uuid, text: rider });
        return;
    }
    const ctx = message.flags?.pf2e?.context;
    if (ctx && !["self-effect", undefined].includes(ctx.type)) return;
    const html = item.system?.description?.value ?? "";
    // a roll on the card decides what happens: left to the roll
    if (/@Check\[/.test(html) || /<strong>\s*(?:Critical )?Success\b/i.test(html)) return;
    handled.add(message.id);
    const actor = message.actor ?? item.actor;
    if (!actor?.isOwner) return;
    const targets = [...(game.user.targets ?? [])].map((tk) => tk.document).filter((d) => d?.actor && d.actor !== actor);

    const choices = choicesIn(item);
    if (choices && targets.length) {
        const pick = await foundry.applications.api.DialogV2.wait({
            window: { title: item.name },
            content: `<p>${esc(t("Actions.Choose", { name: item.name }))}</p>`,
            buttons: choices.options.map((o, i) => ({ action: `o${i}`, label: o.label, default: i === 0, callback: () => i })),
            rejectClose: false,
            modal: false,
        }).catch(() => null);
        if (typeof pick === "number") {
            await asGM({ action: "ngaActionChoice", item: item.uuid, actor: actor.uuid, token: message.token?.uuid ?? null, targets: targets.map((d) => d.uuid), choice: pick });
        }
        return;
    }

    const effects = effectsFor(item);
    if (!effects.length) return;
    await asGM({ action: "ngaActionEffects", item: item.uuid, actor: actor.uuid, token: message.token?.uuid ?? null, targets: targets.map((d) => d.uuid), effects });
}

/** "Make a melee Strike. If you hit and deal damage, the target is frightened 1…": the rider's sentences */
export function strikeRiderOf(item) {
    const html = Results.expandText(item?.system?.description?.value ?? "");
    const plain = Results.plainOf(html);
    if (!/\b(?:make|attempt) an? (?:melee |ranged |unarmed )?Strike\b/i.test(plain)) return null;
    const riders = Results.sentencesOf(html).filter((s) => /^(?:if (?:you|the strike|it|your strike) (?:hits?|deals? damage)|if you hit|on a hit|on a critical hit)/i.test(Results.plainOf(s)));
    return riders.length ? riders.map((r) => r.replace(/@UUID\[[^\]]*effects?\.[^\]]*\](?:\{[^}]*\})?/gi, "")).join(" ") : null;
}

/** GM: riders waiting for their Strike: actor uuid → { item, text, at } */
export const riders = new Map();
onGM("ngaStrikeRider", async ({ actor, item, text }) => {
    if (actor && text) riders.set(actor, { item, text, at: Date.now() });
    return true;
});

/** GM: a Strike hit: its rider applies (the critical-hit part only on a critical hit) */
export async function applyRider({ actor, token, target, outcome }) {
    const rider = riders.get(actor.uuid);
    if (!rider) return null;
    riders.delete(actor.uuid);
    if (Date.now() - rider.at > 10 * 60_000) return null;
    const item = await fromUuid(rider.item).catch(() => null);
    const crit = outcome === "criticalSuccess";
    const record = { steps: [], summary: [] };
    for (const sentence of Results.sentencesOf(rider.text)) {
        let body = sentence.replace(/^\s*(?:if (?:you|the strike|it|your strike) (?:hits?|deals? damage)(?: and deals? damage)?|if you hit(?: and deal damage)?|on a hit),?\s*/i, "");
        if (/^on a critical hit/i.test(Results.plainOf(sentence))) {
            if (!crit) continue;
            body = sentence.replace(/^\s*on a critical hit,?\s*/i, "");
        }
        // "…frightened 1, or frightened 2 on a critical hit" / "(or a –15-foot status penalty on a critical hit)"
        const critRe = /,?\s*\(?(?:,?\s*or )(.*?) on a critical hit\)?/i;
        const critPart = body.match(critRe);
        body = body.replace(critRe, "");
        let html = `<p><strong>Success</strong> ${body}</p>`;
        if (crit && critPart) {
            // the critical version replaces the ordinary one
            const alt = /^(?:an? )?[-–+]?\d+(?:-foot)?\b/i.test(critPart[1].trim()) ? body.replace(/\b(?:an? )?[-–+]?\d+(?:-foot)? (?:circumstance |status |item )?(?:bonus|penalty)/i, critPart[1].trim()) : `The target is ${critPart[1]}.`;
            html = /^The target is/.test(alt) ? `<p><strong>Success</strong> ${body} ${alt}</p>` : `<p><strong>Success</strong> ${alt}</p>`;
        }
        await Results.applyOutcome({ item: item ?? { name: t("Actions.Rider") }, degree: "success", side: "check", self: actor, selfToken: token, other: target.actor, otherToken: target, html, record }).catch((err) => warn("Strike rider", err));
    }
    // An effect for whoever attacks the target next (Guiding Shot): the user's allies get it, marking the target
    for (const link of Results.standaloneLinks(Results.expandText(item?.system?.description?.value ?? ""))) {
        const doc = await fromUuid(link.uuid).catch(() => null);
        const rules = doc?.system?.rules ?? [];
        if (doc?.type !== "effect" || !rules.some((r) => r.key === "TokenMark")) continue;
        const allies = (game.actors?.party?.members ?? []).filter((a) => a !== actor);
        for (const ally of allies) {
            const source = doc.toObject();
            source._stats = { ...(source._stats ?? {}), compendiumSource: doc.uuid };
            for (const r of source.system.rules) if (r.key === "TokenMark") r.uuid = target.uuid;
            const choice = source.system.rules.find((r) => r.key === "ChoiceSet" && Array.isArray(r.choices) && r.choices.length === 2);
            if (choice) foundry.utils.setProperty(source, `flags.system.rulesSelections.${choice.flag}`, choice.choices[crit ? 1 : 0].value);
            source.system.context = { origin: { actor: actor.uuid, token: token?.uuid ?? null, item: item?.uuid ?? null, spellcasting: null, rollOptions: [] }, target: { actor: ally.uuid, token: null }, roll: null };
            const [made] = (await ally.createEmbeddedDocuments("Item", [source]).catch(() => [])) ?? [];
            if (made) record.summary.push(`<strong>${esc(ally.name)}</strong>: ${esc(doc.name)}`);
        }
    }
    if (record.summary.length) await Results.announce(record, { actor, title: item?.name ?? t("Actions.Rider") });
    return record;
}

/** GM: the Strike missed: the rider is used up */
export function dropRider(actor) {
    if (actor) riders.delete(actor.uuid);
}

/** GM: put the effects on */
onGM("ngaActionEffects", async ({ item: itemUuid, actor: actorUuid, token: tokenUuid, targets, effects }) => {
    const item = await fromUuid(itemUuid).catch(() => null);
    const actor = await fromUuid(actorUuid).catch(() => null);
    if (!item || !actor) return false;
    const token = docOf(tokenUuid) ?? tokenOf(actor);
    const record = { steps: [], summary: [] };
    for (const e of effects) {
        const recipients = e.to === "self" ? [token] : targets.map(docOf).filter(Boolean);
        for (const r of recipients) {
            if (!r?.actor) continue;
            const html = `<p><strong>Success</strong> @UUID[${e.uuid}]</p>`;
            await Results.applyOutcome({ item, degree: "success", side: "check", self: actor, selfToken: token, other: r.actor, otherToken: r, html, record }).catch((err) => warn(item.name, err));
        }
    }
    if (record.summary.length) await Results.announce(record, { actor, title: item.name });
    return true;
});

/** GM: apply the option chosen */
onGM("ngaActionChoice", async ({ item: itemUuid, actor: actorUuid, token: tokenUuid, targets, choice }) => {
    const item = await fromUuid(itemUuid).catch(() => null);
    const actor = await fromUuid(actorUuid).catch(() => null);
    const choices = choicesIn(item);
    const option = choices?.options?.[choice];
    if (!item || !actor || !option) return false;
    const token = docOf(tokenUuid) ?? tokenOf(actor);
    const time = Results.durationIn(choices.duration);
    const record = { steps: [], summary: [] };
    for (const r of targets.map(docOf).filter((d) => d?.actor)) {
        // the option's text, timed as the intro says ("which lasts until the end of your next turn")
        let body = option.html;
        if (time && !Results.durationIn(Results.plainOf(body))) body = body.replace(/\.?\s*$/, ` ${choices.duration.match(/\b(?:until|for) [^.,;]+/i)?.[0] ?? ""}.`);
        await Results.applyOutcome({ item, degree: "success", side: "check", self: actor, selfToken: token, other: r.actor, otherToken: r, html: `<p><strong>Success</strong> ${body}</p>`, record, label: `${item.name}: ${option.label}` }).catch((err) => warn(item.name, err));
    }
    if (record.summary.length) await Results.announce(record, { actor, title: item.name });
    return true;
});

/** GM: apply some ability text (for other modules: blood magic and the like) */
onGM("ngaApplyText", async ({ itemName, img, self: selfUuid, selfToken, other, text }) => {
    const self = await fromUuid(selfUuid).catch(() => null);
    const target = docOf(other);
    if (!self || !target?.actor) return false;
    const record = { steps: [], summary: [] };
    await Results.applyOutcome({ item: { name: itemName, img }, degree: "success", side: "check", self, selfToken: docOf(selfToken) ?? tokenOf(self), other: target.actor, otherToken: target, html: `<p><strong>Success</strong> ${text}</p>`, record });
    if (record.summary.length) await Results.announce(record, { actor: self, title: itemName });
    return true;
});

/** GM: your rules for an ability being used */
onGM("ngaRulesUsed", async ({ item: itemUuid, actor: actorUuid, token: tokenUuid, targets }) => {
    const item = await fromUuid(itemUuid).catch(() => null);
    const actor = actorUuid ? await fromUuid(actorUuid).catch(() => null) : null;
    if (!item || !actor) return false;
    const token = docOf(tokenUuid) ?? tokenOf(actor);
    const list = targets.map(docOf).filter((d) => d?.actor);
    if (!list.length) await Rules.run("used", { item, self: actor, selfToken: token, other: null, otherToken: null });
    for (const [i, target] of list.entries()) await Rules.run("used", { item, self: actor, selfToken: token, other: target.actor, otherToken: target, targetsOnly: i > 0 });
    return true;
});

export const _test = { handled, slugOf, isActiveGM, MOD };
