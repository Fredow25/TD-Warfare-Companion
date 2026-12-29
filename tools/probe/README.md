# probe (phase 0)

Reads EVE Gamelogs and reports what they actually contain, so the parser is built on
evidence instead of assumptions. **Read-only, no network, never opens Chatlogs.**

```sh
# from the repo root
npm run probe                          # report on <Documents>\EVE\logs\Gamelogs → stdout (contains real names)
npm run probe -- path\to\file-or-dir   # a specific file or folder
npm run probe -- --last 50             # only the 50 newest files
npm run probe -- --anonymize           # shareable: writes fixtures/incoming/<timestamp>/{report.md,report.json,logs/}
npm run probe -- --follow              # tail the newest log live (type + shape of each new line)
npm run probe -- --json > out.json
```

Documents is resolved through Windows (`[Environment]::GetFolderPath('MyDocuments')`), so a
OneDrive-relocated Documents folder is found.

## --anonymize

* Names (pilots, NPCs, player-named structures) found in combat-line party slots → `Pilot NN`;
  corp/alliance tickers → `TKNN`; character ids in filenames → `9000000N`. Consistent across
  every file in the run.
* Combat lines with a known layout, reload lines and jump/undock lines are kept (after
  scrubbing). **Every other line is reduced to a strict shape**: only words from a fixed
  vocabulary survive, everything else becomes `<X>`, numbers `<N>`.
* Output goes to the git-ignored `fixtures/incoming/`. Read `report.md` before you share it.

## Regenerating the parser fixture

```sh
npm run probe -- --anonymize --out <dir>
npm run sample -w @td-warfare/probe -- <dir>     # → fixtures/en/lines.txt
```

Then delete `packages/log-parser/test/__snapshots__` and run `npm test` to rewrite snapshots.
Read `fixtures/en/lines.txt` before committing it.
