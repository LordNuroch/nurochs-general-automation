/**
 * Automation per player: the GM can switch each module's automation off for a player.
 *
 * Stored on the player's user (flags.nurochs-general-automations.automation = { general, spell, class, reaction });
 * anything missing is on. It covers every creature the player owns: their characters, familiars, companions and
 * eidolons, including ones made later. When a module is off, it doesn't automate what those creatures do (their
 * cards, checks, class features, reactions and prompts). Effects from other creatures still reach them, and the chat
 * buttons still show, doing nothing until they're clicked. A creature several players own counts as off when any of
 * them has it off. Creatures no player owns are always on.
 *
 * The other modules read it through the API (automation.on) or globalThis.NurochAutomation.on(actor, module).
 */

import { MOD, t, esc, warn } from "./util.js";

export const MODULES = [
    { key: "general", id: MOD },
    { key: "spell", id: "pf2e-spell-auto-apply" },
    { key: "class", id: "pf2e-nuroch-class-automation" },
    { key: "reaction", id: "pf2e-shield-block-prompt" },
];

/** The actor a document stands for (a token's actor; linked tokens share the base actor) */
const actorOf = (doc) => doc?.actor ?? doc ?? null;
const isUser = (doc) => doc?.documentName === "User" || (doc && "isGM" in doc && !("items" in doc));
const players = () => [...(game.users?.contents ?? game.users ?? [])].filter((u) => !u.isGM);

/** Is this module's automation switched on for this player? */
export function playerOn(user, module) {
    const flags = user?.flags?.[MOD]?.automation ?? user?.getFlag?.(MOD, "automation") ?? null;
    return flags?.[module] !== false;
}

/** The players who own a creature (GMs don't count) */
export function ownersOf(actor) {
    if (!actor?.testUserPermission) return [];
    return players().filter((u) => actor.testUserPermission(u, "OWNER"));
}

/**
 * Is this module's automation on for this creature (or player)? Off when any player who owns it has it off.
 * No creature, or nobody owning it: on.
 */
export function automationOn(doc, module) {
    if (!doc || !module) return true;
    if (isUser(doc)) return playerOn(doc, module);
    const actor = actorOf(doc);
    if (!actor) return true;
    return ownersOf(actor).every((u) => playerOn(u, module));
}

/** The modules switched off for this creature (or player) */
export function switchedOff(doc) {
    return MODULES.filter((m) => !automationOn(doc, m.key)).map((m) => m.key);
}

/**
 * GM: set one switch for a player. Switching on removes the key with Foundry's "-=" form: saving the object without
 * it would be merged into the stored one, which keeps the old "off".
 */
export async function setAutomation(user, module, value) {
    if (!game.user.isGM || !user?.update) return false;
    if (value) await user.update({ [`flags.${MOD}.automation.-=${module}`]: null });
    else await user.update({ [`flags.${MOD}.automation.${module}`]: false });
    return true;
}

