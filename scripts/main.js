/**
 * Nuroch's General Automation
 * Afflictions, saves at the end of each turn, Treat Wounds and Battle Medicine, "temporarily immune", self-effects on use,
 * and for players: the action tracker, concealed/hidden flat checks, Grapple/Trip/Shove/Disarm results, potions and elixirs.
 * The save, target and area engine the other Nuroch modules use is in engine.js.
 */

import { askOwner, asGM, rollSave } from "./util.js";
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
import * as GroupChecks from "./group-checks.js";
import * as Defeated from "./defeated.js";
import * as Sustain from "./sustain.js";
import * as AuraRings from "./aura-rings.js";
import * as NpcDying from "./npc-dying.js";
import * as Abilities from "./abilities.js";
import * as Results from "./results.js";
import * as Strikes from "./strikes.js";
import * as Auras from "./auras.js";
import * as ActionEffects from "./action-effects.js";
import * as Extras from "./extras.js";
import * as Care from "./care.js";
import * as WeaponTraits from "./weapon-traits.js";
import * as Rest from "./rest.js";
import * as Ready from "./ready.js";
import * as PerCharacter from "./per-character.js";
import * as Rules from "./rules.js";
import * as Rolls from "./rolls.js";
import * as Encounter from "./encounter.js";
import * as Items from "./items.js";
import * as DamageRows from "./damage-rows.js";
import * as Terrain from "./terrain.js";
import * as ClassGate from "./class-gate.js";
import * as Sources from "./sources.js";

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
    reg("secretAfflictions", { type: Boolean, default: false });
    reg("ongoingSaves", { type: Boolean, default: true });
    reg("treatWounds", { type: Boolean, default: true });
    reg("treatWoundsOptions", { type: Boolean, default: true });
    reg("battleMedicine", { type: Boolean, default: true });
    reg("immunities", { type: Boolean, default: true });
    reg("privateNpcSaves", { type: Boolean, default: true });
    reg("secretSaveOutcomes", { type: Boolean, default: true });
    reg("selfEffects", { type: Boolean, default: true });
    // the tracker and the Sustain window share Sustain: either changing redraws both
    const rerender = () => {
        Turns.scheduleRender();
        Sustain.scheduleRender();
    };
    reg("actionTracker", { type: Boolean, default: true, onChange: rerender });
    reg("trackerCountMoves", { type: Boolean, default: true });
    reg("trackerPanel", { type: Boolean, default: true, scope: "client", onChange: rerender });
    const rerenderSustain = () => {
        Sustain.scheduleRender();
        Turns.scheduleRender();
    };
    reg("sustainTracking", { type: Boolean, default: true, onChange: rerenderSustain });
    reg("sustainWindow", { type: Boolean, default: true, scope: "client", onChange: rerenderSustain });
    reg("flatChecks", { type: Boolean, default: true });
    reg("maneuvers", { type: Boolean, default: true });
    reg("potions", { type: Boolean, default: true });
    reg("secretRolls", { type: Boolean, default: true });
    reg("groupChecks", { type: Boolean, default: true });
    reg("removeDefeated", { type: Boolean, default: true });
    const redrawRings = () => {
        for (const token of canvas?.tokens?.placeables ?? []) AuraRings.refresh(token);
    };
    reg("spellAuraRings", { type: Boolean, default: true, onChange: redrawRings });
    reg("auraVisibility", { type: Boolean, default: true, onChange: redrawRings });
    reg("markDeadAtZero", { type: Boolean, default: true });
    reg("removeDefeatedWho", { type: String, default: "enemies", choices: { enemies: `${MOD}.Settings.removeDefeatedWho.enemies`, npcs: `${MOD}.Settings.removeDefeatedWho.npcs` } });
    reg("skillResults", { type: Boolean, default: true });
    reg("abilityResults", { type: Boolean, default: true });
    reg("announceResults", { type: Boolean, default: true });
    reg("strikeNotes", { type: Boolean, default: true });
    reg("monsterFollowUps", { type: String, default: "ask", choices: { ask: `${MOD}.Settings.monsterFollowUps.ask`, always: `${MOD}.Settings.monsterFollowUps.always`, off: `${MOD}.Settings.monsterFollowUps.off` } });
    reg("monsterAuras", { type: Boolean, default: true });
    reg("auraMovement", { type: Boolean, default: true });
    reg("auraTargets", { type: String, default: "text", choices: { text: `${MOD}.Settings.auraTargets.text`, enemies: `${MOD}.Settings.auraTargets.enemies`, all: `${MOD}.Settings.auraTargets.all` } });
    reg("actionEffects", { type: Boolean, default: true });
    reg("otherConsumables", { type: Boolean, default: true });
    reg("endOnKnockout", { type: Boolean, default: true });
    reg("dropOnKnockout", { type: Boolean, default: true });
    reg("recoveryChecks", { type: Boolean, default: true });
    reg("npcDying", { type: Boolean, default: true });
    reg("sustainCheck", { type: Boolean, default: true });
    reg("encounterCleanup", { type: Boolean, default: true });
    reg("assistedRecovery", { type: Boolean, default: true });
    reg("weaponSweep", { type: Boolean, default: true });
    reg("weaponBackswing", { type: Boolean, default: true });
    reg("weaponForceful", { type: Boolean, default: true });
    reg("weaponTwin", { type: Boolean, default: true });
    reg("tenMinuteRest", { type: Boolean, default: true });
    reg("readiedActions", { type: Boolean, default: true });
    reg("incapacitation", { type: String, default: "rules", choices: Object.fromEntries(["rules", "off", "players", "npcs", "rollTwice", "bloodied"].map((k) => [k, `${MOD}.Settings.incapacitation.${k}`])) });
    reg("blindAllSkills", { type: Boolean, default: false });
    reg("blindSkipSkills", { type: String, default: "" });
    reg("blindOnlySkills", { type: String, default: "" });
    reg("blindHiddenTokens", { type: Boolean, default: false });
    reg("hidePrivateGM", { type: Boolean, default: false });
    reg("hidePrivatePlayer", { type: Boolean, default: false });
    reg("demoralizeLanguage", { type: Boolean, default: true });
    reg("selfFlatChecks", { type: Boolean, default: true });
    reg("allSpellsAuditory", { type: Boolean, default: false });
    reg("breathing", { type: Boolean, default: true });
    reg("cursedBags", { type: Boolean, default: true });
    reg("doublingRings", { type: Boolean, default: true });
    reg("explorationEffects", { type: Boolean, default: true });
    reg("explorationRoll", { type: Boolean, default: false });
    reg("explorationRollSecret", { type: Boolean, default: true });
    reg("explorationClearOnCombat", { type: Boolean, default: false });
    reg("explorationClearOnRest", { type: Boolean, default: true });
    reg("stealthInitiative", { type: Boolean, default: false });
    reg("damageRows", { type: Boolean, default: true });
    reg("hideTakenCards", { type: Boolean, default: true });
    reg("hideSystemDamageButtons", { type: Boolean, default: true });
    reg("damageTotal", { type: Boolean, default: true });
    reg("autoApplyDamage", { type: String, default: "all", choices: { off: `${MOD}.Settings.autoApplyDamage.off`, gm: `${MOD}.Settings.autoApplyDamage.gm`, npc: `${MOD}.Settings.autoApplyDamage.npc`, all: `${MOD}.Settings.autoApplyDamage.all` } });
    reg("autoRollStrikeDamage", { type: String, default: "all", choices: { off: `${MOD}.Settings.autoRollStrikeDamage.off`, npc: `${MOD}.Settings.autoRollStrikeDamage.npc`, npcAsk: `${MOD}.Settings.autoRollStrikeDamage.npcAsk`, notPc: `${MOD}.Settings.autoRollStrikeDamage.notPc`, all: `${MOD}.Settings.autoRollStrikeDamage.all` } });
    reg("secretActionCards", { type: Boolean, default: true });
    reg("retargetButton", { type: Boolean, default: true });
    reg("followTargets", { type: Boolean, default: true });
    reg("itemSaveButton", { type: Boolean, default: true });
    reg("autoRollPlayerSaves", { type: Boolean, default: false });
    reg("playerSaveCards", { type: Boolean, default: false });
    try {
        game.keybindings.register(MOD, "noSavePrompts", {
            name: `${MOD}.Keys.noSavePrompts.name`,
            hint: `${MOD}.Keys.noSavePrompts.hint`,
            editable: [{ key: "KeyG" }],
            onDown: () => {
                globalThis.NurochNoSavePrompts = true;
                return false;
            },
            onUp: () => {
                globalThis.NurochNoSavePrompts = false;
                return false;
            },
            restricted: true,
        });
    } catch (err) {
        warn("Keybinding", err);
    }
    reg("openNpcSheets", { type: Boolean, default: false });
    reg("partyVisionToggle", { type: Boolean, default: false });
    reg("fastHealingTime", { type: Boolean, default: true });
    reg("classGate", { type: Boolean, default: true });
    reg("terrainHazards", { type: Boolean, default: true });
    reg("terrainBalance", { type: Boolean, default: true });
    reg("terrainIgnoreFromText", { type: Boolean, default: true });
    reg("terrainFromAbilities", { type: Boolean, default: true });
    reg("terrainMoveWarnings", { type: Boolean, default: true });
    reg("pingButton", { type: Boolean, default: true, scope: "client" });
    reg("effectSources", { type: Boolean, default: true });
    reg("conditionDC", { type: Boolean, default: true });
    reg("effectLines", { type: String, default: "alt", scope: "client", choices: { off: `${MOD}.Settings.effectLines.off`, alt: `${MOD}.Settings.effectLines.alt`, always: `${MOD}.Settings.effectLines.always` } });
    reg("highlightHeightened", { type: Boolean, default: true, scope: "client" });
    reg("blindWho", { type: String, default: "players", choices: { players: `${MOD}.Settings.blindWho.players`, npcs: `${MOD}.Settings.blindWho.npcs`, all: `${MOD}.Settings.blindWho.all` } });
    reg("blindRolls", { type: String, default: "[]", config: false });
    reg("customRules", { type: String, default: "[]", config: false });
    reg("builtInRulesOff", { type: String, default: "[]", config: false });
    game.settings.registerMenu(MOD, "perCharacterMenu", { name: `${MOD}.Settings.perCharacterMenu.name`, label: `${MOD}.Settings.perCharacterMenu.label`, hint: `${MOD}.Settings.perCharacterMenu.hint`, icon: "fa-solid fa-user-gear", type: PerCharacter.PerCharacterMenu, restricted: true });
    game.settings.registerMenu(MOD, "blindRollsMenu", { name: `${MOD}.Settings.blindRollsMenu.name`, label: `${MOD}.Settings.blindRollsMenu.label`, hint: `${MOD}.Settings.blindRollsMenu.hint`, icon: "fa-solid fa-eye-slash", type: Rules.BlindRollsMenu, restricted: true });
    game.settings.registerMenu(MOD, "rulesMenu", { name: `${MOD}.Settings.rulesMenu.name`, label: `${MOD}.Settings.rulesMenu.label`, hint: `${MOD}.Settings.rulesMenu.hint`, icon: "fa-solid fa-wand-magic-sparkles", type: Rules.RulesMenu, restricted: true });
    reg("secretLastDc", { type: Number, default: 20, config: false });
}

