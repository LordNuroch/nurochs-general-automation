/**
 * Weapon traits that depend on the attacks already made this turn. The system knows them but waits for a toggle:
 *
 * - Sweep: +1 circumstance to attack a target you haven't attacked yet this turn, once you've attacked another one.
 * - Backswing: +1 circumstance to attack with the weapon after a miss with it this turn.
 * - Forceful: +1 damage per weapon damage die on the second attack with the weapon this turn, +2 per die after that.
 * - Twin: +1 damage per die when you've already attacked this turn with a different weapon of the same type.
 *
 * The GM keeps a record of each creature's attacks this turn (in an encounter) and puts the bonuses that apply now on
 * a hidden effect, "Weapon traits (this turn)". The bonuses use the system's slugs, so a toggle the player also turns
 * on doesn't add a second bonus. The record clears when the turn changes or the encounter ends.
 */

import { MOD, setting, t, warn, isActiveGM } from "./util.js";

const on = (key) => setting("enabled") !== false && setting(key) !== false;
const TRAITS = ["weaponSweep", "weaponBackswing", "weaponForceful", "weaponTwin"];
const anyOn = () => TRAITS.some((k) => on(k));
const traitsOfItem = (item) => item?.system?.traits?.value ?? [];

/** actor uuid → { key, attacks: [{ weapon, base, target, hit }] } (GM) */
const record = new Map();

function turnKey() {
    const combat = game.combat;
    if (!combat?.started) return null;
    return `${combat.id}:${combat.round}:${combat.turn}`;
}

/** Number of weapon damage dice, striking runes included */
export function diceOf(weapon) {
    const source = Number(weapon?._source?.system?.damage?.dice ?? weapon?.system?.damage?.dice ?? 1) || 1;
    const striking = Number(weapon?.system?.runes?.striking ?? 0) || 0;
    return source + striking;
}

/** The bonuses that apply now, from this turn's attacks, as rule elements */
export function rulesFor(actor, attacks) {
    const rules = [];
    const weapons = (actor?.itemTypes?.weapon ?? []).filter((w) => w.isEquipped !== false);
    // Sweep: any attack this turn; a target not attacked yet gets +1 with a sweep weapon
    const targets = [...new Set(attacks.map((a) => a.target).filter(Boolean))];
    if (on("weaponSweep") && attacks.length) {
        targets.forEach((uuid, i) => rules.push({ key: "TokenMark", slug: `nga-attacked-${i}`, uuid }));
        const marks = targets.map((_u, i) => `target:mark:nga-attacked-${i}`);
        rules.push({ key: "FlatModifier", selector: "strike-attack-roll", type: "circumstance", value: 1, slug: "sweep", label: t("WeaponTraits.Sweep"), predicate: ["item:trait:sweep", ...(marks.length ? [{ nor: marks }] : [])] });
    }
    for (const weapon of weapons) {
        const mine = attacks.filter((a) => a.weapon === weapon.id);
        const traits = traitsOfItem(weapon);
        // Backswing: a miss with this weapon this turn
        if (on("weaponBackswing") && traits.includes("backswing") && mine.some((a) => a.hit === false)) {
            rules.push({ key: "FlatModifier", selector: "strike-attack-roll", type: "circumstance", value: 1, slug: "backswing", label: t("WeaponTraits.Backswing"), predicate: [`item:id:${weapon.id}`] });
        }
        // Forceful: the second attack with it, then the third and later
        if (on("weaponForceful") && traits.includes("forceful") && mine.length) {
            const value = diceOf(weapon) * (mine.length >= 2 ? 2 : 1);
            rules.push({ key: "FlatModifier", selector: "strike-damage", type: "circumstance", value, slug: "forceful", label: t("WeaponTraits.Forceful"), predicate: [`item:id:${weapon.id}`] });
        }
        // Twin: an attack this turn with a different weapon of the same type
        const base = weapon.system?.baseItem ?? weapon.slug ?? weapon.name;
        if (on("weaponTwin") && traits.includes("twin") && attacks.some((a) => a.weapon !== weapon.id && a.base === base && a.twin)) {
            rules.push({ key: "FlatModifier", selector: "strike-damage", type: "circumstance", value: diceOf(weapon), slug: "twin", label: t("WeaponTraits.Twin"), predicate: [`item:id:${weapon.id}`] });
        }
    }
    return rules;
}

const effectOf = (actor) => (actor?.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.weaponTraits);

async function writeEffect(actor, rules) {
    const existing = effectOf(actor);
    if (!rules.length) {
        if (existing) await existing.delete().catch(() => {});
        return;
    }
    if (existing) {
        await existing.update({ "system.rules": rules }).catch((err) => warn("Weapon traits", err));
        return;
    }
    await actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("WeaponTraits.Effect"),
        img: "icons/skills/melee/strike-sword-steel-yellow.webp",
        system: {
            description: { value: `<p>${t("WeaponTraits.EffectText")}</p>` },
            duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
            tokenIcon: { show: false },
            unidentified: false,
            rules,
        },
        flags: { [MOD]: { weaponTraits: true } },
    }]).catch((err) => warn("Weapon traits", err));
}

/** GM: an attack roll */
export async function onAttack(message) {
    if (!anyOn() || !isActiveGM()) return;
    const ctx = message.flags?.pf2e?.context;
    if (ctx?.type !== "attack-roll") return;
    const key = turnKey();
    const actor = message.actor;
    if (!key || !actor) return;
    let entry = record.get(actor.uuid);
    if (!entry || entry.key !== key) entry = { key, attacks: [] };
    const item = message.item;
    const weapon = item?.isOfType?.("weapon") || item?.type === "weapon" ? item : null;
    entry.attacks.push({
        weapon: weapon?.id ?? null,
        base: weapon ? weapon.system?.baseItem ?? weapon.slug ?? weapon.name : null,
        twin: weapon ? traitsOfItem(weapon).includes("twin") : false,
        target: ctx.target?.token ?? null,
        hit: ["success", "criticalSuccess"].includes(ctx.outcome) ? true : ["failure", "criticalFailure"].includes(ctx.outcome) ? false : null,
    });
    record.set(actor.uuid, entry);
    await writeEffect(actor, rulesFor(actor, entry.attacks));
}

/** GM: the turn changed or the encounter ended: every record is cleared */
export async function clearAll(combat = game.combat) {
    if (!isActiveGM()) return;
    const actors = new Set((combat?.combatants ?? []).map((c) => c.actor).filter(Boolean));
    for (const uuid of record.keys()) {
        const actor = fromUuidSync(uuid);
        if (actor) actors.add(actor);
    }
    record.clear();
    for (const actor of actors) {
        const e = effectOf(actor);
        if (e) await e.delete().catch(() => {});
    }
}

export const _test = { record, rulesFor };
