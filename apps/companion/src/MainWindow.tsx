// Main window, 1000 x 700: status band, characters, totals, chart, what's being sent, footer.
// Every value from logs or the server is rendered as React text, never as HTML.
import type { LogEvent } from '@td-warfare/log-parser';
import { api, focusReport, type Character, type Report, type Snapshot } from './api.ts';
import { Chart } from './Chart.tsx';
import { t } from './strings.ts';
import { notices, type FeedItem, type Point, type Totals } from './tracker.ts';
import { Switch } from './ui.tsx';

type Run = (p: Promise<unknown>) => Promise<boolean>;

export interface Band { tone: 'fight' | 'calm'; headline: string; line: string; ask: Report | null }

/** What the status band says, in priority order. Also used for the tray. */
export function band(s: Snapshot): Band {
  const live = focusReport(s);
  const calm = (headline: string, line: string): Band => ({ tone: 'calm', headline, line, ask: null });
  if (s.connectivity === 'signed_out') return calm(t.band.signedOut, t.band.signedOutLine);
  if (!s.folder_found) return calm(t.band.folderMissing, t.band.folderMissingLine);
  if (s.paused) return calm(t.band.paused, t.band.pausedLine);
  if (s.connectivity === 'offline') return calm(t.band.offline, t.band.offlineLine(s.queued));
  if (live) {
    if (s.share_mode === 'ask' && live.consent === null) return { tone: 'fight', headline: t.band.askReport, line: t.band.askLine(live.title), ask: live };
    if (live.consent !== false) {
      const systems = live.systems.join(', ');
      const sharing = s.characters.some(c => c.state === 'sharing');
      return { tone: 'fight', headline: t.band.fight, line: sharing ? t.band.fightLine(live.title, systems) : t.band.fightNobody(systems), ask: null };
    }
  }
  return calm(t.band.watching, s.share_mode === 'ask' ? t.band.watchingAskLine : t.band.watchingLine);
}

