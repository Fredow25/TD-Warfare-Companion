// Mock TD Warfare server: the companion contract (/companion/*), a fake EVE sign-in page
// (/mock/sso), and control commands (/mock/*) to open/close reports, inject errors and go
// offline. Loopback only — main.ts binds 127.0.0.1.
import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  AuthExchangeRequest, AuthStartRequest, CONTRACT_HEADER, CONTRACT_VERSION, LIMITS, LinesRequest,
  type AuthExchangeResponse, type AuthStartResponse, type ErrorCode, type LinesResponse, type MeResponse, type StatusResponse,
} from '@td-warfare/contract';
import { Store, randomToken, sha256, type Device, type MockCharacter } from './store.ts';

export interface MockOptions { baseUrl?: string; characters?: MockCharacter[]; pollAfterSeconds?: number }

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const isoNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

function fail(res: Response, status: number, error: ErrorCode, message?: string, retryAfter?: number) {
  if (retryAfter) res.set('Retry-After', String(retryAfter));
  res.status(status).json({ error, ...(message ? { message } : {}) });
}

const FAULT_ERRORS: Record<number, ErrorCode> = { 400: 'bad_request', 401: 'not_authenticated', 403: 'character_not_linked', 404: 'report_not_found', 409: 'report_closed', 413: 'too_many_lines', 429: 'rate_limited', 500: 'unavailable', 502: 'unavailable', 503: 'unavailable' };

