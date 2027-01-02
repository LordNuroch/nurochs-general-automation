# Nuroch's General Automation

*Renamed in 1.15.3 (was Nuroch's General Automations). The module id, `nurochs-general-automations`, is unchanged, so settings and saved data carry over.*

General automation for the Pathfinder 2e system on Foundry VTT (V13–V14), and the shared engine the other Nuroch
modules build on: saves (NPC saves rolled, player prompts, all saves on one card), placing areas, Hero Point rerolls
and GM adjustments, Stunned/Frightened and persistent damage each turn, self-effects on use, afflictions, saves at the
end of each turn, Treat Wounds and Battle Medicine, "temporarily immune", and for players an action tracker,
concealed/hidden flat checks, Grapple/Trip/Shove/Disarm results, and potions and elixirs. It works on its own; PF2e Nuroch's Spell
Automation and Class Automation need it.

The GM's client does the work, so a GM has to be logged in. Players always roll their own saves: they get a prompt
with a Roll button. NPC saves are rolled for them (privately, by default).

## Lasting areas (1.18.0)

Pieces Spell Automation uses for spells whose area keeps working, open to other modules through the API:

- The terrain behaviour has two new fields: **Creatures** (all, living, undead or breathing) and **Heal** (the formula
  heals instead of dealing damage, with a short card).
- `api.terrain.attachTerrain(region, spec, {another})` adds a second hazard to a region that already has one.
- `api.createArea(...)` places an area from code, and the hook `ngaAreaSustained(region, message)` fires when an area
  is sustained.
- A spell can ask for its area to add no targets (`flags["pf2e-spell-auto-apply"].noTargets`), so casting a zone-only
  spell asks no saves.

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
  A creature whose damage row has been applied counts as done, and creatures the save doesn't apply to aren't waited
  for. (1.19.3) For a feat or ability, only the area's own duration keeps it longer ("the cloud lasts for 1 minute",
  "lasting 5 rounds", a Duration line): a condition's, an immunity's or a recharge's ("blinded for 1 minute",
  "temporarily immune for 10 minutes", "can't use it again for 1d4 rounds") doesn't. Solar Detonation, breath weapons
  and about 70 feats and 220 monster abilities were kept for up to 100 rounds because of this.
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
  …'s roll" for anyone who hasn't rolled. Private NPC saves show players their result (success, failure…) marked "rolled in secret",
  but no total and no roll details (setting "Players see the result of secret saves", on; PF2e's own setting for hiding
  check outcomes still wins). The Saves list is only on the card that asks for the saves, not repeated on its damage
  card (from 1.17.1).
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

Nuroch's Spell Automation and Class Automation apply damage and conditions from these saves; for other actions
the saves are recorded for you, Target Helper and this module's afflictions and immunities to use. That's My Number (in the Reaction Automation) works on a prompted save (the reroll replaces the result on the
card), and the Reaction Automation still offers reactions like "you fail a Will save", including for second saves.
Kineticist impulses' NPC saves are rolled by Nuroch's Class Automation when it's installed. Turn off **All saves on
one card** to go back to a card per save. Saves rolled by hand from the card's own inline save link are the system's
roll and still post their own card.


## Damage on the card (1.7.0)

What PF2e Target Helper did, built in. With these on, you don't need Target Helper.

- **Damage rows:** a damage card gets a row per target, with ½, ×1, ×2 and Heal buttons. For a Strike that's its
  target; for a spell, action or feat it's the card's targets (or the creatures in its placed area). When the damage
  comes with a basic save (a spell, Breath Weapon, any action or feat with a basic save), each row shows that creature's
  result and highlights the matching button; "waiting for the save" until it's rolled. A row says when damage was
  applied, whether by a button, by Spell Automation or automatically. Area damage shows the total once every row is
  applied. The system's own damage buttons are hidden while the rows are there.
  The GM and whoever rolled the damage can use the buttons; players' clicks are applied through the GM.
- **Apply damage automatically:** off, only the GM's rolls, only to NPCs, or everything (the default). A basic save's
  result is waited for. Spells are applied by Spell Automation, so this leaves them alone. Shield Block (Reaction
  Prompter) still works on damage applied this way.
- **Roll Strike damage on a hit:** for everyone (the default), NPCs only, NPCs with players asked "Roll damage now?", anyone's Strike
  unless the target is a player character, everyone, or off.
  A critical hit rolls critical damage. A failed concealed or hidden flat check doesn't roll.
- **Set targets:** damage cards and cards that ask for saves get a **Set targets** button for the GM and the card's
  author. Click it to add the creatures you have targeted now; Shift+click to replace the list with them.
  Shift+double-click a row (on the damage rows or the Saves list) to take that creature off. New targets get their
  saves (NPCs rolled, players prompted), and creatures taken off lose theirs.
