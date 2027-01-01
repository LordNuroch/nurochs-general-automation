/**
 * Nuroch's General Automation: the save and area engine (moved here from Nuroch's Spell Automation).
 *
 * For any card that asks for a save (spells, actions, feats, NPC abilities, poisons and other items):
 * - prompts players to roll their own saves, rolls NPCs' saves, and keeps the results on the card (the Saves list);
 * - reads and writes PF2e Toolbelt's and Reyzor's Target Helpers;
 * - places the card's area (burst, cone, line, emanation…), targets the creatures inside, cleans it up;
 * - Hero Point rerolls and the GM's adjustments, on any roll and on the Saves list;
 * - Stunned and Frightened each turn, persistent damage every turn.
 * Spell rules (damage, conditions, attacks, summons) stay in Spell Automation, which reads the saves written here.
 */
(() => {
const MOD = "nurochs-general-automations";
const SPELL_MOD = "pf2e-spell-auto-apply";
const TOOLBELT = "pf2e-toolbelt";
const CLASS_MOD = "pf2e-nuroch-class-automation";

/** Saves kept on the card that asked for them (this module's, older Spell Automation cards', Class Automation's) */
function storedSaves(message) {
    return { ...(message?.flags?.[CLASS_MOD]?.saves ?? {}), ...(message?.flags?.[SPELL_MOD]?.saves ?? {}), ...(message?.flags?.[MOD]?.saves ?? {}) };
}

/** A card one of the Nuroch modules posted itself (a doubled roll, a note): not something to act on */
function isOwnDisplay(message) {
    return !!(message?.flags?.[MOD]?.display || message?.flags?.[SPELL_MOD]?.display || message?.flags?.[CLASS_MOD]?.display);
}

/** Other modules can step in after a hidden save is rolled (That's My Number): fn(actor, save, reroll) → save */
const quietSaveFilters = [];
async function luckyQuietSave(actor, save, rerollFn) {
    let out = save;
    for (const fn of quietSaveFilters) {
        try {
            out = (await fn(actor, out, rerollFn)) ?? out;
        } catch (err) {
            warn("Save filter", err);
        }
    }
    return out;
}
const WORKBENCH = "xdy-pf2e-workbench";
const SHIELD_HINT = "pf2e-shield-block-prompt-message";

const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];
const ENGLISH_LABELS = {
    criticalSuccess: "Critical Success",
    success: "Success",
    failure: "Failure",
    criticalFailure: "Critical Failure",
};

/* -------------------------------------------- */
/*  Helpers                                     */
/* -------------------------------------------- */

const setting = (key) => game.settings.get(MOD, key);
const t = (key, data) => (data ? game.i18n.format(`${MOD}.${key}`, data) : game.i18n.localize(`${MOD}.${key}`));
const log = (...args) => console.log(`${MOD} |`, ...args);
const warn = (...args) => console.warn(`${MOD} |`, ...args);
const isActiveGM = () => !!game.users.activeGM?.isSelf;

function esc(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function stripTags(html) {
    return String(html ?? "")
        .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
        .replace(/@\w+\[([^\]]*)\]/g, (_, inner) => inner.split(".").pop())
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function degreeLabel(degree) {
    const key = `PF2E.Check.Result.Degree.Check.${degree}`;
    const localized = game.i18n.localize(key);
    return localized === key ? ENGLISH_LABELS[degree] : localized;
}

const ctxOf = (message) => message?.flags?.pf2e?.context ?? null;
const originOf = (message) => message?.flags?.pf2e?.origin ?? null;

function spellOf(message) {
    const item = message?.item;
    if (item?.isOfType?.("spell")) return item;
    if (item?.isOfType?.("consumable")) return item.embeddedSpell ?? null;
    return null;
}

/**
 * A spell card from actually casting a spell. The system only adds context { type: "spell-cast" } when the spell has
 * a defense (a save or AC); spells like Summon Animal have none, so also accept the "cast a spell" roll option.
 */
const CAST_A_SPELL = "origin:action:slug:cast-a-spell";
function isSpellCastMessage(message) {
    const ctx = ctxOf(message);
    if (ctx?.type === "spell-cast") return true;
    if (ctx || (message?.rolls?.length ?? 0) > 0) return false;
    const origin = originOf(message);
    return origin?.type === "spell" && (origin.rollOptions ?? []).includes(CAST_A_SPELL);
}

function isSpellMessage(message) {
    return originOf(message)?.type === "spell" || !!spellOf(message);
}

function sameSpell(a, b) {
    const ua = originOf(a)?.uuid;
    return !!ua && ua === originOf(b)?.uuid;
}

function messagesAround(message) {
    const list = game.messages.contents;
    let index = list.indexOf(message);
    if (index < 0) index = list.findIndex((m) => m.id === message.id);
    return { list, index: index < 0 ? list.length - 1 : index };
}

/** The spell card (cast) message a save/damage/attack message belongs to; the message itself if none */
function groupOf(message) {
    if (isSpellCastMessage(message)) return message;
    const { list, index } = messagesAround(message);
    for (let i = index; i >= 0 && i >= index - 100; i--) {
        const candidate = list[i];
        if (isSpellCastMessage(candidate) && sameSpell(candidate, message)) return candidate;
    }
    return message;
}

/** Index just past the last message that belongs to this cast (stops at the next cast of the same spell) */
function groupEnd(group, list, index) {
    if (!isSpellCastMessage(group)) return list.length;
    for (let i = index + 1; i < list.length; i++) {
        const m = list[i];
        if (isSpellCastMessage(m) && sameSpell(m, group)) return i;
    }
    return list.length;
}

function toolbeltData(message) {
    return message?.flags?.[TOOLBELT]?.targetHelper ?? null;
}

function resolveTokens(uuids) {
    const tokens = [];
    for (const uuid of uuids ?? []) {
        if (typeof uuid !== "string") continue;
        const doc = fromUuidSync(uuid);
        if (doc?.actor && !tokens.some((t) => t.uuid === doc.uuid)) tokens.push(doc);
    }
    return tokens;
}

/** Targets of a spell message: ours (recorded at roll time), Toolbelt's, then the roll's own target */
function targetsFor(message, group) {
    const sources = [
        message.flags?.[MOD]?.targets ?? message.flags?.[SPELL_MOD]?.targets,
        toolbeltData(message)?.targets,
        group?.flags?.[MOD]?.targets ?? group?.flags?.[SPELL_MOD]?.targets,
        toolbeltData(group)?.targets,
        ctxOf(message)?.target?.token ? [ctxOf(message).target.token] : null,
    ];
    // Targets that failed a concealed/hidden flat check are left out
    const failed = new Set([...(message.flags?.[MOD]?.flatFailed ?? []), ...(group?.flags?.[MOD]?.flatFailed ?? [])]);
    for (const source of sources) {
        const tokens = resolveTokens(source);
        if (tokens.length) return tokens.filter((tok) => !failed.has(tok.uuid));
    }
    return [];
}

/**
 * The creature that rolled a save. The system stores its token as a plain id in the roll's context
 * (context.token = token.id), so resolve it through the message's speaker/scene rather than as a UUID.
 */
function tokenOfSaveMessage(message) {
    if (message.token) return message.token;
    const ctx = ctxOf(message);
    const id = ctx?.token ?? message.speaker?.token ?? null;
    const sceneId = message.speaker?.scene ?? null;
    const scene = (sceneId && game.scenes?.get?.(sceneId)) || canvas?.scene || null;
    const fromScene = id && scene?.tokens?.get?.(id);
    if (fromScene) return fromScene;
    return message.actor?.getActiveTokens?.(true, true)?.[0] ?? null;
}

/** The save result of a target for this cast: system save messages first, then PF2e Toolbelt */
/**
 * The save a creature rolled for a card: { outcome, success (the same), messageId, … } or null.
 * Both names are given: callers read either.
 */
function saveFor(group, token) {
    const found = findSave(group, token);
    return found ? { ...found, success: found.outcome } : null;
}

function findSave(group, token) {
    const { list, index } = messagesAround(group);
    const end = groupEnd(group, list, index);
    let found = null;
    for (let i = index; i < end; i++) {
        const m = list[i];
        const ctx = ctxOf(m);
        if (ctx?.type !== "saving-throw" || !sameSpell(m, group) || !ctx.outcome) continue;
        const saver = tokenOfSaveMessage(m);
        if (!(saver?.uuid === token.uuid || m.speaker?.token === token.id)) continue;
        // The first save counts; only a reroll (Hero Point, fortune effect) replaces it, not a second roll by mistake
        if (!found || ctx.isReroll) found = { outcome: ctx.outcome, messageId: m.id };
    }
    if (found) return found;

    const holders = [group, ...list.slice(index + 1, end).filter((m) => sameSpell(m, group) && toolbeltData(m))];
    for (const holder of holders.reverse()) {
        const variants = toolbeltData(holder)?.saveVariants ?? {};
        for (const variant of Object.values(variants)) {
            const save = variant?.saves?.[token.id];
            if (save?.success) return { outcome: save.success, messageId: holder.id, toolbelt: true };
        }
    }
    const stored = storedSaves(group)[token.id];
    if (stored?.success) return { outcome: stored.success, messageId: group.id, stored: true };
    const row = rthOutcome(rthRows(group)?.[token.id]?.outcome);
    if (row) return { outcome: row, messageId: group.id, rth: true };
    return null;
}


/* -------------------------------------------- */
/*  Damage                                      */
/* -------------------------------------------- */


/** Mirrors the system's "apply damage" button for one token */
async function applyRoll(damage, token, { message = null, item = null, origin = null, how = null, shield = false, rowKey = "applied" } = {}) {
    const actor = token.actor;
    // Persistent damage counts as 0 in a roll's total until it's rolled at the end of a turn,
    // so a roll that only adds persistent damage (Ignition's critical) still has to be applied
    const addsPersistent = (damage?.instances ?? []).some((i) => i.persistent);
    if (!damage || !actor || (!(damage.total > 0) && !addsPersistent)) return null;
    const ctx = ctxOf(message);
    const options = [...(ctx?.options ?? [])];
    const originOptions = options.filter((o) => o.startsWith("self:")).map((o) => o.replace(/^self/, "origin"));
    const originActor = message?.actor ?? origin;
    if (actor.alliance && originActor) {
        options.push(`origin:${actor.alliance === originActor.alliance ? "ally" : "enemy"}`);
    }
    if (!options.some((o) => o.startsWith("target"))) options.push(...actor.getSelfRollOptions("target"));
    const clone = actor.getContextualClone(originOptions, []);
    const rollOptions = new Set([
        ...options.filter((o) => !/^(?:self|target)(?::|$)/.test(o)),
        ...originOptions,
        ...clone.getSelfRollOptions(),
    ]);
    const params = {
        damage,
        token,
        item: message?.item ?? item,
        skipIWR: false,
        rollOptions,
        shieldBlockRequest: !!shield,
        outcome: ctx?.outcome,
    };
    if (message) params[SHIELD_HINT] = message.id;
    const taken = await captureTaken(actor, () => clone.applyDamage(params), { row: message });
    await markApplied(message, token, { amount: damage.total, how, taken, rowKey });
    return damage.total;
}

/**
 * A "damage taken" card that says nothing the damage card's row doesn't (no weakness or resistance, no shield, no
 * persistent damage, no notes): it only repeats the row's "−21"
 */
function plainTaken(data) {
    const flags = data?.flags?.pf2e ?? {};
    const applied = flags.appliedDamage;
    if (!applied || applied.shield || (applied.persistent ?? []).length) return false;
    if (String(data.flavor ?? "").trim()) return false;
    const content = String(data.content ?? "");
    if (/class="iwr"|class="persistent"/.test(content)) return false;
    // one statement ("X takes 21 damage."): a shield, a troop threshold or instant death adds another
    const statements = content.match(/<span class="statements">([\s\S]*?)<\/span>\s*(?:<span|<button|<section|<\/section)/)?.[1] ?? "";
    const text = statements.replace(/<[^>]+>/g, "").trim();
    return (text.match(/[.!](?:\s|$)/g) ?? []).length <= 1;
}

/**
 * Run a damage application and return the id of the "damage taken" card it posted (for undo from the row). With
 * `row` (the damage card whose row records it), a card that only repeats the row is marked to stay out of the chat.
 */
async function captureTaken(actor, fn, { row = null } = {}) {
    let takenId = null;
    const hideIt = !!row && ctxOf(row)?.type === "damage-roll" && setting("damageRows") !== false && setting("hideTakenCards") !== false;
    const preId = hideIt
        ? Hooks.on("preCreateChatMessage", (doc, data) => {
              if (doc.flags?.pf2e?.appliedDamage?.uuid !== actor.uuid || doc.flags?.[MOD]?.rowTaken) return;
              if (plainTaken({ flags: doc.flags, content: doc.content ?? data?.content, flavor: doc.flavor ?? data?.flavor })) doc.updateSource({ [`flags.${MOD}.rowTaken`]: row.id });
          })
        : null;
    const hookId = Hooks.on("createChatMessage", (m) => {
        if (!takenId && m.flags?.pf2e?.appliedDamage?.uuid === actor.uuid) takenId = m.id;
    });
    try {
        await fn();
    } finally {
        Hooks.off("createChatMessage", hookId);
        if (preId !== null) Hooks.off("preCreateChatMessage", preId);
    }
    return takenId;
}

/** Remember on a damage card that a creature's damage was applied (its row then says so and isn't applied again) */
async function markApplied(message, token, { amount = 0, how = null, taken = null, rowKey = "applied" } = {}) {
    if (!message || !token || ctxOf(message)?.type !== "damage-roll") return;
    if (!(game.user.isGM || message.isOwner)) return;
    try {
        await message.update({ [`flags.${MOD}.${rowKey}.${token.id}`]: { amount, how: how ?? "full", by: game.user.id, taken } });
        const takenMessage = taken ? game.messages.get(taken) : null;
        if (takenMessage && (game.user.isGM || takenMessage.isOwner)) await takenMessage.update({ [`flags.${MOD}.rowOf`]: { message: message.id, token: token.id, rowKey } });
    } catch (err) {
        log("Could not mark the damage as applied:", err?.message);
    }
}

/** Show a roll the module applied itself (e.g. a doubled critical), marked so nobody applies it again */

/**
 * Build a roll with separate multipliers for regular and persistent damage (e.g. "half damage and no
 * persistent damage"), using the same instance-cloning approach as DamageRoll#alter.
 */

/** A copy of the roll with only some damage types (Live Wire on a miss: "the electricity damage, but not the slashing") */

/* -------------------------------------------- */
/*  Reading the spell text                      */
/* -------------------------------------------- */

function rawDescription(spell) {
    return spell?._source?.system?.description?.value ?? spell?.system?.description?.value ?? "";
}


/** Main text of the spell: everything before the first divider or degree header */

/** Split a spell description into its degree-of-success sections */


/**
 * Pull @Damage[...] inline rolls out of some HTML.
 * Returns the text without them (and without the word "damage" right after) plus the formulas found,
 * each flagged as persistent or not, and as conditional when its sentence starts with "If…", "When…", etc.
 */


/** "half damage", "double the persistent fire damage", "full initial and persistent damage", "unaffected"… */


/** How the target's damage works out for one degree of success */

/**
 * Spell attacks: how the damage roll is multiplied for this attack result, and what extra damage the text adds.
 * Defaults follow the attack rules (critical hit ×2, hit ×1, miss nothing); the text can change that,
 * e.g. Live Wire's "the electricity damage, but not the slashing damage" on a miss.
 */


/** Impulses are the Class Automation module's: it rolls their NPC saves itself */
function classModuleRolls(message) {
    if (isSpellMessage(message) || !game.modules.get(CLASS_MOD)?.active) return false;
    const item = saveRequestOf(message)?.item ?? message.item;
    return (item?.system?.traits?.value ?? []).includes("impulse");
}

const npcRolled = new Set();

/** GM: roll the save a card asks for, for every targeted creature no player owns (spells, actions, feats, items) */
/**
 * Healing spells (Heal, Harm, Soothe): the creatures they heal, and constructs vitality and void don't touch, make
 * no save. Heal's vitality harms undead (and void healing); Harm's void harms the living.
 */
function exemptFromSave(item, actor) {
    try {
        return exemptFromSaveUnsafe(item, actor);
    } catch {
        return false; // when in doubt, the save is asked for
    }
}

function exemptFromSaveUnsafe(item, actor) {
    const parts = Object.values(item?.system?.damage ?? {});
    // kinds is a Set on a prepared spell (an array in its source)
    const kindsOf = (p) => new Set(p?.kinds ?? []);
    const healing = parts.filter((p) => kindsOf(p).has("healing"));
    if (!healing.length || !actor) return false;
    if (!parts.some((p) => kindsOf(p).has("damage"))) return true;
    const mode = actor.modeOfBeing ?? (actor.traits?.has?.("undead") ? "undead" : actor.traits?.has?.("construct") ? "construct" : "living");
    const voidHealing = mode === "undead" || !!(actor.system?.attributes?.hp?.negativeHealing ?? actor.attributes?.hp?.negativeHealing);
    const types = healing.map((p) => p.type);
    if (types.includes("vitality")) return !voidHealing;
    if (types.includes("void")) return voidHealing || mode === "construct" || mode === "object";
    return true;
}

async function rollNpcSaves(castMessage) {
    if (!setting("rollNpcSaves") || !isActiveGM()) return;
    if (castMessage.flags?.[MOD]?.awaitingArea ?? castMessage.flags?.[SPELL_MOD]?.awaitingArea) return;
    if (!isSpellCastMessage(castMessage) && !isUseMessage(castMessage)) return;
    if (classModuleRolls(castMessage)) return;
    const request = saveRequestOf(castMessage);
    if (!request || !SAVE_STATS.includes(request.statistic)) return;
    const spell = request.item ?? spellOf(castMessage) ?? castMessage.item;
    const defense = { statistic: request.statistic };
    const dc = request.dc;
    const user = castMessage.actor ?? spell?.actor ?? null;
    for (const token of targetsFor(castMessage, castMessage)) {
        const actor = token.actor;
        if (!actor || (isPlayerCreature(actor) && !setting("autoRollPlayerSaves")) || actor === user) continue;
        if (exemptFromSave(spell, actor)) continue;
        if (saveFor(castMessage, token)) continue;
        if (rthAutoRolls(castMessage, token.id, true)) continue; // Reyzor's Target Helper rolls it
        const rolledKey = `${castMessage.id}|${token.id}`;
        if (npcRolled.has(rolledKey)) continue;
        npcRolled.add(rolledKey);
        const statistic = actor.saves?.[defense.statistic];
        if (!statistic) continue;
        const secret = setting("privateNpcSaves") && !isPlayerCreature(actor);
        if (setting("hideSaveCards")) {
            const variantId = targetHelperOn() ? thVariantFor(castMessage, defense.statistic) : null;
            try {
                const save = await rollSaveQuietly({ token, statistic: defense.statistic, dc, item: spell, origin: castMessage.actor ?? spell?.actor, secret });
                if (save) await writeTargetHelperSave(castMessage, variantId, token.id, variantId ? save : { ...save, dc, token: token.uuid });
            } catch (err) {
                warn(`Could not roll ${actor.name}'s save`, err);
            }
            continue;
        }
        try {
            await statistic.roll({
                dc: { value: dc },
                item: spell,
                origin: castMessage.actor ?? spell?.actor,
                skipDialog: true,
                messageMode: secret ? "blind" : "public",
                rollMode: secret ? "blindroll" : "publicroll",
            });
        } catch (err) {
            warn(`Could not roll ${actor.name}'s save`, err);
        }
    }
}

/* -------------------------------------------- */
/*  Persistent damage each turn                 */
/* -------------------------------------------- */

function workbenchAppliesPersistent() {
    if (!game.modules.get(WORKBENCH)?.active) return false;
    try {
        return !!game.settings.get(WORKBENCH, "applyPersistentDamage");
    } catch {
        return false;
    }
}

/** The system posts persistent damage at the end of a creature's turn; apply it and roll the flat check */
async function applyPersistentDamage(message) {
    if (!setting("applyPersistentEachTurn") || !isActiveGM() || workbenchAppliesPersistent()) return;
    if (message.flags?.[MOD]?.persistentApplied || message.flags?.[MOD]?.display) return;
    const roll = message.rolls?.[0];
    const isPersistentRoll =
        !!roll?.options?.evaluatePersistent ||
        (roll?.instances ?? []).some((i) => i.persistent && i.options?.evaluatePersistent);
    if (!isPersistentRoll) return;
    const originUuid = originOf(message)?.uuid;
    const condition = originUuid ? fromUuidSync(originUuid) : null;
    if (condition?.type !== "condition" || !condition.system?.persistent) return;
    const actor = condition.actor;
    const token = message.token ?? actor?.getActiveTokens?.(true, true)?.[0] ?? actor?.token ?? null;
    if (!actor || !token) return;
    try {
        await message.update({ [`flags.${MOD}.persistentApplied`]: true });
    } catch {
        /* still apply */
    }
    await applyRoll(roll, token, { message });
    if (setting("persistentRecovery") && typeof condition.rollRecovery === "function") {
        await condition.rollRecovery();
    }
}

/* -------------------------------------------- */
/*  Stunned and Frightened each turn            */
/* -------------------------------------------- */

const DOUBLE_FRIGHTENED_REDUCTION = ["dwarven-doughtiness", "calm-and-centered"];

function workbenchSetting(key) {
    if (!game.modules.get(WORKBENCH)?.active) return false;
    try {
        return !!game.settings.get(WORKBENCH, key);
    } catch {
        return false;
    }
}

/** A condition this module may change: stored on the actor, not granted by an effect (those end with the effect) */
function adjustableCondition(actor, slug) {
    const condition = actor?.itemTypes?.condition?.find((c) => c.slug === slug && c.active !== false);
    if (!condition || condition.isLocked) return null;
    const value = condition._source?.system?.value?.value ?? condition.value;
    return typeof value === "number" && value > 0 ? { condition, value } : null;
}

async function setConditionValue(actor, condition, value) {
    if (value <= 0) await actor.decreaseCondition(condition, { forceRemove: true });
    else await game.pf2e.ConditionManager.updateConditionValue(condition.id, actor, value);
}

/**
 * Stunned: "Each time you regain actions, reduce the number you regain by your stunned value, then reduce your
 * stunned value by the number of actions you lost." (3 actions, 4 if quickened; stunned overrides slowed)
 */
async function reduceStunned(actor) {
    const found = adjustableCondition(actor, "stunned");
    if (!found) return;
    const regained = 3 + (actor.hasCondition?.("quickened") ? 1 : 0);
    const lost = Math.min(found.value, regained);
    const remaining = found.value - lost;
    await setConditionValue(actor, found.condition, remaining);
    await postConditionNote(actor, t(remaining > 0 ? "Chat.StunnedLeft" : "Chat.StunnedEnds", { actor: esc(actor.name), lost, remaining }));
}

/** Frightened: "At the end of each of your turns, the value of your frightened condition decreases by 1." */
async function reduceFrightened(actor) {
    const found = adjustableCondition(actor, "frightened");
    if (!found) return;
    const by = actor.items.some((i) => DOUBLE_FRIGHTENED_REDUCTION.includes(i.slug)) ? 2 : 1;
    await setConditionValue(actor, found.condition, found.value - by);
}

async function postConditionNote(actor, html) {
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor }),
            content: `<div class="psaa-chat"><p>${html}</p></div>`,
            flags: { [MOD]: { conditionNote: true } },
        });
    } catch (err) {
        log("Could not post the condition note:", err?.message);
    }
}

