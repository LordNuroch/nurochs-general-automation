/**
 * Aura rings.
 *
 * - Spell auras you can see: a spell aura from General Automation that marks its range (Repulsion, Overflowing Sorrow,
 *   Destructive Aura…) is drawn as a ring around its caster at all times. The system only draws aura rings in an
 *   encounter or when the token is hovered or selected; while it does, this ring steps aside so there aren't two.
 * - Hide an aura (GM): the token HUD gets an "Aura visibility" button listing the creature's auras (its abilities', its
 *   effects', spell auras). Each can be shown, hidden from players (the GM still sees it) or hidden for everyone. Hiding
 *   takes away the ring, the texture and the hover highlight; the aura still works.
 */

import { MOD, setting, t, warn, esc } from "./util.js";

const HIDE_FLAG = "hiddenAuras"; // on the actor: { slug: "players" | "all" }
const RING_COLOR = 0x9b7bd8;

const spellRingsOn = () => setting("enabled") !== false && setting("spellAuraRings") !== false;
const visibilityOn = () => setting("enabled") !== false && setting("auraVisibility") !== false;

/** How this creature's aura is hidden: null, "players" or "all" */
export function hiddenMode(actor, slug) {
    const mode = actor?.flags?.[MOD]?.[HIDE_FLAG]?.[slug] ?? null;
    return mode === "players" || mode === "all" ? mode : null;
}
const hiddenHere = (actor, slug) => {
    const mode = visibilityOn() ? hiddenMode(actor, slug) : null;
    return mode === "all" || (mode === "players" && !game.user.isGM);
};

/** The system shows this token's aura borders right now (the same test it uses) */
function systemShowsAura(token) {
    const scene = canvas?.scene;
    const encounter = !!token?.combatant?.encounter?.active;
    return !!scene && scene.canHaveAuras !== false && !!scene.tokenVision && scene.isInFocus !== false &&
        (game.user.isGM || token.actor?.alliance === "party") &&
        (token.controlled || token.hover || token.layer?.highlightObjects || encounter);
}

