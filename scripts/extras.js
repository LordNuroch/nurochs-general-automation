/**
 * Smaller tools:
 *
 * - End effects when knocked out: a creature that falls unconscious loses its stances, Rage, and any effect whose text
 *   says it ends when you're knocked out or unconscious.
 * - Blind rolls by setting: the checks chosen in the settings (Recall Knowledge, Sense Motive…) are rolled blind, so
 *   only the GM sees the result. For players, NPCs, or both.
 * - Incapacitation: as written, ignored, or only for one side (protecting player characters, or only NPCs).
 */

import { MOD, setting, t, warn, esc, isActiveGM } from "./util.js";

/* -------------------------------------------- */
/*  End effects when knocked out                */
/* -------------------------------------------- */

const KNOCKOUT_TEXT = /\b(?:ends?|lasts? until|until)\b[^.]*\b(?:unconscious|knocked out|knock(?:ed)? you out)\b|\b(?:unconscious|knocked out)\b[^.]*\bends?\b/i;

export function endsOnKnockout(effect) {
    const slug = effect.system?.slug ?? effect.slug ?? "";
    const name = effect.name ?? "";
    if (/^stance[-:]/i.test(slug) || /^Stance:/i.test(name) || /^effect-rage\b/.test(slug)) return true;
    const traits = effect.system?.traits?.value ?? [];
    if (traits.includes("stance") || traits.includes("rage")) return true;
    return KNOCKOUT_TEXT.test(String(effect.system?.description?.value ?? "").replace(/<[^>]+>/g, " "));
}

/** GM: a creature gained the unconscious condition */
export async function onCondition(item) {
    if (setting("enabled") === false || !isActiveGM()) return;
    if (item?.type !== "condition" || item.slug !== "unconscious") return;
    const actor = item.actor;
    // Unconscious: you drop what you're holding
    if (setting("dropOnKnockout") !== false) {
        const held = [...(actor?.items ?? [])].filter((i) => i.isOfType?.("physical") && i.system?.equipped?.carryType === "held");
        if (held.length) {
            await actor.updateEmbeddedDocuments("Item", held.map((i) => ({ _id: i.id, "system.equipped.carryType": "dropped", "system.equipped.handsHeld": 0 }))).catch((err) => warn("Knocked out", err));
            try {
                await ChatMessage.create({
                    speaker: ChatMessage.getSpeaker({ actor }),
                    content: `<div class="nga-note"><p>${esc(t("Knockout.Dropped", { name: actor.name, items: held.map((i) => i.name).join(", ") }))}</p></div>`,
                    whisper: game.users.filter((u) => u.isGM || actor.testUserPermission?.(u, "OWNER")).map((u) => u.id),
                    flags: { [MOD]: { display: true } },
                });
            } catch {
                /* no note */
            }
        }
    }
    if (setting("endOnKnockout") === false) return;
    const gone = (actor?.itemTypes?.effect ?? []).filter(endsOnKnockout);
    if (!gone.length) return;
    await actor.deleteEmbeddedDocuments("Item", gone.map((e) => e.id)).catch((err) => warn("Knocked out", err));
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor }),
            content: `<div class="nga-note"><p>${esc(t("Knockout.Ended", { name: actor.name, effects: gone.map((e) => e.name).join(", ") }))}</p></div>`,
            whisper: game.users.filter((u) => u.isGM || actor.testUserPermission?.(u, "OWNER")).map((u) => u.id),
            flags: { [MOD]: { display: true } },
        });
    } catch {
        /* no note */
    }
}

/* -------------------------------------------- */
/*  Blind rolls                                 */
/* -------------------------------------------- */

export const BLIND_CHOICES = [
    "recall-knowledge", "sense-motive", "seek", "identify-magic", "identify-alchemy", "decipher-writing", "sense-direction",
    "track", "lie", "impersonate", "hide", "sneak", "create-a-diversion", "avoid-notice", "gather-information",
    "create-forgery", "disable-a-device", "pick-a-lock", "palm-an-object", "steal", "conceal-an-object", "subsist",
];

