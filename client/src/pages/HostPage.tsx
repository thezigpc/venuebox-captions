// routes.host and routes.admin: Start / Stop, where the sound comes from, which TVs show the
// bar, the vocabulary hint, and (on /admin) the rest of the settings. A live preview shows
// what the TVs show; a level meter shows whether the box hears anything.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { io } from "socket.io-client";
import { basePath } from "@bargames/gamekit/client";
import { captionScale, lastLines, type HostState, type Settings } from "@captions/shared";
import { api, getToken } from "../api";
import { Notice, StaffGate, useAct } from "../components/StaffGate";
import { useLive } from "../live";
import { useVenue } from "../useVenue";

function useLevel(on: boolean) {
  const [level, setLevel] = useState<{ db: number; speech: boolean } | null>(null);
  useEffect(() => {
    if (!on) return setLevel(null);
    const s = io("/staff", { path: `${basePath()}/socket.io`, transports: ["websocket", "polling"], auth: { token: getToken() } });
    s.on("level", setLevel);
    return () => void s.close();
  }, [on]);
  return level;
}

function Meter({ level }: { level: { db: number; speech: boolean } | null }) {
  const pct = level ? Math.max(0, Math.min(100, ((level.db + 60) / 60) * 100)) : 0;
  return (
    <div className="meter" title={level ? `${level.db} dB` : "No sound"}>
      <div className={`meter-fill${level?.speech ? " is-speech" : ""}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Whole seconds until `until` (the box's clock), counting down. */
function useSecondsLeft(until: number | null): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [until]);
  // The cool-down is 30 s at most; a tablet with a wrong clock mustn't show anything else.
  return until === null ? 0 : Math.max(0, Math.min(30, Math.ceil((until - now) / 1000)));
}

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function Host({ admin, signOut, recheck }: { admin: boolean; signOut: () => void; recheck: () => void }) {
  const [h, setH] = useState<HostState | null>(null);
  const reload = useCallback(async () => setH(await api.host()), []);
  const { act, notice, setNotice } = useAct(reload, recheck);
  const live = useLive({ keep: 4 });
  const level = useLevel(h?.state === "on");
  const [hint, setHint] = useState<string | null>(null);
  const left = useSecondsLeft(h?.waitUntil ?? null);

  useEffect(() => {
    void reload().catch(() => undefined);
    const t = setInterval(() => void reload().catch(() => undefined), 3000);
    return () => clearInterval(t);
  }, [reload]);
  useEffect(() => void reload().catch(() => undefined), [live.on, reload]);

  if (!h) return <p className="muted center-page">Loading…</p>;
  const s = h.settings;
  const save = (patch: Partial<Settings>, ok?: string) => act(() => api.settings(patch), ok);
  const on = h.state === "on";
  const waiting = h.state === "waiting";
  const busy = h.state === "starting" || h.state === "stopping" || waiting;
  const blocked = h.target?.available === false;
  const start = async (replace = false) => {
    let later = false;
    const ok = await act(async () => void (later = Boolean((await api.start(replace)).waiting)));
    if (ok && !later) setNotice({ text: "Captions are on.", error: false });
  };
  const canHear = h.box.listen || h.inputs.length > 0;
  const scale = captionScale(h.style);
  const preview = lastLines([...live.lines, ...(live.current ? [live.current] : [])].map((c) => c.text).join(" "), Math.round(48 / scale), 2);
  const submitHint = (e: FormEvent) => {
    e.preventDefault();
    if (hint !== null) void save({ hint }, "Saved.").then(() => setHint(null));
  };

  return (
    <main className="page">
      <header className="page-head">
        <h1>{h.name}</h1>
        <button className="link" onClick={signOut}>
          Sign out
        </button>
      </header>
      <Notice notice={notice} onClose={() => setNotice(null)} />

      {blocked && (
        <section className="card alert" role="alert">
          <b>The box isn't showing captions on the TVs right now</b>
          <p>{(on && h.note) || "The Captions card on the box's TVs & Devices page says why (the switch, the microphone, or the venue's permission)."}</p>
        </section>
      )}

      <section className="card big-control">
        <div className="status-row">
          <span className={`pill ${on ? (blocked ? "pill-blocked" : "pill-on") : ""}`}>
            {waiting ? "Waiting…" : h.state === "starting" ? "Starting…" : h.state === "stopping" ? "Stopping…" : on ? (blocked ? "On, not on the TVs" : "On") : "Off"}
          </span>
          {on && h.source && <span className="muted">Listening to {h.source}</span>}
        </div>
        {on ? (
          <button className="danger huge" disabled={busy} onClick={() => void act(() => api.stop(), "Captions are off.")}>
            Stop captions
          </button>
        ) : (
          <button className="primary huge" disabled={busy || !canHear} onClick={() => void start()}>
            Start captions
          </button>
        )}
        {waiting && (
          <div className="row">
            <p>Waiting for the headset to be ready ({left}s)…</p>
            <button onClick={() => void act(() => api.stop(), "Cancelled.")}>Cancel</button>
          </div>
        )}
        {h.problem && <p className="error">{h.problem}</p>}
        {!on && !busy && h.takeOver && (
          <button onClick={() => void start(true)}>
            Use it anyway (stops the other app's listening)
          </button>
        )}
        {h.box.onBox && <p className="small muted">Staff can also turn captions on and off from the box's TVs &amp; Devices page.</p>}
        {!canHear && <p className="muted">Captions need a Venuebox with a microphone input.</p>}
        {h.box.onBox && h.inputs.length === 0 && (
          <p className="muted">
            The box has no microphone input set up yet. Plug a USB sound card (from the mixer) into the box and name it under
            Settings → Connected devices.
          </p>
        )}
        {on && (
          <>
            <Meter level={level} />
            <div className={`preview${h.style.caps ? " caps" : ""}`} style={{ ["--cap-scale" as string]: scale }} aria-live="polite">
              {preview.length ? preview.map((l, i) => <div key={i}>{l}</div>) : <span className="muted">Waiting for the host to speak…</span>}
            </div>
            <p className="small muted">
              {h.delayMs !== null && <>About {(h.delayMs / 1000).toFixed(1)} s behind her voice · </>}
              {h.engine && <>{h.engine.model} · </>}
              {h.offAt ? <>turns itself off at {time(h.offAt)}</> : <>stays on until you stop it</>}
            </p>
            {h.note && !blocked && <p className="small warn">{h.note}</p>}
            {h.skipped.length > 0 && (
              <p className="small warn">
                Not showing on: {h.skipped.map((k) => `${h.target?.tvs.find((t) => t.id === k.tv)?.name ?? (k.tv === "all" ? "the TVs" : k.tv)} (${k.reason})`).join(", ")}
              </p>
            )}
          </>
        )}
        {h.box.onBox && !h.box.show && (
          <p className="small muted">This box can't draw captions over other apps. Put this app's TV page on a TV to show them.</p>
        )}
      </section>

      <section className="card">
        <h2>Sound</h2>
        {h.inputs.length ? (
          <label>
            Listen to
            <select value={s.input ?? ""} onChange={(e) => void save({ input: e.target.value || null })}>
              <option value="">The venue's default input</option>
              {h.inputs.map((i) => (
                <option key={i.id} value={i.id} disabled={!i.available}>
                  {i.name}
                  {i.default ? " (default)" : ""}
                  {i.available ? "" : " (not connected)"}
                  {i.busy ? " (another app is using it)" : ""}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="muted small">No microphone inputs. The venue sets them up in the box's Settings → Connected devices.</p>
        )}
        {on && s.input !== null && <p className="small muted">A different input takes effect next time you start.</p>}
      </section>

      <section className="card">
        <h2>TVs</h2>
        <TvStatus h={h} />
      </section>

      <section className="card">
        <h2>Words to get right</h2>
        <form onSubmit={submitHint} className="stack">
          <textarea
            rows={3}
            maxLength={1000}
            placeholder="Names and words, separated by commas: Sarah, Kava Kai, blackout"
            value={hint ?? s.hint}
            onChange={(e) => setHint(e.target.value)}
          />
          <div className="row">
            <button className="primary" disabled={hint === null || hint === s.hint}>
              Save words
            </button>
            {hint !== null && (
              <button type="button" className="link" onClick={() => setHint(null)}>
                Cancel
              </button>
            )}
          </div>
        </form>
        <label className="check">
          <input type="checkbox" checked={s.bingo} onChange={(e) => void save({ bingo: e.target.checked })} />
          Bingo: write calls as "B-12" and fix the letter from the number
        </label>
      </section>

      {admin && (
        <section className="card">
          <h2>Settings</h2>
          <label>
            Turn off by itself after
            <select value={s.autoOffHours} onChange={(e) => void save({ autoOffHours: Number(e.target.value) })}>
              {[1, 2, 3, 4, 6, 8, 12].map((n) => (
                <option key={n} value={n}>
                  {n} hour{n === 1 ? "" : "s"}
                </option>
              ))}
              <option value={0}>Never</option>
            </select>
          </label>
          <label>
            End a caption line after a pause of
            <select value={s.endpointMs} onChange={(e) => void save({ endpointMs: Number(e.target.value) })}>
              {[300, 400, 500, 700, 1000, 1500].map((n) => (
                <option key={n} value={n}>
                  {(n / 1000).toFixed(1)} s{n === 500 ? " (default)" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={s.phones} onChange={(e) => void save({ phones: e.target.checked })} />
            Guests can follow the captions on their phones (this app's guest page)
          </label>
          {!h.box.onBox && (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const v = new FormData(e.currentTarget).get("name");
                void save({ name: String(v ?? "") }, "Saved.");
              }}
            >
              <label>
                Name
                <input name="name" defaultValue={s.name} maxLength={60} placeholder="Captions" />
              </label>
              <button>Save name</button>
            </form>
          )}
          <p className="small muted">
            Privacy: captions are shown and never stored or logged, and no audio is kept. It listens only while it's on.
            {" "}Swear words are masked unless the venue's content setting is "adult".
          </p>
        </section>
      )}
    </main>
  );
}

export function HostPage({ admin }: { admin: boolean }) {
  useVenue();
  return <StaffGate title="Captions · staff">{(signOut, recheck) => <Host admin={admin} signOut={signOut} recheck={recheck} />}</StaffGate>;
}

/** Where captions show. The box decides (box 0.42.0): the venue's caption TVs, plus TVs showing a room whose host turned captions on. */
function TvStatus({ h }: { h: HostState }) {
  if (!h.box.onBox) return <p className="muted small">Off a box: open this app's TV page (/tv) on a screen.</p>;
  if (!h.target) return <p className="muted small">The box didn't say which TVs show captions.</p>;
  const where = "the box's Settings → Connected devices → Where captions show (or tap a TV on TVs & Devices → Captions on this TV)";
  return (
    <>
      {h.target.tvs.length ? (
        <p>{h.target.available ? "Captions show on:" : "TVs set for captions:"} {h.target.tvs.map((t) => t.name).join(", ")}</p>
      ) : (
        <p className="warn">No TV is set to show captions. The venue picks them under {where}.</p>
      )}
      <p className="small muted">
        {h.target.following ? "Includes the TVs showing a game whose host turned captions on. " : ""}
        To change the TVs, use {where}.
      </p>
    </>
  );
}
