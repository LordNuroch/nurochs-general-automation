/**
 * Terrain: difficult, hazardous, uneven ground and narrow surfaces.
 *
 * The system already charges difficult terrain's extra movement on the ruler (its Difficult Terrain behavior) and
 * skips it for a creature whose data says it ignores difficult terrain. This file adds the rest:
 *
 * - Two region behaviors:
 *   - "Difficult or hazardous terrain": difficult or greater difficult terrain (for everyone, only the creator's
 *     enemies, or everyone but the creator; on the ground, in the air or both), plus damage for each square moved
 *     into, on entering, or at the start or end of a turn inside, with an optional save and a once-per-turn or
 *     once-per-round limit.
 *   - "Uneven ground or narrow surface": moving on it asks for a Balance check (Acrobatics against its DC); on a
 *     critical success the creature moves freely this turn, on a success it's difficult terrain, on a failure it stays
 *     put (the action is wasted) or falls, on a critical failure it falls. Off-guard while on it (not with Steady
 *     Balance, which also turns a success into a critical success).
 * - Abilities that say "you ignore difficult terrain" (feats, heritages, items, effects, NPC abilities; class features
 *   are left for Class Automation) get the system's own "ignores difficult terrain" data.
 * - Warnings while moving: a Step into difficult terrain, a single move that costs more than the creature's Speed.
 * - Areas from abilities and spells that create terrain get these behaviors (spells through Spell Automation).
 */

import { MOD, setting, t, esc, warn, log, isActiveGM, askOwner, rollSave, damageRollClass, rawDescription, slugOf, tokenOf, CONDITION_IDS, healToken } from "./util.js";

export const TERRAIN = `${MOD}.terrain`;
export const BALANCE = `${MOD}.balance`;
const GROUND_ACTIONS_SKIP = new Set(["fly", "blink", "displace"]);

/* -------------------------------------------- */
/*  Small helpers                               */
/* -------------------------------------------- */

const turnKey = () => (game.combat?.started ? `${game.combat.id}:${game.combat.round}:${game.combat.turn}` : `t${Math.floor((game.time?.worldTime ?? 0) / 6)}`);
const roundKey = () => (game.combat?.started ? `${game.combat.id}:${game.combat.round}` : `t${Math.floor((game.time?.worldTime ?? 0) / 6)}`);
const ourBehaviors = (region, type) => (region?.behaviors?.contents ?? [...(region?.behaviors ?? [])]).filter((b) => b.type === type && !b.disabled);

/** Is a point (with elevation) inside a region? */
export function inside(region, point) {
    try {
        if (typeof region.testPoint === "function") return region.testPoint(point);
    } catch {
        /* fall back */
    }
    try {
        return !!region.object?.testPoint?.({ x: point.x, y: point.y }, point.elevation);
    } catch {
        return false;
    }
}

/** Does this behavior's terrain apply to this token moving this way? */
/** The kind of creature an area affects: every creature, living ones, undead ones or breathing ones */
export function creatureFits(system, actor) {
    const kind = system?.creatures ?? "all";
    if (kind === "all" || !actor) return true;
    const mode = actor.modeOfBeing ?? ((actor.traits?.has?.("undead") || (actor.system?.traits?.value ?? []).includes("undead")) ? "undead" : (actor.traits?.has?.("construct") || (actor.system?.traits?.value ?? []).includes("construct")) ? "construct" : "living");
    if (kind === "undead") return mode === "undead";
    return mode === "living";
}

export function appliesTo(system, token, action = "walk") {
    if (!creatureFits(system, token?.actor)) return false;
    const movement = system.movement ?? "ground";
    if (movement === "ground" && GROUND_ACTIONS_SKIP.has(action)) return false;
    if (movement === "flying" && action !== "fly") return false;
    const audience = system.audience ?? "all";
    if (audience === "all" || !system.creator) return true;
    const creator = fromUuidSync(system.creator);
    const creatorActor = creator?.actor ?? creator;
    const actor = token?.actor;
    if (!creatorActor || !actor) return true;
    if (actor === creatorActor || actor.uuid === creatorActor.uuid) return false;
    if (audience === "others") return true;
    return !(actor.isAllyOf?.(creatorActor) ?? false);
}

/* -------------------------------------------- */
/*  The region behaviors                        */
/* -------------------------------------------- */

function damageTypeChoices() {
    const out = { untyped: "PF2E.TraitUntyped" };
    for (const [key, label] of Object.entries(CONFIG.PF2E?.damageTypes ?? {})) out[key] = label;
    return out;
}

