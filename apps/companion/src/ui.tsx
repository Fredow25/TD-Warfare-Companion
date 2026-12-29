// Small shared pieces: switch, title bar, modal dialog.
import { useEffect, useRef, type ReactNode } from 'react';
import { t } from './strings.ts';
import mascot from './assets/mascot.png';

export function Switch({ checked, onChange, label, labelledBy, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; labelledBy?: string; disabled?: boolean }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} aria-labelledby={labelledBy} disabled={disabled} onClick={() => onChange(!checked)} />;
}

/** Custom title bar: drag area, settings, minimize to tray, close to tray. */
export function TitleBar({ onMinimize, onClose, onSettings }: { onMinimize: () => void; onClose: () => void; onSettings?: () => void }) {
  return (
    <header className="titlebar">
      <div className="drag" data-tauri-drag-region>
        <img className="mark" src={mascot} alt="" draggable={false} />
        <span data-tauri-drag-region>{t.appName}</span>
      </div>
      {onSettings && (
        <button className="win" onClick={onSettings} title={t.titleBar.settings} aria-label={t.titleBar.settings}>
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M9.4 1l.4 2 1.4.6 1.7-1.1 1.4 1.4-1.1 1.7.6 1.4 2 .4v2l-2 .4-.6 1.4 1.1 1.7-1.4 1.4-1.7-1.1-1.4.6-.4 2h-2l-.4-2-1.4-.6-1.7 1.1-1.4-1.4 1.1-1.7L3.2 9.8l-2-.4v-2l2-.4.6-1.4-1.1-1.7 1.4-1.4 1.7 1.1L7.2 3l.4-2h2zM8.4 6a2 2 0 100 4 2 2 0 000-4z"/></svg>
        </button>
      )}
      <button className="win" onClick={onMinimize} title={t.titleBar.minimize} aria-label={t.titleBar.minimize}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5h10" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
      <button className="win close" onClick={onClose} title={t.titleBar.close} aria-label={t.titleBar.close}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
    </header>
  );
}

/** Modal dialog: focus moves in, Tab stays inside, Escape closes, focus returns after. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Runs once per opening: the app re-renders every second and must not steal focus back.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const focusables = () => Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]') ?? []);
    (ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close.current(); return; }
      if (e.key !== 'Tab') return;
      const f = focusables(); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
      else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); before?.focus?.(); };
  }, []);
  return (
    <div className="scrim">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" ref={ref}>
        <h2 id="dialog-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}