export function createMockServer(opts: MockOptions = {}) {
  const store = new Store(opts.characters);
  const baseUrl = () => opts.baseUrl ?? 'http://127.0.0.1:8787';
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));

  // ---------- offline + injected faults (companion routes only) ----------
  const routeName = (p: string) => p.replace(/^\/companion\//, '').replace(/\//g, '.');
  app.use('/companion', (req: Request, res: Response, next: NextFunction) => {
    if (store.isOffline()) { req.socket.destroy(); return; }         // looks like a dead network
    const f = store.takeFault(routeName(req.path.replace(/^\//, '/companion/')));
    if (f) return fail(res, f.status, FAULT_ERRORS[f.status] ?? 'unavailable', 'injected by /mock/fault', f.status === 429 || f.status >= 500 ? 1 : undefined);
    if (req.get(CONTRACT_HEADER) !== CONTRACT_VERSION) return fail(res, 400, 'contract_mismatch', `send ${CONTRACT_HEADER}: ${CONTRACT_VERSION}`);
    next();
  });

  const auth = (req: Request, res: Response): Device | null => {
    const m = (req.get('authorization') ?? '').match(/^Bearer ([A-Za-z0-9_-]{32,512})$/);
    const d = m ? store.devices.get(sha256(m[1])) : undefined;
    if (!d) { fail(res, 401, 'not_authenticated'); return null; }
    return d;
  };

  // ---------- auth ----------
  app.post('/companion/auth/start', (req, res) => {
    const p = AuthStartRequest.safeParse(req.body);
    if (!p.success) return fail(res, 400, 'bad_request', p.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
    // Optional bearer: add characters to that device instead of creating a new one.
    let deviceHash: string | undefined;
    if (req.get('authorization')) { const d = auth(req, res); if (!d) return; deviceHash = d.tokenHash; }
    const id = randomToken(16);
    const expiresAt = Date.now() + LIMITS.authFlowSeconds * 1000;
    store.flows.set(id, { id, ...p.data, expiresAt, deviceHash });
    const body: AuthStartResponse = { authorizeUrl: `${baseUrl()}/mock/sso?flow=${id}`, expiresAt: new Date(expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z') };
    res.json(body);
  });

  app.post('/companion/auth/exchange', (req, res) => {
    const p = AuthExchangeRequest.safeParse(req.body);
    if (!p.success) return fail(res, 400, 'bad_request', p.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
    const flow = [...store.flows.values()].find(f => f.code === p.data.code);
    // One-time: the flow is consumed by any exchange attempt with its code.
    if (flow) store.flows.delete(flow.id);
    const challenge = crypto.createHash('sha256').update(p.data.codeVerifier).digest('base64url');
    if (!flow || flow.expiresAt < Date.now() || flow.redirectUri !== p.data.redirectUri || flow.codeChallenge !== challenge || !flow.characters?.length) {
      return fail(res, 400, 'invalid_grant');
    }
    const token = randomToken(32);
    const existing = flow.deviceHash ? store.devices.get(flow.deviceHash) : undefined;
    if (flow.deviceHash && !existing) return fail(res, 400, 'invalid_grant', 'that device was signed out meanwhile');
    let device: Device;
    if (existing) {
      // Same device, more characters, new token; the old token stops working.
      store.devices.delete(existing.tokenHash);
      device = { ...existing, tokenHash: sha256(token), characters: [...new Set([...existing.characters, ...flow.characters])] };
    } else {
      device = { id: 'dev_' + randomToken(8), tokenHash: sha256(token), name: p.data.deviceName ?? null, characters: flow.characters, createdAt: Date.now() };
    }
    store.devices.set(device.tokenHash, device);
    const body: AuthExchangeResponse = { deviceToken: token, deviceId: device.id };
    res.json(body);
  });

  app.delete('/companion/auth/device', (req, res) => {
    const d = auth(req, res); if (!d) return;
    store.devices.delete(d.tokenHash);
    res.status(204).end();
  });

  // ---------- me / status ----------
  app.get('/companion/me', (req, res) => {
    const d = auth(req, res); if (!d) return;
    const body: MeResponse = { deviceId: d.id, characters: store.characters.filter(c => d.characters.includes(c.characterId)).map(c => ({ ...c, locationShared: store.locations.has(c.characterId) })) };
    res.json(body);
  });

  app.get('/companion/status', (req, res) => {
    const d = auth(req, res); if (!d) return;
    const reports = store.activeReports(baseUrl());
    // Like the real server: only this device's characters, only while a report is live.
    const locations = reports.some(r => r.state === 'live')
      ? d.characters.filter(id => store.locations.has(id)).map(id => ({ characterId: id, ...store.locations.get(id)! }))
      : [];
    const body: StatusResponse = { serverTime: isoNow(), pollAfterSeconds: opts.pollAfterSeconds ?? 10, reports, locations };
    res.json(body);
  });

  // ---------- lines ----------
  app.post('/companion/lines', (req, res) => {
    const d = auth(req, res); if (!d) return;
    if (Array.isArray(req.body?.lines) && req.body.lines.length > LIMITS.maxLinesPerBatch) return fail(res, 413, 'too_many_lines');
    const p = LinesRequest.safeParse(req.body);
    if (!p.success) return fail(res, 400, 'bad_request', p.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
    const b = p.data;
    if (!d.characters.includes(b.characterId)) return fail(res, 403, 'character_not_linked');
    const r = store.reports.get(b.reportId);
    if (!r) return fail(res, 404, 'report_not_found');
    if (r.state !== 'live') return fail(res, 409, 'report_closed');
    let accepted = 0, duplicates = 0;
    for (const l of b.lines) {
      const key = `${b.reportId}|${b.sessionId}|${l.offset}`;
      if (store.lines.has(key)) { duplicates++; continue; }
      store.lines.set(key, { ...l, reportId: b.reportId, characterId: b.characterId, sessionId: b.sessionId, receivedAt: Date.now(), deviceId: d.id });
      accepted++;
    }
    let acceptedOffset = 0;
    for (const l of store.lines.values()) if (l.reportId === b.reportId && l.sessionId === b.sessionId && l.offset > acceptedOffset) acceptedOffset = l.offset;
    const body: LinesResponse = { accepted, duplicates, acceptedOffset, reportState: r.state };
    res.json(body);
  });

  app.use('/companion', (_req, res) => fail(res, 404, 'bad_request', 'unknown route'));

  // ---------- fake EVE sign-in (browser) ----------
  const page = (res: Response, title: string, body: string) => {
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:*; frame-ancestors 'none'");
    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:15px system-ui;background:#0a0f1c;color:#e8edf7;max-width:520px;margin:60px auto;padding:0 20px}
h1{font-size:20px}label{display:block;padding:10px 12px;margin:6px 0;background:#111a2c;border:1px solid #1c2538;border-radius:6px}
button{background:#b3203a;color:#fff;border:0;padding:10px 18px;border-radius:6px;font:inherit;cursor:pointer}small{color:#93a0b8}</style>${body}`);
  };

  app.get('/mock/sso', (req, res) => {
    const flow = store.flows.get(String(req.query.flow ?? ''));
    if (!flow || flow.expiresAt < Date.now() || flow.code) return page(res.status(400), 'Sign-in expired', '<h1>This sign-in link has expired.</h1><p>Start again from the companion.</p>');
    page(res, 'Mock EVE sign-in', `<h1>Mock EVE sign-in</h1><p><small>Stands in for EVE SSO on the TD Warfare server. Pick the characters to link to this device.</small></p>
<form method="post" action="/mock/sso"><input type="hidden" name="flow" value="${esc(flow.id)}">
${store.characters.map((c, i) => `<label><input type="checkbox" name="c" value="${c.characterId}"${i === 0 ? ' checked' : ''}> ${esc(c.characterName)} <small>[${esc(c.corporationTicker ?? '')}]</small></label>`).join('')}
<p><button type="submit">Authorize</button></p></form>`);
  });

  app.post('/mock/sso', (req, res) => {
    const flow = store.flows.get(String(req.body.flow ?? ''));
    const picked = ([] as string[]).concat(req.body.c ?? []).map(Number).filter(id => store.characters.some(c => c.characterId === id));
    if (!flow || flow.expiresAt < Date.now() || flow.code || !picked.length) return page(res.status(400), 'Sign-in failed', '<h1>Nothing to authorize.</h1><p>Pick at least one character, or start again from the companion.</p>');
    flow.code = randomToken(24);
    flow.characters = picked;
    const to = new URL(flow.redirectUri);
    to.searchParams.set('code', flow.code);
    to.searchParams.set('state', flow.state);
    res.redirect(303, to.toString());
  });

  // ---------- control commands ----------
  const ctl = express.Router();
  ctl.get('/state', (_req, res) => res.json({
    offline: store.isOffline(), faults: store.faults, devices: store.devices.size,
    reports: [...store.reports.values()], lines: store.lines.size, characters: store.characters,
  }));
  ctl.post('/reports', (req, res) => {
    const systems = Array.isArray(req.body?.systems) && req.body.systems.length ? req.body.systems : [{ systemId: 30000142, name: 'Jita' }];
    res.status(201).json(store.openReport({ title: req.body?.title, systems, startedAt: req.body?.startedAt, reportId: req.body?.reportId }));
  });
  ctl.post('/reports/:id/close', (req, res) => { const r = store.closeReport(req.params.id); r ? res.json(r) : res.status(404).json({ error: 'report_not_found' }); });
  ctl.post('/reports/:id/reopen', (req, res) => { const r = store.reports.get(req.params.id); if (!r) return res.status(404).json({ error: 'report_not_found' }); r.state = 'live'; r.closedAt = null; res.json(r); });
  ctl.get('/reports/:id', (req, res) => { const r = store.reports.get(req.params.id); r ? res.json(r) : res.status(404).json({ error: 'report_not_found' }); });
  /** { route: "lines" | "status" | "me" | "auth.start" | "auth.exchange" | "auth.device" | "*", status, times } */
  ctl.post('/fault', (req, res) => {
    const status = Number(req.body?.status ?? 503), times = Number(req.body?.times ?? 1);
    store.faults.push({ route: String(req.body?.route ?? '*'), status, remaining: Number.isFinite(times) ? times : 1 });
    res.json({ faults: store.faults });
  });
  ctl.delete('/fault', (_req, res) => { store.faults = []; res.json({ faults: [] }); });
  /** { characterId, name, systemId? } — "ESI" now sees that character there. name omitted: forget it. */
  ctl.post('/location', (req, res) => {
    const id = Number(req.body?.characterId);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad_request' });
    if (!req.body?.name) { store.locations.delete(id); return res.json({ characterId: id, location: null }); }
    const loc = { systemId: Number(req.body.systemId) || 30000142, name: String(req.body.name), observedAt: isoNow() };
    store.locations.set(id, loc);
    res.json({ characterId: id, location: loc });
  });
  /** { seconds } — omit for "until /mock/online". */
  ctl.post('/offline', (req, res) => { const s = Number(req.body?.seconds); store.offlineUntil = Number.isFinite(s) && s > 0 ? Date.now() + s * 1000 : Infinity; res.json({ offline: true, seconds: Number.isFinite(s) ? s : null }); });
  ctl.post('/online', (_req, res) => { store.offlineUntil = 0; res.json({ offline: false }); });
  ctl.post('/revoke', (_req, res) => { const n = store.devices.size; store.devices.clear(); res.json({ revoked: n }); });
  ctl.get('/lines', (req, res) => {
    const q = req.query;
    const rows = [...store.lines.values()].filter(l => (!q.reportId || l.reportId === q.reportId) && (!q.characterId || l.characterId === Number(q.characterId)) && (!q.sessionId || l.sessionId === q.sessionId))
      .sort((a, b) => a.receivedAt - b.receivedAt || a.offset - b.offset);
    res.json({ count: rows.length, lines: rows });
  });
  ctl.post('/reset', (_req, res) => { store.reset(); res.json({ ok: true }); });
  app.use('/mock', ctl);

  app.get('/', (_req, res) => page(res, 'TD Warfare mock server', `<h1>TD Warfare mock server</h1><p><small>Companion contract v${CONTRACT_VERSION}. Control it with <code>npm run mock:ctl -- help</code>.</small></p>`));

  return { app, store };
}
