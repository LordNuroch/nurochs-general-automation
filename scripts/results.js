/**
 * Results from an ability's own text. Any action, feat, monster ability, rune or item says what happens on each result
 * ("Critical Success The target becomes frightened 2", "must succeed at a Fortitude save or become sickened 1"). This
 * reads that text and applies it: conditions (timed with an effect when the text gives a time), linked effects,
 * bonuses and penalties, "off-guard to you", damage, healing, temporary HP and pushes. What a result did is recorded so
 * a changed result (a Hero Point reroll, the GM's Adjust) can be taken back.
 *
 * Who it happens to comes from the sentence: "you" is whoever used the ability, "the target", "it", "the creature" the
 * other side. A check is read from the roller's side; a save from the saver's side.
 */

import * as Sources from "./sources.js";
import { MOD, DEGREES, CONDITION_IDS, VALUED, conditionUuid, sectionsOf, inheritsFrom, rawDescription, slugOf, traitsOf, damageRollClass, healToken, esc, t, warn, tokenOf } from "./util.js";
import { pushDestination, moveTo, actsLaterThisRound } from "./maneuvers.js";

/* -------------------------------------------- */
/*  Reading the text                            */
/* -------------------------------------------- */

const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const ID_TO_SLUG = Object.fromEntries(Object.entries(CONDITION_IDS).map(([k, v]) => [v, k]));
/** Conditions that are about who sees whom: never applied from text (other modules and the GM handle those) */
const RELATIVE = new Set(["hidden", "undetected", "observed", "unnoticed"]);
const PLAIN_CONDITIONS = Object.keys(CONDITION_IDS).filter((s) => !["quickened", "wounded", "controlled", "encumbered", "unconscious"].includes(s));

/** @Localize text filled in, inline action links reduced to their label */
export function expandText(html) {
    let s = String(html ?? "");
    for (let i = 0; i < 3 && /@Localize\[/.test(s); i++) {
        s = s.replace(/@Localize\[([^\]]+)\]/g, (_, key) => {
            const v = globalThis.game?.i18n?.localize?.(key);
            return v && v !== key ? v : "";
        });
    }
    return s.replace(/\[\[\/(?:act|r|br|gmr|pr)\s[^\]]*\]\](?:\{([^}]*)\})?/g, (_, label) => label ?? "");
}

/** Find the end of an inline tag's bracket, allowing nested brackets (@Damage[(2d6)[fire]]) */
function tagEnd(s, open) {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === "[") depth++;
        else if (s[i] === "]" && --depth === 0) return i;
    }
    return s.length - 1;
}

/** Inline tags in a piece of text: { kind, inner, label, start, end } */
export function inlineTags(s) {
    const out = [];
    const re = /@(UUID|Damage|Check|Template|Compendium)\[/g;
    let m;
    while ((m = re.exec(s))) {
        const open = m.index + m[0].length - 1;
        const close = tagEnd(s, open);
        let end = close + 1;
        let label = null;
        if (s[end] === "{") {
            const lc = s.indexOf("}", end);
            if (lc > 0) {
                label = s.slice(end + 1, lc);
                end = lc + 1;
            }
        }
        out.push({ kind: m[1], inner: s.slice(open + 1, close), label, start: m.index, end });
        re.lastIndex = end;
    }
    return out;
}

/** Plain words of some text: tags become their label */
export function plainOf(html) {
    let s = String(html ?? "");
    const tags = inlineTags(s);
    for (const tag of tags.reverse()) {
        let word = tag.label;
        if (word === null) {
            if (tag.kind === "Damage") word = `${tag.inner.split("|")[0].replace(/[()]/g, "").replace(/\[([a-z,]+)\]/g, " $1")} damage`;
            else if (tag.kind === "Check") word = `${tag.inner.split("|")[0]} save`;
            else if (tag.kind === "Template") word = "";
            else {
                const last = tag.inner.split("|")[0].split(".").pop();
                word = ID_TO_SLUG[last] ?? last.replace(/^Effect: /, "");
            }
        }
        s = s.slice(0, tag.start) + word + s.slice(tag.end);
    }
    return s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[–—−]/g, "-").replace(/\s+/g, " ").trim();
}

