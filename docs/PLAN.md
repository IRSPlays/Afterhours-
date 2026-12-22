# AFTERHOURS: Makeover 2 (unique levels + real house maps)

Status: **plan, not started**. The first makeover (five levels, the Lift, models) is below, done.

## The problem
1. **Every level plays the same.** Walk around, pick things up, a monster chases you in the dark, hide in a
   room, walk back to the Lift. Only the pickup and the monster's look change.
2. **The map is a cloud of dots.** Step tracking drops a dot every ~1 m. It drifts (a 10 m hallway can come
   out bent), and the game doesn't know where the walls, doors, rooms, stairs or furniture really are. So
   monsters can't use doorways, hiding spots aren't real places, and the levels can't use your house.

The fix comes in two parts. The map comes first, because the unique levels need doors, rooms and hiding spots.

---

## PART A: map the house properly, then fix it by hand

### A1. Better walking (while mapping)
- **Stride calibration** (once per phone, saved): walk between two marks you measured (a hallway, or 10
  floor tiles). Step length then comes from you, not a guess. This alone fixes most "rooms too big/small".
- **Straight-wall snap**: houses are mostly right angles. The first straight walk sets the house's main
  direction. After that, walking that's nearly straight (within ~12° of the main directions) snaps to
  them. Bent hallways come out straight.
- **Loop closing at known spots**: every time you come back to the Lift (or another tagged spot) you tap
  **I'M BACK AT …**. The drift since you were last there is spread back along the trail. Walking in loops
  through the house gets more accurate the more you walk.
- **Room by room**: tap **NEW ROOM**, give it a name (KITCHEN, HALL, BEDROOM 1), walk along its walls back to
  the door, tap **DONE**. Start and end are the same spot, so each room closes on itself and gets an outline.
- **Tag as you walk** (one tap at your feet): DOOR · STAIRS · HIDING SPOT (under the bed, in the
  wardrobe) · BIG FURNITURE · DEAD END · DON'T GO HERE (a baby's room, a parent's office).
- The walk is kept as **ordered trails** with timestamps, not only dots, so whole stretches can be moved
  later.
- **Accurate mode (optional)**: phones with AR (the A53 has ARCore) can map with camera tracking, which
  hardly drifts, even if you then play with step tracking. Step tracking stays the default.

### A2. The map editor (fix it afterwards)
A top-down screen in the lobby: **EDIT MAP**. Your walk is drawn as trails, rooms, tags and the Lift.
Pinch to zoom, drag to pan. Every change can be undone.
- **Auto-fix buttons**: STRAIGHTEN (straight-wall snap over the whole walk) · CLOSE LOOPS · TIDY (merges
  dots on top of each other, removes stray ones).
- **Move / rotate a stretch**: pick a trail section and drag or turn it. The trail next to it bends to
  follow (rubber band), so a room walked crooked can be turned to line up with the hallway.
- **Draw**: paths you didn't walk · walls (straight lines) · doors in walls · room outlines (rectangle
  tool snaps to the house grid).
- **Erase**: a mistaken walk, a stray spot.
- **Place**: the Lift (the centre), hiding spots, stairs, furniture blocks, no-go zones, room names.
- **Check**: TEST WALK. Walk the house with your dot shown on the edited map; tap MISMATCH where they
  disagree, and that spot gets marked to fix.
- **Walk a room again**: re-walk one room and it replaces only that room, lined up by its door.
- **Share**: the host's map goes to everyone's phone when the game starts. Maps can also be exported and
  imported as a file or a code.

### A3. Saved map, version 2
`{ trails, crumbs (made from trails), rooms[{name, outline, doors}], walls[], doors[], hides[], stairs[],
furniture[], nogo[], lift, stride, houseAngle }`. Old saved maps (dots only) still load and can be edited.

### A4. What the game does with it
- **Walls are real walls**: monsters can't see through them or cut through them. Sound is muffled through
  them and carries through open doorways.
- **Doors** are where monsters come from, where Crawlers hang, and what you barricade (Level 4).
- **Hiding spots** are your real hiding places (under your bed), not invisible rooms in random spots.
- **Rooms** get events of their own: "the KITCHEN lights die", "it's in BEDROOM 2". The PA and the device
  use your room names.
- **Stairs and no-go zones**: nothing ever spawns or leads you there. Monsters avoid stairs, so nobody is
  chased down them.
- **Furniture** is cover: stand behind the sofa and the Headlights' beams can't reach you.

---

## PART B: five levels that play differently
Each level gets its own **core action**, **threat**, **way to win**, **pressure**, **phone trick**,
**teamwork twist**, **events** and **ending**. The device in your hands is already different per level.

