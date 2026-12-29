// EVE log markup helpers. Tags are presentation only, but they are also the only reliable
// field separators: a player-named structure can contain " - " ("9KE-IT - 123"), so the
// parser cuts fields on tags first and only then reads the text.

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'" };

export function stripMarkup(s: string): string {
  return s.replace(/<[^>]*>/g, '').replace(/&(lt|gt|amp|quot|#39|apos);/g, m => ENTITIES[m]).replace(/\s+/g, ' ').trim();
}

/** "1,234" / "-8 GJ" / "+12.5" → absolute value, or null. */
export function parseAmount(s: string): number | null {
  const m = stripMarkup(s).match(/[-+]?\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? Math.abs(n) : null;
}

/** null for empty/whitespace, else the trimmed text. */
export const nz = (s: string | null | undefined): string | null => {
  const t = s == null ? '' : stripMarkup(s);
  return t === '' ? null : t;
};
