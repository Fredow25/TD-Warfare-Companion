# Capture engine (phase 3)

Rust, in `apps/companion/src-tauri/capture` (no Tauri dependency; the app wraps it).

## Loops

| Loop | Every | Does |
|---|---|---|
| capture | 1 s (20 ms while catching up) | list `Gamelogs` (never Chatlogs), read each recent session file from its saved offset **to EOF** (not trusting listed sizes), track header, last timestamp, last system; then evaluate lines for every live report |
| net | 250 ms check | `/me` every 5 min, `/status` every 10 s, send queued lines every 2 s (≤ 500 per batch, one report × character × session per batch) |

Files are opened read-only with `FILE_SHARE_READ | WRITE | DELETE`. Only complete lines are read;
a partial line is re-read once its newline arrives. Each tick reads at most 2 MB
(a 50 MB log is processed in ~50 slices, worst slice 177 ms in release).

## Sharing rules (per report, per session file)

A line is queued only if **all** hold:

1. the report is live (and, in "Ask me each time" mode, the pilot agreed to share it);
2. the character is linked to this device (`/me`);
3. it is a framed `(combat)` line or a `(notify)` reload line — default deny;
4. its timestamp is ≥ the report's `startedAt` (catch-up reads the file from the start);
5. it was not written while sharing was paused or the character was switched off
   (persisted intervals, so this holds across restarts and catch-up);
6. the character's system at that point of the log is one of the report's systems.
   The log's own location lines decide. Before a session's first location line, in order:
   the pilot's answer for that session, then the **ESI sighting** closest in time among those
   taken between the session start and its first location line (`/status` `locations`,
   stored in `sightings`). A jump or undock always writes a line, so until the first one the
   pilot has not changed system (a pod death is the exception, hence "closest").
   If nothing places the line, the engine asks "Is this character in the fight?" and stops
   evaluating that session until the pilot answers (answer stored per session). A character
   signed in with the location scope waits 90 s after the report appears for a first
   sighting before it is asked.

Location lines are read locally and never queued.

## Delivery

- Queuing a line and advancing the scan position happen in one SQLite transaction; a line is
  deleted only after a 2xx. A crash can cause a resend (the server ignores the duplicate),
  never a gap.
- Errors: 401 → delete token, signed out, stop. 403 → drop that character's lines, refresh `/me`.
  404/409 → drop that report's lines. 413 → halve the batch. 400 → drop the batch.
  429 / 5xx / network → exponential backoff with jitter (max 5 min), `Retry-After` honoured;
  a successful status poll resets the backoff.
- Unsent lines older than 24 h are dropped.
- No line, name or token is ever logged.

## Tests

`cargo test -p capture` (from `apps/companion/src-tauri`):

| Done means | Test |
|---|---|
| 1 two clients, once each, in order | `engine::done_1_…`, `e2e` |
| 2 kill & restart: no gaps, no duplicates | `engine::done_2_…` (incl. a batch stored but its reply lost) |
| 3 five minutes offline | `engine::done_3_…` (fake clock), `e2e` (real mock, 6 s) |
| 4 paused lines never arrive, even after restart | `engine::done_4_…` |
| 5 other system shares nothing | `engine::done_5_…` |
| 6 only combat & reload lines queued | `engine::done_6_…`, `logline::default_deny` |
| 7 50 MB log | `engine::done_7_…` (bounded slices; UI commands are async, off the UI thread) |
| 8 close → stop within 10 s | `engine::done_8_…`, `e2e` |

The e2e test starts `tools/mock-server` with Node and signs in through the real PKCE +
loopback flow; it is skipped if `node` is not on PATH.
