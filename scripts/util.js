/**
 * Nuroch's General Automations: shared helpers.
 */

export const MOD = "nurochs-general-automations";
export const SPELL_MOD = "pf2e-spell-auto-apply";
export const CLASS_MOD = "pf2e-nuroch-class-automation";
export const MARK = "nga:own-roll";
export const DEGREES = ["criticalFailure", "failure", "success", "criticalSuccess"];

export const setting = (key) => {
    try {
        return game.settings.get(MOD, key);
    } catch {
        return undefined;
    }
};
export const t = (key, data) => (data ? game.i18n.format(`${MOD}.${key}`, data) : game.i18n.localize(`${MOD}.${key}`));
export const log = (...args) => console.log(`${MOD} |`, ...args);
export const warn = (...args) => console.warn(`${MOD} |`, ...args);
export const isActiveGM = () => !!game.users.activeGM?.isSelf;

export function esc(value) {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Plain text from item HTML (links keep their label) */
export function stripTags(html) {
    return String(html ?? "")
        .replace(/@Check\[([a-z-]+)[^\]]*\](?:\{([^}]*)\})?/gi, (_, stat, label) => label ?? `${stat} save`)
        .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
        .replace(/@\w+\[([^\]]*)\]/g, (_, inner) => {
            const last = inner.split("|")[0].split(".").pop();
            return ID_TO_SLUG_TEXT[last] ?? last;
        })
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export function rawDescription(item) {
    let s = item?._source?.system?.description?.value ?? item?.system?.description?.value ?? "";
    // monster abilities are often "@Localize[PF2E.NPC.Abilities.Glossary.FrightfulPresence]": use the words
    for (let i = 0; i < 3 && s.includes("@Localize["); i++) {
        s = s.replace(/@Localize\[([^\]]+)\]/g, (_, key) => {
            const v = globalThis.game?.i18n?.localize?.(key);
            return v && v !== key ? v : "";
        });
    }
    return s;
}

