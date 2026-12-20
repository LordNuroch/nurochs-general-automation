/**
 * Item and weapon odds and ends:
 *
 * - Shock rune (critical hit): you pick up to two other creatures within 10 feet of the target; each takes the same
 *   electricity damage.
 * - Axe critical specialization: you pick a creature next to the target and within your reach; if its AC is below
 *   your attack roll, it takes your weapon damage die's result.
 * - Bow critical specialization: you're asked whether the target is next to a surface; if so, it's pinned
 *   (immobilized until it pulls the missile free, DC 10 Athletics, DC 20 with a grievous rune).
 * - Holding your breath and suffocating: a "Holding Breath" effect counts down each round; at 0 the creature falls
 *   unconscious and suffocates (Fortitude DC 20 at the end of each turn, +5 each time; 1d10 damage more each turn;
 *   death on a critical failure).
 * - Bag of Devouring and Bag of Weasels: the flat check when something goes in or comes out, and what happens.
 * - Doubling Rings: the weapon in the golden ring's hand shares its fundamental runes with the other.
 */

import { MOD, setting, t, warn, esc, isActiveGM, tokenOf, askOwner, onAsk, rollSave, note, damageRollClass } from "./util.js";

const on = (key) => setting("enabled") !== false && setting(key) !== false;

/** Last attack totals: attacker uuid|target uuid → total */
const attacks = new Map();
export function rememberAttack(message) {
    const ctx = message.flags?.pf2e?.context ?? {};
    if (ctx.type !== "attack-roll" || !message.actor || !ctx.target?.token) return;
    attacks.set(`${message.actor.uuid}|${ctx.target.token}`, message.rolls?.[0]?.total ?? null);
    if (attacks.size > 100) attacks.delete(attacks.keys().next().value);
}

function distance(a, b) {
    try {
        return a.object?.distanceTo?.(b.object) ?? Infinity;
    } catch {
        return Infinity;
    }
}

