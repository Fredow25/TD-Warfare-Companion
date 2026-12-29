// Per-session state: turret ammo from reload lines.
//
// Rules (from the brief, checked against real logs):
//  - missiles: the weapon name is the charge → ammoSource 'weapon' (done in parse.ts);
//  - outgoing turret fire: the last reload of that gun's GROUP in this session → 'reload';
//    before the first reload, or if it can't be told apart, → null / 'unknown';
//  - incoming turret fire: always unknown.
//  - Two racks of the same group loading DIFFERENT charges: the log names only the group,
//    so we can't tell which shot used which → unknown until a later reload settles it.
//    "Same reload" = reloads of one group within RELOAD_BURST_MS of each other (racks
//    reload together when you swap ammo on all of them).
import { parseLine, type ParseOptions } from './parse.ts';
import type { LogEvent } from './types.ts';
import { turretGroup } from './weapons.ts';

const RELOAD_BURST_MS = 15_000;

interface GroupAmmo { charge: string | null; at: number; charges: Set<string> }

export class AmmoTracker {
  private groups = new Map<string, GroupAmmo>();

  /** Feed every event of the session, in order; returns the same event with ammo filled. */
  apply(e: LogEvent): LogEvent {
    if (e.kind === 'reload' && e.reload) {
      const t = e.timestamp ? Date.parse(e.timestamp) : NaN;
      const key = e.reload.moduleGroup.toLowerCase();
      const prev = this.groups.get(key);
      if (prev && Number.isFinite(t) && t - prev.at <= RELOAD_BURST_MS) {
        prev.charges.add(e.reload.charge);
        prev.at = t;
        prev.charge = prev.charges.size === 1 ? e.reload.charge : null;
      } else {
        this.groups.set(key, { charge: e.reload.charge, at: Number.isFinite(t) ? t : 0, charges: new Set([e.reload.charge]) });
      }
      return e;
    }
    if (e.weaponClass !== 'turret' || !e.weapon) return e;
    if (e.kind !== 'damage_dealt' && e.kind !== 'miss_dealt') return e;   // incoming: unknown
    const g = turretGroup(e.weapon);
    const ammo = g ? this.groups.get(g.toLowerCase()) : undefined;
    if (ammo?.charge) { e.ammo = ammo.charge; e.ammoSource = 'reload'; }
    return e;
  }

  reset(): void { this.groups.clear(); }
}

/** Convenience: a parser bound to one log session (one file). */
export function createSession(opts: ParseOptions = {}) {
  const ammo = new AmmoTracker();
  return { parse: (raw: string): LogEvent => ammo.apply(parseLine(raw, opts)), ammo };
}
