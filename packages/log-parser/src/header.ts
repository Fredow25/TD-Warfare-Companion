// File-level facts: filename, header, and a stable session key.
//
// Real logs (see docs/log-format.md): "YYYYMMDD_HHMMSS_<characterID>.txt"; files written
// before character selection have no id, no Listener and usually no lines.

export interface LogHeader {
  listener: string | null;
  sessionStarted: string | null;   // ISO UTC
  /** Number of lines the header occupies, i.e. where events start. */
  lines: number;
}

const FILENAME = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?:_(\d+))?\.txt$/i;

export function parseFilename(name: string): { startedAt: string; characterId: number | null } | null {
  const base = name.split(/[\\/]/).pop() ?? name;
  const m = base.match(FILENAME);
  if (!m) return null;
  return { startedAt: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`, characterId: m[7] ? Number(m[7]) : null };
}

/** Header from the first lines of a file (BOM tolerated). Stops at the first timestamped line. */
export function parseHeader(lines: readonly string[]): LogHeader {
  let listener: string | null = null, sessionStarted: string | null = null, n = 0;
  for (let i = 0; i < Math.min(lines.length, 12); i++) {
    const l = lines[i].replace(/^\uFEFF/, '');
    if (/^\s*\[\s*\d{4}\.\d{2}\.\d{2}/.test(l)) break;
    n = i + 1;
    let m = l.match(/^\s*Listener:\s*(.*?)\s*$/);
    if (m) listener = m[1] || null;
    m = l.match(/^\s*Session Started:\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*$/);
    if (m) sessionStarted = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  }
  return { listener, sessionStarted, lines: n };
}

/** FNV-1a 64-bit, hex. Simple enough to reimplement byte-for-byte in Rust. */
function fnv1a64(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) { h ^= BigInt(b); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return h.toString(16).padStart(16, '0');
}

/** Stable id of one log session: filename + listener + session start. */
export function sessionKey(fileName: string, header: Pick<LogHeader, 'listener' | 'sessionStarted'>): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return fnv1a64(`${base}\n${header.listener ?? ''}\n${header.sessionStarted ?? ''}`);
}