export function slugOf(item) {
    return item?.slug ?? item?.system?.slug ?? String(item?.name ?? "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function traitsOf(item) {
    const v = item?.system?.traits?.value ?? [];
    return Array.isArray(v) ? v : [...v];
}

export function hasFeat(actor, slug) {
    return (actor?.itemTypes?.feat ?? []).some((i) => slugOf(i) === slug);
}

export function tokenOf(actor) {
    return actor?.token ?? actor?.getActiveTokens?.(false, true)?.[0] ?? null;
}

export function now() {
    return game.time?.worldTime ?? 0;
}

export function roundKey() {
    const combat = game.combat;
    return combat?.started ? `${combat.id}:${combat.round}` : null;
}

/** Time words → seconds ("1 round", "10 minutes", "1 day", "24 hours", "1 week") */
export const UNIT_SECONDS = { round: 6, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };
export function parseTime(text) {
    const m = String(text ?? "").match(/(\d+)\s*(round|minute|hour|day|week|month|year)s?/i);
    if (!m) return null;
    return { value: Number(m[1]), unit: m[2].toLowerCase(), seconds: Number(m[1]) * UNIT_SECONDS[m[2].toLowerCase()] };
}

/** An effect duration from seconds */
export function durationFor(seconds) {
    if (!seconds) return { value: -1, unit: "unlimited", expiry: null, sustained: false };
    for (const [unit, size] of [["days", 86400], ["hours", 3600], ["minutes", 60], ["rounds", 6]]) {
        if (seconds % size === 0) return { value: seconds / size, unit, expiry: "turn-start", sustained: false };
    }
    return { value: Math.ceil(seconds / 6), unit: "rounds", expiry: "turn-start", sustained: false };
}

/* -------------------------------------------- */
/*  Conditions                                  */
/* -------------------------------------------- */

export const CONDITION_IDS = {
    blinded: "XgEqL1kFApUbl5Z2", clumsy: "i3OJZU2nk64Df3xm", confused: "yblD8fOR1J8rDwEQ", controlled: "9qGBRpbX9NEwtAAr",
    dazzled: "TkIyaNPgTZFBCCuh", deafened: "9PR9y0bi4JPKnHPR", doomed: "3uh1r86TzbQvosxv", drained: "4D2KBtexWXa6oUMR",
    encumbered: "D5mg6Tc7Jzrj6ro7", enfeebled: "MIRkyAjyBeXivMa7", fascinated: "AdPVz7rbaVSRxHFg", fatigued: "HL2l2VRSaQHu9lUw",
    fleeing: "sDPxOjQ9kx2RZE8D", frightened: "TBSHQspnbcqxsmjL", grabbed: "kWc1fhmv9LBiTuei", immobilized: "eIcWbB5o3pP6OIMe",
    "off-guard": "AJh5ex99aV6VTggg", paralyzed: "6uEgoh53GbXuHpTF", petrified: "dTwPJuKgBQCMxixg", prone: "j91X7x0XSomq8d60",
    quickened: "nlCjDvLMf2EkV2dl", restrained: "VcDeM8A5oI6VqhbM", sickened: "fesd1n5eVhpCSS18", slowed: "xYTAsEpcJE1Ccni3",
    stunned: "dfCMdR4wnpbYNTix", stupefied: "e1XGnhKNSQIm5IXg", unconscious: "fBnFDH2MTzgFijKf", wounded: "Yl48xTdMh3aeQYL2",
    concealed: "DmAIPqOBomZ7H95W", invisible: "zJxUflt9np0q4yML",
};
export const VALUED = ["clumsy", "doomed", "drained", "enfeebled", "frightened", "sickened", "slowed", "stunned", "stupefied", "wounded"];
export const conditionUuid = (slug) => (CONDITION_IDS[slug] ? `Compendium.pf2e.conditionitems.Item.${CONDITION_IDS[slug]}` : null);
const ID_TO_SLUG = Object.fromEntries(Object.entries(CONDITION_IDS).map(([k, v]) => [v, k]));
const ID_TO_SLUG_TEXT = ID_TO_SLUG;

/** Conditions named in a piece of HTML: @UUID links with their values, plus plain words ("fatigued", "enfeebled 1") */
export function conditionsIn(html) {
    const found = new Map();
    for (const m of String(html).matchAll(/@UUID\[Compendium\.pf2e\.conditionitems\.Item\.([^\]]+)\](?:\{([^}]*)\})?/g)) {
        const key = m[1];
        const slug = ID_TO_SLUG[key] ?? key.toLowerCase().replace(/[^a-z]+/g, "-");
        if (!CONDITION_IDS[slug]) continue;
        const value = Number(m[2]?.match(/(\d+)/)?.[1]) || null;
        found.set(slug, Math.max(found.get(slug) ?? 0, value ?? 0) || null);
    }
    const plain = stripTags(String(html).replace(/@UUID\[[^\]]*\](?:\{[^}]*\})?/g, " ")).toLowerCase();
    for (const slug of Object.keys(CONDITION_IDS)) {
        const word = slug.replace("-", "[- ]");
        const re = new RegExp(`\\b${word}\\b(?:\\s+(\\d+))?`, "g");
        for (const m of plain.matchAll(re)) {
            // skip "can't reduce its sickened value" style mentions
            const before = plain.slice(Math.max(0, m.index - 25), m.index);
            if (/reduce (?:its|their|your)\s*$|immune to\s*$|no longer\s*$/.test(before)) continue;
            const value = VALUED.includes(slug) ? Number(m[1]) || null : null;
            if (VALUED.includes(slug) && !value) continue; // a valued condition needs its number in plain text
            if (!found.has(slug)) found.set(slug, value);
        }
    }
    return [...found.entries()].map(([slug, value]) => ({ slug, value }));
}

/** GrantItem rules for conditions (they go when the effect goes) */
export function grantRules(conditions) {
    return conditions
        .filter((c) => conditionUuid(c.slug))
        .map((c) => {
            const rule = { key: "GrantItem", uuid: conditionUuid(c.slug) };
            if (c.value) rule.alterations = [{ mode: "override", property: "badge-value", value: c.value }];
            return rule;
        });
}

