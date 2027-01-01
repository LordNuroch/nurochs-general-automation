/**
 * Where effects and conditions came from, and the DC of a condition.
 *
 * - Sources: every condition or effect on a creature can say who gave it (and with what). Effects carry it in their
 *   context; conditions this module applies get it stored; any other condition is matched to the chat message that
 *   caused it (a save the creature just rolled, or a check made against it). Hovering an effect in PF2e's effect panel
 *   shows "From: Valeros (Grapple)"; clicking the name pings that creature. The Alt-hover lines use it too.
 * - Condition DCs: a condition caused by a save keeps that save's DC. Sickened gets a Retch button in its tooltip: one
 *   action, a Fortitude save against the stored DC (the GM is asked for it if nobody knows it); a success lowers
 *   sickened by 1, a critical success by 2.
 */

import { MOD, t, esc, warn, setting, isActiveGM, onGM, asGM, note } from "./util.js";

const on = (key) => setting("enabled") !== false && setting(key) !== false;
const quiet = (uuid) => {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
};
/** How far back a chat message can be the cause of a new condition */
const WINDOW_MS = 60_000;
const LOOK_BACK = 15;

/* -------------------------------------------- */
/*  Reading a source                            */
/* -------------------------------------------- */

/**
 * Where an effect or condition came from: { actor, token, item, dc } as uuids and names, or null.
 * Checks, in order: the source stored by this module, the effect's own context, the effect that granted it.
 */
export function sourceOf(item, depth = 0) {
    if (!item || depth > 3) return null;
    const stored = item.flags?.[MOD]?.source;
    if (stored?.actor || stored?.token || typeof stored?.dc === "number") return { ...stored };
    const grapple = item.flags?.[MOD]?.grapple;
    const origin = item.system?.context?.origin;
    if (grapple?.by || origin?.actor) {
        const itemDoc = quiet(origin?.item);
        return {
            actor: grapple?.by ?? origin.actor,
            token: grapple?.token ?? origin?.token ?? null,
            item: itemDoc?.name ?? null,
            dc: null,
        };
    }
    // a condition granted by an effect: that effect's source
    const parentId = item.flags?.pf2e?.grantedBy?.id;
    const parent = parentId ? item.actor?.items?.get?.(parentId) : null;
    if (parent && parent !== item) {
        const found = sourceOf(parent, depth + 1);
        if (found) return { ...found, item: found.item ?? parent.name };
    }
    return null;
}

/** The DC stored for a condition (or the effect that granted it), or null */
export function dcOf(item) {
    const s = sourceOf(item);
    return typeof s?.dc === "number" ? s.dc : null;
}

/* -------------------------------------------- */
/*  Recording a source                          */
/* -------------------------------------------- */

/** GM: store where a condition came from (merged with what's already known) */
export async function recordSource(condition, source) {
    if (!condition?.update || !source) return;
    const clean = {
        actor: source.actor ?? null,
        token: source.token ?? null,
        item: source.item ?? null,
        dc: typeof source.dc === "number" ? source.dc : null,
    };
    await condition.update({ [`flags.${MOD}.source`]: clean }).catch((err) => warn("Source", err));
}

/** GM: the condition of this slug on an actor, then store its source */
export async function recordConditionSource(actor, slug, source) {
    if (!on("effectSources") && !on("conditionDC")) return;
    const condition = actor?.itemTypes?.condition?.find((c) => c.slug === slug && !c.isLocked && !c.flags?.pf2e?.grantedBy);
    if (!condition) return;
    // the DC comes from the save that caused it, when there was one
    const dc = typeof source?.dc === "number" ? source.dc : guessSource(actor)?.dc ?? null;
    await recordSource(condition, { ...source, dc });
}

/** The token uuid of a message's speaker */
function speakerToken(message) {
    const s = message.speaker ?? {};
    return s.scene && s.token ? `Scene.${s.scene}.Token.${s.token}` : null;
}

/**
 * The chat message most likely to have caused a new condition on this actor: a save it rolled (from a spell card,
 * or one of this module's save cards), or a check someone made against it. Returns a source or null.
 */
