// One captioning session: Start opens the microphone and the speech model, Stop closes both.
// Text goes from the model through styleCaption to every sink (the box's TVs, our pages) and
// is then forgotten. Nothing here writes text or audio anywhere, and the log only gets state.

import { EventEmitter } from "node:events";
import { log } from "@bargames/gamekit/server";
import { hintWords, modelPrompt, styleCaption, type Caption, type CaptionStyle, type RunState, type Settings } from "@captions/shared";
import { InputError, type AudioIn, type InputProvider } from "./audio/types.js";
import type { CaptionSink } from "./captions/types.js";
import type { Transcriber, WorkerMessage } from "./transcriber.js";

export interface SessionDeps {
  input: () => InputProvider;
  sinks: CaptionSink[];
  transcriber: () => Transcriber;
  settings: () => Settings;
  /** Mask swearing? (the venue's content level, read at each start) */
  family: () => Promise<boolean>;
  now?: () => number;
}

/** After the box says no audio ever came (a Bluetooth voice channel that didn't open), trying again at once makes it worse. */
export const COOL_DOWN_MS = 30_000;

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export class Session extends EventEmitter<{ change: []; level: [{ db: number; speech: boolean }] }> {
  state: RunState = "off";
  startedAt: number | null = null;
  offAt: number | null = null;
  problem = "";
  takeOver = false;
  source = "";
  engine: { name: string; model: string } | null = null;
  skipped: { tv: string; reason: string }[] = [];
  /** The box's note when it showed nothing ("No TV is set to show captions…"). */
  note = "";
  private delays: number[] = [];
  private input: AudioIn | null = null;
  private tr: Transcriber | null = null;
  private style: CaptionStyle = { bingo: true, family: true, words: [] };
  private offTimer: NodeJS.Timeout | null = null;
  private shownPartial = new Set<string>();
  /** When the wait before the next start ends, while state is "waiting". */
  waitUntil: number | null = null;
  private coolUntil = 0;
  private starting: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  /** Off was asked for while a start was waiting or under way. */
  private stopWanted = false;
  /** On was asked for while a stop was under way. */
  private startWanted = false;
  private wake: (() => void) | null = null;
  private readonly now: () => number;

  constructor(private readonly d: SessionDeps) {
    super();
    this.now = d.now ?? Date.now;
  }

  get delayMs(): number | null {
    return median(this.delays);
  }

  private set(state: RunState): void {
    this.state = state;
    this.emit("change");
  }

  /**
   * `replace`: take the input from another app (staff confirmed it). Asked again while a start
   * is waiting or under way, it joins that start (and takes back an Off asked for meanwhile).
   */
  start(o: { replace?: boolean } = {}): Promise<void> {
    if (this.state === "on") return Promise.resolve();
    if (this.state === "stopping") {
      this.startWanted = true;
      return (this.stopping ?? Promise.resolve()).then(() => (this.startWanted ? this.start(o) : undefined));
    }
    if (this.starting && (this.state === "starting" || this.state === "waiting")) {
      this.stopWanted = false;
      return this.starting;
    }
    this.startWanted = false;
    this.stopWanted = false;
    const run: Promise<void> = this.open(o).finally(() => {
      if (this.starting === run) this.starting = null;
    });
    // open() runs up to its first await before `starting` is set, so the state is already right.
    this.starting = run;
    return run;
  }

  /** Resolves once no start or stop is under way. */
  async settled(): Promise<void> {
    while (this.starting || this.stopping) await (this.starting ?? this.stopping)?.catch(() => undefined);
  }

  /** The Bluetooth cool-down: waits out what's left of it. False when Off cancelled the wait. */
  private async coolDown(): Promise<boolean> {
    if (this.now() >= this.coolUntil) return true;
    this.waitUntil = this.coolUntil;
    this.set("waiting");
    while (!this.stopWanted && this.now() < this.coolUntil) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(250, Math.max(1, this.coolUntil - this.now())));
        this.wake = () => (clearTimeout(t), resolve());
      });
    }
    this.wake = null;
    this.waitUntil = null;
    return !this.stopWanted;
  }

  private async open(o: { replace?: boolean }): Promise<void> {
    this.problem = "";
    this.takeOver = false;
    this.skipped = [];
    this.note = "";
    this.delays = [];
    if (this.now() < this.coolUntil && !(await this.coolDown())) return this.set("off");
    this.set("starting");
    const s = this.d.settings();
    this.style = { bingo: s.bingo, family: await this.d.family(), words: hintWords(s.hint) };
    try {
      this.input = await this.d.input().open(s.input, o.replace ?? false);
      this.source = this.input.label;
    } catch (err) {
      if (this.stopWanted) return this.fail("");
      this.takeOver = err instanceof InputError && err.busy;
      return this.fail(err instanceof InputError ? err.message : "The microphone didn't open.");
    }
    if (this.stopWanted) return this.shutDown("", false);
    const tr = this.d.transcriber();
    this.tr = tr;
    tr.on("message", (m) => this.onMessage(m));
    tr.on("exit", () => {
      if (this.tr === tr && this.state === "on") void this.stop("The speech model stopped unexpectedly. Start again to carry on.");
    });
    try {
      const e = await tr.start(this.workerConfig(s));
      this.engine = { name: e.engine, model: e.model };
    } catch (err) {
      await this.input.stop().catch(() => undefined);
      this.input = null;
      this.tr = null;
      return this.fail(this.stopWanted ? "" : err instanceof Error ? err.message : "The speech model didn't start.");
    }
    if (this.stopWanted) return this.shutDown("", false);
    this.startedAt = this.now();
    this.armAutoOff(s);
    this.set("on");
    log.info("session", "captions on", { source: this.source, model: this.engine?.model });
    void this.pump(this.input, tr);
  }

  private workerConfig(s: Settings) {
    return { prompt: modelPrompt(s.hint, s.bingo), endpointMs: Math.min(1500, Math.max(300, s.endpointMs)) };
  }

  private armAutoOff(s: Settings): void {
    if (this.offTimer) clearTimeout(this.offTimer);
    this.offTimer = null;
    this.offAt = null;
    if (s.autoOffHours > 0 && this.startedAt) {
      this.offAt = this.startedAt + s.autoOffHours * 3600_000;
      this.offTimer = setTimeout(() => void this.stop(`Turned itself off after ${s.autoOffHours} hour${s.autoOffHours === 1 ? "" : "s"}.`), Math.max(0, this.offAt - this.now()));
      this.offTimer.unref?.();
    }
  }

  /** Settings changed while on: the hint, bingo, the pause length and auto-off apply at once. */
  async reconfigure(): Promise<void> {
    if (this.state !== "on") return;
    const s = this.d.settings();
    this.style = { ...this.style, bingo: s.bingo, words: hintWords(s.hint) };
    this.tr?.configure(this.workerConfig(s));
    this.armAutoOff(s);
    this.emit("change");
  }

  private async pump(input: AudioIn, tr: Transcriber): Promise<void> {
    let dropped = false;
    let gotAudio = false;
    void input.ended.then((e) => {
      if (this.input !== input || this.state !== "on" || e.reason === "stopped") return;
      if (e.reason === "disconnected" && !gotAudio) this.coolUntil = this.now() + COOL_DOWN_MS;
      // The box's own words, exactly as they come; ours only when it sent none.
      const ours =
        e.reason === "disconnected"
          ? "The microphone input went away."
          : e.reason === "replaced"
            ? "Another app took the microphone."
            : "The microphone stopped working.";
      void this.stop(e.message || ours);
    });
    try {
      for await (const chunk of input.stream) {
        if (chunk.length) gotAudio = true;
        if (this.input !== input) break;
        if (!tr.write(chunk) && !dropped) {
          dropped = true;
          log.warn("session", "the speech model is falling behind; dropping audio");
        }
      }
    } catch {
      if (this.input === input && this.state === "on") void this.stop("The microphone stopped working.");
    }
  }

  private onMessage(m: WorkerMessage): void {
    if (m.type === "level") return void this.emit("level", { db: m.db, speech: m.speech });
    if (m.type === "error") {
      log.warn("session", "transcriber error", { message: m.message });
      return;
    }
    if (m.type !== "partial" && m.type !== "final") return;
    if (this.state !== "on") return;
    const text = styleCaption(m.text, this.style);
    const final = m.type === "final";
    if (final) {
      this.delays.push(m.delayMs);
      if (this.delays.length > 20) this.delays.shift();
    }
    const hadPartial = this.shownPartial.has(m.id);
    if (!text && !(final && hadPartial)) return;
    if (final) this.shownPartial.delete(m.id);
    else this.shownPartial.add(m.id);
    const c: Caption = { id: m.id, text, final, at: this.now() };
    for (const sink of this.d.sinks) {
      void sink.show(c).then((r) => {
        if (!r) return;
        const note = r.note ?? "";
        if (r.skipped.length || this.skipped.length || note !== this.note) {
          const changed = note !== this.note || JSON.stringify(r.skipped) !== JSON.stringify(this.skipped);
          this.skipped = r.skipped;
          this.note = note;
          if (changed) this.emit("change");
        }
      });
    }
    if (final) this.emit("change");
  }

  private fail(problem: string): void {
    this.problem = problem;
    this.source = "";
    this.set("off");
  }

  /**
   * Off. While waiting out a cool-down it cancels the start; while starting it returns at once
   * and the start ends "off" as soon as it can.
   */
  stop(problem = ""): Promise<void> {
    this.startWanted = false;
    if (this.state === "off") return Promise.resolve();
    if (this.state === "stopping") return this.stopping ?? Promise.resolve();
    if (this.state === "waiting") {
      this.stopWanted = true;
      this.wake?.();
      return this.starting ?? Promise.resolve();
    }
    if (this.state === "starting") {
      this.stopWanted = true;
      return Promise.resolve();
    }
    return this.shutDown(problem, true);
  }

  private shutDown(problem: string, wasOn: boolean): Promise<void> {
    const run: Promise<void> = this.close(problem, wasOn).finally(() => {
      if (this.stopping === run) this.stopping = null;
    });
    if (this.state !== "off") this.stopping = run;
    return run;
  }

  private async close(problem: string, wasOn: boolean): Promise<void> {
    this.set("stopping");
    if (this.offTimer) clearTimeout(this.offTimer);
    this.offTimer = null;
    const input = this.input;
    const tr = this.tr;
    this.input = null;
    this.tr = null;
    await input?.stop().catch(() => undefined);
    await tr?.stop().catch(() => undefined);
    tr?.removeAllListeners();
    // A start that was called off never showed anything, so there's nothing to clear.
    if (wasOn) await Promise.all(this.d.sinks.map((s) => s.clear().catch(() => undefined)));
    this.shownPartial.clear();
    this.problem = problem;
    this.startedAt = null;
    this.offAt = null;
    this.source = "";
    this.set("off");
    if (wasOn) {
      log.info("session", "captions off", { why: problem ? "problem" : "staff" });
    }
  }
}