- **Cards follow your targets (1.18.1):** after you post a card that asks for saves, or a damage card with rows, the
  creatures you target next become its targets, without pressing Set targets. Only your newest card follows, and only
  for 10 minutes. It stops once anyone rolls a save or damage is applied, once a placed area has picked the targets, or
  once you use Set targets. Clearing your targets leaves the card as it is. Setting: **Cards follow your targets** (on).
- **On each row:** hover it to highlight the token, click the signal icon to ping it. Shift-click a damage button to
  add or take off a number first (the system's own Shift-click). A shield button asks for Shield Block with the raised
  shield (the system always blocks with the raised one). The GM gets an undo button on applied rows, and undoing from
  the system's "damage taken" card clears the row too.
- **"Takes damage" cards (1.19.2):** when damage is applied from a row (a button, or auto-apply), the system's own
  "X takes 21 damage" card only repeats the row's −21, so it's kept out of the chat. A card that says more (weakness or
  resistance, a shield, persistent damage, notes, a troop losing a segment) still shows, and so does any card whose damage
  card has been deleted. Undo is on the row. Setting: "Hide "takes damage" cards the rows already show" (on).
- **Apply all:** applies every row as suggested; rows waiting for a save are left.
- **Splash damage:** bombs and other splash weapons get a second set of rows for the creatures within 5 feet of the
  target, with the splash damage (or the target alone with a bomber's "splash only the target"). Auto-apply covers
  them by the same setting.
- **Players don't see** names the system hides from them (they show "Unknown creature") or results the metagame
  setting hides. Healing rolls suggest Heal, and a save that isn't basic (Divine Wrath, say) suggests what its own result
  line says ("half damage", "unaffected", "full damage").
- **Secret actions with saves:** when the GM uses an action privately or blind from a token the players can see, and it
  asks for saves, a public card says "Someone used an action" (with its traits) and carries the Saves list, so players
  see their results and can use Hero Points. The secret card and the public one stay in step.
- **Saving throw on feats and NPC abilities (GM):** a **Saving throw** button on a feat's or ability's sheet header
  adds a save to an item whose text has no save link: the save, the DC (a number, or the creature's class or spell DC)
  and whether it's basic. It's then asked for whenever the item is used, like a written save.
- **Roll player characters' saves automatically:** off by default (players roll their own). On, their saves are rolled
  for them like NPCs' (not privately).

### GM tools on the Saves list (1.8.0)

- **Roll a waiting save:** each row still waiting has a **Roll** button for the GM, players' rows too (the GM rolls it
  for them). **Roll all** and **Roll NPCs** in the list's header roll every waiting save, or the NPCs'.
- **Hold G** (rebind it in Configure Controls) while you post a card that asks for saves: players aren't prompted, and
  you roll theirs from the card.
- **Mythic Points:** with the system's mythic rules on, a creature that has Mythic Points rerolls with one instead of a
  Hero Point (the button says which), on the Saves list and on check cards.
- **Players' saves also post a card** (setting, off): with all saves on one card, a player's save also posts a small card
  with the roll, while NPCs' saves stay on the list only.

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

## Call for a check (GM tool, 1.19.0)

For group checks and any check the GM asks the table for. Every result goes on one card that everyone sees.

- **Calling for it:** the GM's token tools get a **Call for a check** button (a group of people). A GM's inline check
  link in chat (`@Check`) gets a small button after it, and **Alt+click** on any inline check link (chat, journals,
  sheets) opens the same window filled in from the link.
- **The window:** the roll (Perception, any skill, a Lore by name, or a save), what it's for (optional, as for secret
  rolls), the DC, whether players see the DC, and who rolls. The party is ticked; with tokens selected, those are
  ticked instead, NPCs included. **Roll in secret** sends it to Request a secret roll instead.
- **Rolling:** each player gets a prompt and rolls with their own roll dialog and modifiers. NPCs are rolled for you.
  A player who's away, or who closes the prompt, gets a **Roll** button on the card; the GM gets **Roll for …** and
  **Roll the rest**.
- **The card:** a row per creature with its result and total (hover for the breakdown), and a tally such as
  "3 of 4 rolled: 1 critical success, 2 successes, 1 failure". The owner can reroll once with a Hero Point (or Mythic
  Point) and keeps the new roll; the GM can **Adjust result**. NPC numbers follow "Roll NPC saves privately", and players
  don't see NPC results when PF2e's metagame setting hides check results.

The roll carries `action:<slug>` for the action chosen. Macro:
`game.modules.get("nurochs-general-automations").api.openCheckDialog()`, or `callForCheck({ statistic, lore, action,
dc, actors, showDc })` with actor UUIDs. Setting: "Call for a check (GM tool)".

## Results from an ability's own text

Abilities say what happens on each result. This module reads that text and applies it, so it works for anything
written the system's way, from any book: no list to keep up to date.

What it applies: conditions (timed with an effect when the text gives a time, "until the end of your next turn"
following the right creature's turn), linked effects (with the roll, so effects that pick their bonus by result pick it
themselves), bonuses and penalties ("a −2 status penalty to Perception checks and Will saves"), "off-guard to you"
(only against the one who caused it, and "the next attack" only once), damage and persistent damage, healing and
temporary HP, and pushes and pulls. "As failure, but…" builds on the failure. A changed result (a Hero Point reroll,
the GM's Adjust) takes back what the old one did. A short line in chat says what was applied.

What it leaves alone: spells (Spell Automation), kineticist impulses and Necromancer abilities (Class Automation),
afflictions (they run their own stages), Grapple, Trip, Shove, Disarm, Escape, Treat Wounds and Battle Medicine (done
above), and things about who sees whom (hidden, undetected). Choices the text leaves to you ("of your choice", "you
can") and riders that depend on something ("if the target is…") stay on the card.

### Skill actions and other checks against a target
Demoralize, Feint, Bon Mot, Aid, Treat Poison, Treat Disease and every feat or action that rolls a check against
someone: the target (or you, "You are off-guard…") gets what its result says. Aid's bonus is set by your result and
rank. Setting: "Skill action results".

### Saves against monster abilities and feats
A Breath Weapon's frightened, a feat like Stunning Blows, a monster's "must succeed at a Fortitude save or become
sickened 1": the saver gets what its result says. "Slowed as long as it's sickened" ends with the sickened. Setting:
"Results of saves against abilities".

### After a Strike hits
- **Critical specialization:** the weapon group's effect (sword off-guard, spear clumsy, club pushed back, hammer
  and flail prone unless a save, sling and firearm stunned unless a save…), or an alternate one a feat gives.
- **Property runes and other notes:** Fearsome's frightened, Thundering's deafened, Frost's slowed, Brilliant's
  blinded, Crushing's clumsy and enfeebled… A note that needs a save has the target roll it (players are asked).
  Damage to armor and choices are left on the card.
- **Monster Grab, Knockdown and Push:** after a monster's Strike that lists them hits, the GM is asked (or it's
  rolled straight away, or off) and the monster attempts the Grapple, Trip or Shove with no multiple attack penalty;
  the result is applied as above. Other abilities on the Strike apply their text.

Settings: "Critical specialization and runes", "Monster Grab, Knockdown and Push".

### Monster auras
Frightful Presence, stenches, despair auras and every other aura with a save: a creature that enters the aura (or
starts or ends its turn in it, as the text says) saves. Players are asked; NPCs are rolled. The result is applied, and
"temporarily immune" is recorded so it isn't asked again until it runs out. By default only the monster's enemies are
affected. Settings: "Monster auras with a save", "Monster auras affect".

### Actions that give others an effect, and "choose one"
- An action that links an effect for an ally or a target (Bless Ally, Taunt, an inspiration feat) puts it on the
  creatures you target when you use it, or on you when the text says "you". Stances, Rage and other effects the system
  puts on you are left to it.
- "Choose one of the following" (Debilitating Strike's debilitations): you're asked which, and it's applied to your
  target for the time the text gives.

Setting: "Effects actions give others".

### Talismans, oils and other consumables
Using a talisman, oil, fulu, drug, gadget or other consumable gives its user the effects its text links (potions and
elixirs can still be fed to a targeted ally). Setting: "Talismans, oils and other consumables".

## Your own rules (rule editor)

Configure Settings → **Open the rule editor**. Each rule says:

- **When:** an ability is used; its check against a target, or a save against it, has a result (pick which); an
  attack roll is made; a Strike hits or critically hits; a creature takes damage or is healed; a spell is cast; a
  self-effect is used; an item or effect is added or removed; a creature with an item or effect starts or ends its turn.
- **What it matches:** an ability, item, weapon or effect name, its slug or compendium UUID, or `trait:fire` for
  anything with a trait (or `*` for anything). Separate several with `|`.
- **Only if (optional):** a predicate (roll options) the user must have, such as `["feat:aura-of-courage"]`.
- **Who:** the target, the user, the user's allies within a range, the whole party, or whoever made it.
- **What happens:** written like ability text, and read the same way: "The target is frightened 1 for 1 round",
  "takes 2d6 fire damage", "is pushed 10 feet", "gains a +1 status bonus to AC until the end of your next turn".
  Or: give an effect (drop it in), run a macro, turn a roll option on or off, raise or lower an effect's badge, remove
  an effect, or remove a condition.

Rules can be turned on and off, edited and deleted from the same window, and exported and imported as a file.

**Built-in rules.** Spell Automation and Class Automation add their own rules (Sanctuary, Mirror Image, Spirit Link,
Aura of Courage, Shared Prey and the rest). They're listed in the same window under "Built-in rules", where each can be
turned off.

## More tools

- **End effects when knocked out:** a creature that falls unconscious loses its stances, Rage, and any effect whose
  text says it ends when you're knocked out.
- **Blind rolls:** Configure Settings → **Choose blind rolls**. The checks you pick (Recall Knowledge, Sense Motive,
  Seek, Lie…) are rolled blind, so only the GM sees the result. "Blind rolls: whose rolls" sets players, NPCs or both.
- **Incapacitation:** as written, ignored, or only for one side ("Only protects player characters": an NPC with a
  higher level doesn't get the better result against your party's incapacitation effects, but your characters do).
  Two variants: "roll twice, keep the higher" in place of the better result, or that plus a critical failure becoming a
  failure only while the creature is above half its Hit Points.
- **More blind rolls:** every skill and Perception check (with skills to skip or to keep), and every roll by a token
  hidden from players. "Hide private rolls" takes the GM's (or other players') private rolls out of players' chat.
- **Demoralize without a shared language:** the −4 is applied (not with Intimidating Glare).
- **Flat checks for your own conditions:** casting while stupefied (DC 5 + its value), an auditory spell while
  deafened, a manipulate action while grabbed, a concentrate action under Synesthesia. A failure loses the spell or
  action: nothing it does is applied (no area, no saves, no effects).
- **Dehydrate:** water and plant creatures get a result one degree worse on its save.
- **Spell auras (Bane, Malediction):** enemies who come into the aura save; one who failed loses the penalty while
  it's outside and gets it back, without a new save, when it comes back. Sustaining the spell grows the aura 10 feet
  and enemies inside who weren't affected save again. When the aura ends, the effects it gave go with it (from 1.16.0).
- **Spell auras with a result for each creature (Repulsion, from 1.16.0):** every creature, allies included, saves once,
  either on the card or when it first comes in. It keeps that result for the casting, so leaving and coming back means
  no new save. The aura shows as a ring that follows the caster.
- **More spell aura kinds (from 1.17.0), for Spell Automation's aura spells:** "allies only", "no save" (everyone inside
  has the effect, the caster too when it says so), "a save at the start of a turn inside", "a new save each round with
  an effect that lasts after leaving" (Nymph's Grace) and different effects for undead (Reaper's Lantern).
