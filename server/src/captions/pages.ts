// The app's own pages: the TV page (/tv) and, when staff allow it, guests' phones (/).
// socket.io namespace /live. Nothing is kept: a page that joins late sees only what's said
// from then on (plus the line in progress).

import type { Namespace } from "socket.io";
import type { Caption, VenueStyle } from "@captions/shared";
import type { CaptionSink } from "./types.js";

export class PageCaptions implements CaptionSink {
  private current: Caption | null = null;

  constructor(
    private readonly ns: Namespace,
    private readonly phonesAllowed: () => boolean,
    private readonly state: () => { on: boolean; name: string; style: VenueStyle },
  ) {
    ns.on("connection", (socket) => {
      const phone = (socket.handshake.auth as { phone?: unknown } | undefined)?.phone === true;
      if (phone && !this.phonesAllowed()) {
        socket.emit("closed");
        socket.disconnect(true);
        return;
      }
      void socket.join(phone ? "phones" : "tvs");
      socket.emit("state", this.state());
      if (this.current && !this.current.final) socket.emit("caption", this.current);
    });
  }

  private rooms(): string[] {
    return this.phonesAllowed() ? ["tvs", "phones"] : ["tvs"];
  }

  async show(c: Caption): Promise<null> {
    this.current = c;
    this.ns.to(this.rooms()).emit("caption", c);
    return null;
  }

  async clear(): Promise<void> {
    this.current = null;
    this.ns.to(["tvs", "phones"]).emit("clear");
  }

  /** Staff turned phones off: drop the phones that are following. */
  closePhones(): void {
    this.ns.to("phones").emit("closed");
    this.ns.in("phones").disconnectSockets(true);
  }

  /** On/off and the name, to every page. */
  pushState(): void {
    this.ns.emit("state", this.state());
  }
}
