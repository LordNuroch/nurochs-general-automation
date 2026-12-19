# Nuroch's General Automations

General automation for the Pathfinder 2e system on Foundry VTT (V13–V14), and the shared engine the other Nuroch
modules build on: saves (NPC saves rolled, player prompts, all saves on one card), placing areas, Hero Point rerolls
and GM adjustments, Stunned/Frightened and persistent damage each turn, self-effects on use, afflictions, saves at the
end of each turn, Treat Wounds and Battle Medicine, "temporarily immune", and for players an action tracker,
concealed/hidden flat checks, Grapple/Trip/Shove/Disarm results, and potions and elixirs. It works on its own; PF2e Nuroch's Spell
Automation and Class Automation need it.

The GM's client does the work, so a GM has to be logged in. Players always roll their own saves: they get a prompt
with a Roll button. NPC saves are rolled for them (privately, by default).

## Placing areas

When a spell or action with an area is used (a spell's burst, an impulse's cone, a feat's line), placing it starts right away:

- **Cones and lines** start from the caster's space and swing around it toward the cursor. They snap to the 8 grid directions; hold **Shift** to aim freely.
- **Bursts, cylinders and cubes** follow the cursor (snapped to the grid) inside a range limit taken from the text ("within 60 feet"). Outside the range they turn red and won't place.
- **Emanations** go straight on the caster, with no clicking.
- **Creatures inside are highlighted** with a count while you aim. **Left-click** places the area, **right-click or Esc** cancels.
- **When there are two options** (Shard Strike's cone or line), the area waits for the option you chose.
- **After placing**, the creatures inside become the targets (yours, the card's and Target Helper's). NPC saves are rolled and players get their save prompts. Toolbelt's own template dialog is skipped for these areas.

Areas clean themselves up:

- **Instant areas** are removed a few seconds after every creature inside has its save and the damage is rolled, or at the end of the caster's turn at the latest.
- **Lasting areas** count the caster's turns. "Until the end of your next turn" goes away then unless Sustained; "1 minute" lasts 10 rounds.
- **The card's buttons:** **Place area** (or Place again), **Sustain** and **Remove area**.
- **Shortcut:** **Shift+Delete** removes the last area you placed (it can be changed in Configure Controls).


**Areas decide who's affected.** When a card's area is about to be placed, whatever was targeted beforehand is
ignored: no saves are rolled or prompted, and no damage is rolled, until the area is down. Then only the creatures
inside it are used. If you cancel the placement (or it can't be placed), the card falls back to your current targets.


## Save prompts for players

When a spell, or an action or feat with a save (an impulse, for example), targets a player's creature, that player gets a prompt to roll the save. The prompt shows the DC if your PF2e metagame settings show DCs to players. The result feeds straight into the automation. Targets added later through Target Helper are prompted too, once each.


## All saves on one card

Whenever a card asks several creatures for a save, their saves don't each get a chat card. This covers spells
(including ones cast from scrolls, wands and staves), actions and feats of any class, NPC abilities like a dragon's
Breath Weapon, and items: consumables (poisons, talismans, bombs with a save), equipment, weapons, shields and armor
whose text asks for a save.

- **NPC saves are rolled for you** for every targeted NPC (or every NPC in the area once it's placed). The user of the
  ability is left out.
- **Players always roll their own.** Player characters and familiars, and anything a player owns, are never rolled for:
  their player gets a prompt. If that player isn't logged in, or only the GM owns the character, the prompt goes to
  the GM instead (setting: "Player saves: ask the GM when the player isn't here").
- **Where they go:** PF2e Toolbelt Target Helper's save section when the card has one; otherwise a **Saves** list at the
  bottom of the card: a row per creature with its picture, name, a coloured result tag and its total, and "Waiting for
  …'s roll" for anyone who hasn't rolled. Private NPC saves show "Rolled in secret" to players, with no number.
- **Hover a total** to see how it was made: the d20, each modifier that applied (ones that didn't apply are left out),
  the total, and, after a reroll or the GM's adjustment, the first roll or what it was before.
- **The DC** shows only to the GM (in the list's header and each breakdown, and in the save prompt) unless **Show the
  save DC to players** is on.
- **A second save in the text** (a Will save on a critical failure, say) isn't rolled by itself, since it usually only
  applies sometimes. Each creature's line gets a button for it; the GM can roll it for NPCs and players for their own
  characters, and the result goes on the same line.
- **Used-up consumables:** the save a consumable asks for is remembered when its card is posted, so it still works
  after the item is gone.
- **The DC** is worked out the way the system's own save link does it: the written DC (moved by 2 for elite or weak
  creatures), or the creature's statistic it names (class, spell, class-or-spell…). Actions and feats with no DC
  written use the creature's class DC; items with no DC written (Emetic Paste, say) aren't asked for. Saves the user
  rolls on themselves aren't asked of the targets.

PF2e Nuroch's Spell Automation and Class Automation apply damage and conditions from these saves; for other actions
the saves are recorded for you, Target Helper and this module's afflictions and immunities to use. That's My Number (in the Reaction Prompter) works on a prompted save (the reroll replaces the result on the
card), and the Reaction Prompter still offers reactions like "you fail a Will save", including for second saves.
Kineticist impulses' NPC saves are rolled by PF2e Nuroch's Class Automation when it's installed. Turn off **All saves on
one card** to go back to a card per save. Saves rolled by hand from the card's own inline save link are the system's
roll and still post their own card.


## Request a secret roll (GM tool)

For the checks the GM rolls in secret: Seek, Sense Motive, Recall Knowledge, Identify Magic and the like. The GM's token
tools get a **Request a secret roll** button (an eye with a slash).

1. Pick the **roll** (Perception, any skill, a Lore by name, or a save), what it's **for** (optional: Seek, Sense
   Motive, Recall Knowledge, Identify Magic, Decipher Writing, Sense Direction, Hide, Sneak, Avoid Notice, Lie,
   Impersonate, Treat Disease, Track; choosing one picks its usual roll), the **DC**, and **who rolls**. Selected tokens
   are ticked; with none selected, everyone is.
2. Each player gets a **Secret roll** prompt naming the roll ("Perception check (Seek)") with a **Roll Perception**
   button. They roll it themselves, with their own modifiers, and see nothing: no number, no result, no card.
3. The results go on **one card only the GM sees**: a table of creature, d20, total and result, with each total's
   breakdown and how far it beat or missed the DC on hover. Anyone still rolling shows "Waiting for …". A character
   whose player isn't here, or who closes the prompt, gets a **Roll for …** button so the GM can roll for them.

The roll carries the `secret` roll option and `action:<slug>` for the action chosen, so feats and effects that change
those rolls still apply. Spells and other cards don't use this tool: their saves work as described above. Macro:
`game.modules.get("nurochs-general-automations").api.openSecretRollDialog()`, or `requestSecretRoll({ statistic,
action, dc, actors })` with actor UUIDs. Setting: "Request a secret roll (GM tool)".

## Hero Points, rerolls and the GM's adjustments

- **Hero Point button.** Check cards (attacks, saves, skill checks, Perception) get a **Hero Point** button for the
  roll's owner when they have a Hero Point and the roll hasn't been rerolled yet. It's the system's own reroll (keep the
  new result), also in the card's right-click menu. In a card's Saves list it's a labelled button on
  each row: "Reroll with a Hero Point (2 left)".
- **Adjust (GM).** The GM gets an **Adjust** button on check cards and an **Adjust result** button on each row of the Saves list: change the total by
  a number (a forgotten bonus, cover) and let the result follow from the DC, or pick the result outright. The card notes
  the adjustment.
- **When a result changes**, whether by a Hero Point, That's My Number, a fortune effect or the GM, what the old result
  applied (conditions, effects, damage) is taken back and the new result is applied, with a note to the GM. Forced
  movement isn't undone. A second ordinary save by mistake doesn't count; only a reroll replaces the first result.
- Setting: "Hero Point and Adjust buttons".

## Each turn: Stunned, Frightened, persistent damage

- **Stunned and Frightened.** The PF2e system doesn't reduce these by itself. At the start of a creature's turn it loses actions to Stunned, and the stunned value goes down by the actions lost (3, or 4 if quickened). A short chat line says how many actions were lost. At the end of its turn, Frightened goes down by 1, or 2 with Dwarven Doughtiness or Calm and Centered. Conditions that come with a timed effect (e.g. "stunned for 1 round") are left to that effect. This steps aside where PF2e Workbench's "Auto-reduce Stunned" or "Decrease Frightened each turn" setting is on.
- **Persistent damage.** When the system rolls persistent damage at the end of a creature's turn, it's applied automatically and the DC 15 flat check to end it is rolled. This works for persistent damage from any source. It steps aside if PF2e Workbench's "apply persistent damage" setting is on.

## Self-effects on use

When you use an action or feat that gives you an effect (a stance, Rage, Channel Elements, Raise a Shield…), the
effect goes on right away, as if you'd clicked the card's Apply Effect button. A stance or aura that's already on isn't
stacked; a short effect is replaced. Choices on the effect, like the kinetic aura's size, are still asked. Setting:
"Apply self-effects automatically".

## For players

### Action tracker
A small panel shows the actions left on the current turn. Players see it on their own creatures' turns; the GM sees
every turn. Drag it by its name to move it.

- **Actions at the start of the turn:** 3, plus 1 when quickened, minus what stunned and slowed take (stunned
  overrides slowed; a stun with a duration and no value means no actions). The panel says why.
- **Counted from what you do:** Strikes and other attack rolls, spells by their casting actions (a spell's own attack
  roll isn't counted again), actions and feats with an action cost, skill actions (Trip, Demoralize, Seek…), using a
  consumable, and moving your token (a Stride for each Speed's worth of movement; moves in a row add up). Reactions,
  free actions, damage rolls and saves aren't counted. Pushes and other forced moves aren't either.
- **Fixing it:** click a pip to mark it spent or not spent, and the − and + buttons change the turn's total.
- **Still waiting:** spells and areas you're Sustaining, and Raise a Shield when you hold a shield that isn't
  raised. Using Sustain ticks the spell off; click a reminder to tick it yourself.

### Concealed and hidden targets
When you target a creature that's concealed from you, the DC 5 flat check is rolled for you (DC 11 when it's hidden,
undetected or invisible; also when you're dazzled, DC 5, or blinded, DC 11). The result is written on the card.

- **Attacks** (Strikes, spell attacks, blasts) **and targeted actions** (Trip, Demoralize…): a failed flat check makes
  the roll a miss, so no damage or effect follows. A Hero Point reroll of the attack keeps the failed flat check.
- **Targeted spells without an attack roll:** each concealed or hidden target gets its own flat check. A target that
  fails it is taken off the spell's targets, so it isn't asked to save and takes no damage. Area spells don't need one.
- **Blind-Fight:** no check against concealed creatures, and DC 5 against hidden ones.
- It steps aside when PF2e Flat Check or PF2e Perception is on.

### Grapple, Trip, Shove and Disarm
The result is applied when the check is rolled:

| Action | Critical success | Success | Failure | Critical failure |
|---|---|---|---|---|
| Grapple | restrained | grabbed | releases a creature you had | released; the target grabs you or knocks you prone (its choice) |
| Trip | prone and 1d6 bludgeoning | prone | — | you fall prone |
| Shove | pushed up to 10 feet | pushed up to 5 feet | — | you fall prone |
| Disarm | the weapon drops to the ground | −2 to its attacks with that item until the end of its turn | — | you're off-guard until the start of your next turn |

- **Grabbed and restrained** last until the end of the grappler's next turn. They end sooner when the grappler moves
  or the creature Escapes.
- **Shove:** you choose how far (or not at all). The push goes straight away from you and stops at walls and other
  creatures.
- **Disarm:** if the creature holds more than one item, you choose which. An NPC whose weapon is written only as an
  attack gets a note to take it away by hand.
- **A changed result** (a Hero Point reroll, the GM's Adjust) takes back what the old one did: conditions, the push,
  the dropped weapon, the Trip damage.

### Potions and elixirs
Using a potion or an elixir gives its healing and its effects to whoever drinks it. That's you, or the one creature
you have targeted when you use it (feeding a potion to an ally). The card says who got it.

- **Healing:** the system's own healing roll, or the healing written in the item's text, rolled here.
- **Effects:** the ones the item's text links ("Effect: Elixir of Life", "Effect: Eagle Eye Elixir"…), with their
  durations. Items that only describe what they do (Antivenom Potion, Cat's Eye Elixir…) are left to you.
- Poisons aren't included.

## Afflictions (poisons, diseases, curses)

When a creature fails its save against anything with stages (a poison, a disease, a curse, a monster's venom, a spell
like Goblin Pox), it's afflicted.

- **The affliction effect:** an effect on the creature shows the affliction and its current stage. It grants that stage's conditions, so they come and go with the stage. The stage's damage is rolled and applied.
- **Starting stage:** stage 1 on a failure, stage 2 on a critical failure. A spell like Goblin Pox uses the stage its text gives for each result.
- **Onset:** delays the first stage. The effect shows the onset until it's over.
- **New saves:** at the end of each stage's interval (for example "(1 round)", "(1 minute)" or "(1 day)"), the creature saves again. Players are asked to roll; NPCs are rolled for. The stage changes by the result:
  - critical success: down 2
  - success: down 1
  - failure: up 1
  - critical failure: up 2

  Below stage 1 it's cured. At the last stage it stays there and takes that stage's effects again.
- **Virulent:** it takes two successes in a row to go down a stage. A critical success goes down 1.
- **Maximum duration:** ends the affliction.
- **Another failed save against the same poison:** raises the stage by 1, or 2 on a critical failure. A disease or curse doesn't stack.
- **When the next save happens:** in an encounter, it's checked at the end of the afflicted creature's turn. Outside an encounter, it's checked as game time passes.
- **Bonuses against poison and disease:** the save carries the affliction's traits, so bonuses like Treat Poison's apply.
- **A stage that kills:** you get a note to apply it yourself.

## Saves at the end of each turn

When a creature's save leaves it under an effect that says it "can attempt a new save at the end of each of its turns",
it gets a marker effect with the save and the DC. At the end of each of its turns, it saves again.

- **"Ending the effect on a success"** and similar: a success removes the spell's effects from it, and the conditions its result gave.
- **A named condition** ("ending the blinded condition", "to end the confusion"): a success removes that condition.
- **"Reduce the remaining duration by 1 round, or end it entirely on a critical success":** done exactly that way.
- **"The DC cumulatively decreases by 1":** the DC goes down after each save.
- **Saves with their own table** (Petrify's slowed-to-petrified track and the like): the result and the rule text are posted for the GM to apply.
- **When the marker goes:** when the effects from that spell are gone.

## Treat Wounds

Target the patient before you use Treat Wounds. With Ward Medic, you can target several patients. If nothing is targeted, you're asked who you treated.

- **Healing:** the system's healing roll is applied to each patient. On a success or critical success, wounded is removed.
- **Damage:** the critical-failure damage and Risky Surgery's damage are applied.
- **Immunity:** each patient gets the system's Treat Wounds Immunity effect, for 1 hour, or 10 minutes with Continual Recovery.
- **A patient who is still immune** is skipped, with a note.
- **Medic Dedication** adds its +5/+10/+15 HP at DC 20/30/40.
- **A check rolled without the system's macro:** the module rolls the healing itself.

## Battle Medicine

Using Battle Medicine asks for the patient (your target, or anyone on your side) and the DC (up to your Medicine rank).

- **The roll:** the module rolls the Medicine check, then rolls and applies the healing, including Medic Dedication's bonus. Wounded isn't removed.
- **Immunity:** the patient gets the system's Battle Medicine Immunity effect, tied to you. It lasts 1 day, or 1 hour if the patient has Godless Healing.
- **A patient still immune to your Battle Medicine** is refused. If you have Medic Dedication, you're offered its once-per-day exception instead (once per hour at master).

## Temporarily immune

About 470 actions, feats and spells say a creature becomes "temporarily immune" (Demoralize, Grudging Compliment,
Sabotage, Enthrall, Touch of Death…). When that happens, the creature gets an effect saying to what, from whom ("to your
Demoralize") and for how long. The text's conditions are followed: "regardless of your result", only on a critical
success, "a creature that succeeds at its save", and so on.

A later attempt against a creature that's still immune gets a note to the GM and the one who tried, with the time
left. Treat Wounds and Battle Medicine use the system's own immunity effects (above).

## Settings

| Setting | Default |
|---|---|
| Enable general automation | on |
| Afflictions | on |
| Saves at the end of each turn | on |
| Treat Wounds | on |
| Battle Medicine | on |
| Temporarily immune | on |
| Roll NPC saves privately | on |
| Roll NPC saves automatically | on |
| Ask players to roll saves | on |
| Player saves: ask the GM when the player isn't here | on |
| All saves on one card | on |
| Place areas when used | on |
| Remove areas automatically | on |
| Hero Point and Adjust buttons | on |
| Reduce Stunned and Frightened each turn | on |
| Apply persistent damage each turn | on |
| Roll the persistent damage flat check | on |
| Apply self-effects automatically | on |
| Action tracker | on |
| Action tracker: count moves | on |
| Action tracker: show the panel to me (each user) | on |
| Concealed and hidden flat checks | on |
| Grapple, Trip, Shove and Disarm results | on |
| Potions and elixirs | on |
| Request a secret roll (GM tool) | on |
| Show the save DC to players | off |

The save, area, Hero Point and each-turn settings were Spell Automation's before; they start at their defaults here.

## Limits

- Text is read in English.
- Unusual affliction stage effects (such as "can't reduce its sickened value below 1" or "rises as a ghoul") are shown in the effect's description and the chat note, not applied.
- Mortal Healing's critical success and treating for a full hour to double Treat Wounds' healing are left to the table.
- Immunity notes come after the roll; they don't stop the roll.

## Publishing on GitHub

1. Put the contents of this folder at the top of the repository, with module.json at the root, not inside a subfolder. If GitHub's web upload skips the `.github` folder, create `.github/workflows/release.yml` with **Add file → Create new file** and paste the file's contents.
2. Publish a release whose tag is the version, for example `v1.0.0`. The workflow fills in module.json's version, url, manifest and download, and attaches `module.json` and `module.zip` to the release.
3. In Foundry (or the Forge's Bazaar → Install From Manifest), install with this manifest URL: `https://github.com/<you>/<repository>/releases/latest/download/module.json`
