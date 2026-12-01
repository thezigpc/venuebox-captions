// Drives a running app (behind the mock box) like staff and a TV would: sign in, start, and
// print the captions the TV page gets for N seconds, then stop. For synthetic test audio
// only: it prints what was said.
//   GW=http://localhost:7480/captions PW=<ADMIN_PASSWORD> SECS=60 npx tsx server/test/tools/drive-live.ts
import { io } from "socket.io-client";
import type { Caption, HostState } from "@captions/shared";

const GW = process.env.GW ?? "http://localhost:7480/captions";
const PW = process.env.PW ?? "";
if (!PW) throw new Error("Set PW to the admin password you started the app with (ADMIN_PASSWORD).");
const SECS = Number(process.env.SECS ?? 60);

const login = await fetch(`${GW}/api/admin/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: PW }) });
const { token } = (await login.json()) as { token: string };
const call = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(`${GW}/api/admin${p}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(JSON.stringify(j));
  return j;
};

await call("PUT", "/settings", { hint: process.env.HINT ?? "Sarah, blackout", bingo: true });
const url = new URL(GW);
const tv = io(`${url.origin}/live`, { path: `${url.pathname.replace(/\/$/, "")}/socket.io`, transports: ["websocket"] });
const t0 = Date.now();
let partials = 0;
tv.on("caption", (c: Caption) => {
  if (!c.final) return void partials++;
  console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s  ${c.text}`);
});
const started = Date.now();
await call("POST", "/start");
console.log(`started in ${Date.now() - started} ms (model load)`);
await new Promise((r) => setTimeout(r, SECS * 1000));
const h = (await call("GET", "/host")) as HostState;
console.log(`\npartials: ${partials}; median delay (speech end → text): ${h.delayMs} ms; engine ${h.engine?.name} ${h.engine?.model}`);
await call("POST", "/stop");
tv.close();