function onStartTurnConditions(combatant) {
    if (!setting("enabled") || !setting("reduceConditions") || !isActiveGM()) return;
    if (workbenchSetting("autoReduceStunned")) return;
    const actor = combatant?.actor;
    if (actor) reduceStunned(actor).catch((err) => warn("Stunned", err));
}

function onEndTurnConditions(combatant) {
    if (!setting("enabled") || !setting("reduceConditions") || !isActiveGM()) return;
    if (workbenchSetting("decreaseFrightenedConditionEachTurn")) return;
    const actor = combatant?.actor;
    if (actor) reduceFrightened(actor).catch((err) => warn("Frightened", err));
}

/* -------------------------------------------- */
/*  PF2e Toolbelt's Target Helper               */
/* -------------------------------------------- */

const Q_TH_SAVE = `${MOD}.thSave`;
const Q_SAVE_PROMPT = `${MOD}.savePrompt`;

function targetHelperOn() {
    if (!game.modules.get(TOOLBELT)?.active) return false;
    try {
        return !!game.settings.get(TOOLBELT, "targetHelper.enabled");
    } catch {
        return false;
    }
}

/* Reyzor's PF2e Target Helper (a separate module from Toolbelt's) */
const RTH = "pf2e-target-helper";

function rthOn() {
    return !!game.modules.get(RTH)?.active;
}

function rthSetting(key) {
    try {
        return game.settings.get(RTH, key);
    } catch {
        return undefined;
    }
}

/** Its save rows on a card: { tokenId: { outcome, isNPC, … } } */
function rthRows(message) {
    return message?.flags?.[RTH]?.saves?.targets ?? null;
}

/** Its outcome as one of DEGREES */
function rthOutcome(value) {
    if (typeof value === "number") return DEGREES[value] ?? null;
    if (typeof value !== "string" || !value) return null;
    if (DEGREES.includes(value)) return value;
    const camel = value.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return DEGREES.includes(camel) ? camel : null;
}

/** Does it auto-roll this creature's save itself? */
function rthAutoRolls(message, tokenId, npc) {
    if (!rthOn() || !rthRows(message)?.[tokenId]) return false;
    const mode = rthSetting("multipleTargetAutoRoll");
    if (!mode || mode === "no") return false;
    return mode === "npc" ? npc : true;
}

/** Either Target Helper (Toolbelt's or Reyzor's) is on */

/** The Target Helper save section on a message that matches this save, if there is one */
function thVariantFor(message, statistic) {
    const variants = toolbeltData(message)?.saveVariants ?? {};
    for (const [id, variant] of Object.entries(variants)) {
        if (variant?.statistic === statistic) return id;
    }
    return null;
}

