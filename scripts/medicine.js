/**
 * Treat Wounds and Battle Medicine.
 *
 * Treat Wounds: the system rolls the check and the healing; this applies the healing (or the critical-failure and Risky
 * Surgery damage) to the patients, removes wounded on a success, adds the system's Treat Wounds Immunity effect
 * (10 minutes with Continual Recovery) and skips patients who are still immune. Ward Medic treats several patients.
 *
 * Battle Medicine: using the feat asks for the patient and the DC, rolls the Medicine check, rolls and applies the
 * healing, and adds the system's Battle Medicine Immunity effect (1 day; 1 hour with Godless Healing). A patient
 * still immune to your Battle Medicine is refused, unless Medic Dedication's exception is still available.
 */

import {
    MOD, t, esc, log, warn, setting, isActiveGM, slugOf, hasFeat, tokenOf, note, degreeLabel, DEGREES, damageRollClass,
    healToken, addCompendiumEffect, onAsk, onGM, askUser, asGM, now, durationFor,
} from "./util.js";

const TW_IMMUNITY = "Compendium.pf2e.feat-effects.Item.Lb4q2bBAgxamtix5";
const BM_IMMUNITY = "Compendium.pf2e.feat-effects.Item.2XEYQNZTCGpdkyR6";
const RANKS = ["untrained", "trained", "expert", "master", "legendary"];
const DCS = { trained: 15, expert: 20, master: 30, legendary: 40 };
const BONUS = { 15: 0, 20: 10, 30: 30, 40: 50 };
const MEDIC_BONUS = { 15: 0, 20: 5, 30: 10, 40: 15 };

function medicineRank(actor) {
    const rank = actor?.skills?.medicine?.rank ?? actor?.system?.skills?.medicine?.rank ?? 0;
    return typeof rank === "number" ? rank : RANKS.indexOf(rank);
}

function hasEffect(actor, uuid, origin = null) {
    return (actor?.itemTypes?.effect ?? []).find((e) => (e.sourceId === uuid || e._stats?.compendiumSource === uuid) && (!origin || e.system?.context?.origin?.actor === origin.uuid)) ?? null;
}

/** How many patients Treat Wounds can take (Ward Medic: 2, 4 at master, 8 at legendary) */
function patientLimit(healer) {
    if (!hasFeat(healer, "ward-medic")) return 1;
    const rank = medicineRank(healer);
    return rank >= 4 ? 8 : rank >= 3 ? 4 : 2;
}

/* -------------------------------------------- */
/*  Treat Wounds                                */
/* -------------------------------------------- */

const pending = new Map();
const earlyRolls = new Map();

function isTreatWounds(message) {
    const ctx = message?.flags?.pf2e?.context;
    return ctx?.type === "skill-check" && (ctx.options ?? []).includes("action:treat-wounds");
}

/** The author's client, before the check card exists: remember who is targeted (the patients) */
export function onPreCreate(message, userId) {
    if (!setting("treatWounds") || userId !== game.user.id || !isTreatWounds(message)) return;
    const healer = message.actor;
    const targets = [...(game.user.targets ?? [])].map((tk) => tk.document?.uuid).filter(Boolean).slice(0, patientLimit(healer));
    if (targets.length) message.updateSource({ [`flags.${MOD}.patients`]: targets });
}

