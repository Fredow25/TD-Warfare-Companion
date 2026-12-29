// First-run setup, 560 x 700: sign in, check the log folder, choose when to share.
import { useState } from 'react';
import { api, type AppInfo, type Snapshot } from './api.ts';
import { t } from './strings.ts';
import { Switch } from './ui.tsx';
import mascot from './assets/mascot.png';

export function Setup({ snap, info, run, onDone }: { snap: Snapshot; info: AppInfo; run: (p: Promise<unknown>) => Promise<boolean>; onDone: () => void }) {
  // The browser preview harness can open a given step; inside the app it is always 0.
  const [step, setStep] = useState<number>(() => (globalThis as { __PREVIEW_STEP__?: number }).__PREVIEW_STEP__ ?? 0);
  const [signingIn, setSigningIn] = useState(false);
  const [autostart, setAutostart] = useState(info.autostart);
  const total = 3;
  const linked = snap.characters.filter(c => c.linked);
  const signedIn = snap.connectivity !== 'signed_out';

  const signIn = async () => { setSigningIn(true); await run(api.signIn()); setSigningIn(false); };
  const finish = async () => { if (await run(api.finishSetup())) onDone(); };

  return (
    <main className="setup-main">
      <div className="steps" aria-hidden="true">{Array.from({ length: total }, (_, i) => <span key={i} className={i <= step ? 'done' : ''} />)}</div>
      <div className="setup-head">
        <img className="setup-mascot" src={mascot} alt="" draggable={false} />
        <div>
        <p className="stepno">{t.setup.stepOf(step + 1, total)}</p>
        <h1>{[t.setup.signIn.heading, t.setup.folder.heading, t.setup.share.heading][step]}</h1>
        </div>
      </div>

      {step === 0 && (
        <div className="card">
          <p className="secondary">{t.setup.signIn.body}</p>
          <p className="secondary">{t.setup.signIn.location}</p>
          <p className="muted legal-note">{t.legal.risk}</p>
          {!signedIn ? (
            <div className="row">
              <button className="btn primary" onClick={signIn} disabled={signingIn} autoFocus>{t.setup.signIn.button}</button>
              {signingIn && <span className="muted" role="status">{t.setup.signIn.waiting}</span>}
            </div>
          ) : (
            <>
              <h2>{t.setup.signIn.linked}</h2>
              {linked.length === 0 ? <p className="muted">{t.setup.signIn.none}</p> :
                <ul className="linked">{linked.map(c => <li key={c.character_id}>{c.name ?? t.characters.unknown(c.character_id)}</li>)}</ul>}
              <div className="row">
                <button className="btn" onClick={signIn} disabled={signingIn}>{t.setup.signIn.addMore}</button>
                {signingIn && <span className="muted" role="status">{t.setup.signIn.waiting}</span>}
              </div>
              <p className="muted" style={{ fontSize: 12 }}>{t.setup.signIn.addMoreHint}</p>
            </>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="card">
          <p className="secondary">{t.setup.folder.body}</p>
          <div className="row">
            <div className="path">{snap.folder}</div>
          </div>
          <div className="row">
            <span className={snap.folder_found ? 'ok' : 'bad'} role="status">{snap.folder_found ? `✓ ${t.setup.folder.found}` : `✗ ${t.setup.folder.notFound}`}</span>
            <span style={{ flex: 1 }} />
            <button className="btn" onClick={() => run(api.pickFolder(t.setup.folder.pickTitle))} autoFocus>{t.setup.folder.change}</button>
          </div>
          {!snap.folder_found && <p className="muted" style={{ fontSize: 12 }}>{t.setup.folder.hint}</p>}
        </div>
      )}

      {step === 2 && (
        <div className="card" role="group" aria-labelledby="share-heading">
          <span id="share-heading" className="sr-only">{t.setup.share.heading}</span>
          <ShareChoice snap={snap} run={run} />
          <div className="row" style={{ marginTop: 6 }}>
            <div style={{ flex: 1 }}>
              <strong id="autostart-label">{t.setup.share.autostart}</strong>
              <div className="muted" style={{ fontSize: 12 }}>{t.setup.share.autostartHint}</div>
            </div>
            <Switch checked={autostart} labelledBy="autostart-label" onChange={async v => { if (await run(api.setAutostart(v))) setAutostart(v); }} />
          </div>
        </div>
      )}
      {step === 2 && <p className="muted legal-note">{t.legal.whoSees} {t.legal.stored}</p>}

      <div className="setup-actions">
        {step > 0 && <button className="btn ghost" onClick={() => setStep(s => s - 1)}>{t.setup.back}</button>}
        <span className="spacer" />
        {step === 0 && !signedIn && <button className="btn ghost" onClick={() => setStep(1)}>{t.setup.signIn.skip}</button>}
        {step < total - 1
          ? <button className="btn primary" onClick={() => setStep(s => s + 1)} disabled={step === 0 && !signedIn}>{t.setup.next}</button>
          : <button className="btn primary" onClick={finish}>{t.setup.finish}</button>}
      </div>
    </main>
  );
}

export function ShareChoice({ snap, run }: { snap: Snapshot; run: (p: Promise<unknown>) => Promise<boolean> }) {
  return (
    <>
      <label className="choice">
        <input type="radio" name="share" checked={snap.share_mode === 'auto'} onChange={() => run(api.setShareMode(false))} />
        <div><strong>{t.setup.share.auto}</strong><span>{t.setup.share.autoHint}</span></div>
      </label>
      <label className="choice">
        <input type="radio" name="share" checked={snap.share_mode === 'ask'} onChange={() => run(api.setShareMode(true))} />
        <div><strong>{t.setup.share.ask}</strong><span>{t.setup.share.askHint}</span></div>
      </label>
    </>
  );
}
