// Runs transcriber/worker.py: 16 kHz PCM in, caption text out. One process per session
// (Start → spawn, Stop → end), so the model uses CPU and memory only while captions are on.
// Its stderr goes to our log; it only ever writes state there, never what was said.

import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { log } from "@bargames/gamekit/server";

export interface TranscriberOptions {
  python: string;
  script: string;
  engine: string;
  model: string;
  threads: number;
}

export type WorkerMessage =
  | { type: "ready"; engine: string; model: string; loadMs: number }
  | { type: "partial"; id: string; text: string }
  | { type: "final"; id: string; text: string; computeMs: number; delayMs: number }
  | { type: "level"; db: number; speech: boolean }
  | { type: "error"; message: string };

export interface WorkerConfig {
  prompt: string;
  endpointMs: number;
}

function frame(kind: "A" | "C" | "E", body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(kind, 0, "ascii");
  head.writeUInt32LE(body.length, 1);
  return Buffer.concat([head, body]);
}

export class Transcriber extends EventEmitter<{ message: [WorkerMessage]; exit: [number | null] }> {
  private child: ChildProcess | null = null;
  private ready: Promise<{ engine: string; model: string }> | null = null;

  constructor(private readonly o: TranscriberOptions) {
    super();
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** Starts the process; resolves once the model has loaded. */
  start(config: WorkerConfig): Promise<{ engine: string; model: string }> {
    if (this.ready) return this.ready;
    const child = spawn(this.o.python, ["-u", this.o.script, "--engine", this.o.engine, "--model", this.o.model, "--threads", String(this.o.threads)], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PYTHONUNBUFFERED: "1", HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE ?? "1", HF_HUB_DISABLE_TELEMETRY: "1" },
    });
    this.child = child;
    child.stdin!.on("error", () => undefined); // the process went away; "exit" says so
    createInterface({ input: child.stderr! }).on("line", (line) => log.info("transcriber", line.slice(0, 300)));
    this.ready = new Promise((resolve, reject) => {
      createInterface({ input: child.stdout! }).on("line", (line) => {
        let m: WorkerMessage;
        try {
          m = JSON.parse(line) as WorkerMessage;
        } catch {
          return;
        }
        if (m.type === "ready") resolve({ engine: m.engine, model: m.model });
        if (m.type === "error") reject(new Error(m.message));
        this.emit("message", m);
      });
      child.on("error", (err) => reject(new Error(`The speech model couldn't start (${err.message}).`)));
      child.on("exit", (code) => {
        reject(new Error("The speech model stopped while loading."));
        if (this.child === child) {
          this.child = null;
          this.ready = null;
        }
        this.emit("exit", code);
      });
    });
    this.ready.catch(() => undefined);
    this.configure(config);
    return this.ready;
  }

  configure(config: WorkerConfig): void {
    this.child?.stdin?.write(frame("C", Buffer.from(JSON.stringify({ ...config, partials: true }))));
  }

  /** PCM, 16 kHz mono s16le. False when it's over 4 s behind: audio is dropped, not queued. */
  write(pcm: Buffer): boolean {
    const stdin = this.child?.stdin;
    if (!stdin || stdin.destroyed) return false;
    if (stdin.writableLength > 32000 * 4) return false;
    return stdin.write(frame("A", pcm));
  }

  /** Finishes the current line, then exits; killed if that takes over 5 s. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => child.kill("SIGKILL"), 5000);
      child.once("exit", () => (clearTimeout(t), resolve()));
      if (child.stdin && !child.stdin.destroyed) child.stdin.end(frame("E", Buffer.alloc(0)));
      else child.kill();
    });
  }
}