- **Spell auras that limit movement** (setting on by default): a creature that failed against Repulsion can't move
  closer to the caster inside the area. A player's move is stopped; the GM's move goes ahead, for forced movement,
  with a warning. A creature that succeeded is reminded that those squares are difficult terrain. A creature that was
  outside and hasn't saved yet saves as it comes in, so it isn't stopped at the edge.

### Aura rings (1.23.0)

- **Spell auras you can see:** a spell aura that marks a range (Repulsion, Overflowing Sorrow, Reaper's Lantern,
  Destructive Aura, Divine Aura…) is drawn as a ring around its caster at all times. The system only draws aura rings
  in an encounter or when the token is hovered or selected; while it does, this ring steps aside so there aren't two.
  Setting: "Show spell auras as rings" (on).
- **Hide an aura (GM):** the token HUD gets an **Aura visibility** button on any creature with auras. Each aura (from
  its abilities, its effects, or a spell aura) can be **Shown**, **Hidden from players** (you still see it) or **Hidden
  for everyone**. Hiding takes away its ring, its texture (the animated image some auras have, which players see even
  on enemies) and its hover highlight; the aura still works. It's kept on the creature (on an unlinked token, that
  token). Setting: "Hide an aura (GM tool)" (on).

## Exploration and encounters

- **Exploration activities as effects:** the activity a character picks on the party sheet shows on its token (Scout
  and Follow the Expert use the system's own effects). Avoid Notice and Search can roll when chosen (secret by default).
  They're cleared after resting, and optionally when an encounter starts.
- **Last Stealth roll as initiative:** a creature that rolled Stealth in the last 10 minutes starts with that result.
- **Open NPC sheets on their turns**, **shared party vision off during encounters**, **fast healing as time passes**
  (outside encounters): each is a setting, off by default.
- **Ping button** on chat cards, **where effects came from** (lines when you hover a token, with Alt or always), and
  **heightened spells** marked on the character sheet: each user's own settings.


### Defeated enemies leave the encounter (1.20.0)

When an enemy drops to 0 Hit Points during an encounter, it's marked defeated right away (the tracker's skull) and
removed from the combat tracker at the end of the current turn. The wait leaves room for an undo, a Ferocity or a
healing reaction, and the turn order doesn't jump mid-turn. If it's healed back above 0 later in the same encounter
(an undo, a revive), it returns at its old initiative. Un-marking it as defeated in the tracker keeps it in.

