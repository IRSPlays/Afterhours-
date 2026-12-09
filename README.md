# AFTERHOURS: Level Fun =)

A walk-around horror survival game for 1–4 phones. Your phone's camera is a camcorder. You walk around a real park
while the game places coins, batteries, hiding rooms and Party Guests around you using GPS and the compass.

| Lights on | Blackout | Caught |
| --- | --- | --- |
| ![coins](docs/coins.png) | ![blackout](docs/playground.png) | ![caught](docs/caught.png) |

_(Screenshots are from a test browser with a fake green camera. On a phone, the background is your real camera.)_

## Play it

The camera, GPS and compass only work over **HTTPS**, so deploy it before playing:

1. Push this folder to a GitHub repository.
2. Go to vercel.com, choose **Add New → Project**, import the repo, and deploy (no settings needed).
3. Open the Vercel URL on every phone.
   In the lobby, pick a **movement** mode:
   - **AR** (default, best): each player taps **START AR TRACKING** (Android Chrome with Google Play Services for AR),
     which uses real camera tracking, accurate to centimetres. Phones without AR tap **USE STEP TRACKING** instead.
     AR and step phones can play in the same game.
   - **STEPS**: step counter + gyroscope, for any phone. If you move too far or not far enough, set MENU → STRIDE.
   - Every phone **calibrates** at the start: stand on the same centre spot, aim the crosshair at the same landmark, tap CALIBRATE.
     Take turns. If positions drift, regroup and use MENU → RE-CALIBRATE.
   - **GPS**: big outdoor parks only (60 m+), because GPS is only accurate to ±5–10 m.
   - **JOYSTICK**: testing on a computer.

   - **LAYOUT → MAP BY WALKING** (default, for indoor play centres with tables, play structures and uneven floors):
     after calibrating, everyone walks the paths they're allowed to use while the lights stay on and nothing hunts.
     The radar shows the mapped spots. When there are enough, the host taps **DONE · OPEN THE PARK**.
     Coins, rooms, booths and the Party Guests' routes are then placed **only on spots someone walked**,
     at the height they were walked (ramps, steps, raised platforms in AR mode). Nothing spawns inside a table or a ball pit.
   - **LAYOUT → OPEN AREA**: an empty field. Things are scattered in a circle of the chosen radius.

    One person taps **HOST A GAME** and reads out the 4-letter code. Everyone else taps **JOIN A GAME**.

Multiplayer is peer-to-peer (WebRTC). The free PeerJS cloud server introduces the phones to each other, so no game server is needed.
To self-host matchmaking, run `npx peerjs --port 9000` somewhere, then set `NEXT_PUBLIC_PEER_HOST`, `NEXT_PUBLIC_PEER_PORT`,
`NEXT_PUBLIC_PEER_SECURE` before building.

To try it on a computer, run `npm install && npm run dev`, then choose PLAY ALONE → JOYSTICK (TEST).
Move with WASD, turn with the arrow keys or by dragging, and press F for the flashlight.

## How it works

| Piece | File |
| --- | --- |
| Game rules: phases, monsters, pickups, rooms, tickets (host only) | `lib/sim.ts` |
| Random park layout: coin trails, rooms, booths | `lib/world.ts` |
| Peer-to-peer networking | `lib/net.ts`, `lib/session.ts` |
| Camera, torch, GPS, compass | `lib/sensors.ts` |
| "Fake AR": drawing things over the camera by bearing and distance | `lib/render.ts` |
| Synthesised audio: hum, music box, heartbeat, stingers | `lib/audio.ts` |
| Screens | `components/` |

Tuning values (battery length, monster speed, catch range…) are in `lib/config.ts`.

## Safety

Play in daylight or a well-lit park with no roads inside the play circle. Walk, don't run.
