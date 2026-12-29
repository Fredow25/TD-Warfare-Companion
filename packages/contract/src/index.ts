// TD Warfare companion API — contract v1.
//
// The companion talks only to the TD Warfare server. EVE SSO happens on the server; the
// EVE client secret and EVE tokens never reach the companion. The companion holds one
// thing: its own device token (Windows Credential Manager).
//
// Every request carries `X-Companion-Contract: 1`. Every non-2xx response is an ErrorBody.
import { z } from 'zod';

export const CONTRACT_VERSION = '1';
export const CONTRACT_HEADER = 'x-companion-contract';

export const ROUTES = {
  authStart: { method: 'POST', path: '/companion/auth/start' },
  authExchange: { method: 'POST', path: '/companion/auth/exchange' },
  authDevice: { method: 'DELETE', path: '/companion/auth/device' },
  me: { method: 'GET', path: '/companion/me' },
  status: { method: 'GET', path: '/companion/status' },
  lines: { method: 'POST', path: '/companion/lines' },
} as const;

export const LIMITS = {
  maxLinesPerBatch: 500,
  maxRawLength: 4000,
  /** How long a sign-in attempt (start → exchange) stays valid. */
  authFlowSeconds: 600,
} as const;

// ---------- shared ----------

const base64url = (min: number, max: number) => z.string().min(min).max(max).regex(/^[A-Za-z0-9_-]+$/, 'base64url');
const isoUtc = z.iso.datetime({ offset: false });
export const CharacterId = z.int().positive();
export const ReportId = z.string().min(1).max(64);

/** Loopback only: http://127.0.0.1:<port>/<path> or http://[::1]:<port>/<path>. */
export const LoopbackRedirect = z.url().refine(u => {
  try {
    const x = new URL(u);
    return x.protocol === 'http:' && (x.hostname === '127.0.0.1' || x.hostname === '[::1]') && x.port !== '' && !x.username && !x.password && !x.hash;
  } catch { return false; }
}, 'redirectUri must be http://127.0.0.1:<port>/… (loopback)');

export const ErrorCode = z.enum([
  'bad_request',            // 400: body failed the schema
  'contract_mismatch',      // 400: missing/unsupported X-Companion-Contract
  'not_authenticated',      // 401: no/invalid/revoked device token → sign in again
  'invalid_grant',          // 400: auth code unknown, used, expired, or PKCE mismatch
  'character_not_linked',   // 403: characterId is not linked to this token
  'report_not_found',       // 404
  'report_closed',          // 409: report no longer accepts lines → stop sharing it
  'too_many_lines',         // 413
  'rate_limited',           // 429: honour Retry-After
  'unavailable',            // 503: honour Retry-After
]);
export type ErrorCode = z.infer<typeof ErrorCode>;
export const ErrorBody = z.object({ error: ErrorCode, message: z.string().optional() });
export type ErrorBody = z.infer<typeof ErrorBody>;

// ---------- auth ----------

/** PKCE (RFC 7636, S256). The app opens `authorizeUrl` in the system browser; the server
 *  does EVE SSO, then redirects the browser to `redirectUri?code=…&state=…`.
 *  Optional `Authorization: Bearer <deviceToken>`: the signed-in character is ADDED to that
 *  device; exchange then returns the same deviceId with a new token, and the old token stops
 *  working. An unknown token gets 401 (the app then starts a new device). */
export const AuthStartRequest = z.object({
  codeChallenge: base64url(43, 128),
  codeChallengeMethod: z.literal('S256'),
  redirectUri: LoopbackRedirect,
  state: base64url(16, 128),
});
export const AuthStartResponse = z.object({ authorizeUrl: z.url(), expiresAt: isoUtc });

export const AuthExchangeRequest = z.object({
  code: base64url(16, 256),
  codeVerifier: base64url(43, 128),
  redirectUri: LoopbackRedirect,          // must equal the one given to /start
  deviceName: z.string().min(1).max(64).optional(),
});
export const AuthExchangeResponse = z.object({
  deviceToken: z.string().min(32).max(512),
  deviceId: z.string().min(1).max(64),
});

// ---------- me / status ----------

export const LinkedCharacter = z.object({
  characterId: CharacterId,
  characterName: z.string().min(1).max(64),
  corporationTicker: z.string().nullable(),
  allianceTicker: z.string().nullable(),
  /** Since 0.1.1 (optional in v1): signed in with the location scope. */
  locationShared: z.boolean().optional(),
});
export const MeResponse = z.object({ deviceId: z.string(), characters: z.array(LinkedCharacter) });

export const ReportState = z.enum(['live', 'closed']);
export const ActiveReport = z.object({
  reportId: ReportId,
  title: z.string().max(200),
  systems: z.array(z.object({ systemId: z.int().positive(), name: z.string().min(1) })).min(1),
  startedAt: isoUtc,
  state: ReportState,
  url: z.url().optional(),               // "Open battle report"
});
/** Where ESI saw a character, and when (observedAt: when ESI produced the answer). */
export const CharacterLocation = z.object({
  characterId: CharacterId,
  systemId: z.int().positive(),
  name: z.string().min(1),
  observedAt: isoUtc,
});
/** Live reports, plus reports closed in the last few minutes so the app sees them close. */
export const StatusResponse = z.object({
  serverTime: isoUtc,
  pollAfterSeconds: z.int().min(1).max(300),
  reports: z.array(ActiveReport),
  /** Since 0.1.1 (optional in v1): this device's characters' current system, from ESI, while a report is live. */
  locations: z.array(CharacterLocation).optional(),
});

// ---------- lines ----------

export const RawLine = z.object({
  /** Byte offset of the line's first byte in its log file. With sessionId it identifies the line. */
  offset: z.int().nonnegative(),
  timestamp: isoUtc,
  /** The line exactly as read, without line ending. The server parses it; its parse is authoritative. */
  raw: z.string().min(1).max(LIMITS.maxRawLength),
});
export const LinesRequest = z.object({
  reportId: ReportId,
  characterId: CharacterId,
  /** Stable hash of the log filename + header (see log-parser sessionKey). */
  sessionId: z.string().regex(/^[0-9a-f]{16,64}$/),
  lines: z.array(RawLine).min(1).max(LIMITS.maxLinesPerBatch),
});
export const LinesResponse = z.object({
  /** Number of lines newly stored by this call. */
  accepted: z.int().nonnegative(),
  /** Lines already stored (same sessionId + offset) and ignored. */
  duplicates: z.int().nonnegative(),
  /** Highest offset the server holds for this session. Everything ≤ it from this batch is safe to delete. */
  acceptedOffset: z.int().nonnegative(),
  reportState: ReportState,
});

export type AuthStartRequest = z.infer<typeof AuthStartRequest>;
export type AuthStartResponse = z.infer<typeof AuthStartResponse>;
export type AuthExchangeRequest = z.infer<typeof AuthExchangeRequest>;
export type AuthExchangeResponse = z.infer<typeof AuthExchangeResponse>;
export type LinkedCharacter = z.infer<typeof LinkedCharacter>;
export type MeResponse = z.infer<typeof MeResponse>;
export type ReportState = z.infer<typeof ReportState>;
export type ActiveReport = z.infer<typeof ActiveReport>;
export type StatusResponse = z.infer<typeof StatusResponse>;
export type CharacterLocation = z.infer<typeof CharacterLocation>;
export type RawLine = z.infer<typeof RawLine>;
export type LinesRequest = z.infer<typeof LinesRequest>;
export type LinesResponse = z.infer<typeof LinesResponse>;