/** Sentences of a section, keeping the inline tags in each */
export function sentencesOf(html) {
    const s = String(html ?? "").replace(/<\/p>\s*<p>/g, " ¶ ").replace(/<(?:br|hr)\s*\/?>/g, " ¶ ").replace(/<[^>]+>/g, " ");
    // protect dots inside tags and labels
    const tags = inlineTags(s);
    let masked = s;
    for (const tag of [...tags].reverse()) masked = masked.slice(0, tag.start) + masked.slice(tag.start, tag.end).replace(/[.!?]/g, "\u0001") + masked.slice(tag.end);
    return masked
        .split(/(?<=[.!?])\s+(?=[A-Z@(])|\s*¶\s*/)
        .map((x) => x.replace(/\u0001/g, ".").trim())
        .filter(Boolean);
}

/** A time in a sentence */
export function durationIn(plain) {
    const p = plain.toLowerCase();
    let m = p.match(/\bfor (\d+|a|an|one|two|three|four|five|six|ten) (round|minute|hour|day)s?\b/);
    if (m) {
        const value = Number(m[1]) || NUMBER_WORDS[m[1]] || 1;
        return { value, unit: { round: "rounds", minute: "minutes", hour: "hours", day: "days" }[m[2]], expiry: "turn-start", sustained: false };
    }
    m = p.match(/\b(?:until|before) the (start|end) of (your|its|their|the target's|the creature's|that creature's|the [a-z]+'s) (next |current )?turn\b/);
    if (m) {
        const who = m[2] === "your" ? "self" : "other";
        return { turn: who, expiry: m[1] === "start" ? "turn-start" : "turn-end", next: m[3] !== "current " };
    }
    m = p.match(/\b(?:until|before) the (start|end) of (your|its) turn\b/);
    if (m) return { turn: m[2] === "your" ? "self" : "other", expiry: m[1] === "start" ? "turn-start" : "turn-end", next: false };
    m = p.match(/\b(?:as long as|while) (?:it(?:'s| is)|they(?:'re| are)|you(?:'re| are)) ([a-z-]+)\b/);
    if (m && CONDITION_IDS[m[1]]) return { value: -1, unit: "unlimited", expiry: null, sustained: false, whileCondition: m[1] };
    if (/\buntil (?:it|they|you) (?:escapes?|stands?|leaves?|moves?)|\bas long as\b|\bwhile\b/.test(p)) return { value: -1, unit: "unlimited", expiry: null, sustained: false };
    return null;
}

const SELF_SUBJECT = /^(?:[^,]{0,60},\s*)?(?:you\b|your (?!target|foe|enemy|opponent|critical|attacks?|strikes?|weapon|spell|quip|blow|shot)\w)/i;
const OTHER_SUBJECT = /^(?:[^,]{0,60},\s*)?(?:the target|the creature|the triggering creature|that creature|the foe|the enemy|the attacker|the opponent|the victim|it|they|each (?:target|creature|enemy|foe)|any creature|a creature|creatures?|your (?:foe|enemy|opponent|target)|the [a-z]+ (?:creature|target))\b/i;
const ALLY_SUBJECT = /^(?:[^,]{0,60},\s*)?(?:your ally|an ally|the ally|each ally|allies|your allies)\b/i;
const ALLY_OBJECT = /\b(?:grant|give)s? (?:your|an|the|each) all(?:y|ies)\b/i;

/** Whom a sentence happens to: "self" (the ability's user), "other" (its target, or the saver), "ally" */
export function recipientOf(plain, side) {
    if (ALLY_SUBJECT.test(plain) || ALLY_OBJECT.test(plain)) return "ally";
    if (side === "save") {
        // a save is written about the saver ("The creature is frightened"); "you" in a monster's text is the monster
        if (OTHER_SUBJECT.test(plain)) return "other";
        if (SELF_SUBJECT.test(plain)) return /\byou (?:are|become|take|fall)\b/i.test(plain) && /\bsave\b/.test(plain) ? "other" : "self";
        return "other";
    }
    if (SELF_SUBJECT.test(plain) && !/^(?:[^,]{0,60},\s*)?you (?:grant|give|deal|knock|push|move|throw|make|have|render|leave|cause|inflict|pin|trip)\b/i.test(plain)) return "self";
    return "other";
}

const NEGATED = /\b(?:no longer|not|isn't|aren't|can't|cannot|immune|immunity|instead of|removes?|removed|reduces?|reduced|ends?|unless|except|already|prevents?|rather than|would be|as if|treated as|counteract|unaffected)\b[^.;]*$/i;
const CONDITIONAL = /^(?:if|when|whenever|each time|once per|while|as long as|after)\b/i;

/** Conditions named in a sentence: linked ones keep their value; plain ones need a number when they have values */
export function conditionsInSentence(sentence) {
    const found = new Map();
    for (const tag of inlineTags(sentence)) {
        if (tag.kind !== "UUID" || !/conditionitems/i.test(tag.inner)) continue;
        const key = tag.inner.split(".").pop();
        const slug = ID_TO_SLUG[key] ?? key.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
        if (!CONDITION_IDS[slug] && !RELATIVE.has(slug)) continue;
        const before = plainOf(sentence.slice(0, tag.start));
        if (NEGATED.test(before.split(/[.;]/).pop() ?? "")) continue;
        const value = Number(String(tag.label ?? "").match(/(\d+)\s*$/)?.[1]) || null;
        found.set(slug, Math.max(found.get(slug) ?? 0, value ?? 0) || null);
    }
    // plain words
    const plain = plainOf(sentence.replace(/@UUID\[[^\]]*conditionitems[^\]]*\](?:\{[^}]*\})?/gi, " ¤ ")).toLowerCase().replace(/\bgains? concealment\b/g, "becomes concealed");
    for (const slug of PLAIN_CONDITIONS) {
        if (found.has(slug)) continue;
        const re = new RegExp(`\\b${slug.replace("-", "[- ]")}\\b(?:\\s+(\\d+))?`, "g");
        for (const m of plain.matchAll(re)) {
            const before = plain.slice(0, m.index);
            const rest = plain.slice(m.index + m[0].length);
            if (NEGATED.test(before)) continue;
            if (/^\s*(?:condition|value)\b/.test(rest) || /\b(?:the|its|their|this|that|maximum of|minimum of|up to|while|if)\s*$/.test(before)) continue;
            const value = VALUED.includes(slug) ? Number(m[1]) || null : null;
            if (VALUED.includes(slug) && !value) continue;
            found.set(slug, value);
            break;
        }
    }
    return [...found.entries()].filter(([slug]) => !RELATIVE.has(slug)).map(([slug, value]) => ({ slug, value }));
}

/** Conditions a sentence takes away ("is no longer frightened", "removes the grabbed condition") */
export function removalsIn(plain) {
    const out = new Set();
    const p = plain.toLowerCase();
    for (const m of p.matchAll(/\b(?:no longer|stops? being|removes? (?:the |its |your )?|ends? (?:the |its |your )?)([a-z-]+)(?: condition)?/g)) {
        if (CONDITION_IDS[m[1]] && !RELATIVE.has(m[1])) out.add(m[1]);
    }
    return [...out];
}

/** Effects linked in a sentence (anything that isn't a condition, action or spell; checked when applied) */
export function linksIn(sentence) {
    return inlineTags(sentence)
        .filter((tag) => tag.kind === "UUID" && !/conditionitems|actionspf2e|spells-srd|journals|feats-srd|classfeatures|equipment-srd|bestiary-ability/i.test(tag.inner))
        .map((tag) => tag.inner.split("|")[0]);
}

/** Damage in a sentence: @Damage tags and "takes 2d6 fire damage" */
export function damageInSentence(sentence) {
    const out = [];
    for (const tag of inlineTags(sentence)) {
        if (tag.kind !== "Damage") continue;
        const formula = tag.inner.split("|")[0];
        if (/\[[^\]]*healing/.test(formula)) continue;
        out.push(formula);
    }
    const plain = plainOf(sentence.replace(/@Damage\[/g, "@Skip[")).replace(/@Skip\[[^\]]*\]+/g, " ");
    if (!out.length && /\btakes?\b|\bdeals?\b|\bdamage\b/i.test(plain) && !/\b(?:no|half|double|extra|additional|the same|equal to)\b[^.]*damage/i.test(plain)) {
        const untyped = plain.match(/\btakes? (\d+d\d+(?:\s*[+-]\s*\d+)?|\d+) damage\b/i);
        if (untyped) out.push(`(${untyped[1].replace(/\s+/g, "")})[untyped]`);
        for (const m of plain.matchAll(/\b(\d+d\d+(?:\s*[+-]\s*\d+)?|\d+)\s+(persistent\s+)?([a-z]+)\s+damage\b/gi)) {
            const type = m[3].toLowerCase();
            if (!(globalThis.CONFIG?.PF2E?.damageTypes ?? DAMAGE_TYPES)[type] && !DAMAGE_TYPES[type]) continue;
            out.push(`(${m[1].replace(/\s+/g, "")})[${m[2] ? "persistent," : ""}${type}]`);
        }
    }
    return out;
}
const DAMAGE_TYPES = Object.fromEntries(["acid", "bludgeoning", "cold", "electricity", "fire", "force", "mental", "piercing", "poison", "slashing", "sonic", "spirit", "vitality", "void", "bleed", "precision", "untyped"].map((d) => [d, d]));

/** Healing and temporary HP */
export function healingIn(sentence) {
    const out = { heal: null, temp: null };
    for (const tag of inlineTags(sentence)) {
        if (tag.kind === "Damage" && /\[[^\]]*healing/.test(tag.inner)) out.heal = tag.inner.split("|")[0];
    }
    const p = plainOf(sentence);
    const heal = p.match(/\bregains? (\d+d\d+(?:\s*[+-]\s*\d+)?|\d+) (?:hit points|hp)\b/i);
    if (heal && !out.heal) out.heal = heal[1].replace(/\s+/g, "");
    const temp = p.match(/\b(?:gains?|get) (\d+d\d+(?:\s*[+-]\s*\d+)?|\d+) temporary hit points\b/i) ?? p.match(/\b(?:gains?|get) temporary hit points equal to (\d+)\b/i);
    if (temp) out.temp = temp[1].replace(/\s+/g, "");
    return out;
}

/** "push it 10 feet away", "is knocked back 5 feet", "pull the creature 5 feet" */
export function moveIn(plain) {
    const p = plain.toLowerCase();
    if (/\byou can (?:push|move|knock)\b|\b(?:stride|step|fly|swim|climb|burrow|leap)s?\b/.test(p)) return null;
    let m = p.match(/\b(?:push(?:es|ed)?|knock(?:s|ed)?\b(?: \w+)?(?: back| away)?|shove[sd]?|flung|hurled|(?:is |are )?moved)\b[^.;]*?\b(\d+) feet/);
    if (m && Number(m[1]) > 0 && !/\bcloser\b|\btoward/.test(p.slice(m.index, m.index + m[0].length + 30))) return { feet: Number(m[1]), dir: "away" };
    m = p.match(/\b(?:pull(?:s|ed)?|drag(?:s|ged)?|moved?)\b[^.;]*?\b(\d+) feet[^.;]*\b(?:closer|toward)/) ?? p.match(/\b(?:pull(?:s|ed)?|drag(?:s|ged)?)\b[^.;]*?\b(\d+) feet/);
    if (m) return { feet: Number(m[1]), dir: "toward" };
    return null;
}

const SELECTORS = [
    [/\barmor class\b|\bac\b/, "ac"],
    [/\bfortitude (?:saves?|saving throws?)\b/, "fortitude"],
    [/\breflex (?:saves?|saving throws?)\b/, "reflex"],
    [/\bwill (?:saves?|saving throws?)\b/, "will"],
    [/\bsaving throws?\b|\bsaves\b/, "saving-throw"],
    [/\bperception(?: checks?)?\b/, "perception"],
    [/\b(?:spell )?attack rolls?\b|\battacks?\b/, "attack-roll"],
    [/\bdamage rolls?\b/, "damage"],
    [/\bskill checks?\b/, "skill-check"],
    [/\bspeeds?\b/, "all-speeds"],
    [/\bspell dcs?\b/, "spell-dc"],
];

/** Bonuses and penalties: "takes a -2 status penalty to Perception checks and Will saves" */
export function modifiersIn(plain) {
    const out = [];
    const p = plain.toLowerCase().replace(/[–—−]/g, "-");
    for (const m of p.matchAll(/([+-])\s?(\d+)(?:-foot)? (circumstance |status |item )?(bonus|penalty) (?:to|on) ([^.;]+?)(?=(?:,? (?:until|for|against|as long|while|and (?:is|are|becomes?|takes?|gains?))\b)|[.;]|$)/g)) {
        const value = Number(m[2]) * (m[1] === "-" || m[4] === "penalty" ? -1 : 1);
        const type = (m[3] ?? "").trim() || "untyped";
        const what = m[5];
        const selectors = SELECTORS.filter(([re]) => re.test(what)).map(([, sel]) => sel);
        // a skill by name
        for (const [slug, data] of Object.entries(globalThis.CONFIG?.PF2E?.skills ?? {})) {
            const label = String(globalThis.game?.i18n?.localize?.(typeof data === "string" ? data : data?.label ?? slug) ?? slug).toLowerCase();
            if (new RegExp(`\\b${label}\\b`).test(what) && !selectors.includes(slug)) selectors.push(slug);
        }
        if (/\bspeeds?\b/.test(what)) {
            const feet = Number(m[2]) * (m[4] === "penalty" || m[1] === "-" ? -1 : 1);
            out.push({ selectors: ["all-speeds"], value: feet, type, once: false });
            continue;
        }
        if (!selectors.length) continue;
        // "AC" swallowed by "attacks": keep the more specific
        const specific = selectors.some((x) => ["fortitude", "reflex", "will"].includes(x));
        const cleaned = specific ? selectors.filter((x) => x !== "saving-throw") : selectors;
        const once = /\b(?:next|triggering)\b/.test(what) || /\bnext\b/.test(p.slice(m.index, m.index + m[0].length + 40));
        const against = /\bagainst (?:you|your)\b/.test(p.slice(m.index, m.index + m[0].length + 30));
        out.push({ selectors: [...new Set(cleaned)], value, type, once, against });
    }
    return out;
}

/** "The target is off-guard against melee attacks you attempt against it" / "You are off-guard against its attacks" */
export function relativeOffGuard(plain) {
    const p = plain.toLowerCase();
    if (!/\boff[- ]guard\b/.test(p)) return null;
    const melee = /\bmelee\b/.test(p);
    const once = /\bnext (?:melee |ranged )?(?:attack|strike)\b/.test(p);
    // "You are off-guard against melee attacks the target attempts against you"
    if (/\boff[- ]guard (?:to|against) (?:the next |melee |ranged )*(?:attacks?|strikes?)? ?(?:from )?(?:the target|it|that creature|the creature|the triggering creature|your foe|the [a-z]+)(?:'s attacks| (?:attempts?|makes?))/.test(p)) {
        return { melee, once, towards: "other" };
    }
    // "The target is off-guard against melee attacks that you attempt against it", "off-guard to you"
    if (/\boff[- ]guard (?:to you|to your (?:attacks|allies)|against (?:the next |your |melee |ranged )*(?:attacks?|strikes?)(?: (?:that )?you)?)/.test(p) || /off[- ]guard against [^.]*\byou (?:attempt|make)\b/.test(p)) {
        return { melee, once, towards: "self" };
    }
    return null;
}

/** Everything one sentence does */
export function readSentence(sentence, side) {
    const plain = plainOf(sentence);
    const conditional = CONDITIONAL.test(plain) && !/\bcritically fail|\bfails?\b(?! to)/i.test(plain.split(",")[0]);
    const part = {
        text: plain,
        to: recipientOf(plain, side),
        conditions: [],
        removals: removalsIn(plain),
        links: linksIn(sentence),
        damage: [],
        heal: null,
        temp: null,
        move: moveIn(plain),
        modifiers: [],
        offGuard: relativeOffGuard(plain),
        duration: durationIn(plain),
        conditional,
    };
    if (conditional) return part;
    part.conditions = conditionsInSentence(sentence);
    if (part.offGuard) part.conditions = part.conditions.filter((c) => c.slug !== "off-guard");
    part.damage = damageInSentence(sentence);
    Object.assign(part, healingIn(sentence));
    part.modifiers = modifiersIn(plain);
    // "You are off-guard against melee attacks the target attempts": happens to you, measured against the target
    return part;
}

/** A save named in the text: "must succeed at a DC 25 Will save or become frightened 1" → the failure's text */
function saveOrText(intro) {
    const out = { failure: "", criticalFailure: "", success: "", criticalSuccess: "" };
    for (const sentence of sentencesOf(intro)) {
        const plain = plainOf(sentence);
        const m = plain.match(/\b(?:must|can) (?:attempt|succeed at|make|roll) an? [^.]*?(?:save|saving throw|check)\b[^.]*?\bor\b\s*(.*)$/i);
        if (!m) continue;
        // the tail after "or": "become sickened 1 (plus slowed 1 as long as it's sickened on a critical failure)"
        const tailStart = sentence.toLowerCase().lastIndexOf(" or ");
        let tail = tailStart >= 0 ? sentence.slice(tailStart + 4) : m[1];
        const crit = tail.match(/\(([^)]*?)\bon a critical failure\)/i) ?? tail.match(/,? and (.*?) on a critical failure/i);
        // "pushed 10 feet away from you (or 20 feet on a critical failure)": only the distance changes
        const farther = crit?.[1]?.match(/^\s*or (\d+) feet\s*$/i);
        if (farther) {
            tail = tail.replace(crit[0], "");
            const subject = `The creature ${tail.replace(/^\s*(?:be|become)\b/i, "is").replace(/\s*\.?\s*$/, ".")}`;
            out.failure += ` ${subject}`;
            out.criticalFailure += ` ${subject.replace(/\b\d+ feet\b/, `${farther[1]} feet`)}`;
            continue;
        }
        if (crit) {
            out.criticalFailure += ` ${crit[1].replace(/^\s*plus\s+/i, "")}.`;
            tail = tail.replace(crit[0], "");
        }
        const subject = `The creature ${tail.replace(/^\s*(?:be|become)\b/i, "becomes").replace(/\s*\.?\s*$/, ".")}`;
        out.failure += ` ${subject}`;
        const critExtra = out.criticalFailure;
        const critSubject = critExtra && moveIn(plainOf(critExtra)) ? subject.replace(/\b\d+ feet\b/g, "0 feet") : subject;
        out.criticalFailure = ` ${critSubject}${critExtra ? ` The creature also becomes${critExtra.replace(/^\s*plus\b/i, "")}` : ""}`;
    }
    return out;
}

/** The parts of an item's text for one result. side: "check" (the user rolled) or "save" (the other side saved) */
/** Effect links that stand alone in their own paragraph ("<p>@UUID[...Effect: Treat Poison]</p>"): the effect for every result */
export function standaloneLinks(html) {
    const out = [];
    for (const m of String(html ?? "").matchAll(/<p>\s*(?:<[^>]+>\s*)*@UUID\[([^\]]+)\](?:\{[^}]*\})?\s*(?:<\/[^>]+>\s*)*<\/p>/g)) {
        if (/conditionitems|actionspf2e|spells-srd|journals/i.test(m[1])) continue;
        out.push({ uuid: m[1], match: m[0] });
    }
    return out;
}

