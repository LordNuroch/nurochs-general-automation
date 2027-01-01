/**
 * Exploration and encounter conveniences:
 *
 * - Exploration activities (chosen on the party or character sheet) show as effects on the token; Scout and Follow
 *   the Expert use the system's own effects. Avoid Notice rolls Stealth and Search rolls Perception when chosen
 *   (secretly, if set). They can be cleared when an encounter starts and after resting for the night.
 * - The last Stealth (Avoid Notice, Hide, Sneak) result is used as initiative when an encounter starts.
 * - The GM can have NPC sheets open on their turns, and shared party vision turned off during encounters.
 * - Fast healing and regeneration apply as time passes outside encounters.
 * - A ping button on chat cards; lines from an effect's source to the creature that has it; heightened spells marked
 *   on the character sheet.
 */

import * as Sources from "./sources.js";
import { MOD, setting, t, warn, esc, isActiveGM, tokenOf, slugOf, healToken } from "./util.js";

const on = (key) => setting("enabled") !== false && setting(key) === true;
const EXPLORE = "nga-exploration";
const SYSTEM_EFFECTS = {
    scout: "Compendium.pf2e.other-effects.Item.Effect: Scout",
    "follow-the-expert": "Compendium.pf2e.other-effects.Item.Effect: Follow the Expert",
};

/* -------------------------------------------- */
/*  Exploration activities                      */
/* -------------------------------------------- */

function activitiesOf(actor) {
    return (actor?.system?.exploration ?? []).map((id) => actor.items.get(id)).filter(Boolean);
}

/** GM: a character's exploration activities changed: effects follow, and new ones roll */
export async function onActorUpdate(actor, changes) {
    if (setting("enabled") === false || !setting("explorationEffects") || !isActiveGM()) return;
    if (actor?.type !== "character" || !foundry.utils.hasProperty(changes, "system.exploration")) return;
    const activities = activitiesOf(actor);
    const wanted = new Map(activities.map((a) => [slugOf(a), a]));
    const existing = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.[EXPLORE]);
    const gone = existing.filter((e) => !wanted.has(e.flags[MOD][EXPLORE]));
    if (gone.length) await actor.deleteEmbeddedDocuments("Item", gone.map((e) => e.id)).catch(() => {});
    const have = new Set(existing.map((e) => e.flags[MOD][EXPLORE]));
    const fresh = [];
    for (const [slug, action] of wanted) {
        if (have.has(slug)) continue;
        fresh.push(slug);
        const systemUuid = SYSTEM_EFFECTS[slug];
        const doc = systemUuid ? await fromUuid(systemUuid).catch(() => null) : null;
        const data = doc?.toObject?.() ?? {
            type: "effect",
            name: t("Exploration.Effect", { name: action.name }),
            img: action.img,
            system: { description: { value: action.system?.description?.value ?? "" }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, tokenIcon: { show: true }, rules: [] },
        };
        data.flags = { ...(data.flags ?? {}), [MOD]: { ...(data.flags?.[MOD] ?? {}), [EXPLORE]: slug } };
        await actor.createEmbeddedDocuments("Item", [data]).catch((err) => warn("Exploration effect", err));
    }
    if (fresh.length && setting("explorationRoll")) for (const slug of fresh) await rollFor(actor, slug);
}

/** Avoid Notice: Stealth; Search: Perception (secret if set) */
async function rollFor(actor, slug) {
    const stat = slug === "avoid-notice" ? actor.skills?.stealth : slug === "search" ? actor.perception : null;
    if (!stat?.roll) return;
    try {
        await stat.roll({ extraRollOptions: [`action:${slug}`, "exploration"], skipDialog: true, rollMode: setting("explorationRollSecret") ? "blindroll" : undefined, messageMode: setting("explorationRollSecret") ? "blind" : undefined });
    } catch (err) {
        warn("Exploration roll", err);
    }
}

async function clearExploration(actor) {
    if (!actor?.system?.exploration?.length) return;
    await actor.update({ "system.exploration": [] }).catch(() => {});
    const effects = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.[EXPLORE]);
    if (effects.length) await actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id)).catch(() => {});
}