**Marked dead (1.21.0):** the same creatures also get the dead marker on their token (the skull over it) at 0 Hit
Points, in or out of an encounter. It comes off again if they're healed back above 0. A creature already marked dead
(by you or the system) is left as it is.

Who counts: creatures no player owns that aren't on the party's side (or every NPC, by the "who" setting). Creatures
with regeneration are left alone, since they don't die at 0 Hit Points. Settings: "Defeated enemies leave the
encounter" (on), "Mark enemies dead at 0 Hit Points" (on), "Who leaves the encounter (and is marked dead) at 0 Hit
Points" (enemies).
## Who did this to me? (effect sources and condition DCs)

- **Sources:** every effect and condition can say who gave it and with what.
  - Effects carry it already. Conditions this module applies store it when applied.
  - Any other condition, such as one the GM drops on a token or one from PF2e's own buttons, is matched to the chat
    message that caused it: a save the creature just rolled, or a check someone made against it (Grapple, Trip,
    Demoralize…). Only messages from the last minute count.
  - A condition granted by an effect shows that effect's source.
- **In the effect panel:** hovering an effect or condition shows "From: Valeros (Grapple)". Click the name to ping and
  pan to that creature. Players see "an unseen creature" for a hidden token or one whose name they can't see.
- **Hover lines (Alt, or always):** both ways now. Gold lines come from whoever is affecting the hovered creature; blue
  lines go to whoever it's affecting. Each line is labelled with the effect, so Alt-hovering a grabbed character shows
  who's grappling them, and Alt-hovering the grappler shows everyone it holds. Tokens you can't see get no line.
