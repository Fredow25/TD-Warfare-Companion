# Companion API — contract v1

Source of truth: [`packages/contract/src/index.ts`](../packages/contract/src/index.ts) (Zod).
Implemented by `tools/mock-server`; to be implemented by the TD Warfare server.

Every request sends `X-Companion-Contract: 1`. Authenticated calls send
`Authorization: Bearer <deviceToken>`. Every non-2xx response is `{ error, message? }`.

| Call | Body → Response |
|---|---|
| `POST /companion/auth/start` | `{ codeChallenge, codeChallengeMethod: "S256", redirectUri, state }` → `{ authorizeUrl, expiresAt }`. Optional bearer token: add a character to that device |
| `POST /companion/auth/exchange` | `{ code, codeVerifier, redirectUri, deviceName? }` → `{ deviceToken, deviceId }` |
| `DELETE /companion/auth/device` | → 204 |
| `GET /companion/me` | → `{ deviceId, characters: [{ characterId, characterName, corporationTicker, allianceTicker, locationShared? }] }` |
| `GET /companion/status` | → `{ serverTime, pollAfterSeconds, reports: [{ reportId, title, systems: [{ systemId, name }], startedAt, state: "live"\|"closed", url? }], locations?: [{ characterId, systemId, name, observedAt }] }` |
| `POST /companion/lines` | `{ reportId, characterId, sessionId, lines: [{ offset, timestamp, raw }] }` (1–500) → `{ accepted, duplicates, acceptedOffset, reportState }` |

`locationShared` and `locations` were added in app 0.1.1 and are **optional** within contract v1:
older apps ignore them, and an app talking to an older server sees neither. `locations` holds
this device's own characters only, while a report is live: where ESI saw each one and when
(`observedAt`, ISO UTC, when ESI produced the answer). The server gets them with the
`esi-location.read_location.v1` scope a pilot may grant at companion sign-in.

## Sign-in

1. The app makes a PKCE verifier/challenge (S256) and a `state`, and listens on
   `http://127.0.0.1:<port>/…` (loopback only; `localhost` is refused).
2. `auth/start` returns `authorizeUrl`; the app opens it in the **system browser**.
3. The server runs EVE SSO (the mock shows a character picker), then redirects the browser
   to `redirectUri?code=…&state=…`. The app checks `state`.
4. `auth/exchange` swaps the code + verifier for a device token. A code works once; a wrong
   verifier burns it. The token goes to Windows Credential Manager only.

**Adding a character** (EVE SSO links one character per sign-in): the app, already signed
in, sends its device token with `auth/start`. After SSO, `auth/exchange` returns the **same
`deviceId`** with a **new token**; the old token stops working at once. If the server no
longer knows the token it answers 401 and the app signs in as a new device.

## Lines

- `offset` is the byte offset of the line's first byte in its file; `sessionId` is the
  stable session hash. **(reportId, sessionId, offset) identifies a line**: resending it is
  harmless, the server counts it in `duplicates`.
- `raw` is the line exactly as read. The server parses it; its parse is authoritative.
- After a 200 every line of the batch is stored — delete them from the queue.

| Status | `error` | App does |
|---|---|---|
| 400 | `bad_request`, `contract_mismatch` | drop the batch, log the code (not the lines) |
| 401 | `not_authenticated` | stop sending, ask the pilot to sign in again |
| 403 | `character_not_linked` | stop that character, refresh `/me` |
| 404 / 409 | `report_not_found` / `report_closed` | stop sharing that report |
| 413 | `too_many_lines` | split the batch |
| 429 / 5xx / network | `rate_limited`, `unavailable` | retry, exponential backoff + jitter, honour `Retry-After` |

## Additions to the brief

These go beyond the table in the brief; flagged for your review:

- The `X-Companion-Contract` header and the error codes above.
- `title`, `url` and `pollAfterSeconds` in `status`; reports stay listed with
  `state: "closed"` for ~10 minutes so the app sees them close.
- Dedup scope is per report (a line can count for two overlapping reports).
- 409 `report_closed` rather than a 200 with `reportState: "closed"`.

## Mock control

`npm run mock:ctl -- help` — `open`, `close`, `reopen`, `fault <route> <status> [times]`,
`offline [seconds]`, `online`, `revoke`, `lines`, `state`, `reset`.
