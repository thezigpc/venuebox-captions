import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const PORT = num("PORT", 3014);
/** Built client, served by this process (one origin). */
export const CLIENT_DIST_PATH = process.env.CLIENT_DIST_PATH ?? path.resolve(here, "../../client/dist");
/** Settings only. No audio and no captions are ever written here. */
export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.resolve(here, "../../data"));
/** Overrides the password chosen on the /admin setup screen. */
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "";
/** Standalone name (the admin's name setting wins, the venue's rename on a box). */
export const GAME_NAME = process.env.GAME_NAME ?? "";

/** The transcriber: python, its script, engine and model (the image sets these). */
export const TRANSCRIBER = {
  python: process.env.CAPTIONS_PYTHON ?? (process.platform === "win32" ? "python" : "python3"),
  script: process.env.CAPTIONS_WORKER ?? path.resolve(here, "../../transcriber/worker.py"),
  engine: process.env.CAPTIONS_ENGINE ?? "faster-whisper",
  model: process.env.CAPTIONS_MODEL ?? "base.en",
  threads: num("CAPTIONS_THREADS", 3),
};

/**
 * Development only: a 16 kHz mono WAV to loop as if it were the microphone, until the box
 * can hear one (box 0.40.0). Never a recording of anyone without their OK.
 */
export const TEST_WAV = process.env.CAPTIONS_TEST_WAV ?? "";
