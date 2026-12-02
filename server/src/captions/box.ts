// The box draws the caption bar on its TVs: bg.captions (SDK 0.28.0, box 0.40.0). Keeps to
// about 5 updates a second (the box coalesces faster ones anyway); a final is never dropped.

import { AudioError, type BarGames } from "@bargames/sdk/server";
import type { Caption } from "@captions/shared";
import type { CaptionSink, ShowResult } from "./types.js";

export class BoxCaptions implements CaptionSink {
  private lastAt = 0;
  private lastSkipped: ShowResult["skipped"] = [];

  constructor(
    private readonly bg: BarGames,
    private readonly now: () => number = Date.now,
  ) {}

  get available(): boolean {
    return this.bg.captions.onBox;
  }

  async show(c: Caption, tvs: "all" | string[]): Promise<ShowResult> {
    if (!this.available || !c.text.trim()) return { skipped: this.lastSkipped };
    const t = this.now();
    if (!c.final && t - this.lastAt < 200) return { skipped: this.lastSkipped };
    this.lastAt = t;
    try {
      const r = await this.bg.captions.show({ text: c.text, final: c.final, ...(tvs === "all" ? {} : { tvs }) });
      this.lastSkipped = r.skipped ?? [];
    } catch (err) {
      const status = err instanceof AudioError ? err.status : (err as { status?: number }).status;
      const reason =
        status === 403
          ? "The venue hasn't allowed Captions to show captions on the TVs yet (box Settings → Connected devices)."
          : status === 409
            ? "Another app is showing captions on the TVs right now."
            : "The box didn't take the caption.";
      this.lastSkipped = [{ tv: "all", reason }];
    }
    return { skipped: this.lastSkipped };
  }

  async clear(tvs: "all" | string[]): Promise<void> {
    this.lastSkipped = [];
    if (!this.available) return;
    await this.bg.captions.clear(tvs === "all" ? undefined : tvs).catch(() => undefined);
  }
}
