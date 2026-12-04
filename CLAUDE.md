# Venuebox Captions: project notes

An **app** for the Bar Games box ("Venuebox"): while the host talks into a microphone (the
bingo caller, trivia host, KJ), the venue's TVs show what she says as live captions, a second
or two behind her voice. A small speech model runs **on the box, offline**. Repo:
https://github.com/thezigpc/venuebox-captions, image `ghcr.io/thezigpc/venuebox-captions`.
The brief is BRIEF.md; the step 1 benchmark is in `bench/` (results: `docs/BENCHMARK.md`).

## Design rules (decided)
- **The box owns the microphone.** Audio comes from `bg.audio.listen` (SDK 0.28.0, box
  0.40.0): the venue sets up inputs under Settings → Connected devices and approves the app.
  Never open sound devices, ask for host access, or build capture into the app. The only
  other input is `CAPTIONS_TEST_WAV` (development: loops a WAV as if it were the mic).
- **The box draws the caption bar on its TVs** (`bg.captions.show/clear`, same SDK). The app's
  own `/tv` page is for a TV given over to captions and for standalone use. Games that place
  captions themselves (Bingo) use the SDK's `watchCaptions` with `"captions": { "place": true }`.
- **The transcriber is a separate part: audio in → text out** (`transcriber/worker.py`,
  framed PCM on stdin, JSON lines on stdout). The app spawns it on Start and ends it on Stop,
  so the model uses CPU only while captions are on. The same part can run on a child box at
  the PA later (it would pair as a Venuebox client of kind "captioner"; not v1).
- **Privacy, as defaults:** captions are shown and **never stored or logged**, no audio is
  kept, it listens only while staff have it on (and turns itself off after 4 h by default),
  and swearing is masked unless the venue's content level is "adult" (not set counts as
  family). The worker's stderr carries state only. `DATA_DIR` holds `settings.json` and the
  kit's `admin.json`, nothing else (a test checks this).
- **Never commit recordings** (`*.wav` etc. are gitignored; the repo is public), addresses,
  or logins. Test audio is synthetic (Windows TTS) until the host OKs a recording.

## Code map (0.2.0, 2026-12-04)
- `shared/src/text.ts`: `styleCaption` = filler drop ("Thank you." on silence) →
  `formatBingoCalls` ("Under the B, twelve" → "Under the B-12"; the number decides the
  column, so a misheard "D12" → "B-12"; a letter only counts right before the number, and
  sound-alikes/"be"/"oh" only after "under the" or written onto the number) → `applyWords`
  (the hint's spelling) → `maskSwears`. `modelPrompt` (bingo prompt + hint words: this is
  what gets the calls right, see the benchmark), `lastLines` (rolling 2-line display).
- `transcriber/worker.py`: energy endpointer with an adaptive floor (speech > floor + 10 dB;
  300 ms pre-roll; ends after `endpointMs` of quiet, default 500; long speech cut at 10 s),
  partials every 0.8 s while she talks (skipped when the model is busy), finals with
  `delayMs` (speech end → text). Silero VAD (bundled with faster-whisper) checks a line has
  speech before Whisper sees it. Engines: `faster-whisper` (int8, CPU), `echo` (tests).
