// Checks a TD Warfare server's companion API end to end, the way the app uses it.
// The server must run with AUTH_DEV_MODE=1 and no EVE credentials (dev sign-in page).
//
//   npm run server:check -- http://127.0.0.1:8080
//
// It signs in two dev characters on one device, opens a report as the dev FC, sends the
// anonymized fixture lines, reads the battle report's combat logs and both exports, then
// signs the device out. Writes to that server's database: use a development one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const base = (process.argv[2] || 'http://127.0.0.1:8080').replace(/\/$/, '');
const root = path.resolve(import.meta.dirname, '..');
const H = { 'x-companion-contract': '1', 'content-type': 'application/json' };
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const b64 = n => crypto.randomBytes(n).toString('base64url');

async function call(method, p, { body, token, headers = H, cookie } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (cookie) h.cookie = cookie;
  const r = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text, headers: r.headers };
}

/** start → dev sign-in page → pick → exchange. Returns { token, deviceId } or the redirect error. */
async function signIn(preset, token) {
  const verifier = b64(32), challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = b64(16), redirectUri = 'http://127.0.0.1:53123/callback';
  const start = await call('POST', '/companion/auth/start', { body: { codeChallenge: challenge, codeChallengeMethod: 'S256', redirectUri, state }, token });
  if (start.status !== 200) return { status: start.status };
  const page = await fetch(start.json.authorizeUrl);
  const csp = page.headers.get('content-security-policy') || '';
  const eveState = new URL(start.json.authorizeUrl).searchParams.get('state');
  const pick = await fetch(`${base}/companion/auth/dev`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ state: eveState, preset }) });
  const back = new URL(pick.headers.get('location'));
  if (back.searchParams.get('state') !== state) return { error: 'state mismatch' };
  if (back.searchParams.get('error')) return { error: back.searchParams.get('error') };
  const code = back.searchParams.get('code');
  const wrong = await call('POST', '/companion/auth/exchange', { body: { code: b64(24), codeVerifier: verifier, redirectUri } });
  const ex = await call('POST', '/companion/auth/exchange', { body: { code, codeVerifier: verifier, redirectUri, deviceName: 'server-check' } });
  const again = await call('POST', '/companion/auth/exchange', { body: { code, codeVerifier: verifier, redirectUri } });
  return { token: ex.json?.deviceToken, deviceId: ex.json?.deviceId, csp, wrong: wrong.status, again: again.status };
}

// ---------- sign-in ----------
check((await call('GET', '/companion/me', { headers: {} })).status === 400, 'missing contract header → 400');
check((await call('GET', '/companion/me')).status === 401, 'no token → 401');
const a = await signIn('member');
check(!!a.token && a.token.length >= 32, 'sign in (dev member)');
check(a.csp.includes("default-src 'none'"), 'dev sign-in page has a strict CSP');
check(a.wrong === 400 && a.again === 400, 'unknown code and reused code → invalid_grant');
const me1 = await call('GET', '/companion/me', { token: a.token });
check(me1.status === 200 && me1.json.characters.length === 1, '/me lists one character');

const b = await signIn('fc', a.token);
check(b.deviceId === a.deviceId && b.token !== a.token, 'add a character: same device, new token');
check((await call('GET', '/companion/me', { token: a.token })).status === 401, 'old token stops working');
const me2 = await call('GET', '/companion/me', { token: b.token });
check(me2.json?.characters.length === 2, '/me lists both characters');
const token = b.token;
const fc = me2.json.characters.find(c => c.characterName === 'Kestrel_Vey') ?? me2.json.characters[1];

const denied = await signIn('denied');
check(denied.error === 'access_denied', 'character outside the allowlist → access_denied');