const on = () => !!setting("enabled");

Hooks.once("init", () => {
    registerSettings();
    globalThis.NurochSettingsWindow?.install({
        module: MOD,
        title: `${MOD}.SettingsWindow.title`,
        categories: [
            { id: "saves", label: `${MOD}.SettingsWindow.Cat.saves`, keys: ["promptPlayerSaves", "autoRollPlayerSaves", "savePromptGM", "rollNpcSaves", "privateNpcSaves", "secretSaveOutcomes", "showDcToPlayers", "hideSaveCards", "playerSaveCards", "rollTools", "retargetButton", "followTargets", "itemSaveButton", "secretActionCards"] },
            { id: "damage", label: `${MOD}.SettingsWindow.Cat.damage`, keys: ["damageRows", "hideTakenCards", "hideSystemDamageButtons", "damageTotal", "autoApplyDamage", "autoRollStrikeDamage", "applyPersistentEachTurn", "persistentRecovery", "assistedRecovery"] },
            { id: "results", label: `${MOD}.SettingsWindow.Cat.results`, keys: ["abilityResults", "skillResults", "announceResults", "selfEffects", "actionEffects", "strikeNotes", "maneuvers", "monsterFollowUps", "monsterAuras", "auraTargets", "auraMovement", "incapacitation", "demoralizeLanguage", "immunities", "effectSources", "conditionDC", "classGate"] },
            { id: "turns", label: `${MOD}.SettingsWindow.Cat.turns`, keys: ["removeDefeated", "markDeadAtZero", "removeDefeatedWho", "reduceConditions", "ongoingSaves", "sustainTracking", "sustainWindow", "sustainCheck", "readiedActions", "actionTracker", "trackerCountMoves", "trackerPanel", "flatChecks", "selfFlatChecks", "allSpellsAuditory", "weaponSweep", "weaponBackswing", "weaponForceful", "weaponTwin"] },
            { id: "areas", label: `${MOD}.SettingsWindow.Cat.areas`, keys: ["autoPlaceAreas", "cleanupAreas", "spellAuraRings", "auraVisibility", "terrainHazards", "terrainBalance", "terrainIgnoreFromText", "terrainFromAbilities", "terrainMoveWarnings"] },
            { id: "afflictions", label: `${MOD}.SettingsWindow.Cat.afflictions`, keys: ["afflictions", "secretAfflictions", "treatWounds", "treatWoundsOptions", "battleMedicine", "potions", "otherConsumables", "breathing"] },
            { id: "dying", label: `${MOD}.SettingsWindow.Cat.dying`, keys: ["npcDying", "endOnKnockout", "dropOnKnockout", "recoveryChecks"] },
            { id: "exploration", label: `${MOD}.SettingsWindow.Cat.exploration`, keys: ["explorationEffects", "explorationRoll", "explorationRollSecret", "explorationClearOnCombat", "explorationClearOnRest", "stealthInitiative", "openNpcSheets", "partyVisionToggle", "fastHealingTime", "encounterCleanup", "tenMinuteRest"] },
            { id: "secret", label: `${MOD}.SettingsWindow.Cat.secret`, keys: ["secretRolls", "groupChecks", "blindWho", "blindAllSkills", "blindSkipSkills", "blindOnlySkills", "blindHiddenTokens", "hidePrivateGM", "hidePrivatePlayer"] },
            { id: "items", label: `${MOD}.SettingsWindow.Cat.items`, keys: ["cursedBags", "doublingRings"] },
            { id: "display", label: `${MOD}.SettingsWindow.Cat.display`, keys: ["pingButton", "effectLines", "highlightHeightened"] },
        ],
    });
    try {
        Terrain.registerBehaviors();
    } catch (err) {
        warn("Terrain behaviours", err);
    }
    CONFIG.queries ??= {};
    CONFIG.queries[Q_ASK] = handleAsk;
    CONFIG.queries[Q_GM] = handleGM;
    const module = game.modules.get(MOD);
    if (module) {
        module.api = {
            ...(module.api ?? {}),
            terrain: Terrain.api,
            classes: { automated: ClassGate.automated, automatedClass: ClassGate.automatedClass, leaveAlone: ClassGate.leaveAlone, isClassAbility: ClassGate.isClassAbility, hold: ClassGate.hold, release: ClassGate.release, appliesDamage: ClassGate.appliesDamage, appliesDamageIf: ClassGate.appliesDamageIf, classAppliesDamage: ClassGate.classAppliesDamage },
            parseAffliction: Afflictions.parseAffliction,
            parseOngoing: Ongoing.parseOngoing,
            parseImmunities: Immunity.parseImmunities,
            tickAfflictions: Afflictions.tick,
            selfEffectFor: SelfEffects.selfEffectFor,
            applySelfEffect: SelfEffects.applySelfEffect,
            afflictions: { list: Afflictions.afflictionsOn, levelOf: Afflictions.levelOf, reduceStage: Afflictions.reduceStage, cure: Afflictions.cure },
            maneuvers: { resolve: Maneuvers.resolve },
            requestSecretRoll: SecretRolls.requestSecretRoll,
            results: { read: Results.readOutcome, apply: Results.applyOutcome, undo: Results.undoOutcome, handled: Abilities.handled },
            damage: { autoApply: DamageRows.autoApply },
            rules: { register: Rules.register, run: Rules.run, list: Rules.rules },
            ask: (actor, data, timeout) => askOwner(actor, data, timeout ?? 120_000),
            applyAsGM: (data) => asGM({ action: "ngaApplyText", ...data }),
            rollSave: (token, data) => rollSave(token, data),
            auras: { start: Auras.startSpellAura, grow: Auras.growSpellAura, record: Auras.recordResult, find: Auras.spellAuraFor },
            announce: (record, data) => Results.announce(record, data),
            openSecretRollDialog: SecretRolls.openRequestDialog,
            callForCheck: GroupChecks.callForCheck,
            openCheckDialog: GroupChecks.openCheckDialog,
            takeTenMinutes: Rest.takeTenMinutes,
            automation: { on: PerCharacter.automationOn, off: PerCharacter.switchedOff, set: PerCharacter.setAutomation, openPanel: PerCharacter.openPanel },
            turns: { markSustained: Sustain.markSustained, sustainReminders: Turns.sustainReminders },
            npcDying: { diesLikePC: NpcDying.diesLikePC, toggle: NpcDying.toggle, recover: NpcDying.recover },
            sustain: { sustainables: Sustain.sustainables, markSustained: Sustain.markSustained, sustainNow: Sustain.sustainNow, doneKeys: Sustain.doneKeys },
        };
    }
});

