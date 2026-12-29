// What may leave the PC. DEFAULT DENY: only "(combat)" lines and recognised reload lines.
// Location lines are read locally and never shared; everything else is dropped.
import { parseLine } from './parse.ts';
import type { LogEvent } from './types.ts';

export function isShareable(lineOrEvent: string | LogEvent): boolean {
  const e = typeof lineOrEvent === 'string' ? parseLine(lineOrEvent) : lineOrEvent;
  if (e.timestamp === null) return false;
  if (e.lineType === 'combat') return true;
  return e.kind === 'reload' && e.lineType === 'notify';
}
