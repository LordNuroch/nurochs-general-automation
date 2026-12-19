/**
 * Saves at the end of each turn: "it can attempt a new Will save at the end of each of its turns, ending the effect on
 * a success". After a creature's save leaves it under such an effect, a marker effect on it remembers the save; at the
 * end of each of its turns it saves again (players roll their own) and a success ends what the text says it ends.
 */

import {
    MOD, t, esc, setting, isActiveGM, stripTags, rawDescription, slugOf, traitsOf, conditionsIn, rollSave, note,
    degreeLabel, sectionsOf, inheritsFrom, parseTime, durationFor,
} from "./util.js";

const CONDITION_WORDS = {
    confusion: "confused", confused: "confused", paralysis: "paralyzed", paralyzed: "paralyzed", blindness: "blinded",
    blinded: "blinded", deafness: "deafened", deafened: "deafened", fascination: "fascinated", fascinated: "fascinated",
    stunned: "stunned", slowed: "slowed", frightened: "frightened", controlled: "controlled", immobilized: "immobilized",
    restrained: "restrained", petrification: "petrified", petrified: "petrified", dazzled: "dazzled", fleeing: "fleeing",
    sickened: "sickened", unconscious: "unconscious", sleep: "unconscious", grabbed: "grabbed",
};

const END_OF_TURN = /\bat the end of (?:each of )?(?:its|their|the target's|the creature's|his|her) turns?\b/i;

/** The end-of-turn save a degree of success leaves the creature with, or null */
export function parseOngoing(item, degreeKey, baseStatistic = null) {
    const html = rawDescription(item);
    const { intro, sections, hasSections } = sectionsOf(html);
    const parts = [];
    if (hasSections) {
        parts.push(sections[degreeKey] ?? "");
        const from = inheritsFrom(degreeKey, sections[degreeKey] ?? "");
        if (from) parts.push(sections[from] ?? "");
        // the intro's clause applies to the creatures the effect lasts on
        if (["failure", "criticalFailure"].includes(degreeKey)) parts.push(intro);
    } else if (["failure", "criticalFailure"].includes(degreeKey)) {
        parts.push(html);
    }
    for (const part of parts) {
        const plain = stripTags(part);
        const sentences = plain.split(/(?<=\.)\s+/);
        for (let i = 0; i < sentences.length; i++) {
            let sentence = sentences[i];
            if (!END_OF_TURN.test(sentence) || !/\bsave\b|saving throw/i.test(sentence)) continue;
            if (/\bflat (?:save|check)\b/i.test(sentence)) continue;
            // "…at the end of each of its turns. On a success, the spell ends."
            const next = sentences[i + 1] ?? "";
            if (/^(?:on a (?:critical )?success|if it succeeds|a success|on a successful save)/i.test(next)) sentence = `${sentence} ${next}`;
            if (/\bdamage\b/i.test(sentence) && !/\bend/i.test(sentence)) continue; // damage each turn, not this
            if (/\bcan't attempt|no (?:new|further) save/i.test(sentence)) continue;
            const stat = sentence.match(/\b(Fortitude|Reflex|Will)\b/i)?.[1]?.toLowerCase() ?? baseStatistic ?? item?.system?.defense?.save?.statistic ?? null;
            if (!stat) continue;
            let mode = "report";
            let condition = null;
            // "at the end of each of its turns" isn't what ends it
            const rest = sentence.replace(new RegExp(END_OF_TURN.source, "gi"), " ");
            const reduce = rest.match(/reduce (?:the )?remaining duration by (\d+) round/i);
            if (reduce) mode = "reduce";
            else if (/\bend(?:s|ing)?\b|\bfree (?:it|them)sel(?:f|ves)\b|\bdisbelieve|\brecover(?:s)? from|\bno longer\b|\bshake(?:s)? off|\bremove (?:the|this) effect|\bsnap out|\bbreaks? free/i.test(rest) || (/\b(?:new|another) sav(?:e|ing throw)\b/i.test(rest) && conditionsIn(part).length > 0)) {
                mode = "end";
                const named = rest.match(/\b(?:end(?:ing)?|recover(?:s)? from|shake(?:s)? off)\s+(?:the |its |their )?([a-z]+)(?: condition)?/i);
                const word = named?.[1]?.toLowerCase();
                if (word && CONDITION_WORDS[word]) {
                    mode = "end-condition";
                    condition = CONDITION_WORDS[word];
                }
            }
            const dcStep = Number(sentence.match(/DC (?:cumulatively )?decreases by (\d+)/i)?.[1]) || 0;
            return {
                statistic: stat,
                mode,
                condition,
                reduceBy: reduce ? Number(reduce[1]) : 0,
                critEnds: /\bcritical success\b/i.test(sentence),
                dcStep,
                incapacitation: /incapacitation/i.test(sentence),
                text: sentence,
                conditions: conditionsIn(part).map((c) => c.slug),
            };
        }
    }
    return null;
}

export function markersOn(actor) {
    return (actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.ongoing);
}

/** GM: a creature's save left it under an effect with an end-of-turn save */
export async function onInitialSave({ item, token, degree, dc, source }) {
    if (!setting("ongoingSaves") || !isActiveGM() || !token?.actor || !item || typeof dc !== "number") return null;
    const degreeKey = ["criticalFailure", "failure", "success", "criticalSuccess"][degree];
    const clause = parseOngoing(item, degreeKey);
    if (!clause) return null;
    const actor = token.actor;
    const old = markersOn(actor).filter((e) => e.flags[MOD].ongoing.itemUuid === item.uuid);
    if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    const duration = item.type === "spell" ? parseTime(item.system?.duration?.value ?? "") : null;
    const state = {
        ...clause,
        itemUuid: item.uuid,
        itemName: item.name,
        traits: traitsOf(item),
        dc,
        source: source?.uuid ?? null,
        startedAt: game.time?.worldTime ?? 0,
    };
    const statName = game.i18n.localize(CONFIG.PF2E?.saves?.[clause.statistic] ?? clause.statistic);
    const [created] = (await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: t("Ongoing.Name", { name: item.name, save: statName, dc }),
            img: item.img || "icons/svg/daze.svg",
            system: {
                slug: `${MOD}-ongoing-${slugOf(item)}`,
                description: { value: `<p>${t("Ongoing.Text", { save: esc(statName), dc })}</p><p><em>${esc(clause.text)}</em></p>` },
                duration: durationFor(duration?.seconds ?? 0),
                tokenIcon: { show: true },
                rules: [],
            },
            flags: { [MOD]: { ongoing: state } },
        },
    ])) ?? [];
    return created?.id ?? null;
}