/** The creatures a player owns, player characters first */
export function creaturesOf(user) {
    const actors = [...(game.actors?.contents ?? game.actors ?? [])].filter((a) => a.testUserPermission?.(user, "OWNER") && ["character", "familiar", "npc"].includes(a.type));
    const order = (a) => (a.type === "character" ? 0 : 1);
    return actors.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

/** The players the panel lists */
export function listed() {
    return players().sort((a, b) => a.name.localeCompare(b.name));
}

const activeModules = () => MODULES.filter((m) => game.modules.get(m.id)?.active);

/** The GM panel */
export async function openPanel() {
    if (!game.user.isGM) return null;
    const mods = activeModules();
    const users = listed();
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return null;
    const head = mods.map((m) => `<th>${esc(t(`PerCharacter.Module.${m.key}`))}</th>`).join("");
    const rows = users.map((u) => {
        const owns = creaturesOf(u).map((a) => a.name);
        const cells = mods.map((m) => `<td><input type="checkbox" name="${esc(u.id)}.${m.key}" aria-label="${esc(t("PerCharacter.Aria", { name: u.name, module: t(`PerCharacter.Module.${m.key}`) }))}"${playerOn(u, m.key) ? " checked" : ""}></td>`).join("");
        return `<tr><th scope="row"><span class="nga-pc-name">${esc(u.name)}</span><span class="nga-muted nga-pc-owner">${esc(owns.length ? owns.join(", ") : t("PerCharacter.NoCreatures"))}</span></th>${cells}</tr>`;
    }).join("");
    const content = users.length
        ? `<p class="nga-muted">${esc(t("PerCharacter.Intro"))}</p><div class="nga-pc-wrap"><table class="nga-pc-table"><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`
        : `<p>${esc(t("PerCharacter.NoOne"))}</p>`;
    const result = await DialogV2.wait({
        window: { title: t("PerCharacter.Title"), icon: "fa-solid fa-user-gear" },
        position: { width: 460 },
        content,
        buttons: [
            {
                action: "save",
                label: t("PerCharacter.Save"),
                default: true,
                callback: (_event, button) => {
                    const out = {};
                    for (const u of users) for (const m of mods) out[`${u.id}.${m.key}`] = !!button.form.querySelector(`input[name="${u.id}.${m.key}"]`)?.checked;
                    return out;
                },
            },
            { action: "cancel", label: t("PerCharacter.Cancel"), callback: () => null },
        ],
        rejectClose: false,
        modal: false,
    }).catch(() => null);
    if (!result) return null;
    let changed = 0;
    for (const u of users) {
        for (const m of mods) {
            const want = result[`${u.id}.${m.key}`];
            if (want === playerOn(u, m.key)) continue;
            await setAutomation(u, m.key, want).catch((err) => warn("Automation per player", err));
            changed++;
        }
    }
    if (changed) ui.notifications?.info(t("PerCharacter.Saved", { n: changed }));
    return result;
}

/**
 * GM, once: switches from the per-character version move to the players who own those characters, so nothing that
 * was off turns back on. The GM gets a note saying what moved.
 */
export async function migrateFromCharacters() {
    if (!game.user.isGM || game.users?.activeGM?.id !== game.user.id) return [];
    const moved = [];
    for (const actor of [...(game.actors?.contents ?? game.actors ?? [])]) {
        const old = actor.flags?.[MOD]?.automation;
        if (!old || !Object.values(old).includes(false)) {
            if (old) await actor.unsetFlag?.(MOD, "automation").catch(() => {});
            continue;
        }
        const off = Object.entries(old).filter(([, v]) => v === false).map(([k]) => k);
        for (const user of ownersOf(actor)) {
            for (const module of off) {
                if (!playerOn(user, module)) continue;
                await setAutomation(user, module, false);
                moved.push({ user: user.name, actor: actor.name, module });
            }
        }
        await actor.unsetFlag?.(MOD, "automation").catch(() => {});
    }
    if (moved.length) {
        const lines = moved.map((m) => `<li>${esc(t("PerCharacter.MovedLine", { user: m.user, module: t(`PerCharacter.Module.${m.module}`), actor: m.actor }))}</li>`).join("");
        await ChatMessage.create({ content: `<div class="nga-note"><div class="nga-note-title">${esc(t("PerCharacter.MovedTitle"))}</div><ul class="nga-lines">${lines}</ul></div>`, whisper: ChatMessage.getWhisperRecipients?.("GM")?.map((u) => u.id) ?? [], flags: { [MOD]: { display: true } } }).catch(() => {});
    }
    return moved;
}

/** A button in the GM's token tools */
export function onSceneControls(controls) {
    if (!game.user.isGM) return;
    const tokens = controls?.tokens ?? controls?.token ?? (Array.isArray(controls) ? controls.find((c) => c.name === "token" || c.name === "tokens") : null);
    if (!tokens?.tools) return;
    const tool = { name: "ngaPerCharacter", title: t("PerCharacter.Tool"), icon: "fa-solid fa-user-gear", button: true, visible: true };
    if (Array.isArray(tokens.tools)) tokens.tools.push({ ...tool, onClick: () => openPanel() });
    else tokens.tools.ngaPerCharacter = { ...tool, order: Object.keys(tokens.tools).length, onChange: () => openPanel() };
}

const AppV2 = globalThis.foundry?.applications?.api?.ApplicationV2 ?? class {};
/** The settings menu entry opens the same panel */
export class PerCharacterMenu extends AppV2 {
    async render() {
        openPanel();
        return this;
    }
}

globalThis.NurochAutomation = { on: automationOn, off: switchedOff };
