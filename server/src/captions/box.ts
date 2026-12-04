// The box draws the caption bar on its TVs: bg.captions (SDK 0.28.0, box 0.40.0). Since box
// 0.42.0 the box decides which TVs (the venue's "Where captions show", plus TVs showing a room
// whose host turned captions on); we send every line to all of them. Keeps to about 5 updates
// a second (the box coalesces faster ones anyway); a final is never dropped.

import { AudioError, type BarGames } from "@bargames/sdk/server";
import type { Caption, VenueStyle, TvChoice } from "@captions/shared";
import type { CaptionSink, ShowResult } from "./types.js";

export class BoxCaptions implements CaptionSink {
  private lastAt = 0;
  private last: ShowResult = { skipped: [] };

  constructor(
    private readonly bg: BarGames,
    private readonly now: () => number = Date.now,
  ) {}

  get available(): boolean {
    return this.bg.captions.onBox;
  }

  /** Where the box puts captions now, for the staff page. null when it doesn't say. */
  async target(): Promise<{ tvs: TvChoice[]; following: boolean; available: boolean; style: VenueStyle } | null> {
    if (!this.available) return null;
    try {
      const t = await this.bg.captions.target();
      const style: VenueStyle = {};
      if (t.style?.caps) style.caps = true;
      if (t.style?.size === "small" || t.style?.size === "large") style.size = t.style.size;
      return { tvs: (t.tvs ?? []).map((id) => ({ id, name: t.names?.[id] ?? id })), following: Boolean(t.following), available: t.available !== false, style };
    } catch {
      return null;
    }
  }

  async show(c: Caption): Promise<ShowResult> {
    if (!this.available || !c.text.trim()) return this.last;
    const t = this.now();
    if (!c.final && t - this.lastAt < 200) return this.last;
    this.lastAt = t;
    try {
      const r = await this.bg.captions.show({ text: c.text, final: c.final });
      this.last = { skipped: r.skipped ?? [], ...(r.note ? { note: r.note } : {}) };
    } catch (err) {
      const status = err instanceof AudioError ? err.status : (err as { status?: number }).status;
      const reason =
        status === 403
          ? "The venue hasn't allowed Captions to show captions on the TVs yet (box Settings → Connected devices → \"Apps that listen or show captions\")."
          : status === 409
            ? "Another app is showing captions on the TVs right now."
            : "The box didn't take the caption.";
      this.last = { skipped: [{ tv: "all", reason }] };
    }
    return this.last;
  }

  async clear(): Promise<void> {
    this.last = { skipped: [] };
    if (!this.available) return;
    await this.bg.captions.clear().catch(() => undefined);
  }
}
