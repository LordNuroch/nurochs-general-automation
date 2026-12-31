/**
 * Automation per character: the GM can switch each module's automation off for a character.
 *
 * Stored on the actor (flags.nurochs-general-automations.automation = { general, spell, class, reaction }); anything
 * missing is on. When a module is off for a character, that module doesn't automate what the character does (their
 * cards, checks, class features, reactions and prompts). Effects from other creatures still reach them, and the chat
 * buttons still show, doing nothing until they're clicked.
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

/** The actor whose switches count: a token's actor reads its own flags (linked tokens share the base actor's) */
const actorOf = (doc) => doc?.actor ?? doc ?? null;

/** Is this module's automation on for this character? (No character, or no switch set: on) */
export function automationOn(doc, module) {
    const actor = actorOf(doc);
    if (!actor || !module) return true;
    const flags = actor.flags?.[MOD]?.automation ?? actor.getFlag?.(MOD, "automation") ?? null;
    return flags?.[module] !== false;
}

/** The modules switched off for this character */
export function switchedOff(doc) {
    return MODULES.filter((m) => !automationOn(doc, m.key)).map((m) => m.key);
}

/** GM: set one switch */
export async function setAutomation(actor, module, value) {
    if (!game.user.isGM || !actor) return false;
    const now = { ...(actor.getFlag(MOD, "automation") ?? {}) };
    if (value) delete now[module];
    else now[module] = false;
    if (Object.keys(now).length) await actor.setFlag(MOD, "automation", now);
    else await actor.unsetFlag(MOD, "automation");
    return true;
}

/** The characters the panel lists: player characters, then the companions, familiars and eidolons players own */
export function listed() {
    const actors = [...(game.actors?.contents ?? game.actors ?? [])].filter((a) => a.hasPlayerOwner && ["character", "familiar", "npc"].includes(a.type));
    const order = (a) => (a.type === "character" ? 0 : 1);
    return actors.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}

const ownersOf = (actor) => game.users.filter((u) => !u.isGM && actor.testUserPermission(u, "OWNER")).map((u) => u.name);
const activeModules = () => MODULES.filter((m) => game.modules.get(m.id)?.active);

/** The GM panel */
export async function openPanel() {
    if (!game.user.isGM) return null;
    const mods = activeModules();
    const actors = listed();
    const DialogV2 = foundry.applications?.api?.DialogV2;
    if (!DialogV2) return null;
    const head = mods.map((m) => `<th>${esc(t(`PerCharacter.Module.${m.key}`))}</th>`).join("");
    const rows = actors.map((a) => {
        const owners = ownersOf(a);
        const cells = mods.map((m) => `<td><input type="checkbox" name="${esc(a.id)}.${m.key}" aria-label="${esc(t("PerCharacter.Aria", { name: a.name, module: t(`PerCharacter.Module.${m.key}`) }))}"${automationOn(a, m.key) ? " checked" : ""}></td>`).join("");
        return `<tr><th scope="row"><span class="nga-pc-name">${esc(a.name)}</span>${owners.length ? `<span class="nga-muted nga-pc-owner">${esc(owners.join(", "))}</span>` : ""}</th>${cells}</tr>`;
    }).join("");
    const content = actors.length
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
                    for (const a of actors) for (const m of mods) out[`${a.id}.${m.key}`] = !!button.form.querySelector(`input[name="${a.id}.${m.key}"]`)?.checked;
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
    for (const a of actors) {
        for (const m of mods) {
            const want = result[`${a.id}.${m.key}`];
            if (want === automationOn(a, m.key)) continue;
            await setAutomation(a, m.key, want).catch((err) => warn("Automation per character", err));
            changed++;
        }
    }
    if (changed) ui.notifications?.info(t("PerCharacter.Saved", { n: changed }));
    return result;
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
