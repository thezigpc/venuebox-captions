// The box's microphone inputs: bg.audio.listen (SDK 0.28.0, box 0.40.0). The box owns the
// sound card; we only ask for a 16 kHz mono s16le stream. Off a box (bg.audio.onBox false)
// the app says what's missing.

import { AudioError, type BarGames, type ListenOptions } from "@bargames/sdk/server";
import type { InputChoice } from "@captions/shared";
import { InputError, type AudioIn, type InputProvider } from "./types.js";

export class BoxInputs implements InputProvider {
  constructor(private readonly bg: BarGames) {}

  get available(): boolean {
    return this.bg.audio.onBox;
  }

  async inputs(): Promise<InputChoice[]> {
    if (!this.available) return [];
    try {
      return (await this.bg.audio.inputs()).map((i) => ({ id: i.id, name: i.name, kind: i.kind, available: i.available, default: i.default, ...(i.busy ? { busy: true } : {}) }));
    } catch {
      return [];
    }
  }

  /** `replace`: take the input from another app that's listening to it (staff said so). */
  async open(input: string | null, replace = false): Promise<AudioIn> {
    if (!this.available) throw new InputError("This box can't hear a microphone yet. It needs box 0.40.0 or later.");
    // `replace` is passed through to the box; SDK 0.28.0's ListenOptions doesn't type it yet.
    const o: ListenOptions & { replace?: boolean } = { ...(input ? { input } : {}), sampleRate: 16000, channels: 1, format: "s16le", ...(replace ? { replace: true } : {}) };
    let l: Awaited<ReturnType<BarGames["audio"]["listen"]>>;
    try {
      l = await this.bg.audio.listen(o);
    } catch (err) {
      const status = err instanceof AudioError ? err.status : (err as { status?: number }).status;
      if (status === 403) throw new InputError("The venue hasn't allowed Captions to hear the microphone yet (box Settings → Connected devices → \"Apps that listen or show captions\").");
      if (status === 404) throw new InputError("That microphone input isn't there any more. Pick another one.");
      if (status === 409) throw new InputError(`${err instanceof Error && err.message ? err.message : "Another app is using that microphone input"}.`.replace(/\.\.$/, "."), { busy: true });
      if (status === 503) throw new InputError("The box's sound system isn't answering. Try again in a moment.");
      throw new InputError(err instanceof Error ? err.message : "The box couldn't open the microphone.");
    }
    const inputs = await this.inputs();
    const name = inputs.find((i) => i.id === l.input)?.name ?? "the box's microphone input";
    return { label: name, stream: l.stream, stop: async () => void (await l.stop()), ended: l.ended };
  }
}
