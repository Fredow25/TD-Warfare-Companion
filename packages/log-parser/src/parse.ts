// One raw Gamelog line → one LogEvent. Pure, stateless and total: it never throws, and a
// line it does not recognise comes back as kind 'unknown' with the raw text intact.
// Ammo for turrets needs session state; see session.ts.
import { en, type LangTable } from './lang/en.ts';
import { nz, parseAmount, stripMarkup } from './markup.ts';
import { weaponClass } from './weapons.ts';
import { NO_PARTY, type EventKind, type LogEvent, type Party } from './types.ts';

// "[ 2026.11.25 01:32:22 ] (combat) body"
const FRAME = /^\uFEFF?\[\s*(\d{4})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*\]\s*\(([^)]*)\)\s?(.*)$/s;

// Markup colours (language independent). The amount's colour tells direction where the
// words don't.
const COLOR_DEALT = 'ff00ffff';
const COLOR_TAKEN = 'ffcc0000';
const COLOR_BAD_FOR_YOU = 'ffe57f7f';     // neut / nos on you
const COLOR_GOOD_FOR_YOU = 'ff7fffff';    // your neut / nos on them

const HEX = '0x[0-9a-fA-F]{6,8}';
// Damage: <color=C><b>N</b> <color=..><font size=10>to</font> <b><color=..>PARTY</b><font size=10><color=..> - REST
const DAMAGE = new RegExp(`^<color=(${HEX})><b>([^<]*)</b>\\s*<color=${HEX}><font size=\\d+>([^<]*)</font>\\s*<b><color=${HEX}>(.*?)</b>\\s*<font size=\\d+><color=${HEX}>(.*)$`, 's');
// Support: <color=C><b>N</b><color=..><font size=10> PHRASE </font><b><color=..>PARTY</b><color=..><font size=10> - MODULE</font>
const SUPPORT = new RegExp(`^<color=(${HEX})><b>([^<]*)</b>\\s*<color=${HEX}><font size=\\d+>([^<]*)</font>\\s*<b><color=${HEX}>(.*?)</b>\\s*<color=${HEX}><font size=\\d+>(.*?)(?:</font>)?\\s*$`, 's');
// Tackle: <color=..><b>Warp scramble attempt</b> <color=..><font size=10>from</font> SRC <color=..><font size=10>to <b><color=..></font>DST
const TACKLE = new RegExp(`^<color=${HEX}><b>([^<]*)</b>\\s*<color=${HEX}><font size=\\d+>([^<]*)</font>\\s*(.*?)\\s*<color=${HEX}><font size=\\d+>([^<]*?)\\s*<b><color=${HEX}></font>(.*)$`, 's');
// Ship + pilot block used by support and tackle lines.
const SHIP_PILOT = /<color="?0x[0-9a-fA-F]{6,8}"?>\s*([^<]*?)\s*<\/font size><\/color>\s*<color="?0x[0-9a-fA-F]{6,8}"?>\s*([^<]*?)\s*<\/color>(?:\s*<color="?0x[0-9a-fA-F]{6,8}"?>\s*\(([^)<]*)\)\s*<\/color>)?/;
// Plain-text party: NAME[TICKER](SHIP), each part optional.
const PARTY_TEXT = /^(.*?)\s*(?:\[([^\]]*)\])?\s*(?:\(([^()]*)\))?$/s;

export interface ParseOptions {
  lang?: LangTable;
  /** The file's Listener. Needed to tell your own tackle from a fleet mate's. */
  listener?: string | null;
}

function blank(raw: string, ts: string | null, lineType: string | null): LogEvent {
  return {
    kind: 'unknown', timestamp: ts, lineType, amount: null, quality: null, qualityText: null, deflected: null,
    weapon: null, weaponClass: null, party: { ...NO_PARTY }, actor: null, ammo: null, ammoSource: 'unknown',
    layer: null, tackle: null, reload: null, location: null, raw,
  };
}

/** "Name[TICK](Ship)" in plain text. */
export function parsePartyText(text: string | null | undefined): Party {
  const t = nz(text);
  if (!t) return { ...NO_PARTY };
  const m = t.match(PARTY_TEXT);
  if (!m) return { name: t, ticker: null, alliance: null, ship: null };
  return { name: nz(m[1]), ticker: nz(m[2]), alliance: null, ship: nz(m[3]) };
}

