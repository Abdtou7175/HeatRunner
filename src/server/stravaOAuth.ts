import crypto from "node:crypto";

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

export interface StravaSessionEntry {
  accessToken: string;
  refreshToken: string;
  expiresAtEpochSec: number;
  athleteName: string;
  athleteAvatarUrl?: string | null;
  scope: string;
  sessionExpiresAt: number;
}

export function sanitizeStravaAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const globalStore = globalThis as typeof globalThis & {
  __stravaPendingStates?: Map<string, PendingStateEntry>;
  __stravaSessions?: Map<string, StravaSessionEntry>;
};

const pendingStates = (globalStore.__stravaPendingStates ??= new Map());
const sessions = (globalStore.__stravaSessions ??= new Map());

export const STATE_COOKIE_NAME = "oauth_state_nonce";
export const SESSION_COOKIE_NAME = "oauth_session";

export function getAppUrl(): string {
  const raw = process.env["APP_URL"] || "http://localhost:3000";
  return raw.replace(/\/+$/, "");
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function getCallbackDomain(): string {
  return new URL(getAppUrl()).host;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  return Boolean(originHeader && originHeader === getExpectedOrigin());
}

export function getRedirectUri(callbackPath = "/auth/callback"): string {
  return `${getAppUrl()}${callbackPath}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function createOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString("hex");
  const nonce = crypto.randomBytes(32).toString("hex");
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, "utf8");
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), "utf8");
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function saveStravaSession(
  sessionId: string,
  data: Omit<StravaSessionEntry, "sessionExpiresAt">
): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.sessionExpiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  sessions.set(sessionId, {
    ...data,
    sessionExpiresAt: now + SESSION_TTL_MS,
  });
}

export function getStravaSession(sessionId: string | undefined): StravaSessionEntry | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteStravaSession(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

/**
 * Returns a Strava session with a guaranteed-valid access token,
 * transparently refreshing via Strava's refresh_token grant when within 5 minutes of expiry.
 */
export async function getValidStravaSession(
  sessionId: string | undefined
): Promise<StravaSessionEntry | null> {
  const entry = getStravaSession(sessionId);
  if (!entry || !sessionId) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (entry.expiresAtEpochSec > nowSec + 300) {
    return entry;
  }

  const clientId = process.env["STRAVA_CLIENT_ID"];
  const clientSecret = process.env["STRAVA_CLIENT_SECRET"];
  if (!clientId || !clientSecret || !entry.refreshToken) {
    return entry;
  }

  try {
    const refreshRes = await fetch("https://www.strava.com/oauth/token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: entry.refreshToken,
      }),
    });

    if (!refreshRes.ok) {
      deleteStravaSession(sessionId);
      return null;
    }

    const refreshed = (await refreshRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_at?: number;
    };
    if (!refreshed.access_token) {
      deleteStravaSession(sessionId);
      return null;
    }

    const updated: StravaSessionEntry = {
      ...entry,
      accessToken: refreshed.access_token,
      refreshToken: refreshed.refresh_token || entry.refreshToken,
      expiresAtEpochSec:
        typeof refreshed.expires_at === "number"
          ? refreshed.expires_at
          : nowSec + 6 * 3600,
      sessionExpiresAt: Date.now() + SESSION_TTL_MS,
    };
    sessions.set(sessionId, updated);
    return updated;
  } catch {
    return entry;
  }
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string
): string {
  const payload = success
    ? { type: "OAUTH_AUTH_SUCCESS" }
    : { type: "OAUTH_AUTH_ERROR", error: errorMessage || "Authentication failed" };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const statusText = success
    ? "Strava connected. This window will close automatically."
    : "Strava connection failed. You can close this window and try again.";

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Strava OAuth</title></head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