export function readOutcome(item, degreeKey, { side = "check", html = null } = {}) {
    let text = expandText(html ?? rawDescription(item));
    const standalone = standaloneLinks(text);
    for (const s of standalone) text = text.replace(s.match, "");
    const { intro, sections, hasSections } = sectionsOf(text);
    let body = sections[degreeKey] ?? "";
    if (!hasSections) {
        const fallback = saveOrText(intro);
        body = fallback[degreeKey] ?? "";
    }
    const introDamage = new Set(inlineTags(intro).filter((tag) => tag.kind === "Damage").map((tag) => tag.inner.split("|")[0].replace(/[()\s]/g, "")));
    const parent = inheritsFrom(degreeKey, plainOf(body));
    const own = sentencesOf(body);
    let inherited = parent ? sentencesOf(sections[parent] ?? "") : [];
    // "As failure, but pushed 20 feet": the critical failure's own push replaces the failure's
    if (inherited.length && own.some((x) => moveIn(plainOf(x)))) inherited = inherited.map((x) => (moveIn(plainOf(x)) ? x.replace(/\b\d+ feet\b/g, "0 feet") : x));
    const sentences = [...inherited, ...own];
    const parts = sentences.map((s) => readSentence(s, side)).filter((p) => !p.conditional && hasEffect(p));
    // "…clumsy 1 and enfeebled 1 until the end of your next turn. @UUID[Effect: Crushing]": the effect is those conditions
    const linkOnly = parts.some((p) => p.links.some((l) => /effects?\./i.test(l)) && !p.conditions.length && !p.modifiers.length && !p.damage.length);
    if (linkOnly) for (const p of parts) if (!p.links.length) Object.assign(p, { conditions: [], modifiers: [], offGuard: null });
    for (const p of parts) p.damage = p.damage.filter((f) => !introDamage.has(f.replace(/[()\s]/g, "")));
    if (standalone.length && hasSections && body) {
        // the linked effect carries this result's bonus or penalty: use it instead of reading the numbers
        for (const p of parts) p.modifiers = [];
        const to = sentences.map((x) => recipientOf(plainOf(x), side)).find((r) => r !== "other") ?? "other";
        parts.push({ ...readSentence("", side), to, links: standalone.map((x) => x.uuid), text: "", whole: true });
    }
    return parts.filter((p) => hasEffect(p));
}