/** Damage formulas in some HTML: @Damage[...] tags and plain "1d4 poison damage" */
export function damageIn(html) {
    const out = [];
    const src = String(html);
    for (const m of src.matchAll(/@Damage\[((?:[^\[\]]|\[[^\]]*\])*)\]/g)) {
        const inner = m[1].split("|")[0];
        out.push(inner);
    }
    const plain = stripTags(src.replace(/@Damage\[(?:[^\[\]]|\[[^\]]*\])*\](?:\{[^}]*\})?/g, " "));
    for (const m of plain.matchAll(/\b(\d+d\d+(?:\s*[+-]\s*\d+)?|\d+)\s+(persistent\s+)?([a-z]+)\s+damage\b/gi)) {
        const type = m[3].toLowerCase();
        if (["the", "extra", "additional", "same", "no", "full", "half", "double"].includes(type)) continue;
        out.push(`(${m[1].replace(/\s+/g, "")})[${m[2] ? "persistent," : ""}${type}]`);
    }
    return out;
}

/* -------------------------------------------- */
/*  Rolling and applying                        */
/* -------------------------------------------- */

export function damageRollClass() {
    return globalThis.CONFIG?.Dice?.rolls?.find((r) => r.name === "DamageRoll") ?? null;
}

/** Roll damage, show it, and apply it to a token (GM side) */
export async function rollDamage(formula, token, { flavor = "", origin = null, rollOptions = [], secret = false } = {}) {
    const RollClass = damageRollClass();
    if (!RollClass || !token?.actor) return null;
    try {
        const roll = await new RollClass(formula.startsWith("{") ? formula : `{${formula}}`).evaluate();
        // A secret roll goes to the GM only
        await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: origin ?? token.actor }), flavor: `<div class="nga-flavor">${flavor}</div>`, flags: { [MOD]: { display: true } } }, secret ? { rollMode: "gmroll" } : {}).catch(() => {});
        await token.actor.applyDamage({ damage: roll, token, rollOptions: new Set(rollOptions) });
        return roll;
    } catch (err) {
        warn(`Could not roll ${formula}`, err);
        return null;
    }
}

/** Heal a token by an amount (healing-received modifiers apply) */
export async function healToken(token, amount, rollOptions = []) {
    if (!token?.actor || !(amount > 0)) return 0;
    const before = token.actor.system?.attributes?.hp?.value ?? 0;
    await token.actor.applyDamage({ damage: -amount, token, rollOptions: new Set(rollOptions) });
    const after = token.actor.system?.attributes?.hp?.value ?? before;
    return Math.max(0, after - before);
}

/** A whispered note to the GMs (and an actor's owners) */
export async function note(html, { actor = null, owners = true } = {}) {
    const ids = new Set(game.users.filter((u) => u.isGM).map((u) => u.id));
    if (owners && actor) for (const u of game.users) if (!u.isGM && actor.testUserPermission?.(u, "OWNER")) ids.add(u.id);
    try {
        await ChatMessage.create({
            content: `<div class="nga-note">${html}</div>`,
            whisper: [...ids],
            speaker: actor ? ChatMessage.getSpeaker({ actor }) : { alias: t("Speaker") },
            flags: { [MOD]: { display: true } },
        });
    } catch (err) {
        warn("Could not post a note", err);
    }
}

/** A creature on the players' side rolls its own saves */
export function isPlayerCreature(actor) {
    if (!actor) return false;
    if (actor.hasPlayerOwner) return true;
    return ["character", "familiar"].includes(actor.type);
}

/** Who answers for an actor: an active player who owns it, otherwise the active GM */
export function responderFor(actor) {
    const players = game.users.filter((u) => u.active && !u.isGM && actor?.testUserPermission?.(u, "OWNER"));
    return players.find((u) => u.character?.id === actor?.id) ?? players[0] ?? game.users.activeGM ?? null;
}

export const Q_ASK = `${MOD}.ask`;
export const Q_GM = `${MOD}.gm`;
const askHandlers = {};
const gmHandlers = {};
export const onAsk = (kind, fn) => (askHandlers[kind] = fn);
export const onGM = (action, fn) => (gmHandlers[action] = fn);
export async function handleAsk(data) {
    const fn = askHandlers[data?.kind];
    return fn ? fn(data) : null;
}
export async function handleGM(data) {
    if (!isActiveGM()) return null;
    const fn = gmHandlers[data?.action];
    return fn ? fn(data) : null;
}
export async function askOwner(actor, data, timeout = 120_000) {
    const user = responderFor(actor);
    if (!user) return null;
    if (user.isSelf) return handleAsk(data);
    try {
        return await user.query(Q_ASK, data, { timeout });
    } catch (err) {
        log("No answer:", err?.message);
        return null;
    }
}
export async function askUser(userId, data, timeout = 120_000) {
    const user = game.users.get(userId);
    if (!user?.active) return null;
    if (user.isSelf) return handleAsk(data);
    try {
        return await user.query(Q_ASK, data, { timeout });
    } catch {
        return null;
    }
}
export async function asGM(data) {
    if (isActiveGM()) return handleGM(data);
    const gm = game.users.activeGM;
    if (!gm) return null;
    try {
        return await gm.query(Q_GM, data, { timeout: 30_000 });
    } catch (err) {
        warn("The GM couldn't do it:", err?.message);
        return null;
    }
}

