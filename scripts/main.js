/**
 * Nuroch's General Automations
 * Afflictions, saves at the end of each turn, Treat Wounds and Battle Medicine, "temporarily immune", and self-effects on use.
 * The save, target and area engine the other Nuroch modules use is in engine.js.
 */

import { MOD, Q_ASK, Q_GM, handleAsk, handleGM, setting, warn, isActiveGM } from "./util.js";
import * as Outcomes from "./outcomes.js";
import * as Afflictions from "./afflictions.js";
import * as Ongoing from "./ongoing.js";
import * as Immunity from "./immunity.js";
import * as Medicine from "./medicine.js";
import * as SelfEffects from "./self-effects.js";

function registerSettings() {
    const reg = (key, data) =>
        game.settings.register(MOD, key, {
            name: `${MOD}.Settings.${key}.name`,
            hint: `${MOD}.Settings.${key}.hint`,
            scope: "world",
            config: true,
            ...data,
        });
    reg("enabled", { type: Boolean, default: true });
    reg("afflictions", { type: Boolean, default: true });
    reg("ongoingSaves", { type: Boolean, default: true });
    reg("treatWounds", { type: Boolean, default: true });
    reg("battleMedicine", { type: Boolean, default: true });
    reg("immunities", { type: Boolean, default: true });
    reg("privateNpcSaves", { type: Boolean, default: true });
    reg("selfEffects", { type: Boolean, default: true });
}

const on = () => !!setting("enabled");

Hooks.once("init", () => {
    registerSettings();
    CONFIG.queries ??= {};
    CONFIG.queries[Q_ASK] = handleAsk;
    CONFIG.queries[Q_GM] = handleGM;
    const module = game.modules.get(MOD);
    if (module) {
        module.api = {
            ...(module.api ?? {}),
            parseAffliction: Afflictions.parseAffliction,
            parseOngoing: Ongoing.parseOngoing,
            parseImmunities: Immunity.parseImmunities,
            tickAfflictions: Afflictions.tick,
            selfEffectFor: SelfEffects.selfEffectFor,
            applySelfEffect: SelfEffects.applySelfEffect,
        };
    }
});

Hooks.once("ready", () => {
    if (game.system?.id !== "pf2e") return;

    Hooks.on("preCreateChatMessage", (message, _data, _options, userId) => {
        if (on()) Medicine.onPreCreate(message, userId);
    });

    Hooks.on("createChatMessage", async (message, _options, userId) => {
        if (!on()) return;
        if (userId === game.user.id) {
            await SelfEffects.selfEffectFor(message);
            await Medicine.onBattleMedicineCard(message).catch((err) => warn("Battle Medicine", err));
        }
        if (!isActiveGM()) return;
        const run = async (fn, what) => {
            try {
                await fn(message);
            } catch (err) {
                warn(what, err);
            }
        };
        await run(Outcomes.onSaveMessage, "Save");
        await run(Outcomes.onCard, "Card");
        await run(Immunity.onCheck, "Immunity");
        await run(Medicine.onTreatWoundsCheck, "Treat Wounds");
        await run(Medicine.onTreatWoundsRoll, "Treat Wounds");
    });

    Hooks.on("updateChatMessage", async (message) => {
        if (!on() || !isActiveGM()) return;
        await Outcomes.onCard(message).catch((err) => warn("Card", err));
    });

    // The end of a creature's turn: its end-of-turn saves, and its afflictions' intervals
    Hooks.on("pf2e.endTurn", async (combatant) => {
        if (!on() || !isActiveGM()) return;
        const token = combatant?.token ?? combatant?.actor?.getActiveTokens?.(false, true)?.[0];
        if (!token) return;
        await Ongoing.onEndTurn(token).catch((err) => warn("End-of-turn saves", err));
        await Afflictions.tick(token).catch((err) => warn("Afflictions", err));
    });

    // Time passing outside combat (or long intervals): afflictions of creatures not in an encounter
    Hooks.on("updateWorldTime", async () => {
        if (!on() || !isActiveGM()) return;
        const inCombat = new Set((game.combat?.started ? game.combat.combatants?.contents ?? [...(game.combat.combatants ?? [])] : []).map((c) => c.tokenId));
        for (const scene of game.scenes ?? []) {
            for (const token of scene.tokens ?? []) {
                if (inCombat.has(token.id) || !Afflictions.afflictionsOn(token.actor).length) continue;
                await Afflictions.tick(token).catch((err) => warn("Afflictions", err));
            }
        }
    });

    Hooks.on("deleteItem", async (item) => {
        if (!on()) return;
        await Ongoing.onEffectDeleted(item).catch((err) => warn("End-of-turn saves", err));
    });

    const module = game.modules.get(MOD);
    if (module) module.api = { ...(module.api ?? {}), engine: module.api?.engine ?? globalThis.NurochEngine };
});
