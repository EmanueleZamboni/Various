# Scrolliamo

**Co-op doomscrolling.** Scroll reels together. One person shares their phone screen, the other watches live, and you
react, keep a streak and collect trophies. Works with Instagram, TikTok, YouTube or any other app,
because it shares the whole screen.

- **Together** (same room): screen only.
- **Apart** (remote): screen + both faces and voices in small bubbles on top.
- **Your turn**: swap who is scrolling with one tap.

No accounts, no servers to pay for, no ads.

## Who can do what

| Device | Watch, react, talk | Share the screen |
| --- | --- | --- |
| Android app | yes | yes |
| Computer browser (Chrome, Edge, Firefox) | yes | yes |
| iPhone / iPad (Safari, by link) | yes | no |
| Android browser (by link) | yes | no (the page offers the app) |

iPhone screen sharing needs a native iOS app with a broadcast extension and a paid Apple developer
account. It is not built.

## How it works

```
 phone A  ──── encrypted "hello" messages ────  free public MQTT relays  ──── phone B
    │                                                                          │
    └────────────── direct peer to peer WebRTC (video, voice, data) ───────────┘
```

- **One web app** (`src/`, Vite + React + TypeScript). It runs in any browser and is also bundled
  inside the Android app with Capacitor.
- **Finding each other**: both phones derive a topic and an AES key from the room code (or from the
  secret they agreed on when they became friends) and exchange tiny encrypted messages over free
  public MQTT relays (`src/lib/bus.ts`, `src/lib/crypto.ts`). The relays only ever see ciphertext.
- **Media**: direct WebRTC between the two devices, using free public STUN servers. There is no
  TURN relay, so two devices behind very strict networks may fail to connect.
- **Screen capture on Android**: native code (`android/app/src/main/java/app/scrolliamo/`):
  MediaProjection + a foreground service + libwebrtc. It keeps running while you are in Instagram.
  In Apart mode the app shrinks to a floating window that shows your friend.
- **Identity**: a random id, a name and an emoji stored on the device. Nothing to sign up for.
  An invite link or QR code drops a newcomer straight into the room with a random name they can change later.
- **Ending a call**: one tap on the red End button, always on screen. While sharing from the Android app,
  the notification is an "ongoing call" (status bar mark, red hang-up) and the floating window has a hang-up too.
- **Friends, streaks, stats, trophies**: stored on each phone and merged when two friends connect
  (`src/lib/game.ts`, `src/lib/store.ts`).

## Project layout

```
src/lib/session.ts     the engine: rooms, peer connection, sharing, turns, stats
src/lib/screen.ts      screen publisher (native or browser) and viewer
src/lib/bus.ts         encrypted messaging over public relays
src/lib/presence.ts    "your friend is waiting for you" on the home screen
src/screens/           Onboarding, Home, Session, Sheets
src/ui/                shared pieces, flying reactions, toasts, confetti
android/               Capacitor Android project + native screen sharing plugin
e2e/run.cjs            two simulated phones in two browsers
e2e/android.cjs        the real Android app in an emulator + a browser as the friend
```

## Build and test

```bash
npm ci
npm run dev            # web app on http://localhost:5173
npm run test:e2e       # two simulated phones, local relay (needs Playwright + Chromium)
npm run build && npx cap sync android
cd android && ./gradlew assembleRelease   # needs JDK 21 and the Android SDK
```

Every push runs `.github/workflows/scrolliamo.yml`:

1. **Web**: build, then two simulated phones go through the whole product (`e2e/run.cjs`), once on a
   local relay and once on the real public relays. Plus an iPhone check on Safari's engine
   (`e2e/safari.cjs`).
2. **Android build**: release and debug APKs.
3. **Real app in emulators** (Android 14 and Android 16, `e2e/android.cjs`): the installed app pairs
   with a browser over the public relays, shares its screen through the real system dialog, keeps
   streaming from the home screen, reconnects, does camera + mic, shrinks to the floating window,
   stops from the notification, watches the friend's screen and takes the scroll back.
4. **Publish**: only if the tests pass, the APK goes to the stable link

   https://github.com/EmanueleZamboni/Various/releases/download/scrolliamo/scrolliamo.apk

   The installed app checks that release and offers the update on its home screen.

Test screenshots are attached to each run as artifacts.

The web version for invite links is built into `../docs/scrolliamo` with `npm run build:pages` and
served by GitHub Pages (Settings, Pages, "Deploy from a branch", branch `ccr-45c35925-1lyu6f`,
folder `/docs`).

## Known limits

- iPhone can watch, react and talk, but cannot share its screen.
- If only the picture link breaks while the chat link stays up, the watcher asks for the picture
  again by itself (up to 4 times).
- No TURN relay: on some mobile networks the two devices cannot reach each other directly. The app
  says so and suggests the same Wi-Fi. A TURN server can be added in `src/lib/config.ts`
  (`ICE_SERVERS`).
- In Apart mode the reel's sound reaches your friend through your microphone (so use the speaker,
  not headphones). Capturing app audio directly is blocked by Instagram and TikTok.
- "Your turn" swaps who shares. Really controlling someone else's phone is not possible on iOS and
  needs risky accessibility permissions on Android, so it is not done.
- The reels counter is an estimate (it counts vertical swipes seen in the shared video).
- The app is signed with a key that is committed in this public repository
  (`android/app/scrolliamo-mvp.jks`). Fine for installing it yourself, must be replaced before
  publishing on a store.
- CI emulators draw only a few pictures per second, so smoothness and delay on a real phone are
  not measured by the tests.
- The public MQTT relays are free community services with no uptime promise. Three are used at
  once, so one being down does not matter.
