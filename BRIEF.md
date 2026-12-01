# Live captions for the Bar Games box: brief

Status: **pencilled in (2026-12-01).** The user is buying the hardware first; nothing is built yet.
Open this folder in VS Code and start with step 1 below.

**You are building an app module** for the Bar Games box. The platform is in
`C:\CodeProjects\GameBroker` (public repo thezigpc/venueplay).

**What it does.** When a host talks into a microphone (the bingo caller, trivia host, karaoke
MC), the venue's TVs show what she says as live captions, a second or two behind her voice. It
helps guests who can't hear her over the room.

**Why an AI speech model.** A small on-box model (Whisper-family, Moonshine, or similar) turns
speech into sentences, so it picks "their / there / they're" from context. It runs **on the
box, offline**: no cloud service, no per-minute cost, and no audio leaves the venue.

## The design (agreed in outline with the user)

1. **The audio comes in through the box, not the app.** The box already owns sound output
   (broker, `apps/broker/src/audio/`, Settings → Connected devices); microphone **input**
   belongs beside it. Ways in, best first:
   - **The mixer/PA's spare output** → a small USB audio adapter on the box (cleanest signal,
     nothing changes for the host).
   - **A phone or tablet near the host:** a staff page sends its mic audio to the box over the LAN
     (no cables; picks up more room noise).
   - **A USB mic or wireless receiver** plugged into the box.
   The box picks the input and hands the app a stream. This is a **platform need**: ask the
   GameBroker session for it (an SDK request); don't build capture into the app.
2. **This app transcribes.** It's a container with the model. Staff get Start / Stop, choose
   which TVs show captions, and set a vocabulary hint (bingo calls "B-12", "O-71", "blackout",
   names). It runs, and uses CPU, only while it's on.
3. **Captions on the TVs:** a caption bar over the bottom of whatever the TVs show, like the
   box's announcement banner. Games can also take the caption text and place it themselves:
   Bingo should, so captions never cover the board. How captions reach pages is another
   platform request.
4. **Privacy, as defaults:**
   - Captions are shown and **never stored or logged**. No transcripts on disk and no audio
     saved, apart from the step 1 test recording, used with the host's OK.
   - It runs only while staff have switched it on.
   - The venue's family content setting masks swear words.
5. **Later, not v1:** live translation (her English shown in Spanish), which needs a bigger model.

## Step 1: a test before building (do this first)

Measure on **bg-box** (i5-8500T, 6 cores; also casts TVs with Quick Sync) in a throwaway
container. Use a 2–3 minute recording of the host calling bingo, ideally from the mixer and
with her OK, or sample audio until the user has one.
- Candidates:
  - faster-whisper (base.en, small.en, int8),
  - whisper.cpp,
  - Moonshine (tiny/base).
  - Optional: the Quadro P620 (CUDA) on bg-box, or OpenVINO on the newer 11th-gen Intel box.
- For each candidate, measure:
  - delay from speech to text,
  - CPU load while the box is also casting,
  - words wrong, and bingo calls wrong (those must be right).
- Report the numbers to the user, with real captions of her voice, before building.

## Hardware notes (from the user)

- Mic capture: a USB audio adapter with a line input, or a USB mic or receiver. To be bought.
- The candidate main box is a newer Intel tiny PC with **no PCIe slot** (so no Quadro). Plan for
  CPU, or Intel iGPU via OpenVINO, transcription; don't assume CUDA.

## Getting the audio, and where to transcribe (discussed 2026-12-01)

- **Delay budget:** the model dominates (~1–2.5 s). The link adds little:
  - analog RF ~0 ms
  - digital 2.4 GHz kit ~5–20 ms
  - Bluetooth ~100–250 ms
  - USB card ~10 ms
  - network/TV ~0.1 s

  Pick the link for reliability and a clean signal, not speed.
- **From the PA:** an aux send with only the mic channels up, **pre-fader** (no music; the PA
  volume doesn't change what the model hears). A direct out from her mic channel also works.
- **Link, preferred first:**
  1. a digital 2.4 GHz line-level wireless kit;
  2. analog RF (works; hiss and interference cost accuracy);
  3. Bluetooth (dropouts and pairing).

  It goes into a USB audio card on the box.
- **A child box at the PA (option, not v1):** an N100-class mini PC wired to the mixer runs the
  transcriber and sends only text to the main box.
  - It pairs like a Venuebox client.
  - Use it if step 1 shows the main box can't keep up while casting, if the main box is the
    no-GPU Intel one, or if the PA is out of reach.
  - **So build the transcriber as an "audio in → text out" part** that runs on either the main
    box or a child box.

## Rules

- **Name:** box-only module, so `Venuebox Captions` (repo/folder `VenueboxCaptions`).
- **Copy patterns from** `C:\CodeProjects\VenueboxMusic` and `C:\CodeProjects\VenueboxYouTube`
  (CLAUDE.md, BARGAMES.md, Docker and publish setup). Don't edit them.
- **Read first:**
  - `C:\CodeProjects\GameBroker\docs\SDK.md`
  - `C:\CodeProjects\GameBroker\docs\AUDIO.md`
  - `C:\CodeProjects\GameBroker\integration\README.md` (vendor the newest SDK tarball)
- **Don't edit anything under `C:\CodeProjects\GameBroker`.** Send platform needs to the
  GameBroker session as SDK requests:
  - audio input,
  - captions on TVs,
  - caption events for games.
- **Never log what's said.** Never commit addresses, logins or recordings: the repos are public.