/** GM: the party rested */
export async function onRest(actor) {
    if (on("explorationClearOnRest") && isActiveGM()) await clearExploration(actor);
}

/* -------------------------------------------- */
/*  Stealth as initiative                       */
/* -------------------------------------------- */

/** GM: a Stealth roll (Avoid Notice, Hide, Sneak) is remembered */
export async function onCheck(message) {
    if (!on("stealthInitiative") || !isActiveGM()) return;
    const ctx = message.flags?.pf2e?.context ?? {};
    if (ctx.type !== "skill-check" || !(ctx.domains ?? []).includes("stealth") || !message.actor) return;
    const total = message.rolls?.[0]?.total;
    if (typeof total !== "number") return;
    await message.actor.setFlag(MOD, "lastStealth", { total, time: game.time?.worldTime ?? 0 }).catch(() => {});
}

/** GM: an encounter started */
export async function onCombatStart(combat) {
    if (setting("enabled") === false || !isActiveGM()) return;
    for (const c of combat.combatants ?? []) {
        const actor = c.actor;
        if (!actor) continue;
        if (on("explorationClearOnCombat")) await clearExploration(actor);
        const last = actor.getFlag?.(MOD, "lastStealth");
        if (on("stealthInitiative") && last && c.initiative === null && (game.time.worldTime - last.time) <= 600) {
            await combat.setInitiative(c.id, last.total).catch(() => {});
        }
    }
    if (on("partyVisionToggle")) await game.settings.set("pf2e", "metagame_partyVision", false).catch(() => {});
}

export async function onCombatEnd() {
    if (on("partyVisionToggle") && isActiveGM()) await game.settings.set("pf2e", "metagame_partyVision", true).catch(() => {});
}

/** GM's client: open the sheet of the NPC whose turn it is */
let openSheet = null;
export function onTurnChange(combat) {
    if (!on("openNpcSheets") || !game.user.isGM || !combat?.started) return;
    const actor = combat.combatant?.actor;
    if (openSheet && openSheet !== actor?.sheet) openSheet.close?.().catch?.(() => {});
    openSheet = null;
    if (actor && actor.type === "npc" && !actor.hasPlayerOwner) {
        actor.sheet?.render(true);
        openSheet = actor.sheet;
    }
}

/* -------------------------------------------- */
/*  Fast healing as time passes                 */
/* -------------------------------------------- */

/** GM: time passed outside an encounter: fast healing and regeneration for each round's worth */
export async function onTimePassed(delta) {
    if (!on("fastHealingTime") || !isActiveGM() || !(delta >= 6) || game.combat?.started) return;
    const rounds = Math.floor(delta / 6);
    for (const scene of [canvas?.scene].filter(Boolean)) {
        for (const token of scene.tokens) {
            const actor = token.actor;
            const hp = actor?.system?.attributes?.hp;
            if (!hp || hp.value <= 0 || hp.value >= hp.max) continue;
            const per = (actor.rules ?? []).filter((r) => r.key === "FastHealing" && !r.ignored).reduce((a, r) => a + (Number(r.value) || 0), 0);
            if (per > 0) await healToken(token, Math.min(per * rounds, hp.max - hp.value)).catch(() => {});
        }
    }
}

/* -------------------------------------------- */
/*  Ping button, effect lines, heightened spells */
/* -------------------------------------------- */

/** A ping button on chat cards with a speaker token */
export function onRenderMessage(message, html) {
    if (!on("pingButton")) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const header = root?.querySelector?.(".message-header .message-sender, .message-header h4, header .message-sender");
    const tokenId = message.speaker?.token;
    if (!header || !tokenId || root.querySelector(".nga-ping")) return;
    const button = document.createElement("a");
    button.className = "nga-ping";
    button.dataset.tooltip = t("Encounter.Ping");
    button.innerHTML = `<i class="fa-solid fa-location-crosshairs"></i>`;
    button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const token = canvas?.tokens?.get?.(tokenId);
        if (!token) return ui.notifications?.info(t("Encounter.NotHere"));
        canvas.ping?.(token.center, { pull: event.shiftKey });
        canvas.animatePan?.({ x: token.center.x, y: token.center.y });
    });
    header.append(" ", button);
}

