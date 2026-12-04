// HTTP helpers. The client is always served by the server (Vite proxies in dev). Under path
// routing (venue.example.com/captions/) every call carries the prefix (bgUrl).

import { bgUrl } from "@bargames/sdk/client";
import type { HostState, PublicState, Settings } from "@captions/shared";

const TOKEN_KEY = "captions.adminToken";

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage blocked: signed in until reload */
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token && path.startsWith("/api/admin")) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(bgUrl(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", credentials: "same-origin" });
  } catch {
    throw new ApiError("Can't reach the server. Check the connection and try again.", 0);
  }
  const json = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new ApiError(json?.error ?? `The server answered ${res.status}.`, res.status);
  return json as T;
}

export interface AuthStatus {
  setupNeeded: boolean;
  configured: boolean;
  broken: boolean;
  authenticated: boolean;
  minPasswordLength: number;
  venueLogin?: boolean;
  setupAllowed?: boolean;
}

export const api = {
  config: () => request<PublicState>("GET", "/api/config"),

  // Staff sign-in
  status: () => request<AuthStatus>("GET", "/api/admin/status"),
  setup: (password: string) => request<{ token: string }>("POST", "/api/admin/setup", { password }),
  login: (password: string) => request<{ token: string }>("POST", "/api/admin/login", { password }),
  logout: () => request("POST", "/api/admin/logout", {}),

  // Staff
  host: () => request<HostState>("GET", "/api/admin/host"),
  /** `replace`: take the microphone input from another app. */
  start: (replace = false) => request<{ ok: true; waiting?: boolean }>("POST", "/api/admin/start", replace ? { replace: true } : {}),
  stop: () => request("POST", "/api/admin/stop", {}),
  settings: (patch: Partial<Settings>) => request<{ settings: Settings }>("PUT", "/api/admin/settings", patch),
};
