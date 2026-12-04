// Types shared by the server and the pages.

export const DEFAULT_NAME = "Captions";

/** One caption line as it travels to the pages (and to the box). Never stored. */
export interface Caption {
  /** Utterance id: a partial is replaced by the next one with the same id, a final commits it. */
  id: string;
  text: string;
  final: boolean;
  at: number;
}

export interface Settings {
  /** The box input to listen on; null = the venue's default input. */
  input: string | null;
  /** Vocabulary hint: names and words to get right, comma-separated. */
  hint: string;
  /** Bingo calls written "B-12", with the column letter fixed from the number. */
  bingo: boolean;
  /** Turn off by itself after this many hours (0 = never). */
  autoOffHours: number;
  /** Silence that ends a caption line, in ms (300-1500). Shorter = sooner, choppier. */
  endpointMs: number;
  /** Guests can follow along on their phones (the app's guest page). Off by default. */
  phones: boolean;
  /** Standalone name (the venue's rename wins on a box). */
  name: string;
}

export const DEFAULT_SETTINGS: Settings = {
  input: null,
  hint: "",
  bingo: true,
  autoOffHours: 4,
  endpointMs: 500,
  phones: false,
  name: "",
};

export interface InputChoice {
  id: string;
  name: string;
  kind: string;
  available: boolean;
  default: boolean;
  /** Another app is listening to it now. */
  busy?: boolean;
}

/** The venue's caption style (box 0.42.0, SDK 0.29.1): the box draws its bar with it, and the app's own caption views match. */
export interface VenueStyle {
  caps?: boolean;
  size?: "small" | "medium" | "large";
}

/** Font scale for a caption size: small ≈ 0.75×, large ≈ 1.4×. */
export const captionScale = (s: VenueStyle | undefined): number => (s?.size === "small" ? 0.75 : s?.size === "large" ? 1.4 : 1);

export interface TvChoice {
  id: string;
  name: string;
}

/** What the box offers this app (box 0.40.0 / SDK 0.28.0 add listen and captions). */
export interface BoxAbilities {
  onBox: boolean;
  /** bg.audio.listen: the box's microphone inputs. */
  listen: boolean;
  /** bg.captions.show: the box draws the bar on its TVs. */
  show: boolean;
}

/** "waiting": a start that is waiting out the cool-down after a microphone channel didn't open. */
export type RunState = "off" | "waiting" | "starting" | "on" | "stopping";

export interface HostState {
  name: string;
  state: RunState;
  startedAt: number | null;
  /** When it turns itself off (auto-off), ms epoch. */
  offAt: number | null;
  /** While state is "waiting": when the start carries on, ms epoch. */
  waitUntil: number | null;
  /** Why it stopped or can't start, in plain words. */
  problem: string;
  /** The problem is another app holding the input: staff may take it over (Start with replace). */
  takeOver: boolean;
  settings: Settings;
  box: BoxAbilities;
  inputs: InputChoice[];
  /**
   * Where the box puts captions (box 0.42.0 decides: TVs the venue switched on, plus TVs
   * showing a room whose host turned captions on). null off a box or when it didn't answer.
   * `available` false: the box can't caption now (staff switched captions or the mic off, no
   * mic, not allowed); true when an older box leaves it out.
   */
  target: { tvs: TvChoice[]; following: boolean; available: boolean } | null;
  /** The venue's caption style, for the preview. */
  style: VenueStyle;
  /** The box's note when it showed nothing ("No TV is set to show captions…"). */
  note: string;
  /** Where the audio comes from right now ("USB line in", "Test file"). */
  source: string;
  engine: { name: string; model: string } | null;
  /** Speech end → caption on screen, median of the last 20 lines, ms. Numbers only. */
  delayMs: number | null;
  /** TVs the box skipped last time, with its reason ("video playing"). */
  skipped: { tv: string; reason: string }[];
}

export interface PublicState {
  name: string;
  on: boolean;
  phones: boolean;
  style: VenueStyle;
}
