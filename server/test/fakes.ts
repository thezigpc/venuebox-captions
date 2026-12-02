// Test helpers: the app on a free port with the echo transcriber (no model), and a pretend
// box 0.40.0 (bg.audio.listen + bg.captions) layered over a standalone BarGames.

import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AudioError, type BarGames } from "@bargames/sdk/server";
import { createApp, type AppOptions, type CaptionsApp } from "../src/app.js";
import { makeBarGames } from "../src/bargames.js";
import type { EndReason } from "../src/audio/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export const ECHO = {
  python: process.platform === "win32" ? "python" : "python3",
  script: path.resolve(here, "../../transcriber/worker.py"),
  engine: "echo",
  model: "none",
  threads: 1,
};

/** 16 kHz mono s16le: a 220 Hz tone (speech, as far as the endpointer knows) or near-silence. */
export function pcm(seconds: number, loud: boolean): Buffer {
  const n = Math.round(seconds * 16000);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(loud ? Math.round(9000 * Math.sin((2 * Math.PI * 220 * i) / 16000)) : ((i * 7919) % 41) - 20, i * 2);
  return b;
}

export function wav(p: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + p.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(p.length, 40);
  return Buffer.concat([h, p]);
}

export interface FakeBox {
  bg: BarGames;
  listens: Record<string, unknown>[];
  shows: { text: string; final: boolean; tvs?: string[] }[];
  clears: number;
  events: string[];
  /** Feed the open microphone (in 100 ms chunks, as fast as the app reads). */
  say(p: Buffer): void;
  /** End the open listen as the box would. */
  end(reason: EndReason, message?: string): void;
  contentLevel: "family" | "adult" | undefined;
  skip: { tv: string; reason: string }[];
  /** Another app holds this input: listen answers 409 unless it passes replace. */
  busyInput: string | null;
  /** Another app is captioning: show answers 409. */
  captionsBusy: boolean;
  /** The TVs the box puts captions on (box 0.42.0: the venue decides). */
  captionTvs: string[];
  /** The venue's caption style (target().style). */
  style: { caps?: boolean; size?: "small" | "medium" | "large" };
}

export function fakeBox(): FakeBox {
  const base = makeBarGames({ defaultName: "Captions" });
  const box = Object.create(base) as BarGames;
  let queue: Buffer[] = [];
  let wake: (() => void) | null = null;
  let finish: ((v: { reason: EndReason; message: string }) => void) | null = null;
  let done = false;
  const f: FakeBox = {
    bg: box,
    listens: [],
    shows: [],
    clears: 0,
    events: [],
    contentLevel: "family",
    skip: [],
    busyInput: null,
    captionsBusy: false,
    captionTvs: ["tv1"],
    style: {},
    say(p) {
      for (let i = 0; i < p.length; i += 3200) queue.push(p.subarray(i, i + 3200));
      wake?.();
    },
    end(reason, message = "") {
      done = true;
      finish?.({ reason, message });
      wake?.();
    },
  };
  Object.defineProperty(box, "connected", { value: true });
  Object.defineProperty(box, "audio", {
    value: {
      onBox: true,
      inputs: async () => [
        { id: "usb:1", name: "Mixer line in", kind: "usb", available: true, default: true },
        { id: "usb:2", name: "Wireless mic", kind: "usb", available: true, default: false },
      ],
      listen: async (o: Record<string, unknown>) => {
        const input = (o.input as string) ?? "usb:1";
        if (f.busyInput === input && !o.replace) throw new AudioError(409, "Karaoke is using Wireless mic");
        f.listens.push(o);
        queue = [];
        done = false;
        const ended = new Promise<{ reason: EndReason; message: string }>((r) => (finish = r));
        async function* stream() {
          while (!done) {
            if (!queue.length) await new Promise<void>((r) => (wake = r));
            while (queue.length) yield queue.shift()!;
          }
        }
        return { id: "l1", input, stream: stream(), stop: async () => f.end("stopped"), ended };
      },
    },
  });
  Object.defineProperty(box, "captions", {
    value: {
      onBox: true,
      show: async (o: { text: string; final: boolean; tvs?: string[] }) => {
        if (f.captionsBusy) throw new AudioError(409, "Karaoke is showing captions");
        f.shows.push(o);
        if (!f.captionTvs.length) return { shown: [], skipped: [], note: "No TV is set to show captions." };
        return { shown: f.captionTvs, skipped: f.skip };
      },
      target: async () => ({ tvs: f.captionTvs, names: { tv1: "Bar TV" }, active: false, style: f.style }),
      clear: async () => void f.clears++,
    },
  });
  Object.defineProperty(box, "venue", {
    value: async () => ({ game: { displayName: "Captions (box)" }, venue: { contentLevel: f.contentLevel } }),
  });
  Object.defineProperty(box, "tvs", { value: async () => [{ id: "tv1", name: "Bar TV", kind: "roku", online: true, canLaunch: [] }] });
  Object.defineProperty(box, "emit", { value: (e: { type: string }) => void f.events.push(e.type) });
  Object.defineProperty(box, "isStaff", { value: () => false });
  Object.defineProperty(box, "checkVenuePassword", { value: async () => false });
  return f;
}

export interface TestApp {
  url: string;
  app: CaptionsApp;
  token: string;
  dataDir: string;
  get(p: string, token?: string): Promise<Response>;
  send(method: string, p: string, body?: unknown, token?: string): Promise<Response>;
  call<T = unknown>(method: string, p: string, body?: unknown): Promise<T>;
  stop(): Promise<void>;
}

export async function startApp(opts: Partial<AppOptions> = {}): Promise<TestApp> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "captions-test-"));
  const bg = opts.bg ?? makeBarGames({ defaultName: "Captions" });
  const app = await createApp({ dataDir, bg, adminPassword: "test-password-1", transcriber: ECHO, ...opts });
  const server = http.createServer(app.app);
  app.attach(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await fetch(url + "/api/admin/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "test-password-1" }) });
  const token = ((await login.json()) as { token: string }).token;
  const t: TestApp = {
    url,
    app,
    token,
    dataDir,
    get: (p, tok) => fetch(url + p, { headers: tok ? { authorization: `Bearer ${tok}` } : {} }),
    send: (method, p, body, tok) =>
      fetch(url + p, {
        method,
        headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(tok ? { authorization: `Bearer ${tok}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    async call<T>(method: string, p: string, body?: unknown) {
      const res = await t.send(method, `/api/admin${p}`, body ?? (method === "GET" ? undefined : {}), token);
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
      return json as T;
    },
    async stop() {
      await app.close();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      await rm(dataDir, { recursive: true, force: true });
    },
  };
  return t;
}

export async function until(fn: () => boolean | Promise<boolean>, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}
