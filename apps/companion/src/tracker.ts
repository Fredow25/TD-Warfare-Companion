// Turns the lines the engine actually SENT into the feed, per-fight totals and the
// five-minute chart. Pure: no Tauri, so it is unit-tested.
import { createSession, type LogEvent } from '@td-warfare/log-parser';

export interface SentLine { seq: number; character_id: number; report_id: string; timestamp: string; raw: string }
export interface FeedItem { seq: number; reportId: string; characterId: number; e: LogEvent }

export interface Totals {
  dealt: number; taken: number; reps: number; repsGiven: number; capGiven: number; capReceived: number; neut: number;
  lines: number; unknown: number;
  /** damage lines whose other party has a ship but no pilot name (overview settings). */
  damageLines: number; namelessDamage: number;
}
export interface FightStats { reportId: string; totals: Totals; buckets: Map<number, { dealt: number; taken: number }> }
export interface Point { secondsAgo: number; dealt: number; taken: number }

export const BUCKET_SECONDS = 10;
export const WINDOW_SECONDS = 300;
const FEED_MAX = 200;

const emptyTotals = (): Totals => ({ dealt: 0, taken: 0, reps: 0, repsGiven: 0, capGiven: 0, capReceived: 0, neut: 0, lines: 0, unknown: 0, damageLines: 0, namelessDamage: 0 });

export function epochSeconds(iso: string): number { return Math.floor(Date.parse(iso) / 1000); }

export class Tracker {
  feed: FeedItem[] = [];
  fights = new Map<string, FightStats>();
  lastSeq = 0;
  private sessions = new Map<number, ReturnType<typeof createSession>>();

  /** Add lines from `sent_since`. Lines at or below the last seen seq are ignored. */
  ingest(lines: SentLine[]): boolean {
    const fresh = lines.filter(l => l.seq > this.lastSeq).sort((a, b) => a.seq - b.seq);
    if (!fresh.length) return false;
    const items: FeedItem[] = [];
    for (const line of fresh) {
      let s = this.sessions.get(line.character_id);
      if (!s) { s = createSession(); this.sessions.set(line.character_id, s); }
      const e = s.parse(line.raw);
      items.push({ seq: line.seq, reportId: line.report_id, characterId: line.character_id, e });
      this.count(line, e);
      this.lastSeq = line.seq;
    }
    this.feed = [...items.reverse(), ...this.feed].slice(0, FEED_MAX);
    return true;
  }

  private count(line: SentLine, e: LogEvent) {
    let f = this.fights.get(line.report_id);
    if (!f) { f = { reportId: line.report_id, totals: emptyTotals(), buckets: new Map() }; this.fights.set(line.report_id, f); }
    const t = f.totals;
    t.lines++;
    if (e.kind === 'unknown') t.unknown++;
    const amount = e.amount ?? 0;
    if (e.kind === 'damage_dealt' || e.kind === 'damage_taken') {
      t.damageLines++;
      if (!e.party.name && e.party.ship) t.namelessDamage++;
      const b = Math.floor(epochSeconds(e.timestamp ?? line.timestamp) / BUCKET_SECONDS);
      const cell = f.buckets.get(b) ?? { dealt: 0, taken: 0 };
      if (e.kind === 'damage_dealt') { t.dealt += amount; cell.dealt += amount; } else { t.taken += amount; cell.taken += amount; }
      f.buckets.set(b, cell);
    } else if (e.kind === 'repair_received') t.reps += amount;
    else if (e.kind === 'repair_given') t.repsGiven += amount;
    else if (e.kind === 'cap_transfer_given') t.capGiven += amount;
    else if (e.kind === 'cap_transfer_received') t.capReceived += amount;
    else if (e.kind === 'neut_dealt') t.neut += amount;
  }

  /** Damage per 10 s over the five minutes before `nowSeconds`, oldest first. */
  series(reportId: string | null, nowSeconds: number): Point[] {
    const f = reportId ? this.fights.get(reportId) : undefined;
    const last = Math.floor(nowSeconds / BUCKET_SECONDS);
    const n = WINDOW_SECONDS / BUCKET_SECONDS;
    const out: Point[] = [];
    for (let i = n - 1; i >= 0; i--) {
      const c = f?.buckets.get(last - i);
      out.push({ secondsAgo: i * BUCKET_SECONDS, dealt: c?.dealt ?? 0, taken: c?.taken ?? 0 });
    }
    return out;
  }

  totals(reportId: string | null): Totals { return (reportId && this.fights.get(reportId)?.totals) || emptyTotals(); }
}

/** Warnings worth showing, from what was sent for a fight. */
export function notices(t: Totals): { formatUnknown: boolean; namesMissing: boolean } {
  return {
    formatUnknown: t.lines >= 10 && t.unknown / t.lines >= 0.3,
    namesMissing: t.damageLines >= 10 && t.namelessDamage / t.damageLines >= 0.8,
  };
}

/** 12 345 → "12.3k", for the tray. */
export function compact(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
