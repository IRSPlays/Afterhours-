# AFTERHOURS: Level Fun =)

A walk-around horror survival game for 1–4 phones. Your phone's camera is a camcorder. You walk around a real park
while the game places coins, batteries, hiding rooms and Party Guests around you using GPS and the compass.

| Lights on | Blackout | Caught |
| --- | --- | --- |
| ![coins](docs/coins.png) | ![blackout](docs/playground.png) | ![caught](docs/caught.png) |

_(Screenshots are from a test browser with a fake green camera. On a phone, the background is your real camera.)_

## The five levels (played in your house)

Map your house by walking it, then put **the Lift** on the start spot. Every level starts and ends in the Lift: get
that level's golden ticket(s) and get everyone back in it to ride up to the next one. The doors shut, the car
shakes, the floor counter rolls, and they open on the next level. The Lift is the middle of the map and you can
always get back into it to hide. Each level hands you a different device (the HUD): a yellow field unit, a diving
sonar, a car-park handset, the FunTime staff pager and a red emergency beacon.

| Level | What gets you | How to live | How you get the tickets |
| --- | --- | --- | --- |
| 0 · The Yellow Rooms | the **Bacteria** feels movement | **freeze**: hold the phone dead still while it sniffs you | follow the hum to the pieces; almond water keeps you sane |
| 1 · The Caves | **Crawlers** are blind but hear feet and voices | step softly, don't talk, move when the cave roars | lamp off to see crystals; carry them to the Lift one at a time before your **air** runs out |
| 2 · The Car Park | **Smilers** drift round loops: eyes and teeth in the dark, drawn to light | torch off; if you can see the smile it can see you, so get out of sight | 5 coins at a pay machine, then get the ticket through the **barrier** at the Lift |
| 3 · Play Fun =) | **party guests** move when nobody's looking | keep them on camera; stand still when the **music stops** | win one at a booth game, find the rest in the dark |
| 4 · Run For Your Life | the **Runner** | **don't look at it**; drop barricades behind you | follow the arrow to each ticket before its time runs out |

