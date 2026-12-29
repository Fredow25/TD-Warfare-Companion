// In-memory state of the mock TD Warfare server. Deliberately simple: restart = clean slate.
import crypto from 'node:crypto';
import type { ActiveReport, LinkedCharacter, RawLine, ReportState } from '@td-warfare/contract';

export interface MockCharacter extends LinkedCharacter {}

export interface Flow {
  id: string; codeChallenge: string; redirectUri: string; state: string; expiresAt: number;
  code?: string; characters?: number[];
  /** Set when started with a device token: the sign-in adds characters to that device. */
  deviceHash?: string;
}
export interface Device { id: string; tokenHash: string; name: string | null; characters: number[]; createdAt: number }
export interface Report { reportId: string; title: string; systems: { systemId: number; name: string }[]; startedAt: string; state: ReportState; closedAt: number | null }
export interface StoredLine extends RawLine { reportId: string; characterId: number; sessionId: string; receivedAt: number; deviceId: string }
export interface Fault { route: string; status: number; remaining: number }

export const DEFAULT_CHARACTERS: MockCharacter[] = [
  { characterId: 90000001, characterName: 'Pilot 01', corporationTicker: 'TK01', allianceTicker: 'TD' },
  { characterId: 90000002, characterName: 'Pilot 02', corporationTicker: 'TK01', allianceTicker: 'TD' },
  { characterId: 90000003, characterName: 'Pilot 03', corporationTicker: 'TK02', allianceTicker: null },
];

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('base64url');

export class Store {
  characters: MockCharacter[];
  flows = new Map<string, Flow>();
  devices = new Map<string, Device>();          // by tokenHash
  reports = new Map<string, Report>();
  lines = new Map<string, StoredLine>();        // key: reportId|sessionId|offset
  faults: Fault[] = [];
  offlineUntil = 0;                             // ms epoch; Infinity = until /mock/online
  /** Where "ESI" sees a character (set with /mock/location). A character with one counts as locationShared. */
  locations = new Map<number, { systemId: number; name: string; observedAt: string }>();

  constructor(characters: MockCharacter[] = DEFAULT_CHARACTERS) { this.characters = characters; }

  reset() {
    this.flows.clear(); this.devices.clear(); this.reports.clear(); this.lines.clear();
    this.faults = []; this.offlineUntil = 0; this.locations.clear();
  }

  newReportId(): string {
    let id: string;
    do { id = 'BR-' + Array.from(crypto.randomBytes(4), b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join(''); } while (this.reports.has(id));
    return id;
  }

  openReport(r: { title?: string; systems: { systemId: number; name: string }[]; startedAt?: string; reportId?: string }): Report {
    const report: Report = {
      reportId: r.reportId ?? this.newReportId(),
      title: r.title ?? `${r.systems[0]?.name ?? 'Unknown'} — Mock fight`,
      systems: r.systems,
      startedAt: r.startedAt ?? new Date(Date.now() - 5 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      state: 'live', closedAt: null,
    };
    this.reports.set(report.reportId, report);
    return report;
  }

  closeReport(id: string): Report | null {
    const r = this.reports.get(id);
    if (!r) return null;
    r.state = 'closed'; r.closedAt = Date.now();
    return r;
  }

  /** Live reports plus those closed in the last 10 minutes. */
  activeReports(baseUrl: string): ActiveReport[] {
    const cutoff = Date.now() - 10 * 60_000;
    return [...this.reports.values()]
      .filter(r => r.state === 'live' || (r.closedAt ?? 0) >= cutoff)
      .map(r => ({ reportId: r.reportId, title: r.title, systems: r.systems, startedAt: r.startedAt, state: r.state, url: `${baseUrl}/mock/reports/${r.reportId}` }));
  }

  /** Consume one matching fault, if any. */
  takeFault(route: string): Fault | null {
    const f = this.faults.find(x => (x.route === route || x.route === '*') && x.remaining > 0);
    if (!f) return null;
    f.remaining--;
    this.faults = this.faults.filter(x => x.remaining > 0);
    return f;
  }

  isOffline() { return Date.now() < this.offlineUntil; }
}
