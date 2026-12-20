/**
 * Grapple, Trip, Shove and Disarm: the result is applied when the check is rolled (the GM's client does it).
 *
 * - Grapple: critical success restrained, success grabbed (until the end of your next turn; it ends early if you move
 *   or the target Escapes); failure releases a creature you had; critical failure releases it, and the target
 *   chooses to grab you or knock you prone.
 * - Trip: critical success prone and 1d6 bludgeoning, success prone; critical failure you fall prone.
 * - Shove: critical success push up to 10 feet, success up to 5 feet (you choose how far); critical failure you fall
 *   prone.
 * - Disarm: critical success the item drops to the ground; success −2 to attacks with it until the end of its turn;
 *   critical failure you're off-guard until the start of your next turn.
 *
 * A changed result (Hero Point reroll, the GM's Adjust) takes back what the old result did and applies the new one.
 * A target that failed a concealed/hidden flat check isn't affected.
 */

import { MOD, setting, t, warn, esc, isActiveGM, onAsk, askOwner, tokenOf, grantRules, damageRollClass, healToken, DEGREES } from "./util.js";

const ACTIONS = ["grapple", "trip", "shove", "disarm"];
const on = () => setting("enabled") !== false && setting("maneuvers") !== false;

/** What each roll did, so a changed result can be taken back: key → record */
const applied = new Map();

export function maneuverOf(message) {
    const ctx = message?.flags?.pf2e?.context;
    if (ctx?.type !== "skill-check") return null;
    const options = ctx.options ?? [];
    return ACTIONS.find((a) => options.includes(`action:${a}`)) ?? null;
}

function docOf(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

function targetTokenOf(message) {
    const ctx = message.flags?.pf2e?.context ?? {};
    const tok = docOf(ctx.target?.token);
    if (tok?.actor) return tok;
    const actor = docOf(ctx.target?.actor);
    return actor ? tokenOf(actor) : null;
}

async function announce(html, actor) {
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor }),
            content: `<div class="nga-note nga-maneuver"><p>${html}</p></div>`,
            flags: { [MOD]: { display: true } },
        });
    } catch (err) {
        warn("Could not post the note", err);
    }
}

/* -------------------------------------------- */
/*  Effects, conditions and moves (GM)          */
/* -------------------------------------------- */

function effectContext(origin, originToken, actor, token) {
    return {
        origin: { actor: origin.uuid, token: originToken?.uuid ?? null, item: null, spellcasting: null, rollOptions: [] },
        target: { actor: actor.uuid, token: token?.uuid ?? null },
        roll: null,
    };
}

/** Does this creature still act later this round? (for "until the end of its turn") */
function actsLaterThisRound(actor, token) {
    const combat = game.combat;
    if (!combat?.started) return false;
    const combatant = combat.combatants?.find?.((c) => c.actor === actor || (token && c.tokenId === token.id));
    if (!combatant) return false;
    return combat.turns.indexOf(combatant) > combat.turn;
}

async function addEffect(record, token, { name, img, slug, conditions = [], rules = [], duration, origin, originToken, timedFrom = "origin", flags = {}, description = "" }) {
    const actor = token.actor;
    const context = timedFrom === "target" ? effectContext(actor, token, actor, token) : effectContext(origin, originToken, actor, token);
    const data = {
        type: "effect",
        name,
        img,
        system: {
            slug,
            description: { value: description ? `<p>${description}</p>` : "" },
            duration,
            tokenIcon: { show: true },
            rules: [...grantRules(conditions), ...rules],
            context,
        },
        flags: { [MOD]: { maneuver: true, ...flags } },
    };
    const [created] = (await actor.createEmbeddedDocuments("Item", [data])) ?? [];
    if (created) record.steps.push({ kind: "item", actor: actor.uuid, id: created.id });
    return created ?? null;
}

async function addCondition(record, actor, slug) {
    if (actor.hasCondition?.(slug)) return;
    await actor.increaseCondition?.(slug);
    record.steps.push({ kind: "condition", actor: actor.uuid, slug });
}

