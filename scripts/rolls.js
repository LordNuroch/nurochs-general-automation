/**
 * Changes made to a check just before it's rolled (the system's Check.roll, through libWrapper when it's on):
 *
 * - Blind rolls: the checks chosen in the settings, every skill and Perception check (with "skip" or "only" skill
 *   lists), and every roll made by a hidden token.
 * - Incapacitation: as written, ignored, only protecting one side, "roll twice and take the higher" instead of a better
 *   result, or the "bloodied" rule (roll twice; while above half Hit Points, a critical failure is only a failure).
 * - Demoralize: the −4 for a target that doesn't share a language, when the system doesn't already add it (not with
 *   Intimidating Glare).
 *
 * Also hides other people's private rolls entirely, if the settings say so.
 */

import { MOD, setting, warn } from "./util.js";
import { blindList, incapacitationApplies } from "./extras.js";

const on = () => setting("enabled") !== false;

function listOf(key) {
    return String(setting(key) ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function blindMode() {
    const modes = CONFIG.ChatMessage?.modes ?? {};
    return "blind" in modes ? "blind" : "blindroll";
}

function isPlayerActor(actor) {
    return !!(actor?.hasPlayerOwner || ["character", "familiar"].includes(actor?.type));
}

/** Should this check be rolled blind? */
export function shouldBlind(context) {
    const options = context.options instanceof Set ? context.options : new Set(context.options ?? []);
    const actor = context.actor ?? context.origin?.actor ?? null;
    const who = setting("blindWho") ?? "players";
    const whoOk = who === "all" || (who === "players" ? isPlayerActor(actor) : !isPlayerActor(actor));
    if (setting("blindHiddenTokens") && (context.token?.hidden || context.origin?.token?.hidden)) return true;
    if (!whoOk) return false;
    const actions = [...options].map((o) => String(o).match(/^action:([a-z0-9-]+)$/)?.[1]).filter(Boolean);
    if (actions.some((a) => blindList().includes(a))) return true;
    if (setting("blindAllSkills") && ["skill-check", "perception-check"].includes(context.type)) {
        const domains = (context.domains ?? []).map((d) => String(d).toLowerCase());
        const only = listOf("blindOnlySkills");
        if (only.length) return domains.some((d) => only.includes(d));
        const skip = listOf("blindSkipSkills");
        return !domains.some((d) => skip.includes(d));
    }
    return false;
}

function shareLanguage(a, b) {
    const langs = (x) => new Set([...(x?.system?.details?.languages?.value ?? []), ...(x?.system?.traits?.languages?.value ?? [])]);
    const la = langs(a);
    const lb = langs(b);
    if (!la.size || !lb.size) return true; // unknown: don't penalize
    return [...la].some((l) => lb.has(l));
}

/** Change the check and its context before the roll */
export function beforeCheck(check, context) {
    if (!on() || !context) return;
    const options = context.options instanceof Set ? context.options : (context.options = new Set(context.options ?? []));

    // Blind
    if (!context.isReroll && !["gm", "blind", "blindroll", "gmroll"].includes(context.messageMode ?? context.rollMode)) {
        try {
            if (shouldBlind(context)) {
                context.messageMode = blindMode();
                context.rollMode = "blindroll";
            }
        } catch (err) {
            warn("Blind roll", err);
        }
    }

    // Dehydrate: creatures with the water or plant trait get a result one degree worse
    try {
        if (context.type === "saving-throw" && (options.has("item:slug:dehydrate") || options.has("origin:item:slug:dehydrate"))) {
            const traits = context.actor?.system?.traits?.value ?? check?.actor?.system?.traits?.value ?? [];
            if (traits.includes("water") || traits.includes("plant")) {
                context.dosAdjustments ??= [];
                context.dosAdjustments.push({ adjustments: { all: { label: "Dehydrate", amount: -1 } } });
            }
        }
    } catch (err) {
        warn("Dehydrate", err);
    }

    // Incapacitation
    const incap = options.has("incapacitation") || options.has("item:trait:incapacitation") || options.has("origin:action:trait:incapacitation");
    const mode = setting("incapacitation") ?? "rules";
    if (incap && mode !== "rules" && Array.isArray(context.dosAdjustments)) {
        const isSave = context.type === "saving-throw";
        const protectedActor = isSave ? context.actor ?? context.origin?.actor : context.target?.actor;
        const i = context.dosAdjustments.findIndex((a) => a?.adjustments?.all?.label === "PF2E.TraitIncapacitation");
        if (["off", "players", "npcs"].includes(mode)) {
            if (i >= 0 && !incapacitationApplies(protectedActor)) context.dosAdjustments.splice(i, 1);
        } else if (isSave && i >= 0) {
            context.dosAdjustments.splice(i, 1);
            context.rollTwice = "keep-higher";
            if (mode === "bloodied") {
                const hp = protectedActor?.system?.attributes?.hp;
                const bloodied = hp?.max ? hp.value <= hp.max / 2 : false;
                if (!bloodied) context.dosAdjustments.push({ adjustments: { criticalFailure: { label: "PF2E.TraitIncapacitation", amount: 1 } } });
            }
        }
    }

    // Demoralize without a shared language
    if (setting("demoralizeLanguage") !== false && options.has("action:demoralize") && context.target?.actor) {
        const actor = context.actor ?? context.origin?.actor;
        const glare = (actor?.itemTypes?.feat ?? []).some((f) => (f.slug ?? f.system?.slug) === "intimidating-glare");
        const already = (check?.modifiers ?? []).find((m) => m.slug === "unintelligible");
        if (actor && !glare && !shareLanguage(actor, context.target.actor)) {
            if (already) {
                already.enabled = true;
                already.ignored = false;
            } else if (game.pf2e?.Modifier && typeof check?.push === "function") {
                check.push(new game.pf2e.Modifier({ label: game.i18n.localize(`${MOD}.Rolls.Unintelligible`), modifier: -4, type: "circumstance", slug: "unintelligible" }));
            }
            options.add("action:demoralize:unintelligible");
            check?.calculateTotal?.(options);
        }
    }
}

/** Put the wrapper on the system's check roll */
export function install() {
    const Check = game.pf2e?.Check;
    if (!Check?.roll) return;
    const lw = globalThis.libWrapper;
    if (lw && game.modules.get("lib-wrapper")?.active) {
        try {
            lw.register(MOD, "game.pf2e.Check.roll", function (wrapped, check, context, ...rest) {
                try {
                    beforeCheck(check, context);
                } catch (err) {
                    warn("Before the roll", err);
                }
                return wrapped(check, context, ...rest);
            }, "WRAPPER");
            return;
        } catch (err) {
            warn("libWrapper", err);
        }
    }
    const original = Check.roll.bind(Check);
    Check.roll = function (check, context, ...rest) {
        try {
            beforeCheck(check, context);
        } catch (err) {
            warn("Before the roll", err);
        }
        return original(check, context, ...rest);
    };
}

/** Other people's private rolls, hidden entirely */
export function onRender(message, html) {
    if (!on() || game.user.isGM) return;
    const whisper = message.whisper ?? [];
    if (!whisper.length || whisper.includes(game.user.id)) return;
    const author = message.author ?? message.user;
    if (author?.id === game.user.id) return;
    const hide = author?.isGM ? setting("hidePrivateGM") : setting("hidePrivatePlayer");
    if (!hide) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (root) root.style.display = "none";
}