export function hasEffect(p) {
    return !!(p.conditions.length || p.removals.length || p.links.length || p.damage.length || p.heal || p.temp || p.move || p.modifiers.length || p.offGuard);
}

/* -------------------------------------------- */
/*  Applying                                    */
/* -------------------------------------------- */

function docOf(uuid) {
    try {
        return uuid ? fromUuidSync(uuid) : null;
    } catch {
        return null;
    }
}

/** Turn a parsed time into an effect duration, and whose turn it follows */
function timing(duration, { self, selfToken, other, otherToken, recipient }) {
    if (!duration) return null;
    if (!duration.turn) return { duration, from: "self" };
    const turnActor = duration.turn === "self" ? self : recipient === self ? other : recipient;
    const turnToken = duration.turn === "self" ? selfToken : recipient === self ? otherToken : tokenOf(recipient);
    // "your next turn" used on your own turn: next round; on someone else's turn: later this round if you haven't acted
    const inCombat = !!game.combat?.started;
    const isTheirTurn = inCombat && (game.combat.combatant?.actor === turnActor || game.combat.combatant?.tokenId === turnToken?.id);
    let value = 1;
    if (!duration.next) value = 0;
    else if (inCombat && !isTheirTurn && actsLaterThisRound(turnActor, turnToken)) value = 0;
    return { duration: { value, unit: "rounds", expiry: duration.expiry, sustained: false }, from: duration.turn === "self" ? "self" : "turn", turnActor, turnToken };
}

