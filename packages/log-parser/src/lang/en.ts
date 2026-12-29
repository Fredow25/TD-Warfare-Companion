// English client. Every client-language-specific word lives in a table like this one, so
// adding French/German/… is a new file, not a change to the parser.
//
// Built from real Gamelogs (see docs/log-format.md). Markup colours are NOT language
// specific and live in parse.ts.
import type { HitQuality } from '../types.ts';

export interface LangTable {
  id: string;
  /** "<b>N</b> <font>to</font> <b>PARTY</b>" — the word between amount and party. */
  damageDealtWord: string;
  damageTakenWord: string;
  qualities: Record<string, HitQuality>;
  /** "(<b>102</b> deflected)" */
  deflected: RegExp;
  /** Support phrase between the amount and the party, trimmed. */
  support: { re: RegExp; kind: 'repair' | 'cap_transfer' | 'neut' | 'nos'; layer?: 'shield' | 'armor' | 'hull'; dir?: 'out' | 'in' }[];
  tackle: { re: RegExp; tackle: 'scramble' | 'disruption' }[];
  tackleFrom: string;
  tackleTo: string;
  /** Target text meaning "the listener" in a tackle line. */
  you: RegExp;
  misses: { re: RegExp; kind: 'miss_dealt' | 'miss_taken'; party: number; weapon?: number }[];
  reload: RegExp;
  jump: RegExp;
  undock: RegExp;
}

export const en: LangTable = {
  id: 'en',
  damageDealtWord: 'to',
  damageTakenWord: 'from',
  qualities: {
    'wrecks': 'wrecks', 'smashes': 'smashes', 'penetrates': 'penetrates', 'hits': 'hits',
    'glances off': 'glances_off', 'grazes': 'grazes', 'barely scratches': 'barely_scratches',
  },
  deflected: /\((\d[\d,.]*) deflected\)\s*$/,
  support: [
    { re: /^remote (armor|shield|hull) (?:repaired|boosted) to$/, kind: 'repair', dir: 'out' },
    { re: /^remote (armor|shield|hull) (?:repaired|boosted) by$/, kind: 'repair', dir: 'in' },
    { re: /^remote capacitor transmitted to$/, kind: 'cap_transfer', dir: 'out' },
    { re: /^remote capacitor transmitted by$/, kind: 'cap_transfer', dir: 'in' },
    // Neut direction is not in the words; parse.ts reads it from the amount colour.
    { re: /^energy neutralized$/, kind: 'neut' },
    // "-8 GJ energy drained to X": X took 8 GJ from you. "+8 GJ energy drained from X": you took it.
    { re: /^energy drained to$/, kind: 'nos', dir: 'in' },
    { re: /^energy drained from$/, kind: 'nos', dir: 'out' },
  ],
  tackle: [
    { re: /^Warp scramble attempt$/, tackle: 'scramble' },
    { re: /^Warp disruption attempt$/, tackle: 'disruption' },
  ],
  tackleFrom: 'from',
  tackleTo: 'to',
  you: /^you!?$/,
  // Misses are plain text. Order matters: most specific first.
  misses: [
    { re: /^Your group of (.+?) misses (.+?) completely - (.+)$/, kind: 'miss_dealt', party: 2, weapon: 3 },
    { re: /^(.+?) belonging to (.+?) misses you completely - (.+)$/, kind: 'miss_taken', party: 2, weapon: 3 },
    { re: /^(.+?) misses you completely - (.+)$/, kind: 'miss_taken', party: 1, weapon: 2 },
    { re: /^(.+?) misses you completely\.?$/, kind: 'miss_taken', party: 1 },
    { re: /^Your (.+?) misses (.+?) completely - (.+)$/, kind: 'miss_dealt', party: 2, weapon: 3 },
    // Your drone: "Hammerhead II misses NAME completely - Hammerhead II"
    { re: /^(.+?) misses (.+?) completely - (.+)$/, kind: 'miss_dealt', party: 2, weapon: 3 },
  ],
  reload: /^Loading the (.+?) into the (.+?); this will take approximately (\d+(?:\.\d+)?) seconds\.?$/,
  jump: /^Jumping from (.+?) to (.+?)\.?$/,
  undock: /^Undocking from (.+?) to (.+?) solar system\.?$/,
};