export function guessSource(actor, { messages = game.messages?.contents ?? [], nowMs = Date.now() } = {}) {
    if (!actor) return null;
    const tokenIds = new Set((actor.getActiveTokens?.(false, true) ?? []).map((tk) => tk.id));
    const recent = messages.slice(-LOOK_BACK).reverse();
    for (const message of recent) {
        if (typeof message.timestamp === "number" && nowMs - message.timestamp > WINDOW_MS) break;
        // one of this module's save cards with this creature's save on it
        const saves = message.flags?.[MOD]?.saves ?? {};
        const mine = Object.entries(saves).find(([id]) => tokenIds.has(id));
        if (mine) {
            return {
                actor: message.speaker?.actor ? `Actor.${message.speaker.actor}` : null,
                token: speakerToken(message),
                item: message.item?.name ?? null,
                dc: typeof mine[1]?.dc === "number" ? mine[1].dc : null,
            };
        }
        const ctx = message.flags?.pf2e?.context;
        if (!ctx) continue;
        const roller = message.actor ?? null;
        // a save this creature rolled against something
        if (ctx.type === "saving-throw" && roller?.uuid === actor.uuid) {
            const origin = ctx.origin ?? message.flags?.pf2e?.origin ?? null;
            const originItem = quiet(origin?.item ?? origin?.uuid);
            if (!origin?.actor && typeof ctx.dc?.value !== "number") continue;
            return {
                actor: origin?.actor ?? null,
                token: origin?.token ?? null,
                item: originItem?.name ?? null,
                dc: typeof ctx.dc?.value === "number" ? ctx.dc.value : null,
            };
        }
        // a check or Strike someone made against this creature (Grapple, Trip, Demoralize…)
        if (ctx.target?.actor === actor.uuid && roller && roller.uuid !== actor.uuid) {
            return {
                actor: roller.uuid,
                token: speakerToken(message),
                item: message.item?.name ?? actionName(ctx.options ?? []),
                dc: null,
            };
        }
    }
    return null;
}

