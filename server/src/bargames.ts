// The app's single connection to a Bar Games box. Off a box every call is a no-op.
// Level 2: no rooms or events of our own (the box sends captions_on / captions_off). The one
// command it handles is the box's captions_switch (switch.ts), declared by captions.switch.

import { createBarGames, type BarGames } from "@bargames/sdk/server";
import { log } from "@bargames/gamekit/server";

export function makeBarGames(opts: { coreUrl?: string; token?: string; defaultName: string }): BarGames {
  const bg = createBarGames({ gameId: "captions", defaultName: opts.defaultName, coreUrl: opts.coreUrl, token: opts.token });
  bg.setStatusProvider(() => ({ rooms: [] }));
  return bg;
}

/** The venue's name for the app on a box; null standalone or when the box can't be reached. */
export async function venueName(bg: BarGames): Promise<string | null> {
  if (!bg.connected) return null;
  try {
    return (await bg.venue()).game.displayName || null;
  } catch (err) {
    log.warn("bargames", "venue context unavailable", { err: String(err) });
    return null;
  }
}

/** Mask swearing unless the venue said "adult" (not set counts as family). */
export async function familyContent(bg: BarGames): Promise<boolean> {
  if (!bg.connected) return true;
  try {
    return (await bg.venue()).venue.contentLevel !== "adult";
  } catch {
    return true;
  }
}