| | Core action | The threat | Win | Pressure | Phone trick |
|---|---|---|---|---|---|
| 0 Yellow Rooms | **Freeze** and find your way | Bacteria: only sees movement | 3 hum pieces, put together at the Lift | Sanity | Motion sensor (hold still), stereo hum |
| 1 Caves | **Stay silent** in the dark | Crawlers: hear you, hang over doorways | Carry crystals back one at a time | Air | Microphone, sonar ping |
| 2 Car Park | **Stealth**: stay out of the beams | Headlights: patrol loops like cars | Pay, get stamped, through the barrier | Barrier timing, coins | Torch (real phone torch) as bait |
| 3 Play Fun | **Watch them**, play the booths | Party guests: move only when unseen | Win booth games for tickets | Lights cycle | Camera aim, throw gesture |
| 4 Run For Your Life | **Route** and chase | Runner: rages if you look at it | Relay tickets, then escape | Timer, never stops | Don't-look camera, barricades |

### Level 0: The Yellow Rooms (Bacteria). Freeze and find your way.
- **FREEZE**: when the Bacteria is near, the device buzzes in a pattern and shows FREEZE. Hold the phone
  still (motion sensor) and it walks past. Move and it sees you. No hiding rooms on this level, only stillness.
- **The rooms shift**: every so often a doorway "closes" (a marked door turns into wall on the map), and
  another opens somewhere. The map on the device can't be trusted for long.
- **Sanity**: it drops in the dark and near the Bacteria. When it's low the hum lies (fake pieces), the
  device's map rotates, and footsteps come from behind. **Almond water** bottles bring it back.
- **The hum**: no tracker dots for pieces, only sound (stereo with earphones, louder when you face it).
- **Win**: carry the 3 pieces to the Lift and hold the phone still for 5 s while the ticket "reassembles".
- **Team**: anyone moving near a frozen player gets them caught too. Call FREEZE for each other.

