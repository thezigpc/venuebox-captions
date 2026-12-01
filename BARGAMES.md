# Bar Games integration: Captions (app)

**Level 2, `kind: "app"`, SDK 0.27.0 (0.28.0 when it ships), game kit 0.10.6.** No rooms or
commands; `x-captions-on` / `x-captions-off` events, which never carry text.

## Manifest
`bargames.json`: id `captions`, port 3014, routes player `/` (phones, when staff allow it),
table `/tv` (a TV given over to captions), host `/host` (Start/Stop, input, TVs, words),
admin `/admin` (the same plus settings), `routing.basePath`, `network.internet: false` (the
model is in the image), 1g, 3 CPUs. `npx bargames validate .` passes with the expected
"image not pinned by digest" warning.

## Platform APIs (SDK 0.28.0 / box 0.40.0, agreed with GameBroker 2026-12-01)
| Need | API | In the app |
|---|---|---|
| Microphone | `"audio": { "listen": true }`, `bg.audio.inputs()`, `bg.audio.listen({ input?, sampleRate: 16000, channels: 1, format: "s16le" })` → `{ id, input, stream, stop(), ended }` | `server/src/audio/box.ts` |
| Caption bar on TVs | `"captions": { "show": true }`, `bg.captions.show({ text, final, tvs? })` → `{ shown, skipped }`, `bg.captions.clear(tvs?)` | `server/src/captions/box.ts` |
| Games place captions | `"captions": { "place": true }`, client `watchCaptions(cb)` | Bingo's side; we declare `place` for our own /tv |

Until 0.28.0 is vendored both are feature-detected: on today's boxes Start says "needs box
0.40.0", and staff are told to put the app's TV page on a TV. Tests use a fake box with the
agreed shapes (`server/test/fakes.ts`).

## Events
| Event | Data |
|---|---|
| `x-captions-on` | none |
| `x-captions-off` | none |

On box 0.40.0+ (where `bg.captions` exists) the app sends neither: core emits the standard
`captions_on` / `captions_off` itself, also without text.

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

## End to end through the mock gateway (2026-12-01)
`server/test/tools/drive-live.ts` against the app behind `mock-box --base /captions`, with
`CAPTIONS_TEST_WAV` (the synthetic 3-minute caller), faster-whisper base.en on the dev PC:
signed in, saved the hint "Sarah, blackout", started (model load 1.2 s), and the TV socket
got 65 lines in 3 minutes: every call written as a board shows it ("Under the B-12", "O-71",
"Under the N-41"), "Congratulations. Sarah, come up to the bar", "Their drinks are on the
house". Median delay 1.08 s. Two fixes came out of it (one greedy decoding pass; repeats cut
back), see docs/BENCHMARK.md.
