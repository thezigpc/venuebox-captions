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

  /** `replace`: take the input from another app (staff confirmed it). */
  async start(o: { replace?: boolean } = {}): Promise<void> {
    if (this.state !== "off") return;
    this.problem = "";
    this.takeOver = false;
    this.skipped = [];
    this.note = "";
    this.delays = [];
    this.set("starting");
    const s = this.d.settings();
    this.style = { bingo: s.bingo, family: await this.d.family(), words: hintWords(s.hint) };
    try {
      this.input = await this.d.input().open(s.input, o.replace ?? false);
      this.source = this.input.label;
    } catch (err) {
      this.takeOver = err instanceof InputError && err.busy;
      return this.fail(err instanceof InputError ? err.message : "The microphone didn't open.");
    }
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
      return this.fail(err instanceof Error ? err.message : "The speech model didn't start.");
    }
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
    void input.ended.then((e) => {
      if (this.input !== input || this.state !== "on" || e.reason === "stopped") return;
      const why =
        e.reason === "disconnected"
          ? "The microphone input went away (unplugged?)."
          : e.reason === "replaced"
            ? "Another app took the microphone."
            : "The microphone stopped working.";
      void this.stop(`${why} ${e.message ?? ""}`.trim());
    });
    try {
      for await (const chunk of input.stream) {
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

  async stop(problem = ""): Promise<void> {
    if (this.state === "off" || this.state === "stopping") return;
    const wasOn = this.state === "on";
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
    await Promise.all(this.d.sinks.map((s) => s.clear().catch(() => undefined)));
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