### Level 1: The Caves (Crawlers). Stay silent in the dark.
- **Microphone**: talking, footsteps and bumps carry. The device shows a noise meter. Loud = heard.
- **Sonar ping** (button): shows the walls and crystals for 2 s, but every Crawler hears the ping.
- **Crawlers hang over doorways** (from the map's doors). Pass under one with your light on and it drops.
- **Air**: a dive timer. The Lift is the surface: go back to refill, or find air pockets (in rooms).
- **Crystals**: glow only with your light OFF. You can carry **one at a time**, and carrying makes you
  rattle (noise) as you walk. So it's many trips, each a silent walk in the dark.
- **Cave-ins**: a doorway collapses behind you (marked blocked). Find another way round.
- **Team**: a "rope". Stay within a few metres of another player or your air drains twice as fast.

### Level 2: The Car Park (Headlights). Stealth.
- **Headlights patrol loops** around your rooms like cars, at a steady speed and on a predictable route.
  Their beams show as cones on the device. In a beam for 2 s = hunted.
- **Cover**: furniture and walls (from the map) block beams. Stand behind the sofa.
- **Your torch is bait**: turning the light on pulls the nearest Headlights toward you. Use it to lure
  them away from a friend.
- **Car alarms** at doors: set one off and every Headlights goes there for 15 s.
- **Win**: collect coins → **pay** at a pay machine (placed in rooms) → get a **stamped ticket** → walk it
  through the **barrier** by the Lift. The barrier only opens on a cycle (every 20 s, for 6 s).
- **Team**: one player lures with the torch while the others pay.

### Level 3: Play Fun (party guests). Watch them; play the booths.
- **Look to stop them**: guests only move when they're not on your camera screen. Keep the phone pointed at
  the one coming for you, and walk backwards. Several guests means you can't watch them all.
- **The lights cycle** (lights, flicker, dark), as now. In the light everyone's safe and the booths open.
- **Booth games for tickets** (on the phone, at prize booths placed in rooms):
  ring toss (throw gesture), whack-a-balloon (taps), "musical statues" (music stops: everyone freezes;
  guests move when you don't).
- **Party poppers** stun, **balloons** are traps (a pop brings guests).
- **Team**: one player watches the guests while another plays the booth.

### Level 4: Run For Your Life (Runner). Route it and run (walk fast).
- **Don't look at it**: if the Runner is on your camera screen for more than a second, it rages and gets
  faster. Point the phone at the floor and use the tracker.
- **Relay tickets**: one at a time, far away, on a timer (as now), but put in rooms on the far side of
  the house, so the route matters.
- **Barricade doors**: stand at a marked door and hold BARRICADE for 4 s. The Runner has to break through
  (it's slowed). Each door holds once.
- **Bait**: the Runner chases one player at a time. Swap who it chases by flashing it (your light slows it).
- **Escape ending**: last ticket → alarms → everyone walks to the Lift together for the way out, with a
  proper ending card and the run's stats.

### All levels
- A **director** per level (events, pacing, quiet moments), not one shared one.
- Its own **music and sound**, its own **PA lines and notes** using your room names.
- A **level-end card** with what happened (pieces found, times frozen, pings used, booth wins…).
- Safety as before: no real running indoors (SLOW DOWN warning), nothing on stairs, no-go zones respected.

---

## Build order (each step is a playable commit)
- [x] M1. Map v2 data model + old maps still load + share to all phones (lib/house.ts, lib/maps.ts, lib/mapdraw.ts; lobby map cards with drawings, stats, share file / import, bin with undo, host map shown on every phone with KEEP A COPY)
- [ ] M2. Better walking: stride calibration, straight-wall snap, loop closing at the Lift, trails
- [ ] M3. Room-by-room mapping and tags (door, stairs, hiding spot, furniture, no-go)
- [ ] M4. Map editor: view, pan/zoom, undo, auto-fix, erase, draw paths/walls/doors/rooms, place tags
- [ ] M5. Editor: move/rotate a stretch (rubber band), re-walk a room, TEST WALK + mismatch
- [ ] M6. Game uses the map: real walls (sight, paths, sound), doors, real hiding spots, rooms, stairs
(L0-L4 were built before M2-M6: the levels feeling the same was the biggest complaint.)
- [x] L0. Yellow Rooms: freeze / HOLD STILL, shifting rooms, sanity + almond water, a lying device, hum-only pieces, hold still in the Lift to finish. (Waits for M6: doorways that really close)
- [x] L1. Caves: noise meter, sonar, blind Crawlers, air + air pockets, carry one crystal, cave roars, rope. (Waits for M6: Crawlers over real doorways, cave-ins)
- [x] L2. Car Park: patrol loops + beams, torch bait, alarms, pay -> carry -> barrier. (Waits for M6: hiding behind real furniture)
- [x] L3. Play Fun: look-to-freeze guests, two booth games, musical statues. (Later: trap balloons, throw game)
- [x] L4. Run: don't-look rage, timed tickets, barricades, bait swap, ending with times per level
- [x] The play HUD: goal line with arrow, level gauge, one big prompt, rules card per level, gadget button. The Lift is a HUD element only (never drawn in 3D)
- [x] tests/arena.ts: bots play every level and whole runs, to check each can be won, is dangerous and never jams
- [x] Level 2 is haunted by Smilers now (Backrooms Entity 3: eyes and teeth in the dark, drawn to light), not the Headlights. Same patrol and stealth rules; their beam is what they can see
- [ ] X. Real A53 test; tune difficulty with real players (the bots only show it's possible, not that it's fun)

---

# Makeover 1: The Lift (done)

Status: **in progress**. This file is updated as the work goes. Ticks show what's done.

## Where we play now: a house
- Step tracking (PDR) stays the main way to move. AR tracking and the joystick stay as options.
- Map the house once by walking every room and hallway. The map is saved, so later games skip this.
- **The Lift is the calibration spot** (where everyone stands and aims at the landmark at the start).
  Every level starts with the Lift doors opening there, and ends with everyone walking back into it.
  A "SET LIFT HERE" button while mapping can move it somewhere else (a hallway is good).
- **The Lift is the centre and a safe room you can always get back into.** Its doors stay open in every
  level; standing in it hides you like a hiding room (same time limit per blackout). The re-aim button
  says **IN THE LIFT** when the Lift is on the start spot.
- **Lift animation between levels:** the doors slide shut, the car clunks, rumbles, drops and the light
  dies halfway, the floor lights (0–4) and the counter roll to the next level, then the doors open onto it.
- **Each level has its own device in your hands** (the HUD): Level 0 a yellow M.E.G. field unit,
  Level 1 a teal diving sonar, Level 2 a black/yellow car-park attendant's handset, Level 3 the FunTime staff
  pager, Level 4 a red emergency beacon. Own labels, counters, screen colour (tracker too), buttons and notes.
- A new **HOUSE** play space setting makes distances fit indoors: pickups within ~1.3 m (not
  through a wall into the next room), catches at ~1.6 m, flashlight reach ~8 m, monsters move at a slow walk.
- Monsters walk the hallways you walked. The map also works out where the walls are (anywhere you
  never walked), so a monster can't see you through a wall, but it can hear you.
- Safety: no running indoors. If the phone senses running it shows **SLOW DOWN**. Items never spawn on
  stairs. Every level start shows a short "watch where you're going" reminder.

## The levels (in order, one long run; the host can also start at any level)
Each level re-skins the same house: new colour grading, fog, ambient sound, monster, story and ticket rule.
Lives and score carry between levels. Downed players come back with 1 life when the team takes the Lift.

| # | Level | Look and sound | Monster | Golden tickets |
|---|---|---|---|---|
| 0 | **The Yellow Rooms** | Sick yellow tint, buzzing fluorescent hum, damp carpet sound | **The Bacteria**: tall, black, thin, twitching. Senses **movement**: walk slowly and it can barely find you. | Ticket **pieces** are hidden around the house. You find them by the **hum**: the buzz and the light flicker get stronger near one. |
| 1 | **The Caves** | Near black, blue-green, dripping water, wind | **Crawlers**: pale, on the ceiling. They drop when you stand still too long nearby, and they **hear your real voice** (microphone). | Ticket **crystals glow only when your flashlight is off**. Go dark to find them. |
| 2 | **The Car Park** | Orange sodium light, concrete echo, distant engines | **The Headlights**: it hunts **toward light**. Your flashlight doesn't hurt it, it calls it. | **Pay machines**: collect coins, feed a machine, get a ticket. The popper becomes a **car alarm** lure. |
| 3 | **Play Fun** | The party (today's game, upgraded) | The Host, Clowns and White Sheets | Prize booths and blackout tickets (today's rules). |
| 4 | **Run For Your Life** | Red emergency light, alarms, heartbeat | **The Runner**: always hunting, never stops. The flashlight only slows it. Tuned to a fast walk. | Tickets appear **one at a time** ahead of you, with a timer. The Lift is the escape. |

Story: you no-clipped out of the real house into "the levels". Each level has an intro card when the
Lift opens, PA lines, notes to find, and an outro card in the Lift.

## Monster AI (shared by every level)
- **Wall map from the walked paths**: a grid of walkable cells. Sight lines are blocked by anything
  unwalked (walls, furniture).
- **Senses**: sight (cone + wall check), hearing (footsteps from walking speed, real voice from the mic,
  lures), and per-monster rules (Bacteria: movement; Headlights: light; Crawler: stillness + voice).
- **Memory and states**: roam → investigate (goes to what it heard) → hunt (sees you) → search (looks
  around where it lost you) → roam.
- **Teamwork**: when two hunt the same player, the second cuts off the predicted route.
- **Director**: paces each level (build-up, scare, breather). Backs off after a long chase, nudges a
  monster closer after a long quiet. Never spawns a monster where anyone can see it.
- Moves along the walked routes (A*), smoothly around corners. Ghosts still drift through walls.

## Immersion and depth
- Per-level colour grading, fog and lights (3D and the camera picture).
- Contact shadows under every model; models stand on the mapped floor height.
- Light matching: 3D brightness follows the real room's brightness.
- 3D positional sound for footsteps/breathing (earphones recommended), per-level ambience.
- Heartbeat vibration when something is close. Lift sequence: doors, ding, floor counter, rumble, shake.
- The existing wall hiding (AR depth + camera depth) keeps hiding models behind real walls.

## Models
- **Real animated models** (Sketchfab, CC BY, credited in `public/models/CREDITS.md`), each with its own
  idle / walk / run animations:
  - Level 0 Bacteria: a tall, black, stick-thin creature (walks in fits, twitches, lunges out of a yellow flash)
  - Level 1 Crawler: a pale clawed cave creature (hunches, hangs upside down from the ceiling, drops)
  - Level 3 guests: yellow partygoers with a smiley mask and a red balloon (the clown is a red one)
  - Level 4 Runner: pale and gaunt; weeps with its face in its hands, then sprints at you
  - Jumpscares put each model's real head right at the lens.
  - (The first try, a restyled mannequin, looked bad and was replaced.)
- **Built in code**: Headlights (hunched body, glowing lamps and light cones; no good model found), the Lift
  (doors, frame, floor counter), pay machines, ticket pieces, crystals.
- Kept light enough for a Samsung A53: low triangle counts, shared materials, simpler versions far away,
  every shader built while loading (no mid-game freezes), the slowdown protection stays.

## Multiplayer
Host stays in charge. New synced state: level, ticket progress, Lift status ("2/3 IN THE LIFT"),
mic loudness per player, transition countdown. A phone that drops out rejoins on the current level.

## Build order (each step is a playable commit)
- [x] 1. Level framework + Lift + HOUSE space setting + level select
- [x] 2. AI rewrite: wall grid, senses, memory/search, teamwork, director, microphone
- [x] 3. Level 0 (Bacteria, hum pieces)
- [x] 4. Level 1 (Crawlers, dark crystals, mic)
- [x] 5. Level 2 (Headlights, pay machines, car alarm)
- [x] 6. Level 3 (Play Fun moved into the framework)
- [x] 7. Level 4 (Runner, relay tickets)
- [x] 8. Immersion: grading, fog, 3D sound, haptics, Lift sequence, contact shadows
- [x] 9. Models pass (real models), README update. Still to do: a real A53 check (only tested headless)