export function registerBehaviors() {
    const base = foundry?.data?.regionBehaviors?.RegionBehaviorType;
    if (!base) return;
    const fields = foundry.data.fields;
    const L = (key) => `${MOD}.Terrain.Fields.${key}`;

    class TerrainBehavior extends base {
        static defineSchema() {
            return {
                label: new fields.StringField({ required: true, blank: true, initial: "", label: L("label.name"), hint: L("label.hint") }),
                difficulty: new fields.NumberField({ required: true, nullable: false, initial: 2, choices: { 1: L("difficulty.none"), 2: L("difficulty.difficult"), 3: L("difficulty.greater") }, label: L("difficulty.name") }),
                movement: new fields.StringField({ required: true, initial: "ground", choices: { ground: L("movement.ground"), flying: L("movement.flying"), all: L("movement.all") }, label: L("movement.name"), hint: L("movement.hint") }),
                audience: new fields.StringField({ required: true, initial: "all", choices: { all: L("audience.all"), enemies: L("audience.enemies"), others: L("audience.others") }, label: L("audience.name"), hint: L("audience.hint") }),
                creator: new fields.StringField({ required: true, blank: true, initial: "", label: L("creator.name"), hint: L("creator.hint") }),
                damage: new fields.StringField({ required: true, blank: true, initial: "", label: L("damage.name"), hint: L("damage.hint") }),
                damageType: new fields.StringField({ required: true, initial: "untyped", choices: damageTypeChoices, label: L("damageType.name") }),
                onSquare: new fields.BooleanField({ initial: true, label: L("onSquare.name") }),
                onEnter: new fields.BooleanField({ initial: false, label: L("onEnter.name") }),
                onTurnStart: new fields.BooleanField({ initial: false, label: L("onTurnStart.name") }),
                onTurnEnd: new fields.BooleanField({ initial: false, label: L("onTurnEnd.name") }),
                save: new fields.StringField({ required: true, initial: "none", choices: { none: L("save.none"), fortitude: "PF2E.SavesFortitude", reflex: "PF2E.SavesReflex", will: "PF2E.SavesWill" }, label: L("save.name") }),
                dc: new fields.NumberField({ required: false, nullable: true, initial: null, integer: true, min: 0, label: L("dc.name") }),
                basic: new fields.BooleanField({ initial: true, label: L("basic.name") }),
                once: new fields.StringField({ required: true, initial: "none", choices: { none: L("once.none"), turn: L("once.turn"), round: L("once.round") }, label: L("once.name") }),
                creatures: new fields.StringField({ required: true, initial: "all", choices: { all: L("creatures.all"), living: L("creatures.living"), undead: L("creatures.undead"), breathing: L("creatures.breathing") }, label: L("creatures.name"), hint: L("creatures.hint") }),
                heal: new fields.BooleanField({ initial: false, label: L("heal.name"), hint: L("heal.hint") }),
            };
        }

        _getTerrainEffects(token, segment) {
            const difficulty = Number(this.difficulty) || 1;
            if (difficulty <= 1 || setting("terrainHazards") === false) return [];
            return appliesTo(this, token, segment?.action) ? [{ name: "difficulty", difficulty }] : [];
        }
    }

    class BalanceBehavior extends base {
        static defineSchema() {
            return {
                label: new fields.StringField({ required: true, blank: true, initial: "", label: L("label.name"), hint: L("label.hint") }),
                kind: new fields.StringField({ required: true, initial: "uneven", choices: { uneven: L("kind.uneven"), narrow: L("kind.narrow") }, label: L("kind.name") }),
                dc: new fields.NumberField({ required: true, nullable: false, initial: 15, integer: true, min: 0, label: L("balanceDc.name"), hint: L("balanceDc.hint") }),
                fallHeight: new fields.NumberField({ required: true, nullable: false, initial: 0, integer: true, min: 0, label: L("fallHeight.name"), hint: L("fallHeight.hint") }),
            };
        }

        _getTerrainEffects(token, segment) {
            if (setting("terrainBalance") === false || GROUND_ACTIONS_SKIP.has(segment?.action)) return [];
            const balanced = token?.flags?.[MOD]?.balanced;
            if (balanced?.behavior === this.parent?.id && balanced.key === turnKey()) return [];
            return [{ name: "difficulty", difficulty: 2 }];
        }
    }

    CONFIG.RegionBehavior.dataModels[TERRAIN] = TerrainBehavior;
    CONFIG.RegionBehavior.dataModels[BALANCE] = BalanceBehavior;
    CONFIG.RegionBehavior.typeLabels[TERRAIN] = `${MOD}.Terrain.TypeTerrain`;
    CONFIG.RegionBehavior.typeLabels[BALANCE] = `${MOD}.Terrain.TypeBalance`;
    CONFIG.RegionBehavior.typeIcons[TERRAIN] = "fa-solid fa-fire-flame-simple";
    CONFIG.RegionBehavior.typeIcons[BALANCE] = "fa-solid fa-person-falling";
}

/* -------------------------------------------- */
/*  The squares a move passed through           */
/* -------------------------------------------- */

/** The grid spaces (centres, with elevation and action) a token moved into, in order, not counting where it started */
export function cellsOf(doc, movement) {
    const scene = doc.parent;
    const grid = scene?.grid ?? canvas?.grid;
    if (!grid || !movement) return [];
    const size = grid.size ?? 100;
    const points = [movement.origin, ...(movement.passed?.waypoints ?? [])].filter(Boolean);
    const centre = (p) => ({ x: p.x + ((p.width ?? doc.width ?? 1) * size) / 2, y: p.y + ((p.height ?? doc.height ?? 1) * size) / 2 });
    const cells = [];
    for (let i = 1; i < points.length; i++) {
        const a = centre(points[i - 1]);
        const b = centre(points[i]);
        if (points[i].teleport) continue;
        let offsets = [];
        try {
            offsets = grid.getDirectPath?.([a, b]) ?? [];
        } catch {
            offsets = [];
        }
        const action = points[i].action ?? "walk";
        const elevation = points[i].elevation ?? doc.elevation ?? 0;
        if (!offsets.length) {
            cells.push({ ...b, elevation, action });
            continue;
        }
        for (const offset of offsets.slice(1)) {
            const c = grid.getCenterPoint?.(offset) ?? b;
            cells.push({ x: c.x, y: c.y, elevation, action });
        }
    }
    return cells;
}