- **Condition DCs:** a condition caused by a save keeps that save's DC, shown in its tooltip. Players see it only when
  PF2e would show the DC (a player-owned source, or the "show DCs" setting).
- **Retch:** sickened gets a **Retch** button in its tooltip, for its owner. It's one action (the action tracker counts
  it): a Fortitude save against the stored DC. A success lowers sickened by 1, a critical success by 2. If nobody knows
  the DC, the GM is asked once and the answer is kept.

## Items and odds and ends

- **Critical specialization and runes, with choices:** shock (pick two creatures within 10 feet), axe (pick the
  adjacent creature) and bow (pinned to a surface) ask who or whether.
- **Holding breath and suffocating:** a Holding Breath effect counts down each round; at 0 the creature suffocates and
  saves each turn as the rules say.
- **Bag of Devouring and Bag of Weasels:** the flat check when something goes in or comes out.
- **Doubling Rings:** the golden ring's weapon shares its potency and striking runes with the other one.

## Hero Points, rerolls and the GM's adjustments

- **Hero Point button.** Check cards (attacks, saves, skill checks, Perception) get a **Hero Point** button for the
  roll's owner when they have a Hero Point and the roll hasn't been rerolled yet. It's the system's own reroll (keep the
  new result), also in the card's right-click menu. In a card's Saves list it's a labelled button on
  each row: "Reroll with a Hero Point".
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
stacked; a short effect is replaced. Choices on the effect, like the kinetic aura's size, are still asked, once: while
the effect goes on, the card's button reads "Applying the effect…", so neither a click nor another module that presses
the button for you (PF2e Automations does) can apply it and ask a second time (1.19.1). Closing the prompt puts the
button back. Setting: "Apply self-effects automatically".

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
- **Sustain, in the tracker (1.22.1):** while the tracker shows, what you're Sustaining is in it, with the same
  Sustain buttons as the Sustain window, and the separate window stays hidden.
- **Still waiting:** Raise a Shield when you hold a shield that isn't raised. Click it to tick it yourself.

### Sustain window (1.22.0)
Sustain works on its own, with or without the action tracker: when the tracker shows (the action tracker is on and
you haven't hidden its panel), the Sustain rows are in it; otherwise they get this window. During a creature's turn, a small window lists what it's
Sustaining: spell effects with a sustained duration it gave (on itself or anyone on the scene) and placed areas that
can be Sustained. Players see it on their own creatures' turns; the GM sees every turn. Drag it by its title.

- **Sustain button:** spends the action on a short card ("Seoni Sustains Cloudkill"; the action tracker counts it as
  1 action), restarts a sustained area's timer and sets off its "when you Sustain" effects (Spell Automation's
  damage, a spell aura growing). The row then shows **Sustained**; click it to take it back.
- **Also counted:** the system's own Sustain action (the spell it names, or the first one waiting), an area card's
  Sustain button, and Effortless Concentration.
- **End of the turn:** anything not Sustained is listed, and you choose what ends ("Spells you didn't Sustain").

Settings: "Sustain window" (on), and each user's "Show the Sustain window" (on) to hide it and Sustain from cards.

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
- **Secret afflictions (off by default):** for games where players shouldn't know what's in their veins. Players are still asked to roll their own saves, but the prompt and the roll name only the save (Fortitude, say), not the affliction, and the DC shows only if PF2e's "show DCs" setting is on. Stage damage rolls and all affliction notes go to the GM only. The effect has no token icon and shows to players as an unidentified effect. NPCs' saves are rolled blind.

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