/** Roll a save without a chat card; resolves to what Target Helper stores for a save */
async function rollSaveQuietly({ token, statistic, dc, item, origin, secret, skipDialog = true }) {
    const stat = token.actor?.saves?.[statistic] ?? token.actor?.getStatistic?.(statistic);
    if (!stat) return null;
    let captured = null;
    const roll = await stat.roll({
        dc: { value: dc },
        item,
        origin,
        skipDialog,
        createMessage: false,
        callback: (r, success, rollMessage) => {
            captured = { roll: r, success, flags: rollMessage?.flags?.pf2e ?? {} };
        },
    });
    const r = captured?.roll ?? roll;
    if (!r) return null;
    const ctx = captured?.flags?.context ?? {};
    let success = captured?.success ?? ctx.outcome;
    if (!success) return null;
    // the incapacitation setting can put the result back to what it was without it
    const unIncapacitated = globalThis.NurochIncapacitation?.({ ...ctx, outcome: success }, token.actor) ?? null;
    if (unIncapacitated) success = unIncapacitated;
    const die = r.dice?.[0]?.total ?? r.terms?.[0]?.total ?? 10;
    return {
        die: Math.min(20, Math.max(1, die)),
        dosAdjustments: ctx.dosAdjustments ?? {},
        modifiers: (captured?.flags?.modifiers ?? [])
            .filter((m) => m.enabled)
            .map((m) => ({ excluded: false, label: m.label, modifier: m.modifier, slug: m.slug ?? "unknown", type: m.type ?? null })),
        notes: ctx.notes ?? [],
        private: !!secret,
        roll: JSON.stringify(r.toJSON()),
        significantModifiers: [],
        statistic,
        success,
        unadjustedOutcome: ctx.unadjustedOutcome ?? null,
        value: r.total,
    };
}

/** Store a save in Target Helper's section of a message (the GM does the update) */
async function writeTargetHelperSave(message, variantId, tokenId, data, extra = null, { replace = false } = {}) {
    // A row in Reyzor's Target Helper takes the result there
    const rth = !extra && !variantId && rthOn() && !!rthRows(message)?.[tokenId];
    const payload = { messageId: message.id, variantId, tokenId, data, extra, rth, replace };
    if (isActiveGM()) return handleTargetHelperSave(payload);
    const gm = game.users.activeGM;
    if (!gm) return null;
    try {
        return await gm.query(Q_TH_SAVE, payload, { timeout: 30_000 });
    } catch (err) {
        warn("The GM couldn't record the save", err);
        return null;
    }
}

async function handleTargetHelperSave({ messageId, variantId, tokenId, data, extra = null, rth = false, replace = false }) {
    if (!isActiveGM()) return false;
    const message = game.messages.get(messageId);
    if (!message) return false;
    if (rth) {
        // Reyzor's Target Helper row: it reads the outcome
        if (!replace && rthOutcome(rthRows(message)?.[tokenId]?.outcome)) return false;
        await message.update({ [`flags.${RTH}.saves.targets.${tokenId}.outcome`]: data.success });
        return true;
    }
    if (extra) {
        // A second save the card asks for (only on its own Saves list)
        if (!replace && storedSaves(message)[tokenId]?.extra?.[extra]) return false;
        const update = { [`flags.${MOD}.saves.${tokenId}.extra.${extra}`]: data };
        if (!message.flags?.[MOD]?.saves?.[tokenId]?.token && data.token) update[`flags.${MOD}.saves.${tokenId}.token`] = data.token;
        await message.update(update);
        return true;
    }
    if (!variantId) {
        // No Target Helper section for this save: keep it in the card's own Saves list
        if (!replace && storedSaves(message)[tokenId]?.success) return false;
        await message.update({ [`flags.${MOD}.saves.${tokenId}`]: data });
        return true;
    }
    if (!replace && toolbeltData(message)?.saveVariants?.[variantId]?.saves?.[tokenId]) return false;
    await message.update({ [`flags.${TOOLBELT}.targetHelper.saveVariants.${variantId}.saves.${tokenId}`]: data });
    return true;
}

/* -------------------------------------------- */
/*  Asking players to roll their saves          */
/* -------------------------------------------- */

const SAVE_STATS = ["fortitude", "reflex", "will"];

/** Item types whose chat card can ask creatures for a save (spells are handled on their own) */
const USE_ITEM_TYPES = ["action", "feat", "consumable", "equipment", "weapon", "shield", "armor"];

function useItemType(message) {
    return message?.item?.type ?? originOf(message)?.type ?? null;
}

/** Every save an item's text asks for, in order, one per save type: [{ statistic, basic, dc }] */
function savesInText(item, fallbackDC = null) {
    const html = rawDescription(item);
    const owner = item?.actor;
    const out = [];
    for (const m of html.matchAll(/@Check\[((?:fortitude|reflex|will)[^\]]*)\]/gi)) {
        const parts = m[1].split("|");
        const statistic = parts[0].trim().toLowerCase();
        if (out.some((o) => o.statistic === statistic)) continue;
        const params = Object.fromEntries(parts.slice(1).map((p) => { const [k, ...v] = p.split(":"); return [k.trim(), v.join(":").trim() || true]; }));
        // A save the user rolls on themselves isn't asked of the targets
        if (params.roller === "self" || params.rollerRole === "origin") continue;
        const statDC = (slug) => {
            try {
                return owner?.getStatistic?.(slug, { item })?.dc?.value ?? null;
            } catch {
                return null;
            }
        };
        const physical = !["action", "feat", "spell"].includes(item?.type);
        let dc = Number(params.dc);
        if (Number.isFinite(dc)) {
            // A fixed DC moves with an elite or weak creature, as the system's own link does
            if (owner?.isElite) dc += 2;
            else if (owner?.isWeak) dc -= 2;
        } else if (typeof params.dc === "string" && /^resolve\(/.test(params.dc)) {
            dc = statDC("class-spell") ?? fallbackDC;
        } else if (typeof params.against === "string") {
            dc = statDC(params.against);
        } else {
            // No DC written: a spell's own DC, else (actions and feats only) the creature's class DC
            dc = fallbackDC ?? (physical ? null : statDC("class") ?? owner?.system?.attributes?.classDC?.value ?? null);
        }
        if (!Number.isFinite(dc)) continue;
        dc += Number(params.adjustment) || 0;
        out.push({ statistic, basic: params.basic === true || params.basic === "true", dc });
    }
    // A save the GM added to an item whose text has no save link (the "Saving throw" button on its sheet)
    const added = item?.flags?.[MOD]?.save;
    if (!out.length && added?.statistic && SAVE_STATS.includes(added.statistic)) {
        let dc = Number(added.dc);
        if (!Number.isFinite(dc)) {
            const slug = added.dc === "spell" ? "class-spell" : "class";
            try {
                dc = owner?.getStatistic?.(slug, { item })?.dc?.value ?? (added.dc === "spell" ? owner?.system?.attributes?.spellDC?.value : owner?.system?.attributes?.classDC?.value) ?? fallbackDC ?? NaN;
            } catch {
                dc = fallbackDC ?? NaN;
            }
        } else if (owner?.isElite) dc += 2;
        else if (owner?.isWeak) dc -= 2;
        if (Number.isFinite(dc)) out.push({ statistic: added.statistic, basic: !!added.basic, dc });
    }
    return out;
}

