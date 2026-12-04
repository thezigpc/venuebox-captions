// The box's Captions switch (captions_switch), Off during a start, and the cool-down after a
// microphone channel that never opened. Echo transcriber, pretend box.
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HostState } from "@captions/shared";
import { ECHO, fakeBox, pcm, startApp, until, type FakeBox, type TestApp } from "./fakes.js";

const HEADSET = "Anker's microphone channel didn't open. Try once more in a few seconds; if it keeps happening, reconnect it.";
const speech = () => Buffer.concat([pcm(1.2, true), pcm(1, false)]);

/** The echo worker, but the model takes `seconds` to load. */
async function slowWorker(seconds: number): Promise<string> {
  const file = path.join(os.tmpdir(), `captions-slow-${process.pid}-${seconds}.py`);
  await writeFile(file, `import runpy, sys, time\ntime.sleep(${seconds})\nsys.argv[0] = ${JSON.stringify(ECHO.script)}\nrunpy.run_path(sys.argv[0], run_name="__main__")\n`);
  return file;
}

/** Everything the app logs while `fn` runs. */
async function logged(fn: () => Promise<void>): Promise<string> {
  const out: string[] = [];
  const real = { out: process.stdout.write, err: process.stderr.write, log: console.log, info: console.info, warn: console.warn, error: console.error };
  const grab = (...a: unknown[]) => void out.push(a.map(String).join(" "));
  console.log = console.info = console.warn = console.error = grab;
  const tap = (stream: NodeJS.WriteStream, write: typeof process.stdout.write) =>
    ((chunk: unknown, ...rest: unknown[]) => (typeof chunk === "string" && out.push(chunk), (write as (...a: unknown[]) => boolean).call(stream, chunk, ...rest))) as typeof process.stdout.write;
  process.stdout.write = tap(process.stdout, real.out);
  process.stderr.write = tap(process.stderr, real.err);
  try {
    await fn();
  } finally {
    Object.assign(console, { log: real.log, info: real.info, warn: real.warn, error: real.error });
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
  return out.join("\n");
}

describe("the box's Captions switch", () => {
  let box: FakeBox;
  let t: TestApp;
  let offset = 0; // the fake clock: real time plus this
  const host = () => t.call<HostState>("GET", "/host");
  const on = () => box.command("captions_switch", { on: true });
  const off = () => box.command("captions_switch", { on: false });
  /** End the open microphone as the box does, and wait for captions to stop. */
  const end = async (message = HEADSET) => {
    box.end("disconnected", message);
    await until(async () => (await host()).state === "off", "off");
  };

  before(async () => {
    box = fakeBox();
    t = await startApp({ bg: box.bg, now: () => Date.now() + offset });
  });
  after(() => t.stop());
  afterEach(async () => {
    await t.call("POST", "/stop");
    await t.app.session.settled();
    offset += 60_000; // past any cool-down
    Object.assign(box, { busyInput: null, notAllowed: false, noInput: false, switchedOff: false });
    box.shows.length = 0;
  });

  test("on starts captions; on again changes nothing; off stops them; off again is fine", async () => {
    const before = box.listens.length;
    assert.deepEqual(await on(), { ok: true });
    assert.equal((await host()).state, "on");
    assert.deepEqual(await on(), { ok: true });
    assert.equal(box.listens.length, before + 1);
    assert.deepEqual(await off(), { ok: true });
    assert.equal((await host()).state, "off");
    assert.equal(box.listening(), false);
    assert.deepEqual(await off(), { ok: true });
  });

  test("not allowed, or no input: ok false with one sentence for staff", async () => {
    box.notAllowed = true;
    const r = await on();
    assert.equal(r.ok, false);
    assert.match(r.message!, /hasn't allowed Captions to hear the microphone.*Apps that listen or show captions"\)$/);
    assert.equal((await host()).problem, `${r.message}.`);
    box.notAllowed = false;
    box.noInput = true;
    assert.deepEqual(await on(), { ok: false, message: "That microphone input isn't there any more. Pick another one" });
  });

  test("never takes an input from another app", async () => {
    box.busyInput = "usb:1";
    const r = await on();
    assert.equal(r.ok, false);
    assert.match(r.message!, /Karaoke is using/);
    const h = await host();
    assert.equal(h.state, "off");
    assert.equal(h.takeOver, true);
  });

  test("a microphone channel that never opened: the next start waits out 30 s, then opens", async () => {
    await on();
    await end();
    assert.equal((await host()).problem, HEADSET);
    const listens = box.listens.length;
    const asked = Date.now();
    assert.deepEqual(await on(), { ok: true });
    assert.ok(Date.now() - asked < 1000, "answered at once");
    const h = await host();
    assert.equal(h.state, "waiting");
    assert.ok(h.waitUntil! - (Date.now() + offset) > 25_000);
    assert.deepEqual(await on(), { ok: true });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(box.listens.length, listens, "no listen during the wait");
    offset += 31_000;
    await until(async () => (await host()).state === "on", "on after the wait");
    assert.equal(box.listens.length, listens + 1);
    assert.equal((await host()).waitUntil, null);
  });

  test("the staff Start answers at once during the wait, and Stop or Off cancels it", async () => {
    for (const cancel of [() => t.call("POST", "/stop"), off]) {
      await on();
      await end();
      const listens = box.listens.length;
      assert.deepEqual(await t.call("POST", "/start"), { ok: true, waiting: true });
      await cancel();
      const h = await host();
      assert.equal(h.state, "off");
      assert.equal(h.problem, "");
      assert.equal(box.listens.length, listens);
      offset += 60_000;
    }
  });

  test("no wait after a microphone that had sent audio, and none after other endings", async () => {
    await on();
    box.say(speech());
    await until(() => box.shows.some((s) => s.final), "a caption");
    await end("The USB sound card went away.");
    await on();
    assert.equal((await host()).state, "on");
    box.end("error", "The input stopped working.");
    await until(async () => (await host()).state === "off", "off");
    await on();
    assert.equal((await host()).state, "on");
  });

  test("our own words only when the box sends none", async () => {
    for (const [reason, words] of [["disconnected", "The microphone input went away."], ["replaced", "Another app took the microphone."], ["error", "The microphone stopped working."]] as const) {
      await on();
      box.end(reason);
      await until(async () => (await host()).state === "off", "off");
      assert.equal((await host()).problem, words);
      offset += 60_000;
    }
  });

  test("captions switched off at the box: staff are told it isn't on the TVs", async () => {
    box.switchedOff = true;
    await t.call("POST", "/start");
    box.say(speech());
    await until(async () => (await host()).note !== "", "the note");
    const h = await host();
    assert.equal(h.target!.available, false);
    assert.equal(h.note, "Staff switched captions off at the box");
  });

  test("the log gets the switch and its outcome, never what was said; only settings are written", async () => {
    const out = await logged(async () => {
      await on();
      box.say(speech());
      await until(() => box.shows.some((s) => s.final), "a caption");
      await off();
    });
    assert.match(out, /captions switch on → ok/);
    assert.match(out, /captions switch off → ok/);
    assert.doesNotMatch(out, /Speech for/);
    const files = await readdir(t.dataDir);
    assert.deepEqual(files.filter((f) => f !== "admin.json" && f !== "settings.json"), []);
  });
});

describe("a slow start", () => {
  async function slow(seconds: number) {
    const box = fakeBox();
    const script = await slowWorker(seconds);
    const t = await startApp({ bg: box.bg, transcriber: { ...ECHO, script } });
    return {
      box,
      t,
      done: async () => {
        await t.stop();
        await rm(script, { force: true });
      },
    };
  }

  test("a model that takes 6 s: the switch answers ok within the box's 4 s, and it ends on", async () => {
    const { box, t, done } = await slow(6);
    try {
      const asked = Date.now();
      assert.deepEqual(await box.command("captions_switch", { on: true }), { ok: true });
      const took = Date.now() - asked;
      assert.ok(took >= 2900 && took < 4000, `answered in ${took} ms`);
      assert.equal(t.app.session.state, "starting");
      assert.deepEqual(await box.command("captions_switch", { on: true }), { ok: true });
      await until(() => t.app.session.state === "on", "on", 10_000);
      assert.equal(box.listens.length, 1);
    } finally {
      await done();
    }
  });

  test("Off during a start: ends off, the microphone closed, nothing shown", async () => {
    const { box, t, done } = await slow(1.5);
    try {
      for (const off of [() => box.command("captions_switch", { on: false }), () => t.call("POST", "/stop")]) {
        const starting = box.command("captions_switch", { on: true });
        await until(() => box.listening(), "the microphone open");
        const asked = Date.now();
        await off();
        assert.ok(Date.now() - asked < 1000, "Off answers at once");
        box.say(speech());
        assert.deepEqual(await starting, { ok: true });
        await t.app.session.settled();
        assert.equal(t.app.session.state, "off");
        assert.equal(t.app.session.problem, "");
        assert.equal(box.listening(), false);
        assert.deepEqual(box.shows, []);
      }
    } finally {
      await done();
    }
  });

  test("Off then On again during a start: the latest wins", async () => {
    const { box, t, done } = await slow(1);
    try {
      const first = box.command("captions_switch", { on: true });
      await until(() => box.listening(), "the microphone open");
      await box.command("captions_switch", { on: false });
      await box.command("captions_switch", { on: true });
      await first;
      assert.equal(t.app.session.state, "on");
      assert.equal(box.listens.length, 1);
    } finally {
      await done();
    }
  });

  test("On while a stop is under way starts again; the app closes cleanly during a start", async () => {
    const { box, t, done } = await slow(0.5);
    try {
      await box.command("captions_switch", { on: true });
      const stopping = t.app.session.stop();
      assert.equal(t.app.session.state, "stopping");
      assert.deepEqual(await box.command("captions_switch", { on: true }), { ok: true });
      await stopping;
      assert.equal(t.app.session.state, "on");
      await t.app.session.stop();
      void t.app.session.start();
    } finally {
      await done();
      assert.equal(t.app.session.state, "off");
      assert.equal(box.listening(), false);
    }
  });
});
