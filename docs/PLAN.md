# AFTERHOURS: The Lift (makeover plan)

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