// ---------- a live report (opened by the dev FC on the website) ----------
const login = await fetch(`${base}/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preset: 'fc' }) });
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const startedAt = new Date(Date.now() - 10 * 60_000).toISOString();
const rep = await call('POST', '/api/reports', { headers: { 'content-type': 'application/json' }, cookie, body: { systems: ['Ala'], title: 'server-check', startedAt } });
check(rep.status === 201, 'FC opens a report');
const code = rep.json?.code;
const st = await call('GET', '/companion/status', { token });
const listed = st.json?.reports.find(r => r.reportId === code);
check(!!listed && listed.state === 'live' && listed.systems[0].name === 'Ala' && listed.url.includes(code), '/status lists it, live, with systems and link');

// ---------- lines ----------
const raw = fs.readFileSync(path.join(root, 'fixtures', 'en', 'lines.txt'), 'utf8').split(/\r?\n/).filter(l => l.includes('(combat)') || l.includes('(notify)'));
const pad = n => String(n).padStart(2, '0');
const now = Date.now();
const lines = raw.map((l, i) => {
  const d = new Date(now - (raw.length - i) * 3000);
  const stamp = `[ ${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ]`;
  return { offset: 1000 + i * 200, timestamp: d.toISOString().replace(/\.\d{3}Z$/, 'Z'), raw: l.replace(/^\[ [^\]]+ \]/, stamp) };
});
const sessionId = crypto.randomBytes(8).toString('hex');
const send = (body, t = token) => call('POST', '/companion/lines', { token: t, body });
const r1 = await send({ reportId: code, characterId: fc.characterId, sessionId, lines });
check(r1.status === 200 && r1.json.accepted === lines.length && r1.json.duplicates === 0, `${lines.length} lines accepted`);
const r2 = await send({ reportId: code, characterId: fc.characterId, sessionId, lines: lines.slice(0, 10) });
check(r2.json?.accepted === 0 && r2.json?.duplicates === 10 && r2.json?.acceptedOffset === lines[lines.length - 1].offset, 'resent lines are duplicates');
check((await send({ reportId: code, characterId: 12345, sessionId, lines: lines.slice(0, 1) })).status === 403, 'unlinked character → 403');
check((await send({ reportId: 'BR-NOPE', characterId: fc.characterId, sessionId, lines: lines.slice(0, 1) })).status === 404, 'unknown report → 404');
check((await send({ reportId: code, characterId: fc.characterId, sessionId, lines: Array(501).fill(lines[0]) })).status === 413, '501 lines → 413');
check((await send({ reportId: code, characterId: fc.characterId, sessionId: 'XYZ', lines: lines.slice(0, 1) })).status === 400, 'bad session id → 400');

// ---------- the battle report reads them ----------
const logs = await call('GET', `/api/reports/${code}/logs`, { headers: {}, cookie });
check(logs.status === 200 && logs.json.pilots.length === 1 && logs.json.lines > 0, 'report shows the shared combat logs');
const p = logs.json?.pilots[0] ?? {};
check(p.damageDealt > 0 && p.damageTaken > 0 && p.repsGiven > 0 && p.capGiven > 0, `totals: dealt ${p.damageDealt}, taken ${p.damageTaken}, reps ${p.repsGiven}/${p.repsReceived}, cap ${p.capGiven}/${p.capReceived}`);
check(Array.isArray(p.weapons) && p.weapons.length > 0, `weapons table (${p.weapons?.length} rows)`);
check((await call('GET', `/api/reports/${code}/logs`, { headers: {} })).status === 401, 'combat logs need a signed-in member');
const csv = await call('GET', `/api/reports/${code}/logs/export?format=csv`, { headers: {}, cookie });
check(csv.status === 200 && csv.headers.get('content-disposition')?.includes('.csv') && csv.text.split('\r\n').length > lines.length / 2, 'CSV export');
check(!/\r\n[=+\-@]/.test(csv.text), 'CSV export has no formula-looking cells');
const nd = await call('GET', `/api/reports/${code}/logs/export`, { headers: {}, cookie });
const first = JSON.parse(nd.text.split('\n')[0]);
check(nd.status === 200 && first.report === code && 'raw' in first && 'kind' in first, 'NDJSON export');

// ---------- close, sign out ----------
await call('PATCH', `/api/reports/${code}`, { headers: { 'content-type': 'application/json' }, cookie, body: { status: 'closed' } });
check((await send({ reportId: code, characterId: fc.characterId, sessionId, lines: lines.slice(0, 1) })).status === 409, 'closed report → 409');
check((await call('DELETE', '/companion/auth/device', { token })).status === 204, 'sign out');
check((await call('GET', '/companion/me', { token })).status === 401, 'signed-out token → 401');

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
