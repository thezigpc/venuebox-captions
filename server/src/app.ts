// The HTTP app: staff controls (/api/admin), the pages' live captions (socket.io /live),
// the staff level meter (/staff) and the built client. Built by a function so tests run it
// in-process with their own data dir, a fake box and the echo transcriber.

import type { Server as HttpServer } from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { Server as IoServer } from "socket.io";
import type { BarGames } from "@bargames/sdk/server";
import { adminRouter, createAdminAuth, createJsonStore, serveSpa, type AdminAuth } from "@bargames/gamekit/server";
import { DEFAULT_NAME, type VenueStyle, type HostState, type PublicState } from "@captions/shared";
import { BoxInputs } from "./audio/box.js";
import { FileInputs } from "./audio/file.js";
import type { InputProvider } from "./audio/types.js";
import { familyContent, venueName } from "./bargames.js";
import { BoxCaptions } from "./captions/box.js";
import { PageCaptions } from "./captions/pages.js";
import { Session } from "./session.js";
import { cleanSettings, Store } from "./store.js";
import { captionsSwitch } from "./switch.js";
import { Transcriber, type TranscriberOptions } from "./transcriber.js";

export interface AppOptions {
  dataDir: string;
  bg: BarGames;
  transcriber: TranscriberOptions;
  adminPassword?: string;
  gameName?: string;
  clientDist?: string;
  basePath?: string;
  /** Development: loop this WAV as the microphone when the box has none. */
  testWav?: string;
  /** Tests: play the test WAV faster than real time. */
  testWavSpeed?: number;
  now?: () => number;
}

export interface CaptionsApp {
  app: express.Express;
  io: IoServer;
  store: Store;
  auth: AdminAuth;
  session: Session;
  attach(server: HttpServer): void;
  close(): Promise<void>;
}

const safe =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    void fn(req, res).catch(next);

