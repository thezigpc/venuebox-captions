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

## Code map (0.1.0, built 2026-12-01)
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
- `server/src/session.ts`: Start/Stop, auto-off, input end reasons → stop with a plain-words
  problem, styled captions to every sink, median delay of the last 20 lines.
- `server/src/audio/`: `BoxInputs` (feature-detects `bg.audio.listen`), `FileInputs`.
- `server/src/captions/`: `BoxCaptions` (feature-detects `bg.captions`; ≤5 partials/s, finals
  always), `PageCaptions` (socket.io `/live`: rooms `tvs` and `phones`; phones only when
  staff allow it).
- `server/src/app.ts`: `/api/config`, `/api/admin/{host,start,stop,settings}` (kit
  `adminRouter`, box staff trusted), socket.io `/staff` (level meter, staff only).
- Client: `TvPage` (/tv, `tableMode`), `GuestPage` (/, phones), `HostPage` (/host; /admin adds
  settings).

## Platform
- `bargames.json`: id `captions`, port 3014, `kind: app`, level 2, events `x-captions-on` /
  `x-captions-off` (no text, ever), routes player `/`, table `/tv`, host `/host`, admin
  `/admin`, `basePath`, `network.internet: false` (the model is in the image), 1g, 3 CPUs.
- **When SDK 0.28.0 lands** (GameBroker agreed 2026-12-01; box 0.40.0): vendor it, add
  `"audio": { "listen": true }` and `"captions": { "show": true, "place": true }` (place:
  so the box doesn't draw its bar over our own /tv page), drop the feature-detect casts in
  `audio/box.ts` and `captions/box.ts` for the SDK's types, and drop `x-captions-on/off`
  from the manifest: core emits the standard `captions_on` / `captions_off` itself (first
  show after idle; clear, listen end or 60 s without a show), so the app already skips its
  own events whenever `bg.captions` exists. Test with `mock-box --mic-file <wav>`.
  GameBroker confirmed (2026-12-01): an app may declare both `show` and `place`; the bar
  keeps 2 lines and fades 8 s after the last update; `inputs()` answers before the venue
  approves listen; listen errors carry `.status` 403 / 404 / 409 (input busy) / 503
  (broker unreachable), all mapped in `audio/box.ts`.
- Vendored: `vendor/bargames-sdk-0.27.0.tgz` (GameBroker/integration), `vendor/bargames-gamekit-0.10.6.tgz`.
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
- The box's microphone and caption APIs (box 0.40.0 isn't built yet): tested against a fake
  box in `server/test/fakes.ts` with the shapes GameBroker agreed.
- A real voice: the benchmark and demos use synthetic TTS. Needs a 2-3 minute recording of
  the host calling bingo, from the mixer, with her OK (never committed).
- The Docker image builds only in GitHub Actions (no Docker on the dev PC); its smoke test
  loads the model read-only with no network.
