import type { InputChoice } from "@captions/shared";

export type EndReason = "stopped" | "disconnected" | "replaced" | "error";

/** A live microphone: 16 kHz mono s16le chunks until it ends. Nothing is kept. */
export interface AudioIn {
  /** For staff: where the audio comes from. */
  label: string;
  stream: AsyncIterable<Buffer>;
  stop(): Promise<void>;
  ended: Promise<{ reason: EndReason; message: string }>;
}

export interface InputProvider {
  /** Can this provider hear anything here? */
  readonly available: boolean;
  inputs(): Promise<InputChoice[]>;
  open(input: string | null): Promise<AudioIn>;
}

export class InputError extends Error {}
