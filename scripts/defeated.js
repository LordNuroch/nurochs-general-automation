/**
 * Defeated enemies leave the encounter. When an enemy drops to 0 Hit Points during a started encounter, it's marked
 * defeated at once (the tracker's skull) and taken out of the encounter at the end of the current turn, so an undo,
 * a Ferocity or a healing reaction in the meantime can still save it, and the turn order doesn't shift mid-turn.
 * If it's healed back above 0 later in the same encounter (an undo, a revive), it comes back at its old initiative.
 *
 * Also (its own setting): the same creatures are marked dead on their token at 0 Hit Points (the skull over the
 * token), in or out of an encounter, and unmarked if they're healed back above 0.
 *
 * Who counts: creatures no player owns, not on the party's side (or every NPC, by the setting). A creature with
 * regeneration isn't killed at 0 Hit Points, so it's left alone.
 */

import { MOD, setting, warn, isActiveGM } from "./util.js";
import { diesLikePC } from "./npc-dying.js";

const on = () => setting("enabled") !== false && setting("removeDefeated") !== false;
const hpOf = (actor) => Number(actor?.system?.attributes?.hp?.value ?? actor?.hitPoints?.value);
const FLAG = "defeated"; // on the combat: { pending: [combatant ids], removed: { tokenId: data } }

/** Does this creature leave the encounter at 0 Hit Points? */
export function qualifies(actor) {
    if (!actor || actor.hasPlayerOwner || actor.type === "character" || actor.type === "familiar") return false;
    if (["hazard", "loot", "party", "vehicle"].includes(actor.type)) return false;
    // the GM made it die like a PC: dying at 0 Hit Points, not dead (npc-dying.js says when it dies)
    if (diesLikePC(actor) && !actor.statuses?.has?.("dead")) return false;
    const who = setting("removeDefeatedWho") ?? "enemies";
    if (who === "enemies" && actor.alliance === "party") return false;
    // regeneration keeps it from dying at 0 (until the right damage deactivates it): the GM's call
    const items = actor.items?.contents ?? [...(actor.items ?? [])];
    if (items.some((i) => (i.slug ?? i.system?.slug) === "regeneration" || /^regeneration\b/i.test(i.name ?? ""))) return false;
    return true;
}

const stateOf = (combat) => foundry.utils.deepClone(combat?.flags?.[MOD]?.[FLAG] ?? { pending: [], removed: {} });

/** GM: the dead overlay on the token at 0 Hit Points, taken off again when healed (only if this put it there) */
export async function markDead(actor, hp) {
    if (setting("enabled") === false || setting("markDeadAtZero") === false) return;
    const isDead = !!actor.statuses?.has?.("dead") || !!actor.hasCondition?.("dead");
    if (hp <= 0) {
        if (isDead || !qualifies(actor)) return;
        await actor.toggleStatusEffect?.("dead", { active: true, overlay: true });
        await actor.setFlag?.(MOD, "markedDead", true);
        return;
    }
    if (!actor.flags?.[MOD]?.markedDead) return;
    if (isDead) await actor.toggleStatusEffect?.("dead", { active: false });
    await actor.unsetFlag?.(MOD, "markedDead");
}

/** GM: an actor's Hit Points changed */
export async function onActorUpdate(actor, changes) {
    if (!isActiveGM() || setting("enabled") === false) return;
    if (!foundry.utils.hasProperty(changes, "system.attributes.hp.value")) return;
    await markDead(actor, hpOf(actor)).catch((err) => warn("Dead at 0 HP", err));
    if (!on()) return;
    const combat = game.combat?.started ? game.combat : null;
    if (!combat) return;
    const hp = hpOf(actor);
    const combatants = (combat.combatants?.contents ?? [...(combat.combatants ?? [])]).filter((c) => c.actor === actor || (c.actorId === actor.id && !actor.isToken));
    if (hp <= 0) {
        if (!qualifies(actor) || !combatants.length) return;
        const state = stateOf(combat);
        for (const c of combatants) {
            if (!c.defeated) await c.update({ defeated: true }).catch((err) => warn("Defeated", err));
            if (!state.pending.includes(c.id)) state.pending.push(c.id);
        }
        await combat.setFlag(MOD, FLAG, state);
        return;
    }
    // back above 0: still here (an undo before the turn ended), or gone and coming back
    const state = stateOf(combat);
    let changed = false;
    for (const c of combatants) {
        if (state.pending.includes(c.id)) {
            state.pending = state.pending.filter((id) => id !== c.id);
            if (c.defeated) await c.update({ defeated: false }).catch(() => {});
            changed = true;
        }
    }
    const tokenIds = new Set([actor.token?.id, ...(actor.getActiveTokens?.(true, true) ?? []).map((t) => t.id)].filter(Boolean));
    const back = Object.entries(state.removed ?? {}).filter(([tokenId]) => tokenIds.has(tokenId));
    if (back.length) {
        const data = back.map(([, d]) => ({ tokenId: d.tokenId, sceneId: d.sceneId, actorId: d.actorId, initiative: d.initiative, hidden: !!d.hidden }));
        await combat.createEmbeddedDocuments("Combatant", data).catch((err) => warn("Defeated: couldn't bring it back", err));
        for (const [tokenId] of back) delete state.removed[tokenId];
        // deleting a key in a flag needs the -= form
        await combat.update(Object.fromEntries(back.map(([tokenId]) => [`flags.${MOD}.${FLAG}.removed.-=${tokenId}`, null]))).catch(() => {});
        changed = true;
    }
    if (changed) await combat.setFlag(MOD, FLAG, { ...state, removed: state.removed ?? {} });
}

/** GM: the turn moved on: the defeated leave (unless they've been healed meanwhile) */
export async function onTurnChange(combat, changes) {
    if (!on() || !isActiveGM() || !combat?.started) return;
    if (!("turn" in (changes ?? {}) || "round" in (changes ?? {}))) return;
    const state = stateOf(combat);
    if (!state.pending.length) return;
    const gone = [];
    const keep = [];
    for (const id of state.pending) {
        const c = combat.combatants?.get?.(id);
        if (!c) continue;
        if (hpOf(c.actor) > 0 || !c.defeated) continue; // healed, or the GM un-marked it: stays
        gone.push(c);
    }
    state.pending = keep;
    state.removed ??= {};
    for (const c of gone) state.removed[c.tokenId] = { tokenId: c.tokenId, sceneId: c.sceneId, actorId: c.actorId, initiative: c.initiative ?? null, hidden: !!c.hidden, name: c.name };
    await combat.setFlag(MOD, FLAG, state);
    if (gone.length) await combat.deleteEmbeddedDocuments("Combatant", gone.map((c) => c.id)).catch((err) => warn("Defeated: couldn't remove", err));
}

/** GM: it died (npc-dying.js): defeated now, and out of the encounter at the end of the turn like any defeated enemy */
export async function defeatNow(actor) {
    if (!on() || !isActiveGM()) return;
    const combat = game.combat?.started ? game.combat : null;
    if (!combat) return;
    const combatants = (combat.combatants?.contents ?? [...(combat.combatants ?? [])]).filter((c) => c.actor === actor || (c.actorId === actor.id && !actor.isToken));
    if (!combatants.length) return;
    const state = stateOf(combat);
    for (const c of combatants) {
        if (!c.defeated) await c.update({ defeated: true }).catch((err) => warn("Defeated", err));
        if (!state.pending.includes(c.id)) state.pending.push(c.id);
    }
    await combat.setFlag(MOD, FLAG, state);
}
