// Finding, decoding and splitting EVE Gamelogs. Read-only: every file is opened with
// flag 'r', and libuv opens Windows files with FILE_SHARE_READ|WRITE|DELETE, so the EVE
// client can keep writing while we read.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

// VERIFY: YYYYMMDD_HHMMSS_<characterID>.txt (older files may lack the id).
export const FILENAME_RE = /^(\d{8})_(\d{6})(?:_(\d+))?\.txt$/;

// Documents is a Windows KNOWN FOLDER: OneDrive and admins can relocate it, so ask
// Windows for it rather than building %USERPROFILE%\Documents. Falls back to the usual
// candidates if PowerShell isn't available.
export function resolveGamelogsDir(): string {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    try {
      const docs = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('MyDocuments')"],
        { encoding: 'utf8', timeout: 5000, windowsHide: true }).trim();
      if (docs) candidates.push(docs);
    } catch { /* fall through */ }
    if (process.env.OneDrive) candidates.push(path.join(process.env.OneDrive, 'Documents'));
  }
  candidates.push(path.join(os.homedir(), 'Documents'));
  for (const docs of candidates) {
    const p = path.join(docs, 'EVE', 'logs', 'Gamelogs');
    if (fs.existsSync(p)) return p;
  }
  return path.join(candidates[0], 'EVE', 'logs', 'Gamelogs');
}

export function listLogFiles(target: string): string[] {
  const st = fs.statSync(target);
  if (st.isFile()) return [target];
  // Refuse the Chatlogs folder outright: the companion must never open it.
  if (/[\\/]Chatlogs[\\/]?$/i.test(target)) throw new Error('Refusing to read Chatlogs — only Gamelogs are in scope.');
  return fs.readdirSync(target).filter(f => f.toLowerCase().endsWith('.txt')).sort().map(f => path.join(target, f));
}

export type Encoding = 'utf8-bom' | 'utf8' | 'utf16le-bom' | 'utf16be-bom' | 'invalid-utf8';

export function decode(buf: Buffer): { text: string; encoding: Encoding } {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString('utf8'), encoding: 'utf8-bom' };
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString('utf16le'), encoding: 'utf16le-bom' };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: Buffer.from(buf.subarray(2)).swap16().toString('utf16le'), encoding: 'utf16be-bom' };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf8' }; }
  catch { return { text: buf.toString('latin1'), encoding: 'invalid-utf8' }; }
}

export interface Header { listener: string | null; sessionStarted: string | null; headerLines: number }
// VERIFY: "Listener: <name>" and "Session Started: <time>" in a dashed block at the top.
export function parseHeader(lines: string[]): Header {
  let listener: string | null = null, sessionStarted: string | null = null, headerLines = 0;
  for (let i = 0; i < Math.min(lines.length, 12); i++) {
    const l = lines[i];
    if (/^\s*\[\s*\d{4}\.\d{2}\.\d{2}/.test(l)) break;     // first timestamped line ends the header
    headerLines = i + 1;
    const m = l.match(/^\s*Listener:\s*(.*?)\s*$/);
    if (m) listener = m[1] || null;
    const s = l.match(/^\s*Session Started:\s*(.*?)\s*$/);
    if (s) sessionStarted = s[1] || null;
  }
  return { listener, sessionStarted, headerLines };
}

export interface Entry { lineNo: number; ts: string | null; type: string | null; body: string; raw: string }
// "[ 2026.09.29 15:05:48 ] (combat) body…"
export const LINE_RE = /^\[\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*\]\s*(?:\(([^)]*)\)\s?)?(.*)$/;

export function parseLine(raw: string, lineNo: number): Entry {
  const m = raw.match(LINE_RE);
  if (!m) return { lineNo, ts: null, type: null, body: raw, raw };
  return { lineNo, ts: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`, type: m[7] ?? '(no type)', body: m[8], raw };
}

export interface LogFile {
  file: string; name: string; size: number; mtime: Date; encoding: Encoding; lineEnding: 'crlf' | 'lf' | 'mixed' | 'none';
  header: Header; filenameMatch: RegExpMatchArray | null; entries: Entry[];
}

export function readLogFile(file: string): LogFile {
  const buf = fs.readFileSync(file, { flag: 'r' });
  const { text, encoding } = decode(buf);
  const st = fs.statSync(file);
  return parseLogText(file, text, encoding, st.size, st.mtime);
}

export function parseLogText(file: string, text: string, encoding: Encoding, size: number, mtime: Date): LogFile {
  const crlf = (text.match(/\r\n/g) || []).length, lf = (text.match(/\n/g) || []).length;
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const header = parseHeader(lines);
  return {
    file, name: path.basename(file), size, mtime, encoding,
    lineEnding: !lf ? 'none' : crlf === lf ? 'crlf' : crlf === 0 ? 'lf' : 'mixed',
    header, filenameMatch: path.basename(file).match(FILENAME_RE),
    entries: lines.slice(header.headerLines).map((l, i) => parseLine(l, header.headerLines + i + 1)).filter(e => e.raw.trim() !== ''),
  };
}
