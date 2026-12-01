import type { Caption } from "@captions/shared";

export interface ShowResult {
  skipped: { tv: string; reason: string }[];
}

/** Somewhere captions appear: the box's TVs, or the app's own pages. Never stores them. */
export interface CaptionSink {
  show(c: Caption, tvs: "all" | string[]): Promise<ShowResult>;
  clear(tvs: "all" | string[]): Promise<void>;
}
