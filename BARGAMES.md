# Bar Games integration: Captions (app)

**Level 2, `kind: "app"`, SDK 0.31.0 (box 0.49.0), game kit 0.10.6.** No rooms or events of
our own: the box sends `captions_on` / `captions_off` itself, without text. The one command it
handles is the box's `captions_switch` (declared by `captions.switch`, not in `commands`).

## Manifest
`bargames.json`: id `captions`, port 3014, routes player `/` (phones, when staff allow it),
table `/tv` (a TV given over to captions), host `/host` (Start/Stop, input, TVs, words),
admin `/admin` (the same plus settings), `routing.basePath`, `"audio": { "listen": true }`,
`"captions": { "show": true, "place": true, "switch": true }`, `network.internet: false` (the model is in the
image), 1g, 3 CPUs. `npx bargames validate .` passes with the expected "image not pinned by
digest" warning.

## The venue allows it
Settings → Connected devices → "Apps that listen or show captions": two checkboxes for
Captions, "Hear the microphone" and "Show captions on the TVs". Until they're ticked, Start
says which one is missing (listen 403) and staff see "hasn't allowed … show captions" next to
the TVs (show 403). The microphone input itself (a USB sound card from the mixer) is plugged in
and named on the same page.

## The box's Captions switch (box 0.49.0)
When staff flip the box's Captions switch (TVs & Devices), or press Start on its card, the box
sends `captions_switch { on }` (`server/src/switch.ts`).
- On is the staff On button with the saved settings, and never takes an input from another app.
  Already on or starting: `ok`.
- Off is Off. Pressed during a start, the start ends "off" as soon as it can.
- The box gives up after 4 s, so we answer within 3 s and let a slow start carry on. A start
  that fails in time answers `{ ok: false, message }` (our problem sentence without its full
  stop).
- If the box says a microphone went away before sending any audio (a Bluetooth headset whose
  voice channel didn't open), the next start waits out 30 s first. The switch answers `ok` at
  once; the staff page counts down and has a Cancel button. There is no automatic retry.
- When the box ends the microphone, staff see its message as it comes.
- `target().available: false` (switch off at the box, no mic, not allowed): the staff page
  warns that the box isn't showing captions on the TVs.

## Platform APIs (SDK 0.28.0; 0.28.1 types `replace`)
| Need | API | In the app |
|---|---|---|
| Microphone | `bg.audio.inputs()`, `bg.audio.listen({ input?, sampleRate: 16000, channels: 1, format: "s16le", replace? })` → `{ id, input, stream, stop(), ended }` | `server/src/audio/box.ts` |
| Caption bar on TVs | `bg.captions.show({ text, final })` → `{ shown, skipped, note? }`, `bg.captions.clear()`, `bg.captions.target()` → `{ tvs, names, following?, active, available?, style }` | `server/src/captions/box.ts` |
| Our own /tv page | `watchCaptions(() => {})` (manifest `captions.place`): the box leaves its bar off that page | `client/src/pages/TvPage.tsx` |

**Which TVs (box 0.42.0):** the box decides: the TVs the venue switched on (Settings →
Connected devices → "Where captions show", or a scene step) plus TVs showing a room whose host
turned captions on. The app sends no `tvs` and has no TV picker; the staff page lists the TVs
from `target()` (with its `names`) and shows the box's `note` when no TV is set. The venue's
caption style (`target().style`: `caps`, `size`) is drawn by the box on its bar; the app applies
it to its own /tv page and the staff preview too (ALL CAPS; small 0.75×, large 1.4×), read every
15 s and with the staff status poll.

Errors are `AudioError` with `.status`, each shown to staff in plain words:
- listen 403 (not allowed), 404 (input gone), 409 (another app holds the input: staff get a
  "Use it anyway" button, which starts again with `replace: true`), 503 (sound service down);
- show 403 (not allowed), 409 (another app is captioning), shown under "skipped TVs".

`ended` reasons: `disconnected` and `error` stop captions with the box's message, `replaced`
says another app took the microphone.

## `npx bargames check` (SDK 0.27.0 mock box, `--base /captions`, 2026-12-01)
```
captions@0.1.0 · level 2 · http://127.0.0.1:3014
✓ health /health → 200
✓ /__bargames/venue.json returns the box's branding ("Captions (mock)")
✓ /__bargames/theme.css served
✓ phone page (routes.player) / → 200
✓ TV view (routes.table) /tv → 200
all checks passed
```

## SDK 0.28.0 mock box with `--mic-file` (2026-12-01, 0.1.1)
`mock-box --base /captions --mic-file caller.wav` (the synthetic caller), faster-whisper
base.en on the dev PC, driven by `server/test/tools/drive-live.ts` for 45 s: the box printed
`captions_on (sent by the box)`, every line went to `bg.captions.show` → fake-bar, fake-patio
("Under the B-12.", "O-71.", "Under the I-19." …), then `listen … ended: stopped` and
`captions_off`. Median delay 0.99 s. `POST /__bargames/dev/listen/end?reason=disconnected`
stopped captions with "The microphone input went away (unplugged?). The input was unplugged
(mock)." The data dir held only `settings.json`; the app log had no caption text.

## End to end through the mock gateway (2026-12-01)
`server/test/tools/drive-live.ts` against the app behind `mock-box --base /captions`, with
`CAPTIONS_TEST_WAV` (the synthetic 3-minute caller), faster-whisper base.en on the dev PC:
signed in, saved the hint "Sarah, blackout", started (model load 1.2 s), and the TV socket
got 65 lines in 3 minutes: every call written as a board shows it ("Under the B-12", "O-71",
"Under the N-41"), "Congratulations. Sarah, come up to the bar", "Their drinks are on the
house". Median delay 1.08 s. Two fixes came out of it (one greedy decoding pass; repeats cut
back), see docs/BENCHMARK.md.