function contextFor(originActor, originToken, actor, token, roll) {
    return {
        origin: { actor: originActor?.uuid ?? actor.uuid, token: originToken?.uuid ?? null, item: null, spellcasting: null, rollOptions: [] },
        target: { actor: actor.uuid, token: token?.uuid ?? null },
        roll: roll ?? null,
    };
}

async function setConditionAtLeast(record, actor, slug, value, source = null) {
    const existing = actor.itemTypes?.condition?.find((c) => c.slug === slug && !c.isLocked);
    // who gave it (not for what a creature does to itself)
    const from = source?.actor && source.actor !== actor.uuid ? source : null;
    if (existing) {
        const current = existing._source?.system?.value?.value;
        if (typeof current === "number" && value && current < value) {
            record.steps.push({ kind: "conditionValue", actor: actor.uuid, slug, value: current });
            await game.pf2e.ConditionManager.updateConditionValue(existing.id, actor, value);
            if (from) await Sources.recordConditionSource(actor, slug, from).catch(() => {});
        }
        return;
    }
    await actor.increaseCondition(slug, value ? { value } : {});
    record.steps.push({ kind: "condition", actor: actor.uuid, slug });
    if (from) await Sources.recordConditionSource(actor, slug, from).catch(() => {});
}

async function createEffect(record, actor, data) {
    const [created] = (await actor.createEmbeddedDocuments("Item", [data])) ?? [];
    if (created) record.steps.push({ kind: "item", actor: actor.uuid, id: created.id });
    return created ?? null;
}