function actionName(options) {
    const slug = options.map((o) => o.match(/^action:([a-z0-9-]+)$/)).find((m) => m && m[1] !== "cost")?.[1];
    if (!slug) return null;
    const action = game.pf2e?.actions?.get?.(slug);
    return action?.name ? game.i18n.localize(action.name) : slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** GM: a condition was created: if nobody said where it came from, match it to the message that caused it */
export async function onConditionCreated(item) {
    if (!isActiveGM() || item?.type !== "condition" || !item.actor) return;
    if (!on("effectSources") && !on("conditionDC")) return;
    if (item.flags?.pf2e?.grantedBy || item.flags?.[MOD]?.source) return;
    // this module records its own conditions right after creating them: give it a moment
    await new Promise((r) => setTimeout(r, 50));
    const fresh = item.actor.items?.get?.(item.id) ?? item;
    if (fresh.flags?.[MOD]?.source) return;
    const guess = guessSource(item.actor);
    if (guess) await recordSource(fresh, guess);
}

/* -------------------------------------------- */
/*  Who can see what                            */
/* -------------------------------------------- */

/** The source's name as this user may see it */
export function sourceName(source) {
    const tokenDoc = quiet(source?.token);
    const actor = quiet(source?.actor) ?? tokenDoc?.actor ?? null;
    if (!tokenDoc && !actor) return null;
    if (game.user?.isGM) return tokenDoc?.name ?? actor?.name ?? null;
    if (tokenDoc && (tokenDoc.hidden || tokenDoc.playersCanSeeName === false)) return t("Sources.Unknown");
    return tokenDoc?.name ?? actor?.name ?? null;
}

/** Whether this user may see a source's DC (PF2e's rule: the GM, a player-owned source, or "show DCs") */
export function dcVisible(source) {
    if (game.user?.isGM) return true;
    if (game.pf2e?.settings?.metagame?.dcs) return true;
    const actor = quiet(source?.actor) ?? quiet(source?.token)?.actor ?? null;
    return !!actor?.hasPlayerOwner;
}

/* -------------------------------------------- */
/*  The effect panel tooltip                    */
/* -------------------------------------------- */

/** Add "From …", the DC and (for sickened) Retch to an effect tooltip */
export function decorateTooltip(content) {
    if (!content?.dataset?.itemUuid || content.querySelector(".nga-source")) return;
    const item = quiet(content.dataset.itemUuid);
    if (!item) return;
    const source = sourceOf(item);
    const lines = [];
    if (source && on("effectSources")) {
        const name = sourceName(source);
        if (name) {
            const what = source.item && source.item !== item.name ? ` <span class="nga-muted">(${esc(source.item)})</span>` : "";
            const canPing = !!quiet(source.token)?.object && name !== t("Sources.Unknown");
            lines.push(`<div class="nga-source-line"><i class="fa-solid fa-arrow-right-to-bracket"></i> ${esc(t("Sources.From"))} ${canPing ? `<a class="nga-source-ping" data-tooltip="${esc(t("Sources.Ping"))}">${esc(name)}</a>` : `<strong>${esc(name)}</strong>`}${what}</div>`);
        }
    }
    const dc = typeof source?.dc === "number" && on("conditionDC") ? source.dc : null;
    if (dc !== null && dcVisible(source)) lines.push(`<div class="nga-source-line"><i class="fa-solid fa-bullseye"></i> ${esc(t("Sources.DC", { dc }))}</div>`);
    if (item.type === "condition" && item.slug === "sickened" && on("conditionDC") && item.actor?.isOwner) {
        const label = dc !== null && dcVisible(source) ? t("Sources.RetchDC", { dc }) : t("Sources.Retch");
        lines.push(`<a class="nga-retch inline-check"><i class="fa-solid fa-dice-d20 icon"></i> <span class="label">${esc(label)}</span></a>`);
    }
    if (!lines.length) return;
    const box = document.createElement("div");
    box.className = "nga-source";
    box.innerHTML = lines.join("");
    box.querySelector(".nga-source-ping")?.addEventListener("click", (event) => {
        event.preventDefault();
        const token = quiet(source.token)?.object;
        if (!token) return;
        canvas.ping?.(token.center);
        canvas.animatePan?.({ x: token.center.x, y: token.center.y });
    });
    box.querySelector(".nga-retch")?.addEventListener("click", (event) => {
        event.preventDefault();
        retch(item).catch((err) => warn("Retch", err));
    });
    const anchor = content.querySelector(".instructions") ?? content.querySelector(".description");
    if (anchor) anchor.before(box);
    else content.append(box);
}

let observer = null;
/** Watch for PF2e's effect tooltips */
export function watchTooltips() {
    if (observer || typeof MutationObserver === "undefined" || !document?.body) return;
    observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (!(node instanceof HTMLElement)) continue;
                const found = node.matches?.(".content[data-item-uuid]") ? [node] : node.querySelectorAll?.(".content[data-item-uuid]") ?? [];
                for (const el of found) {
                    try {
                        decorateTooltip(el);
                    } catch (err) {
                        warn("Effect tooltip", err);
                    }
                }
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
}

/* -------------------------------------------- */
/*  Retch                                       */
/* -------------------------------------------- */

/** How far a Retch save lowers sickened */
export function retchDrop(degree) {
    return degree === 3 ? 2 : degree === 2 ? 1 : 0;
}

/** Spend an action retching: a Fortitude save against the DC of what made the creature sickened */
export async function retch(condition) {
    const actor = condition?.actor;
    if (!actor) return null;
    let dc = dcOf(condition);
    if (dc === null) {
        dc = await asGM({ action: "ngaRetchDC", condition: condition.uuid });
        if (typeof dc !== "number") {
            ui.notifications?.info(t("Sources.NoDC"));
            return null;
        }
    }
    const source = sourceOf(condition);
    const stat = actor.saves?.fortitude ?? actor.getStatistic?.("fortitude");
    if (!stat) return null;
    let degree = null;
    const roll = await stat.roll({
        dc: { value: dc, visible: dcVisible(source) },
        extraRollOptions: ["action:retch", "action:cost:1"],
        label: t("Sources.RetchLabel"),
        callback: (_r, outcome) => {
            degree = ["criticalFailure", "failure", "success", "criticalSuccess"].indexOf(outcome);
        },
    });
    if ((degree === null || degree < 0) && typeof roll?.degreeOfSuccess === "number") degree = roll.degreeOfSuccess;
    if (degree === null || degree < 0) return null;
    const drop = retchDrop(degree);
    const before = condition.value ?? condition.system?.value?.value ?? 1;
    for (let i = 0; i < drop; i++) await actor.decreaseCondition?.("sickened");
    if (drop) {
        const after = Math.max(0, before - drop);
        await note(t(after ? "Sources.RetchLower" : "Sources.RetchGone", { name: esc(actor.name), value: after }), { actor });
    }
    return degree;
}

/** GM: nobody knows the DC of what made a creature sickened: ask the GM, and keep the answer */
onGM("ngaRetchDC", async ({ condition }) => {
    const doc = await fromUuid(condition).catch(() => null);
    if (!doc) return null;
    const known = dcOf(doc);
    if (known !== null) return known;
    const value = await foundry.applications.api.DialogV2.prompt({
        window: { title: t("Sources.AskDCTitle", { name: doc.actor?.name ?? "" }), icon: "fa-solid fa-bullseye" },
        content: `<p>${esc(t("Sources.AskDC", { name: doc.actor?.name ?? "" }))}</p><input type="number" name="dc" min="1" max="60" autofocus>`,
        ok: { label: t("Sources.AskDCOk"), callback: (_e, button) => Number(button.form.elements.dc.value) || null },
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (typeof value !== "number") return null;
    const prior = sourceOf(doc) ?? {};
    await recordSource(doc, { ...prior, dc: value });
    return value;
});

/* -------------------------------------------- */
/*  Relationships for the hover lines           */
/* -------------------------------------------- */

/** Effects and conditions on an actor with their source token uuid: [{ item, token }] */
export function sourcedItems(actor) {
    const list = [];
    for (const item of [...(actor?.itemTypes?.effect ?? []), ...(actor?.itemTypes?.condition ?? [])]) {
        if (item.type === "effect" && item.system?.unidentified && !game.user?.isGM) continue;
        // a condition granted by an effect is shown through that effect
        if (item.type === "condition" && item.flags?.pf2e?.grantedBy) continue;
        const s = sourceOf(item);
        if (s?.token) list.push({ item, token: s.token });
    }
    return list;
}

export const _test = { sourceOf, dcOf, guessSource, retchDrop, sourcedItems, decorateTooltip };
