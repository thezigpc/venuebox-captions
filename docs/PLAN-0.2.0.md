# Plan: 0.2.0, the box's Captions switch (SDK 0.31.0 / box 0.49.0)

Status: **planned, not started.** Build only after GameBroker says `bargames-sdk-0.31.0.tgz`
is published. Build on a branch (`switch-0.2.0`); no push, no release. Release waits for the
user's word in the planning session. Open questions to GameBroker are at the end; their
answers may change steps 2 and 5.

## Why

At the venue, staff turned Captions on in the box (TVs & Devices) and nothing happened:
that switch only allowed captions box-wide. From box 0.49.0 the switch sends the app a
command. The same night, a Bluetooth headset's voice channel failed to open three times in a
row; trying again right after a failure makes it worse.

## The contract (fixed by GameBroker)

- Manifest: `"captions": { "show": true, "place": true, "switch": true }`. `"commands"`
  stays `[]`; sdk level stays 2.
- The box POSTs `/__bargames/command` `{ command: "captions_switch", args: { on } }`.
  Handle it with `bg.onCommand("captions_switch", handler)`; args type `CaptionsSwitchArgs`.
- `on: true` = what the On button does (saved settings, saved input). Already on → `{ ok: true }`.
  `on: false` = Off. Already off → `{ ok: true }`.
- Answer `CommandResult { ok, message? }` **within 5 s**. Failure: `{ ok: false, message }`, one
  short sentence for staff; the box shows "Captions couldn't start: <message>".
- Sent only when staff flip the switch, never at box startup. An older box sends nothing.

## Steps

1. **Vendor SDK 0.31.0.** Put the tarball in `vendor/`, `git rm` the 0.29.2 tarball, point the
   client and server package.json files at the new one, then `npm install`. Bump every
   package.json and `bargames.json` to 0.2.0 (the image tag too). Add `"switch": true` to
   `captions` in `bargames.json`. Fix the comment in `server/src/bargames.ts`, which says
   "no commands".

2. **Handle the command** (`server/src/app.ts`, or a small `server/src/switch.ts`):
   - `on: true`:
     - `off`: start the session in the same way as `POST /api/admin/start`, without `replace`
       (the switch never takes an input from another app). Race the start against a
       **4 s** timer:
       - it finishes `on` → `{ ok: true }`;
       - it fails → `{ ok: false, message: session.problem }`;
       - the timer wins → `{ ok: true }`; the start carries on and the staff page shows how it
         goes.
     - Already `on` or `starting` → `{ ok: true }`.
   - `on: false`:
     - `on` → `await session.stop()`, then `{ ok: true }`.
     - `starting` → mark it to stop as soon as the start finishes, then `{ ok: true }`.
     - `off` → `{ ok: true }`.
   - A message ending in a full stop reads badly after "Captions couldn't start: ". Keep
     `session.problem` as it is; the box adds its own prefix.
   - Log the command and the outcome as state only ("switch on → ok"), never caption text.

3. **Stop during a start** (`server/src/session.ts`). Today `stop()` during `starting` runs
   alongside `start()`. Add `private stopWanted = false`:
   - `stop()` while starting sets it and returns.
   - `start()` checks it after `open()` and after `tr.start()`. If set, it tears down what it
     opened and ends `off` with no problem.
   - This also fixes the Off button pressed during a slow start.

4. **The Bluetooth no-audio cool-down** (`session.ts`):
   - In `pump`, note whether any chunk arrived (`gotAudio`).
   - When `input.ended` fires with reason `disconnected` and no audio came, set
     `coolUntil = now + 30_000`.
   - `start()` while `now < coolUntil`: set state `waiting` (new `RunState`; `HostState`
     gets `waitUntil`), wait out the rest, then carry on with the normal start. Stop or Off
     during the wait cancels it.
   - The switch command answers `{ ok: true }` at once when it lands in a wait.
   - **There is no auto-retry today, and don't add one.** A stopped session stays off until
     staff start it.
   - The end message: if the box sent `e.message`, show it **as it is**. Use our own sentence
     only when it sent nothing:
     - `disconnected` → "The microphone input went away."
     - `replaced` → "Another app took the microphone."
     - otherwise → "The microphone stopped working."

     Drop "(unplugged?)". From 0.49.0 the box says the microphone channel didn't open.

5. **Staff page** (`client/src/pages/HostPage.tsx`):
   - `waiting` shows "Waiting for the headset to be ready (Ns)…" with a Cancel button.
   - The On button stays as it is.
   - Under the status, a line saying staff can also turn captions on and off from the box's
     TVs & Devices page.

6. **Fix the wrong place names.** The box's page is **TVs & Devices → Where captions show**;
   the caption style is under its "How they look". Fix these:
   - the "No TV is set to show captions…" message in `HostPage.tsx`;
   - `BoxCaptions` 403 text: "The venue hasn't allowed Captions to show captions on the TVs
     yet (box Settings → Connected devices)";
   - `BoxInputs` 403 text: "box Settings → Connected devices → \"Apps that listen or show
     captions\"";
   - README, BARGAMES.md and CLAUDE.md, which say "Settings → Connected devices".

   Check the real label of the "apps that listen" setting in
   `C:\CodeProjects\GameBroker\apps\admin\src\pages\Devices.tsx`. Read it only; don't edit it.

7. **Tests** (`server/test/captions.test.ts`; the fake in `fakes.ts` gains `command(name, args)`
   if the SDK's mock doesn't route it):
   - The switch turns captions on; on while on → ok, nothing restarts; off → off; off while off → ok.
   - The switch with no input or with the venue not allowing it → `ok: false` with the sentence.
   - The switch doesn't take a busy input: `ok: false`, `takeOver` stays as staff see it.
   - A slow start (fake transcriber holds 6 s) → `ok: true` within 5 s, and it ends `on`.
   - Off during a start → ends `off`, the input is closed, no caption is shown.
   - A listen that ends `disconnected` with no audio → a start within 30 s waits (fake clock),
     then opens; Stop during the wait cancels it; ending after audio has no wait.
   - The end message is the box's own when it gives one.
   - Still true: nothing in `DATA_DIR` but `settings.json` and `admin.json`, and no caption text
     in the log.

8. **Check on the mock box** (0.31.0 `mock-box`; the ports and own-PID rules are in
   CLAUDE.md):
   - Send the command through the gateway the way the box does (see the SDK's integration
     README for the dev route) with `CAPTIONS_TEST_WAV`.
   - End a listen with `POST /__bargames/dev/listen/end?reason=disconnected`, both before any
     audio and after some.
   - Run `npx bargames validate`, `npm test` and `npm run test:py`.

9. **Docs**: CLAUDE.md (platform section: SDK 0.31.0 / box 0.49.0, the switch, the cool-down),
   BARGAMES.md, README. Leave the release itself to the planning session.

## Open questions sent to GameBroker (2026-12-03)

1. The switch goes stale when the app turns itself off (auto-off, mic gone, model crash, the
   Off button). We asked whether core can show the real state from the listen and caption
   state it already tracks, rather than adding an API.
2. A failure after the 5 s answer only shows in the app. It depends on question 1.
3. Off during a start: we answer ok and stop when the start finishes.
4. Where a scene step's `ok: false` shows to staff.
5. Whether 30 s is right, and whether to wait or refuse.