/** Of those cells, how many were inside the region (and the terrain applied), and how many times it entered */
export function countInside(region, cells, { origin = null, doc = null, applies = () => true } = {}) {
    let squares = 0;
    let entries = 0;
    let wasInside = origin ? inside(region, origin) : false;
    for (const cell of cells) {
        const now = inside(region, cell) && applies(cell.action);
        if (now) {
            squares++;
            if (!wasInside) entries++;
        }
        wasInside = now;
    }
    return { squares, entries, doc };
}

/* -------------------------------------------- */
/*  Hazardous terrain                           */
/* -------------------------------------------- */

const limited = new Map(); // `${behavior uuid}|${token id}` -> key of the turn or round it last hurt

/** GM: hazardous terrain hurts a token: `times` lots of damage (squares or one), with the behavior's save */
export async function hazardHit(behavior, token, times, why) {
    const sys = behavior.system;
    if (!token?.actor || times <= 0) return null;
    const formula = String(sys.damage ?? "").trim();
    if (!formula) return null;
    const limitKey = `${behavior.uuid}|${token.id}`;
    if (sys.once !== "none") {
        const key = sys.once === "round" ? roundKey() : turnKey();
        if (limited.get(limitKey) === key) return null;
        limited.set(limitKey, key);
        times = 1;
    }
    const name = sys.label || behavior.name || t("Terrain.Hazardous");
    if (!creatureFits(sys, token.actor)) return null;
    // a healing area (Field of Life, Tree of Life): Hit Points instead of damage, no save
    if (sys.heal) {
        let healed = 0;
        try {
            const roll = await new Roll(formula.replace(/\[[^\]]*\]/g, "")).evaluate();
            healed = await healToken(token, roll.total);
            await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ token }), content: `<div class="nga-note"><div class="nga-note-title">${esc(t("Terrain.HealTitle", { name, target: token.name }))}</div><ul class="nga-lines"><li>${esc(t("Terrain.Healed", { amount: healed, roll: roll.total }))}</li></ul></div>`, flags: { [MOD]: { display: true, terrain: true } } });
        } catch (err) {
            warn(`Healing area: could not roll ${formula}`, err);
        }
        return { degree: null, mult: 0, healed };
    }
    let degree = null;
    let mult = 1;
    if (sys.save && sys.save !== "none" && Number.isFinite(sys.dc)) {
        degree = await rollSave(token, { statistic: sys.save, dc: sys.dc, label: name });
        if (degree === null) return null;
        mult = sys.basic ? [2, 1, 0.5, 0][degree] : degree >= 2 ? 0 : 1;
    }
    const RollClass = damageRollClass();
    if (!RollClass) return null;
    const typed = /\[[^\]]+\]/.test(formula) ? formula : `(${formula})[${sys.damageType && sys.damageType !== "untyped" ? sys.damageType : "untyped"}]`;
    let roll;
    try {
        roll = await new RollClass(`{${Array(times).fill(typed).join(",")}}`).evaluate();
    } catch (err) {
        warn(`Hazardous terrain: could not roll ${formula}`, err);
        return null;
    }
    const lines = [t(`Terrain.Why.${why}`, { n: times })];
    if (degree !== null) lines.push(t("Terrain.SaveResult", { result: game.i18n.localize(`PF2E.Check.Result.Degree.Check.${["criticalFailure", "failure", "success", "criticalSuccess"][degree]}`) }));
    if (mult === 0) lines.push(t("Terrain.NoDamage"));
    else if (mult !== 1) lines.push(t(mult < 1 ? "Terrain.Half" : "Terrain.Double"));
    try {
        await roll.toMessage({
            speaker: ChatMessage.getSpeaker({ token }),
            flavor: `<div class="nga-note"><div class="nga-note-title">${esc(t("Terrain.Title", { name, target: token.name }))}</div><ul class="nga-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`,
            flags: { [MOD]: { display: true, terrain: true } },
        });
    } catch (err) {
        log("Hazardous terrain card:", err?.message);
    }
    if (mult > 0) {
        const damage = mult === 1 ? roll : roll.alter(mult, 0);
        await token.actor.applyDamage({ damage, token, rollOptions: new Set(["hazardous-terrain"]), shieldBlockRequest: false }).catch((err) => warn("Hazardous terrain", err));
    }
    return { degree, mult, total: roll.total };
}

/* -------------------------------------------- */
/*  Balance (uneven ground, narrow surfaces)    */
/* -------------------------------------------- */

const hasSteadyBalance = (actor) => (actor?.itemTypes?.feat ?? []).some((f) => slugOf(f) === "steady-balance");
const balancing = new Set(); // token ids being checked

