import type { Caption } from "@captions/shared";

export interface ShowResult {
  skipped: { tv: string; reason: string }[];
  /** Why nothing was shown (the box's words, e.g. no TV is set to show captions). */
  note?: string;
}

/** Somewhere captions appear: the box's TVs, or the app's own pages. Never stores them. */
export interface CaptionSink {
  /** null: nothing to report to staff (the app's own pages). */
  show(c: Caption): Promise<ShowResult | null>;
  clear(): Promise<void>;
}