// The GM's token tools: "Request a secret roll"
Hooks.on("getSceneControlButtons", (controls) => {
    try {
        SecretRolls.onSceneControls(controls);
        GroupChecks.onSceneControls(controls);
        Rest.onSceneControls(controls);
        PerCharacter.onSceneControls(controls);
    } catch (err) {
        console.warn("Nuroch's General Automation | secret roll tool", err);
    }
});
Hooks.on("renderChatMessageHTML", (message, html) => {
    if (setting("enabled") === false) return;
    SecretRolls.onRender(message, html);
    GroupChecks.onRender(message, html);
    Rolls.onRender(message, html);
    Encounter.onRenderMessage(message, html);
    DamageRows.onRender(message, html);
    Care.onRender(message, html);
    if (on()) Ready.onRender(message, html);
});
Hooks.on("getFeatSheetPF2eHeaderButtons", (app, buttons) => DamageRows.onSheetHeaderButtons(app, buttons));
Hooks.on("getAbilitySheetPF2eHeaderButtons", (app, buttons) => DamageRows.onSheetHeaderButtons(app, buttons));

Hooks.once("setup", () => {
    Rolls.install();
});

Hooks.once("ready", () => {
    GroupChecks.installAltClick();
    if (game.system?.id !== "pf2e") return;
    PerCharacter.migrateFromCharacters().catch((err) => warn("Automation per player", err));

    // Registered after the save engine's (setup), so the targets it records are there to check
    Hooks.on("preCreateChatMessage", (message, _data, _options, userId) => {
        if (!on()) return;
        Medicine.onPreCreate(message, userId);
        FlatChecks.onPreCreate(message, userId);
        Drinks.onPreCreate(message, userId);
        Extras.onPreCreate(message, userId);
        Extras.onPreCreateIncapacitation(message, userId);
        DamageRows.onPreCreate(message, userId);
    });

    Hooks.on("createChatMessage", async (message, _options, userId) => {
        if (!on()) return;
        ClassGate.onCard(message);
        // Automation switched off for this character (the GM's per-character panel): what they do isn't automated
        const own = PerCharacter.automationOn(message.actor, "general");
        if (userId === game.user.id && own) {
            FlatChecks.onCreateMine(message);
            await SelfEffects.selfEffectFor(message);
            await Medicine.onBattleMedicineCard(message).catch((err) => warn("Battle Medicine", err));
            await ActionEffects.onCard(message).catch((err) => warn("Action effects", err));
            await Ready.onReadyCard(message).catch((err) => warn("Ready", err));
        }
        DamageRows.onCreate(message, userId).catch((err) => warn("Damage rows", err));
        if (!isActiveGM()) return;
        const run = async (fn, what) => {
            try {
                await fn(message);
            } catch (err) {
                warn(what, err);
            }
        };
        await run(Outcomes.onSaveMessage, "Save");
        await run(Turns.onMessage, "Action tracker");
        await run(Sustain.onMessage, "Sustain");
        await run(NpcDying.onMessage, "Dies like a PC");
        await run(Rules.onDamageTaken, "Rules");
        if (!own) return;
        await run(Outcomes.onCard, "Card");
        await run(Immunity.onCheck, "Immunity");
        await run(Medicine.onTreatWoundsCheck, "Treat Wounds");
        await run(Medicine.onTreatWoundsRoll, "Treat Wounds");
        await run(Maneuvers.onCheck, "Grapple, Trip, Shove, Disarm");
        await run(Maneuvers.onEscape, "Escape");
        await run(Abilities.onCheck, "Skill action results");
        await run(Strikes.onAttack, "Strike");
        await run(WeaponTraits.onAttack, "Weapon traits");
        await run(Strikes.onDamage, "Strike notes");
        await run(Encounter.onCheck, "Stealth initiative");
        await run(async (m) => {
            const type = m.flags?.pf2e?.context?.type;
            if (!["spell-cast", "self-effect"].includes(type) || !m.item || !m.actor) return;
            const targets = (globalThis.NurochEngine?.targetsFor?.(m, m) ?? []).map((tk) => tk.document ?? tk).filter((d) => d?.actor);
            const trigger = type === "spell-cast" ? "spellCast" : "selfEffect";
            const self = m.actor;
            const selfToken = m.token ?? null;
            if (!targets.length) await Rules.run(trigger, { item: m.item, self, selfToken });
            for (const [i, tk] of targets.entries()) await Rules.run(trigger, { item: m.item, self, selfToken, other: tk.actor, otherToken: tk, targetsOnly: i > 0 });
        }, "Rules");
        await run(Drinks.onDrink, "Potions and elixirs");
    });

    Hooks.on("targetToken", (user) => DamageRows.onTargetToken(user));
    Hooks.on("updateChatMessage", async (message, changes) => {
        if (on()) DamageRows.onUpdate(message, changes).catch((err) => warn("Damage rows", err));
        if (!on() || !isActiveGM() || !PerCharacter.automationOn(message.actor, "general")) return;
        await Outcomes.onCard(message).catch((err) => warn("Card", err));
        await Maneuvers.onUpdate(message, changes).catch((err) => warn("Grapple, Trip, Shove, Disarm", err));
        if (changes?.flags?.pf2e?.context?.outcome || changes?.rolls) await Abilities.onCheck(message, { changed: true }).catch((err) => warn("Skill action results", err));
    });

    // Action tracker: the count starts with the turn; the panel follows the encounter
    Hooks.on("pf2e.startTurn", (combatant) => {
        if (on()) Turns.onStartTurn(combatant);
        if (on() && isActiveGM()) {
            Auras.onTurn(combatant, "start").catch((err) => warn("Auras", err));
            Rules.onTurn(combatant, "turnStart").catch((err) => warn("Rules", err));
        }
    });
    // Spell auras that limit movement (Repulsion): on the mover's client, before the move
    Hooks.on("preUpdateToken", (doc, changes, options) => (on() ? Auras.checkMove(doc, changes, options) : true));
    Hooks.on("updateToken", (doc, changes, options) => {
        if (!on() || !isActiveGM()) return;
        Turns.onTokenMoved(doc, changes, options).catch((err) => warn("Action tracker", err));
        Maneuvers.onTokenMoved(doc, changes, options).catch((err) => warn("Grapple", err));
        Auras.onTokenMoved(doc, changes, options).catch((err) => warn("Auras", err));
    });
    for (const hook of ["updateCombat", "updateCombatant", "deleteCombat", "createCombat", "combatStart", "canvasReady", "createItem", "deleteItem", "updateItem", "createRegion", "deleteRegion", "updateRegion"]) {
        Hooks.on(hook, () => Turns.scheduleRender());
    }
    Turns.scheduleRender();
    // The Sustain window: follows the turn, the caster's sustained effects and areas
    for (const hook of ["updateCombat", "updateCombatant", "deleteCombat", "createCombat", "combatStart", "canvasReady", "createItem", "deleteItem", "updateItem", "createRegion", "deleteRegion", "updateRegion"]) {
        Hooks.on(hook, () => Sustain.scheduleRender());
    }
    Hooks.on("ngaAreaSustained", (region) => Sustain.onAreaSustained(region).catch((err) => warn("Sustain", err)));
    // Aura rings: spell auras always visible, and the auras a GM has hidden
    Hooks.on("refreshToken", (token) => {
        if (on()) AuraRings.refresh(token);
    });
    Hooks.on("renderTokenHUD", (hud, html) => {
        if (!on()) return;
        AuraRings.onRenderTokenHUD(hud, html);
        NpcDying.onRenderTokenHUD(hud, html);
    });
    const ringsFor = (item) => {
        if (on() && item?.type === "effect" && item.actor) AuraRings.refreshActor(item.actor);
    };
    Hooks.on("createItem", ringsFor);
    Hooks.on("deleteItem", ringsFor);
    Hooks.on("updateActor", (actor, changes) => {
        if (on() && foundry.utils.hasProperty(changes, `flags.${MOD}.hiddenAuras`)) AuraRings.refreshActor(actor);
    });
    Sustain.scheduleRender();

    // The end of a creature's turn: its end-of-turn saves, and its afflictions' intervals
    // Terrain: hazards and Balance as tokens move, turn starts and ends inside, abilities that ignore difficult terrain
    Hooks.on("moveToken", (doc, movement, operation, user) => {
        if (!on()) return;
        Terrain.warnOnMove(doc, movement, user);
        if (isActiveGM()) Terrain.onMoveToken(doc, movement, operation).catch((err) => warn("Terrain", err));
    });
    Hooks.on("pf2e.startTurn", (combatant) => {
        if (!on() || !isActiveGM()) return;
        Care.onStartTurn(combatant).catch((err) => warn("Recovery check", err));
        Terrain.onStartTurnAreas(combatant).catch((err) => warn("Terrain", err));
        Terrain.onTurn(combatant, "start").catch((err) => warn("Terrain", err));
    });
    Hooks.on("createRegion", (region) => {
        if (on() && isActiveGM()) setTimeout(() => Terrain.onCreateRegion(region).catch((err) => warn("Terrain", err)), 200);
    });
    for (const hook of ["createItem", "updateItem", "deleteItem"]) {
        Hooks.on(hook, (item) => {
            if (on() && item?.actor) Terrain.scheduleMitigation(item.actor);
        });
    }
    Hooks.on("createToken", (doc) => {
        if (on() && doc?.actor) Terrain.scheduleMitigation(doc.actor);
    });
    Hooks.on("canvasReady", () => {
        if (on()) Terrain.syncScene();
    });
    if (on()) Terrain.syncScene();

    Hooks.on("pf2e.endTurn", (combatant) => ClassGate.endWindow(combatant?.actor));
    Hooks.on("pf2e.endTurn", async (combatant) => {
        if (!on() || !isActiveGM()) return;
        await Terrain.onTurn(combatant, "end").catch((err) => warn("Terrain", err));
        const token = combatant?.token ?? combatant?.actor?.getActiveTokens?.(false, true)?.[0];
        if (!token) return;
        await Ongoing.onEndTurn(token).catch((err) => warn("End-of-turn saves", err));
        await Afflictions.tick(token).catch((err) => warn("Afflictions", err));
        await Auras.onTurn(combatant, "end").catch((err) => warn("Auras", err));
        await Items.onEndTurn(token).catch((err) => warn("Breathing", err));
        await Rules.onTurn(combatant, "turnEnd").catch((err) => warn("Rules", err));
        Care.onEndTurn(combatant).catch((err) => warn("Sustain", err));
    });
    Hooks.on("preUpdateItem", (item, changes, options) => {
        if (foundry.utils.hasProperty(changes, "system.containerId")) options.ngaContainer = item.system?.containerId ?? null;
    });
    Hooks.on("updateItem", (item, changes, options) => {
        if (!on() || !isActiveGM()) return;
        Items.onItemMoved(item, changes, options?.ngaContainer ?? null).catch((err) => warn("Bags", err));
        if (foundry.utils.hasProperty(changes, "system.equipped")) Items.syncDoublingRings(item.actor).catch((err) => warn("Doubling Rings", err));
    });
    Hooks.on("updateActor", (actor, changes) => {
        if (on()) Encounter.onActorUpdate(actor, changes).catch((err) => warn("Exploration", err));
        if (on()) NpcDying.onActorUpdate(actor, changes).catch((err) => warn("Dies like a PC", err));
        if (on()) Defeated.onActorUpdate(actor, changes).catch((err) => warn("Defeated", err));
    });
    Hooks.on("pf2e.restForTheNight", (actor) => {
        if (on()) Encounter.onRest(actor).catch((err) => warn("Exploration", err));
    });
    Hooks.on("combatStart", (combat) => {
        if (on()) Encounter.onCombatStart(combat).catch((err) => warn("Encounter", err));
    });
    Hooks.on("deleteCombat", (combat) => {
        if (!on()) return;
        Encounter.onCombatEnd().catch((err) => warn("Encounter", err));
        Care.onCombatEnd(combat).catch((err) => warn("Encounter cleanup", err));
        WeaponTraits.clearAll(combat).catch((err) => warn("Weapon traits", err));
    });
    Hooks.on("updateCombat", (combat, changes) => {
        if (on()) Defeated.onTurnChange(combat, changes).catch((err) => warn("Defeated", err));
        if (on() && ("turn" in changes || "round" in changes)) {
            Encounter.onTurnChange(combat);
            WeaponTraits.clearAll(combat).catch((err) => warn("Weapon traits", err));
        }
    });
    Sources.watchTooltips();
    Hooks.on("hoverToken", (token, hovered) => {
        if (on()) Encounter.onHoverToken(token, hovered);
    });
    Hooks.on("renderCharacterSheetPF2e", (sheet, html) => {
        if (on()) Encounter.onRenderSheet(sheet, html);
    });
    Hooks.on("canvasReady", () => {
        if (on() && isActiveGM()) Auras.seed(canvas.scene);
    });
    if (isActiveGM()) Auras.seed(canvas?.scene);
    Hooks.on("createItem", (item) => {
        if (!on() || !isActiveGM()) return;
        Extras.onCondition(item).catch((err) => warn("Knocked out", err));
        Sources.onConditionCreated(item).catch((err) => warn("Sources", err));
        Rules.onItem(item, true).catch((err) => warn("Rules", err));
    });
    Hooks.on("deleteItem", (item) => {
        if (on() && isActiveGM()) Rules.onItem(item, false).catch((err) => warn("Rules", err));
        if (on() && isActiveGM()) Auras.onItemDeleted(item).catch((err) => warn("Auras", err));
    });
    globalThis.NurochIncapacitation = (ctx, actor) => (on() ? Extras.withoutIncapacitation(ctx, actor) : null);

    // Time passing outside combat (or long intervals): afflictions of creatures not in an encounter
    Hooks.on("updateWorldTime", async (_time, delta) => {
        if (on()) Encounter.onTimePassed(delta).catch((err) => warn("Fast healing", err));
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
        if (isActiveGM()) await Results.onConditionGone(item).catch((err) => warn("Results", err));
        await Ongoing.onEffectDeleted(item).catch((err) => warn("End-of-turn saves", err));
    });

    const module = game.modules.get(MOD);
    if (module) module.api = { ...(module.api ?? {}), engine: module.api?.engine ?? globalThis.NurochEngine };
});
