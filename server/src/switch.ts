// The box's Captions switch (box 0.49.0, SDK 0.31.0: manifest captions.switch). On is what the
// staff On button does, without ever taking an input from another app; Off is Off. The box
// gives up after 4 s, so we answer within 3 and let a slow start or stop carry on.

import type { CommandResult } from "@bargames/sdk/server";
import { log } from "@bargames/gamekit/server";
import type { RunState } from "@captions/shared";
import type { Session } from "./session.js";

export const SWITCH_ANSWER_MS = 3000;

/** True when `work` finished in time; false when the timer won (the work carries on). */
async function within(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((r) => (timer = setTimeout(() => r(false), ms)));
  try {
    return await Promise.race([work.then(() => true as const), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function turnOn(session: Session): Promise<CommandResult> {
  const state = (): RunState => session.state;
  if (state() === "on") return { ok: true };
  const coming = state() === "starting";
  const work = session.start();
  // Already starting, or waiting out the cool-down: answer at once; the staff page shows how it goes.
  if (coming || state() === "waiting") {
    void work.catch(() => undefined);
    return { ok: true };
  }
  if (!(await within(work, SWITCH_ANSWER_MS))) return { ok: true };
  // A start that was called off meanwhile ends "off" with no problem: not a failure.
  if (state() === "on" || !session.problem) return { ok: true };
  // The box puts "Captions couldn't start: " in front, and adds its own punctuation.
  return { ok: false, message: session.problem.replace(/\.$/, "") };
}

async function turnOff(session: Session): Promise<CommandResult> {
  await within(session.stop(), SWITCH_ANSWER_MS);
  return { ok: true };
}

export async function captionsSwitch(session: Session, on: boolean): Promise<CommandResult> {
  const r = on ? await turnOn(session) : await turnOff(session);
  log.info("switch", `captions switch ${on ? "on" : "off"} → ${r.ok ? "ok" : "couldn't start"}`, { state: session.state });
  return r;
}