/**
 * A save for a token, made by the right person: players are asked to roll it, NPCs are rolled (privately if set).
 * The roll carries no item (so other automation doesn't treat it as a new save against the item), but it carries the
 * item's traits as roll options so bonuses against poison, disease and the like still apply.
 * Resolves to 0-3, or null if nobody rolled.
 */
export async function rollSave(token, { statistic, dc, label, traits = [], extraRollOptions = [], check = false, secret = false }) {
    const actor = token?.actor;
    if (!actor || typeof dc !== "number") return null;
    const options = [MARK, ...traits.flatMap((tr) => [tr, `item:trait:${tr}`]), ...extraRollOptions];
    // Hidden (secret afflictions): players still roll, but the prompt and the roll name only the save, and the DC
    // follows PF2e's "show DCs" setting; an NPC's roll is blind
    if (isPlayerCreature(actor)) {
        const answer = await askOwner(actor, { kind: "rollSave", token: token.uuid, statistic, dc, label: secret ? null : label, options, check, hidden: secret }, 600_000);
        return typeof answer === "number" ? answer : null;
    }
    return doRollSave(token, { statistic, dc, label, options, secret: secret || setting("privateNpcSaves") });
}

async function doRollSave(token, { statistic, dc, label, options, secret = false, hidden = false }) {
    const stat = token.actor?.saves?.[statistic] ?? token.actor?.getStatistic?.(statistic);
    if (!stat) return null;
    let degree = null;
    try {
        const roll = await stat.roll({
            dc: hidden ? { value: dc, visible: false } : { value: dc },
            token,
            extraRollOptions: options,
            skipDialog: true,
            rollMode: secret ? "blindroll" : undefined,
            label: label ?? undefined,
            callback: (_r, outcome) => {
                degree = DEGREES.indexOf(outcome);
            },
        });
        if ((degree === null || degree < 0) && typeof roll?.degreeOfSuccess === "number") degree = roll.degreeOfSuccess;
    } catch (err) {
        warn("Could not roll the save", err);
    }
    return degree !== null && degree >= 0 ? degree : null;
}

onAsk("rollSave", async (data) => {
    const token = await fromUuid(data.token);
    if (!token?.actor) return null;
    const statName = game.i18n.localize(CONFIG.PF2E?.saves?.[data.statistic] ?? CONFIG.PF2E?.skills?.[data.statistic]?.label ?? data.statistic);
    const go = await foundry.applications.api.DialogV2.confirm({
        window: { title: t(data.check ? "Save.CheckTitle" : "Save.Title", { name: token.name }), icon: "fa-solid fa-dice-d20" },
        content: `<p>${data.hidden ? t("Save.HiddenPrompt", { name: esc(token.name), save: esc(statName) }) : t(data.check ? "Save.CheckPrompt" : "Save.Prompt", { name: esc(token.name), save: esc(statName), dc: data.dc, what: esc(data.label ?? "") })}</p>`,
        yes: { label: t("Save.Roll"), icon: "fa-solid fa-dice-d20" },
        no: { label: t("Save.Later") },
        rejectClose: false,
        modal: false,
    }).catch(() => false);
    if (!go) return null;
    return doRollSave(token, { statistic: data.statistic, dc: data.dc, label: data.label, options: data.options ?? [MARK], hidden: !!data.hidden });
});