**Where to find them:** Configure Settings shows only the master switch and an **Open settings** button. The button opens one window with a tab for each category, a search box across every category, a dot beside any setting changed from its default, and **All on**, **All off** and **Reset to defaults** buttons for each category. Changes apply when you press **Save changes**. Players open the same window to change their own (per-user) settings; world settings there are GM-only.

| Setting | Default |
|---|---|
| Enable general automation | on |
| Afflictions | on |
| Secret afflictions | off |
| Saves at the end of each turn | on |
| Treat Wounds | on |
| Battle Medicine | on |
| Temporarily immune | on |
| Roll NPC saves privately | on |
| Players see the result of secret saves | on |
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
| Skill action results | on |
| Results of saves against abilities | on |
| Say what was applied | on |
| Critical specialization and runes | on |
| Monster Grab, Knockdown and Push | ask the GM |
| Monster auras with a save | on |
| Monster auras affect | as the ability says (enemies, or every creature) |
| Effects actions give others | on |
| Talismans, oils and other consumables | on |
| End effects when knocked out | on |
| Incapacitation | as written |
| Blind rolls: whose rolls | players' characters (none chosen until you pick them) |
| Blind rolls: every skill and Perception check | off |
| Rolls by hidden tokens are blind | off |
| Hide the GM's private rolls / other players' private rolls | off |
| Demoralize: no shared language | on |
| Flat checks for your own conditions | on |
| All spells are auditory | off |
| Holding breath and suffocating | on |
| Bag of Devouring and Bag of Weasels | on |
| Doubling Rings | on |
| Exploration activities as effects | on |
| Roll exploration activities when chosen | off |
| Exploration rolls are secret | on |
| Clear exploration activities when an encounter starts | off |
| Clear exploration activities after resting | on |
| Last Stealth roll as initiative | off |
| Open NPC sheets on their turns | off |
| Shared party vision off during encounters | off |
| Fast healing as time passes | on |
| Ping button on chat cards (each user) | on |
| Show where effects came from (each user) | with Alt |
| Show where effects came from (effect panel, labels, both-way lines) | on |
| Condition DCs (and Retch) | on |
| Mark heightened spells (each user) | on |
| Damage rows on damage cards | on |
| Hide the system's damage buttons when rows show | on |
| Total for area damage | on |
| Apply damage automatically | everything |
| Roll Strike damage on a hit | everyone's Strikes |
| Secret actions with saves get a public card | on |
| Set targets button | on |
| NPCs that die like PCs (GM tool) | on |
| Show spell auras as rings | on |
| Hide an aura (GM tool) | on |
| Sustain window | on |
| Defeated enemies leave the encounter | on (enemies) |
| Mark enemies dead at 0 Hit Points | on |
| Hide "takes damage" cards the rows already show | on |
| Call for a check (GM tool) | on |
| Cards follow your targets | on |
| Saving throw button on feat and ability sheets (GM) | on |
| Roll player characters' saves automatically | off |
| Players' saves also post a card | off |
| Leave class abilities that aren't automated alone | on |
| Difficult and hazardous terrain regions | on |
| Uneven ground and narrow surfaces | on |
| Abilities that ignore difficult terrain | on |
| Terrain from abilities' areas | on |
| Movement warnings | on |

The save, area, Hero Point and each-turn settings were Spell Automation's before; they start at their defaults here.

## Limits

- Text is read in English.
- Unusual affliction stage effects (such as "can't reduce its sickened value below 1" or "rises as a ghoul") are shown in the effect's description and the chat note, not applied.
- Immunity notes come after the roll; they don't stop the roll.

## Publishing on GitHub

1. Put the contents of this folder at the top of the repository, with module.json at the root, not inside a subfolder. If GitHub's web upload skips the `.github` folder, create `.github/workflows/release.yml` with **Add file → Create new file** and paste the file's contents.
2. Publish a release whose tag is the version, for example `v1.0.0`. The workflow fills in module.json's version, url, manifest and download, and attaches `module.json` and `module.zip` to the release.
3. In Foundry (or the Forge's Bazaar → Install From Manifest), install with this manifest URL: `https://github.com/<you>/<repository>/releases/latest/download/module.json`

## Automation per player (per player since 1.15.0)

The GM can switch each module off for a player: **Automation per player**, a button in the GM's token tools (also on
Configure Settings). It lists every player, with the creatures they own underneath, and a switch for each active
module: General, Spells, Class and Reactions. Everything is on until you change it.

A player's switch covers every creature they own: characters, familiars, companions, eidolons, and any they get later.
A creature owned by several players counts as off when any of them has it off. Creatures no player owns are always on.

Before 1.15.0 the switches were per character. On updating, any module that was off for a character is switched off
for the players who own it, and the GM gets a whispered note listing what moved.

