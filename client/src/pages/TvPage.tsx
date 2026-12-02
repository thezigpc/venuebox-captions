// routes.table: a TV that shows captions. Two lines at the bottom, large, high contrast,
// rolling like subtitles. The box draws its own bar over other apps' pages; this page is for
// a TV given over to captions, and for standalone use. It places captions itself
// (watchCaptions, manifest captions.place), so the box leaves its bar off this page.

import { useEffect } from "react";
import { tableMode, watchCaptions } from "@bargames/sdk/client";
import { captionScale, lastLines } from "@captions/shared";
import { useLive } from "../live";
import { useVenue } from "../useVenue";

export function TvPage() {
  const venue = useVenue();
  const live = useLive({ keep: 3 });
  useEffect(() => {
    const tm = tableMode(venue);
    return () => tm.stop();
  }, [venue]);
  // Our socket already carries the same words; watching only keeps the box's bar off.
  useEffect(() => watchCaptions(() => undefined), []);

  const text = [...live.lines, ...(live.current ? [live.current] : [])].map((c) => c.text).join(" ");
  // The venue's caption style: bigger text fits fewer characters on a line.
  const scale = captionScale(live.style);
  const lines = lastLines(text, Math.round(42 / scale), 2);

  return (
    <div className="tv">
      {!live.on && (
        <div className="tv-idle">
          <h1>{live.name || "Captions"}</h1>
          <p className="muted">Captions show here while the host is on the microphone.</p>
        </div>
      )}
      {live.on && lines.length > 0 && (
        <div className={`tv-bar${live.style.caps ? " caps" : ""}`} style={{ ["--cap-scale" as string]: scale }} aria-live="polite">
          {lines.map((l, i) => (
            <div key={i} className="tv-line">
              {l}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