/** The slug of the Aura rule a spell aura's effect carries */
const ringSlug = (effect) => effect.system?.rules?.find?.((r) => r.key === "Aura")?.slug ?? `nga-${String(effect.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

/** The spell auras on this actor that show a ring: [{ id, slug, name, radius }] */
export function spellRings(actor) {
    return (actor?.itemTypes?.effect ?? [])
        .filter((e) => e.flags?.[MOD]?.spellAura?.ring && Number(e.flags[MOD].spellAura.radius) > 0)
        .map((e) => ({ id: e.id, slug: ringSlug(e), name: e.name, radius: Number(e.flags[MOD].spellAura.radius) }));
}

/** refreshToken: this token's spell aura rings, and the hidden auras */
export function refresh(token) {
    if (token && typeof token.addChild !== "function") token = token.object ?? null;
    if (!token || typeof token.addChild !== "function") return;
    try {
        drawSpellRings(token);
        hideAuras(token);
    } catch (err) {
        warn("Aura rings", err);
    }
}

function drawSpellRings(token) {
    const actor = token.actor;
    token.ngaSpellRings ??= new Map();
    const wanted = spellRingsOn() && !token.document?.hidden && !systemShowsAura(token) ? spellRings(actor).filter((r) => !hiddenHere(actor, r.slug)) : [];
    const keep = new Set(wanted.map((r) => r.id));
    for (const [id, ring] of token.ngaSpellRings) {
        if (keep.has(id) && !ring.destroyed) continue;
        ring.destroy?.();
        token.ngaSpellRings.delete(id);
    }
    const size = canvas.grid.size;
    for (const r of wanted) {
        let ring = token.ngaSpellRings.get(r.id);
        if (!ring) {
            ring = new PIXI.Graphics();
            ring.eventMode = "none";
            token.addChildAt?.(ring, 0) ?? token.addChild(ring);
            token.ngaSpellRings.set(r.id, ring);
        }
        const radius = (r.radius / canvas.dimensions.distance) * size + ((token.document.width ?? 1) * size) / 2;
        if (ring.ngaKey !== radius) {
            ring.clear();
            ring.lineStyle(3, RING_COLOR, 0.8).beginFill(RING_COLOR, 0.05).drawCircle(0, 0, radius).endFill();
            ring.ngaKey = radius;
        }
        ring.position.set(token.w / 2, token.h / 2);
        ring.visible = true;
    }
}

/** The system's own renderers: a hidden aura draws nothing (ring, texture, hover highlight) */
function hideAuras(token) {
    const renderers = token.auras;
    if (!renderers?.entries) return;
    for (const [slug, renderer] of renderers.entries()) {
        const hide = hiddenHere(token.actor, slug);
        renderer.visible = !hide;
        // the texture sits on the grid layer, not in the renderer
        if (renderer.textureContainer) renderer.textureContainer.visible = !hide;
        if (hide) {
            renderer.highlight = () => {};
        } else if (Object.prototype.hasOwnProperty.call(renderer, "highlight")) {
            delete renderer.highlight; // back to the system's own
        }
    }
}

/* -------------------------------------------- */
/*  The GM's window                              */
/* -------------------------------------------- */

/** This creature's auras: [{ slug, name }] (its abilities' and effects' Aura rules, and spell auras) */
export function aurasOf(token) {
    const actor = token?.actor;
    const out = new Map();
    const names = new Map();
    for (const item of actor?.items?.contents ?? [...(actor?.items ?? [])]) {
        for (const rule of item.system?.rules ?? []) {
            if (rule?.key !== "Aura") continue;
            const slug = rule.slug ?? item.slug ?? item.system?.slug ?? null;
            if (slug) names.set(slug, item.name);
        }
    }
    const docAuras = token?.document?.auras ?? token?.auras;
    for (const slug of docAuras?.keys?.() ?? []) out.set(slug, { slug, name: names.get(slug) ?? slug.replace(/^nga-/, "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) });
    for (const [slug, name] of names) if (!out.has(slug)) out.set(slug, { slug, name });
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function openWindow(token) {
    if (!game.user.isGM || !token?.actor) return null;
    const list = aurasOf(token);
    const actor = token.actor;
    const choice = (slug, mode) => `<option value="${mode ?? ""}" ${hiddenMode(actor, slug) === mode ? "selected" : ""}>${esc(t(`AuraRings.Mode.${mode ?? "shown"}`))}</option>`;
    const rows = list.length
        ? list.map((a) => `<div class="form-group"><label>${esc(a.name)}</label><select name="${esc(a.slug)}">${choice(a.slug, null)}${choice(a.slug, "players")}${choice(a.slug, "all")}</select></div>`).join("")
        : `<p class="nga-note">${esc(t("AuraRings.None"))}</p>`;
    const answer = await foundry.applications.api.DialogV2.wait({
        window: { title: t("AuraRings.Title", { name: token.name ?? actor.name }), icon: "fa-solid fa-circle-dot" },
        content: `<p class="nga-note">${esc(t("AuraRings.Intro"))}</p>${rows}`,
        buttons: [
            { action: "save", label: t("AuraRings.Save"), icon: "fa-solid fa-check", default: true, callback: (_e, button) => Object.fromEntries(list.map((a) => [a.slug, button.form.elements[a.slug]?.value || null])) },
            { action: "cancel", label: t("AuraRings.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!answer || typeof answer !== "object") return null;
    const update = {};
    for (const [slug, mode] of Object.entries(answer)) {
        update[mode ? `flags.${MOD}.${HIDE_FLAG}.${slug}` : `flags.${MOD}.${HIDE_FLAG}.-=${slug}`] = mode || null;
    }
    if (Object.keys(update).length) await actor.update(update);
    return answer;
}

/** The GM's token HUD: an "Aura visibility" button on a creature that has auras */
export function onRenderTokenHUD(hud, html) {
    if (!game.user.isGM || !visibilityOn()) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const token = hud?.object ?? null;
    if (!root || !token?.actor || !aurasOf(token).length) return;
    const column = root.querySelector(".col.right") ?? root.querySelector(".right");
    if (!column || column.querySelector(".nga-aura-vis")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "control-icon nga-aura-vis";
    button.dataset.tooltip = t("AuraRings.Button");
    button.setAttribute("aria-label", t("AuraRings.Button"));
    button.innerHTML = `<i class="fa-solid fa-circle-dot"></i>`;
    button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        openWindow(token).catch((err) => warn("Aura visibility", err));
    });
    column.append(button);
}

/** Redraw an actor's tokens (its auras or what's hidden changed) */
export function refreshActor(actor) {
    for (const token of actor?.getActiveTokens?.(true, false) ?? []) {
        try {
            token.renderFlags?.set?.({ refreshState: true });
        } catch {
            /* not drawn */
        }
        refresh(token);
    }
}
