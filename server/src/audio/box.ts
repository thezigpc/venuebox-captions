// The box's microphone inputs: bg.audio.listen (SDK 0.28.0, box 0.40.0). The box owns the
// sound card; we only ask for a 16 kHz mono stream. Feature-detected, so the app runs on
// older boxes (and says what's missing) until the new SDK is vendored.

import type { BarGames } from "@bargames/sdk/server";
import type { InputChoice } from "@captions/shared";
import { InputError, type AudioIn, type EndReason, type InputProvider } from "./types.js";

interface ListenSession {
  id: string;
  input: string;
  stream: AsyncIterable<Buffer | Uint8Array>;
  stop(): Promise<void> | void;
  ended: Promise<{ reason: EndReason; message: string }>;
}

interface ListenApi {
  inputs(): Promise<InputChoice[]>;
  listen(o: { input?: string; sampleRate: number; channels: number; format: "s16le" }): Promise<ListenSession>;
}

export function listenApi(bg: BarGames): ListenApi | null {
  const a = bg.audio as unknown as Partial<ListenApi> & { onBox?: boolean };
  return a?.onBox && typeof a.listen === "function" && typeof a.inputs === "function" ? (a as ListenApi) : null;
}

export class BoxInputs implements InputProvider {
  constructor(private readonly bg: BarGames) {}

  get available(): boolean {
    return listenApi(this.bg) !== null;
  }

  async inputs(): Promise<InputChoice[]> {
    const api = listenApi(this.bg);
    if (!api) return [];
    try {
      return (await api.inputs()).map((i) => ({ id: i.id, name: i.name, kind: i.kind, available: i.available, default: i.default }));
    } catch {
      return [];
    }
  }

  async open(input: string | null): Promise<AudioIn> {
    const api = listenApi(this.bg);
    if (!api) throw new InputError("This box can't hear a microphone yet. It needs box 0.40.0 or later.");
    let l: ListenSession;
    try {
      l = await api.listen({ ...(input ? { input } : {}), sampleRate: 16000, channels: 1, format: "s16le" });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 403) throw new InputError("The venue hasn't allowed Captions to use the microphone yet (box Settings → Connected devices).");
      if (status === 404) throw new InputError("That microphone input isn't there any more. Pick another one.");
      if (status === 409) throw new InputError("Another app is using that microphone input right now.");
      if (status === 503) throw new InputError("The box's sound system isn't answering. Try again in a moment.");
      throw new InputError(err instanceof Error ? err.message : "The box couldn't open the microphone.");
    }
    const inputs = await this.inputs();
    const name = inputs.find((i) => i.id === l.input)?.name ?? "the box's microphone input";
    async function* buffers() {
      for await (const chunk of l.stream) yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
    return { label: name, stream: buffers(), stop: async () => void (await l.stop()), ended: l.ended };
  }
}