const OFF_GUARD = "Compendium.pf2e.conditionitems.Item.AJh5ex99aV6VTggg";

/**
 * Apply what one result does. `self` is the ability's user, `other` its target (or the saver). Returns a record of
 * the steps, for undo, and a short summary.
 */
export async function applyOutcome({ item, degree, side = "check", self, selfToken = null, other = null, otherToken = null, allies = [], roll = null, html = null, record = null, label = null, adjustLink = null, noDamage = false, moveAnchor = null }) {
    const degreeKey = typeof degree === "number" ? DEGREES[degree] : degree;
    record ??= { steps: [], summary: [] };
    if (!degreeKey || !self) return record;
    const parts = readOutcome(item, degreeKey, { side, html });
    if (!parts.length) return record;
    selfToken ??= tokenOf(self);
    otherToken ??= other ? tokenOf(other) : null;
    const name = label ?? item?.name ?? "";
    const img = item?.img ?? "icons/svg/aura.svg";
    for (const part of parts) {
        const recipients = part.to === "self" ? [[self, selfToken]] : part.to === "ally" ? (allies.length ? allies.map((a) => [a.actor ?? a, a.actor ? a : tokenOf(a)]) : other ? [[other, otherToken]] : []) : other ? [[other, otherToken]] : [];
        for (const [actor, token] of recipients) {
            if (!actor) continue;
            try {
                await applyPart(record, part, { actor, token, self, selfToken, other, otherToken, item, name, img, degreeKey, roll, adjustLink, noDamage, moveAnchor });
            } catch (err) {
                warn(`Result of ${name}`, err);
            }
        }
    }
    return record;
}

