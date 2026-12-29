// Line "shapes": the line with markup removed and its variable parts (numbers, names,
// tickers, ships, modules) replaced by placeholders, so thousands of lines collapse into
// a few dozen distinct structures. This is the raw material for the parser's pattern table.

// Text between markup tags. Tags (<color=…>, <b>, <font size=10>…) carry no meaning for
// the parser but DO mark where one field ends and the next begins, so keep the split.
export function segments(body: string): string[] {
  return body.split(/<[^>]*>/).map(s => s.replace(/\s+/g, ' ')).filter(s => s !== '');
}
export const stripMarkup = (body: string): string => segments(body).join('').replace(/\s+/g, ' ').trim();
export const hasMarkup = (body: string): boolean => /<[^>]+>/.test(body);

// Kept verbatim: these words ARE the structure (English client).
const HIT_QUALITY = ['Wrecks', 'Smashes', 'Penetrates', 'Hits', 'Glances Off', 'Grazes', 'Barely Scratches'];

function shapeSegment(s: string): string {
  const t = s.trim();
  if (!t) return s ? ' ' : '';
  if (/^-?[\d.,]+$/.test(t)) return s.replace(t, '<N>');
  const lead = s.match(/^\s*/)![0], trail = s.match(/\s*$/)![0];
  if (HIT_QUALITY.some(h => t.toLowerCase() === h.toLowerCase())) return lead + t + trail;
  // " - Heavy Missile - Hits": split on " - " and shape each part.
  if (t.includes(' - ')) return lead + t.split(' - ').map(p => shapeSegment(p)).join(' - ') + trail;
  // Party block: Name[TICKER](Ship) with any part missing, depending on overview settings.
  const party = t.match(/^(.*?)(\[[^\]]*\])?(\([^)]*\))?$/);
  if (party && (party[2] || party[3]) && !/\s(to|from|of|the)\s/.test(party[1])) {
    return lead + (party[1] ? '<X>' : '') + (party[2] ? '[<TICKER>]' : '') + (party[3] ? '(<SHIP>)' : '') + trail;
  }
  return lead + shapeSentence(t) + trail;
}

// Plain text: keep the vocabulary, replace numbers and runs of Capitalised words (names,
// systems, modules). A single capitalised word at the very start is kept ("Jumping from…").
function shapeSentence(t: string): string {
  const words = t.replace(/\d[\d.,]*/g, '<N>').split(/(\s+)/);
  const isCap = (w: string) => /^[A-Z0-9<'"]/.test(w) || /^[IVX]+$/.test(w);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\s+$/.test(w) || !isCap(w) || w === '<N>') { out.push(w); continue; }
    let j = i; const run = [w];
    while (j + 2 < words.length && isCap(words[j + 2]) && words[j + 2] !== '<N>') { j += 2; run.push(words[j]); }
    if (i === 0 && run.length === 1) { out.push(w); continue; }
    const tail = run[run.length - 1].match(/[.,;:!?]+$/)?.[0] ?? '';
    out.push('<X>' + tail); i = j;
  }
  return out.join('').replace(/(<X>)(\s*<X>)+/g, '$1');
}

// Ship + pilot slot used by repair / cap / neut / scram lines (see anonymize.ts SLOT_B).
const SHIP_PILOT = /<color="0x[0-9a-f]{8}">\s*[^<]*?\s*<\/font size><\/color>\s*<color="0x[0-9a-f]{8}">\s*[^<]*?\s*<\/color>/gi;

export function shapeOf(body: string): string {
  if (body.startsWith('[shaped] ')) return body;        // already reduced by --anonymize
  return segments(body.replace(SHIP_PILOT, '(<SHIP>) <PILOT>')).map(shapeSegment).join('').replace(/\s+/g, ' ').trim();
}

// Strict shape, for text that will leave the machine (anonymized fixtures). Pilot names
// can be lowercase ("yano"), so instead of guessing what a name looks like, keep only
// words from a fixed vocabulary of English function words and EVE client verbs; every
// other word becomes <X>. Loses detail, never leaks a name.
const VOCAB = new Set(`
a about accept accepted activated activity again aggression align aligning all already am an and any applied approaching
approximately are armor as at attempt attempting autopilot away be because been being belonging bonuses boss bounty by
can can't cannot capacitor capsule cargo charge charges changed channel cloak cloaked commanded completed completely contract
criminal cycle damage deactivated deactivates declined destination destroyed did disrupting disruption distance do dock docked
docking does done down drained drones each ecm empty energy engaging enough entering explode failed far field fleet following
for force from full gate granted had has have he here hits hold hull i if in initiated inside into invitation invited
invulnerable is it its jam jammed jamming join joined jump jumping keep keeping kicked kill killed km later leaving left
loading lock locked loss loot managing many may me members member minutes misses module modules more most much must my
neutralized new no not now of off on only or orbit orbiting other our out own paid pay per pod police range reached receive
reload reloading remote removed repaired requires response result returning rights route run s salvage same scramble
scrambling second seconds security self-destruct set shaped she shield ship should skill so solar some space speed squad
squeezed stopping status structure such sum sure system take target targeting targets than that the their them then there
these they this those timer to too transmitted undocking units up us very via want warp warping was we webbing what when
where which while who will wing with within would wreck you your yours
`.trim().split(/\s+/));

export function strictShape(body: string): string {
  const words = stripMarkup(body).split(/(\s+)/);
  const out = words.map(w => {
    if (/^\s*$/.test(w)) return w;
    const core = w.replace(/^[^\w']+|[^\w']+$/g, '');
    const pre = w.slice(0, w.indexOf(core)), post = w.slice(w.indexOf(core) + core.length);
    if (!core) return w;
    if (/^[\d.,]+$/.test(core)) return pre + '<N>' + post;
    return pre + (VOCAB.has(core.toLowerCase()) ? core : '<X>') + post;
  }).join('');
  return out.replace(/<X>(?:[\s\-'.,]*<X>)+/g, '<X>');
}