export function blindList() {
    try {
        return JSON.parse(setting("blindRolls") || "[]");
    } catch {
        return [];
    }
}

/** The roller's client, while the card is made: roll it blind if it's chosen */
export function onPreCreate(message, userId) {
    if (setting("enabled") === false || userId !== game.user.id || game.user.isGM && setting("blindWho") === "players") return;
    const ctx = message.flags?.pf2e?.context;
    if (!ctx || !["skill-check", "perception-check", "check"].includes(ctx.type)) return;
    const list = blindList();
    if (!list.length) return;
    const slugs = (ctx.options ?? []).map((o) => String(o).match(/^action:([a-z0-9-]+)$/)?.[1]).filter(Boolean);
    if (!slugs.some((s) => list.includes(s))) return;
    const actor = message.actor;
    const isPlayer = !!actor?.hasPlayerOwner;
    const who = setting("blindWho") ?? "players";
    if ((who === "players" && !isPlayer) || (who === "npcs" && isPlayer)) return;
    const gms = game.users.filter((u) => u.isGM).map((u) => u.id);
    if (typeof message.applyRollMode === "function") message.applyRollMode("blindroll");
    else message.updateSource({ blind: true, whisper: gms });
}

/* -------------------------------------------- */
/*  Incapacitation                              */
/* -------------------------------------------- */

const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

/** Should incapacitation count for this roll? The protected side is the saver, or the target of a check */
export function incapacitationApplies(protectedActor) {
    const mode = setting("incapacitation") ?? "rules";
    if (mode === "rules") return true;
    if (mode === "off") return false;
    const isPlayer = !!(protectedActor?.hasPlayerOwner || ["character", "familiar"].includes(protectedActor?.type));
    return mode === "players" ? isPlayer : !isPlayer;
}

/** The result without incapacitation, if incapacitation changed it and shouldn't count; else null */
export function withoutIncapacitation(ctx, protectedActor) {
    const adj = ctx?.dosAdjustments ?? {};
    const key = Object.keys(adj).find((k) => adj[k]?.label === "PF2E.TraitIncapacitation");
    if (!key || incapacitationApplies(protectedActor)) return null;
    const unadjusted = ctx.unadjustedOutcome;
    if (!DEGREES.includes(unadjusted) || unadjusted === ctx.outcome) return null;
    return unadjusted;
}

/** The roller's client: put the result back to what it was without incapacitation */
export function onPreCreateIncapacitation(message, userId) {
    if (setting("enabled") === false || userId !== game.user.id) return;
    const ctx = message.flags?.pf2e?.context;
    if (!ctx?.dosAdjustments || !ctx.outcome) return;
    const protectedActor = ctx.type === "saving-throw" ? message.actor : (ctx.target?.actor ? fromUuidSync(ctx.target.actor) : null);
    const outcome = withoutIncapacitation(ctx, protectedActor);
    if (!outcome) return;
    const before = ctx.outcome;
    const loc = (o) => game.i18n.localize(`PF2E.Check.Result.Degree.Check.${o}`);
    const adjustments = { ...ctx.dosAdjustments };
    for (const k of Object.keys(adjustments)) if (adjustments[k]?.label === "PF2E.TraitIncapacitation") delete adjustments[k];
    const flavor = String(message.flavor ?? "").replace(new RegExp(`(<[^>]*degree-of-success[^>]*>[\\s\\S]*?)${loc(before).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), `$1${loc(outcome)}`);
    message.updateSource({
        "flags.pf2e.context.outcome": outcome,
        "flags.pf2e.context.dosAdjustments": adjustments,
        [`flags.${MOD}.incapacitationIgnored`]: before,
        flavor: `${flavor}<div class="nga-note-inline">${esc(t("Incapacitation.Ignored", { from: loc(before), to: loc(outcome) }))}</div>`,
    });
    const roll = message.rolls?.[0];
    if (roll?.options) roll.options.degreeOfSuccess = DEGREES.indexOf(outcome);
}

export const _test = { KNOCKOUT_TEXT, DEGREES };
