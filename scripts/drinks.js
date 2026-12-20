/**
 * Potions and elixirs: when one is used, its healing and its effects go to whoever drinks it.
 *
 * Who drinks it: the user, or the one creature they have targeted (feeding a potion to an ally). The healing is the
 * roll the system makes for the item (or the healing written in its text, rolled here), and the effects are the ones
 * its text links ("Effect: Elixir of Life", "Effect: Cat's Eye Elixir"…). The use card says who got it.
 */

import { MOD, setting, t, warn, esc, isActiveGM, rawDescription, traitsOf, tokenOf, damageRollClass, healToken, addCompendiumEffect } from "./util.js";

const KINDS = ["potion", "elixir"];
/** Other things used up that only affect their user: talismans, oils, fulu, drugs, gadgets, foods and the like */
const OTHER = ["talisman", "oil", "fulu", "drug", "gadget", "other", "toolkit", "catalyst"];
const on = () => setting("enabled") !== false && (setting("potions") !== false || setting("otherConsumables") !== false);

function docOf(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

/** Is this the system's "Uses X" card (or its healing roll), not just the item shown in chat? */
function isUseMessage(message, item) {
    if (message.flags?.pf2e?.origin?.type !== "consumable") return false;
    const text = `${message.content ?? ""} ${message.flavor ?? ""}`;
    if (/\bchat-card\b/.test(text) && /\bitem-card\b/.test(text)) return false;
    const plain = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const escRe = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const key of ["UseSingle", "UseMulti", "UseExhausted"]) {
        const loc = game.i18n.localize(`PF2E.ConsumableMessage.${key}`);
        if (loc.startsWith("PF2E.")) continue;
        const re = new RegExp(escRe(loc).replace(escRe("{name}"), escRe(item?.name ?? "")).replace(escRe("{current}"), "\\d+"));
        if (re.test(plain)) return true;
    }
    // a roll from using it (healing potions roll their healing as they're used)
    return (message.rolls?.length ?? 0) > 0;
}

/** The user's client, while the card is made: who drinks it, and what the item says (it may be gone after) */
export function onPreCreate(message, userId) {
    if (userId !== game.user.id || !on()) return;
    const item = message.item ?? docOf(message.flags?.pf2e?.origin?.uuid);
    if (!item || item.type !== "consumable") return;
    const traits = traitsOf(item);
    const drinkable = KINDS.some((k) => traits.includes(k) || item.system?.category === k);
    const other_ = !drinkable && OTHER.includes(item.system?.category ?? "") && setting("otherConsumables") !== false;
    if ((!drinkable && !other_) || traits.includes("poison") || item.system?.category === "poison") return;
    if (drinkable && setting("potions") === false) return;
    if (!isUseMessage(message, item)) return;
    const user = item.actor;
    const userToken = message.token ?? tokenOf(user);
    const targets = [...(game.user.targets ?? [])].map((tk) => tk.document).filter((d) => d?.actor);
    // a potion can be fed to the one creature targeted; a talisman, an oil or a food is for its user
    const other = drinkable && targets.length === 1 && targets[0].actor !== user ? targets[0] : null;
    const drinker = other ?? userToken;
    if (!drinker) return;
    const rolled = (message.rolls ?? []).some((r) => r.kinds?.has?.("healing") || /healing/.test(r.formula ?? ""));
    message.updateSource({
        [`flags.${MOD}.drink`]: {
            drinker: drinker.uuid,
            name: item.name,
            description: rawDescription(item),
            rolled,
        },
        flavor: `${message.flavor ?? ""}<div class="nga-drink"><i class="fa-solid fa-flask"></i> ${esc(t(rolled ? "Drink.HealedOnCard" : "Drink.Given", { name: drinker.name }))}</div>`,
    });
}

/** Healing written in the item's text: "@Damage[(2d6+5)[healing]]" or "regain 1d8 Hit Points" */
export function healingIn(html) {
    const src = String(html ?? "");
    for (const m of src.matchAll(/@Damage\[((?:[^\[\]]|\[[^\]]*\])*)\]/g)) {
        const inner = m[1].split("|")[0];
        if (/healing/.test(inner)) return inner;
    }
    const plain = src.replace(/<[^>]+>/g, " ");
    const m = plain.match(/\bregains?\s+(\d+d\d+(?:\s*[+-]\s*\d+)?|\d+)\s+Hit Points/i);
    return m ? `(${m[1].replace(/\s+/g, "")})[healing]` : null;
}

/** Effects the item's text links */
export function effectLinksIn(html) {
    const out = [];
    for (const m of String(html ?? "").matchAll(/@UUID\[([^\]]+)\](?:\{([^}]*)\})?/g)) {
        const uuid = m[1];
        const label = m[2] ?? "";
        if (/effects?\.Item\./i.test(uuid) || /^(?:Spell )?Effect:/i.test(label)) if (!out.includes(uuid)) out.push(uuid);
    }
    return out;
}

/** GM: a potion or elixir was used */
export async function onDrink(message) {
    if (!on() || !isActiveGM()) return;
    const drink = message.flags?.[MOD]?.drink;
    if (!drink || message.flags?.[MOD]?.drinkDone) return;
    const token = docOf(drink.drinker);
    if (!token?.actor) return;
    await message.update({ [`flags.${MOD}.drinkDone`]: true }).catch(() => {});
    const parts = [];
    const user = message.actor ?? null;
    try {
        let amount = 0;
        if (drink.rolled) {
            amount = (message.rolls ?? []).filter((r) => r.kinds?.has?.("healing") || /healing/.test(r.formula ?? "")).reduce((a, r) => a + (Number(r.total) || 0), 0);
        } else {
            const formula = healingIn(drink.description);
            const RollClass = damageRollClass();
            if (formula && RollClass) {
                const roll = await new RollClass(formula.startsWith("{") ? formula : `{${formula}}`).evaluate();
                await roll.toMessage({ speaker: message.speaker, flavor: `<div class="nga-flavor">${esc(drink.name)}</div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
                amount = Number(roll.total) || 0;
            }
        }
        if (amount > 0) {
            const healed = await healToken(token, amount, ["item:trait:potion", "item:trait:elixir"]);
            parts.push(t("Drink.Healed", { amount: healed }));
        }
    } catch (err) {
        warn("Potion healing", err);
    }
    for (const uuid of effectLinksIn(drink.description)) {
        let doc = null;
        try {
            doc = await fromUuid(uuid);
        } catch {
            doc = null;
        }
        if (doc?.type !== "effect") continue;
        const created = await addCompendiumEffect(token.actor, uuid, { origin: user, originToken: message.token ?? null, token }).catch((err) => warn("Potion effect", err));
        if (created) parts.push(esc(created.name));
    }
    if (!parts.length) return;
    try {
        await ChatMessage.create({
            speaker: message.speaker,
            content: `<div class="nga-note"><p>${t("Drink.Done", { item: esc(drink.name), name: esc(token.name), what: parts.join(", ") })}</p></div>`,
            flags: { [MOD]: { display: true } },
        });
    } catch (err) {
        warn("Could not post the note", err);
    }
}
