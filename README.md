# TD Warfare Companion

Windows desktop companion for **TD Warfare** (sister of TD Logistics / TD Industry). It reads
the EVE client's *Gamelogs* on a pilot's PC and shares combat and reload lines with TD
Warfare battle reports.

Monorepo (npm workspaces):

| Path | What | Phase |
|---|---|---|
| `tools/probe/` | Read-only CLI that inspects real Gamelogs and writes anonymized fixtures | **0 — built** |
| `packages/log-parser/` | Pure TS parser, no I/O | **1 — built** |
| `packages/contract/` | Zod schemas for the companion API (v1) | **2 — built** |
| `tools/mock-server/` | Express mock of the TD Warfare companion API | **2 — built** |
| `apps/companion/` | Tauri 2 + React + TS app; capture engine in `src-tauri/capture` | **3–5 built**: engine, interface + tray, installer + updater |
| `fixtures/` | **Anonymized** logs only. `fixtures/incoming/` is git-ignored scratch space | — |
| `docs/` | `log-format.md` (after phase 0 review), design notes | — |

Requires Node ≥ 22.6 (TypeScript runs via `--experimental-strip-types`; no build step).

```sh
npm install
npm test                  # parser + mock server (vitest)
npm run typecheck
npm run probe -- --help   # phase 0
npm run mock              # mock server on http://127.0.0.1:8787
npm run mock:ctl -- help  # open/close reports, inject errors, go offline
```

Companion app (needs Rust + WebView2):

```powershell
# terminal 1, from the repo root
npm run mock

# terminal 2 (debug builds talk to http://127.0.0.1:8787)
cd apps\companion; npx tauri dev

# engine tests
cd apps\companion\src-tauri; cargo test -p capture
```

Pilots: [PILOTS.md](PILOTS.md). Releasing: [docs/release.md](docs/release.md).

The TD Warfare server implements the contract in `server/src/companion/` of the TD Warfare
repository. It reads lines with a JavaScript copy of the log parser; after changing
`packages/log-parser`, run `npm run vendor:parser` to update that copy. To check a server
running in development mode (`AUTH_DEV_MODE=1`, no EVE credentials):

```powershell
npm run server:check -- http://127.0.0.1:8080
cd apps\companion\src-tauri; $env:TDW_SERVER_CHECK_URL = "http://127.0.0.1:8080"; cargo test -p capture --test server
```

Both write to that server's database: use a development one.

Docs: [log format](docs/log-format.md) · [contract](docs/contract.md) · [capture engine](docs/capture-engine.md).

**Never commit real logs, tokens or `.env` files.**

---

This material is used with limited permission of CCP Games. No official affiliation or endorsement
by CCP Games is stated or implied. CCP doesn't approve third-party software; it tolerates tools like
this one at its discretion, and pilots use it at their own risk.

© 2014 CCP hf. All rights reserved. "EVE", "EVE Online", "CCP", and all related logos and images are
trademarks or registered trademarks of CCP hf.