let lines = null;
function clearLines() {
    lines?.destroy?.({ children: true });
    lines = null;
}
/** Lines from where a token's effects came from, and to what it's doing to others (with Alt held, or always) */
export function onHoverToken(token, hovered) {
    clearLines();
    const mode = setting("effectLines") ?? "alt";
    if (!hovered || mode === "off" || setting("enabled") === false) return;
    const alt = game.keyboard?.isModifierActive?.("Alt") ?? false;
    if (mode === "alt" && !alt) return;
    const pairs = relationsOf(token);
    if (!pairs.length) return;
    const g = new PIXI.Graphics();
    for (const { from, to, names, incoming } of pairs) {
        const color = incoming ? 0xe0b45c : 0x5cc8e0;
        g.lineStyle(3, color, 0.85).moveTo(from.center.x, from.center.y).lineTo(to.center.x, to.center.y);
        g.beginFill(color, 0.9).drawCircle(from.center.x, from.center.y, 6).endFill();
        const label = names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
        const text = lineLabel(label, color);
        if (text) {
            text.anchor?.set?.(0.5, 0.5);
            text.position.set((from.center.x + to.center.x) / 2, (from.center.y + to.center.y) / 2);
            g.addChild(text);
        }
    }
    lines = g;
    (canvas.controls ?? canvas.interface ?? canvas.stage).addChild(g);
}

/** A label for a line, if the canvas can draw text */
function lineLabel(label, color) {
    const Text = foundry.canvas?.containers?.PreciseText ?? globalThis.PreciseText ?? PIXI.Text;
    if (!Text || !label) return null;
    try {
        const style = Text.getTextStyle?.({ fontSize: 16, fill: color, strokeThickness: 4 }) ?? { fontSize: 16, fill: color, stroke: 0x000000, strokeThickness: 4 };
        return new Text(label, style);
    } catch {
        return null;
    }
}

/**
 * The lines for a hovered token: from each creature that gave it an effect or condition (incoming), and to each
 * creature it gave one (outgoing), with the effects' names. Only tokens this user can see.
 */
export function relationsOf(token) {
    const out = new Map();
    const add = (from, to, name, incoming) => {
        if (!from || !to || from === to || from.visible === false || to.visible === false) return;
        const key = `${from.id}>${to.id}`;
        const entry = out.get(key) ?? { from, to, names: [], incoming };
        if (name && !entry.names.includes(name)) entry.names.push(name);
        out.set(key, entry);
    };
    const uuid = token.document?.uuid ?? null;
    for (const { item, token: from } of Sources.sourcedItems(token.actor)) add(quietUuid(from)?.object, token, item.name, true);
    for (const other of canvas.tokens?.placeables ?? []) {
        if (other === token || !other.actor) continue;
        for (const { item, token: from } of Sources.sourcedItems(other.actor)) if (from === uuid) add(token, other, item.name, false);
    }
    return [...out.values()];
}
function quietUuid(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

/** Heightened spells on the character sheet */
export function onRenderSheet(sheet, html) {
    if (!on("highlightHeightened")) return;
    const root = html instanceof HTMLElement ? html : html?.[0] ?? sheet.element;
    for (const li of root?.querySelectorAll?.("li[data-item-type=spell][data-cast-rank]") ?? []) {
        const spell = sheet.actor?.items?.get?.(li.dataset.itemId);
        const base = spell?.baseRank ?? spell?.system?.level?.value;
        const cast = Number(li.dataset.castRank);
        if (!spell || spell.isCantrip || !(cast > base) || li.querySelector(".nga-heightened")) continue;
        const tag = document.createElement("span");
        tag.className = "nga-heightened";
        tag.textContent = t("Encounter.Heightened", { rank: cast });
        li.querySelector(".item-name h4, .item-name")?.append(tag);
        li.classList.add("nga-heightened-row");
    }
}

export const _test = { activitiesOf, rollFor, esc, tokenOf };
