// settings.json in DATA_DIR: the only thing this app writes. No captions, no audio.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_SETTINGS, type Settings } from "@captions/shared";

const ID_RE = /^[\w:.\-]{1,120}$/;

/** Settings from untrusted input (the admin's PUT, or an old file): keep what's valid. */
export function cleanSettings(patch: Partial<Record<keyof Settings, unknown>>, base: Settings = DEFAULT_SETTINGS): Settings {
  const s: Settings = { ...base };
  if ("input" in patch) s.input = typeof patch.input === "string" && ID_RE.test(patch.input) ? patch.input : null;
  if ("tvs" in patch) {
    const t = patch.tvs;
    s.tvs = t === "all" ? "all" : Array.isArray(t) ? [...new Set(t.filter((x): x is string => typeof x === "string" && ID_RE.test(x)))].slice(0, 64) : s.tvs;
  }
  if (typeof patch.hint === "string") s.hint = patch.hint.slice(0, 1000);
  if (typeof patch.bingo === "boolean") s.bingo = patch.bingo;
  if (typeof patch.phones === "boolean") s.phones = patch.phones;
  if (typeof patch.name === "string") s.name = patch.name.trim().slice(0, 60);
  const n = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback);
  if ("autoOffHours" in patch) s.autoOffHours = n(patch.autoOffHours, 0, 12, s.autoOffHours);
  if ("endpointMs" in patch) s.endpointMs = n(patch.endpointMs, 300, 1500, s.endpointMs);
  return s;
}

export class Store {
  settings: Settings = { ...DEFAULT_SETTINGS };
  private readonly file: string;

  constructor(private readonly dir: string) {
    this.file = path.join(dir, "settings.json");
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    try {
      this.settings = cleanSettings(JSON.parse(await readFile(this.file, "utf8")) as Partial<Settings>);
    } catch {
      this.settings = { ...DEFAULT_SETTINGS };
    }
  }

  async save(): Promise<void> {
    const tmp = this.file + ".tmp";
    await writeFile(tmp, JSON.stringify(this.settings, null, 2));
    await rename(tmp, this.file);
  }
}
