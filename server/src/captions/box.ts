// The box draws the caption bar on its TVs: bg.captions (SDK 0.28.0, box 0.40.0).
// Feature-detected like the inputs. Keeps to about 5 updates a second (the box coalesces
// faster ones anyway); a final is never dropped.

import type { BarGames } from "@bargames/sdk/server";
import type { Caption } from "@captions/shared";
import type { CaptionSink, ShowResult } from "./types.js";

interface CaptionsApi {
  show(o: { text: string; final: boolean; tvs?: string[] }): Promise<{ shown: string[]; skipped: { tv: string; reason: string }[] }>;
  clear(tvs?: string[]): Promise<unknown>;
}

export function captionsApi(bg: BarGames): CaptionsApi | null {
  const c = (bg as unknown as { captions?: Partial<CaptionsApi> }).captions;
  return bg.connected && c && typeof c.show === "function" && typeof c.clear === "function" ? (c as CaptionsApi) : null;
}

export class BoxCaptions implements CaptionSink {
  private lastAt = 0;
  private lastSkipped: ShowResult["skipped"] = [];

  constructor(
    private readonly bg: BarGames,
    private readonly now: () => number = Date.now,
  ) {}

  get available(): boolean {
    return captionsApi(this.bg) !== null;
  }

  async show(c: Caption, tvs: "all" | string[]): Promise<ShowResult> {
    const api = captionsApi(this.bg);
    if (!api) return { skipped: [] };
    const t = this.now();
    if (!c.final && t - this.lastAt < 200) return { skipped: this.lastSkipped };
    this.lastAt = t;
    try {
      const r = await api.show({ text: c.text, final: c.final, ...(tvs === "all" ? {} : { tvs }) });
      this.lastSkipped = r.skipped ?? [];
    } catch {
      this.lastSkipped = [{ tv: "all", reason: "The box didn't take the caption." }];
    }
    return { skipped: this.lastSkipped };
  }

  async clear(tvs: "all" | string[]): Promise<void> {
    const api = captionsApi(this.bg);
    if (!api) return;
    await api.clear(tvs === "all" ? undefined : tvs).catch(() => undefined);
  }
}