![The five levels' screens](docs/levels.png)

The top of the screen always says what to do next, with an arrow and a distance. The Lift is only on the HUD: a small
pair of doors that shows the way back, and how long you're still safe inside.

**Testing the levels without walking**: `npx tsx tests/arena.ts` has bots play every level on a made-up flat (careful
and careless ones), `npx tsx tests/arena.ts full 10 2` plays whole runs with two players, and `MAP=tiny` uses the smallest map.

The monster models are from Sketchfab (CC BY), credited in [`public/models/CREDITS.md`](public/models/CREDITS.md).
The plan behind all of this is [`docs/PLAN.md`](docs/PLAN.md).

## Play it

The camera, GPS and compass only work over **HTTPS**, so deploy it before playing:

1. Push this folder to a GitHub repository.
2. Go to vercel.com, choose **Add New → Project**, import the repo, and deploy (no settings needed).
3. Open the Vercel URL on every phone.
   Movement is **step tracking** (step counter + gyroscope), which works on any phone and needs no GPS:
   - In the lobby, every player sets their **height** (it sets step length) and does the **10-step test**: walk 10 steps and the
     counter should go up by about 10. If it doesn't, pick SENSITIVE (too few) or STRICT (counting while still).
   - Everyone **calibrates together**: stand on the same start spot (side by side is fine), aim the crosshair at the same
     landmark, tap CALIBRATE. Whenever you pass the start spot again, tap **⌖ AT START** to wipe out any drift.
   - After mapping, a path filter keeps each player on the paths that were walked and learns the gyro's drift,
     so positions stay within about a metre instead of drifting several metres.
   - **TEST ON A COMPUTER** (joystick) is for trying it without walking.
   - **LAYOUT → MAP BY WALKING** (default, for indoor play centres with tables, play structures and uneven floors):
     after calibrating, everyone walks the paths they're allowed to use while the lights stay on and nothing hunts.
     The tracker on your staff pager shows the mapped spots. When there are enough, the host taps **DONE · OPEN THE PARK**.
     Coins, rooms, booths and the Party Guests' routes are then placed **only on spots someone walked**,
     Nothing spawns inside a table or a ball pit.
   - **Saved maps**: every walked map is kept on the host's phone under the name you give it, with a note on the start spot
     ("front door mat, aiming at the stairs"). Each map keeps everyone's walk as trails (who walked where), and later its
     rooms, doors and tags. Under **WHICH MAP** each saved map shows a drawing (trails, start spot with its aim arrow, the
     Lift), how far was walked, the rough floor area and size, when it was last played and how often. Tap one to open it
     big, rename it, **WALK AGAIN** (the new walk replaces the paths, rooms/doors/tags stay), **SHARE FILE** (the share sheet
     on phones, a download on computers) or **BIN IT** (with UNDO). **⇩ IMPORT** reads a map file from another phone. Old
     maps from before are upgraded automatically. The other phones in the lobby see the host's picked map drawn, with
     **KEEP A COPY ON THIS PHONE**. A saved map only lines up if everyone calibrates on the same spot, aiming at the same
     landmark, as when it was walked.
   - **Monster pathfinding**: on a walked map, every walked spot is a node, and spots up to 2 m apart are linked
     (gaps in the trail up to 4 m are bridged so no area is stranded). Monsters plan the shortest route with A*, re-plan about
     once a second or when you move, and cut corners only where the straight line stays on walked ground. So they come around
     tables, ball pits and play structures, never through them. Safe rooms are holes in the graph. A hunting monster remembers you for 10 s
     after it last sensed you, so a route that leads away from you first (around a wall) doesn't make it give up.
     Monsters that stop making progress re-plan. In open areas they walk straight and swing around safe rooms. Code: `lib/nav.ts`.
   - **Hiding behind walls (occlusion)**: driven only by what the camera sees, never by step tracking (which drifts).
     - **Normal camera (HIGH graphics, phones with WebGPU)**: a depth model (Depth Anything V2 Small, about 19 MB,
       downloaded once and cached) runs on the camera picture in a background worker about 5–8 times a second. It only knows
       nearer and farther, so the game converts it to metres with the floor: from the phone's height and tilt (gyro) it knows how
       far the floor is at each pixel near the bottom of the picture, fits the model to that, and gets a distance for every wall,
       pillar or slide. The 3D layer writes that depth into its depth buffer first, so any part of a monster, coin or booth behind
       a real thing is cut off pixel by pixel. Between depth pictures the map is re-aimed with the gyro, so turning doesn't
       smear it. If the floor isn't visible enough to work out the scale, nothing is hidden (it never hides wrongly on purpose).
       Weak spots: glass, mirrors, thin poles and nets, and soft edges.
     - **AR tracking mode**: uses ARCore's measured depth instead (phones with the ARCore Depth API).
     - On by default with HIGH graphics, off with LOW (the model needs a fast phone). Toggle and status in the pause menu:
       **HIDE MONSTERS BEHIND WALLS**. Code: `lib/camdepth.ts`, `workers/depth.worker.ts` (bundled to
       `public/depth-worker.js` by `npm run worker`, run automatically before `dev` and `build`), the depth pass in `lib/world3d.ts`.
   - **LAYOUT → OPEN AREA**: an empty field. Things are scattered in a circle of the chosen radius.

    One person taps **HOST A GAME** and reads out the 4-letter code. Everyone else taps **JOIN A GAME**.

Multiplayer is peer-to-peer (WebRTC). The free PeerJS cloud server introduces the phones to each other, so no game server is needed.
To self-host matchmaking, run `npx peerjs --port 9000` somewhere, then set `NEXT_PUBLIC_PEER_HOST`, `NEXT_PUBLIC_PEER_PORT`,
`NEXT_PUBLIC_PEER_SECURE` before building.

### Playing on different internets (4G + Wi-Fi, different Wi-Fi networks)

Phones on different networks usually can't reach each other directly, so the game relays traffic through a **TURN server**.
Out of the box it uses PeerJS's free public relay (best-effort). For a reliable one, set **one** of these in
Vercel → your project → Settings → Environment Variables, then redeploy:

- **Cloudflare TURN** (Cloudflare dashboard → Realtime → TURN Server → create): `CLOUDFLARE_TURN_KEY_ID` and
  `CLOUDFLARE_TURN_KEY_API_TOKEN`.
- **Metered TURN** (metered.ca, free tier): `METERED_TURN_API_KEY` and `METERED_TURN_APP` (the `xxx` in `xxx.metered.live`).

The keys stay on the server (`app/api/ice/route.ts` hands each phone short-lived credentials).
To check the relay works, open the game with `?relay` at the end of the URL on every phone: that forces all traffic through it.

Connections heal themselves: a phone that drops out (screen off, Wi-Fi blip) reconnects on its own and keeps its player;
the host's room code re-registers if its internet hiccups. **The host's phone runs the game**: keep it on the game screen.

To try it on a computer, run `npm install && npm run dev`, then choose PLAY ALONE → TEST ON A COMPUTER.
Move with WASD, turn with the arrow keys or by dragging, and press F for the flashlight.

## How it works

| Piece | File |
| --- | --- |
| Game rules: phases, monsters, pickups, rooms, tickets (host only) | `lib/sim.ts` |
| Random park layout: coin trails, rooms, booths | `lib/world.ts` |
| Peer-to-peer networking | `lib/net.ts`, `lib/session.ts` |
| Camera, torch, compass, gyro, step detector | `lib/sensors.ts` |
| Path-matching filter for step tracking | `lib/pdr.ts` |
| 3D AR layer (three.js): real lit models over the camera — gold coins, batteries, golden tickets, STAFF ONLY doors, prize booths, dropped party poppers, with park lighting by day and your flashlight as a real spotlight (with shadows on HIGH) at night | `lib/world3d.ts` |
| The Party Pooper: a 3D monster built and animated in code (balloon head with a marker-drawn face, pinstriped party suit, party blower that unrolls when it hunts, head that snaps round to watch you), plus the 3D jumpscare and the title-screen peek | `lib/pooper.ts`, `lib/title3d.ts` |
| One camera model shared by the 2D labels and the 3D layer, so labels sit on the models | `lib/camera.ts` |
| Teammate labels, the motion tracker, particles, and the 2D fallback drawings if WebGL isn't available | `lib/render.ts` |
| Performance: GRAPHICS · HIGH / LOW and RESOLUTION · HIGH / MEDIUM / LOW / EXTRA LOW (lobby and pause menu; resolution follows graphics until picked). LOW graphics is picked automatically on 4 GB / 4-core phones. A frame-rate governor watches the whole game (phones heat up and slow down after a few minutes): when frames keep running long it lowers the 3D resolution, then runs the camera wall-hiding AI less often and pauses it, then drops the night colour grade and moving scratches, then switches to LOW (rebuilding the 3D layer and lowering the camera feed), then lowers the resolution; it never switches a setting the player picked. Every shader is built while the game loads and the set of lights never changes, so the flashlight and the jumpscare don't freeze the game. LOW: 20 fps camera, 30 fps cap, 15 fps tracker, no blend modes, filters, film effects or motion blur. Resolution sets the camera feed (720p / 540p / 360p / 240p) and the 3D and 2D layers (1× / 0.75× / 0.55× / 0.4×). The staff pager scales its buttons, tracker and text to fit narrow phones. HIGH adds motion blur when you turn fast and during the jumpscare, and lowers the 3D resolution by itself (down to 0.65×) when frames run long. In both modes the camera stays off in the lobby, silent music loops are paused, and sounds load one at a time | `lib/perf.ts`, `lib/sensors.ts`, `lib/audio.ts`, `app/globals.css` |
| In-game UI: a beaten-up staff pager (amber tracker screen, tokens/tickets/wristbands/light, LIGHT · POPPER · MENU buttons), a PA receipt strip, and a staff-handbook clipboard as the pause menu; the title screen uses the same pager, and the lobby, calibration, how-to and end screens are staff paperwork with the same worn buttons and amber screens. No text floats over the 3D items or the monsters | `components/Play.tsx`, `components/Title.tsx`, `app/globals.css` |
| Sound: real CC0 recordings (music, ambience, effects) mixed with WebAudio, plus menu ambience (room tone, wind, a distant slowed-down ride, rare sounds) and UI sounds (typewriter, REC beep, VHS tape, paper) | `lib/audio.ts`, `public/sfx/` ([credits](public/sfx/CREDITS.md)) |
| Look: CC0 textures (stained wallpaper, carpet, paper memos), camcorder overlay (film scratches, lens smudge, scanlines, colour fringing that grows as a Party Pooper gets close, tracking glitches) | `app/globals.css`, `public/tex/` ([credits](public/tex/CREDITS.md)) |
| Party popper art (Twemoji, CC-BY 4.0) | `public/art/` ([credits](public/art/CREDITS.md)) |
| What to do now: goal line, gauges, big prompts, rules cards, gadgets, booth games, the Lift | `components/GameHud.tsx` |
| Screens | `components/` |

Tuning values (battery length, monster speed, catch range…) are in `lib/config.ts`.

## Safety

Play in daylight or a well-lit park with no roads inside the play circle. Walk, don't run.

## Home screen and offline

- **Install**: on Android Chrome the title screen shows **ADD TO HOME SCREEN**; on iPhone, tap Share → Add to Home Screen.
  It then opens full screen like an app (`app/manifest.ts`, icons in `public/`).
- **Offline**: a service worker (`public/sw.js`, generated by `scripts/build-worker.mjs` from `scripts/sw.template.js` before every
  `dev` / `build`) keeps the page, scripts, fonts, sounds and textures on the phone. After one visit online the title shows
  **✓ SAVED FOR OFFLINE**, and the game then opens and **PLAY ALONE** works with no internet. The camera depth model
  is kept too once it has been downloaded (play one game on HIGH online first). Hosting and joining still need internet
  (PeerJS matchmaking); a phone's hotspot with mobile data is enough. Each build gets a new version, so phones pick up updates
  the next time they're online.

## Camera choice

In the lobby (STEP 1, after START RECORDING) pick **which back camera** to film with. Tapping one shows a 6-second preview. Then
say whether it's **WIDE / NORMAL / TELEPHOTO**. The first time, the game picks the phone's main camera ("camera2 0" on Android),
because some phones open the ultra-wide by default. The lens type sets the field of view the 3D models are drawn with
(about 104° / 68° / 30° across the long side), so they stay the right size and don't slide when you turn. Both are remembered per phone.