When a module is off for a player, that module doesn't automate what their creatures do:

- **General:** their cards don't place areas, prompt or roll saves, roll Strike damage, apply damage or read results
  from the text; their recovery checks and Sustain reminders aren't asked. The damage rows and save buttons still show
  and work when clicked.
- **Spells:** their spells apply nothing by themselves.
- **Class:** their class features aren't automated, and General leaves their class abilities to the table (as for a
  class that isn't automated yet).
- **Reactions:** they aren't asked about any reaction (Shield Block, Reactive Strike, class reactions).

Effects from other creatures still reach them: their saves against someone else's spell count, damage dealt to them is
applied, and their conditions go down at the end of their turn as usual.

## Fixes and shared pieces (1.12.1)

- **Save results read by the other modules:** the save engine now gives a creature's result under both names the
  other modules read. Before this, Class Automation's commander tactic and fighter feat saves, and Reaction Automation's
  Desperate Revival, waited on their saves forever in a live game and never applied their results.
- **Area shapes from Class Automation:** a bard's Directed Audience (a cone), In Tune (spreading from an ally) and
  Chorus Companion are asked for before the area is placed, and the area goes there.
- **Free Sustains:** Effortless Concentration marks a spell as Sustained this turn, so the end-of-turn reminder doesn't
  ask about it.
- **Take 10 minutes:** a bard with Inspirational Focus refills the whole focus pool when they Refocus.

## Weapon traits, resting and readied actions (1.12.0)

- **Weapon traits:** in an encounter, attacks made this turn are counted for each creature, and a hidden effect
  ("Weapon traits (this turn)") gives what the traits say. It's cleared when the turn changes.
  - **Sweep:** +1 circumstance to attack a target you haven't attacked yet this turn, once you've attacked someone.
  - **Backswing:** +1 circumstance with that weapon after you missed with it this turn.
  - **Forceful:** +1 damage per weapon die on the second attack with it this turn, +2 per die on the third and later.
  - **Twin:** +1 damage per weapon die when you've already attacked this turn with another weapon of the same type.
- **Take 10 minutes (GM tool):** a mug button in the GM's token tools. Each party member's player is asked what they do
  (Treat Wounds, Refocus, Repair or something else). Treat Wounds and Repair open the system's own action; Refocus
  regains a Focus Point. Then the clock moves on 10 minutes and a summary card is posted. Not during an encounter.
- **Readied actions:** after using Ready, the player says the trigger and the action (Strike, Stride, cast a spell,
  Raise a Shield or something else). Their token gets a "Readied: …" effect, and the Ready card gets a **Use it now**
  button for them and the GM. Using it spends their reaction; a Strike asks which weapon and rolls it with no multiple
  attack penalty; Raise a Shield raises it. It ends at the start of their next turn. With Reaction Automation, using the
  reaction on anything else loses the readied action.

Settings: **Weapon traits: Sweep**, **Backswing**, **Forceful**, **Twin**, **Take 10 minutes (GM tool)**, **Readied
actions** (all on).

## Between the big moments (1.11.0)

- **Recovery checks:** at the start of a dying creature's turn, its player is asked to roll the recovery check (DC 10 +
  dying). NPCs roll on the GM's screen. The system doesn't change dying from the result for player characters: the
  player (or GM) adjusts it; for NPCs that die like PCs (below) the result is applied.
- **NPCs that die like PCs (GM tool, 1.24.0):** on an NPC's token HUD (right-click the token), the heartbeat button
  gives it a hidden effect; players don't see it on the token or in its effects. At 0 Hit Points that NPC goes
  **dying** (1, or 2 if a critical hit or a critically failed save brought it down, plus its wounded value) and
  **unconscious** instead of dead, and stays in the encounter. Damage while dying raises dying by 1 (2 on a critical).
  Its recovery checks are rolled at the start of its turn and applied: critical success −2, success −1, failure +1,
  critical failure +2. At dying 0 it's stable (wounded +1, still unconscious at 0 Hit Points); at its maximum dying (4,
  less doomed) it dies, gets the dead marker and leaves the encounter like any defeated enemy. Healed above 0, it loses
  dying, its wounded value goes up and it wakes. Each step posts a short GM-only line. Setting: "NPCs that die like
  PCs (GM tool)" (on).
- **Spells you didn't Sustain:** at the end of a caster's turn, spell effects they're Sustaining that weren't Sustained
  this turn (the action tracker's Sustain, or the Sustain action) are listed. They end, except the ones the caster
  unticks. A spell cast this turn isn't asked about. Lasting areas already ended on their own.
- **Knocked out:** a creature that falls unconscious drops what it's holding, as the rules say; its owner and the GM get
  a note.
- **Encounter cleanup:** when an encounter ends, the GM is asked whether to clear stances, effects that last rounds,
  raised shields and lasting areas, each with its own tick box.
- **Assisted recovery:** persistent damage cards get **Help (DC 15)**, **Good help (DC 10)** and **Help ends it**
  buttons, for an ally who spends an action helping.
- **Treat Wounds:** after a success, the healer is asked whether they treated for a full hour (the healing is doubled)
  and, with Mortal Healing, which patients haven't regained Hit Points from divine magic today (their success counts as
  a critical success).

