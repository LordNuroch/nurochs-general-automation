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
/** Lines from where a token's effects came from (with Alt held, or always) */
export function onHoverToken(token, hovered) {
    clearLines();
    const mode = setting("effectLines") ?? "alt";
    if (!hovered || mode === "off" || setting("enabled") === false) return;
    const alt = game.keyboard?.isModifierActive?.("Alt") ?? false;
    if (mode === "alt" && !alt) return;
    const g = new PIXI.Graphics();
    let drew = false;
    for (const effect of token.actor?.itemTypes?.effect ?? []) {
        const originUuid = effect.system?.context?.origin?.token;
        if (!originUuid) continue;
        const origin = fromUuidSync(originUuid)?.object;
        if (!origin || origin === token) continue;
        g.lineStyle(3, 0xe0b45c, 0.85).moveTo(origin.center.x, origin.center.y).lineTo(token.center.x, token.center.y);
        g.beginFill(0xe0b45c, 0.9).drawCircle(origin.center.x, origin.center.y, 6).endFill();
        drew = true;
    }
    if (!drew) return;
    lines = g;
    (canvas.controls ?? canvas.interface ?? canvas.stage).addChild(g);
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
