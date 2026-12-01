// Development only (CAPTIONS_TEST_WAV): loops a 16 kHz mono 16-bit WAV in real time, as if
// it were the microphone. For trying the app before the box can hear one.

import { readFile } from "node:fs/promises";
import type { InputChoice } from "@captions/shared";
import { InputError, type AudioIn, type EndReason, type InputProvider } from "./types.js";

/** The PCM of a 16 kHz mono s16le WAV, or an error in plain words. */
export function wavPcm(buf: Buffer): Buffer {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new InputError("The test file isn't a WAV.");
  let off = 12;
  let fmtOk = false;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt ") {
      const format = buf.readUInt16LE(body);
      const channels = buf.readUInt16LE(body + 2);
      const rate = buf.readUInt32LE(body + 4);
      const bits = buf.readUInt16LE(body + 14);
      fmtOk = format === 1 && channels === 1 && rate === 16000 && bits === 16;
      if (!fmtOk) throw new InputError("The test file must be 16 kHz, mono, 16-bit PCM.");
    } else if (id === "data") {
      if (!fmtOk) throw new InputError("The test file has no format chunk before its audio.");
      return buf.subarray(body, Math.min(buf.length, body + size));
    }
    off = body + size + (size % 2);
  }
  throw new InputError("The test file has no audio.");
}

export class FileInputs implements InputProvider {
  constructor(
    private readonly path: string,
    private readonly speed = 1,
  ) {}

  get available(): boolean {
    return Boolean(this.path);
  }

  async inputs(): Promise<InputChoice[]> {
    return this.path ? [{ id: "test-file", name: "Test file (development)", kind: "file", available: true, default: true }] : [];
  }

  async open(): Promise<AudioIn> {
    const pcm = wavPcm(await readFile(this.path));
    if (pcm.length < 3200) throw new InputError("The test file is too short.");
    let stopped = false;
    let wake: (() => void) | null = null;
    let resolveEnd!: (v: { reason: EndReason; message: string }) => void;
    const ended = new Promise<{ reason: EndReason; message: string }>((r) => (resolveEnd = r));
    const chunk = 1600 * 2; // 100 ms
    const speed = this.speed;
    async function* stream() {
      let pos = 0;
      const t0 = Date.now();
      let sentMs = 0;
      while (!stopped) {
        const end = Math.min(pos + chunk, pcm.length);
        yield pcm.subarray(pos, end);
        sentMs += (end - pos) / 32;
        pos = end >= pcm.length ? 0 : end;
        const due = t0 + sentMs / speed - Date.now();
        if (due > 0) await new Promise<void>((r) => ((wake = r), setTimeout(r, due)));
      }
    }
    return {
      label: "Test file (development)",
      stream: stream(),
      stop: async () => {
        stopped = true;
        wake?.();
        resolveEnd({ reason: "stopped", message: "Stopped." });
      },
      ended,
    };
  }
}
