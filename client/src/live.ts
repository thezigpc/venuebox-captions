// Live captions from the server (socket.io /live). Keeps only what's on screen: the last
// few lines, in memory. Nothing is stored in the browser.

import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { basePath } from "@bargames/gamekit/client";
import type { Caption, VenueStyle } from "@captions/shared";

export interface Live {
  connected: boolean;
  on: boolean;
  name: string;
  /** The venue's caption style (box 0.42.0), so this page matches the box's bar. */
  style: VenueStyle;
  /** Finished lines, oldest first (at most `keep`). */
  lines: Caption[];
  /** The line she's saying now. */
  current: Caption | null;
  /** Phones: staff turned following along off. */
  closed: boolean;
}

export function useLive(opts: { phone?: boolean; keep?: number } = {}): Live {
  const keep = opts.keep ?? 6;
  const [live, setLive] = useState<Live>({ connected: false, on: false, name: "", style: {}, lines: [], current: null, closed: false });
  useEffect(() => {
    const s = io("/live", { path: `${basePath()}/socket.io`, transports: ["websocket", "polling"], auth: opts.phone ? { phone: true } : {} });
    s.on("connect", () => setLive((l) => ({ ...l, connected: true, closed: false })));
    s.on("disconnect", () => setLive((l) => ({ ...l, connected: false })));
    s.on("state", (st: { on: boolean; name: string; style?: VenueStyle }) => setLive((l) => ({ ...l, on: st.on, name: st.name, style: st.style ?? {}, ...(st.on ? {} : { lines: [], current: null }) })));
    s.on("caption", (c: Caption) =>
      setLive((l) => {
        if (!c.final) return { ...l, current: c };
        const lines = c.text ? [...l.lines.filter((x) => x.id !== c.id), c].slice(-keep) : l.lines;
        return { ...l, lines, current: l.current?.id === c.id ? null : l.current };
      }),
    );
    s.on("clear", () => setLive((l) => ({ ...l, lines: [], current: null })));
    s.on("closed", () => setLive((l) => ({ ...l, closed: true, lines: [], current: null })));
    return () => void s.close();
  }, [opts.phone, keep]);

  // Lines fade from the TV after a quiet spell, like subtitles.
  useEffect(() => {
    if (!live.lines.length || live.current) return;
    const t = setTimeout(() => setLive((l) => ({ ...l, lines: [] })), 8000);
    return () => clearTimeout(t);
  }, [live.lines, live.current]);

  return live;
}
