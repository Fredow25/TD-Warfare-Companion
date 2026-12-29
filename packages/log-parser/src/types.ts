// Typed events produced from one Gamelog line. Every field the log does not state is
// null — the parser never guesses a value.

export type EventKind =
  | 'damage_dealt' | 'damage_taken'
  | 'miss_dealt' | 'miss_taken'
  | 'repair_given' | 'repair_received'          // remote shield / armor / hull
  | 'cap_transfer_given' | 'cap_transfer_received'
  | 'neut_dealt' | 'neut_taken'                  // energy neutralized
  | 'nos_dealt' | 'nos_taken'                    // energy drained (nosferatu)
  | 'tackle_dealt' | 'tackle_taken'              // warp scramble / disruption attempt
  | 'tackle_seen'                                // …between two others (e.g. a fleet mate)
  | 'reload'
  | 'location'
  | 'unknown';

/** Normalised hit quality. The log's own word is kept in `qualityText`. */
export type HitQuality = 'wrecks' | 'smashes' | 'penetrates' | 'hits' | 'glances_off' | 'grazes' | 'barely_scratches';

/** Where `ammo` came from. 'weapon': the weapon name IS the charge (missiles). 'reload': the
 *  last reload of that gun group in this session. 'unknown': nobody can tell. */
export type AmmoSource = 'weapon' | 'reload' | 'unknown';

export type WeaponClass = 'turret' | 'missile' | 'other';

/** The other side of an interaction. Any part can be missing, depending on the pilot's
 *  overview settings and on whether the other side is a player, NPC, drone or structure. */
export interface Party {
  name: string | null;
  /** Corporation ticker. */
  ticker: string | null;
  /** Alliance ticker, only where the overview layout shows it separately. */
  alliance: string | null;
  ship: string | null;
}

export interface LogEvent {
  kind: EventKind;
  /** ISO-8601 UTC ("2026-11-25T01:32:22Z"), or null if the line had no timestamp. */
  timestamp: string | null;
  /** The log's line type: "combat", "notify", "None"… null if the line had no frame. */
  lineType: string | null;
  /** Damage, HP repaired, GJ moved. Always positive; the kind gives the direction. */
  amount: number | null;
  quality: HitQuality | null;
  qualityText: string | null;
  /** Damage absorbed by a structure's damage cap ("(102 deflected)"). */
  deflected: number | null;
  /** Gun, launcher charge, drone, or module. */
  weapon: string | null;
  weaponClass: WeaponClass | null;
  party: Party;
  /** tackle_taken / tackle_seen: who applied it. Null for tackle_dealt (you) and other kinds. */
  actor: Party | null;
  ammo: string | null;
  ammoSource: AmmoSource;
  /** repair_*: which layer. */
  layer: 'shield' | 'armor' | 'hull' | null;
  /** tackle_*: which effect. */
  tackle: 'scramble' | 'disruption' | null;
  /** reload: the charge, the module group as the log names it, and the stated duration. */
  reload: { charge: string; moduleGroup: string; seconds: number } | null;
  /** location: the solar system the character is now in. */
  location: { system: string; from: string | null; via: 'jump' | 'undock' } | null;
  /** The line exactly as given. */
  raw: string;
}

export const NO_PARTY: Readonly<Party> = Object.freeze({ name: null, ticker: null, alliance: null, ship: null });
