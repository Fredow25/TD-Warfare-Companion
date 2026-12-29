// Settings after setup: account, log folder, when to share, start with Windows.
import { useState } from 'react';
import { api, type AppInfo, type Snapshot } from './api.ts';
import { ShareChoice } from './Setup.tsx';
import { t } from './strings.ts';
import { Dialog, Switch } from './ui.tsx';

export function Settings({ snap, info, run, onClose, onSignIn, signingIn, onAutostart }: {
  snap: Snapshot; info: AppInfo; run: (p: Promise<unknown>) => Promise<boolean>; onClose: () => void;
  onSignIn: () => void; signingIn: boolean; onAutostart: (v: boolean) => void;
}) {
  const [autostart, setAutostart] = useState(info.autostart);
  const linked = snap.characters.filter(c => c.linked);
  const signedIn = snap.connectivity !== 'signed_out';
  return (
    <Dialog title={t.settings.title} onClose={onClose}>
      <section>
        <h2>{t.settings.account}</h2>
        {signedIn ? <>
          {linked.length ? <ul className="linked">{linked.map(c => <li key={c.character_id}>{c.name ?? t.characters.unknown(c.character_id)}</li>)}</ul> : <p className="muted">{t.setup.signIn.none}</p>}
          <div className="card" style={{ padding: 0, background: 'none', border: 0 }}>
            <div className="row">
              <button className="btn" onClick={onSignIn} disabled={signingIn}>{signingIn ? t.setup.signIn.waiting : t.setup.signIn.addMore}</button>
              <button className="btn ghost" onClick={() => run(api.signOut())}>{t.settings.signOut}</button>
            </div>
          </div>
          <p className="muted" style={{ fontSize: 12 }}>{t.setup.signIn.addMoreHint} {t.settings.signOutHint}</p>
        </> : <div><button className="btn primary" onClick={onSignIn} disabled={signingIn}>{signingIn ? t.setup.signIn.waiting : t.setup.signIn.button}</button></div>}
      </section>
      <section>
        <h2>{t.setup.folder.heading}</h2>
        <div className="path">{snap.folder}</div>
        <div className="card" style={{ padding: 0, background: 'none', border: 0 }}>
          <div className="row">
            <span className={snap.folder_found ? 'ok' : 'bad'}>{snap.folder_found ? `✓ ${t.setup.folder.found}` : `✗ ${t.setup.folder.notFound}`}</span>
            <span style={{ flex: 1 }} />
            <button className="btn" onClick={() => run(api.pickFolder(t.setup.folder.pickTitle))}>{t.setup.folder.change}</button>
          </div>
        </div>
      </section>
      <section role="group" aria-labelledby="settings-share">
        <h2 id="settings-share">{t.setup.share.heading}</h2>
        <ShareChoice snap={snap} run={run} />
        <div className="card" style={{ padding: 0, background: 'none', border: 0 }}>
          <div className="row">
            <div style={{ flex: 1 }}><strong id="settings-autostart">{t.setup.share.autostart}</strong><div className="muted" style={{ fontSize: 12 }}>{t.setup.share.autostartHint}</div></div>
            <Switch checked={autostart} labelledBy="settings-autostart" onChange={async v => { if (await run(api.setAutostart(v))) { setAutostart(v); onAutostart(v); } }} />
          </div>
        </div>
      </section>
      <section aria-labelledby="settings-about">
        <h2 id="settings-about">{t.legal.heading}</h2>
        <p className="muted legal-note">{t.legal.whoSees} {t.legal.stored}</p>
        <p className="muted legal-note">{t.legal.risk}</p>
        <p className="muted legal-note">{t.legal.disclaimer}</p>
        <p className="muted legal-note">{t.legal.notice}</p>
      </section>
      <div className="actions">
        <span className="muted" style={{ marginRight: 'auto', fontSize: 12, alignSelf: 'center' }}>{t.settings.version(info.version)}</span>
        <button className="btn primary" onClick={onClose} data-autofocus>{t.settings.close}</button>
      </div>
    </Dialog>
  );
}