/** GM: the token moved on uneven ground or a narrow surface: its Balance check */
export async function balanceCheck(behavior, doc, movement, cells) {
    if (!doc?.actor || balancing.has(doc.id)) return;
    const sys = behavior.system;
    const balanced = doc.flags?.[MOD]?.balanced;
    if (balanced?.behavior === behavior.id && balanced.key === turnKey()) return;
    balancing.add(doc.id);
    try {
        const name = sys.label || behavior.name || t(sys.kind === "narrow" ? "Terrain.Narrow" : "Terrain.Uneven");
        let degree = await rollSave(doc, { statistic: "acrobatics", dc: sys.dc, label: t("Terrain.BalanceLabel", { name }), check: true });
        if (degree === null) return;
        const steady = hasSteadyBalance(doc.actor);
        if (steady && degree === 2) degree = 3;
        const lines = [];
        if (degree === 3) {
            await doc.update({ [`flags.${MOD}.balanced`]: { behavior: behavior.id, key: turnKey() } });
            lines.push(t(steady ? "Terrain.BalanceSteady" : "Terrain.BalanceCrit"));
        } else if (degree === 2) {
            lines.push(t("Terrain.BalanceSuccess"));
        } else {
            let fall = degree === 0;
            if (!fall) {
                const pick = await askOwner(doc.actor, {
                    kind: "ngaChoose",
                    title: t("Terrain.BalanceFailTitle", { name: doc.name }),
                    content: t("Terrain.BalanceFailAsk", { name: esc(doc.name) }),
                    options: [
                        { label: t("Terrain.Stay"), value: "stay" },
                        { label: t("Terrain.Fall"), value: "fall" },
                    ],
                }, 120_000);
                fall = pick === "fall";
            }
            if (fall) lines.push(...(await fallOff(doc, sys)));
            else {
                await stepBack(doc, behavior.parent, movement, cells);
                lines.push(t("Terrain.BalanceStay"));
            }
        }
        await postNote(doc, t("Terrain.BalanceTitle", { name: doc.name, what: name }), lines);
    } finally {
        balancing.delete(doc.id);
    }
}

async function fallOff(doc, sys) {
    const lines = [];
    await doc.actor.increaseCondition?.("prone").catch(() => null);
    lines.push(t("Terrain.FellProne"));
    const height = Number(sys.fallHeight) || 0;
    if (sys.kind === "narrow" && height > 0) {
        const amount = Math.floor(height / 2);
        if (amount > 0) {
            const RollClass = damageRollClass();
            const roll = RollClass ? await new RollClass(`{${amount}[bludgeoning]}`).evaluate() : null;
            if (roll) await doc.actor.applyDamage({ damage: roll, token: doc, rollOptions: new Set(["falling"]), shieldBlockRequest: false }).catch(() => null);
            lines.push(t("Terrain.FallDamage", { n: amount, feet: height }));
        }
    }
    lines.push(t("Terrain.TurnEnds"));
    return lines;
}

/** Back to the last space before it got onto the surface (it stayed put to keep its balance) */
async function stepBack(doc, region, movement, cells) {
    const grid = doc.parent?.grid ?? canvas?.grid;
    const size = grid?.size ?? 100;
    let back = movement?.origin ? { x: movement.origin.x, y: movement.origin.y } : null;
    for (const cell of cells) {
        if (inside(region, cell)) break;
        back = { x: cell.x - ((doc.width ?? 1) * size) / 2, y: cell.y - ((doc.height ?? 1) * size) / 2 };
    }
    if (!back) return;
    try {
        await doc.update({ x: Math.round(back.x), y: Math.round(back.y) }, { animate: false, [MOD]: { forced: true, terrainReturn: true } });
    } catch (err) {
        warn("Balance: could not move the token back", err);
    }
}

/** Off-guard while on uneven ground or a narrow surface (not with Steady Balance, not while flying) */
export async function syncOffGuard(doc) {
    const actor = doc?.actor;
    if (!actor || setting("terrainBalance") === false) return;
    const scene = doc.parent;
    const size = scene?.grid?.size ?? 100;
    const point = { x: doc.x + ((doc.width ?? 1) * size) / 2, y: doc.y + ((doc.height ?? 1) * size) / 2, elevation: doc.elevation ?? 0 };
    const flying = GROUND_ACTIONS_SKIP.has(doc.movementAction ?? "walk");
    const on = !flying && !hasSteadyBalance(actor) && (scene?.regions ?? []).some((r) => ourBehaviors(r, BALANCE).length && inside(r, point));
    const existing = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.balancing);
    if (on && !existing.length) {
        await actor.createEmbeddedDocuments("Item", [{
            type: "effect",
            name: t("Terrain.BalancingEffect"),
            img: "icons/svg/falling.svg",
            system: { slug: "nga-balancing", tokenIcon: { show: true }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, rules: [{ key: "GrantItem", uuid: `Compendium.pf2e.conditionitems.Item.${CONDITION_IDS["off-guard"]}`, onDeleteActions: { grantee: "restrict" } }] },
            flags: { [MOD]: { balancing: true } },
        }]).catch((err) => warn("Balance", err));
    } else if (!on && existing.length) {
        await actor.deleteEmbeddedDocuments("Item", existing.map((e) => e.id)).catch(() => null);
    }
}

async function postNote(doc, title, lines) {
    if (!lines.length) return;
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ token: doc }),
            content: `<div class="nga-note"><div class="nga-note-title">${esc(title)}</div><ul class="nga-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`,
            flags: { [MOD]: { display: true } },
        });
    } catch (err) {
        warn("Terrain note", err);
    }
}

/* -------------------------------------------- */
/*  Moving: hazards, Balance, off-guard         */
/* -------------------------------------------- */

