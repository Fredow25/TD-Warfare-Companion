// Entry point. Owns the engine snapshot, the sent-lines tracker, the tray texts and the
// window behaviour (close to tray, first-run setup, updates).
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { listen } from '@tauri-apps/api/event';
import { api, focusReport, type AppInfo, type Snapshot } from './api.ts';
import { band, MainWindow } from './MainWindow.tsx';
import { Settings } from './Settings.tsx';
import { Setup } from './Setup.tsx';
import { t } from './strings.ts';
import { compact, Tracker } from './tracker.ts';
import { Dialog, TitleBar } from './ui.tsx';
import './styles.css';

const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;

function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [, setVersion] = useState(0);          // bumps when the tracker changes
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [settings, setSettings] = useState(false);
  const [trayNotice, setTrayNotice] = useState(false);
  const [update, setUpdate] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const tracker = useRef(new Tracker());
  const titles = useRef(new Map<string, string>());
  const pulling = useRef(false);

  const run = useCallback(async (p: Promise<unknown>) => {
    try { await p; setError(null); return true; } catch (e) { setError(String(e)); return false; }
  }, []);

  useEffect(() => {
    api.appInfo().then(setInfo).catch(e => setError(String(e)));
    api.snapshot().then(setSnap).catch(() => {});
    const onSnap = listen<Snapshot>('snapshot', async ev => {
      const s = ev.payload;
      setSnap(s);
      setNow(Date.now());
      for (const r of s.reports) titles.current.set(r.report_id, r.title);
      if (s.last_seq > tracker.current.lastSeq && !pulling.current) {
        pulling.current = true;
        try { if (tracker.current.ingest(await api.sentSince(tracker.current.lastSeq))) setVersion(v => v + 1); }
        catch { /* next snapshot retries */ }
        finally { pulling.current = false; }
      }
    });
    const onClose = listen('close-requested', () => setTrayNotice(true));
    return () => { onSnap.then(f => f()); onClose.then(f => f()); };
  }, []);

  // Updates: check at start and every six hours (release builds with a configured feed only).
  useEffect(() => {
    if (!info?.updates) return;
    const check = () => api.checkUpdate().then(v => setUpdate(v)).catch(() => {});
    check();
    const id = setInterval(check, UPDATE_EVERY_MS);
    return () => clearInterval(id);
  }, [info?.updates]);

  // Which fight the totals describe: the live report, else the last one we sent lines to.
  const live = snap ? focusReport(snap) : null;
  const fightId = live?.report_id ?? tracker.current.feed[0]?.reportId ?? null;
  const totals = tracker.current.totals(fightId);
  const points = tracker.current.series(fightId, Math.floor(now / 1000));
  const fightTitle = fightId ? titles.current.get(fightId) ?? null : null;

  // Tray texts follow the snapshot. All strings come from strings.ts.
  useEffect(() => {
    if (!snap) return;
    const b = band(snap);
    api.updateTray({
      tooltip: `${t.appName} · ${b.headline}`, status: b.headline,
      stats: t.tray.stats(compact(totals.dealt), compact(totals.taken)),
      pause: snap.paused ? t.band.resume : t.band.pause,
      report: t.band.openReport, reportEnabled: !!live?.url, open: t.tray.open, quit: t.tray.quit,
    }).catch(() => {});
  }, [snap, totals.dealt, totals.taken, live?.url]);

  const signIn = async () => { setSigningIn(true); await run(api.signIn()); setSigningIn(false); };
  const toTray = () => { if (info && !info.tray_notice_seen) setTrayNotice(true); else run(api.hideToTray(false)); };
  const ackTray = async () => {
    setTrayNotice(false);
    setInfo(i => i && { ...i, tray_notice_seen: true });
    await run(api.hideToTray(true));
  };
  const install = async () => { setInstalling(true); if (!(await run(api.installUpdate()))) setInstalling(false); };

  if (!snap || !info) return <div className="app setup"><TitleBar onMinimize={toTray} onClose={toTray} /><main className="setup-main" aria-busy="true" /></div>;

  const trayDialog = trayNotice && (
    <Dialog title={t.notices.trayTitle} onClose={() => setTrayNotice(false)}>
      <p className="secondary">{t.notices.trayBody}</p>
      <div className="actions">
        <button className="btn ghost" onClick={() => run(api.quit())}>{t.notices.quit}</button>
        <button className="btn primary" onClick={ackTray} data-autofocus>{t.notices.trayOk}</button>
      </div>
    </Dialog>
  );

  if (!info.setup_done) {
    return (
      <div className="app setup">
        <TitleBar onMinimize={toTray} onClose={toTray} />
        <Setup snap={snap} info={info} run={run} onDone={() => api.appInfo().then(setInfo)} />
        {error && <div className="scrim" style={{ placeItems: 'end center', background: 'none', pointerEvents: 'none' }}><div className="notice error" role="alert" style={{ pointerEvents: 'auto', margin: 16 }}><p>{error}</p><button className="btn ghost" onClick={() => setError(null)}>{t.notices.dismiss}</button></div></div>}
        {trayDialog}
      </div>
    );
  }

  return (
    <div className="app">
      <TitleBar onMinimize={toTray} onClose={toTray} onSettings={() => setSettings(true)} />
      <MainWindow snap={snap} run={run} feed={tracker.current.feed} totals={totals} points={points}
        fightTitle={fightTitle} fightLive={!!live && live.report_id === fightId}
        signingIn={signingIn} onSignIn={signIn} update={update} onInstall={install} installing={installing}
        error={error} onDismissError={() => setError(null)} />
      {settings && <Settings snap={snap} info={info} run={run} onClose={() => setSettings(false)} onSignIn={signIn} signingIn={signingIn}
        onAutostart={v => setInfo(i => i && { ...i, autostart: v })} />}
      {trayDialog}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
