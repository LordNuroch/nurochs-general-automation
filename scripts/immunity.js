/**
 * "Temporarily immune": Demoralize, Grudging Compliment, Sabotage, spells like Enthrall, and hundreds more.
 * When the text says a creature becomes temporarily immune, it gets an effect that says to what, from whom and for
 * how long. A later attempt while it's immune gets a note to the GM and the one who tried.
 */

import { MOD, t, esc, setting, isActiveGM, stripTags, rawDescription, slugOf, parseTime, durationFor, note, sectionsOf, degreeLabel, DEGREES } from "./util.js";

/** Handled by the medicine automation with the system's own immunity effects */
const SKIP = new Set(["treat-wounds", "battle-medicine"]);

/** Every "temporarily immune" rule in an item's text */
export function parseImmunities(item) {
    const html = rawDescription(item);
    if (!/temporarily immune/i.test(html)) return [];
    const { intro, sections, hasSections } = sectionsOf(html);
    const parts = [{ html: intro, degrees: null }];
    if (hasSections) for (const key of DEGREES) parts.push({ html: sections[key] ?? "", degrees: [key] });
    const out = [];
    for (const part of parts) {
        const plain = stripTags(part.html);
        for (const sentence of plain.split(/(?<=\.)\s+/)) {
            if (!/temporarily immune/i.test(sentence)) continue;
            let seconds = parseTime(sentence)?.seconds ?? null;
            if (!seconds && /until the end of (?:its|their) next turn/i.test(sentence)) seconds = 6;
            if (!seconds && /\buntil\b/i.test(sentence)) seconds = null;
            let degrees = part.degrees;
            if (!degrees) {
                if (/\bsucceeds?\b|\bsuccessful/i.test(sentence) && !/regardless/i.test(sentence)) degrees = ["success", "criticalSuccess"];
                else if (/\bfails?\b/i.test(sentence) && !/regardless/i.test(sentence)) degrees = ["failure", "criticalFailure"];
            }
            const scope = /immune to (?:further |any )?(?:attempts by you|your\b|.*\bby you\b)|immune to (?:all )?your/i.test(sentence) ? "yours" : "any";
            out.push({ seconds, degrees, scope, text: sentence, you: /\byou and the target\b|\bboth\b/i.test(sentence) });
        }
    }
    return out;
}

export function immunitiesOn(actor) {
    return (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.immunity);
}

/** Is the target immune to this from this source right now? */
export function immuneTo(actor, slug, sourceUuid) {
    return immunitiesOn(actor).find((e) => {
        const im = e.flags[MOD].immunity;
        return im.slug === slug && (!im.source || im.source === sourceUuid);
    }) ?? null;
}

function remaining(effect) {
    const d = effect.system?.duration;
    const left = effect.remainingDuration?.remaining;
    if (typeof left === "number" && left > 0) {
        if (left >= 86400) return t("Immunity.Days", { n: Math.ceil(left / 86400) });
        if (left >= 3600) return t("Immunity.Hours", { n: Math.ceil(left / 3600) });
        if (left >= 60) return t("Immunity.Minutes", { n: Math.ceil(left / 60) });
        return t("Immunity.Rounds", { n: Math.max(1, Math.ceil(left / 6)) });
    }
    return d?.unit === "unlimited" ? t("Immunity.Unknown") : `${d?.value ?? "?"} ${d?.unit ?? ""}`;
}

/**
 * GM: a save or check against a creature. `degree` is the target's save, or the actor's check (the text's sections
 * are written from that point of view). Warns if it was already immune; records new immunity.
 */
export async function onResult({ item, token, degree, source, kind }) {
    if (!setting("immunities") || !isActiveGM() || !item || !token?.actor) return null;
    const slug = slugOf(item);
    if (SKIP.has(slug)) return null;
    const actor = token.actor;
    const existing = immuneTo(actor, slug, source?.uuid ?? null);
    if (existing) {
        await note(t("Immunity.StillImmune", { target: esc(token.name), name: esc(item.name), left: esc(remaining(existing)) }), { actor: source ?? actor });
        return null;
    }
    const rules = parseImmunities(item);
    const key = DEGREES[degree];
    const rule = rules.find((r) => !r.degrees || r.degrees.includes(key));
    if (!rule) return null;
    const label = rule.scope === "yours" && source ? t("Immunity.NameYours", { name: item.name, source: source.name }) : t("Immunity.Name", { name: item.name });
    const [created] = (await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: label,
            img: item.img || "icons/svg/shield.svg",
            system: {
                slug: `${MOD}-immune-${slug}`,
                description: { value: `<p>${esc(rule.text)}</p>` },
                duration: durationFor(rule.seconds ?? 0),
                tokenIcon: { show: false },
                rules: [],
            },
            flags: { [MOD]: { immunity: { slug, source: rule.scope === "yours" ? source?.uuid ?? null : null, itemName: item.name, kind } } },
        },
    ])) ?? [];
    return created?.id ?? null;
}

/** Find the item behind an action roll ("action:demoralize"): the actor's own, or the system's compendiums */
const packCache = new Map();
export async function itemForAction(actor, slug) {
    const own = (actor?.items ?? []).find?.((i) => slugOf(i) === slug);
    if (own) return own;
    if (packCache.has(slug)) return packCache.get(slug);
    for (const id of ["pf2e.actionspf2e", "pf2e.feats-srd"]) {
        const pack = game.packs?.get?.(id);
        if (!pack) continue;
        try {
            const index = await pack.getIndex({ fields: ["system.slug"] });
            const entry = index.find((e) => (e.system?.slug ?? slugOf({ name: e.name })) === slug);
            if (entry) {
                const doc = await pack.getDocument(entry._id);
                packCache.set(slug, doc);
                return doc;
            }
        } catch {
            /* the pack may be missing */
        }
    }
    packCache.set(slug, null);
    return null;
}

/** GM: a check against a target (a skill action, an attack): read the item and record immunity */
export async function onCheck(message) {
    if (!setting("immunities") || !isActiveGM()) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (!ctx.target?.token || !["skill-check", "attack-roll", "perception-check", "check"].includes(ctx.type)) return;
    const token = await fromUuid(ctx.target.token);
    const actor = message.actor;
    if (!token?.actor || !actor) return;
    let item = message.item && message.item.type !== "weapon" && message.item.type !== "melee" ? message.item : null;
    if (!item) {
        const slug = (ctx.options ?? []).map((o) => String(o).match(/^action:([a-z0-9-]+)$/)?.[1]).find(Boolean);
        if (slug) item = await itemForAction(actor, slug);
    }
    if (!item) return;
    const degree = DEGREES.indexOf(ctx.outcome ?? "");
    if (degree < 0) return;
    await onResult({ item, token, degree, source: actor, kind: "check" });
}