/** GM: a token moved (the system's "moveToken" hook) */
export async function onMoveToken(doc, movement, operation) {
    if (setting("enabled") === false || !isActiveGM() || !doc?.actor || !movement) return;
    if (operation?.[MOD]?.terrainReturn) return;
    const scene = doc.parent;
    const regions = scene?.regions?.contents ?? [...(scene?.regions ?? [])];
    const cells = cellsOf(doc, movement);
    const size = scene?.grid?.size ?? 100;
    const origin = movement.origin ? { x: movement.origin.x + ((movement.origin.width ?? doc.width ?? 1) * size) / 2, y: movement.origin.y + ((movement.origin.height ?? doc.height ?? 1) * size) / 2, elevation: movement.origin.elevation ?? 0 } : null;
    for (const region of regions) {
        if (setting("terrainHazards") !== false) {
            for (const behavior of ourBehaviors(region, TERRAIN)) {
                const sys = behavior.system;
                if (!sys.damage || (!sys.onSquare && !sys.onEnter)) continue;
                const { squares, entries } = countInside(region, cells, { origin, applies: (action) => appliesTo(sys, doc, action) });
                const times = sys.onSquare ? squares : entries;
                if (times > 0) await hazardHit(behavior, doc, times, sys.onSquare ? "square" : "enter").catch((err) => warn("Hazardous terrain", err));
            }
        }
        if (setting("terrainBalance") !== false) {
            for (const behavior of ourBehaviors(region, BALANCE)) {
                const { squares } = countInside(region, cells, { applies: (action) => !GROUND_ACTIONS_SKIP.has(action) });
                if (squares > 0) await balanceCheck(behavior, doc, movement, cells).catch((err) => warn("Balance", err));
            }
        }
    }
    await syncOffGuard(doc).catch((err) => warn("Balance", err));
}

/** GM: start or end of a creature's turn inside hazardous terrain */
export async function onTurn(combatant, which) {
    if (setting("enabled") === false || setting("terrainHazards") === false || !isActiveGM()) return;
    const doc = combatant?.token ?? tokenOf(combatant?.actor);
    if (!doc?.actor) return;
    const scene = doc.parent;
    const size = scene?.grid?.size ?? 100;
    const point = { x: doc.x + ((doc.width ?? 1) * size) / 2, y: doc.y + ((doc.height ?? 1) * size) / 2, elevation: doc.elevation ?? 0 };
    for (const region of scene?.regions ?? []) {
        if (!inside(region, point)) continue;
        for (const behavior of ourBehaviors(region, TERRAIN)) {
            const sys = behavior.system;
            if (!(which === "start" ? sys.onTurnStart : sys.onTurnEnd)) continue;
            if (!appliesTo(sys, doc, doc.movementAction ?? "walk")) continue;
            await hazardHit(behavior, doc, 1, which === "start" ? "turnStart" : "turnEnd").catch((err) => warn("Hazardous terrain", err));
        }
    }
    // A critical success at Balance lasts for that turn only
    if (which === "end" && doc.flags?.[MOD]?.balanced) await doc.unsetFlag(MOD, "balanced").catch(() => null);
}

/** The moving user's client: warnings (a Step into difficult terrain, a move that costs more than its Speed) */
export function warnOnMove(doc, movement, user) {
    if (setting("enabled") === false || setting("terrainMoveWarnings") === false || !user?.isSelf || !doc?.actor || !movement) return;
    if (!["dragging", "keyboard", "api"].includes(movement.method ?? "dragging")) return;
    const last = movement.passed?.waypoints?.at(-1);
    const difficulty = Number(last?.terrain?.difficulty ?? 1);
    const actor = doc.actor;
    const ignores = (actor.system?.movement?.terrain?.difficult?.ignored ?? []).some((i) => i.environment === "all" && i.feature === "all");
    if (difficulty > 1 && !ignores && justStepped(actor)) ui.notifications?.warn(t("Terrain.StepWarning", { name: doc.name }));
    const cost = Number(movement.passed?.cost);
    const action = last?.action ?? "walk";
    const speeds = actor.system?.movement?.speeds ?? {};
    const speedType = action === "fly" ? "fly" : action === "swim" ? "swim" : action === "climb" ? "climb" : action === "burrow" ? "burrow" : "land";
    const speed = Number(speeds?.[speedType]?.value ?? (speedType === "land" ? actor.system?.attributes?.speed?.total : 0)) || 0;
    const distance = Number(movement.passed?.distance) || 0;
    if (speed > 0 && cost > speed && cost > distance) ui.notifications?.info(t("Terrain.CostWarning", { name: doc.name, cost, speed }));
}

function justStepped(actor) {
    const recent = game.messages?.contents?.slice(-6) ?? [];
    const now = Date.now();
    return recent.some((m) => m.actor === actor && now - (m.timestamp ?? 0) < 20_000 && slugOf(m.item ?? {}) === "step");
}

/* -------------------------------------------- */
/*  Abilities that ignore difficult terrain     */
/* -------------------------------------------- */

const CONDITIONAL = /caused by|created by|composed of|due to|made of|difficult terrain (?:from|of|in|within|while|when|caused|created|made)|\bfrom (?:vegetation|plants|ice|snow|wind|water|rubble|undergrowth|crowds?|trees|bogs?|such)|\bin (?:forests?|swamps?|water|snow|ice|undergrowth|marsh)|aquatic|non-?magical|natural|first (?:square|5 feet)|during this|this movement|\bwhen\b|\bif\b|\bwhile\b|\bwithin\b|\buntil\b|\bfor \d+ (?:rounds?|minutes?|hours?)\b|\bactivate\b|\beffect\b|\bally\b|\ballies\b|creatures you touch|for (?:this|the|your) (?:stride|move)|on your turn|the next time|of (?:plants|ice|snow|stone)|(?:plant|ice|snow|stone|earth)-based|that (?:is|are) (?:not|made)/i;