export function MainWindow({ snap, run, feed, totals, points, fightTitle, fightLive, signingIn, onSignIn, update, onInstall, installing, error, onDismissError }: {
  snap: Snapshot; run: Run; feed: FeedItem[]; totals: Totals; points: Point[]; fightTitle: string | null; fightLive: boolean;
  signingIn: boolean; onSignIn: () => void; update: string | null; onInstall: () => void; installing: boolean;
  error: string | null; onDismissError: () => void;
}) {
  const b = band(snap);
  const live = focusReport(snap);
  const warn = notices(totals);
  const signedOut = snap.connectivity === 'signed_out';
  const names = new Map(snap.characters.map(c => [c.character_id, c.name]));
  const locating = new Set(snap.characters.filter(c => c.location_shared).map(c => c.character_id));

  return (
    <>
      <section className={`band ${b.tone === 'fight' ? 'fight' : ''}`} aria-labelledby="band-headline">
        <div className="text">
          <h1 id="band-headline" aria-live="polite">{b.tone === 'fight' && !b.ask && <span className="pulse" aria-hidden="true" />}{b.headline}</h1>
          <p className="line" title={b.line}>{b.line}</p>
        </div>
        <div className="actions">
          {b.ask && <>
            <button className="btn primary" onClick={() => run(api.setConsent(b.ask!.report_id, true))}>{t.band.share}</button>
            <button className="btn" onClick={() => run(api.setConsent(b.ask!.report_id, false))}>{t.band.dontShare}</button>
          </>}
          {signedOut && <button className="btn primary" onClick={onSignIn} disabled={signingIn}>{signingIn ? t.setup.signIn.waiting : t.band.signIn}</button>}
          {!signedOut && !snap.folder_found && <button className="btn primary" onClick={() => run(api.pickFolder(t.setup.folder.pickTitle))}>{t.band.chooseFolder}</button>}
          {live?.url && <button className="btn" onClick={() => run(api.openReport(live.report_id))}>{t.band.openReport}</button>}
          {!signedOut && (snap.paused
            ? <button className="btn primary" onClick={() => run(api.setPaused(false))}>{t.band.resume}</button>
            : <button className="btn" onClick={() => run(api.setPaused(true))}>{t.band.pause}</button>)}
        </div>
      </section>

      <div className="notices">
        {snap.questions.map(q => (
          <div className="notice question" key={q.report_id + q.session_id} role="alert">
            <p><strong>{t.band.question(q.character_name ?? names.get(q.character_id) ?? t.characters.unknown(q.character_id), q.report_title)}</strong><br /><span className="secondary">{locating.has(q.character_id) ? t.band.questionHint : t.band.questionHintNoLocation}</span></p>
            <div className="actions">
              <button className="btn primary" onClick={() => run(api.answer(q.report_id, q.session_id, true))}>{t.band.yes}</button>
              <button className="btn" onClick={() => run(api.answer(q.report_id, q.session_id, false))}>{t.band.no}</button>
            </div>
          </div>
        ))}
        {error && <div className="notice error" role="alert"><p>{t.notices.error(error)}</p><button className="btn ghost" onClick={onDismissError}>{t.notices.dismiss}</button></div>}
        {warn.formatUnknown && <div className="notice"><p>{t.notices.formatUnknown}</p></div>}
        {warn.namesMissing && <div className="notice"><p>{t.notices.namesMissing}</p></div>}
      </div>

      <div className="body">
        <aside className="left" aria-labelledby="chars-heading">
          <h2 id="chars-heading">{t.characters.heading}</h2>
          {snap.characters.length === 0
            ? <p className="muted">{t.notices.noLogs}</p>
            : <ul className="chars">{snap.characters.map(c => <CharacterRow key={c.character_id} c={c} run={run} />)}</ul>}
          <p className="footnote">{t.characters.footnote}</p>
        </aside>

        <div className="right">
          <section aria-label={fightTitle ?? t.stats.none}>
            <p className="fightname">{fightTitle ? (fightLive ? t.stats.thisFight(fightTitle) : t.stats.lastFight(fightTitle)) : t.stats.none}</p>
            <div className="tiles">
              <Tile label={t.stats.dealt} value={totals.dealt} color="var(--dealt)" />
              <Tile label={t.stats.taken} value={totals.taken} color="var(--taken)" dashed />
              <PairTile label={t.stats.reps} given={totals.repsGiven} received={totals.reps} color="var(--reps)" />
              <PairTile label={t.stats.cap} given={totals.capGiven} received={totals.capReceived} color="var(--text-2)" />
              <Tile label={t.stats.neut} value={totals.neut} color="var(--muted)" />
            </div>
          </section>
          <Chart points={points} />
          <section className="feed" aria-labelledby="feed-heading">
            <header><h2 id="feed-heading">{t.feed.heading}</h2></header>
            {feed.length === 0
              ? <p className="empty">{t.feed.empty}</p>
              : <ol>{feed.map(f => <FeedRow key={f.seq} e={f.e} />)}</ol>}
          </section>
        </div>
      </div>

      <footer className="footer">
        <span className="conn" role="status"><span className={`dot ${snap.connectivity}`} />{t.footer.connectivity[snap.connectivity]}</span>
        {snap.queued > 0 && <span className="num">{t.footer.queued(snap.queued)}</span>}
        <span className="num">{t.footer.sent(snap.sent_total)}</span>
        <span className="grow" />
        {update && <>
          <span>{t.footer.update(update)}</span>
          <button className="btn primary" onClick={onInstall} disabled={installing}>{installing ? t.footer.installing : t.footer.install}</button>
        </>}
        <span className="muted">{t.footer.eveTime}</span>
      </footer>
    </>
  );
}

function CharacterRow({ c, run }: { c: Character; run: Run }) {
  const name = c.name ?? t.characters.unknown(c.character_id);
  const cls = c.state === 'sharing' ? 'on' : c.state === 'waiting' || c.state === 'other_system' ? 'warn' : '';
  return (
    <li className="char">
      <div className="who">
        <div className="name" title={name}>{name}</div>
        <div className={`state ${cls}`}>
          <span className={`dot ${c.active ? 'live' : ''}`} aria-hidden="true" />
          {t.characters.state[c.state]}
          {c.last_system && <> · {c.last_system}{c.system_from_eve && <span className="secondary"> ({t.characters.fromEve})</span>}</>}
          {c.active && <span className="sr-only">, {t.characters.playing}</span>}
        </div>
        {c.linked && !c.location_shared && <div className="state secondary">{t.characters.locationOff}</div>}
      </div>
      <Switch checked={c.linked && c.enabled} disabled={!c.linked} label={t.characters.switchLabel(name)} onChange={v => run(api.setCharacterEnabled(c.character_id, v))} />
    </li>
  );
}