/** GM: a Treat Wounds check */
export async function onTreatWoundsCheck(message) {
    if (!setting("treatWounds") || !isActiveGM() || !isTreatWounds(message)) return;
    const healer = message.actor;
    const ctx = message.flags.pf2e.context;
    let patients = message.flags?.[MOD]?.patients ?? (ctx.target?.token ? [ctx.target.token] : []);
    if (!patients.length) {
        const author = message.author?.id ?? message.user?.id;
        const options = candidates(healer).map((tok) => ({ value: tok.uuid, label: tok.name }));
        const chosen = author ? await askUser(author, { kind: "pickPatients", title: t("Medicine.WhoTitle"), options, limit: patientLimit(healer) }) : null;
        patients = Array.isArray(chosen) ? chosen : [];
    }
    const tokens = (await Promise.all(patients.map((u) => fromUuid(u)))).filter((tk) => tk?.actor);
    if (!tokens.length) {
        await note(t("Medicine.NoPatient"), { actor: healer });
        return;
    }
    const degree = DEGREES.indexOf(ctx.outcome ?? "");
    const dcRank = (ctx.options ?? []).map((o) => String(o).match(/^action:treat-wounds:dc-rank:(\w+)$/)?.[1]).find(Boolean);
    const dc = Number(ctx.dc?.value) || DCS[dcRank] || 15;
    const treated = [];
    for (const tok of tokens) {
        const immune = hasEffect(tok.actor, TW_IMMUNITY);
        if (immune) {
            await note(t("Medicine.StillImmuneTW", { target: esc(tok.name) }), { actor: healer });
            continue;
        }
        treated.push(tok);
    }
    if (!treated.length) return;
    const state = { healer, tokens: treated, degree, dc, done: false, riskyDone: false, author: message.author?.id ?? message.user?.id ?? null };
    pending.set(message.id, state);
    // rolls that arrived while we were asking who the patients are
    for (const early of earlyRolls.get(message.id) ?? []) await onTreatWoundsRoll(early);
    earlyRolls.delete(message.id);
    // the system's macro posts the healing right after; a check rolled without it gets our own roll
    setTimeout(() => finishTreatWounds(message.id).catch((err) => warn("Treat Wounds", err)), 2500);
}

function candidates(healer) {
    const scene = canvas?.scene;
    return [...(scene?.tokens ?? [])].filter((tok) => tok.actor && ["character", "npc", "familiar"].includes(tok.actor.type) && (tok.actor === healer || !tok.actor.isEnemyOf?.(healer)) && tok.actor.alliance === healer?.alliance);
}

/** GM: the system's healing (or damage) roll for a Treat Wounds check */
export async function onTreatWoundsRoll(message) {
    if (!setting("treatWounds") || !isActiveGM()) return;
    const parentId = message.flags?.pf2e?.origin?.messageId;
    if (!parentId || message.flags?.[MOD]?.display) return;
    const state = pending.get(parentId);
    if (!state) {
        const parent = game.messages?.get?.(parentId);
        if (parent && isTreatWounds(parent)) {
            const list = earlyRolls.get(parentId) ?? [];
            list.push(message);
            earlyRolls.set(parentId, list);
        }
        return;
    }
    if (state.done && !message.rolls?.[0]) return;
    const roll = message.rolls?.[0];
    if (!roll) return;
    const healing = (roll.kinds instanceof Set ? roll.kinds.has("healing") : false) || /healing/.test(roll.formula ?? "");
    if (healing) {
        state.done = true;
        await treatWith(state, roll.total, parentId);
    } else {
        // critical failure or Risky Surgery: damage
        for (const tok of state.tokens) await tok.actor.applyDamage({ damage: roll, token: tok, rollOptions: new Set(["action:treat-wounds"]) });
        if (state.degree === 0) {
            state.done = true;
            await immunize(state);
        } else state.riskyDone = true;
    }
}