function fromUuidQuiet(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

/**
 * Every save a card asks for, the first one first: a spell's defense (plus any other save its text asks for), or the
 * saves written in an action's, feat's or item's text. Kept on the card when it's made, so a used-up consumable
 * still knows.
 */
function saveRequestsOf(message) {
    const kept = message?.flags?.[MOD]?.saveRequests ?? message?.flags?.[SPELL_MOD]?.saveRequests;
    if (Array.isArray(kept)) {
        const item = fromUuidQuiet(kept[0]?.itemUuid) ?? message.item ?? null;
        return kept.map((r) => ({ ...r, item }));
    }
    const spell = spellOf(message);
    if (spell) {
        const defense = spell.system?.defense?.save;
        const dc = spell.spellcasting?.statistic?.dc?.value;
        if (typeof dc !== "number") return [];
        const out = defense?.statistic ? [{ statistic: defense.statistic, basic: !!defense.basic, dc, item: spell }] : [];
        for (const extra of savesInText(spell, dc)) if (!out.some((o) => o.statistic === extra.statistic)) out.push({ ...extra, item: spell });
        // A spell with no listed defense asks for a save only if its text has one
        return out;
    }
    const item = message?.item;
    if (!item || !USE_ITEM_TYPES.includes(item.type)) return [];
    return savesInText(item).map((r) => ({ ...r, item, itemUuid: item.uuid }));
}

/** What save a card asks for first */
function saveRequestOf(message) {
    return saveRequestsOf(message)[0] ?? null;
}

/** Is a card the one that starts the effect (a cast, or an action/feat card), not a roll? */
/** Is a message the system's own item or action card (not a damage-taken, note or other message naming the item)? */
function isItemCardHtml(message) {
    const html = message?.content;
    if (typeof html !== "string" || !html.length) return true; // nothing to tell from (before it's rendered)
    return /\bchat-card\b/.test(html) && /\b(?:item|action)-card\b/.test(html);
}

function isUseMessage(message) {
    if (isSpellCastMessage(message)) return true;
    if ((message.rolls?.length ?? 0) > 0) return false;
    const ctx = ctxOf(message);
    if (ctx && ctx.type !== "self-effect") return false;
    if (message.flags?.pf2e?.appliedDamage || message.flags?.[MOD]?.display) return false;
    if (!isItemCardHtml(message)) return false;
    return USE_ITEM_TYPES.includes(useItemType(message));
}

function playerResponder(actor) {
    const users = game.users.filter((u) => u.active && !u.isGM && actor?.testUserPermission?.(u, "OWNER"));
    return users.find((u) => u.character?.id === actor?.id) ?? users[0] ?? null;
}

/**
 * A creature on the players' side rolls its own saves: anything a player owns, and every player character or
 * familiar, even one only the GM owns
 */
function isPlayerCreature(actor) {
    if (!actor) return false;
    if (actor.hasPlayerOwner) return true;
    return ["character", "familiar"].includes(actor.type);
}

/** Who rolls a player creature's save: its player if they're logged in, otherwise the GM */
function saveResponder(actor) {
    return playerResponder(actor) ?? (setting("savePromptGM") ? game.users.activeGM : null) ?? null;
}

const promptedSaves = new Set();

/** GM: ask the players whose creatures are targeted to roll their saves */
async function promptPlayerSaves(message) {
    if (!setting("promptPlayerSaves") || setting("autoRollPlayerSaves") || !isActiveGM() || !isUseMessage(message)) return;
    if (globalThis.NurochNoSavePrompts) return; // the GM held the key while the card was posted
    if (message.flags?.[MOD]?.awaitingArea ?? message.flags?.[SPELL_MOD]?.awaitingArea) return;
    const request = saveRequestOf(message);
    if (!request || !SAVE_STATS.includes(request.statistic)) return;
    const tokens = targetsFor(message, message);
    for (const token of tokens) {
        const actor = token.actor;
        if (!isPlayerCreature(actor)) continue;
        if (exemptFromSave(request.item ?? spellOf(message) ?? message.item, actor)) continue;
        const key = `${message.id}|${token.id}`;
        if (promptedSaves.has(key)) continue;
        if (saveFor(message, token)) continue;
        if (rthAutoRolls(message, token.id, false)) continue; // Reyzor's Target Helper rolls it
        const user = saveResponder(actor);
        if (!user) continue;
        promptedSaves.add(key);
        const data = {
            messageId: message.id,
            tokenUuid: token.uuid,
            statistic: request.statistic,
            basic: request.basic,
            dc: request.dc,
            itemUuid: request.item?.uuid ?? null,
            originUuid: message.actor?.uuid ?? request.item?.actor?.uuid ?? null,
            variantId: thVariantFor(message, request.statistic),
        };
        if (user.isSelf) handleSavePrompt(data).catch((err) => log("Save prompt:", err?.message));
        else user.query(Q_SAVE_PROMPT, data, { timeout: 600_000 }).catch((err) => log("Save prompt:", err?.message));
    }
}

/** Player's client: the save prompt */
async function handleSavePrompt(data) {
    const message = game.messages.get(data.messageId);
    const token = await fromUuid(data.tokenUuid);
    const actor = token?.actor;
    if (!message || !actor) return false;
    let item = null;
    let origin = null;
    try {
        item = data.itemUuid ? await fromUuid(data.itemUuid) : null;
        origin = data.originUuid ? await fromUuid(data.originUuid) : null;
    } catch {
        /* not visible to this player */
    }
    item ??= spellOf(message) ?? message.item ?? null;
    origin ??= message.actor ?? null;
    const saveLabel = game.i18n.localize(CONFIG.PF2E?.saves?.[data.statistic] ?? data.statistic);
    // Players see the DC only with "Show the save DC to players" on
    const showDC = game.user.isGM || setting("showDcToPlayers") === true;
    const content = t("Prompt.Content", {
        origin: esc(origin?.name ?? message.actor?.name ?? "?"),
        item: esc(item?.name ?? message.item?.name ?? ""),
        target: esc(token.name),
        save: esc(`${data.basic ? `${t("Prompt.Basic")} ` : ""}${saveLabel}`),
        dc: showDC ? ` (DC ${data.dc})` : "",
    });
    const roll = await foundry.applications.api.DialogV2.confirm({
        window: { title: t("Prompt.Title", { save: saveLabel }), icon: "fa-solid fa-shield-halved" },
        content: `<p>${content}</p>`,
        yes: { label: t("Prompt.Roll"), icon: "fa-solid fa-dice-d20", default: true },
        no: { label: t("Prompt.Later") },
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (!roll) return false;
    // Rolled already some other way while the prompt was open?
    const live = game.messages.get(data.messageId);
    if (data.variantId && toolbeltData(live)?.saveVariants?.[data.variantId]?.saves?.[token.id]) return false;
    if (storedSaves(live)[token.id]) return false;
    if (setting("hideSaveCards")) {
        const roll = (skipDialog) => rollSaveQuietly({ token, statistic: data.statistic, dc: data.dc, item, origin, skipDialog });
        let save = await roll(false);
        if (save) save = await luckyQuietSave(actor, save, () => roll(true));
        if (save) await writeTargetHelperSave(message, data.variantId, token.id, data.variantId ? save : { ...save, dc: data.dc, token: token.uuid });
        if (save) await postPlayerSaveCard(token, save, data.dc);
        return !!save;
    }
    const statistic = actor.saves?.[data.statistic] ?? actor.getStatistic?.(data.statistic);
    await statistic?.roll({ dc: { value: data.dc }, item, origin });
    return true;
}

/* -------------------------------------------- */
/*  Placing and cleaning up areas               */
/* -------------------------------------------- */

const Q_AREA = `${MOD}.area`;
const AREA_TYPES = ["burst", "cone", "cube", "cylinder", "emanation", "line", "ring", "square"];

function paragraphLabel(html) {
    return html.match(/^\s*<strong>\s*([^<]+?)\s*<\/strong>/i)?.[1]?.replace(/:$/, "").trim() ?? null;
}

/** The areas an item can make: a spell's area, or the @Template links in an action's text (with their option) */
function areaSpecs(item) {
    if (!item) return [];
    if (item.type === "spell") {
        const area = item.system?.area;
        if (!area?.type || !AREA_TYPES.includes(area.type)) return [];
        const rangeText = String(item.system?.range?.value ?? "");
        const range = Number(rangeText.match(/(\d+)\s*(?:feet|foot|ft)/i)?.[1]) || null;
        return [{ type: area.type, distance: Number(area.value) || 5, width: 5, range, variant: null }];
    }
    const html = rawDescription(item);
    const specs = [];
    for (const m of html.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
        const body = m[2];
        const label = paragraphLabel(body);
        const variant = label && !/^(?:level|heightened|trigger|requirements?|frequency|critical|success|failure)/i.test(label) ? label : null;
        for (const t of body.matchAll(/@Template\[([^\]]+)\]/g)) {
            const parts = t[1].split("|");
            const params = Object.fromEntries(parts.map((p) => { const [k, ...v] = p.split(":"); return [k.trim(), v.join(":").trim()]; }));
            const type = (params.type ?? parts[0]).trim();
            if (!AREA_TYPES.includes(type)) continue;
            const sentence = stripTags(body.slice(Math.max(0, t.index - 200), t.index + 300));
            const range = Number(sentence.match(/within (\d+) feet/i)?.[1]) || null;
            specs.push({ type, distance: Number(params.distance) || 5, width: Number(params.width) || 5, range, variant });
        }
    }
    return specs;
}

/** How long an area stays: instant, or a number of the caster's turn ends (Sustain resets it) */
/**
 * What a feat's or ability's text says about how long its area lasts. Only an explicit Duration line, or sentences about
 * the area itself ("the area remains…", "the cloud lasts for 1 minute"): a condition's or an immunity's duration
 * ("blinded for 1 minute", "temporarily immune for 10 minutes") isn't the area's, nor are the results and heightening.
 */
function areaDurationText(item) {
    const raw = rawDescription(item);
    const explicit = raw.match(/<strong>\s*Duration\s*<\/strong>\s*([^<]+)/i)?.[1];
    if (explicit) return explicit;
    // the frequency, trigger, requirements and cost lines aren't about the area either
    const main = raw.split(/<strong>\s*(?:Critical Success|Success|Failure|Critical Failure|Level \(|Heightened)/i)[0]
        .replace(/<p>\s*<strong>\s*(?:Frequency|Trigger|Requirements?|Cost|Prerequisites?)\s*<\/strong>[\s\S]*?<\/p>/gi, " ");
    const body = stripTags(main);
    const sentences = body.split(/(?<=[.!?])\s+/);
    const areaWord = /\b(?:area|burst|cone|emanation|line|wall|cloud|field|zone|terrain|aura|canvas|fog|mist|smoke)\b|\bsustain/i;
    // "the barrier lasts for 1 minute", "the effect persists…": something left there; not temporary HP wearing off
    const lasting = (x) => /\b(?:lasts?|persists?|remains?|vanish(?:es)?|disappears?|dissipates?|crumbles?)\b/i.test(x) && !/temporary Hit Points/i.test(x);
    return sentences.filter((x) => (areaWord.test(x) || lasting(x)) && !/\bimmune\b/i.test(x) && !/\b(?:becomes?|be|is|are)\s+(?:@UUID\[[^\]]*\]\{)?(?:blinded|dazzled|frightened|sickened|slowed|stunned|clumsy|enfeebled|stupefied|drained|off-guard|immobilized|fascinated|confused|deafened|prone|grabbed|restrained)\b/i.test(x)).join(" ");
}

function areaLifetime(item) {
    const text = item?.type === "spell"
        ? `${item.system?.duration?.value ?? ""} ${item.system?.duration?.sustained ? "sustain" : ""}`
        : areaDurationText(item);
    const lower = text.toLowerCase();
    const sustainable = /\bsustain/.test(lower);
    const minutes = Number(lower.match(/(\d+)\s*minutes?/)?.[1]) || null;
    const rounds = Number(lower.match(/(\d+)\s*rounds?/)?.[1]) || null;
    const maxRounds = minutes ? minutes * 10 : rounds ?? null;
    if (/until the end of your next turn/.test(lower) || (sustainable && maxRounds)) {
        return { mode: "timed", turns: 2, sustainable, maxRounds };
    }
    if (maxRounds) return { mode: "timed", turns: maxRounds, sustainable: false, maxRounds };
    if (item?.type === "spell" && String(item.system?.duration?.value ?? "").trim()) return { mode: "timed", turns: 10, sustainable, maxRounds: 10 };
    return { mode: "instant", turns: 0, sustainable: false, maxRounds: null };
}

function tokenRect(doc) {
    const size = canvas.grid.size;
    return { x: doc.x, y: doc.y, w: (doc.width ?? 1) * size, h: (doc.height ?? 1) * size };
}

/** Feet from a token's space to a point (PF2e counting: 5-10-5 diagonals) */
function feetFromToken(doc, point) {
    const r = tokenRect(doc);
    const size = canvas.grid.size;
    const dx = Math.max(0, r.x - point.x, point.x - (r.x + r.w)) / size;
    const dy = Math.max(0, r.y - point.y, point.y - (r.y + r.h)) / size;
    const diag = Math.min(dx, dy);
    const straight = Math.max(dx, dy) - diag;
    return Math.round((straight + diag + Math.floor(diag / 2)) * (canvas.scene?.grid?.distance ?? 5));
}

/** Where a cone or line starts on the caster's space, and its direction, for a mouse position */
function anchorFor(doc, mouse, free) {
    const r = tokenRect(doc);
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    let angle = Math.atan2(mouse.y - cy, mouse.x - cx);
    if (!free) angle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    // ray from the center to the edge of the space
    const tx = Math.abs(dx) < 1e-6 ? Infinity : r.w / 2 / Math.abs(dx);
    const ty = Math.abs(dy) < 1e-6 ? Infinity : r.h / 2 / Math.abs(dy);
    const k = Math.min(tx, ty);
    return { x: cx + dx * k, y: cy + dy * k, angle };
}

/** Is a point inside the shape we're about to place? (for the preview) */
function shapeContains(shape, point) {
    const dx = point.x - shape.x;
    const dy = point.y - shape.y;
    switch (shape.type) {
        case "circle":
            return Math.hypot(dx, dy) <= shape.radius + 1;
        case "rectangle":
            return point.x >= shape.x && point.x <= shape.x + shape.width && point.y >= shape.y && point.y <= shape.y + shape.height;
        case "cone": {
            const dist = Math.hypot(dx, dy);
            if (dist > shape.radius + 1 || dist < 1) return false;
            const dir = (shape.rotation * Math.PI) / 180;
            let diff = Math.atan2(dy, dx) - dir;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            return Math.abs(diff) <= Math.PI / 4 + 0.01;
        }
        case "line": {
            const dir = (shape.rotation * Math.PI) / 180;
            const along = dx * Math.cos(dir) + dy * Math.sin(dir);
            const across = -dx * Math.sin(dir) + dy * Math.cos(dir);
            return along >= 0 && along <= shape.length && Math.abs(across) <= shape.width / 2;
        }
        case "emanation": {
            const b = shape.base;
            const size = canvas.grid.size;
            const ex = Math.max(0, b.x - point.x, point.x - (b.x + b.width * size));
            const ey = Math.max(0, b.y - point.y, point.y - (b.y + b.height * size));
            return Math.hypot(ex, ey) <= shape.radius + 1;
        }
    }
    return false;
}

function drawShape(g, shape, { color, valid }) {
    g.clear();
    const fill = valid ? color : 0xcc2222;
    g.lineStyle(3, fill, 0.9);
    g.beginFill(fill, 0.25);
    switch (shape.type) {
        case "circle":
            g.drawCircle(shape.x, shape.y, shape.radius);
            break;
        case "rectangle":
            g.drawRect(shape.x, shape.y, shape.width, shape.height);
            break;
        case "cone": {
            const dir = (shape.rotation * Math.PI) / 180;
            g.moveTo(shape.x, shape.y);
            g.arc(shape.x, shape.y, shape.radius, dir - Math.PI / 4, dir + Math.PI / 4);
            g.lineTo(shape.x, shape.y);
            break;
        }
        case "line": {
            const dir = (shape.rotation * Math.PI) / 180;
            const ux = Math.cos(dir), uy = Math.sin(dir), px = -uy * (shape.width / 2), py = ux * (shape.width / 2);
            g.drawPolygon([
                shape.x + px, shape.y + py,
                shape.x + ux * shape.length + px, shape.y + uy * shape.length + py,
                shape.x + ux * shape.length - px, shape.y + uy * shape.length - py,
                shape.x - px, shape.y - py,
            ]);
            break;
        }
        case "emanation": {
            const b = shape.base;
            const size = canvas.grid.size;
            g.drawRoundedRect(b.x - shape.radius, b.y - shape.radius, b.width * size + 2 * shape.radius, b.height * size + 2 * shape.radius, shape.radius);
            break;
        }
    }
    g.endFill();
}

/** Build the region shape for a mouse position (null = nothing to show yet) */
function shapeAt(spec, casterDoc, mouse, free) {
    const size = canvas.grid.size;
    const px = (feet) => (feet / (canvas.scene?.grid?.distance ?? 5)) * size;
    const radius = px(spec.distance);
    switch (spec.type) {
        case "cone":
        case "line": {
            if (!casterDoc) return null;
            const a = anchorFor(casterDoc, mouse, free);
            const rotation = (a.angle * 180) / Math.PI;
            return spec.type === "cone"
                ? { type: "cone", x: a.x, y: a.y, radius, angle: 90, rotation }
                : { type: "line", x: a.x, y: a.y, length: radius, width: px(spec.width ?? 5), rotation };
        }
        case "cube":
        case "square": {
            const tl = snapVertex({ x: mouse.x - radius / 2, y: mouse.y - radius / 2 });
            return { type: "rectangle", x: tl.x, y: tl.y, width: radius, height: radius, rotation: 0 };
        }
        case "emanation": {
            if (!casterDoc) return null;
            return { type: "emanation", radius, x: casterDoc.x, y: casterDoc.y, base: { type: "token", x: casterDoc.x, y: casterDoc.y, width: casterDoc.width ?? 1, height: casterDoc.height ?? 1, shape: casterDoc._source?.shape ?? casterDoc.shape ?? 0 } };
        }
        default: {
            const c = snapVertex(mouse);
            return { type: "circle", x: c.x, y: c.y, radius };
        }
    }
}

function snapVertex(p) {
    try {
        return canvas.grid.getSnappedPoint(p, { mode: CONST.GRID_SNAPPING_MODES.VERTEX });
    } catch {
        const size = canvas.grid.size;
        return { x: Math.round(p.x / size) * size, y: Math.round(p.y / size) * size };
    }
}

function shapeCenter(shape) {
    switch (shape.type) {
        case "rectangle":
            return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
        default:
            return { x: shape.x, y: shape.y };
    }
}

function tokensInShape(shape, exclude = null) {
    const size = canvas.grid.size;
    return (canvas.scene?.tokens ?? []).filter((tok) => {
        if (!tok.actor || tok.hidden || tok === exclude) return false;
        const c = tok.object?.center ?? { x: tok.x + ((tok.width ?? 1) * size) / 2, y: tok.y + ((tok.height ?? 1) * size) / 2 };
        return shapeContains(shape, c);
    });
}

/**
 * Let the user place an area: cones and lines swing around the caster (8 directions, hold Shift to aim freely),
 * bursts follow the cursor inside the range, emanations go straight on the caster. Creatures inside are highlighted.
 * Resolves to the shape, or null if cancelled.
 */
function placeAreaInteractively(spec, casterDoc, name) {
    if (!canvas?.ready || !globalThis.PIXI) return Promise.resolve(null);
    if (spec.type === "emanation") return Promise.resolve(shapeAt(spec, casterDoc, { x: 0, y: 0 }, false));
    ui.notifications?.info(t("Area.Place", { name }));
    const color = Number(String(game.user.color?.css ?? game.user.color ?? "#3388ff").replace("#", "0x")) || 0x3388ff;
    return new Promise((resolve) => {
        const layer = canvas.interface ?? canvas.stage;
        const g = new PIXI.Graphics();
        const marks = new PIXI.Graphics();
        const label = new PIXI.Text("", { fontSize: 22, fill: 0xffffff, stroke: 0x000000, strokeThickness: 4 });
        layer.addChild(g, marks, label);
        let shift = false;
        let current = null;
        let valid = true;
        const update = () => {
            const mouse = canvas.mousePosition ?? { x: 0, y: 0 };
            current = shapeAt(spec, casterDoc, mouse, shift);
            if (!current) return;
            valid = !spec.range || !casterDoc || ["cone", "line", "emanation"].includes(spec.type) || feetFromToken(casterDoc, shapeCenter(current)) <= spec.range;
            drawShape(g, current, { color, valid });
            marks.clear();
            const inside = tokensInShape(current, casterDoc);
            marks.lineStyle(4, 0xffcc00, 0.9);
            for (const tok of inside) {
                const c = tok.object?.center;
                if (c) marks.drawCircle(c.x, c.y, (canvas.grid.size * (tok.width ?? 1)) / 2);
            }
            label.text = valid ? t("Area.Count", { count: inside.length }) : t("Area.OutOfRange", { range: spec.range });
            label.position.set(mouse.x + 20, mouse.y + 20);
        };
        const finish = (value) => {
            canvas.stage.off("pointermove", update);
            canvas.stage.off("pointerdown", down);
            document.removeEventListener("keydown", keydown, true);
            document.removeEventListener("keyup", keyup, true);
            for (const obj of [g, marks, label]) {
                try {
                    obj.destroy();
                } catch {
                    /* ignore */
                }
            }
            resolve(value);
        };
        const down = (event) => {
            if (event?.button === 2) return finish(null);
            update();
            if (!current) return;
            if (!valid) {
                ui.notifications?.warn(t("Area.OutOfRange", { range: spec.range }));
                return;
            }
            finish(current);
        };
        const keydown = (event) => {
            if (event.key === "Escape") finish(null);
            if (event.key === "Shift") {
                shift = true;
                update();
            }
        };
        const keyup = (event) => {
            if (event.key === "Shift") {
                shift = false;
                update();
            }
        };
        canvas.stage.on("pointermove", update);
        canvas.stage.on("pointerdown", down);
        document.addEventListener("keydown", keydown, true);
        document.addEventListener("keyup", keyup, true);
        update();
    });
}

/** Create the region the way the system does, plus our bookkeeping */
async function createAreaRegion({ shape, spec, message, item, actor }) {
    const life = areaLifetime(item);
    const combat = game.combat?.started ? game.combat : null;
    const casterTurn = !!combat && combat.combatant?.actor?.id === actor?.id;
    const data = {
        name: item?.name ?? t("Area.Name"),
        shapes: [shape],
        color: game.user.color?.css ?? String(game.user.color ?? "#3388ff"),
        highlightMode: "coverage",
        displayMeasurements: true,
        visibility: CONST.REGION_VISIBILITY?.ALWAYS ?? 2,
        flags: {
            pf2e: { areaShape: spec.type, messageId: message?.id ?? null, origin: item?.getOriginData?.() ?? null },
            [TOOLBELT]: { targetHelper: { skip: true } },
            [MOD]: {
                placed: {
                    message: message?.id ?? null,
                    caster: actor?.uuid ?? null,
                    user: game.user.id,
                    mode: life.mode,
                    turnsLeft: life.mode === "timed" ? Math.max(1, life.turns - (casterTurn ? 0 : 1)) : 0,
                    sustainable: life.sustainable,
                    maxRound: combat && life.maxRounds ? combat.round + life.maxRounds : null,
                    damage: item?.type === "spell" ? Object.keys(item.system?.damage ?? {}).length > 0 : /@Damage\[/.test(rawDescription(item)),
                },
            },
        },
    };
    let region = null;
    try {
        [region] = await canvas.scene.createEmbeddedDocuments("Region", [data]);
    } catch (err) {
        log("Creating the area as the GM:", err?.message);
        const gm = game.users.activeGM;
        const id = gm ? await gm.query(Q_AREA, { action: "create", scene: canvas.scene.id, data }, { timeout: 30_000 }).catch(() => null) : null;
        region = id ? canvas.scene.regions.get(id) : null;
    }
    return region;
}

/** Record the creatures inside as the targets (ours, the user's and Target Helper's) */
async function targetCreaturesIn(shape, message, casterDoc) {
    let tokens = tokensInShape(shape, casterDoc);
    // An area that does nothing when it's placed (only to creatures that start a turn in it or enter it): no targets,
    // so no saves are asked now (Spell Automation's lasting areas)
    if (message?.flags?.[SPELL_MOD]?.noTargets) {
        if (message?.isAuthor || game.user.isGM) await message.update({ [`flags.${MOD}.awaitingArea`]: false }).catch(() => {});
        return [];
    }
    // Class Automation (Necromancer): the thrall the spell used is gone, and Bony Barrage's bone armor spares you and your allies
    const classFlags = message?.flags?.[CLASS_MOD] ?? {};
    const usedThrall = classFlags.thrallUse?.tokenUuid;
    if (usedThrall) tokens = tokens.filter((tok) => tok.uuid !== usedThrall);
    if (classFlags.spareAllies) {
        const caster = message.actor;
        tokens = tokens.filter((tok) => tok.actor && tok.actor !== caster && tok.actor.id !== caster?.id && isEnemyOfCaster(caster, tok.actor));
    }
    const uuids = tokens.map((tok) => tok.uuid);
    try {
        for (const tok of canvas.tokens?.placeables ?? []) if (tok.isTargeted) tok.setTarget(false, { releaseOthers: false, groupSelection: true });
        for (const tok of tokens) tok.object?.setTarget(true, { releaseOthers: false, groupSelection: true });
    } catch {
        /* targeting is a convenience */
    }
    if (!message?.isAuthor && !game.user.isGM) return tokens;
    // areaTargets: the placed area chose these, so the card stops following its author's targets
    const update = { [`flags.${MOD}.targets`]: uuids, [`flags.${MOD}.awaitingArea`]: false, [`flags.${MOD}.areaTargets`]: true };
    try {
        const api = game.modules.get(TOOLBELT)?.api?.targetHelper;
        if (targetHelperOn() && api?.setMessageFlagTargets) Object.assign(update, api.setMessageFlagTargets({}, uuids));
    } catch {
        /* Toolbelt's own targeting still works */
    }
    try {
        await message.update(update);
    } catch (err) {
        log("Could not record the area's creatures:", err?.message);
    }
    // Reyzor's Target Helper: its save rows follow the area too
    if (rthOn()) {
        try {
            Hooks.call("setTargetsToSaveMessage", message.id, tokens.map((tok) => tok.id));
        } catch (err) {
            log("Could not give the area's creatures to PF2e Target Helper:", err?.message);
        }
    }
    return tokens;
}

/** Which of the item's areas to place (waits for the option chosen on the card when the areas differ) */
async function chooseAreaSpec(message, item) {
    const specs = areaSpecs(item);
    if (!specs.length) return null;
    const distinct = new Set(specs.map((s) => `${s.type}:${s.distance}`));
    if (distinct.size === 1 || !specs.some((s) => s.variant)) return specs[0];
    const variantOf = () => message.flags?.["pf2e-nuroch-class-automation"]?.variant ?? null;
    let variant = variantOf();
    for (let i = 0; !variant && i < 120; i++) {
        await new Promise((r) => setTimeout(r, 500));
        variant = variantOf();
    }
    return specs.find((s) => s.variant === variant) ?? specs[0];
}

/** Author's client: place the area of a spell or action that was just used */
/** Will this client be asked to place the card's area as soon as it's posted? (decided before it's created) */
function willPlaceArea(message) {
    if (!setting("autoPlaceAreas") || !canvas?.ready) return false;
    if (message?.flags?.[MOD]?.lost) return false; // a failed flat check (stupefied, deafened, grabbed): the spell is lost
    const item = isSpellMessage(message) ? spellOf(message) : message.item;
    if (!item || !areaSpecs(item).length) return false;
    const actor = message.actor ?? item.actor;
    const casterDoc = message.token ?? actor?.getActiveTokens?.(true, true)?.[0] ?? null;
    return !(casterDoc && casterDoc.parent?.id !== canvas.scene?.id);
}

/** The area wasn't placed (cancelled, or it couldn't be): fall back to what this user has targeted */
async function releaseArea(message) {
    const live = game.messages.get(message.id) ?? message;
    if (!live.flags?.[MOD]?.awaitingArea) return;
    const targets = [...(game.user.targets ?? [])].map((t) => t.document?.uuid).filter(Boolean);
    const update = { [`flags.${MOD}.awaitingArea`]: false };
    if (targets.length) update[`flags.${MOD}.targets`] = targets;
    try {
        await live.update(update);
    } catch (err) {
        log("Could not release the card's area:", err?.message);
    }
}

/** Enemies only (for areas that spare the caster's side) */
function isEnemyOfCaster(caster, actor) {
    if (!caster || !actor) return true;
    if (typeof actor.isEnemyOf === "function") return actor.isEnemyOf(caster);
    return !!caster.alliance && !!actor.alliance && caster.alliance !== actor.alliance;
}

/**
 * Class Automation (Necromancer) can say the area comes from somewhere else: a thrall's space for grave spells, Reach
 * of the Dead and Beckoning Dirge. Returns a token-like origin, and the range for a burst measured from it.
 */
function areaOriginOf(message) {
    const use = message?.flags?.[CLASS_MOD]?.thrallUse;
    const o = use?.origin;
    if (!o || typeof o.x !== "number") return null;
    return { doc: { x: o.x, y: o.y, width: o.width ?? 1, height: o.height ?? 1, shape: o.shape ?? 0, _source: { shape: o.shape ?? 0 } }, burstRange: use.burstRange ?? null };
}

/** Class or Spell Automation asked to decide the area's shape first: wait for its answer (up to a minute) */
async function areaShapeFor(message) {
    const flags = () => (game.messages?.get?.(message.id) ?? message)?.flags ?? {};
    const from = flags()[CLASS_MOD]?.areaPending ? CLASS_MOD : flags()[SPELL_MOD]?.areaPending ? SPELL_MOD : null;
    if (!from) return null;
    const read = () => flags()[from] ?? {};
    for (let i = 0; i < 120 && !read().areaShape; i++) await new Promise((r) => setTimeout(r, 500));
    return read().areaShape ?? null;
}

async function placeAreaFor(message, { manual = false } = {}) {
    if (!manual && !setting("autoPlaceAreas")) return releaseArea(message);
    if (!manual && message?.flags?.[MOD]?.lost) return releaseArea(message);
    const item = isSpellMessage(message) ? spellOf(message) : message.item;
    if (!item || !canvas?.ready) return releaseArea(message);
    const actor = message.actor ?? item.actor;
    const casterDoc = message.token ?? actor?.getActiveTokens?.(true, true)?.[0] ?? null;
    if (casterDoc && casterDoc.parent?.id !== canvas.scene?.id) return releaseArea(message);
    const spec = await chooseAreaSpec(message, item);
    if (!spec) return releaseArea(message);
    if (!manual && (canvas.scene?.regions ?? []).some((r) => r.flags?.pf2e?.messageId === message.id)) return;
    // Class Automation can reshape it (a bard's Directed Audience: a cone) or move where it spreads from (In Tune)
    const shaped = await areaShapeFor(message);
    const reshaped = shaped?.type ? { ...spec, type: shaped.type, distance: Number(shaped.distance) || spec.distance } : spec;
    const shapedFrom = shaped?.from ? fromUuidQuiet(shaped.from) : null;
    const origin = shapedFrom ? { doc: shapedFrom, burstRange: null } : areaOriginOf(message);
    const fromDoc = origin?.doc ?? casterDoc;
    const placeSpec = origin && reshaped.type === "burst" && origin.burstRange !== null ? { ...reshaped, range: origin.burstRange } : reshaped;
    const shape = await placeAreaInteractively(placeSpec, fromDoc, item.name);
    if (!shape) return releaseArea(message);
    const region = await createAreaRegion({ shape, spec: reshaped, message, item, actor });
    if (region) await targetCreaturesIn(shape, message, origin ? null : casterDoc);
    else await releaseArea(message);
}

async function removeArea(region) {
    if (!region) return;
    try {
        await region.delete();
    } catch {
        const gm = game.users.activeGM;
        await gm?.query(Q_AREA, { action: "delete", scene: region.parent?.id, id: region.id }, { timeout: 30_000 }).catch(() => null);
    }
}

async function handleAreaQuery(data) {
    if (!isActiveGM()) return null;
    const scene = game.scenes.get(data.scene);
    if (!scene) return null;
    if (data.action === "create") {
        const [region] = await scene.createEmbeddedDocuments("Region", [data.data]);
        return region?.id ?? null;
    }
    if (data.action === "delete") {
        await scene.regions.get(data.id)?.delete();
        return true;
    }
    if (data.action === "sustain") {
        const region = scene.regions.get(data.id);
        if (region) await sustainArea(region);
        return true;
    }
    return null;
}

function areasOf(message) {
    return (canvas?.scene?.regions ?? []).filter((r) => r.flags?.pf2e?.messageId === message.id && r.flags?.[MOD]?.placed);
}

async function sustainArea(region) {
    const placed = region.flags?.[MOD]?.placed;
    if (!placed?.sustainable) return;
    const combat = game.combat?.started ? game.combat : null;
    const actorId = placed.caster ? fromUuidSync(placed.caster)?.id : null;
    const casterTurn = !!combat && combat.combatant?.actor?.id === actorId;
    if (!isActiveGM()) {
        await game.users.activeGM?.query(Q_AREA, { action: "sustain", scene: region.parent?.id, id: region.id }, { timeout: 30_000 }).catch(() => null);
        return;
    }
    await region.update({ [`flags.${MOD}.placed.turnsLeft`]: casterTurn ? 2 : 1 });
    // Spell Automation deals a spell's "when you Sustain" damage
    Hooks.callAll("ngaAreaSustained", region, placed.message ? game.messages.get(placed.message) : null);
}

/** GM: end of a creature's turn — its instant areas go, its timed areas count down */
async function onEndTurnAreas(combatant) {
    if (!isActiveGM() || !setting("cleanupAreas")) return;
    const actor = combatant?.actor;
    if (!actor) return;
    const round = game.combat?.round ?? 0;
    const scenes = game.scenes?.contents ?? (canvas?.scene ? [canvas.scene] : []);
    for (const scene of scenes) {
        for (const region of [...(scene.regions ?? [])]) {
            const placed = region.flags?.[MOD]?.placed;
            if (!placed || placed.caster !== actor.uuid) continue;
            if (placed.mode === "instant") {
                await region.delete().catch(() => {});
                continue;
            }
            const left = (placed.turnsLeft ?? 1) - 1;
            if (left <= 0 || (placed.maxRound && round >= placed.maxRound)) await region.delete().catch(() => {});
            else await region.update({ [`flags.${MOD}.placed.turnsLeft`]: left }).catch(() => {});
        }
    }
}

/** GM: an instant area is resolved once every creature inside has its save, and the damage (if any) was rolled */
async function checkInstantResolved(message) {
    if (!isActiveGM() || !setting("cleanupAreas")) return;
    const group = isSpellMessage(message) ? groupOf(message) : message;
    const uuid = originOf(group)?.uuid ?? group.item?.uuid;
    if (!uuid) return;
    const regions = (canvas?.scene?.regions ?? []).filter((r) => {
        const placed = r.flags?.[MOD]?.placed;
        if (placed?.mode !== "instant") return false;
        const card = game.messages.get(placed.message);
        return card && (originOf(card)?.uuid ?? card.item?.uuid) === uuid;
    });
    for (const region of regions) {
        const placed = region.flags[MOD].placed;
        const card = game.messages.get(placed.message);
        const request = saveRequestOf(card);
        const saveItem = request?.item ?? card?.item ?? null;
        // creatures the save doesn't apply to (immune, a mindless creature against a mental effect…) never roll it
        const targets = resolveTokens(card?.flags?.[MOD]?.targets ?? card?.flags?.[SPELL_MOD]?.targets ?? card?.flags?.[CLASS_MOD]?.areaTargets ?? toolbeltData(card)?.targets ?? [])
            .filter((tok) => !exemptFromSave(saveItem, tok.actor));
        if (!targets.length) continue;
        const list = game.messages.contents;
        const start = list.indexOf(card);
        const after = list.slice(start);
        const sameItem = (m) => (originOf(m)?.uuid ?? m.item?.uuid) === uuid;
        // its damage was applied from a row: it's done with this area whatever happened to its save
        const damaged = (tok) => after.some((m) => sameItem(m) && ctxOf(m)?.type === "damage-roll" && !!m.flags?.[MOD]?.applied?.[tok.id]);
        const saved = (tok) =>
            after.some((m) => sameItem(m) && ctxOf(m)?.type === "saving-throw" && (tokenOfSaveMessage(m)?.id === tok.id)) ||
            Object.values(toolbeltData(card)?.saveVariants ?? {}).some((v) => v?.saves?.[tok.id]) ||
            !!storedSaves(card)[tok.id]?.success;
        const needsSave = !!request;
        if (needsSave && !targets.every((tok) => saved(tok) || damaged(tok))) continue;
        if (placed.damage && !after.some((m) => sameItem(m) && ctxOf(m)?.type === "damage-roll")) continue;
        // give the automation a moment to finish applying, then tidy up
        setTimeout(() => region.delete().catch(() => {}), 4000);
    }
}

/** Buttons on the card: place the area again, Sustain it, remove it */
/* -------------------------------------------- */
/*  Hero Points and the GM's adjustments         */
/* -------------------------------------------- */

const CHECK_TYPES = ["attack-roll", "saving-throw", "skill-check", "perception-check", "check", "flat-check", "counteract-check"];

/** Hero Points of whoever would spend them (a familiar's master) */
/** The point a reroll spends: Mythic Points when the mythic rules are on and the creature has some, else Hero Points */
function heroPointsOf(actor) {
    const who = actor?.isOfType?.("familiar") ? actor.master : actor;
    let mythicOn = false;
    try {
        const mode = game.settings.get("pf2e", "mythic");
        mythicOn = !!mode && mode !== "disabled";
    } catch {
        mythicOn = false;
    }
    if (mythicOn) {
        const mythic = Number(who?.getResource?.("mythic-points")?.value ?? who?.system?.resources?.mythicPoints?.value) || 0;
        if (mythic > 0) return { actor: who, value: mythic, key: "mythic-points", mythic: true };
    }
    const resource = who?.getResource?.("hero-points");
    return { actor: who, value: Number(resource?.value ?? who?.system?.resources?.heroPoints?.value) || 0, key: "hero-points", mythic: false };
}

async function spendHeroPoint(actor) {
    const { actor: who, value, key } = heroPointsOf(actor);
    if (!who || value <= 0) return false;
    if (typeof who.updateResource === "function") await who.updateResource(key, value - 1);
    else await who.update({ [key === "mythic-points" ? "system.resources.mythicPoints.value" : "system.resources.heroPoints.value"]: value - 1 });
    return true;
}

function degreeFromTotal(total, dc, die) {
    let degree = total >= dc + 10 ? 3 : total >= dc ? 2 : total <= dc - 10 ? 0 : 1;
    if (die === 20) degree = Math.min(3, degree + 1);
    else if (die === 1) degree = Math.max(0, degree - 1);
    return degree;
}

/** GM: ask how to adjust a result. Resolves to { delta, degree } (degree null = work it out from the total) */
async function askAdjustment({ title, outcome, total, dc }) {
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return null;
    const options = [`<option value="">${t("Adjust.FromTotal")}</option>`, ...DEGREES.map((d) => `<option value="${d}">${esc(degreeLabel(d))}</option>`)].join("");
    const content = `<p>${t("Adjust.Current", { result: esc(degreeLabel(outcome)), total: total ?? "?", dc: typeof dc === "number" ? dc : "?" })}</p>
        <div class="form-group"><label>${t("Adjust.Delta")}</label><input type="number" name="delta" value="0" step="1"></div>
        <div class="form-group"><label>${t("Adjust.Result")}</label><select name="degree">${options}</select></div>`;
    return DialogV2.wait({
        window: { title, icon: "fa-solid fa-scale-balanced" },
        content,
        buttons: [
            {
                action: "ok", label: t("Adjust.Apply"), icon: "fa-solid fa-check", default: true,
                callback: (_e, button) => ({ delta: Number(button.form?.elements?.delta?.value) || 0, degree: button.form?.elements?.degree?.value || null }),
            },
            { action: "cancel", label: t("Adjust.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
}

/** The adjusted result: an explicit choice wins, otherwise the total against the DC */
function adjustedResult({ outcome, total, dc, die }, { delta = 0, degree = null }) {
    const newTotal = typeof total === "number" ? total + delta : total;
    let index = DEGREES.indexOf(outcome);
    if (degree && DEGREES.includes(degree)) index = DEGREES.indexOf(degree);
    else if (delta && typeof dc === "number" && typeof newTotal === "number") index = degreeFromTotal(newTotal, dc, die);
    return { total: newTotal, outcome: DEGREES[index] ?? outcome };
}

/** GM: change a check card's result (a forgotten bonus, a ruling) */
async function adjustCheckMessage(message, choice) {
    if (!game.user.isGM || !choice) return false;
    const ctx = ctxOf(message);
    const roll = message.rolls?.[0];
    if (!roll || !ctx) return false;
    const die = (roll.dice ?? []).find((d) => d.faces === 20)?.total ?? null;
    const result = adjustedResult({ outcome: ctx.outcome, total: roll.total, dc: ctx.dc?.value, die }, choice);
    const rolls = message.rolls.map((r, i) => {
        const json = r.toJSON();
        if (i === 0) {
            json.options = { ...(json.options ?? {}), degreeOfSuccess: DEGREES.indexOf(result.outcome) };
            if (typeof result.total === "number") json.total = result.total;
        }
        return json;
    });
    const what = [choice.delta ? `${choice.delta > 0 ? "+" : ""}${choice.delta}` : null, degreeLabel(result.outcome)].filter(Boolean).join(", ");
    await message.update({
        rolls,
        "flags.pf2e.context.outcome": result.outcome,
        flavor: `${message.flavor ?? ""}<div class="psaa-adjusted"><i class="fa-solid fa-scale-balanced"></i> ${esc(t("Adjust.Note", { what }))}</div>`,
    });
    return true;
}

/** Hero Point and Adjust buttons on check cards */
function renderRollTools(message, html) {
    if (!setting("rollTools")) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const ctx = ctxOf(message);
    if (!root || !CHECK_TYPES.includes(ctx?.type) || !message.rolls?.[0]) return;
    const buttons = [];
    const points = heroPointsOf(message.actor);
    if (message.isRerollable && points.value > 0) {
        buttons.push(`<button type="button" data-psaa-tool="hero" data-tooltip="${esc(t(points.mythic ? "Hero.MythicTooltip" : "Hero.Tooltip"))}"><i class="fa-solid fa-circle-h"></i> ${esc(t(points.mythic ? "Hero.MythicButton" : "Hero.Button"))}</button>`);
    }
    if (game.user.isGM) buttons.push(`<button type="button" data-psaa-tool="adjust" data-tooltip="${esc(t("Adjust.Tooltip"))}"><i class="fa-solid fa-scale-balanced"></i> ${esc(t("Adjust.Button"))}</button>`);
    if (!buttons.length) return;
    const bar = document.createElement("div");
    bar.className = "psaa-roll-tools";
    bar.innerHTML = buttons.join("");
    bar.querySelector('[data-psaa-tool="hero"]')?.addEventListener("click", (event) => {
        event.preventDefault();
        game.pf2e?.Check?.rerollFromMessage?.(message, { resource: heroPointsOf(message.actor).key, keep: "new" });
    });
    bar.querySelector('[data-psaa-tool="adjust"]')?.addEventListener("click", async (event) => {
        event.preventDefault();
        const roll = message.rolls[0];
        const choice = await askAdjustment({ title: t("Adjust.Title", { name: message.actor?.name ?? "" }), outcome: ctx.outcome, total: roll.total, dc: ctx.dc?.value });
        if (choice) await adjustCheckMessage(message, choice);
    });
    (root.querySelector(".message-content") ?? root).append(bar);
}

/** A line of the Saves list: reroll with a Hero Point (its owner) */
async function rerollStoredSave(message, tokenUuid, extra = null) {
    const token = await fromUuid(tokenUuid);
    const entry = storedSaves(message)[token?.id];
    const data = extra ? entry?.extra?.[extra] : entry;
    if (!token?.actor || !data?.success || data.rerolled) return false;
    const points = heroPointsOf(token.actor);
    if (points.value <= 0) {
        ui.notifications?.warn(t("Hero.None", { name: token.actor.name }));
        return false;
    }
    const statistic = extra ?? data.statistic;
    const dc = data.dc;
    const request = saveRequestsOf(message).find((r) => r.statistic === statistic);
    const again = await rollSaveQuietly({ token, statistic, dc, item: request?.item ?? message.item ?? null, origin: message.actor ?? null, secret: !!data.private, skipDialog: true });
    if (!again) return false;
    await spendHeroPoint(token.actor);
    const first = { value: data.value, die: data.die, success: data.success };
    await writeTargetHelperSave(message, null, token.id, { ...again, dc, token: token.uuid, rerolled: points.key, previous: data.success, first }, extra, { replace: true });
    return true;
}

/** A line of the Saves list: the GM adjusts it */
async function adjustStoredSave(message, tokenUuid, extra = null) {
    if (!game.user.isGM) return false;
    const token = await fromUuid(tokenUuid);
    const entry = storedSaves(message)[token?.id];
    const data = extra ? entry?.extra?.[extra] : entry;
    if (!data?.success) return false;
    const choice = await askAdjustment({ title: t("Adjust.Title", { name: token.name }), outcome: data.success, total: data.value, dc: data.dc });
    if (!choice) return false;
    const result = adjustedResult({ outcome: data.success, total: data.value, dc: data.dc, die: data.die }, choice);
    const adjustedFrom = data.adjustedFrom ?? { value: data.value, success: data.success };
    await writeTargetHelperSave(message, null, token.id, { ...data, value: result.total, success: result.outcome, adjusted: true, adjustedFrom }, extra, { replace: true });
    return true;
}

/**
 * The breakdown of a roll, for a hover: the d20, each modifier that applied, the total, and what changed it
 * (a Hero Point reroll, the GM's adjustment). The DC only when it's shown.
 */
function breakdownHtml(d, { title = "", showDc = false } = {}) {
    const sign = (n) => (n >= 0 ? `+${n}` : `−${Math.abs(n)}`);
    const line = (a, b) => `<div class="nga-tip-line"><span>${esc(a)}</span><span>${esc(b)}</span></div>`;
    const out = [`<div class="nga-tip">`, title ? `<div class="nga-tip-title">${esc(title)}</div>` : ""];
    if (d.die !== null && d.die !== undefined && Number.isFinite(Number(d.die))) out.push(line("d20", `${d.die}${d.die === 20 || d.die === 1 ? ` (${t("Saves.Natural")})` : ""}`));
    for (const m of d.modifiers ?? []) {
        if (m?.enabled === false || m?.ignored || m?.excluded) continue;
        const value = Number(m.modifier ?? m.value);
        if (!Number.isFinite(value)) continue;
        const kind = m.type && m.type !== "untyped" && !["ability", "proficiency"].includes(m.type) ? ` (${m.type})` : "";
        out.push(line(`${m.label ?? m.slug ?? ""}${kind}`, sign(value)));
    }
    const total = Number(d.adjustedFrom?.value ?? d.value);
    out.push(`<div class="nga-tip-line nga-tip-total"><span>${esc(t("Saves.Total"))}</span><span>${Number.isFinite(total) ? total : "?"}</span></div>`);
    const dc = Number(d.dc);
    if (showDc && Number.isFinite(dc) && d.dc !== null && d.dc !== undefined) {
        const by = Math.abs(total - dc);
        const outcome = d.adjustedFrom?.success ?? d.success;
        out.push(`<div class="nga-tip-extra">${esc(t("Saves.AgainstDc", { dc, result: degreeLabel(outcome), by }))}</div>`);
    }
    if (d.first) out.push(`<div class="nga-tip-extra">${esc(t("Saves.FirstRoll", { total: d.first.value, result: degreeLabel(d.first.success) }))}</div>`);
    if (d.adjusted && d.adjustedFrom) {
        const moved = Number(d.value) !== Number(d.adjustedFrom.value) ? ` (${t("Saves.Total").toLowerCase()} ${d.value})` : "";
        out.push(`<div class="nga-tip-extra">${esc(t("Saves.AdjustedFrom", { from: degreeLabel(d.adjustedFrom.success), to: degreeLabel(d.success) }) + moved)}</div>`);
    }
    out.push(`</div>`);
    return out.join("");
}

/** The card's own Saves list: a line per creature, its result, and buttons for any other save the card asks for */
function renderStoredSaves(message, html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root) return;
    // Only on the card that asks for the saves (the spell or ability card, a secret action's stand-in, a GM save card):
    // never again on its damage card, save cards or attack rolls
    const asks = isUseMessage(message) || !!message.flags?.[MOD]?.proxyOf || (Array.isArray(message.flags?.[MOD]?.saveRequests) && !(message.rolls?.length > 0));
    if (!asks) return;
    const saves = storedSaves(message);
    const requests = setting("hideSaveCards") ? saveRequestsOf(message) : [];
    const primary = requests[0] ?? null;
    // Saves Target Helper shows in its own section are left to it
    const extras = requests.slice(1).filter((r) => SAVE_STATS.includes(r.statistic) && !thVariantFor(message, r.statistic));
    const saveItem = primary?.item ?? spellOf(message) ?? message.item;
    const targets = targetsFor(message, message).filter((tok) => !exemptFromSave(saveItem, tok.actor));
    const hasPrimary = Object.values(saves).some((d) => d?.success);
    if (!hasPrimary && !(extras.length && targets.length)) return;
    const showPrimary = hasPrimary || (primary && !thVariantFor(message, primary.statistic));
    const scene = game.scenes?.get?.(message.speaker?.scene) ?? canvas?.scene;
    const tokenOf = (id, data) => fromUuidQuiet(data?.token) ?? targets.find((t) => t.id === id) ?? scene?.tokens?.get?.(id) ?? null;
    const statLabel = (stat) => game.i18n.localize(CONFIG.PF2E?.saves?.[stat] ?? stat ?? "");
    const showDc = game.user.isGM || setting("showDcToPlayers") === true;
    const secretFor = (d) => d.private && !game.user.isGM;
    // a secret save's result (not its numbers) shows to players, unless PF2e's own setting hides check outcomes
    const outcomeShown = setting("secretSaveOutcomes") !== false && (game.pf2e?.settings?.metagame?.results ?? true) !== false;
    const secretTag = (d) => (outcomeShown ? `${chipHtml(d)} <span class="nga-save-quiet">${esc(t("Saves.SecretShort"))}</span>` : `<span class="nga-save-quiet">${esc(t("Saves.Secret"))}</span>`);
    // A result: its degree as a tag and its total, with the roll's breakdown on hover
    const chipHtml = (d) => `<span class="nga-chip nga-chip-${esc(d.success)}">${esc(degreeLabel(d.success))}</span>`;
    const totalHtml = (d, stat) => {
        const title = `${statLabel(stat ?? d.statistic)}${d.rerolled ? ` (${t("Saves.Rerolled")})` : d.private ? ` (${t("Saves.SecretShort")})` : ""}`;
        const tip = breakdownHtml(d, { title, showDc });
        return `<span class="nga-total" tabindex="0" data-tooltip-html="${esc(tip)}" data-tooltip-direction="LEFT">${Number(d.value) || 0}</span>`;
    };
    const noteOf = (d) => {
        const parts = [];
        if (d.rerolled) parts.push(t(d.rerolled === "mythic-points" ? "Hero.MythicRerolled" : "Hero.Rerolled"));
        if (d.adjusted) parts.push(d.adjustedFrom ? t("Saves.AdjustedFrom", { from: degreeLabel(d.adjustedFrom.success), to: degreeLabel(d.success) }) : t("Adjust.Adjusted"));
        if (d.lucky) parts.push(t("Lucky.Action"));
        if (d.die === 20) parts.push(t("Saves.Nat20"));
        else if (d.die === 1) parts.push(t("Saves.Nat1"));
        return parts;
    };
    // Hero Point (the creature's owner, once) and Adjust (GM) for one result, as labelled buttons
    const tools = (token, d, extra = "", stat = null) => {
        if (!token || !d?.success || !setting("rollTools")) return [];
        const out = [];
        const what = extra ? ` (${statLabel(stat)})` : "";
        const points = heroPointsOf(token.actor);
        if (!d.rerolled && !secretFor(d) && token.actor?.isOwner && points.value > 0) {
            out.push(`<button type="button" class="nga-save-button" data-psaa-reroll data-token="${esc(token.uuid)}" data-extra="${esc(extra)}">${esc(t(points.mythic ? "Saves.MythicButton" : "Saves.HeroButton"))}${esc(what)}</button>`);
        }
        if (game.user.isGM) out.push(`<button type="button" class="nga-save-button" data-psaa-adjust data-token="${esc(token.uuid)}" data-extra="${esc(extra)}">${esc(t("Saves.AdjustButton"))}${esc(what)}</button>`);
        return out;
    };
    const avatar = (token) => {
        const src = token?.texture?.src ?? token?.actor?.img ?? "";
        const letter = esc(String(token?.name ?? "?").trim().charAt(0).toUpperCase());
        return src ? `<img class="nga-save-avatar" src="${esc(src)}" alt="">` : `<span class="nga-save-avatar" aria-hidden="true">${letter}</span>`;
    };
    const ids = [...new Set([...Object.keys(saves), ...targets.map((t) => t.id)])];
    const rows = [];
    const waiting = [];
    let headerDc = null;
    for (const id of ids) {
        const d = saves[id] ?? {};
        const token = tokenOf(id, d);
        if (!token && !d.success) continue;
        const canRoll = game.user.isGM || !!token?.actor?.isOwner;
        // The row: picture, name with its result tag under it, the total on the right
        let tag = "";
        let total = "";
        const subs = [];
        const buttons = [];
        const notes = [];
        if (showPrimary) {
            if (d.success && secretFor(d)) tag = secretTag(d);
            else if (d.success) {
                tag = chipHtml(d);
                total = totalHtml(d);
                buttons.push(...tools(token, d));
                notes.push(...noteOf(d));
                headerDc ??= d.dc ?? null;
            } else {
                tag = `<span class="nga-save-quiet nga-save-wait">${esc(t("Saves.WaitingFor", { name: token?.name ?? "?" }))}</span>`;
                if (game.user.isGM && token && primary && SAVE_STATS.includes(primary.statistic)) {
                    waiting.push({ token, npc: !isPlayerCreature(token.actor) });
                    buttons.push(`<button type="button" class="nga-save-button" data-nga-gmroll data-token="${esc(token.uuid)}" data-tooltip="${esc(t("Saves.GmRollHint"))}">${esc(t("Saves.GmRoll"))}</button>`);
                }
            }
        }
        // A second save the card asks for: a line of its own under the row
        for (const r of extras) {
            const e = d.extra?.[r.statistic];
            const stat = `<span class="nga-save-stat">${esc(statLabel(r.statistic))}</span>`;
            if (e?.success && secretFor(e)) subs.push(`${stat}${secretTag(e)}`);
            else if (e?.success) {
                subs.push(`${stat}${chipHtml(e)}${totalHtml(e, r.statistic)}`);
                buttons.push(...tools(token, e, r.statistic, r.statistic));
            } else if (canRoll && token) buttons.push(`<button type="button" class="nga-save-button psaa-save-extra" data-token="${esc(token.uuid)}" data-statistic="${esc(r.statistic)}" data-dc="${r.dc}">${esc(t("Saves.RollExtra", { save: statLabel(r.statistic) }))}</button>`);
        }
        rows.push(`<li class="nga-save-row" data-token="${esc(token?.uuid ?? "")}">
<div class="nga-save-line">${avatar(token)}<div class="nga-save-who"><strong class="nga-save-name">${esc(token?.name ?? "?")}${token ? ` <i class="fa-solid fa-signal-stream nga-ping-row" data-tooltip="${esc(t("Saves.Ping"))}"></i>` : ""}</strong>${tag ? `<div class="nga-save-tag">${tag}</div>` : ""}</div>${total ? `<div class="nga-save-total">${total}</div>` : ""}</div>
${subs.map((x) => `<div class="nga-save-sub">${x}</div>`).join("")}
${notes.length ? `<div class="nga-save-note">${esc(notes.join(" · "))}</div>` : ""}
${buttons.length ? `<div class="nga-save-buttons">${buttons.join("")}</div>` : ""}
</li>`);
    }
    if (!rows.length) return;
    const section = document.createElement("section");
    section.className = "psaa-saves nga-saves";
    const note = extras.length ? `<p class="nga-saves-extra-note">${esc(t("Saves.ExtraNote"))}</p>` : "";
    const stat = primary?.statistic ?? Object.values(saves).find((d) => d?.statistic)?.statistic ?? null;
    const dc = primary?.dc ?? headerDc;
    const sub = [stat ? statLabel(stat) : null, showDc && Number.isFinite(Number(dc)) && dc !== null ? `DC ${dc}` : null].filter(Boolean).join(" · ");
    const rollAll = waiting.length > 1 ? `<button type="button" class="nga-save-head-btn" data-nga-rollall="all">${esc(t("Saves.RollAll"))}</button>` : "";
    const rollNpcs = waiting.filter((w) => w.npc).length > 1 && waiting.some((w) => !w.npc) ? `<button type="button" class="nga-save-head-btn" data-nga-rollall="npc">${esc(t("Saves.RollNpcs"))}</button>` : "";
    section.innerHTML = `<header class="nga-saves-head"><h3>${esc(t("Saves.Title"))}</h3><span class="nga-saves-meta">${esc(sub)}</span>${rollAll || rollNpcs ? `<span class="nga-head-tools">${rollAll}${rollNpcs}</span>` : ""}</header><ul class="nga-saves-list">${rows.join("")}</ul>${note}`;
    for (const button of section.querySelectorAll("[data-nga-gmroll]")) {
        button.addEventListener("click", (event) => {
            event.preventDefault();
            button.disabled = true;
            gmRollSave(message, button.dataset.token).catch((err) => warn("Save", err)).finally(() => (button.disabled = false));
        });
    }
    for (const button of section.querySelectorAll("[data-nga-rollall]")) {
        button.addEventListener("click", async (event) => {
            event.preventDefault();
            button.disabled = true;
            const only = button.dataset.ngaRollall === "npc";
            for (const w of waiting) if (!only || w.npc) await gmRollSave(message, w.token.uuid).catch((err) => warn("Save", err));
        });
    }
    rowListeners(section, message, ".nga-save-row");
    for (const link of section.querySelectorAll("[data-psaa-reroll], [data-psaa-adjust]")) {
        link.addEventListener("click", (event) => {
            event.preventDefault();
            const extra = link.dataset.extra || null;
            const run = link.hasAttribute("data-psaa-reroll") ? rerollStoredSave : adjustStoredSave;
            run(message, link.dataset.token, extra).catch((err) => warn("Save", err));
        });
    }
    for (const button of section.querySelectorAll("button.psaa-save-extra")) {
        button.addEventListener("click", (event) => {
            event.preventDefault();
            button.disabled = true;
            rollExtraSave(message, button.dataset.token, button.dataset.statistic, Number(button.dataset.dc))
                .catch((err) => warn("Save", err))
                .finally(() => (button.disabled = false));
        });
    }
    (root.querySelector(".message-content") ?? root).append(section);
}

/** GM: roll a waiting creature's save from the card (a player's too: the GM rolls it for them) */
async function gmRollSave(message, tokenUuid) {
    const token = await fromUuid(tokenUuid);
    const primary = saveRequestsOf(message)[0];
    if (!game.user.isGM || !token?.actor || !primary || storedSaves(message)[token.id]) return false;
    const npc = !isPlayerCreature(token.actor);
    const save = await rollSaveQuietly({ token, statistic: primary.statistic, dc: primary.dc, item: primary.item ?? spellOf(message) ?? message.item ?? null, origin: message.actor ?? null, secret: npc && setting("privateNpcSaves"), skipDialog: true });
    if (!save) return false;
    await writeTargetHelperSave(message, null, token.id, { ...save, dc: primary.dc, token: token.uuid });
    if (!npc) await postPlayerSaveCard(token, save, primary.dc);
    return true;
}

/** "Players' saves also post a card": a plain card with the roll (it isn't read as a save, so nothing applies twice) */
async function postPlayerSaveCard(token, save, dc) {
    if (!setting("playerSaveCards") || !save?.roll) return;
    try {
        const roll = Roll.fromData(JSON.parse(save.roll));
        const label = game.i18n.localize(CONFIG.PF2E?.saves?.[save.statistic] ?? save.statistic);
        const showDc = setting("showDcToPlayers") ? ` (DC ${dc})` : "";
        await roll.toMessage({ speaker: ChatMessage.getSpeaker({ token }), flavor: `<strong>${esc(t("Saves.CardFlavor", { save: label }))}${esc(showDc)}</strong> ${esc(degreeLabel(save.success))}`, flags: { [MOD]: { display: true } } });
    } catch (err) {
        log("Could not post the save card:", err?.message);
    }
}

/** Rows of a list on a card: hover shows the token, the signal icon pings it, Shift+double-click takes it off (GM, author) */
function rowListeners(section, message, selector) {
    for (const row of section.querySelectorAll(selector)) {
        const token = () => fromUuidQuiet(row.dataset.token);
        row.addEventListener("mouseenter", () => {
            const obj = token()?.object;
            if (!obj?.isVisible || obj.controlled) return;
            try {
                obj.emitHoverIn ? obj.emitHoverIn(new PointerEvent("pointerenter")) : obj._onHoverIn?.(new PointerEvent("pointerenter"), { hoverOutOthers: false });
            } catch {
                /* the canvas isn't ready */
            }
        });
        row.addEventListener("mouseleave", () => {
            const obj = token()?.object;
            try {
                obj?.emitHoverOut ? obj.emitHoverOut(new PointerEvent("pointerleave")) : obj?._onHoverOut?.(new PointerEvent("pointerleave"));
            } catch {
                /* the canvas isn't ready */
            }
        });
        row.querySelector(".nga-ping-row")?.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            const obj = token()?.object;
            if (obj && canvas?.ready) canvas.ping(obj.center);
        });
        row.addEventListener("dblclick", (event) => {
            if (!event.shiftKey || !(game.user.isGM || message.isAuthor)) return;
            event.preventDefault();
            event.stopPropagation();
            const uuid = row.dataset.token;
            if (uuid) globalThis.NurochEngine?.removeTarget?.(message, uuid);
        });
    }
}

/** Roll one of a card's other saves for a creature, onto the card */
async function rollExtraSave(message, tokenUuid, statistic, dc) {
    const token = await fromUuid(tokenUuid);
    if (!token?.actor || !Number.isFinite(dc)) return;
    const request = saveRequestsOf(message).find((r) => r.statistic === statistic);
    const npc = !isPlayerCreature(token.actor);
    const save = await rollSaveQuietly({
        token, statistic, dc, item: request?.item ?? message.item ?? null, origin: message.actor ?? null,
        secret: npc && setting("privateNpcSaves"), skipDialog: npc && game.user.isGM,
    });
    if (save) await writeTargetHelperSave(message, null, token.id, { ...save, dc, token: token.uuid }, statistic);
}

function onRenderChatMessageAreas(message, html) {
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root || !canvas?.ready) return;
    const item = isSpellMessage(message) ? spellOf(message) : message.item;
    if (!isUseMessage(message) || !item) return;
    const canAct = message.isAuthor || game.user.isGM || message.actor?.isOwner;
    if (!canAct) return;
    const regions = areasOf(message);
    const specs = areaSpecs(item);
    if (!specs.length && !regions.length) return;
    const bar = document.createElement("div");
    bar.className = "psaa-area-buttons";
    const add = (action, icon, label) => {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.psaaArea = action;
        b.innerHTML = `<i class="fa-solid ${icon}"></i> ${esc(label)}`;
        bar.append(b);
    };
    if (specs.length) add("place", "fa-bullseye", regions.length ? t("Area.PlaceAgain") : t("Area.PlaceButton"));
    if (regions.some((r) => r.flags[MOD].placed.sustainable)) add("sustain", "fa-hourglass-half", t("Area.Sustain"));
    if (regions.length) add("remove", "fa-trash", t("Area.Remove"));
    bar.addEventListener("click", async (event) => {
        const button = event.target.closest("[data-psaa-area]");
        if (!button) return;
        event.preventDefault();
        const action = button.dataset.psaaArea;
        if (action === "place") await placeAreaFor(message, { manual: true });
        else if (action === "remove") for (const r of areasOf(message)) await removeArea(r);
        else if (action === "sustain") for (const r of areasOf(message)) await sustainArea(r);
    });
    (root.querySelector(".message-content") ?? root).append(bar);
}

function rerenderCardOf(region) {
    const id = region?.flags?.pf2e?.messageId;
    const message = id ? game.messages.get(id) : null;
    if (!message) return;
    try {
        ui.chat?.updateMessage?.(message);
    } catch {
        /* the buttons update on the next render */
    }
}

/** The use card a roll belongs to, for actions too (spells use groupOf) */
function groupOfAny(message) {
    const uuid = originOf(message)?.uuid;
    if (!uuid) return null;
    const list = game.messages.contents;
    for (let i = list.indexOf(message); i >= 0 && i >= list.length - 200; i--) {
        const m = list[i];
        if (m && isUseMessage(m) && (originOf(m)?.uuid ?? m.item?.uuid) === uuid) return m;
    }
    return null;
}

/** Keybinding: remove the last area this user placed */
async function removeLastArea() {
    const mine = (canvas?.scene?.regions ?? []).filter((r) => r.flags?.[MOD]?.placed?.user === game.user.id);
    const last = mine.at(-1);
    if (last) await removeArea(last);
    return true;
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

const on = () => setting("enabled") !== false;

function onPreCreateChatMessage(message, _data, _options, userId) {
    const ctx = ctxOf(message);
    const useCard = USE_ITEM_TYPES.includes(message.item?.type) && !(message.rolls?.length > 0) && (!ctx || ctx.type === "self-effect") && isItemCardHtml(message);
    if (userId !== game.user.id || !on() || !(isSpellMessage(message) || useCard)) return;
    if (willPlaceArea(message) && !ownOff(message)) {
        // The area decides who's affected: don't use whatever was targeted before, and hold saves until it's placed
        message.updateSource({ [`flags.${MOD}.awaitingArea`]: true });
    } else {
        const targets = [...(game.user.targets ?? [])].map((t) => t.document?.uuid).filter(Boolean);
        if (targets.length) message.updateSource({ [`flags.${MOD}.targets`]: targets });
    }
    // Remember what saves the card asks for while the item still exists (a consumable is gone once used)
    if (useCard) {
        const requests = saveRequestsOf(message).map(({ item, ...r }) => ({ ...r, itemUuid: item?.uuid ?? null, itemName: item?.name ?? null }));
        if (requests.length) message.updateSource({ [`flags.${MOD}.saveRequests`]: requests });
    }
}

/** The GM's per-character panel switched General Automation off for whoever posted this */
const ownOff = (message) => globalThis.NurochAutomation?.on?.(message?.actor, "general") === false;

async function onCreateChatMessage(message, _options, userId) {
    if (!on()) return;
    // Switched off for this character: their own card keeps its buttons, but nothing is placed, prompted or rolled for
    // it. Their saves against someone else's effect still count.
    const off = ownOff(message) && ctxOf(message)?.type !== "saving-throw";
    if (isActiveGM() && !off && !isOwnDisplay(message)) promptPlayerSaves(message).catch((err) => warn("Save prompt", err));
    if (userId === game.user.id && !off && isUseMessage(message) && !isOwnDisplay(message)) {
        placeAreaFor(message).catch((err) => warn("Area", err));
    }
    if (isActiveGM() && ["saving-throw", "damage-roll"].includes(ctxOf(message)?.type)) {
        const group = isSpellMessage(message) ? message : groupOfAny(message);
        if (group) checkInstantResolved(group).catch((err) => warn("Areas", err));
    }
    if (isActiveGM() && !off && !isOwnDisplay(message) && (isUseMessage(message) || ctxOf(message)?.type === "spell-cast")) {
        await rollNpcSaves(message).catch((err) => warn("NPC saves", err));
    }
    if (!off && !isSpellMessage(message)) await applyPersistentDamage(message).catch((err) => warn("Persistent damage", err));
}

async function onUpdateChatMessage(message, changes) {
    if (!on() || !isActiveGM()) return;
    if (!ownOff(message) && (changes?.flags?.[TOOLBELT]?.targetHelper?.targets || changes?.flags?.[MOD]?.targets || changes?.flags?.[SPELL_MOD]?.targets || changes?.flags?.[MOD]?.awaitingArea === false)) {
        promptPlayerSaves(message).catch((err) => warn("Save prompt", err));
        rollNpcSaves(message).catch((err) => warn(err));
    }
    const storedChanged = !!(changes?.flags?.[MOD]?.saves || changes?.flags?.[SPELL_MOD]?.saves || changes?.flags?.[CLASS_MOD]?.saves || changes?.flags?.[RTH]?.saves?.targets);
    if (changes?.flags?.[TOOLBELT]?.targetHelper?.saveVariants || storedChanged) checkInstantResolved(message).catch((err) => warn("Areas", err));
    // a damage row applied: the area's card may be done
    if (changes?.flags?.[MOD]?.applied && ctxOf(message)?.type === "damage-roll") {
        const group = isSpellMessage(message) ? message : groupOfAny(message);
        if (group) checkInstantResolved(group).catch((err) => warn("Areas", err));
    }
}

function registerSettings() {
    const reg = (key, data) =>
        game.settings.register(MOD, key, {
            name: `${MOD}.Settings.${key}.name`,
            hint: `${MOD}.Settings.${key}.hint`,
            scope: "world",
            config: true,
            ...data,
        });
    reg("rollNpcSaves", { type: Boolean, default: true });
    reg("promptPlayerSaves", { type: Boolean, default: true });
    reg("savePromptGM", { type: Boolean, default: true });
    reg("hideSaveCards", { type: Boolean, default: true });
    reg("autoPlaceAreas", { type: Boolean, default: true });
    reg("cleanupAreas", { type: Boolean, default: true });
    reg("rollTools", { type: Boolean, default: true });
    reg("reduceConditions", { type: Boolean, default: true });
    reg("applyPersistentEachTurn", { type: Boolean, default: true });
    reg("persistentRecovery", { type: Boolean, default: true });
    reg("showDcToPlayers", { type: Boolean, default: false });
}

const api = {
    storedSaves, saveRequestsOf, rollExtraSave, isUseMessage, adjustCheckMessage, adjustedResult, rerollStoredSave,
    adjustStoredSave, rthOutcome, rollSaveQuietly, writeTargetHelperSave, targetsFor, quietSaveFilters,
    placeAreaShape: (spec, originDoc, name) => placeAreaInteractively(spec, originDoc, name), tokensInShape, shapeContains,
    createArea: (args) => createAreaRegion(args),
    breakdownHtml, degreeLabel, groupOfAny, gmRollSave, captureTaken, plainTaken, areaLifetime, checkInstantResolved, sustainArea, rowListeners, heroPointsOf, spendHeroPoint, askAdjustment, adjustedResult, markApplied, savesInText, isPlayerCreature, exemptFromSave, promptPlayerSaves, rollNpcSaves,
    // shared with Spell Automation, which calls these instead of keeping its own copies
    applyRoll, groupEnd, groupOf, isSpellCastMessage, isSpellMessage, messagesAround, rawDescription, resolveTokens, rthOn, rthRows,
    rthSetting, sameSpell, saveFor, spellOf, targetHelperOn, tokenOfSaveMessage, toolbeltData,
};
globalThis.NurochEngine = api;

Hooks.once("init", () => {
    registerSettings();
    CONFIG.queries ??= {};
    CONFIG.queries[Q_TH_SAVE] = handleTargetHelperSave;
    CONFIG.queries[Q_SAVE_PROMPT] = handleSavePrompt;
    CONFIG.queries[Q_AREA] = handleAreaQuery;
    try {
        game.keybindings.register(MOD, "removeArea", {
            name: `${MOD}.Keys.removeArea.name`,
            hint: `${MOD}.Keys.removeArea.hint`,
            editable: [{ key: "Delete", modifiers: ["Shift"] }],
            onDown: () => {
                removeLastArea();
                return true;
            },
        });
    } catch (err) {
        warn("Could not register the keybinding", err);
    }
});
Hooks.once("setup", () => {
    if (game.system.id !== "pf2e") return;
    Hooks.on("preCreateChatMessage", onPreCreateChatMessage);
    Hooks.on("createChatMessage", onCreateChatMessage);
    Hooks.on("updateChatMessage", onUpdateChatMessage);
    Hooks.on("pf2e.startTurn", onStartTurnConditions);
    Hooks.on("pf2e.endTurn", onEndTurnConditions);
    Hooks.on("pf2e.endTurn", (combatant) => onEndTurnAreas(combatant).catch((err) => warn("Areas", err)));
    Hooks.on("renderChatMessageHTML", (message, html) => {
        if (!on()) return;
        onRenderChatMessageAreas(message, html);
        renderStoredSaves(message, html);
        renderRollTools(message, html);
    });
    Hooks.on("createRegion", rerenderCardOf);
    Hooks.on("deleteRegion", rerenderCardOf);
    const module = game.modules.get(MOD);
    if (module) module.api = { ...(module.api ?? {}), engine: api };
});
})();
