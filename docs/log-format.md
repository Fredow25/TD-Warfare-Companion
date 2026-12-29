# EVE Gamelog format — findings

Source: the phase 0 probe (`tools/probe`) run over one pilot's full Gamelogs folder,
**621 files, 120 MB, 252,649 lines, 218,744 combat lines**, March–December 2026, English
client. The parser (`packages/log-parser`) recognises **every** combat line in that set.
Anonymized examples of each layout are in [`fixtures/en/lines.txt`](../fixtures/en/lines.txt).

## Files

| VERIFY item | Result |
|---|---|
| Folder | `<Documents>\EVE\logs\Gamelogs`; Documents resolved with `[Environment]::GetFolderPath('MyDocuments')` (OneDrive-safe). |
| Filename `YYYYMMDD_HHMMSS_<characterID>.txt` | **Found.** 301 files have the id; 320 don't. Every id-less file was written before character selection: no `Listener`, no lines. Ignore them until a file with an id appears. |
| Header `Listener:` / `Session Started:` | **Found** in every file with an id. Header is a dashed block of 5 lines; `Session Started: 2026.03.02 18:26:31`. |
| Encoding | **UTF-8 without BOM** in all 621 files; CRLF line endings. The parser still tolerates a BOM. |
| Timestamps | **UTC (EVE time).** File mtime minus last-line timestamp: median 0.0 min, with the PC at UTC−5. |
| One file per session, several clients at once | **Found.** 18 pairs of files overlap in time. |

Line frame: `[ 2026.11.25 01:32:22 ] (type) body`. Types seen: `combat` (86 %), `notify`,
`None`, `hint`, `question`, `info`, `warning`, `bounty`, `mining`. Multi-line dialogs
(contracts, fleet invites) continue on lines **without** a frame (~2,000 lines).

## Combat lines — four markup layouts

Markup is not decoration to strip blindly: tags are the only reliable field separators.
A player-named structure such as `9KE-IT - Home Sweet` contains the same ` - ` that
separates fields, so the parser cuts on tags first and reads text second.

**1. Damage** — `<b>N</b> <font>to|from</font> <b>PARTY</b> - REST`

```
<color=0xff00ffff><b>412</b> <color=0x77ffffff><font size=10>to</font> <b><color=0xffffffff>Pilot 49[TK07](Arazu)</b><font size=10><color=0x77ffffff> - Hammerhead II - Penetrates
```

- PARTY is `Name[CORP](Ship)`; any part can be missing (overview settings). NPCs have a bare name.
- REST is `WEAPON - QUALITY`. NPC damage on you has **no weapon**: `from Guristas X - Hits`.
- Qualities: Wrecks, Smashes, Penetrates, Hits, Glances Off, Grazes.
- Structures with a damage cap add `- Hits (<b>1586</b> deflected)`.
- Colour: `0xff00ffff` dealt, `0xffcc0000` taken.

**2. Ship + pilot** — reps, cap transfer, neuts, nos

```
<color=0xffccff66><b>768</b><color=0x77ffffff><font size=10> remote armor repaired to </font><b><color=0xffffffff><font size=12><color="0xffBA80E2">  Guardian </font size></color>  <color="0xffCCFF99"> Pilot 02 </color> </b><color=0x77ffffff><font size=10> - Large Remote Armor Repairer II</font>
```

- An optional third block `<color="0xff33FF99">(CORP) </color>` carries the corp ticker **in parentheses**.
- Phrases: `remote armor|shield|hull repaired|boosted to|by`, `remote capacitor transmitted to|by`,
  `energy neutralized`, `energy drained to|from`.
- **Neut direction is not in the words.** Colour `0xffe57f7f` = on you, `0xff7fffff` = yours.
  Nos: `-8 GJ energy drained to X` = X drained you; `+10 GJ energy drained from X` = you drained X.
- An NPC appears as a bare `<b>Name</b>`; the party can also be empty.

**3. Tackle** — `Warp scramble|disruption attempt from SRC to DST`

- `from SHIP NAME to you!` → on you. `from you to SHIP NAME` → yours.
- **Most tackle lines (516 of 668) are between two other pilots** — fleet mates' points and
  points on fleet mates. The parser reports these as `tackle_seen`, never as yours.

**4. Multi-block party** (seen once, Dec 2026): `<b>SHIP</b>` then ` [CORP]`, ` [ALLIANCE]`,
`[NAME] -` in separate `<font size=11>` blocks. Parsed, but from a single sample: the field
order is a best reading, not confirmed.

**Misses** are plain text, no markup:

| Line | Meaning |
|---|---|
| `Your group of GUN misses NAME completely - GUN` | yours |
| `Your DRONE misses NAME completely - DRONE` / `DRONE misses NAME completely - DRONE` | yours (drones) |
| `NAME misses you completely - WEAPON` | on you |
| `DRONE belonging to NAME misses you completely - DRONE` | on you, by NAME's drone |
| `NAME misses you completely` | on you, NPC, no weapon |

## Reload — turret ammo stays in scope

**Found**: 387 lines, all `(notify)`:

```
Loading the Advanced Heavy Missile into the Missile Launcher Rapid Heavy; this will take approximately 35 seconds.
```

**The line names the module GROUP, not the gun**: `Projectile Weapon`, `Hybrid Weapon`,
`Vorton Projector`, `Missile Launcher Heavy`… A damage line names the gun
(`425mm AutoCannon II`). Turret ammo is therefore matched gun → group by name
(`packages/log-parser/src/weapons.ts`). Groups seen: Projectile Weapon, Hybrid Weapon,
Vorton Projector. **Energy Weapon and Precursor Weapon were not seen** in a reload line;
their mapping is a guess to confirm. Of all outgoing turret damage, 63 % gets ammo from a
reload; the rest happens before the session's first reload and stays unknown.

Reloads also cover non-weapons (scan probes, cap boosters, command bursts); harmless.

## Location — read locally, never sent

**Found**: `(None) Jumping from Palas to Gidali` (2,444) and
`(None) Undocking from Amarr VIII (Oris) - Emperor Family Academy to Amarr solar system.` (74).
No docking line was seen: after docking, the last known system is the undock/jump one.

## What leaves the PC

Default deny (`isShareable` in the parser): any framed `(combat)` line, and `(notify)`
reload lines. Nothing else — not location, not notify, not untimestamped continuations.

## Open questions

- Other client languages: none in this sample. Patterns are per language (`src/lang/en.ts`).
- Layout 4 field order (one sample).
- Energy Weapon / Precursor Weapon reload group names.