/** What a piece of text says about ignoring difficult terrain, unconditionally: { difficult, greater } */
export function ignoresFromText(text) {
    const plain = String(text ?? "").replace(/<[^>]+>/g, " ").replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, label) => label ?? "").replace(/\s+/g, " ");
    const out = { difficult: false, greater: false };
    for (const sentence of plain.split(/(?<=[.;])\s+/)) {
        if (!/\bignores? (?:the effects of )?(?:all )?(?:greater )?difficult terrain/i.test(sentence)) continue;
        if (CONDITIONAL.test(sentence)) continue;
        if (/\b(?:can't|cannot|doesn't|don't|no longer)\b[^.]*ignore/i.test(sentence)) continue;
        if (/\bignores? (?:the effects of )?(?:all )?difficult terrain/i.test(sentence)) out.difficult = true;
        if (/greater difficult terrain/i.test(sentence) && /\bignores?\b[^.]*greater difficult terrain/i.test(sentence)) out.greater = true;
    }
    return out;
}

const CLASS_CATEGORIES = new Set(["class", "classfeature"]);

/** The items whose text counts: not class features (Class Automation's), equipped and invested where it matters */
function countsForTerrain(item) {
    if (item.flags?.[MOD]?.terrainMitigation) return false;
    if ((item.system?.rules ?? []).some((r) => String(r.path ?? "").includes("movement.terrain"))) return false;
    if (item.type === "feat") return !CLASS_CATEGORIES.has(item.system?.category ?? item.category);
    if (item.type === "heritage" || item.type === "effect") return true;
    if (item.type === "action") return item.actor?.type !== "character";
    if (["equipment", "weapon", "armor", "shield", "consumable", "backpack"].includes(item.type)) {
        if (item.isEquipped === false) return false;
        const invested = (item.system?.traits?.value ?? []).includes("invested");
        return !invested || item.isInvested !== false;
    }
    return false;
}

/** GM: keep the creature's "ignores difficult terrain" data in step with its abilities' text */
export async function syncMitigation(actor) {
    if (!actor?.isOfType?.("creature") || setting("enabled") === false || setting("terrainIgnoreFromText") === false || !isActiveGM()) return;
    const want = { difficult: false, greater: false, sources: [] };
    for (const item of actor.items ?? []) {
        if (!countsForTerrain(item)) continue;
        const found = ignoresFromText(rawDescription(item));
        if (!found.difficult && !found.greater) continue;
        want.difficult ||= found.difficult;
        want.greater ||= found.greater;
        want.sources.push(item.name);
    }
    const existing = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.terrainMitigation);
    const current = existing[0]?.flags?.[MOD]?.terrainMitigation ?? null;
    const same = current && current.difficult === want.difficult && current.greater === want.greater;
    if ((want.difficult || want.greater) && same) return;
    if (existing.length) await actor.deleteEmbeddedDocuments("Item", existing.map((e) => e.id)).catch(() => null);
    if (!want.difficult && !want.greater) return;
    const rules = [];
    if (want.difficult) rules.push({ key: "ActiveEffectLike", mode: "add", path: "system.movement.terrain.difficult.ignored", value: { environment: "all", feature: "all" } });
    if (want.greater) rules.push({ key: "ActiveEffectLike", mode: "add", path: "system.movement.terrain.greater.ignored", value: { environment: "all", feature: "all" } });
    await actor.createEmbeddedDocuments("Item", [{
        type: "effect",
        name: t(want.greater ? "Terrain.IgnoresGreater" : "Terrain.Ignores"),
        img: "icons/svg/wingfoot.svg",
        system: { slug: "nga-ignores-difficult-terrain", tokenIcon: { show: false }, duration: { value: -1, unit: "unlimited", expiry: null, sustained: false }, rules, description: { value: `<p>${esc(t("Terrain.IgnoresFrom", { list: want.sources.join(", ") }))}</p>` } },
        flags: { [MOD]: { terrainMitigation: { difficult: want.difficult, greater: want.greater } } },
    }]).catch((err) => warn("Terrain", err));
}

const pending = new Map();
export function scheduleMitigation(actor) {
    if (!actor || !isActiveGM()) return;
    clearTimeout(pending.get(actor.uuid));
    pending.set(actor.uuid, setTimeout(() => {
        pending.delete(actor.uuid);
        syncMitigation(actor).catch((err) => warn("Terrain", err));
    }, 400));
}

/** GM, at ready and on a new scene: the creatures on the scene and the party */
export function syncScene() {
    if (!isActiveGM()) return;
    const actors = new Set();
    for (const token of canvas?.scene?.tokens ?? []) if (token.actor) actors.add(token.actor);
    for (const actor of game.actors ?? []) if (actor.type === "character") actors.add(actor);
    for (const actor of actors) scheduleMitigation(actor);
}

/* -------------------------------------------- */
/*  Terrain that abilities and spells create    */
/* -------------------------------------------- */

const DAMAGE_TYPES = () => Object.keys(CONFIG.PF2E?.damageTypes ?? {}).concat(["untyped"]);