/** Multi-block layout (seen once, Dec 2026 client): <b>SHIP</b> then " [CORP]", " [ALLIANCE]",
 *  "[NAME] -" in separate font blocks. The last bracket is the pilot, the first the corp. */
function parseBlocks(html: string): Party | null {
  if (!/<font size=11>/.test(html)) return null;
  const pieces = [...html.matchAll(/>([^<]+)</g)].map(m => m[1].trim()).filter(Boolean);
  if (!pieces.length) return null;
  const br = pieces.map(p => p.match(/^\[(.*)\]\s*-?$/)).filter((m): m is RegExpMatchArray => !!m).map(m => m[1]);
  const ship = /^\[/.test(pieces[0]) ? null : nz(pieces[0]);
  return { ship, name: nz(br.length ? br[br.length - 1] : null), ticker: br.length >= 2 ? nz(br[0]) : null, alliance: br.length >= 3 ? nz(br[1]) : null };
}

/** A party block: ship+pilot markup, multi-block markup, or plain "Name[TICK](Ship)". */
function parsePartyMarkup(html: string): Party {
  const blocks = parseBlocks(html);
  if (blocks) return blocks;
  const sp = html.match(SHIP_PILOT);
  if (sp) {
    // Optional third block "(TICKER)"; the name slot itself can still carry "[TICK]".
    const inner = parsePartyText(sp[2]);
    return { name: inner.name, ticker: nz(sp[3]) ?? inner.ticker, alliance: null, ship: nz(sp[1]) };
  }
  return parsePartyText(stripMarkup(html));
}

function withWeapon(e: LogEvent, weapon: string | null): LogEvent {
  e.weapon = weapon;
  e.weaponClass = weaponClass(weapon);
  if (e.weaponClass === 'missile') { e.ammo = weapon; e.ammoSource = 'weapon'; }
  return e;
}

function parseDamage(e: LogEvent, m: RegExpMatchArray, L: LangTable): LogEvent | null {
  const [, color, amountHtml, word, partyHtml, restHtml] = m;
  const w = stripMarkup(word);
  const c = color.slice(2).toLowerCase().padStart(8, 'f');
  let kind: EventKind | null = null;
  if (w === L.damageDealtWord) kind = 'damage_dealt';
  else if (w === L.damageTakenWord) kind = 'damage_taken';
  else if (c === COLOR_DEALT) kind = 'damage_dealt';
  else if (c === COLOR_TAKEN) kind = 'damage_taken';
  if (!kind) return null;
  e.kind = kind;
  e.amount = parseAmount(amountHtml);
  e.party = parsePartyText(stripMarkup(partyHtml));
  // REST: " - WEAPON - QUALITY", " - QUALITY" (NPC), " - WEAPON" (no quality),
  // optionally followed by " - QUALITY (<b>N</b> deflected)".
  let rest = stripMarkup(restHtml).replace(/^-\s*/, '');
  const d = rest.match(L.deflected);
  if (d) { e.deflected = parseAmount(d[1]); rest = rest.slice(0, d.index).replace(/\s*-?\s*$/, ''); }
  const parts = rest.split(' - ').map(s => s.trim()).filter(Boolean);
  // With deflection the quality is repeated ("Penetrates - Penetrates (102 deflected)").
  const isQ = (s: string | undefined) => s !== undefined && L.qualities[s.toLowerCase()] !== undefined;
  if (d && parts.length >= 2 && isQ(parts[parts.length - 1]) && parts[parts.length - 1] === parts[parts.length - 2]) parts.pop();
  if (isQ(parts[parts.length - 1])) {
    e.qualityText = parts.pop()!;
    e.quality = L.qualities[e.qualityText.toLowerCase()];
  }
  return withWeapon(e, nz(parts.join(' - ')));
}

function parseSupport(e: LogEvent, m: RegExpMatchArray, L: LangTable): LogEvent | null {
  const [, color, amountHtml, phraseHtml, partyHtml, moduleHtml] = m;
  const phrase = stripMarkup(phraseHtml);
  const rule = L.support.find(r => r.re.test(phrase));
  if (!rule) return null;
  const c = color.slice(2).toLowerCase().padStart(8, 'f');
  let dir = rule.dir;
  if (!dir) dir = c === COLOR_GOOD_FOR_YOU ? 'out' : c === COLOR_BAD_FOR_YOU ? 'in' : undefined;
  if (!dir) return null;                                // direction unknowable → unknown
  const kinds = {
    repair: ['repair_given', 'repair_received'], cap_transfer: ['cap_transfer_given', 'cap_transfer_received'],
    neut: ['neut_dealt', 'neut_taken'], nos: ['nos_dealt', 'nos_taken'],
  } as const;
  e.kind = kinds[rule.kind][dir === 'out' ? 0 : 1];
  if (rule.kind === 'repair') e.layer = (phrase.match(rule.re)![1] as 'shield' | 'armor' | 'hull');
  e.amount = parseAmount(amountHtml);
  e.party = parsePartyMarkup(partyHtml);
  e.weapon = nz(stripMarkup(moduleHtml).replace(/^-\s*/, ''));
  e.weaponClass = e.weapon ? 'other' : null;
  return e;
}

function parseTackle(e: LogEvent, m: RegExpMatchArray, L: LangTable, listener: string | null): LogEvent | null {
  const [, what, fromWord, srcHtml, toWord, dstHtml] = m;
  const rule = L.tackle.find(r => r.re.test(stripMarkup(what)));
  if (!rule || stripMarkup(fromWord) !== L.tackleFrom || stripMarkup(toWord) !== L.tackleTo) return null;
  e.tackle = rule.tackle;
  const dst = stripMarkup(dstHtml);
  // Your own tackle reads "from you to SHIP NAME"; tackle on you "from SHIP NAME to you!".
  if (L.you.test(stripMarkup(srcHtml))) { e.kind = 'tackle_dealt'; e.party = parsePartyMarkup(dstHtml); return e; }
  e.actor = parsePartyMarkup(srcHtml);
  if (L.you.test(dst)) { e.kind = 'tackle_taken'; e.party = e.actor; return e; }
  e.party = parsePartyMarkup(dstHtml);
  // Neither side is "you": a fleet mate's tackle, or someone's on a fleet mate. Ours only
  // if the source is the listener by name; never assumed.
  e.kind = listener && e.actor.name === listener ? 'tackle_dealt' : 'tackle_seen';
  return e;
}

function parseMiss(e: LogEvent, plain: string, L: LangTable): LogEvent | null {
  for (const r of L.misses) {
    const m = plain.match(r.re);
    if (!m) continue;
    e.kind = r.kind;
    e.party = parsePartyText(m[r.party]);
    return withWeapon(e, r.weapon ? nz(m[r.weapon]) : null);
  }
  return null;
}

/** Parse one line. `raw` should be a complete line without its line ending. */
export function parseLine(raw: string, opts: ParseOptions = {}): LogEvent {
  const L = opts.lang ?? en;
  try {
    if (typeof raw !== 'string') return blank(String(raw), null, null);
    const line = raw.replace(/\r?\n$/, '');
    const f = line.match(FRAME);
    if (!f) return blank(raw, null, null);
    const ts = `${f[1]}-${f[2]}-${f[3]}T${f[4]}:${f[5]}:${f[6]}Z`;
    const type = f[7];
    const body = f[8];
    const e = blank(raw, Number.isNaN(Date.parse(ts)) ? null : ts, type);
    const plain = stripMarkup(body);

    if (type === 'combat') {
      let m: RegExpMatchArray | null;
      if ((m = body.match(TACKLE)) && L.tackle.some(r => r.re.test(stripMarkup(m![1])))) return parseTackle(e, m, L, opts.listener ?? null) ?? blank(raw, e.timestamp, type);
      if ((m = body.match(DAMAGE))) return parseDamage(e, m, L) ?? blank(raw, e.timestamp, type);
      if ((m = body.match(SUPPORT))) return parseSupport(e, m, L) ?? blank(raw, e.timestamp, type);
      return parseMiss(e, plain, L) ?? blank(raw, e.timestamp, type);
    }

    let m: RegExpMatchArray | null;
    if ((m = plain.match(L.reload))) {
      const seconds = Number(m[3]);
      e.kind = 'reload';
      e.reload = { charge: m[1].trim(), moduleGroup: m[2].trim(), seconds };
      return e;
    }
    if ((m = plain.match(L.undock))) { e.kind = 'location'; e.location = { system: m[2].trim(), from: null, via: 'undock' }; return e; }
    if ((m = plain.match(L.jump))) { e.kind = 'location'; e.location = { system: m[2].trim(), from: m[1].trim(), via: 'jump' }; return e; }
    return e;
  } catch {
    return blank(typeof raw === 'string' ? raw : '', null, null);
  }
}