async function rollBludgeoning(record, token, origin, flavor) {
    const RollClass = damageRollClass();
    if (!RollClass) return;
    const before = token.actor.system?.attributes?.hp?.value ?? 0;
    const roll = await new RollClass("{(1d6)[bludgeoning]}").evaluate();
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: origin }), flavor: `<div class="nga-flavor">${esc(flavor)}</div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    await token.actor.applyDamage({ damage: roll, token, rollOptions: new Set(["origin:action:trip"]) });
    const after = token.actor.system?.attributes?.hp?.value ?? before;
    if (before > after) record.steps.push({ kind: "damage", token: token.uuid, amount: before - after });
}

/** The grapple effects one creature has on another */
function grappleEffects(targetActor, grapplerActor) {
    return (targetActor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.grapple && (!grapplerActor || e.flags[MOD].grapple.by === grapplerActor.uuid));
}

async function release(record, targetActor, grapplerActor) {
    const effects = grappleEffects(targetActor, grapplerActor);
    if (!effects.length) return false;
    for (const e of effects) record.steps.push({ kind: "restore", actor: targetActor.uuid, data: e.toObject() });
    await targetActor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id));
    return true;
}

async function grab(record, token, by, byToken, restrained, value = 1) {
    await release(record, token.actor, by);
    const slug = restrained ? "restrained" : "grabbed";
    const name = t(restrained ? "Maneuver.RestrainedBy" : "Maneuver.GrabbedBy", { name: byToken?.name ?? by.name });
    return addEffect(record, token, {
        name,
        img: restrained ? "icons/magic/control/debuff-chains-shackle-movement-red.webp" : "icons/skills/melee/unarmed-punch-fist.webp",
        slug: `${MOD}-${slug}`,
        conditions: [{ slug }],
        // until the end of the grappler's next turn
        duration: { value, unit: "rounds", expiry: "turn-end", sustained: false },
        origin: by,
        originToken: byToken,
        flags: { grapple: { by: by.uuid, token: byToken?.uuid ?? null } },
        description: t("Maneuver.GrappleText", { name: esc(byToken?.name ?? by.name) }),
    });
}

/** Squares to push: straight away from the pusher, stopping at walls and other creatures */
function pushDestination(doc, fromToken, feet) {
    const size = canvas?.grid?.size ?? doc.parent?.grid?.size ?? 100;
    const per = canvas?.scene?.grid?.distance ?? doc.parent?.grid?.distance ?? 5;
    const center = (d) => ({ x: d.x + ((d.width ?? 1) * size) / 2, y: d.y + ((d.height ?? 1) * size) / 2 });
    const a = center(fromToken);
    const b = center(doc);
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    const dx = Math.round(Math.cos(snapped));
    const dy = Math.round(Math.sin(snapped));
    let pos = { x: doc.x, y: doc.y };
    const steps = Math.floor(feet / per);
    for (let i = 0; i < steps; i++) {
        const next = { x: pos.x + dx * size, y: pos.y + dy * size };
        const from = center({ ...doc, x: pos.x, y: pos.y });
        const to = center({ ...doc, x: next.x, y: next.y });
        let blocked = false;
        try {
            blocked = !!doc.object?.checkCollision?.(to, { origin: from, type: "move", mode: "any" });
        } catch {
            blocked = false;
        }
        const w = (doc.width ?? 1) * size;
        const h = (doc.height ?? 1) * size;
        const occupied = [...(doc.parent?.tokens ?? [])].some(
            (o) => o.id !== doc.id && !o.hidden && o.x < next.x + w && o.x + (o.width ?? 1) * size > next.x && o.y < next.y + h && o.y + (o.height ?? 1) * size > next.y,
        );
        if (blocked || occupied) break;
        pos = next;
    }
    return pos;
}

async function moveTo(doc, pos) {
    const options = { [MOD]: { forced: true } };
    if (typeof doc.move === "function") {
        await doc.move({ x: pos.x, y: pos.y, action: "displace" }, { ...options, method: "api", autoRotate: false, showRuler: false });
    } else {
        await doc.update({ x: pos.x, y: pos.y }, options);
    }
}

/* -------------------------------------------- */
/*  Asking                                      */
/* -------------------------------------------- */

onAsk("ngaChoose", async ({ title, content, options }) => {
    const buttons = options.map((o, i) => ({ action: `o${i}`, label: o.label, default: i === 0, callback: () => o.value }));
    return foundry.applications.api.DialogV2.wait({ window: { title }, content: content ? `<p>${content}</p>` : "", buttons, rejectClose: false, modal: false }).catch(() => null);
});

async function choose(actor, title, content, options) {
    if (options.length === 1) return options[0].value;
    const answer = await askOwner(actor, { kind: "ngaChoose", title, content, options }, 120_000);
    return answer ?? null;
}

/* -------------------------------------------- */
/*  Results                                     */
/* -------------------------------------------- */

const RESULTS = {
    async grapple({ record, outcome, actor, token, target }) {
        if (outcome === "criticalSuccess" || outcome === "success") {
            const restrained = outcome === "criticalSuccess";
            await grab(record, target, actor, token, restrained);
            return t(restrained ? "Maneuver.Restrained" : "Maneuver.Grabbed", { target: esc(target.name), name: esc(token?.name ?? actor.name) });
        }
        const released = await release(record, target.actor, actor);
        if (outcome === "failure") return released ? t("Maneuver.Released", { target: esc(target.name) }) : null;
        const pick = await choose(target.actor, t("Maneuver.GrappleFailTitle"), t("Maneuver.GrappleFailAsk", { target: esc(target.name), name: esc(token?.name ?? actor.name) }), [
            { label: t("Maneuver.GrabBack"), value: "grab" },
            { label: t("Maneuver.KnockProne"), value: "prone" },
            { label: t("Maneuver.Neither"), value: "none" },
        ]);
        if (pick === "grab" && token) {
            // as if the target grappled you: until the end of its next turn
            await grab(record, token, target.actor, target, false, actsLaterThisRound(target.actor, target) ? 0 : 1);
            return t("Maneuver.GrabbedBack", { target: esc(target.name), name: esc(token.name) });
        }
        if (pick === "prone") {
            await addCondition(record, actor, "prone");
            return t("Maneuver.SelfProne", { name: esc(token?.name ?? actor.name) });
        }
        return released ? t("Maneuver.Released", { target: esc(target.name) }) : null;
    },

    async trip({ record, outcome, actor, token, target }) {
        if (outcome === "criticalFailure") {
            await addCondition(record, actor, "prone");
            return t("Maneuver.SelfProne", { name: esc(token?.name ?? actor.name) });
        }
        if (outcome === "failure") return null;
        await addCondition(record, target.actor, "prone");
        if (outcome === "criticalSuccess") await rollBludgeoning(record, target, actor, t("Maneuver.TripDamage"));
        return t(outcome === "criticalSuccess" ? "Maneuver.TrippedHard" : "Maneuver.Tripped", { target: esc(target.name) });
    },

    async shove({ record, outcome, actor, token, target }) {
        if (outcome === "criticalFailure") {
            await addCondition(record, actor, "prone");
            return t("Maneuver.SelfProne", { name: esc(token?.name ?? actor.name) });
        }
        if (outcome === "failure" || !token) return null;
        const max = outcome === "criticalSuccess" ? 10 : 5;
        const options = [{ label: t("Maneuver.PushFeet", { feet: max }), value: max }];
        if (max === 10) options.push({ label: t("Maneuver.PushFeet", { feet: 5 }), value: 5 });
        options.push({ label: t("Maneuver.NoPush"), value: 0 });
        const feet = Number(await choose(actor, t("Maneuver.ShoveTitle"), t("Maneuver.ShoveAsk", { target: esc(target.name) }), options)) || 0;
        if (!feet) return null;
        const pos = pushDestination(target, token, feet);
        if (pos.x === target.x && pos.y === target.y) return t("Maneuver.PushBlocked", { target: esc(target.name) });
        record.steps.push({ kind: "move", token: target.uuid, x: target.x, y: target.y });
        await moveTo(target, pos);
        const per = canvas?.scene?.grid?.distance ?? 5;
        const size = canvas?.grid?.size ?? 100;
        const moved = Math.max(Math.abs(pos.x - record.steps.at(-1).x), Math.abs(pos.y - record.steps.at(-1).y)) / size * per;
        return t("Maneuver.Pushed", { target: esc(target.name), feet: Math.round(moved) });
    },

    async disarm({ record, outcome, actor, token, target }) {
        if (outcome === "criticalFailure") {
            await addEffect(record, token ?? tokenOf(actor), {
                name: t("Maneuver.DisarmFumble"),
                img: "icons/skills/melee/weapons-crossed-swords-white-blue.webp",
                slug: `${MOD}-disarm-fumble`,
                conditions: [{ slug: "off-guard" }],
                duration: { value: 1, unit: "rounds", expiry: "turn-start", sustained: false },
                origin: actor,
                originToken: token,
            });
            return t("Maneuver.SelfOffGuard", { name: esc(token?.name ?? actor.name) });
        }
        if (outcome === "failure") return null;
        const held = (target.actor.itemTypes?.weapon ?? []).filter((w) => w.system?.equipped?.carryType === "held");
        // an NPC's attacks (its weapons may only be written as attacks)
        const strikes = target.actor.itemTypes?.melee ?? [];
        const items = [...held, ...strikes];
        if (!items.length) return t("Maneuver.NothingHeld", { target: esc(target.name) });
        const id = await choose(actor, t("Maneuver.DisarmTitle"), t("Maneuver.DisarmAsk", { target: esc(target.name) }), items.map((i) => ({ label: i.name, value: i.id })));
        const item = items.find((i) => i.id === id);
        if (!item) return null;
        if (outcome === "criticalSuccess") {
            if (item.type !== "weapon") return t("Maneuver.DropByHand", { target: esc(target.name), item: esc(item.name) });
            record.steps.push({ kind: "carry", item: item.uuid, carryType: item.system.equipped.carryType, handsHeld: item.system.equipped.handsHeld ?? 0 });
            await item.update({ "system.equipped.carryType": "dropped", "system.equipped.handsHeld": 0 });
            return t("Maneuver.Dropped", { target: esc(target.name), item: esc(item.name) });
        }
        // until the end of the target's turn: timed from the target
        await addEffect(record, target, {
            name: t("Maneuver.WeakGrip", { item: item.name }),
            img: "icons/skills/melee/hand-grip-sword-red.webp",
            slug: `${MOD}-weakened-grip`,
            rules: [{ key: "FlatModifier", selector: `${item.id}-attack`, type: "circumstance", value: -2, label: t("Maneuver.WeakGripLabel") }],
            duration: { value: actsLaterThisRound(target.actor, target) ? 0 : 1, unit: "rounds", expiry: "turn-end", sustained: false },
            origin: actor,
            originToken: token,
            timedFrom: "target",
            description: t("Maneuver.WeakGripText", { item: esc(item.name), name: esc(token?.name ?? actor.name) }),
        });
        return t("Maneuver.Weakened", { target: esc(target.name), item: esc(item.name) });
    },
};

/** Take back what a result did */
async function undo(record) {
    for (const step of [...record.steps].reverse()) {
        try {
            if (step.kind === "item") {
                const actor = docOf(step.actor);
                if (actor?.items?.get?.(step.id)) await actor.deleteEmbeddedDocuments("Item", [step.id]);
            } else if (step.kind === "restore") {
                const actor = docOf(step.actor);
                if (actor) await actor.createEmbeddedDocuments("Item", [step.data], { keepId: true });
            } else if (step.kind === "condition") {
                const actor = docOf(step.actor);
                if (actor?.hasCondition?.(step.slug)) await actor.decreaseCondition?.(step.slug, { forceRemove: true });
            } else if (step.kind === "move") {
                const tok = docOf(step.token);
                if (tok) await moveTo(tok, { x: step.x, y: step.y });
            } else if (step.kind === "damage") {
                const tok = docOf(step.token);
                if (tok) await healToken(tok, step.amount);
            } else if (step.kind === "carry") {
                const item = docOf(step.item);
                if (item) await item.update({ "system.equipped.carryType": step.carryType, "system.equipped.handsHeld": step.handsHeld });
            }
        } catch (err) {
            warn("Could not take back", err);
        }
    }
}

/** GM: a Grapple, Trip, Shove or Disarm check was rolled (or its result changed) */
export async function onCheck(message, { changed = false } = {}) {
    if (!on() || !isActiveGM()) return;
    const action = maneuverOf(message);
    if (!action) return;
    const ctx = message.flags.pf2e.context;
    if (message.flags?.[MOD]?.flatCheck && message.flags[MOD].flatCheck.passed === false) {
        await resolve({ action, outcome: null, messageId: message.id, actor: message.actor, token: message.token ?? tokenOf(message.actor), target: targetTokenOf(message), isReroll: !!ctx.isReroll, changed });
        return;
    }
    await resolve({ action, outcome: ctx.outcome, messageId: message.id, actor: message.actor, token: message.token ?? tokenOf(message.actor), target: targetTokenOf(message), isReroll: !!ctx.isReroll, changed });
}

/**
 * GM: apply a maneuver's result (also used for spells that make one, like Telekinetic Maneuver). A null outcome only
 * takes back an earlier result. Resolves to the text posted, or null.
 */
export async function resolve({ action, outcome, messageId, actor, token = null, target = null, isReroll = false, changed = false }) {
    if (!isActiveGM() || !actor || !RESULTS[action]) return null;
    token ??= tokenOf(actor);
    const key = `${actor.uuid}|${action}|${target?.uuid ?? "-"}`;
    const prev = applied.get(key);
    if (prev) {
        const same = prev.messageId === messageId;
        if (same && !changed) return null;
        if (same || isReroll) {
            if (prev.outcome === outcome && same) return null;
            await undo(prev);
        }
    }
    const record = { messageId, outcome, steps: [], at: Date.now() };
    applied.set(key, record);
    if (!DEGREES.includes(outcome)) return null;
    // Everything but a critical failure needs the target
    if (!target && outcome !== "criticalFailure") return null;
    if (target && target.actor === actor) return null;
    try {
        const text = await RESULTS[action]({ record, outcome, actor, token, target });
        if (text) await announce(text, actor);
        return text ?? null;
    } catch (err) {
        warn(action, err);
        return null;
    }
}

/** GM: a check card changed (the GM adjusted it) */
export async function onUpdate(message, changes) {
    if (!changes?.flags?.pf2e?.context?.outcome && !changes?.rolls) return;
    await onCheck(message, { changed: true });
}

/** GM: a creature that has another grabbed or restrained moved itself: the grapple ends */
export async function onTokenMoved(doc, changes, options) {
    if (!on() || !isActiveGM() || !doc.actor) return;
    if (!("x" in changes || "y" in changes) || options?.[MOD]?.forced) return;
    const method = doc.movement?.method ?? null;
    if (method && !["dragging", "keyboard"].includes(method)) return;
    const by = doc.actor.uuid;
    for (const tok of doc.parent?.tokens ?? []) {
        const effects = (tok.actor?.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.grapple?.by === by);
        if (!effects.length) continue;
        await tok.actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id)).catch(() => {});
        await announce(t("Maneuver.MovedAway", { name: esc(doc.name), target: esc(tok.name) }), doc.actor);
    }
}

/** GM: a successful Escape ends the grapples on the creature */
export async function onEscape(message) {
    if (!on() || !isActiveGM()) return;
    const ctx = message.flags?.pf2e?.context;
    if (!["skill-check", "attack-roll", "check"].includes(ctx?.type) || !(ctx.options ?? []).includes("action:escape")) return;
    if (!["success", "criticalSuccess"].includes(ctx.outcome)) return;
    const actor = message.actor;
    const effects = grappleEffects(actor, null);
    if (!effects.length) return;
    await actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id)).catch(() => {});
    await announce(t("Maneuver.Escaped", { name: esc(message.token?.name ?? actor.name) }), actor);
}

export { pushDestination, moveTo, actsLaterThisRound, grappleEffects };
export const _test = { pushDestination, RESULTS, applied, grappleEffects };
