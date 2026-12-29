// Consistent anonymization for fixtures: the same pilot, ticker or character id always
// maps to the same alias across every file in one run, so a fight still reads as a fight.
//
// Uses @td-warfare/log-parser to find the fields: the parser knows which part of a line
// is the other party (name, ticker) and which parts are public game data (weapon, ship,
// charge, module, solar system).
//
// Pass 1 (collect): names and tickers from every parsed party, the listener, and the
//   character ids in filenames.
// Pass 2 (apply): per line, the line's public strings are shielded, then every collected
//   name/ticker/id is replaced. Then DEFAULT DENY:
//     - recognised combat, reload and location lines are kept (scrubbed);
//     - every other line is reduced to a strict shape (fixed vocabulary, all else <X>),
//       so its structure survives but none of its text does.
// Still: read the output before sharing it.
import { parseLine, type LogEvent } from '@td-warfare/log-parser';
import type { LogFile } from './logfiles.ts';
import { strictShape } from './shapes.ts';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface Anonymizer {
  collect(f: LogFile): void;
  apply(f: LogFile): { name: string; text: string };
  stats(): { pilots: number; tickers: number; ids: number; shapedLines: number };
}

function publicStrings(e: LogEvent): string[] {
  return [e.weapon, e.party.ship, e.actor?.ship, e.reload?.charge, e.reload?.moduleGroup, e.location?.system, e.location?.from]
    .filter((s): s is string => !!s && s.length >= 2)
    .sort((a, b) => b.length - a.length);
}

// Keep a line only if it is a recognised kind AND every identity the parser found occurs
// verbatim in the raw text — otherwise it can't be replaced reliably (an unfamiliar layout
// may split a name across markup), so the line is reduced to its shape instead.
const keep = (e: LogEvent) => {
  if (!((e.lineType === 'combat' && e.kind !== 'unknown') || e.kind === 'reload' || e.kind === 'location')) return false;
  return [e.party.name, e.party.ticker, e.party.alliance, e.actor?.name, e.actor?.ticker, e.actor?.alliance].every(v => !v || e.raw.includes(v));
};

export function createAnonymizer(): Anonymizer {
  const names = new Map<string, string>(), tickers = new Map<string, string>(), ids = new Map<string, string>();
  let shapedLines = 0, rules: [RegExp, string][] | null = null;
  const alias = (m: Map<string, string>, key: string, make: (n: number) => string) => {
    if (!m.has(key)) { m.set(key, make(m.size + 1)); rules = null; }
    return m.get(key)!;
  };
  const name = (n: string | null) => { const t = n?.trim(); if (t && t.length >= 2) alias(names, t, i => `Pilot ${String(i).padStart(2, '0')}`); };

  function collect(f: LogFile) {
    if (f.filenameMatch?.[3]) alias(ids, f.filenameMatch[3], i => String(90000000 + i));
    name(f.header.listener);
    for (const en of f.entries) {
      const e = parseLine(en.raw, { listener: f.header.listener });
      if (e.lineType !== 'combat') continue;
      name(e.party.name);
      name(e.actor?.name ?? null);
      for (const t of [e.party.ticker, e.party.alliance, e.actor?.ticker, e.actor?.alliance]) if (t) alias(tickers, t, i => `TK${String(i).padStart(2, '0')}`);
    }
  }

  function buildRules(): [RegExp, string][] {
    const b = (k: string) => [/^\w/.test(k) ? '\\b' : '', /\w$/.test(k) ? '\\b' : ''];
    return [
      // Longest first, so "Kestrel Vey Jr" is replaced before "Kestrel Vey".
      ...[...names.entries()].sort((a, c) => c[0].length - a[0].length).map(([k, v]): [RegExp, string] => { const [s, e] = b(k); return [new RegExp(`${s}${esc(k)}${e}`, 'g'), v]; }),
      // Tickers appear as "[TICK]" (damage lines) or "(TICK)" (ship+pilot lines).
      ...[...tickers.entries()].map(([k, v]): [RegExp, string] => [new RegExp(`\\[${esc(k)}\\]`, 'g'), `[${v}]`]),
      ...[...tickers.entries()].map(([k, v]): [RegExp, string] => [new RegExp(`\\(${esc(k)}\\)`, 'g'), `(${v})`]),
      ...[...ids.entries()].map(([k, v]): [RegExp, string] => [new RegExp(`\\b${esc(k)}\\b`, 'g'), v]),
    ];
  }

  function scrub(s: string, shield: string[] = []): string {
    rules ??= buildRules();
    // Shield public strings (a pilot called "Ion" must not rewrite "Heavy Ion Blaster II").
    const held: string[] = [];
    let t = s;
    for (const p of shield) t = t.split(p).join(`\u0000${held.push(p) - 1}\u0000`);
    for (const [re, v] of rules) t = t.replace(re, v);
    return t.replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)]);
  }

  function apply(f: LogFile) {
    const headerText = [
      '------------------------------------------------------------',
      '  Gamelog',
      `  Listener: ${f.header.listener ? scrub(f.header.listener) : ''}`,
      `  Session Started: ${f.header.sessionStarted ?? ''}`,
      '------------------------------------------------------------',
    ];
    const body = f.entries.map(en => {
      const e = parseLine(en.raw, { listener: f.header.listener });
      if (keep(e)) return scrub(en.raw, publicStrings(e));
      shapedLines++;
      const shaped = `[shaped] ${strictShape(scrub(en.body))}`;
      return en.ts ? `[ ${en.ts.slice(0, 10).replace(/-/g, '.')} ${en.ts.slice(11, 19)} ] (${en.type}) ${shaped}` : shaped;
    });
    const id = f.filenameMatch?.[3];
    const fname = f.filenameMatch ? `${f.filenameMatch[1]}_${f.filenameMatch[2]}${id ? `_${ids.get(id)}` : ''}.txt` : `anon_${String(Math.random()).slice(2, 8)}.txt`;
    return { name: fname, text: [...headerText, ...body].join('\r\n') + '\r\n' };
  }

  return { collect, apply, stats: () => ({ pilots: names.size, tickers: tickers.size, ids: ids.size, shapedLines }) };
}
