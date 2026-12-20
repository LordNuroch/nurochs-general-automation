/**
 * Self-effects on use: when you post the card of an action or feat that has a self-applied effect (a stance, Rage,
 * a kinetic aura, a feat's "Effect: …"), the effect goes on by itself, exactly as the card's "Apply Effect" button
 * would. Moved here from PF2e Nuroch's Class Automation (which asks this file, so its own follow-ups wait for it).
 */

import { MOD, setting, warn } from "./util.js";

const SELF_EFFECT_TRAITS = () => CONFIG.PF2E?.effectTraits ?? {};
/** One application per card, whoever asks first (this module's hook or Class Automation) */
const started = new Map();

/** Apply an action's self-effect exactly like the card's "Apply Effect" button; returns the created effect */
export async function applySelfEffect(message) {
    const item = message.item;
    const actor = message.actor ?? item?.actor;
    const ref = item?.system?.selfEffect;
    if (!ref?.uuid || !actor?.isOwner) return null;
    if (message.flags?.[MOD]?.selfApplied || message.flags?.["pf2e-nuroch-class-automation"]?.selfApplied) return null;
    let effect = null;
    try {
        effect = await fromUuid(ref.uuid);
    } catch {
        effect = null;
    }
    if (effect?.type !== "effect") return null;
    // Already on: a stance or the kinetic aura isn't stacked; a short effect (Weapon Infusion…) is replaced, so an
    // old or expired copy doesn't stop it going on again
    const copies = (actor.itemTypes?.effect ?? []).filter((e) => e.sourceId === effect.uuid || (effect.sourceId && e.sourceId === effect.sourceId) || e.name === effect.name);
    if (copies.length) {
        const lasting = effect.system?.duration?.unit === "unlimited" || (item.system?.traits?.value ?? []).includes("stance") ||
            /^(?:stance|effect-kinetic-aura)/.test(effect.system?.slug ?? "") || /^Stance:/.test(effect.name ?? "");
        if (lasting && copies.some((e) => !e.isExpired)) return null;
        await actor.deleteEmbeddedDocuments("Item", copies.map((e) => e.id)).catch((err) => warn("Could not replace the old effect", err));
    }

    const traits = (item.system?.traits?.value ?? []).filter((tr) => tr in SELF_EFFECT_TRAITS());
    const token = message.token ?? actor.getActiveTokens?.(true, true)?.[0] ?? null;
    const source = foundry.utils.mergeObject(effect.toObject(), {
        _id: null,
        system: {
            context: {
                origin: { actor: actor.uuid, token: token?.uuid ?? null, item: item.uuid, spellcasting: null, rollOptions: item.getOriginData?.().rollOptions ?? [] },
                target: { actor: actor.uuid, token: token?.uuid ?? null },
                roll: null,
            },
            traits: { value: traits },
        },
    });
    foundry.utils.setProperty(source, "_stats.compendiumSource", effect.uuid);
    // Choices on the effect (the kinetic aura's size, Thermal Nimbus's damage type…) are asked here by the system
    const created = (await actor.createEmbeddedDocuments("Item", [source])) ?? [];
    if (!created.length) return null;

    // Same as the system: the card's button becomes "Effect applied"
    try {
        const container = document.createElement("div");
        container.innerHTML = message.content ?? "";
        const button = container.querySelector("button[data-action=applyEffect], button[data-action=apply-effect]");
        if (button) {
            const span = document.createElement("span");
            span.className = "effect-applied";
            const anchor = effect.toAnchor?.({ attrs: { draggable: "true" } })?.outerHTML ?? effect.name;
            span.innerHTML = game.i18n.format("PF2E.Item.Ability.SelfAppliedEffect.Applied", { effect: anchor });
            button.replaceWith(span);
        }
        await message.update({ content: container.innerHTML, [`flags.${MOD}.selfApplied`]: true });
    } catch (err) {
        warn("Could not update the card", err);
    }
    return created[0];
}

/**
 * The author's client: the self-effect of this card, applied once. Resolves to the created effect, or null when
 * there's none, the setting is off or it was already on. Class Automation awaits this before its own follow-ups.
 */
export function selfEffectFor(message) {
    if (!message?.id) return Promise.resolve(null);
    if (started.has(message.id)) return started.get(message.id);
    const run = (async () => {
        if (setting("enabled") === false || setting("selfEffects") === false) return null;
        if (message.flags?.pf2e?.context?.type !== "self-effect") return null;
        if (message.flags?.[MOD]?.lost) return null; // a failed flat check lost the action
        return applySelfEffect(message);
    })().catch((err) => {
        warn("Self-effect", err);
        return null;
    });
    started.set(message.id, run);
    // forget old cards
    if (started.size > 200) started.delete(started.keys().next().value);
    return run;
}