async function finishTreatWounds(id) {
    const state = pending.get(id);
    if (!state || state.done) return;
    state.done = true;
    const { degree, dc, healer } = state;
    const die = hasFeat(healer, "magic-hands") ? "d10" : "d8";
    const bonus = BONUS[dc] ?? 0;
    const formula = degree === 3 ? `4${die}+${bonus}` : degree === 2 ? `2${die}+${bonus}` : degree === 0 ? "1d8" : null;
    if (!formula) {
        await immunize(state);
        pending.delete(id);
        return;
    }
    const RollClass = damageRollClass();
    const roll = RollClass ? await new RollClass(degree === 0 ? `{1d8[untyped]}` : `{(${formula})[healing]}`).evaluate() : null;
    if (!roll) return;
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: healer }), flavor: `<div class="nga-flavor">${t("Medicine.TreatWounds")} (${degreeLabel(degree)})</div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
    if (degree === 0) {
        for (const tok of state.tokens) await tok.actor.applyDamage({ damage: roll, token: tok, rollOptions: new Set(["action:treat-wounds"]) });
        await immunize(state);
    } else await treatWith(state, roll.total, id);
}

/** Ask the healer: a full hour of treatment (double healing)? Mortal Healing: which patients haven't had divine healing today? */
async function treatOptions(state) {
    const { healer, tokens, degree } = state;
    if (setting("treatWoundsOptions") === false || degree < 2) return { hour: false, mortal: new Set() };
    const mortal = degree === 2 && hasFeat(healer, "mortal-healing");
    const answer = state.author ? await askUser(state.author, { kind: "treatOptions", title: t("Medicine.OptionsTitle"), mortal, patients: tokens.map((tk) => ({ value: tk.uuid, label: tk.name })) }, 120_000) : null;
    return { hour: !!answer?.hour, mortal: new Set(mortal ? answer?.mortal ?? [] : []) };
}

onAsk("treatOptions", async ({ title, mortal, patients }) => {
    const rows = mortal ? `<p>${esc(t("Medicine.MortalAsk"))}</p>${patients.map((p, i) => `<label class="nga-check-row"><input type="checkbox" name="m${i}" value="${esc(p.value)}" checked> ${esc(p.label)}</label>`).join("")}` : "";
    return foundry.applications.api.DialogV2.wait({
        window: { title },
        content: `<label class="nga-check-row"><input type="checkbox" name="hour"> ${esc(t("Medicine.HourAsk"))}</label>${rows}`,
        buttons: [{
            action: "ok",
            label: t("Medicine.Treat"),
            default: true,
            callback: (_e, button) => ({ hour: !!button.form.querySelector('[name="hour"]')?.checked, mortal: [...button.form.querySelectorAll('input[name^="m"]:checked')].map((i) => i.value) }),
        }],
        rejectClose: false,
    }).catch(() => null);
});

async function treatWith(state, amount, id) {
    const { healer, tokens, degree, dc } = state;
    const medic = hasFeat(healer, "medic-dedication") && degree >= 2 ? MEDIC_BONUS[dc] ?? 0 : 0;
    const options = await treatOptions(state);
    // Mortal Healing: a success counts as a critical success for these patients (two more dice)
    let extra = 0;
    if (options.mortal.size) {
        const RollClass = damageRollClass();
        const die = hasFeat(healer, "magic-hands") ? "d10" : "d8";
        const more = RollClass ? await new RollClass(`{2${die}[healing]}`).evaluate() : null;
        extra = more?.total ?? 0;
    }
    const lines = [];
    for (const tok of tokens) {
        let total = amount + medic + (options.mortal.has(tok.uuid) ? extra : 0);
        if (options.hour) total *= 2;
        const healed = await healToken(tok, total, ["action:treat-wounds"]);
        if (degree >= 2 && (tok.actor.itemTypes?.condition ?? []).some((c) => c.slug === "wounded")) {
            await tok.actor.decreaseCondition?.("wounded", { forceRemove: true });
            lines.push(t("Medicine.HealedWounded", { target: esc(tok.name), healed }));
        } else lines.push(t("Medicine.Healed", { target: esc(tok.name), healed }));
    }
    await immunize(state);
    const extras = [medic ? t("Medicine.MedicBonus", { n: medic }) : "", options.mortal.size ? t("Medicine.MortalNote", { n: extra }) : "", options.hour ? t("Medicine.HourNote") : ""].filter(Boolean).join(" ");
    await note(`${t("Medicine.TreatWounds")} (${degreeLabel(degree)}): ${lines.join(", ")}${extras ? ` ${extras}` : ""}`, { actor: healer });
    pending.delete(id);
}

async function immunize(state) {
    const minutes = hasFeat(state.healer, "continual-recovery") ? 10 : 60;
    for (const tok of state.tokens) {
        await addCompendiumEffect(tok.actor, TW_IMMUNITY, { origin: state.healer, token: tok, duration: durationFor(minutes * 60) });
    }
}

onAsk("pickPatients", async ({ title, options, limit }) => {
    if (!options?.length) return [];
    const rows = options.map((o, i) => `<label style="display:block"><input type="checkbox" name="p${i}" value="${esc(o.value)}"> ${esc(o.label)}</label>`).join("");
    return foundry.applications.api.DialogV2.wait({
        window: { title },
        content: `<p>${t("Medicine.PickUpTo", { n: limit })}</p>${rows}`,
        buttons: [
            {
                action: "ok",
                label: t("Medicine.Treat"),
                default: true,
                callback: (_e, button) => [...(button.form?.elements ?? [])].filter((el) => el.checked).map((el) => el.value).slice(0, limit),
            },
            { action: "cancel", label: t("Medicine.Cancel"), callback: () => [] },
        ],
        rejectClose: false,
    }).catch(() => []);
});

/* -------------------------------------------- */
/*  Battle Medicine                             */
/* -------------------------------------------- */

function isUseCard(message) {
    const item = message?.item;
    if (!item || !["feat", "action"].includes(item.type)) return false;
    if ((message.rolls?.length ?? 0) > 0) return false;
    const ctx = message.flags?.pf2e?.context;
    return !ctx || ctx.type === "self-effect";
}

/** The author's client: Battle Medicine was used */
export async function onBattleMedicineCard(message) {
    if (!setting("battleMedicine") || !isUseCard(message) || slugOf(message.item) !== "battle-medicine") return;
    const healer = message.actor;
    if (!healer) return;
    const healerToken = message.token ?? tokenOf(healer);
    const targeted = [...(game.user.targets ?? [])].map((tk) => tk.document).filter((d) => d?.actor);
    const rank = medicineRank(healer);
    const dcs = Object.entries(DCS).filter(([r]) => RANKS.indexOf(r) <= Math.max(1, rank)).map(([, dc]) => dc);
    const options = targeted.length ? targeted : candidates(healer);
    if (!options.length) return;
    const choice = await askBattleMedicine(options, dcs, healer);
    if (!choice) return;
    const patient = options.find((tk) => tk.uuid === choice.patient);
    if (!patient) return;
    // still immune to your Battle Medicine?
    const immune = hasEffect(patient.actor, BM_IMMUNITY, healer);
    let usedMedic = false;
    if (immune) {
        const medicLeft = medicAvailable(healer);
        const content = t("Medicine.StillImmuneBM", { target: esc(patient.name) }) + (medicLeft ? ` ${t("Medicine.MedicOffer")}` : "");
        if (!medicLeft) {
            ui.notifications.warn(stripHtml(content));
            return;
        }
        const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: t("Medicine.BattleMedicine") }, content: `<p>${content}</p>`, rejectClose: false }).catch(() => false);
        if (!ok) return;
        usedMedic = true;
    }
    const dc = choice.dc;
    let degree = null;
    try {
        const stat = healer.skills?.medicine ?? healer.getStatistic?.("medicine");
        await stat.roll({
            dc: { value: dc },
            extraRollOptions: ["action:battle-medicine", `action:battle-medicine:dc:${dc}`],
            label: t("Medicine.BattleMedicine"),
            skipDialog: false,
            callback: (_r, outcome) => {
                degree = DEGREES.indexOf(outcome);
            },
        });
    } catch (err) {
        warn("Battle Medicine roll", err);
    }
    if (degree === null || degree < 0) return;
    if (usedMedic) await healer.setFlag(MOD, "medicExceptionAt", now());
    await asGM({ action: "battleMedicine", healer: healer.uuid, healerToken: healerToken?.uuid ?? null, patient: patient.uuid, degree, dc });
}

function stripHtml(s) {
    return String(s).replace(/<[^>]+>/g, "");
}

function medicAvailable(healer) {
    if (!hasFeat(healer, "medic-dedication")) return false;
    const last = healer.getFlag?.(MOD, "medicExceptionAt");
    const every = medicineRank(healer) >= 3 ? 3600 : 86400;
    return last === undefined || last === null || now() - last >= every;
}

async function askBattleMedicine(options, dcs, healer) {
    const rows = options.map((tk, i) => `<option value="${esc(tk.uuid)}" ${i === 0 ? "selected" : ""}>${esc(tk.name)}</option>`).join("");
    const dcRows = dcs.map((dc, i) => `<option value="${dc}" ${i === dcs.length - 1 ? "selected" : ""}>DC ${dc}${BONUS[dc] ? ` (+${BONUS[dc]} HP)` : ""}</option>`).join("");
    return foundry.applications.api.DialogV2.wait({
        window: { title: t("Medicine.BattleMedicine"), icon: "fa-solid fa-kit-medical" },
        content: `<div class="nga-form"><label>${t("Medicine.Patient")} <select name="patient">${rows}</select></label><label>${t("Medicine.DC")} <select name="dc">${dcRows}</select></label></div>`,
        buttons: [
            {
                action: "ok",
                label: t("Medicine.Roll"),
                default: true,
                callback: (_e, button) => ({ patient: button.form?.elements?.patient?.value, dc: Number(button.form?.elements?.dc?.value) || dcs[0] }),
            },
            { action: "cancel", label: t("Medicine.Cancel"), callback: () => null },
        ],
        rejectClose: false,
    }).catch(() => null);
}

/** GM: roll and apply Battle Medicine's healing, add the immunity */
onGM("battleMedicine", async ({ healer, healerToken, patient, degree, dc }) => {
    const healerActor = await fromUuid(healer);
    const hTok = healerToken ? await fromUuid(healerToken) : null;
    const tok = await fromUuid(patient);
    if (!healerActor || !tok?.actor) return false;
    const die = hasFeat(healerActor, "magic-hands") ? "d10" : "d8";
    const bonus = BONUS[dc] ?? 0;
    const medic = hasFeat(healerActor, "medic-dedication") && degree >= 2 ? MEDIC_BONUS[dc] ?? 0 : 0;
    const formula = degree === 3 ? `4${die}+${bonus + medic}` : degree === 2 ? `2${die}+${bonus + medic}` : degree === 0 ? "1d8" : null;
    const RollClass = damageRollClass();
    let line = t("Medicine.NoEffect", { target: esc(tok.name) });
    if (formula && RollClass) {
        const roll = await new RollClass(degree === 0 ? "{1d8[untyped]}" : `{(${formula})[healing]}`).evaluate();
        await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor: healerActor }), flavor: `<div class="nga-flavor">${t("Medicine.BattleMedicine")} (${degreeLabel(degree)})</div>`, flags: { [MOD]: { display: true } } }).catch(() => {});
        if (degree === 0) {
            await tok.actor.applyDamage({ damage: roll, token: tok, rollOptions: new Set(["action:battle-medicine"]) });
            line = t("Medicine.Hurt", { target: esc(tok.name), damage: roll.total });
        } else {
            const healed = await healToken(tok, roll.total, ["action:battle-medicine"]);
            line = t("Medicine.Healed", { target: esc(tok.name), healed });
        }
    }
    const hours = hasFeat(tok.actor, "godless-healing") ? 1 : 24;
    await addCompendiumEffect(tok.actor, BM_IMMUNITY, { origin: healerActor, originToken: hTok, token: tok, duration: durationFor(hours * 3600) });
    await note(`${t("Medicine.BattleMedicine")} (${degreeLabel(degree)}): ${line}`, { actor: healerActor });
    return true;
});