onAsk("ngaPickCreatures", async ({ title, prompt, options, max }) => {
    if (!options?.length) return [];
    const boxes = options.map((o) => `<label><input type="checkbox" name="pick" value="${esc(o.uuid)}"> ${esc(o.name)}${o.note ? ` <span class="nga-quiet">${esc(o.note)}</span>` : ""}</label>`).join("");
    return foundry.applications.api.DialogV2.wait({
        window: { title },
        content: `<div class="nga-secret-form"><p>${esc(prompt)}</p><fieldset>${boxes}</fieldset></div>`,
        buttons: [
            { action: "ok", label: t("Items.Apply"), default: true, callback: (_e, b) => [...b.form.querySelectorAll("input[name=pick]:checked")].map((i) => i.value).slice(0, max) },
            { action: "no", label: t("Items.Skip"), callback: () => [] },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => []);
});

onAsk("ngaPickOne", async ({ title, options }) => {
    if (!options?.length) return null;
    return foundry.applications.api.DialogV2.wait({
        window: { title },
        content: "",
        buttons: options.map((o, i) => ({ action: `o${i}`, label: String(o.label), default: i === 0, callback: () => o.value })),
        rejectClose: false,
        modal: false,
    }).catch(() => null);
});

onAsk("ngaPickTwo", async ({ title, options }) => {
    const boxes = (options ?? []).map((o) => `<label><input type="checkbox" name="pick" value="${esc(o.value)}"> ${esc(o.label)}</label>`).join("");
    return foundry.applications.api.DialogV2.wait({
        window: { title },
        content: `<div class="nga-secret-form"><fieldset>${boxes}</fieldset></div>`,
        buttons: [{ action: "ok", label: t("Items.Apply"), default: true, callback: (_e, b) => {
            const v = [...b.form.querySelectorAll("input[name=pick]:checked")].map((i) => i.value);
            return v.length === 2 ? v : null;
        } }],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
});

async function dealFixed(token, amount, type, origin, flavor) {
    const RollClass = damageRollClass();
    if (!RollClass || !token?.actor || !(amount > 0)) return;
    const roll = await new RollClass(`{${amount}[${type}]}`).evaluate();
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: origin }), flavor: `<div class="nga-flavor">${esc(flavor)}</div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    await token.actor.applyDamage({ damage: roll, token });
}

/** Strike notes these handle themselves (instead of the general reader) */
export const SPECIAL_NOTES = /WeaponPropertyRune\.(?:greaterShock|shock)\.Note|CriticalSpecialization\.(?:axe|bow)\b/;

export async function specialNote(note, { message, actor, token, target, item }) {
    const key = String(note.text ?? "");
    if (/shock/i.test(key)) return shock({ message, actor, token, target, item });
    if (/\.axe\b/.test(key)) return axe({ message, actor, token, target, item });
    if (/\.bow\b/.test(key)) return bow({ actor, token, target, item });
    return null;
}

async function shock({ message, actor, target, item }) {
    const roll = message.rolls?.[0];
    const amount = (roll?.instances ?? []).filter((i) => i.type === "electricity").reduce((a, i) => a + (i.total ?? 0), 0);
    if (!amount) return;
    const near = [...target.parent.tokens].filter((tk) => tk.actor && tk !== target && tk.actor !== actor && distance(target, tk) <= 10);
    const picked = await askOwner(actor, { kind: "ngaPickCreatures", title: t("Items.ShockTitle"), prompt: t("Items.ShockPrompt", { amount }), options: near.map((tk) => ({ uuid: tk.uuid, name: tk.name })), max: 2 }, 90_000);
    for (const uuid of picked ?? []) {
        const tk = fromUuidSync(uuid);
        if (tk) await dealFixed(tk, amount, "electricity", actor, `${item.name}: ${t("Items.ShockArc")}`);
    }
}

async function axe({ message, actor, token, target, item }) {
    const total = attacks.get(`${actor.uuid}|${target.uuid}`);
    const faces = Number(String(item.system?.damage?.die ?? "d6").replace("d", "")) || 6;
    const dieTotal = (message.rolls?.[0]?.dice ?? []).find((d) => d.faces === faces)?.total ?? null;
    if (!dieTotal || typeof total !== "number") return;
    const reach = Number(actor.getReach?.({ action: "attack", weapon: item }) ?? (item.traits?.has?.("reach") ? 10 : 5)) || 5;
    const near = [...target.parent.tokens].filter((tk) => tk.actor && tk !== target && tk !== token && distance(target, tk) <= 5 && distance(token, tk) <= reach);
    if (!near.length) return;
    const picked = await askOwner(actor, { kind: "ngaPickCreatures", title: t("Items.AxeTitle"), prompt: t("Items.AxePrompt", { amount: dieTotal }), options: near.map((tk) => ({ uuid: tk.uuid, name: tk.name })), max: 1 }, 90_000);
    const tk = picked?.[0] ? fromUuidSync(picked[0]) : null;
    if (!tk?.actor) return;
    const ac = tk.actor.system?.attributes?.ac?.value ?? tk.actor.attributes?.ac?.value ?? 99;
    if (ac >= total) return note(esc(t("Items.AxeMissed", { name: tk.name })), { actor });
    const type = item.system?.damage?.damageType ?? "slashing";
    await dealFixed(tk, dieTotal, type, actor, `${item.name}: ${t("Items.AxeSplash")}`);
}

async function bow({ actor, target, item }) {
    const answer = await askOwner(actor, { kind: "ngaYesNo", question: t("Items.BowQuestion", { name: target.name }) }, 60_000);
    if (answer !== true) return;
    const grievous = (item.system?.runes?.property ?? []).includes("grievous");
    await target.actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t("Items.Pinned", { weapon: item.name }),
        img: item.img,
        system: {
            description: { value: `<p>${esc(t("Items.PinnedText", { dc: grievous ? 20 : 10 }))}</p>` },
            duration: { value: -1, unit: "unlimited", expiry: null, sustained: false },
            tokenIcon: { show: true },
            rules: [{ key: "GrantItem", uuid: "Compendium.pf2e.conditionitems.Item.eIcWbB5o3pP6OIMe" }],
        },
        flags: { [MOD]: { pinned: true } },
    }]);
}

/* -------------------------------------------- */
/*  Holding breath and suffocating              */
/* -------------------------------------------- */

const isHolding = (e) => /holding breath|hold(?:ing)? (?:your|its) breath/i.test(e.name ?? "");

/** GM: the end of a creature's turn */
export async function onEndTurn(token) {
    if (!on("breathing") || !isActiveGM() || !token?.actor) return;
    const actor = token.actor;
    const holding = (actor.itemTypes?.effect ?? []).find(isHolding);
    const suffocating = (actor.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.suffocating);
    if (holding) {
        const left = holding.flags?.[MOD]?.breath ?? 5 + (actor.system?.abilities?.con?.mod ?? 0);
        const next = left - 1;
        if (next > 0) {
            await holding.update({ [`flags.${MOD}.breath`]: next, "system.badge": { type: "counter", value: next } }).catch(() => {});
            return;
        }
        await holding.delete().catch(() => {});
        await actor.createEmbeddedDocuments("Item", [{
            type: "effect", name: t("Items.Suffocating"), img: "icons/magic/water/bubbles-air-water-blue.webp",
            system: { description: { value: `<p>${esc(t("Items.SuffocatingText"))}</p>` }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, tokenIcon: { show: true }, rules: [{ key: "GrantItem", uuid: "Compendium.pf2e.conditionitems.Item.fBnFDH2MTzgFijKf" }] },
            flags: { [MOD]: { suffocating: { turns: 0 } } },
        }]);
        return note(esc(t("Items.OutOfBreath", { name: token.name })), { actor });
    }
    if (suffocating) {
        const turns = (suffocating.flags[MOD].suffocating.turns ?? 0) + 1;
        await suffocating.update({ [`flags.${MOD}.suffocating.turns`]: turns }).catch(() => {});
        const dc = 20 + 5 * (turns - 1);
        const degree = await rollSave(token, { statistic: "fortitude", dc, label: t("Items.Suffocating") });
        if (degree === 0) {
            await actor.increaseCondition?.("dying", { value: 4 }).catch(() => {});
            return note(esc(t("Items.Suffocated", { name: token.name })), { actor });
        }
        if (degree === 1) {
            const RollClass = damageRollClass();
            if (RollClass) {
                const roll = await new RollClass(`{(${turns}d10)[untyped]}`).evaluate();
                await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `<div class="nga-flavor">${esc(t("Items.Suffocating"))}</div>` }).catch(() => {});
                await actor.applyDamage({ damage: roll, token });
            }
        }
    }
}

/* -------------------------------------------- */
/*  Bags                                        */
/* -------------------------------------------- */

function bagOf(actor, containerId) {
    const bag = containerId ? actor?.items?.get?.(containerId) : null;
    if (!bag) return null;
    if (/^Bag of Devouring/i.test(bag.name)) return { bag, kind: "devouring", dc: 9 };
    if (/^Bag of Weasels/i.test(bag.name)) return { bag, kind: "weasels", dc: 11 };
    return null;
}

function flat(dc) {
    const roll = new Roll("1d20");
    roll.evaluateSync?.({ strict: false });
    const value = roll.total ?? Math.ceil(Math.random() * 20);
    return { value, passed: value >= dc };
}

/** GM: something went into or came out of a bag */
export async function onItemMoved(item, changes, before) {
    if (!on("cursedBags") || !isActiveGM() || !item?.actor) return;
    if (!foundry.utils.hasProperty(changes, "system.containerId")) return;
    const from = bagOf(item.actor, before);
    const into = bagOf(item.actor, changes.system.containerId);
    const actor = item.actor;
    if (from?.kind === "weasels") {
        const check = flat(11);
        if (check.passed) return;
        await from.bag.setFlag(MOD, `weasels.${item.id}`, item.toObject()).catch(() => {});
        await item.delete().catch(() => {});
        return note(esc(t("Items.Weasel", { item: item.name, value: check.value })), { actor });
    }
    const bag = from?.kind === "devouring" ? from : into?.kind === "devouring" ? into : null;
    if (!bag) return;
    const check = flat(9);
    if (check.passed) return;
    const organic = /\b(?:food|ration|meat|herb|plant|wood|leather|hide|fur|bone|animal|vegetable)\b/i.test(`${item.name} ${(item.system?.traits?.value ?? []).join(" ")}`) || item.system?.category === "food";
    if (into && organic) {
        await item.delete().catch(() => {});
        return note(esc(t("Items.Devoured", { item: item.name, value: check.value })), { actor });
    }
    return note(esc(t("Items.DevourReach", { bag: bag.bag.name, value: check.value })), { actor });
}

/* -------------------------------------------- */
/*  Doubling Rings                              */
/* -------------------------------------------- */

const RINGS = "nga-doubling-rings";

/** GM: held weapons changed: share the golden ring's weapon's fundamental runes */
export async function syncDoublingRings(actor) {
    if (!on("doublingRings") || !isActiveGM() || actor?.type !== "character") return;
    const rings = (actor.itemTypes?.equipment ?? []).find((i) => /^Doubling Rings/i.test(i.name) && i.isEquipped !== false && i.system?.equipped?.carryType === "worn");
    const existing = (actor.itemTypes?.effect ?? []).find((e) => e.flags?.[MOD]?.[RINGS]);
    const held = (actor.itemTypes?.weapon ?? []).filter((w) => w.isHeld && w.isMelee && (w.system?.equipped?.handsHeld ?? 0) === 1);
    if (!rings || held.length !== 2) {
        if (existing) await existing.delete().catch(() => {});
        return;
    }
    let goldId = rings.getFlag?.(MOD, "gold");
    if (!held.some((w) => w.id === goldId)) {
        const picked = await askOwner(actor, { kind: "ngaPickCreatures", title: rings.name, prompt: t("Items.RingsPrompt"), options: held.map((w) => ({ uuid: w.id, name: w.name })), max: 1 }, 90_000);
        goldId = picked?.[0];
        if (!goldId) return;
        await rings.setFlag(MOD, "gold", goldId).catch(() => {});
    }
    const gold = held.find((w) => w.id === goldId);
    const iron = held.find((w) => w.id !== goldId);
    const potency = gold?._source?.system?.runes?.potency ?? gold?.system?.runes?.potency ?? 0;
    const striking = gold?._source?.system?.runes?.striking ?? gold?.system?.runes?.striking ?? 0;
    const rules = [
        { key: "ItemAlteration", itemType: "weapon", mode: "override", property: "runes-potency", value: potency, predicate: [`item:id:${iron.id}`] },
        { key: "ItemAlteration", itemType: "weapon", mode: "override", property: "runes-striking", value: striking, predicate: [`item:id:${iron.id}`] },
    ];
    const data = { type: "effect", name: `${rings.name}: ${gold.name} → ${iron.name}`, img: rings.img, system: { duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, tokenIcon: { show: false }, rules }, flags: { [MOD]: { [RINGS]: true } } };
    if (existing) await existing.update({ name: data.name, "system.rules": rules }).catch(() => {});
    else await actor.createEmbeddedDocuments("Item", [data]).catch((err) => warn("Doubling Rings", err));
}

export const _test = { attacks, flat, bagOf, tokenOf };