async function applyPart(record, partIn, { actor, token, self, selfToken, other, otherToken, item, name, img, degreeKey, roll, adjustLink = null, noDamage = false, moveAnchor = null }) {
    let part = partIn;
    const time = timing(part.duration, { self, selfToken, other, otherToken, recipient: actor });
    const originFor = () => (time?.from === "turn" ? [time.turnActor, time.turnToken] : [self, selfToken]);
    const sourceFor = () => {
        const [a, tk] = originFor();
        return { actor: a?.uuid ?? null, token: tk?.uuid ?? tk?.document?.uuid ?? null, item: item?.name ?? name ?? null };
    };
    const versus = actor === self ? [other, otherToken] : [self, selfToken];
    const said = [];

    // Conditions taken away
    for (const slug of part.removals) {
        const cond = actor.itemTypes?.condition?.find((c) => c.slug === slug);
        if (!cond) continue;
        record.steps.push({ kind: "restore", actor: actor.uuid, data: cond.toObject() });
        await actor.decreaseCondition?.(slug, { forceRemove: true });
        said.push(t("Results.Removed", { condition: slug }));
    }

    // Conditions, bonuses and "off-guard to you": an effect when timed or relative, else the condition itself
    const rules = [];
    const relative = part.modifiers.some((m) => m.against);
    if (relative && versus[1]) rules.push({ key: "TokenMark", slug: "nga-versus", uuid: versus[1].uuid });
    for (const m of part.modifiers) {
        for (const selector of m.selectors) {
            const rule = { key: "FlatModifier", selector, type: m.type, value: m.value, label: name };
            if (m.once) rule.removeAfterRoll = true;
            if (m.against) rule.predicate = ["target:mark:nga-versus"];
            rules.push(rule);
        }
    }
    if (part.offGuard) {
        // the one who gets the benefit carries an ephemeral off-guard on the other, for its attacks against them
        const predicate = ["target:mark:nga-versus", ...(part.offGuard.melee ? ["item:melee"] : [])];
        if (part.offGuard.towards === "self" && actor !== self) {
            // the target is off-guard to you: you carry it
            const [benefit, benefitToken] = [self, selfToken];
            const data = effectData({ name: `${name} (${t("Results.OffGuardTo", { name: token?.name ?? actor.name })})`, img, duration: time?.duration ?? { value: 0, unit: "rounds", expiry: "turn-end", sustained: false }, context: contextFor(...originFor(), benefit, benefitToken, roll),
                rules: [{ key: "TokenMark", slug: "nga-versus", uuid: token?.uuid ?? null }, { key: "EphemeralEffect", affects: "target", selectors: ["strike-attack-roll"], uuid: OFF_GUARD, predicate }],
                flags: { offGuard: { versus: token?.uuid ?? null, once: !!part.offGuard.once } } });
            if (token?.uuid) await createEffect(record, benefit, data);
        } else {
            // you are off-guard to the target: the target carries it
            const [benefit, benefitToken] = actor === self ? [other, otherToken] : [self, selfToken];
            const victimToken = actor === self ? selfToken : token;
            if (benefit && victimToken?.uuid) {
                const data = effectData({ name: `${name} (${t("Results.OffGuardTo", { name: victimToken.name })})`, img, duration: time?.duration ?? { value: 1, unit: "rounds", expiry: "turn-end", sustained: false }, context: contextFor(...originFor(), benefit, benefitToken, roll),
                    rules: [{ key: "TokenMark", slug: "nga-versus", uuid: victimToken.uuid }, { key: "EphemeralEffect", affects: "target", selectors: ["strike-attack-roll"], uuid: OFF_GUARD, predicate }],
                    flags: { offGuard: { versus: victimToken.uuid, once: !!part.offGuard.once } } });
                await createEffect(record, benefit, data);
            }
        }
        said.push(t("Results.OffGuard"));
    }

    const whileCond = part.duration?.whileCondition;
    if (whileCond && part.conditions.some((c) => c.slug === whileCond)) {
        for (const c of part.conditions.filter((x) => x.slug === whileCond)) await setConditionAtLeast(record, actor, c.slug, c.value, sourceFor());
        part = { ...part, conditions: part.conditions.filter((x) => x.slug !== whileCond) };
    }
    const timed = time && part.conditions.length;
    if (part.conditions.length && !timed && !rules.length) {
        for (const c of part.conditions) await setConditionAtLeast(record, actor, c.slug, c.value, sourceFor());
    } else if (part.conditions.length || rules.length) {
        const grant = part.conditions
            .filter((c) => conditionUuid(c.slug))
            .map((c) => ({ key: "GrantItem", uuid: conditionUuid(c.slug), ...(c.value ? { alterations: [{ mode: "override", property: "badge-value", value: c.value }] } : {}) }));
        await createEffect(record, actor, effectData({
            name: `${name}${degreeKey ? ` (${t(`Results.Degree.${degreeKey}`)})` : ""}`,
            img,
            duration: time?.duration ?? { value: -1, unit: "unlimited", expiry: null, sustained: false },
            context: contextFor(...originFor(), actor, token, roll),
            rules: [...grant, ...rules],
            description: part.text,
            flags: part.duration?.whileCondition ? { whileCondition: part.duration.whileCondition } : {},
        }));
    }
    if (part.conditions.length) said.push(part.conditions.map((c) => (c.value ? `${c.slug} ${c.value}` : c.slug)).join(", "));
    if (part.modifiers.length && !part.offGuard) said.push(part.modifiers.map((m) => `${m.value > 0 ? "+" : ""}${m.value} ${m.selectors.join("/")}`).join(", "));

    // Linked effects (with the roll, so "choose by your result" effects pick themselves)
    for (const uuid of part.links) {
        let doc = null;
        try {
            doc = await fromUuid(uuid);
        } catch {
            doc = null;
        }
        if (doc?.type !== "effect") continue;
        const source = doc.toObject();
        source._stats = { ...(source._stats ?? {}), compendiumSource: doc.uuid };
        source.system.context = contextFor(...originFor(), actor, token, roll);
        if (time?.duration) source.system.duration = time.duration;
        if (adjustLink && adjustLink(source, doc) === false) continue;
        const old = (actor.itemTypes?.effect ?? []).filter((e) => e.sourceId === doc.uuid && e.system?.context?.origin?.actor === self.uuid);
        for (const e of old) record.steps.push({ kind: "restore", actor: actor.uuid, data: e.toObject() });
        if (old.length) await actor.deleteEmbeddedDocuments("Item", old.map((e) => e.id));
        await createEffect(record, actor, source);
        said.push(doc.name);
    }

    // Damage, healing, temporary HP (not when the caller rolls those itself: Spell Automation)
    if (noDamage) part = { ...part, damage: [], heal: null, temp: null };
    for (const formula of part.damage) {
        const amount = await rollAndApply(record, token, formula, { origin: self, flavor: name, rollData: item?.getRollData?.() ?? self?.getRollData?.() ?? {} });
        if (amount !== null) said.push(t("Results.Damage", { formula: formula.replace(/[()]/g, "") }));
    }
    if (part.heal && token) {
        const roll = await new Roll(part.heal).evaluate();
        const healed = await healToken(token, roll.total);
        if (healed) record.steps.push({ kind: "healed", token: token.uuid, amount: healed });
        said.push(t("Results.Healed", { amount: healed }));
    }
    if (part.temp && actor.system?.attributes?.hp) {
        const roll = await new Roll(part.temp).evaluate();
        const current = actor.system.attributes.hp.temp ?? 0;
        if (roll.total > current) {
            record.steps.push({ kind: "temp", actor: actor.uuid, value: current });
            await actor.update({ "system.attributes.hp.temp": roll.total });
            said.push(t("Results.TempHP", { amount: roll.total }));
        }
    }

    // Pushed or pulled
    // toward or away from another point when asked ("toward the center" of an area)
    const anchor = moveAnchor ?? versus[1];
    if (part.move && actor !== self && token && anchor && (moveAnchor || token.parent === anchor.parent)) {
        const from = { x: token.x, y: token.y };
        const dest = part.move.dir === "away" ? pushDestination(token, anchor, part.move.feet) : pullDestination(token, anchor, part.move.feet);
        if (dest.x !== from.x || dest.y !== from.y) {
            record.steps.push({ kind: "move", token: token.uuid, x: from.x, y: from.y });
            await moveTo(token, dest);
            said.push(t(part.move.dir === "away" ? "Results.Pushed" : "Results.Pulled", { feet: part.move.feet }));
        }
    }

    if (said.length) record.summary.push(`<strong>${esc(token?.name ?? actor.name)}</strong>: ${esc(said.join("; "))}`);
}

