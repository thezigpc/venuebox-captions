// routes.player: guests follow the captions on their phones, when staff allow it.
// Only what's said from the moment the page opened, and only the last few lines.

import { useEffect, useRef } from "react";
import { useLive } from "../live";
import { useVenue } from "../useVenue";

export function GuestPage() {
  useVenue();
  const live = useLive({ phone: true, keep: 30 });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [live.lines, live.current]);

  return (
    <main className="phone">
      <header className="phone-head">
        <h1>{live.name || "Captions"}</h1>
        <span className={`pill ${live.on && !live.closed ? "pill-on" : ""}`}>{live.closed ? "Off" : live.on ? "Live" : "Off"}</span>
      </header>
      {live.closed ? (
        <p className="muted center-text">Captions are on the TVs. Following along on phones is switched off here.</p>
      ) : !live.on ? (
        <p className="muted center-text">The host's words show here while captions are on.</p>
      ) : (
        <div className="phone-lines" aria-live="polite">
          {live.lines.map((c) => (
            <p key={c.id}>{c.text}</p>
          ))}
          {live.current && <p className="partial">{live.current.text}</p>}
          <div ref={end} />
        </div>
      )}
      <p className="small muted foot">Captions are made by a speech model on this venue's box and may have mistakes. Nothing is recorded.</p>
    </main>
  );
}