- `server/src/session.ts`: Start/Stop, auto-off, input end reasons → stop with the box's own
  end message (ours only when it sent none), styled captions to every sink, median delay of
  the last 20 lines. States off / waiting / starting / on / stopping; the latest request wins
  (Off during a start ends it "off"; On during a stop starts again). **Cool-down:** a listen
  that ends "disconnected" before any audio (a Bluetooth voice channel that didn't open) makes
  the next start wait out 30 s ("waiting", `waitUntil`); there is no auto-retry.
- `server/src/switch.ts`: the box's Captions switch (`captions_switch { on }`): On = the On
  button (never `replace`), Off = Off; answers within 3 s (the box gives up at 4 s), a start
  that fails in time → `{ ok: false, message }`.
- `server/src/audio/`: `BoxInputs` (`bg.audio.listen`; 409 → staff may take the input over
  with `replace: true`), `FileInputs`.
- `server/src/captions/`: `BoxCaptions` (`bg.captions`; ≤5 partials/s, finals
  always; no `tvs`: the box decides; keeps the box's `note` and reads `target()` for staff), `PageCaptions` (socket.io `/live`: rooms `tvs` and `phones`; phones only when
  staff allow it).
- `server/src/app.ts`: `/api/config`, `/api/admin/{host,start,stop,settings}` (kit
  `adminRouter`, box staff trusted), socket.io `/staff` (level meter, staff only).
- Client: `TvPage` (/tv, `tableMode`), `GuestPage` (/, phones), `HostPage` (/host; /admin adds
  settings).

## Platform
- `bargames.json`: id `captions`, port 3014, `kind: app`, level 2, no events (core emits
  `captions_on` / `captions_off`, no text), `"audio": { "listen": true }`,
  `"captions": { "show": true, "place": true, "switch": true }` (place: our /tv calls `watchCaptions` so the
  box doesn't draw its bar over it), routes player `/`, table `/tv`, host `/host`, admin
  `/admin`, `basePath`, `network.internet: false` (the model is in the image), 1g, 3 CPUs.
- **SDK 0.31.0 / box 0.49.0** (bg-box runs 0.49.0). **The Captions switch** (box TVs & Devices
  page, its Quick tools, a scene step) is the venue's box-wide allow and, with
  `captions.switch` in the manifest, sends us `captions_switch` (on a change, and `on: true`
  again from the Start button on its card when we aren't listening; never at box startup). The
  card shows "Captions isn't listening." plus our last listen's end message.
  `target().available` false (switch off, no mic, not allowed): the staff page warns.
  **The box decides which TVs get
  captions**: the venue's "Where captions show" (Settings → Connected devices, or a scene
  step) plus TVs showing a room whose host turned captions on. The app has no TV picker; with
  no caption TVs `show()` answers `{ shown: [], note }` and staff see the note.
  `bg.captions.target()` (works with `show` alone; don't declare `follow`) gives the TVs with
  `names` (`bg.tvs()` is for media apps and returns [] for us) and the venue's `style`
  (`caps`, `size`). The app reads it with the staff poll and every 15 s, and applies it to its
  own /tv page and the staff preview (`captionScale`: small 0.75×, large 1.4×; `.caps`). The bar keeps 2
  lines and fades 8 s after the last update; one app captions at a time (409); listen errors
  are `AudioError` 403 / 404 / 409 / 503; `listen({ replace: true })` takes an input from
  another app (typed since SDK 0.28.1, vendored 2026-12-01).
  Box admin places: Settings → Connected devices has "Where captions show", "How they look"
  (ALL CAPS, size) and "Apps that listen or show captions" (two checkboxes: the venue allows
  the app); TVs & Devices has the Captions switch and each TV's "Captions on this TV". Test with `mock-box --mic-file <wav>`;
  `POST /__bargames/dev/listen/end?reason=disconnected` on the gateway ends the listen.
- First install on bg-box waits for the user's OK (GameBroker does the install; send it the
  repo URL).
- Vendored: `vendor/bargames-sdk-0.31.0.tgz` (GameBroker/integration), `vendor/bargames-gamekit-0.10.6.tgz`.
  When changing them: update both package.json files and run `npm install` (lockfile).
- **Mock box on this PC:** other sessions run mock boxes too. Check ports are free first
  (`netstat -ano | grep LISTEN`); stop only our own processes, by the PID on our port.
  `MSYS_NO_PATHCONV=1 npx bargames mock-box . --base /captions --port 7480 --core-port 7499`,
  then the app with `BG_CORE_URL=http://127.0.0.1:7499 BG_GAME_TOKEN=dev-token BG_BASE_PATH=/captions`
  (and `CAPTIONS_TEST_WAV`, `CAPTIONS_ENGINE=echo` or a local faster-whisper venv in
  `CAPTIONS_PYTHON`).
- **bg-box** (the dev box) is at the venue: no TV tests there without the user's OK. The
  benchmark ran there in a throwaway container capped at 3 CPUs (2026-12-01).
- Don't edit `C:\CodeProjects\GameBroker` or other modules; platform needs go to the
  GameBroker session (ListAgents) as "SDK requests".

## Conventions
npm workspaces (`shared`, `server`, `client`), TypeScript, Express 4, React 18 + Vite 5,
socket.io 4, Node 22, `node:test` via tsx (`npm test`); Python 3 for the worker
(`npm run test:py`, stdlib unittest with the echo engine). Commit when it makes sense; push
and publish when the user or the box session asks.

## Not yet verified against the real thing
- The box's microphone and caption APIs on the real box: tested against the SDK 0.28.0 mock box
  and a fake in `server/test/fakes.ts`. bg-box has only the onboard "HDA Intel PCH" input
  until the USB card is bought.
- A real voice: the benchmark and demos use synthetic TTS. Needs a 2-3 minute recording of
  the host calling bingo, from the mixer, with her OK (never committed).
- The Docker image builds only in GitHub Actions (no Docker on the dev PC); its smoke test
  loads the model read-only with no network.