Settings: **Recovery checks**, **Spells you didn't Sustain**, **Drop held items when knocked out**, **Clean up after an
encounter**, **Assisted recovery from persistent damage**, **Treat Wounds: full hour and Mortal Healing** (all on).

## Class abilities that aren't automated (1.10.0)

Class feats, class features and actions with a class trait are only automated when Class Automation automates them.
That currently covers the kineticist and necromancer, plus the class features listed in its README. Everything else
is left to the system and the table:

- Its text isn't read for results, effects, choices or Strike riders.
- When it makes Strikes (Hunted Shot, Double Slice, Flurry of Blows, finishers…), that creature's Strikes aren't rolled
  or applied automatically. This lasts until its turn ends, it takes another action, or a minute passes, so the
  ability's own rules (Hunted Shot's combined damage, say) can be followed by hand. The damage rows are still there
  to apply it.

Damage from a class ability is applied by General Automation unless Class Automation applies it itself (it says which:
impulses with saves or attacks, the necromancer's abilities, Cry Havoc…), so nothing is applied twice and nothing is
missed (Insta-Ballista's Strike, Rouse the Forest's Fury's trees). Class Automation can also hold a creature's Strikes for a moment (Executioner's Volley, or while a commander decides on
Defensive Swap), so their damage isn't applied automatically. Rules from the rule editor and the other modules' built-in rules still run, and the system's own effect button on a
card is still pressed for you. Setting: "Leave class abilities that aren't automated alone" (on).

## Terrain (1.9.0)

The system already charges difficult terrain's extra movement on the ruler, with its own Difficult Terrain region
behaviour. This adds the rest. Class features that ignore or create terrain are left for Class Automation.

- **"Difficult or hazardous terrain" region behaviour.** Add it to any region (Region → Behaviours). You set:
  - **Movement:** none, difficult or greater difficult terrain.
  - **Who:** everyone, the creator's enemies, or everyone but the creator; on the ground, flying, or both.
  - **Damage** (a formula and type) for each square moved into, each time it enters, or at the start or end of a turn
    inside, with an optional save (basic or not, at a DC) and a limit of once per turn or round.

  Damage is rolled and applied automatically, with a short card saying why. Players roll their own saves.
- **"Uneven ground or narrow surface" region behaviour**, with a Balance DC (and a fall height for a narrow surface).
  A creature moving on it rolls Acrobatics (players roll their own):
  - Critical success: it moves freely for the rest of its turn.
  - Success: the area is difficult terrain for it.
  - Failure: the player picks "stay put" (the token goes back off the surface and the action is wasted) or "fall".
  - Critical failure, or choosing to fall: it falls prone, takes half the fall height as bludgeoning damage from a
    narrow surface, and its turn ends.

  Creatures are off-guard while on it. Steady Balance removes the off-guard and turns a success into a critical
  success. Flying creatures aren't affected.
- **Abilities that ignore difficult terrain.** A creature with a feat, heritage, item, effect or NPC ability that
  plainly says "you ignore difficult terrain" (or greater difficult terrain) gets the system's data for it, so the
  ruler doesn't charge it extra. Text with conditions ("from trees", "in water", "until…", "when…") is left alone.
- **Areas that become terrain.** When an ability's area is placed and its text says the area becomes difficult or
  hazardous terrain (a monster's web, a breath that leaves fire), the area gets the behaviour with the right
  damage, save and DC. It then lasts as long as the terrain does, such as "until the start of your next turn" or
  "for 1 minute". Spells are done by Spell Automation.
- **Movement warnings.** A Step into difficult terrain warns the mover. A move that costs more than the creature's
  Speed gets a note. The action tracker now counts terrain cost, so 15 feet through difficult terrain at Speed 25
  counts as two Strides.

## Defaults

Every automation starts on. Nothing is switched off by default because another module might do the same thing: if one
does, turn ours (or theirs) off. What starts off is a choice about how your table plays (players roll their own saves,
whether players see DCs, blind rolls, hidden private rolls), a variant or house rule (all spells auditory, stealth roll
as initiative), or something that would happen at the wrong moment by the rules (rolling exploration activities as
they're chosen, clearing them when an encounter starts).

## Interface

Everything this module shows follows [UI-GUIDELINES.md](UI-GUIDELINES.md), shared by all four of Nuroch's modules: readable text sizes, one look for lists of creatures, result tags, one button size, and players seeing only what their characters would know.
