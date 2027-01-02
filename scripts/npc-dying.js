/**
 * NPCs that die like player characters (GM tool). The GM gives an NPC a hidden effect ("Dies like a PC") from its
 * token HUD; players can't see the effect or what it says. That NPC, at 0 Hit Points:
 *
 * - gains dying 1 (dying 2 if a critical hit or a critically failed save brought it down) plus its wounded value, and
 *   falls unconscious. It isn't marked dead or taken out of the encounter.
 * - Damage while dying raises dying by 1 (2 on a critical).
 * - Healed above 0: it loses dying, its wounded value goes up by 1, and it wakes.
 * - Recovery checks at the start of its turn (care.js rolls them) are applied: a critical success −2 dying, a success
 *   −1, a failure +1, a critical failure +2. At dying 0 it's stable: wounded goes up, it stays unconscious at 0 HP.
 *   At its maximum dying (4, less its doomed value) it dies: the dead marker, and it leaves the encounter as any
 *   defeated enemy does (defeated.js).
 */

import { MOD, setting, t, warn, esc, isActiveGM } from "./util.js";

export const EFFECT_SLUG = "nga-dies-like-a-pc";
const on = () => setting("enabled") !== false && setting("npcDying") !== false;
const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

const hpOf = (actor) => Number(actor?.system?.attributes?.hp?.value ?? actor?.hitPoints?.value);
const conditionValue = (actor, slug) => {
    const c = (actor?.itemTypes?.condition ?? []).find((x) => x.slug === slug);
    return c ? Number(c.value ?? c.system?.value?.value ?? 1) || 1 : 0;
};
const has = (actor, slug) => (actor?.itemTypes?.condition ?? []).some((x) => x.slug === slug);

/** Does this NPC die like a PC (it carries the GM's hidden effect)? */
export function diesLikePC(actor) {
    if (!on() || !actor || actor.type === "character") return false;
    return (actor.itemTypes?.effect ?? []).some((e) => (e.slug ?? e.system?.slug) === EFFECT_SLUG || e.flags?.[MOD]?.diesLikePC);
}

/** The most dying it can reach before it dies: 4, less doomed */
const maxDying = (actor) => Number(actor?.system?.attributes?.dying?.max) || Math.max(1, 4 - conditionValue(actor, "doomed"));

/** GM: give or take away the hidden effect */
export async function toggle(actor, active = !diesLikePC(actor)) {
    if (!actor) return false;
    const current = (actor.itemTypes?.effect ?? []).filter((e) => (e.slug ?? e.system?.slug) === EFFECT_SLUG || e.flags?.[MOD]?.diesLikePC);
    if (!active) {
        if (current.length) await actor.deleteEmbeddedDocuments("Item", current.map((e) => e.id));
        return false;
    }
    if (current.length) return true;
    await actor.createEmbeddedDocuments("Item", [
        {
            type: "effect",
            name: t("NpcDying.EffectName"),
            img: "icons/svg/skull.svg",
            system: {
                slug: EFFECT_SLUG,
                description: { value: `<p>${esc(t("NpcDying.EffectText"))}</p>` },
                duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
                tokenIcon: { show: false },
                unidentified: true,
                rules: [],
            },
            flags: { [MOD]: { diesLikePC: true } },
        },
    ]);
    return true;
}

/* -------------------------------------------- */
/*  Dropping to 0, damage and healing           */
/* -------------------------------------------- */

/** Did a critical hit or a critically failed save just bring this creature down? (the last damage card at it) */
function critJustNow(actor) {
    const engine = globalThis.NurochEngine;
    const tokens = new Set([actor.token?.uuid, ...(actor.getActiveTokens?.(true, true) ?? []).map((tk) => tk.uuid)].filter(Boolean));
    const ids = new Set([...tokens].map((u) => u.split(".").pop()));
    const now = Date.now();
    const recent = (game.messages?.contents ?? []).slice(-8).reverse();
    for (const m of recent) {
        if (now - (m.timestamp ?? now) > 60_000) break;
        const ctx = m.flags?.pf2e?.context;
        if (ctx?.type !== "damage-roll") continue;
        if (ctx.outcome === "criticalSuccess" && (!ctx.target?.token || tokens.has(ctx.target.token))) return true;
        const group = engine?.groupOfAny?.(m) ?? null;
        const saves = group ? engine?.storedSaves?.(group) ?? {} : {};
        if ([...ids].some((id) => saves[id]?.success === "criticalFailure")) return true;
        const applied = m.flags?.[MOD]?.applied ?? {};
        if ([...ids].some((id) => applied[id]?.how === "double")) return true;
        return false; // the latest damage card at hand wasn't a critical
    }
    return false;
}

/** Recently put into dying (the same blow's "takes damage" card must not count again) */
const justDropped = new Map();

/** GM: its Hit Points changed */
export async function onActorUpdate(actor, changes) {
    if (!isActiveGM() || !diesLikePC(actor)) return;
    if (!foundry.utils.hasProperty(changes, "system.attributes.hp.value")) return;
    const hp = hpOf(actor);
    if (hp <= 0) {
        if (has(actor, "dying") || actor.statuses?.has?.("dead")) return;
        const value = (critJustNow(actor) ? 2 : 1) + conditionValue(actor, "wounded");
        justDropped.set(actor.uuid, Date.now());
        await setDying(actor, value, { reason: t("NpcDying.Dropped") });
        return;
    }
    // healed: no longer dying, a little more wounded, awake
    if (has(actor, "dying")) {
        await actor.decreaseCondition?.("dying", { forceRemove: true });
        await actor.increaseCondition?.("wounded");
        if (has(actor, "unconscious")) await actor.decreaseCondition?.("unconscious", { forceRemove: true });
        await note(actor, t("NpcDying.Healed", { name: actor.name }));
    }
}

