// The probe report: line-type counts, distinct shapes, and a verdict on every VERIFY
// assumption in the companion brief. Pure function of the parsed files.
import type { LogFile, Entry } from './logfiles.ts';
import { shapeOf, stripMarkup, hasMarkup, segments } from './shapes.ts';

export interface Verdict { id: string; claim: string; status: 'FOUND' | 'NOT FOUND' | 'PARTIAL' | 'REVIEW'; detail: string; example?: string }
export interface Report {
  files: number; lines: number; types: [string, number][];
  shapes: { type: string; shape: string; count: number; example: string }[];
  verdicts: Verdict[];
  weapons: [string, number][];
}

const RELOAD_RE = /Loading the (.+?) into the (.+?); this will take approximately ([\d.]+) seconds/i;
const JUMP_RE = /^Jumping from (.+?) to (.+?)$/i;
const UNDOCK_RE = /^Undocking from (.+?) to (.+?) solar system/i;
const HIT_RE = /\b(Wrecks|Smashes|Penetrates|Hits|Glances Off|Grazes|Barely Scratches)\s*$/i;
const short = (s: string, n = 220) => (s.length > n ? s.slice(0, n) + '…' : s);
const tsOf = (e: Entry) => (e.ts ? Date.parse(e.ts) : NaN);