/** Read the terrain an ability or spell makes in its area: { difficulty, movement, audience, hazard, untilStart, rounds } */
export function terrainFromText(item, { rank = null, rollData = {} } = {}) {
    const html = rawDescription(item);
    const main = html.split(/<strong>\s*Heightened/i)[0].replace(/<p>\s*<strong>\s*(?:Area|Range|Targets?|Duration|Defense|Saving Throw|Cast|Traditions?|Trigger|Requirements?|Frequency|Cost)\b[\s\S]*?<\/p>/gi, " ");
    const plain = main.replace(/<p>\s*<strong>\s*(?:Critical Success|Success|Failure|Critical Failure)\s*<\/strong>[\s\S]*?<\/p>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const withDamage = plain.replace(/@Damage\[((?:[^[\]]|\[[^\]]*\])*)\](?:\{[^}]*\})?/g, (_, f) => ` ⟦${f.split("|")[0]}⟧ `).replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, label) => label ?? "");
    const sentences = withDamage.split(/(?<=[.;])\s+/);
    const out = { difficulty: 1, movement: "ground", audience: "all", hazard: null, untilStart: false, rounds: null };
    for (const s of sentences) {
        if (!/difficult terrain/i.test(s)) continue;
        if (/\bignores?\b|\btreats?\b|\bfor (?:the|that|this) (?:creature|target)\b|isn't (?:considered )?difficult|not difficult|becomes? (?:normal|regular)|into normal|reduce|removing|counteract|can Step|immune to this|cross over difficult|destroyed|shattered|rubble created/i.test(s)) continue;
        if (!/\b(?:is|are|becomes?|become|make|makes|making|creating|creates?|turning|turns?|fill(?:s|ed)?|leav(?:es|ing))\b[^.]*\b(?:greater )?difficult terrain/i.test(s)) continue;
        out.difficulty = Math.max(out.difficulty, /greater difficult terrain/i.test(s) ? 3 : 2);
        if (/\bfor flying creatures\b|\bto (?:a )?flying creatures?\b|\bthe air\b/i.test(s) && !/\bon the ground\b|both on the ground|even to flying/i.test(s)) out.movement = "flying";
        else if (/even to flying|both on the ground and for flying|for (?:flying|all) creatures and/i.test(s)) out.movement = "all";
        if (/\b(?:for|to) (?:all )?(?:your )?enem(?:y|ies)\b/i.test(s)) out.audience = "enemies";
        else if (/\bother creatures\b|creatures other than you|for (?:all )?other/i.test(s)) out.audience = "others";
        if (/until the start of your next turn/i.test(s)) out.untilStart = true;
        const m = s.match(/for (\d+) (round|minute)s?/i);
        if (m) out.rounds = Number(m[1]) * (/minute/i.test(m[2]) ? 10 : 1);
    }
    if (/you(?:'re| are) immune to (?:this|the) difficult terrain|difficult terrain for creatures other than you/i.test(withDamage) && out.audience === "all") out.audience = "others";
    const hazardous = /hazardous terrain/i.test(withDamage);
    const onceAll = /\bonce per round\b/i.test(withDamage) ? "round" : /\bonce per turn\b/i.test(withDamage) ? "turn" : "none";
    for (const s of sentences) {
        if (!/\btakes?\b/i.test(s) || !/damage/i.test(s)) continue;
        if (/critically fails|when the spell is cast|in the area when/i.test(s)) continue;
        const square = /\b(?:for )?(?:every|each) square\b|each 5 feet|moves? (?:on the ground )?(?:through|into)\b/i.test(s);
        const enter = /\benter(?:s|ing)?\b/i.test(s);
        const start = /\bstarts? (?:its|their) turn\b|\bbegins? (?:its|their) turn\b/i.test(s);
        const end = /\bends? (?:its|their) turn\b/i.test(s);
        if (!square && !enter && !start && !end) continue;
        if (!hazardous && !square) continue;
        let formula = s.match(/⟦([^⟧]+)⟧/)?.[1] ?? null;
        let type = "untyped";
        if (formula) {
            const typeIn = formula.match(/\[([a-z,]+)\]\s*\)?\s*$/i)?.[1]?.split(",").filter((x) => x !== "persistent").at(-1);
            if (typeIn) type = typeIn;
        } else {
            const plainDamage = s.match(/\b(\d+d\d+(?:\s*[+-]\s*\d+)?|\d+)\s+([a-z]+)\s+damage\b/i);
            if (!plainDamage) continue;
            formula = plainDamage[1].replace(/\s+/g, "");
            type = DAMAGE_TYPES().includes(plainDamage[2].toLowerCase()) ? plainDamage[2].toLowerCase() : "untyped";
            // "Heightened (+1) Increase the damage by 1" for a flat number
            const heightened = html.match(/Heightened \(\+(\d+)\)<\/strong>([^<]*)/i);
            const by = heightened?.[2]?.match(/(?:hazardous terrain )?damage[^.]*?increases? by (\d+)\b|increase the damage by (\d+)\b/i);
            const base = Number(item.system?.level?.value ?? item.level ?? 1);
            if (/^\d+$/.test(formula) && heightened && by && rank && rank > base) formula = String(Number(formula) + Math.floor((rank - base) / Number(heightened[1])) * Number(by[1] ?? by[2]));
        }
        try {
            formula = Roll.replaceFormulaData(formula, rollData, { missing: "0" });
        } catch {
            /* keep it */
        }
        const save = s.match(/\bbasic (Reflex|Fortitude|Will)\b/i) ?? s.match(/\bmust (?:succeed at|attempt) a (Reflex|Fortitude|Will) save\b/i);
        out.hazard = {
            damage: formula,
            damageType: type,
            onSquare: square && !start && !end ? true : square,
            onEnter: enter && !square,
            onTurnStart: start,
            onTurnEnd: end,
            save: save ? save[1].toLowerCase() : "none",
            basic: !!s.match(/\bbasic\b/i),
            once: /once per round/i.test(s) ? "round" : /once per turn/i.test(s) ? "turn" : onceAll,
            movement: /on the ground/i.test(s) ? "ground" : out.movement,
            audience: /\b(?:an? )?enem(?:y|ies)\b/i.test(s) ? "enemies" : "all",
        };
        break;
    }
    return out.difficulty > 1 || out.hazard ? out : null;
}

/** GM: give a placed area the terrain behaviour, and make the area last as long as the terrain does */
export async function attachTerrain(region, spec, { name, creator = null, dc = null, another = false } = {}) {
    if (!region || !spec) return null;
    // one automatic behaviour per area, unless the caller adds a second on purpose (Field of Life: heal and harm)
    if (!another && (region.behaviors ?? []).some((b) => b.type === TERRAIN && b.flags?.[MOD]?.auto)) return null;
    const hazard = spec.hazard;
    const system = {
        label: name ?? "",
        difficulty: spec.difficulty ?? 1,
        movement: hazard?.movement ?? spec.movement ?? "ground",
        audience: hazard?.audience && hazard.audience !== "all" ? hazard.audience : spec.audience ?? "all",
        creator: creator ?? "",
        damage: hazard?.damage ?? "",
        damageType: hazard?.damageType ?? "untyped",
        onSquare: !!hazard?.onSquare,
        onEnter: !!hazard?.onEnter,
        onTurnStart: !!hazard?.onTurnStart,
        onTurnEnd: !!hazard?.onTurnEnd,
        save: hazard?.save ?? "none",
        dc: hazard?.save && hazard.save !== "none" ? dc : null,
        basic: !!hazard?.basic,
        once: hazard?.once ?? "none",
        creatures: hazard?.creatures ?? "all",
        heal: !!hazard?.heal,
    };
    const [behavior] = (await region.createEmbeddedDocuments("RegionBehavior", [{ type: TERRAIN, name: name ?? t("Terrain.TypeTerrain"), system, flags: { [MOD]: { auto: true } } }]).catch((err) => {
        warn("Terrain: could not add the behaviour", err);
        return [];
    })) ?? [];
    // The area stays as long as the terrain does
    const placed = region.flags?.[MOD]?.placed;
    if (placed) {
        const update = {};
        if (spec.untilStart) update[`flags.${MOD}.placed.expireAtStart`] = true;
        if (placed.mode === "instant" || spec.rounds) {
            const rounds = spec.rounds ?? (spec.untilStart ? 1 : 10);
            update[`flags.${MOD}.placed.mode`] = "timed";
            update[`flags.${MOD}.placed.turnsLeft`] = spec.untilStart ? 99 : rounds;
            update[`flags.${MOD}.placed.maxRound`] = game.combat?.started ? game.combat.round + rounds : null;
        }
        if (Object.keys(update).length) await region.update(update).catch(() => null);
    }
    return behavior ?? null;
}

/** GM: an area placed for an ability (not a spell: Spell Automation does those) */
export async function onCreateRegion(region) {
    if (setting("enabled") === false || setting("terrainFromAbilities") === false || !isActiveGM()) return;
    const placed = region.flags?.[MOD]?.placed;
    if (!placed?.message) return;
    const message = game.messages.get(placed.message);
    const item = message?.item;
    if (!item || item.type === "spell" || ctxSpell(message)) return;
    const spec = terrainFromText(item, { rollData: item.getRollData?.() ?? {} });
    if (!spec) return;
    const actor = message.actor ?? item.actor;
    let dc = null;
    try {
        dc = actor?.getStatistic?.("class")?.dc?.value ?? actor?.attributes?.classDC?.value ?? actor?.system?.attributes?.classDC?.value ?? null;
    } catch {
        dc = null;
    }
    const checkDc = rawDescription(item).match(/@Check\[[^\]]*dc:(\d+)/i)?.[1];
    if (checkDc) dc = Number(checkDc);
    await attachTerrain(region, spec, { name: item.name, creator: actor?.uuid ?? null, dc });
}
const ctxSpell = (m) => m?.flags?.pf2e?.context?.type === "spell-cast" || m?.flags?.pf2e?.origin?.type === "spell";

/** GM: areas whose terrain lasts "until the start of your next turn" go when the creator's turn starts */
export async function onStartTurnAreas(combatant) {
    if (!isActiveGM()) return;
    const actor = combatant?.actor;
    if (!actor) return;
    for (const scene of game.scenes ?? []) {
        for (const region of [...(scene.regions ?? [])]) {
            const placed = region.flags?.[MOD]?.placed;
            if (placed?.expireAtStart && placed.caster === actor.uuid) await region.delete().catch(() => null);
        }
    }
}

/* -------------------------------------------- */
/*  The API for Spell Automation                */
/* -------------------------------------------- */

export const api = { TERRAIN, BALANCE, terrainFromText, attachTerrain, ignoresFromText, hazardHit, balanceCheck, syncMitigation };
export const _test = { cellsOf, countInside, appliesTo, limited, countsForTerrain, CONDITIONAL };
