// The HTTP app: staff controls (/api/admin), the pages' live captions (socket.io /live),
// the staff level meter (/staff) and the built client. Built by a function so tests run it
// in-process with their own data dir, a fake box and the echo transcriber.

import type { Server as HttpServer } from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { Server as IoServer } from "socket.io";
import type { BarGames } from "@bargames/sdk/server";
import { adminRouter, createAdminAuth, createJsonStore, serveSpa, type AdminAuth } from "@bargames/gamekit/server";
import { DEFAULT_NAME, type HostState, type PublicState, type TvChoice } from "@captions/shared";
import { BoxInputs } from "./audio/box.js";
import { FileInputs } from "./audio/file.js";
import type { InputProvider } from "./audio/types.js";
import { familyContent, venueName } from "./bargames.js";
import { BoxCaptions } from "./captions/box.js";
import { PageCaptions } from "./captions/pages.js";
import { Session } from "./session.js";
import { cleanSettings, Store } from "./store.js";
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
  const pages = new PageCaptions(io.of("/live"), () => store.settings.phones, () => ({ on: session?.state === "on", name: cachedName }));

  session = new Session({
    input,
    sinks: [boxCaptions, pages],
    transcriber: () => new Transcriber(o.transcriber),
    settings: () => store.settings,
    family: () => familyContent(bg),
    // Box 0.40.0+ emits the standard captions_on / captions_off itself (bg.captions); ours
    // are only for boxes that can't draw the bar (the app's own TV page).
    event: (type, data) => (boxCaptions.available ? undefined : bg.emit({ type, data })),
    now: o.now,
  });
  session.on("change", () => {
    pages.pushState();
    staff.emit("changed");
  });

  // The staff page's level meter: whether the box hears anything (a number, never sound).
  const staff = io.of("/staff");
  staff.use((socket, next) => {
    const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
    if ((typeof token === "string" && auth.isValidSession(token)) || bg.isStaff(socket.request)) return next();
    next(new Error("Sign in as staff."));
  });
  session.on("level", (l) => staff.volatile.emit("level", l));

  async function tvChoices(): Promise<TvChoice[]> {
    if (!bg.connected) return [];
    try {
      return (await bg.tvs()).map((t) => ({ id: t.id, name: t.name }));
    } catch {
      return [];
    }
  }

  async function hostState(): Promise<HostState> {
    const [inputs, tvs] = await Promise.all([input().inputs(), tvChoices()]);
    return {
      name: await refreshName(),
      state: session.state,
      startedAt: session.startedAt,
      offAt: session.offAt,
      problem: session.problem,
      settings: store.settings,
      box: { onBox: bg.connected, listen: boxInputs.available, show: boxCaptions.available },
      inputs,
      tvs,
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
      const body: PublicState = { name: await refreshName(), on: session.state === "on", phones: store.settings.phones };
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
    safe(async (_req, res) => {
      await session.start();
      if (session.state !== "on") return void res.status(409).json({ error: session.problem || "Captions didn't start." });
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
      await session.stop();
      io.close();
    },
  };
}
