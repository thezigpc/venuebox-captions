# Venuebox Captions

Live captions of the host's microphone on a venue's TVs. When the bingo caller, trivia host
or KJ talks into the mic, the TVs show what she says a second or two later, so guests who
can't hear her over the room can follow along.

An app for the Bar Games box (Venuebox). The speech model (OpenAI's Whisper `base.en`, run
with [faster-whisper](https://github.com/SYSTRAN/faster-whisper)) runs **on the box, offline**:
no cloud service, no per-minute cost, and no audio leaves the venue.

## What staff get

- **Start / Stop**, on its own staff page or with the Captions switch on the box's TVs &
  Devices page (box 0.49.0). It listens, and uses CPU, only while it's on, and turns itself off
  after 4 hours (adjustable).
- **Which input** (the mixer's spare output into a USB sound card is best). The venue picks
  **which TVs** on the box.
- **Words to get right:** names and words ("Sarah, Kava Kai, blackout"). Bingo mode writes
  calls the way a board shows them ("Under the B-12") and fixes a misheard letter from the
  number.
- A live preview, a level meter, and how far behind her voice the captions are.
- Optionally, guests can follow along on their phones.

## Privacy

- Captions are shown and **never stored or logged**.
- No audio is kept.
- Swear words are masked unless the venue's content setting is "adult".

The app writes only its settings. The speech model can make mistakes; treat captions as
help, not a record.

## Needs

A Venuebox with box 0.40.0 or later: the box owns the microphone input and draws the caption
bar over whatever the TVs show. The venue allows Captions under Settings → Connected devices →
"Apps that listen or show captions" (two checkboxes: hear the microphone, show captions on the
TVs).

## Development

```bash
npm install
npm test               # shared + server tests (echo transcriber, no model)
npm run test:py        # the transcriber worker (python 3, stdlib only)
npm run build
```

Try it end to end without a box microphone: set `CAPTIONS_TEST_WAV` to a 16 kHz mono WAV
(it loops as if it were the mic) and `CAPTIONS_PYTHON` to a Python with
`faster-whisper` installed, or `CAPTIONS_ENGINE=echo` for no model at all. See CLAUDE.md
for the mock box. **Never commit recordings.**

Benchmark of the candidate models: [docs/BENCHMARK.md](docs/BENCHMARK.md).

## Licences

Whisper's weights are MIT (OpenAI), and
faster-whisper and CTranslate2 are MIT.