export async function createApp(o: AppOptions): Promise<CaptionsApp> {
  const bg = o.bg;
  const store = new Store(o.dataDir);
  await store.init();

  // ---------------------------------------------------------------- name
  const fallbackName = () => store.settings.name || o.gameName || DEFAULT_NAME;
  let cachedName = fallbackName();
  const refreshName = async () => (cachedName = (await venueName(bg)) ?? fallbackName());
  void refreshName();

  // ---------------------------------------------------------------- inputs and outputs
  const boxInputs = new BoxInputs(bg);
  const fileInputs = new FileInputs(o.testWav ?? "", o.testWavSpeed);
  const input = (): InputProvider => (boxInputs.available || !fileInputs.available ? boxInputs : fileInputs);

  const io = new IoServer({ path: "/socket.io", serveClient: false, cors: { origin: false } });
  const auth = createAdminAuth({
    store: createJsonStore(o.dataDir),
    envPassword: o.adminPassword ?? "",
    saltFormat: "bytes",
    failsAllowed: bg.connected ? undefined : Number.POSITIVE_INFINITY,
    venuePassword: (pw, ip) => bg.checkVenuePassword(pw, ip),
    onBox: bg.connected,
  });
  await auth.init();

  const boxCaptions = new BoxCaptions(bg, o.now);
  let session!: Session;
  // The venue's caption style (box 0.42.0): read with the staff status line and every 15 s, so
  // the app's own TV page matches the box's bar when the venue changes it.
  let style: VenueStyle = {};
  const pages = new PageCaptions(io.of("/live"), () => store.settings.phones, () => ({ on: session?.state === "on", name: cachedName, style }));
  async function readTarget() {
    const t = await boxCaptions.target();
    if (t && JSON.stringify(t.style) !== JSON.stringify(style)) {
      style = t.style;
      pages.pushState();
    }
    return t;
  }
  const styleTimer = boxCaptions.available ? setInterval(() => void readTarget(), 15_000) : null;
  styleTimer?.unref?.();
  void readTarget();

  session = new Session({
    input,
    sinks: [boxCaptions, pages],
    transcriber: () => new Transcriber(o.transcriber),
    settings: () => store.settings,
    family: () => familyContent(bg),
    now: o.now,
  });
  session.on("change", () => {
    pages.pushState();
    staff.emit("changed");
  });
  // Box 0.49.0: staff flip the box's Captions switch (or press Start on its card).
  bg.onCommand("captions_switch", (req) => captionsSwitch(session, req.args?.on === true));

  // The staff page's level meter: whether the box hears anything (a number, never sound).
  const staff = io.of("/staff");
  staff.use((socket, next) => {
    const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    if ((typeof token === "string" && auth.isValidSession(token)) || bg.isStaff(socket.request)) return next();
    next(new Error("Sign in as staff."));
  });
  session.on("level", (l) => staff.volatile.emit("level", l));

  async function hostState(): Promise<HostState> {
    const [inputs, t] = await Promise.all([input().inputs(), readTarget()]);
    return {
      name: await refreshName(),
      state: session.state,
      startedAt: session.startedAt,
      offAt: session.offAt,
      waitUntil: session.waitUntil,
      problem: session.problem,
      takeOver: session.takeOver,
      settings: store.settings,
      box: { onBox: bg.connected, listen: boxInputs.available, show: boxCaptions.available },
      inputs,
      target: t && { tvs: t.tvs, following: t.following, available: t.available },
      style,
      note: session.note,
      source: session.source,
      engine: session.engine,
      delayMs: session.delayMs,
      skipped: session.skipped,
    };
  }

  // ---------------------------------------------------------------- HTTP
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);
  app.use(bg.middleware());
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true, state: session.state });
  });

  app.get(
    "/api/config",
    safe(async (_req, res) => {
      res.set("Cache-Control", "no-cache");
      const body: PublicState = { name: await refreshName(), on: session.state === "on", phones: store.settings.phones, style };
      res.json(body);
    }),
  );

  const admin = adminRouter({ auth, clientIp: (req) => bg.clientIp(req), trusted: (req) => bg.isStaff(req) });

  admin.get(
    "/host",
    safe(async (_req, res) => {
      res.json(await hostState());
    }),
  );

  admin.post(
    "/start",
    safe(async (req, res) => {
      const started = session.start({ replace: (req.body as { replace?: unknown } | undefined)?.replace === true });
      // A cool-down can take 30 s: answer now, and the staff page counts it down.
      if (session.state === "waiting") return void res.json({ ok: true, waiting: true });
      await started;
      if (session.state !== "on") return void res.status(409).json({ error: session.problem || "Captions didn't start.", takeOver: session.takeOver });
      res.json({ ok: true });
    }),
  );

  admin.post(
    "/stop",
    safe(async (_req, res) => {
      await session.stop();
      res.json({ ok: true });
    }),
  );

  admin.put(
    "/settings",
    safe(async (req, res) => {
      const before = store.settings;
      store.settings = cleanSettings(req.body ?? {}, before);
      await store.save();
      if (before.phones && !store.settings.phones) pages.closePhones();
      if (store.settings.name !== before.name) await refreshName();
      await session.reconfigure();
      pages.pushState();
      res.json({ settings: store.settings });
    }),
  );

  app.use("/api/admin", admin);
  app.use("/api", (_req, res) => void res.status(404).json({ error: "Not found." }));

  if (o.clientDist) {
    serveSpa(app, { dist: o.clientDist, ...(o.basePath !== undefined ? { basePath: o.basePath } : {}), skip: ["/api", "/socket.io", "/__bargames", "/health"] });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: "Something went wrong on the server." });
  });

  return {
    app,
    io,
    store,
    auth,
    session,
    attach: (server) => void io.attach(server),
    close: async () => {
      if (styleTimer) clearInterval(styleTimer);
      await session.stop();
      await session.settled();
      io.close();
    },
  };
}
