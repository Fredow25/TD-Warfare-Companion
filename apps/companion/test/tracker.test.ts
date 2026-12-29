import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseLine } from '@td-warfare/log-parser';
import { Tracker, notices, compact, epochSeconds, type SentLine } from '../src/tracker.ts';

const fixture = readFileSync(new URL('../../../fixtures/en/lines.txt', import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean);
const byKind = (k: string) => {
  const l = fixture.find(r => parseLine(r).kind === k);
  if (!l) throw new Error(`no ${k} line in fixture`);
  return l;
};
let seq = 0;
const sent = (raw: string, report = 'r1', character = 1): SentLine => ({ seq: ++seq, character_id: character, report_id: report, timestamp: parseLine(raw).timestamp ?? '2026-01-01T00:00:00Z', raw });

describe('Tracker', () => {
  it('totals what was sent, per report', () => {
    const tr = new Tracker();
    const dealt = byKind('damage_dealt'), taken = byKind('damage_taken'), reps = byKind('repair_received'), given = byKind('repair_given'), capOut = byKind('cap_transfer_given'), capIn = byKind('cap_transfer_received'), neut = byKind('neut_dealt');
    tr.ingest([sent(dealt), sent(taken), sent(reps), sent(given), sent(capOut), sent(capIn), sent(neut), sent(dealt, 'r2')]);
    const t = tr.totals('r1');
    expect(t.dealt).toBe(parseLine(dealt).amount);
    expect(t.taken).toBe(parseLine(taken).amount);
    expect(t.reps).toBe(parseLine(reps).amount);
    expect(t.repsGiven).toBe(parseLine(given).amount);
    expect(t.capGiven).toBe(parseLine(capOut).amount);
    expect(t.capReceived).toBe(parseLine(capIn).amount);
    expect(t.neut).toBe(parseLine(neut).amount);
    expect(t.lines).toBe(7);
    expect(tr.totals('r2').lines).toBe(1);
    expect(tr.totals(null).lines).toBe(0);
  });

  it('ignores lines it has already seen and keeps the feed newest first', () => {
    const tr = new Tracker();
    const a = sent(byKind('damage_dealt')), b = sent(byKind('damage_taken'));
    expect(tr.ingest([a, b])).toBe(true);
    expect(tr.ingest([a, b])).toBe(false);
    expect(tr.feed.map(f => f.seq)).toEqual([b.seq, a.seq]);
    expect(tr.totals('r1').lines).toBe(2);
  });

  it('buckets damage into a five-minute series', () => {
    const tr = new Tracker();
    const raw = byKind('damage_dealt');
    const line = sent(raw);
    tr.ingest([line]);
    const now = epochSeconds(line.timestamp) + 25;
    const s = tr.series('r1', now);
    expect(s).toHaveLength(30);
    expect(s[s.length - 1].secondsAgo).toBe(0);
    expect(s.reduce((n, p) => n + p.dealt, 0)).toBe(parseLine(raw).amount);
    expect(tr.series('r1', now + 600).every(p => p.dealt === 0)).toBe(true);
  });

  it('flags unrecognized lines and missing names', () => {
    expect(notices({ dealt: 0, taken: 0, reps: 0, repsGiven: 0, capGiven: 0, capReceived: 0, neut: 0, lines: 20, unknown: 10, damageLines: 0, namelessDamage: 0 }).formatUnknown).toBe(true);
    expect(notices({ dealt: 0, taken: 0, reps: 0, repsGiven: 0, capGiven: 0, capReceived: 0, neut: 0, lines: 20, unknown: 1, damageLines: 12, namelessDamage: 11 })).toEqual({ formatUnknown: false, namesMissing: true });
    expect(notices({ dealt: 0, taken: 0, reps: 0, repsGiven: 0, capGiven: 0, capReceived: 0, neut: 0, lines: 3, unknown: 3, damageLines: 3, namelessDamage: 3 })).toEqual({ formatUnknown: false, namesMissing: false });
  });

  it('formats compact numbers', () => {
    expect(compact(950)).toBe('950');
    expect(compact(1234)).toBe('1.2k');
    expect(compact(45_600)).toBe('46k');
    expect(compact(2_340_000)).toBe('2.3M');
  });
});
