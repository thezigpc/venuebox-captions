// The whole path with the echo transcriber: microphone → model → styled caption → TVs, and
// the privacy rules (nothing written but settings, runs only while on).
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { io as ioClient } from "socket.io-client";
import type { Caption, HostState } from "@captions/shared";
import { fakeBox, pcm, startApp, until, wav, type FakeBox, type TestApp } from "./fakes.js";
import { cleanSettings } from "../src/store.js";

describe("standalone, no microphone", () => {
  let t: TestApp;
  before(async () => (t = await startApp()));
  after(() => t.stop());

  test("health, config and the staff API's lock", async () => {
    assert.equal((await t.get("/health")).status, 200);
    assert.deepEqual(await (await t.get("/api/config")).json(), { name: "Captions", on: false, phones: false, style: {} });
    for (const p of ["/api/admin/host"]) assert.equal((await t.get(p)).status, 401);
    assert.equal((await t.send("POST", "/api/admin/start", {})).status, 401);
  });

  test("Start says what the box is missing", async () => {
    const r = await t.send("POST", "/api/admin/start", {}, t.token);
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { error: string }).error, /box 0\.40\.0/);
    const h = await t.call<HostState>("GET", "/host");
    assert.equal(h.state, "off");
    assert.deepEqual(h.box, { onBox: false, listen: false, show: false });
  });
});

describe("on a box with a microphone and the caption bar", () => {
  let box: FakeBox;
  let t: TestApp;
  before(async () => {
    box = fakeBox();
    t = await startApp({ bg: box.bg });
  });
  after(() => t.stop());
  afterEach(async () => {
    await t.call("POST", "/stop");
    box.shows.length = 0;
    box.events.length = 0;
  });

  test("staff see the inputs, the TVs and what the box can do", async () => {
    const h = await t.call<HostState>("GET", "/host");
    assert.equal(h.name, "Captions (box)");
    assert.deepEqual(h.box, { onBox: true, listen: true, show: true });
    assert.deepEqual(h.inputs.map((i) => i.name), ["Mixer line in", "Wireless mic"]);
    assert.deepEqual(h.target, { tvs: [{ id: "tv1", name: "Bar TV" }], following: false, available: true });
    assert.deepEqual(h.style, {});
  });

  test("speech becomes a caption on the TVs; Stop clears it and closes the microphone", async () => {
    await t.call("PUT", "/settings", { input: "usb:2" });
    await t.call("POST", "/start");
    assert.deepEqual(box.listens.at(-1), { input: "usb:2", sampleRate: 16000, channels: 1, format: "s16le" });
    assert.deepEqual(box.events, []); // the box emits captions_on itself
    const h = await t.call<HostState>("GET", "/host");
    assert.equal(h.state, "on");
    assert.equal(h.source, "Wireless mic");
    assert.deepEqual(h.engine, { name: "echo", model: "none" });

    box.say(Buffer.concat([pcm(0.5, false), pcm(1.5, true), pcm(1, false)]));
    await until(() => box.shows.some((s) => s.final), "a final caption");
    const fin = box.shows.find((s) => s.final)!;
    assert.match(fin.text, /^Speech for 2\.\d seconds\.$/);
    assert.equal(fin.tvs, undefined); // the box decides the TVs
    assert.notEqual((await t.call<HostState>("GET", "/host")).delayMs, null);

    const clears = box.clears;
    await t.call("POST", "/stop");
    assert.equal(box.clears, clears + 1);
    assert.deepEqual(box.events, []);
    assert.equal((await t.call<HostState>("GET", "/host")).state, "off");
  });

  test("an unplugged input stops captions and tells staff why", async () => {
    await t.call("POST", "/start");
    box.say(pcm(0.2, false)); // it had been sending, so no cool-down follows
    await new Promise((r) => setTimeout(r, 50));
    box.end("disconnected", "The USB sound card went away.");
    await until(async () => (await t.call<HostState>("GET", "/host")).state === "off", "stop");
    const h = await t.call<HostState>("GET", "/host");
    assert.equal(h.problem, "The USB sound card went away."); // the box's words, as they come
  });

  test("the TVs and the app's own TV page get the same caption", async () => {
    const tv = ioClient(t.url + "/live", { transports: ["websocket"] });
    const got: Caption[] = [];
    tv.on("caption", (c: Caption) => got.push(c));
    await new Promise<void>((r) => tv.on("connect", () => r()));
    await t.call("POST", "/start");
    box.say(Buffer.concat([pcm(1.2, true), pcm(1, false)]));
    await until(() => got.some((c) => c.final), "the page's caption");
    assert.equal(got.find((c) => c.final)!.text, box.shows.find((s) => s.final)!.text);
    tv.close();
  });

  test("phones follow along only when staff allow it", async () => {
    const tryPhone = () =>
      new Promise<string>((resolve) => {
        const s = ioClient(t.url + "/live", { transports: ["websocket"], auth: { phone: true } });
        s.on("closed", () => (s.close(), resolve("closed")));
        s.on("state", () => setTimeout(() => (s.connected ? (s.close(), resolve("open")) : resolve("closed")), 100));
      });
    assert.equal(await tryPhone(), "closed");
    await t.call("PUT", "/settings", { phones: true });
    assert.equal(await tryPhone(), "open");
    await t.call("PUT", "/settings", { phones: false });
  });

  test("auto-off is set from the settings", async () => {
    await t.call("PUT", "/settings", { autoOffHours: 2 });
    await t.call("POST", "/start");
    const h = await t.call<HostState>("GET", "/host");
    assert.equal(h.offAt! - h.startedAt!, 2 * 3600_000);
  });

  test("TVs the box skipped are shown to staff", async () => {
    box.skip = [{ tv: "tv1", reason: "video playing" }];
    await t.call("POST", "/start");
    box.say(Buffer.concat([pcm(1.2, true), pcm(1, false)]));
    await until(async () => (await t.call<HostState>("GET", "/host")).skipped.length === 1, "skipped");
    box.skip = [];
  });

  test("no TV set to show captions: staff see the box's note", async () => {
    box.captionTvs = [];
    assert.deepEqual((await t.call<HostState>("GET", "/host")).target, { tvs: [], following: false, available: true });
    await t.call("POST", "/start");
    box.say(Buffer.concat([pcm(1.2, true), pcm(1, false)]));
    await until(async () => /No TV is set/.test((await t.call<HostState>("GET", "/host")).note), "the note");
    box.captionTvs = ["tv1"];
  });

  test("the venue's caption style reaches the staff preview and the TV page", async () => {
    box.style = { caps: true, size: "large" };
    const tv = ioClient(t.url + "/live", { transports: ["websocket"] });
    const states: { style?: unknown }[] = [];
    tv.on("state", (s: { style?: unknown }) => states.push(s));
    await new Promise<void>((r) => tv.on("connect", () => r()));
    assert.deepEqual((await t.call<HostState>("GET", "/host")).style, { caps: true, size: "large" });
    await until(() => states.some((s) => JSON.stringify(s.style) === '{"caps":true,"size":"large"}'), "the style pushed to the TV page");
    assert.deepEqual(((await (await t.get("/api/config")).json()) as { style: unknown }).style, { caps: true, size: "large" });
    tv.close();
    box.style = {};
    await t.call("GET", "/host");
  });

  test("an input another app holds: staff can take it over", async () => {
    await t.call("PUT", "/settings", { input: "usb:2" });
    box.busyInput = "usb:2";
    const r = await t.send("POST", "/api/admin/start", {}, t.token);
    assert.equal(r.status, 409);
    const body = (await r.json()) as { error: string; takeOver: boolean };
    assert.match(body.error, /Karaoke is using Wireless mic/);
    assert.equal(body.takeOver, true);
    assert.equal((await t.call<HostState>("GET", "/host")).takeOver, true);
    await t.call("POST", "/start", { replace: true });
    assert.equal(box.listens.at(-1)!.replace, true);
    const h = await t.call<HostState>("GET", "/host");
    assert.equal(h.state, "on");
    assert.equal(h.takeOver, false);
    box.busyInput = null;
    await t.call("PUT", "/settings", { input: null });
  });

  test("another app showing captions is shown to staff", async () => {
    box.captionsBusy = true;
    await t.call("POST", "/start");
    box.say(Buffer.concat([pcm(1.2, true), pcm(1, false)]));
    await until(async () => (await t.call<HostState>("GET", "/host")).skipped.some((s) => /Another app/.test(s.reason)), "skipped: busy");
    box.captionsBusy = false;
  });

  test("nothing but settings is ever written", async () => {
    await t.call("POST", "/start");
    box.say(Buffer.concat([pcm(1.2, true), pcm(1, false)]));
    await until(() => box.shows.some((s) => s.final), "a caption");
    await t.call("POST", "/stop");
    const files = (await readdir(t.dataDir)).sort();
    assert.deepEqual(files.filter((f) => f !== "admin.json"), ["settings.json"]);
  });
});