/** GM: damage taken while already dying (its "takes damage" card) raises dying */
export async function onMessage(message) {
    if (!isActiveGM()) return;
    const applied = message.flags?.pf2e?.appliedDamage;
    if (!applied || applied.isHealing || applied.isReverted) return;
    const actor = fromUuidSync(applied.uuid);
    if (!diesLikePC(actor) || !has(actor, "dying") || hpOf(actor) > 0) return;
    const dropped = justDropped.get(actor.uuid);
    if (dropped && Date.now() - dropped < 5000) {
        justDropped.delete(actor.uuid); // the blow that put it down
        return;
    }
    const by = critJustNow(actor) ? 2 : 1;
    await setDying(actor, conditionValue(actor, "dying") + by, { reason: t("NpcDying.Damaged", { n: by }) });
}

/** Set dying (and unconscious); at its maximum, it dies */
async function setDying(actor, value, { reason = "" } = {}) {
    const max = maxDying(actor);
    if (value >= max) return die(actor, reason);
    const current = conditionValue(actor, "dying");
    if (value > current) await actor.increaseCondition?.("dying", { value });
    else if (value < current) await actor.decreaseCondition?.("dying", { value: current - value });
    if (!has(actor, "unconscious")) await actor.increaseCondition?.("unconscious");
    await note(actor, t("NpcDying.Now", { name: actor.name, value, max, reason }));
}

/** It dies: the dead marker, defeated, and (with the setting) out of the encounter at the end of the turn */
async function die(actor, reason = "") {
    if (has(actor, "dying")) await actor.decreaseCondition?.("dying", { forceRemove: true }).catch(() => {});
    if (!actor.statuses?.has?.("dead")) await actor.toggleStatusEffect?.("dead", { active: true, overlay: true });
    await note(actor, t("NpcDying.Died", { name: actor.name, reason }));
    const Defeated = await import("./defeated.js");
    await Defeated.defeatNow?.(actor).catch((err) => warn("Dies like a PC", err));
}

/* -------------------------------------------- */
/*  Recovery checks                              */
/* -------------------------------------------- */

/** GM: roll its recovery check and apply the result */
export async function recover(actor) {
    if (!diesLikePC(actor) || !has(actor, "dying") || typeof actor.rollRecovery !== "function") return null;
    const roll = await actor.rollRecovery();
    const degree = typeof roll?.degreeOfSuccess === "number" ? DEGREES[roll.degreeOfSuccess] : roll?.options?.degreeOfSuccess ?? null;
    if (!degree) return null;
    await applyRecovery(actor, degree);
    return degree;
}

export async function applyRecovery(actor, degree) {
    const change = { criticalSuccess: -2, success: -1, failure: 1, criticalFailure: 2 }[degree];
    if (change === undefined) return;
    const next = conditionValue(actor, "dying") + change;
    if (next <= 0) {
        // stable: no longer dying, more wounded; still unconscious at 0 Hit Points
        await actor.decreaseCondition?.("dying", { forceRemove: true });
        await actor.increaseCondition?.("wounded");
        if (!has(actor, "unconscious")) await actor.increaseCondition?.("unconscious");
        await note(actor, t("NpcDying.Stable", { name: actor.name }));
        return;
    }
    await setDying(actor, next, { reason: t(`NpcDying.Recovery.${degree}`) });
}

/** A short GM-only line in chat */
async function note(actor, text) {
    const gms = game.users.filter((u) => u.isGM).map((u) => u.id);
    await ChatMessage.create({
        speaker: ChatMessage.getSpeaker?.({ actor }) ?? {},
        content: `<div class="nga-note"><div class="nga-note-title"><i class="fa-solid fa-heart-pulse"></i> ${esc(t("NpcDying.Title"))}</div><p>${esc(text)}</p></div>`,
        whisper: gms,
        flags: { [MOD]: { npcDying: true, display: true } },
    }).catch(() => null);
}

/* -------------------------------------------- */
/*  The GM's token HUD                          */
/* -------------------------------------------- */

export function onRenderTokenHUD(hud, html) {
    if (!game.user.isGM || !on()) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const token = hud?.object ?? null;
    const actor = token?.actor;
    if (!root || !actor || actor.type === "character" || actor.hasPlayerOwner) return;
    const column = root.querySelector(".col.left") ?? root.querySelector(".left");
    if (!column || column.querySelector(".nga-npc-dying")) return;
    const active = diesLikePC(actor);
    const button = document.createElement("button");
    button.type = "button";
    button.className = `control-icon nga-npc-dying${active ? " active" : ""}`;
    button.dataset.tooltip = t(active ? "NpcDying.HudOff" : "NpcDying.HudOn");
    button.setAttribute("aria-label", button.dataset.tooltip);
    button.innerHTML = `<i class="fa-solid fa-heart-pulse"></i>`;
    button.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const now = await toggle(actor).catch((err) => warn("Dies like a PC", err));
        button.classList.toggle("active", !!now);
        button.dataset.tooltip = t(now ? "NpcDying.HudOff" : "NpcDying.HudOn");
    });
    column.append(button);
}