export function buildReport(files: LogFile[], maxShapes = 80): Report {
  const types = new Map<string, number>();
  const shapes = new Map<string, { type: string; shape: string; count: number; example: string }>();
  const weapons = new Map<string, number>();
  let lines = 0, untimed = 0, combat = 0, combatMarkup = 0;
  const reloads: Entry[] = [], jumps: Entry[] = [], undocks: Entry[] = [];

  for (const f of files) for (const e of f.entries) {
    lines++;
    const type = e.type ?? '(untimestamped)';
    if (!e.ts) untimed++;
    types.set(type, (types.get(type) || 0) + 1);
    const key = `${type}\u0000${shapeOf(e.body)}`;
    const s = shapes.get(key) || { type, shape: shapeOf(e.body), count: 0, example: short(stripMarkup(e.body)) };
    s.count++; shapes.set(key, s);

    const text = stripMarkup(e.body);
    if (type === 'combat') {
      combat++; if (hasMarkup(e.body)) combatMarkup++;
      // "… - <weapon> - <hit quality>": the field before the hit quality is the weapon/module.
      const parts = text.split(' - ').map(p => p.trim());
      const w = HIT_RE.test(parts[parts.length - 1] || '') ? parts[parts.length - 2] : parts.length > 1 ? parts[parts.length - 1] : null;
      const wn = w?.replace(/^[-\s]+/, '').trim();
      if (wn) weapons.set(wn, (weapons.get(wn) || 0) + 1);
    }
    if (RELOAD_RE.test(text)) reloads.push(e);
    if (JUMP_RE.test(text)) jumps.push(e);
    if (UNDOCK_RE.test(text)) undocks.push(e);
  }

  const v: Verdict[] = [];
  // ---- filename ----
  const withId = files.filter(f => f.filenameMatch?.[3]), noId = files.filter(f => f.filenameMatch && !f.filenameMatch[3]), odd = files.filter(f => !f.filenameMatch);
  v.push({ id: 'filename', claim: 'Filename is YYYYMMDD_HHMMSS_<characterID>.txt (older files may lack the id)',
    status: !files.length ? 'NOT FOUND' : odd.length ? 'PARTIAL' : 'FOUND',
    detail: `${withId.length} with id, ${noId.length} without id, ${odd.length} other` + (noId.length ? ` — e.g. ${noId[0].name} (${noId[0].entries.length} lines, listener ${noId[0].header.listener ? 'present' : 'absent'})` : ''),
    example: (withId[0] || noId[0] || odd[0])?.name });
  // ---- header ----
  const hasL = files.filter(f => f.header.listener).length, hasS = files.filter(f => f.header.sessionStarted).length;
  v.push({ id: 'header', claim: 'Header contains "Listener: <name>" and "Session Started: <time>"',
    status: hasL === files.length && hasS === files.length ? 'FOUND' : hasL || hasS ? 'PARTIAL' : 'NOT FOUND',
    detail: `Listener in ${hasL}/${files.length} files, Session Started in ${hasS}/${files.length}`,
    example: files.find(f => f.header.sessionStarted)?.header.sessionStarted ?? undefined });
  // ---- encoding ----
  const enc = new Map<string, number>(); for (const f of files) enc.set(f.encoding, (enc.get(f.encoding) || 0) + 1);
  const le = new Map<string, number>(); for (const f of files) le.set(f.lineEnding, (le.get(f.lineEnding) || 0) + 1);
  v.push({ id: 'encoding', claim: 'Encoding is UTF-8, possibly with a BOM',
    status: [...enc.keys()].every(k => k.startsWith('utf8') && k !== 'invalid-utf8') ? 'FOUND' : 'PARTIAL',
    detail: `encodings: ${[...enc].map(([k, n]) => `${k} ×${n}`).join(', ')}; line endings: ${[...le].map(([k, n]) => `${k} ×${n}`).join(', ')}` });
  // ---- UTC ----
  // A file's mtime is an absolute instant; its last line's timestamp is written in EVE
  // time. If EVE time is UTC the two agree to within a few minutes.
  const deltas = files.map(f => { const last = [...f.entries].reverse().find(e => e.ts); return last ? (f.mtime.getTime() - tsOf(last)) / 60000 : NaN; })
    .filter(Number.isFinite).sort((a, b) => a - b);
  const med = deltas.length ? deltas[Math.floor(deltas.length / 2)] : NaN;
  v.push({ id: 'utc', claim: 'Timestamps are EVE time (UTC)',
    status: !deltas.length ? 'NOT FOUND' : Math.abs(med) <= 5 ? 'FOUND' : 'REVIEW',
    detail: deltas.length ? `median (file mtime − last line time) = ${med.toFixed(1)} min over ${deltas.length} files; local UTC offset is ${-new Date().getTimezoneOffset()} min` : 'no timestamped lines' });
  // ---- markup ----
  v.push({ id: 'markup', claim: 'Combat lines contain markup that must be stripped',
    status: !combat ? 'NOT FOUND' : combatMarkup === combat ? 'FOUND' : 'PARTIAL',
    detail: `${combatMarkup}/${combat} combat lines contain <tags>; ${untimed} lines have no timestamp prefix`,
    example: files.flatMap(f => f.entries).find(e => e.type === 'combat' && hasMarkup(e.body))?.raw });
  // ---- reload ----
  v.push({ id: 'reload', claim: 'A reload writes "(notify) Loading the <charge> into the <module>; this will take approximately <n> seconds."',
    status: reloads.length ? 'FOUND' : 'NOT FOUND',
    detail: reloads.length ? `${reloads.length} reload lines, types: ${[...new Set(reloads.map(r => r.type))].join(', ')}` : 'No reload lines. Turret ammo tracking cannot work from these logs — drop it (see brief).',
    example: reloads[0] ? stripMarkup(reloads[0].body) : undefined });
  // ---- location ----
  v.push({ id: 'location', claim: 'Jumps and undocking write lines that name the solar system',
    status: jumps.length && undocks.length ? 'FOUND' : jumps.length || undocks.length ? 'PARTIAL' : 'NOT FOUND',
    detail: `${jumps.length} jump lines, ${undocks.length} undock lines` + (jumps[0] ? ` (type: ${jumps[0].type})` : ''),
    example: [jumps[0], undocks[0]].filter(Boolean).map(e => stripMarkup(e!.body)).join('  |  ') || undefined });
  // ---- weapons (missiles/drones by name, turrets by gun) ----
  v.push({ id: 'weapons', claim: 'Missiles and drones appear under their own name; turrets show the gun, not the ammo',
    status: weapons.size ? 'REVIEW' : 'NOT FOUND',
    detail: weapons.size ? 'Check the weapon list below: missile names (e.g. "Scourge Heavy Missile") vs gun names (e.g. "425mm AutoCannon II")' : 'no combat lines' });
  // ---- concurrent clients ----
  const spans = files.map(f => { const t = f.entries.map(tsOf).filter(Number.isFinite); return t.length ? { f, a: Math.min(...t), b: Math.max(...t) } : null; }).filter(Boolean) as { f: LogFile; a: number; b: number }[];
  let overlaps = 0; let ex = '';
  for (let i = 0; i < spans.length; i++) for (let j = i + 1; j < spans.length; j++)
    if (spans[i].a < spans[j].b && spans[j].a < spans[i].b) { overlaps++; ex ||= `${spans[i].f.name} ↔ ${spans[j].f.name}`; }
  v.push({ id: 'concurrent', claim: 'One file per client session; several clients can run at once',
    status: overlaps ? 'FOUND' : 'REVIEW', detail: `${overlaps} pairs of files with overlapping time ranges`, example: ex || undefined });

  return {
    files: files.length, lines,
    types: [...types].sort((a, b) => b[1] - a[1]),
    shapes: [...shapes.values()].sort((a, b) => b.count - a.count).slice(0, maxShapes),
    verdicts: v,
    weapons: [...weapons].sort((a, b) => b[1] - a[1]).slice(0, 25),
  };
}

export function formatReport(r: Report, totalShapes?: number): string {
  const out: string[] = [];
  out.push(`# Gamelog probe report`, '', `${r.files} files · ${r.lines} lines`, '', '## Line types', '');
  for (const [t, n] of r.types) out.push(`- ${t}: ${n}`);
  out.push('', '## VERIFY items', '');
  for (const x of r.verdicts) {
    out.push(`- **${x.status}** — ${x.claim}`, `  - ${x.detail}`);
    if (x.example) out.push(`  - example: \`${x.example.replace(/`/g, "'")}\``);
  }
  out.push('', '## Weapons / modules seen in combat lines', '');
  for (const [w, n] of r.weapons) out.push(`- ${w}: ${n}`);
  out.push('', `## Line shapes (top ${r.shapes.length}${totalShapes ? ` of ${totalShapes}` : ''})`, '');
  for (const s of r.shapes) out.push(`- [${s.type}] ×${s.count}  \`${s.shape}\``, `  - e.g. \`${s.example.replace(/`/g, "'")}\``);
  return out.join('\n') + '\n';
}

export { segments };
