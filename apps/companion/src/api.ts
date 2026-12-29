// Typed wrappers around the app's own Tauri commands. The web view has no other access.
import { invoke } from '@tauri-apps/api/core';
import type { SentLine } from './tracker.ts';

export type Connectivity = 'signed_out' | 'connecting' | 'online' | 'offline';
export type CharacterState = 'not_linked' | 'off' | 'idle' | 'sharing' | 'other_system' | 'waiting';
export interface Character { character_id: number; name: string | null; linked: boolean; enabled: boolean; last_system: string | null; system_from_eve: boolean; location_shared: boolean; active: boolean; state: CharacterState }
export interface Report { report_id: string; title: string; systems: string[]; started_at: string; state: 'live' | 'closed'; url: string | null; consent: boolean | null }
export interface Question { report_id: string; report_title: string; session_id: string; character_id: number; character_name: string | null }
export interface Snapshot {
  connectivity: Connectivity; last_error: string | null; paused: boolean; share_mode: 'auto' | 'ask'; folder: string; folder_found: boolean;
  characters: Character[]; reports: Report[]; questions: Question[]; queued: number; sent_total: number; last_seq: number; unrecognized_lines: number;
}
export interface AppInfo { setup_done: boolean; tray_notice_seen: boolean; autostart: boolean; version: string; updates: boolean }
export interface TrayLabels { tooltip: string; status: string; stats: string; pause: string; report: string; reportEnabled: boolean; open: string; quit: string }

export const api = {
  snapshot: () => invoke<Snapshot>('snapshot'),
  sentSince: (seq: number) => invoke<SentLine[]>('sent_since', { seq }),
  signIn: () => invoke<void>('sign_in'),
  signOut: () => invoke<void>('sign_out'),
  setPaused: (paused: boolean) => invoke<void>('set_paused', { paused }),
  setCharacterEnabled: (characterId: number, enabled: boolean) => invoke<void>('set_character_enabled', { characterId, enabled }),
  answer: (reportId: string, sessionId: string, inFight: boolean) => invoke<void>('answer', { reportId, sessionId, inFight }),
  setConsent: (reportId: string, granted: boolean) => invoke<void>('set_consent', { reportId, granted }),
  setShareMode: (ask: boolean) => invoke<void>('set_share_mode', { ask }),
  pickFolder: (title: string) => invoke<string | null>('pick_folder', { title }),
  openReport: (reportId: string) => invoke<void>('open_report', { reportId }),
  appInfo: () => invoke<AppInfo>('app_info'),
  setAutostart: (enabled: boolean) => invoke<void>('set_autostart', { enabled }),
  finishSetup: () => invoke<void>('finish_setup'),
  hideToTray: (acknowledged: boolean) => invoke<void>('hide_to_tray', { acknowledged }),
  quit: () => invoke<void>('quit_app'),
  updateTray: (l: TrayLabels) => invoke<void>('update_tray', { labels: { tooltip: l.tooltip, status: l.status, stats: l.stats, pause: l.pause, report: l.report, report_enabled: l.reportEnabled, open: l.open, quit: l.quit } }),
  checkUpdate: () => invoke<string | null>('check_update'),
  installUpdate: () => invoke<void>('install_update'),
};

/** The newest live report, if any. */
export function focusReport(s: Snapshot): Report | null {
  return [...s.reports].filter(r => r.state === 'live').sort((a, b) => b.started_at.localeCompare(a.started_at))[0] ?? null;
}