function effectData({ name, img, duration, context, rules, description = "", flags = {} }) {
    return {
        type: "effect",
        name,
        img,
        system: { slug: null, description: { value: description ? `<p>${esc(description)}</p>` : "" }, duration, tokenIcon: { show: true }, rules, context },
        flags: { [MOD]: { result: true, ...flags } },
    };
}

/** Toward another token, stopping next to it */
function pullDestination(doc, toward, feet) {
    const size = canvas?.grid?.size ?? 100;
    const per = canvas?.scene?.grid?.distance ?? 5;
    let pos = { x: doc.x, y: doc.y };
    for (let i = 0; i < Math.floor(feet / per); i++) {
        const dx = Math.sign(toward.x - pos.x);
        const dy = Math.sign(toward.y - pos.y);
        const next = { x: pos.x + dx * size, y: pos.y + dy * size };
        const w = (toward.width ?? 1) * size;
        const h = (toward.height ?? 1) * size;
        if (next.x < toward.x + w && next.x + (doc.width ?? 1) * size > toward.x && next.y < toward.y + h && next.y + (doc.height ?? 1) * size > toward.y) break;
        pos = next;
    }
    return pos;
}

async function rollAndApply(record, token, formula, { origin, flavor, rollData = {} }) {
    const RollClass = damageRollClass();
    if (!RollClass || !token?.actor) return null;
    try {
        const roll = await new RollClass(formula.startsWith("{") ? formula : `{${formula}}`, rollData).evaluate();
        await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: origin }), flavor: `<div class="nga-flavor">${esc(flavor)}</div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
        const before = token.actor.system?.attributes?.hp?.value ?? 0;
        await token.actor.applyDamage({ damage: roll, token, rollOptions: new Set() });
        const after = token.actor.system?.attributes?.hp?.value ?? before;
        if (before > after) record.steps.push({ kind: "damage", token: token.uuid, amount: before - after });
        return before - after;
    } catch (err) {
        warn(`Could not roll ${formula}`, err);
        return null;
    }
}

/** Take back what a result did */
export async function undoOutcome(record) {
    for (const step of [...(record?.steps ?? [])].reverse()) {
        try {
            if (step.kind === "item") {
                const actor = docOf(step.actor);
                if (actor?.items?.get?.(step.id)) await actor.deleteEmbeddedDocuments("Item", [step.id]);
            } else if (step.kind === "restore") {
                const actor = docOf(step.actor);
                if (actor && !actor.items?.get?.(step.data._id)) await actor.createEmbeddedDocuments("Item", [step.data], { keepId: true });
            } else if (step.kind === "condition") {
                const actor = docOf(step.actor);
                if (actor?.hasCondition?.(step.slug)) await actor.decreaseCondition?.(step.slug, { forceRemove: true });
            } else if (step.kind === "conditionValue") {
                const actor = docOf(step.actor);
                const cond = actor?.itemTypes?.condition?.find((c) => c.slug === step.slug);
                if (cond) await game.pf2e.ConditionManager.updateConditionValue(cond.id, actor, step.value);
            } else if (step.kind === "move") {
                const tok = docOf(step.token);
                if (tok) await moveTo(tok, { x: step.x, y: step.y });
            } else if (step.kind === "damage") {
                const tok = docOf(step.token);
                if (tok) await healToken(tok, step.amount);
            } else if (step.kind === "healed") {
                const tok = docOf(step.token);
                if (tok?.actor) await tok.actor.applyDamage({ damage: step.amount, token: tok });
            } else if (step.kind === "temp") {
                const actor = docOf(step.actor);
                if (actor) await actor.update({ "system.attributes.hp.temp": step.value });
            }
        } catch (err) {
            warn("Could not take back a result", err);
        }
    }
    if (record) record.steps = [];
}

/** Post what happened (one short line per creature) */
export async function announce(record, { actor, title }) {
    if (!record?.summary?.length) return;
    try {
        await ChatMessage.create({
            speaker: ChatMessage.getSpeaker({ actor }),
            content: `<div class="nga-note nga-results"><div class="nga-note-title">${esc(title)}</div><ul class="nga-lines">${record.summary.map((line) => `<li>${line}</li>`).join("")}</ul></div>`,
            flags: { [MOD]: { display: true } },
        });
    } catch (err) {
        warn("Could not post the result", err);
    }
}

/** GM: a condition went away: effects that last "as long as it's sickened" go with it */
export async function onConditionGone(item) {
    const actor = item?.actor;
    if (item?.type !== "condition" || !actor) return;
    if (actor.itemTypes?.condition?.some((c) => c.slug === item.slug && c.id !== item.id)) return;
    const effects = (actor.itemTypes?.effect ?? []).filter((e) => e.flags?.[MOD]?.whileCondition === item.slug);
    if (effects.length) await actor.deleteEmbeddedDocuments("Item", effects.map((e) => e.id)).catch(() => {});
}

export const _internal = { saveOrText, timing, slugOf, traitsOf };