/** GM: the end of a creature's turn */
export async function onEndTurn(token) {
    if (!setting("ongoingSaves") || !isActiveGM() || !token?.actor) return;
    for (const marker of markersOn(token.actor)) {
        const state = foundry.utils.deepClone(marker.flags[MOD].ongoing);
        const statName = game.i18n.localize(CONFIG.PF2E?.saves?.[state.statistic] ?? state.statistic);
        const traits = [...(state.traits ?? []), ...(state.incapacitation ? ["incapacitation"] : [])];
        const degree = await rollSave(token, { statistic: state.statistic, dc: state.dc, label: t("Ongoing.Label", { name: state.itemName }), traits });
        if (degree === null) continue;
        const result = degreeLabel(degree);
        const success = degree >= 2;
        if (state.mode === "report") {
            await note(t("Ongoing.Report", { target: esc(token.name), name: esc(state.itemName), save: esc(statName), result, text: esc(state.text) }), { actor: token.actor });
        } else if (state.mode === "reduce") {
            if (degree === 3 && state.critEnds) await endIt(token, marker, state, result);
            else if (success) await shorten(token, state, state.reduceBy || 1, result);
            else await note(t("Ongoing.Failed", { target: esc(token.name), name: esc(state.itemName), result }), { actor: token.actor });
        } else if (success) {
            await endIt(token, marker, state, result);
            continue;
        } else {
            await note(t("Ongoing.Failed", { target: esc(token.name), name: esc(state.itemName), result }), { actor: token.actor });
        }
        if (state.dcStep && marker.parent) {
            await marker.update({
                [`flags.${MOD}.ongoing.dc`]: state.dc - state.dcStep,
                name: t("Ongoing.Name", { name: state.itemName, save: statName, dc: state.dc - state.dcStep }),
            }).catch(() => {});
        }
    }
}

/** Effects on the actor that came from the item */
function effectsFrom(actor, itemUuid) {
    return (actor?.itemTypes?.effect ?? []).filter((e) => !e.flags?.[MOD]?.ongoing && (e.system?.context?.origin?.item === itemUuid || e.origin === itemUuid));
}

async function endIt(token, marker, state, result) {
    const actor = token.actor;
    const fromItem = effectsFrom(actor, state.itemUuid);
    let removed = [];
    if (state.mode === "end-condition") {
        const slug = state.condition;
        const grants = fromItem.filter((e) => (e.system?.rules ?? []).some((r) => r.key === "GrantItem" && String(r.uuid).includes(slug)) || new RegExp(slug, "i").test(e.name));
        if (grants.length) await actor.deleteEmbeddedDocuments("Item", grants.map((e) => e.id));
        if ((actor.itemTypes?.condition ?? []).some((c) => c.slug === slug)) await actor.decreaseCondition?.(slug, { forceRemove: true });
        removed = [slug];
    } else {
        if (fromItem.length) await actor.deleteEmbeddedDocuments("Item", fromItem.map((e) => e.id));
        for (const slug of state.conditions ?? []) {
            if ((actor.itemTypes?.condition ?? []).some((c) => c.slug === slug && !c.isLocked)) {
                await actor.decreaseCondition?.(slug, { forceRemove: true });
                removed.push(slug);
            }
        }
    }
    if (marker.parent) await marker.delete().catch(() => {});
    await note(t("Ongoing.Ended", { target: esc(token.name), name: esc(state.itemName), result }), { actor });
}

async function shorten(token, state, rounds, result) {
    const effects = effectsFrom(token.actor, state.itemUuid);
    for (const e of effects) {
        const d = e.system?.duration;
        if (!d || d.unit !== "rounds" || !(d.value > 0)) continue;
        if (d.value - rounds <= 0) await e.delete().catch(() => {});
        else await e.update({ "system.duration.value": d.value - rounds }).catch(() => {});
    }
    await note(t("Ongoing.Shortened", { target: esc(token.name), name: esc(state.itemName), rounds, result }), { actor: token.actor });
}

/** GM: an effect from the item ended on its own: the marker goes too when nothing from the item is left */
export async function onEffectDeleted(item) {
    if (!isActiveGM() || item?.type !== "effect" || item.flags?.[MOD]?.ongoing) return;
    const itemUuid = item.system?.context?.origin?.item;
    const actor = item.actor;
    if (!itemUuid || !actor) return;
    const marker = markersOn(actor).find((e) => e.flags[MOD].ongoing.itemUuid === itemUuid);
    if (!marker) return;
    if (effectsFrom(actor, itemUuid).length) return;
    const conditionsLeft = (marker.flags[MOD].ongoing.conditions ?? []).some((slug) => (actor.itemTypes?.condition ?? []).some((c) => c.slug === slug));
    if (conditionsLeft) return;
    await marker.delete().catch(() => {});
}