/** GM helpers anyone can call */
onGM("createEffect", async ({ actor, data }) => {
    const doc = await fromUuid(actor);
    if (!doc) return null;
    const [created] = (await doc.createEmbeddedDocuments("Item", [data])) ?? [];
    return created?.id ?? null;
});
onGM("heal", async ({ token, amount, rollOptions }) => {
    const doc = await fromUuid(token);
    return doc ? healToken(doc, amount, rollOptions ?? []) : 0;
});
onGM("damage", async ({ token, formula, flavor, origin, rollOptions }) => {
    const doc = await fromUuid(token);
    const originActor = origin ? await fromUuid(origin) : null;
    if (doc) await rollDamage(formula, doc, { flavor, origin: originActor, rollOptions: rollOptions ?? [] });
    return true;
});
onGM("removeCondition", async ({ actor, slug }) => {
    const doc = await fromUuid(actor);
    if (!doc) return false;
    const cond = (doc.itemTypes?.condition ?? []).find((c) => c.slug === slug);
    if (cond) await doc.decreaseCondition?.(slug, { forceRemove: true });
    return true;
});

/** Add a compendium effect to an actor (replacing an older copy), with an origin and an optional new duration */
export async function addCompendiumEffect(actor, uuid, { origin = null, originToken = null, token = null, duration = null, flags = null, replace = true } = {}) {
    let doc = null;
    try {
        doc = await fromUuid(uuid);
    } catch {
        doc = null;
    }
    if (!doc || !actor) return null;
    if (replace) {
        const old = (actor.itemTypes?.effect ?? []).filter((e) => (e.sourceId === uuid || e._stats?.compendiumSource === uuid) && (!origin || e.system?.context?.origin?.actor === origin.uuid));
        if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
    }
    const source = doc.toObject();
    source._stats = { ...(source._stats ?? {}), compendiumSource: uuid };
    if (duration) source.system.duration = duration;
    if (origin) {
        source.system.context = {
            origin: { actor: origin.uuid, token: originToken?.uuid ?? null, item: null, spellcasting: null, rollOptions: [] },
            target: { actor: actor.uuid, token: token?.uuid ?? null },
            roll: null,
        };
    }
    if (flags) source.flags = { ...(source.flags ?? {}), [MOD]: flags };
    const [created] = (await actor.createEmbeddedDocuments("Item", [source])) ?? [];
    return created ?? null;
}

/** A save's degree from text like "criticalSuccess" */
export const degreeIndex = (outcome) => DEGREES.indexOf(outcome ?? "");
export function degreeLabel(degree) {
    const key = DEGREES[degree];
    if (!key) return "—";
    const loc = game.i18n.localize(`PF2E.Check.Result.Degree.Check.${key}`);
    return loc.startsWith("PF2E.") ? t(`Degree.${key}`) : loc;
}

/* -------------------------------------------- */
/*  Item text: degree sections                  */
/* -------------------------------------------- */

const DEGREE_HEADERS = /<p>\s*<strong>\s*(Critical Success|Success|Failure|Critical Failure)\s*:?\s*<\/strong>/gi;

/** The item's text split into its intro and degree-of-success sections */
export function sectionsOf(html) {
    const matches = [...String(html).matchAll(DEGREE_HEADERS)];
    const map = { criticalSuccess: "", success: "", failure: "", criticalFailure: "" };
    const intro = matches.length ? String(html).slice(0, matches[0].index) : String(html);
    for (let i = 0; i < matches.length; i++) {
        const key = { "critical success": "criticalSuccess", success: "success", failure: "failure", "critical failure": "criticalFailure" }[matches[i][1].toLowerCase()];
        const start = matches[i].index + matches[i][0].length;
        const end = matches[i + 1]?.index ?? String(html).length;
        let body = String(html).slice(start, end);
        const cut = body.search(/<hr|<p>\s*<strong>\s*Heightened/i);
        if (cut >= 0) body = body.slice(0, cut);
        map[key] = body;
    }
    return { intro, sections: map, hasSections: matches.length > 0 };
}

/** "As failure, but…": the section a degree builds on */
export function inheritsFrom(degreeKey, sectionText) {
    const plain = stripTags(sectionText);
    if (degreeKey === "criticalFailure" && /^as (?:a |the |on a )?failure\b/i.test(plain)) return "failure";
    if (degreeKey === "criticalSuccess" && /^as (?:a |the |on a )?success\b/i.test(plain)) return "success";
    if (degreeKey === "failure" && /^as (?:a |the |on a )?success\b/i.test(plain)) return "success";
    return null;
}