const fmt = (v: number) => v >= 1_000_000 ? `${(v / 1_000_000).toFixed(2)}M` : Math.round(v).toLocaleString('en-US');

/** Two numbers in one tile: what you gave and what you received. */
function PairTile({ label, given, received, color }: { label: string; given: number; received: number; color: string }) {
  return (
    <div className="tile">
      <div className="label">
        <svg width="12" height="4" aria-hidden="true"><line x1="0" y1="2" x2="12" y2="2" stroke={color} strokeWidth="3" /></svg>
        {label}
      </div>
      <dl className="pair">
        <div><dt>{t.stats.given}</dt><dd title={Math.round(given).toLocaleString('en-US')}>{fmt(given)}</dd></div>
        <div><dt>{t.stats.received}</dt><dd title={Math.round(received).toLocaleString('en-US')}>{fmt(received)}</dd></div>
      </dl>
    </div>
  );
}

function Tile({ label, value, color, dashed }: { label: string; value: number; color: string; dashed?: boolean }) {
  const exact = Math.round(value).toLocaleString('en-US');
  return (
    <div className="tile">
      <div className="label">
        <svg width="12" height="4" aria-hidden="true"><line x1="0" y1="2" x2="12" y2="2" stroke={color} strokeWidth="3" strokeDasharray={dashed ? '3 2' : undefined} /></svg>
        {label}
      </div>
      <div className="value" title={exact}>{fmt(value)}</div>
    </div>
  );
}

const DIRECTION: Record<string, string> = {
  damage_dealt: 'dealt', miss_dealt: 'dealt', neut_dealt: 'dealt', nos_dealt: 'dealt', tackle_dealt: 'dealt',
  damage_taken: 'taken', miss_taken: 'taken', neut_taken: 'taken', nos_taken: 'taken', tackle_taken: 'taken',
  repair_received: 'reps', cap_transfer_received: 'reps', repair_given: 'reps', cap_transfer_given: 'reps',
};

function FeedRow({ e }: { e: LogEvent }) {
  const time = e.timestamp ? e.timestamp.slice(11, 19) : '--:--:--';
  const dir = DIRECTION[e.kind] ?? '';
  if (e.kind === 'reload' && e.reload) {
    return <li><span className="t">{time}</span><span className="amt muted">{t.feed.kind.reload}</span><span className="who">{t.feed.reload(e.reload.charge, e.reload.moduleGroup)}</span><span className="meta" /></li>;
  }
  if (e.kind === 'unknown') {
    return <li><span className="t">{time}</span><span className="amt muted">—</span><span className="who muted">{t.feed.unrecognized}</span><span className="meta" /></li>;
  }
  const p = e.kind === 'tackle_seen' && e.actor ? e.actor : e.party;
  const who = [p.name ?? p.ship ?? '?', p.ticker ? `[${p.ticker}]` : '', p.name && p.ship ? `(${p.ship})` : ''].filter(Boolean).join(' ');
  const ammo = e.ammo ?? (e.weaponClass === 'turret' && (e.kind === 'damage_dealt' || e.kind === 'miss_dealt') ? t.feed.ammoUnknown : null);
  const meta = [e.qualityText, e.weapon && e.weapon !== e.ammo ? e.weapon : null, ammo].filter(Boolean).join(' · ');
  const amount = e.amount !== null ? Math.round(e.amount).toLocaleString('en-US') : t.feed.kind[e.kind] ?? '';
  return (
    <li>
      <span className="t">{time}</span>
      <span className={`amt ${dir}${e.amount === null ? ' word' : ''}`}>{amount}</span>
      <span className="who" title={who}><span className="sr-only">{t.feed.kind[e.kind]} </span>{who}</span>
      <span className="meta" title={meta}>{meta}</span>
    </li>
  );
}