describe("development test file as the microphone", () => {
  let t: TestApp;
  before(async () => {
    const f = path.join(os.tmpdir(), `captions-test-${process.pid}.wav`);
    await writeFile(f, wav(Buffer.concat([pcm(0.5, false), pcm(1, true), pcm(1, false)])));
    t = await startApp({ testWav: f, testWavSpeed: 4 });
  });
  after(() => t.stop());

  test("captions reach the TV page standalone", async () => {
    const tv = ioClient(t.url + "/live", { transports: ["websocket"] });
    const got: Caption[] = [];
    tv.on("caption", (c: Caption) => got.push(c));
    await t.call("POST", "/start");
    assert.equal((await t.call<HostState>("GET", "/host")).source, "Test file (development)");
    await until(() => got.some((c) => c.final), "a caption from the file", 8000);
    tv.close();
    await t.call("POST", "/stop");
  });
});

test("settings from outside are cleaned", () => {
  const s = cleanSettings({ input: "../../x y", tvs: ["tv1"], endpointMs: 99999, autoOffHours: -3, hint: "x".repeat(5000), bingo: "yes" } as Parameters<typeof cleanSettings>[0]);
  assert.equal(s.input, null);
  assert.equal("tvs" in s, false); // 0.1.2's TV choice is dropped: the box decides
  assert.equal(s.endpointMs, 1500);
  assert.equal(s.autoOffHours, 0);
  assert.equal(s.hint.length, 1000);
  assert.equal(s.bingo, true);
});
