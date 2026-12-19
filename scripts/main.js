/**
 * Nuroch's General Automations
 * Afflictions, saves at the end of each turn, Treat Wounds and Battle Medicine, "temporarily immune", self-effects on use,
 * and for players: the action tracker, concealed/hidden flat checks, Grapple/Trip/Shove/Disarm results, potions and elixirs.
 * The save, target and area engine the other Nuroch modules use is in engine.js.
 */

import { MOD, Q_ASK, Q_GM, handleAsk, handleGM, setting, warn, isActiveGM } from "./util.js";
import * as Outcomes from "./outcomes.js";
import * as Afflictions from "./afflictions.js";
import * as Ongoing from "./ongoing.js";
import * as Immunity from "./immunity.js";
import * as Medicine from "./medicine.js";
import * as SelfEffects from "./self-effects.js";
import * as Turns from "./turns.js";
import * as FlatChecks from "./flat-checks.js";
import * as Maneuvers from "./maneuvers.js";
import * as Drinks from "./drinks.js";
import * as SecretRolls from "./secret-rolls.js";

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
    const rerender = () => Turns.scheduleRender();
    reg("actionTracker", { type: Boolean, default: true, onChange: rerender });
    reg("trackerCountMoves", { type: Boolean, default: true });
    reg("trackerPanel", { type: Boolean, default: true, scope: "client", onChange: rerender });
    reg("flatChecks", { type: Boolean, default: true });
    reg("maneuvers", { type: Boolean, default: true });
    reg("potions", { type: Boolean, default: true });
    reg("secretRolls", { type: Boolean, default: true });
    reg("secretLastDc", { type: Number, default: 20, config: false });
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
            afflictions: { list: Afflictions.afflictionsOn, levelOf: Afflictions.levelOf, reduceStage: Afflictions.reduceStage, cure: Afflictions.cure },
            maneuvers: { resolve: Maneuvers.resolve },
            requestSecretRoll: SecretRolls.requestSecretRoll,
            openSecretRollDialog: SecretRolls.openRequestDialog,
        };
    }
});

// The GM's token tools: "Request a secret roll"
Hooks.on("getSceneControlButtons", (controls) => {
    try {
        SecretRolls.onSceneControls(controls);
    } catch (err) {
        console.warn("Nuroch's General Automations | secret roll tool", err);
    }
});
Hooks.on("renderChatMessageHTML", (message, html) => {
    if (setting("enabled") === false) return;
    SecretRolls.onRender(message, html);
});

Hooks.once("ready", () => {
    if (game.system?.id !== "pf2e") return;

    // Registered after the save engine's (setup), so the targets it records are there to check
    Hooks.on("preCreateChatMessage", (message, _data, _options, userId) => {
        if (!on()) return;
        Medicine.onPreCreate(message, userId);
        FlatChecks.onPreCreate(message, userId);
        Drinks.onPreCreate(message, userId);
    });

    Hooks.on("createChatMessage", async (message, _options, userId) => {
        if (!on()) return;
        if (userId === game.user.id) {
            FlatChecks.onCreateMine(message);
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
        await run(Turns.onMessage, "Action tracker");
        await run(Maneuvers.onCheck, "Grapple, Trip, Shove, Disarm");
        await run(Maneuvers.onEscape, "Escape");
        await run(Drinks.onDrink, "Potions and elixirs");
    });

    Hooks.on("updateChatMessage", async (message, changes) => {
        if (!on() || !isActiveGM()) return;
        await Outcomes.onCard(message).catch((err) => warn("Card", err));
        await Maneuvers.onUpdate(message, changes).catch((err) => warn("Grapple, Trip, Shove, Disarm", err));
    });

    // Action tracker: the count starts with the turn; the panel follows the encounter
    Hooks.on("pf2e.startTurn", (combatant) => {
        if (on()) Turns.onStartTurn(combatant);
    });
    Hooks.on("updateToken", (doc, changes, options) => {
        if (!on() || !isActiveGM()) return;
        Turns.onTokenMoved(doc, changes, options).catch((err) => warn("Action tracker", err));
        Maneuvers.onTokenMoved(doc, changes, options).catch((err) => warn("Grapple", err));
    });
    for (const hook of ["updateCombat", "updateCombatant", "deleteCombat", "createCombat", "combatStart", "canvasReady", "createItem", "deleteItem", "updateItem"]) {
        Hooks.on(hook, () => Turns.scheduleRender());
    }
    Turns.scheduleRender();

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
