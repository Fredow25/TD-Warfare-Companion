import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthExchangeResponse, AuthStartResponse, ErrorBody, LinesResponse, MeResponse, StatusResponse, CONTRACT_HEADER } from '@td-warfare/contract';
import { createMockServer } from '../src/app.ts';

let server: Server, base: string, mock: ReturnType<typeof createMockServer>;
const redirectUri = 'http://127.0.0.1:53682/callback';

beforeAll(async () => {
  mock = createMockServer();
  server = await new Promise<Server>(r => { const s = mock.app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>(r => server.close(() => r())));
beforeEach(() => mock.store.reset());

const api = (path: string, init: RequestInit & { token?: string; json?: unknown } = {}) => fetch(base + path, {
  ...init,
  body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  headers: { [CONTRACT_HEADER]: '1', ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.headers as Record<string, string> ?? {}) },
  redirect: 'manual',
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctl = (path: string, json?: unknown): Promise<any> => fetch(`${base}/mock${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json ?? {}) }).then(r => r.json());

function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), state: crypto.randomBytes(16).toString('base64url') };
}

/** Full sign-in: start → browser picks characters → redirect with code → exchange. */
async function signIn(characters = [90000001]) {
  const p = pkce();
  const start = AuthStartResponse.parse(await (await api('/companion/auth/start', { method: 'POST', json: { codeChallenge: p.challenge, codeChallengeMethod: 'S256', redirectUri, state: p.state } })).json());
  const flow = new URL(start.authorizeUrl).searchParams.get('flow')!;
  const picker = await fetch(`${base}/mock/sso?flow=${flow}`);
  expect(picker.headers.get('content-security-policy')).toContain("default-src 'none'");
  const form = new URLSearchParams({ flow }); characters.forEach(c => form.append('c', String(c)));
  const redirect = await fetch(`${base}/mock/sso`, { method: 'POST', body: form, redirect: 'manual' });
  expect(redirect.status).toBe(303);
  const back = new URL(redirect.headers.get('location')!);
  expect(back.origin + back.pathname).toBe(redirectUri);
  expect(back.searchParams.get('state')).toBe(p.state);
  const code = back.searchParams.get('code')!;
  const ex = await api('/companion/auth/exchange', { method: 'POST', json: { code, codeVerifier: p.verifier, redirectUri, deviceName: 'Test PC' } });
  return { ...AuthExchangeResponse.parse(await ex.json()), code, p };
}

const line = (offset: number, raw = `[ 2026.11.25 01:32:22 ] (combat) line ${offset}`) => ({ offset, timestamp: '2026-11-25T01:32:22Z', raw });
const batch = (reportId: string, lines = [line(0), line(120)], characterId = 90000001) => ({ reportId, characterId, sessionId: 'a1b2c3d4e5f60718', lines });

describe('sign-in', () => {
  it('PKCE flow yields a device token; me lists the picked characters', async () => {
    const { deviceToken } = await signIn([90000001, 90000002]);
    const me = MeResponse.parse(await (await api('/companion/me', { token: deviceToken })).json());
    expect(me.characters.map(c => c.characterId)).toEqual([90000001, 90000002]);
  });

  it('rejects a non-loopback redirect', async () => {
    const p = pkce();
    for (const bad of ['https://evil.example/cb', 'http://localhost:5000/cb', 'http://127.0.0.1/cb', 'http://user:pw@127.0.0.1:5000/cb']) {
      const r = await api('/companion/auth/start', { method: 'POST', json: { codeChallenge: p.challenge, codeChallengeMethod: 'S256', redirectUri: bad, state: p.state } });
      expect(r.status, bad).toBe(400);
    }
  });

  it('wrong verifier fails, and the code is then burnt', async () => {
    const p = pkce();
    const start = AuthStartResponse.parse(await (await api('/companion/auth/start', { method: 'POST', json: { codeChallenge: p.challenge, codeChallengeMethod: 'S256', redirectUri, state: p.state } })).json());
    const flow = new URL(start.authorizeUrl).searchParams.get('flow')!;
    const r = await fetch(`${base}/mock/sso`, { method: 'POST', body: new URLSearchParams({ flow, c: '90000001' }), redirect: 'manual' });
    const code = new URL(r.headers.get('location')!).searchParams.get('code')!;
    const wrong = await api('/companion/auth/exchange', { method: 'POST', json: { code, codeVerifier: pkce().verifier, redirectUri } });
    expect(ErrorBody.parse(await wrong.json()).error).toBe('invalid_grant');
    const right = await api('/companion/auth/exchange', { method: 'POST', json: { code, codeVerifier: p.verifier, redirectUri } });
    expect(right.status).toBe(400);
  });

  it('a code works once', async () => {
    const { code, p } = await signIn();
    const again = await api('/companion/auth/exchange', { method: 'POST', json: { code, codeVerifier: p.verifier, redirectUri } });
    expect(ErrorBody.parse(await again.json()).error).toBe('invalid_grant');
  });

  it('sign-out revokes the token', async () => {
    const { deviceToken } = await signIn();
    expect((await api('/companion/auth/device', { method: 'DELETE', token: deviceToken })).status).toBe(204);
    expect((await api('/companion/me', { token: deviceToken })).status).toBe(401);
  });

  it('requires the contract header and a token', async () => {
    expect(ErrorBody.parse(await (await fetch(`${base}/companion/me`)).json()).error).toBe('contract_mismatch');
    expect(ErrorBody.parse(await (await api('/companion/me')).json()).error).toBe('not_authenticated');
  });

  it('the picker escapes character names', async () => {
    const m2 = createMockServer({ characters: [{ characterId: 1, characterName: '<img src=x onerror=alert(1)>', corporationTicker: '"><b>', allianceTicker: null }] });
    const s2 = await new Promise<Server>(r => { const s = m2.app.listen(0, '127.0.0.1', () => r(s)); });
    const b2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
    const p = pkce();
    const start: { authorizeUrl: string } = await (await fetch(`${b2}/companion/auth/start`, { method: 'POST', headers: { 'content-type': 'application/json', [CONTRACT_HEADER]: '1' }, body: JSON.stringify({ codeChallenge: p.challenge, codeChallengeMethod: "S256", redirectUri, state: p.state }) })).json() as { authorizeUrl: string };
    const html = await (await fetch(start.authorizeUrl.replace('http://127.0.0.1:8787', b2))).text();
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    await new Promise<void>(r => s2.close(() => r()));
  });
});

describe('status and lines', () => {
  it('status lists live reports, and closed ones for a while', async () => {
    const { deviceToken } = await signIn();
    const r = await ctl('/reports', { systems: [{ systemId: 30004759, name: '4M6-GJ' }] });
    let s = StatusResponse.parse(await (await api('/companion/status', { token: deviceToken })).json());
    expect(s.reports).toMatchObject([{ reportId: r.reportId, state: 'live', systems: [{ systemId: 30004759, name: '4M6-GJ' }] }]);
    await ctl(`/reports/${r.reportId}/close`);
    s = StatusResponse.parse(await (await api('/companion/status', { token: deviceToken })).json());
    expect(s.reports[0].state).toBe('closed');
  });

  it('stores lines once: sessionId + offset dedups', async () => {
    const { deviceToken } = await signIn();
    const { reportId } = await ctl('/reports', {});
    const a = LinesResponse.parse(await (await api('/companion/lines', { method: 'POST', token: deviceToken, json: batch(reportId) })).json());
    expect(a).toEqual({ accepted: 2, duplicates: 0, acceptedOffset: 120, reportState: 'live' });
    const b = LinesResponse.parse(await (await api('/companion/lines', { method: 'POST', token: deviceToken, json: batch(reportId, [line(120), line(240)]) })).json());
    expect(b).toEqual({ accepted: 1, duplicates: 1, acceptedOffset: 240, reportState: 'live' });
    const got = await (await fetch(`${base}/mock/lines?reportId=${reportId}`)).json() as { lines: { offset: number }[] };
    expect(got.lines.map((l: { offset: number }) => l.offset)).toEqual([0, 120, 240]);
  });

  it('rejects characters not linked to the token', async () => {
    const { deviceToken } = await signIn([90000001]);
    const { reportId } = await ctl('/reports', {});
    const r = await api('/companion/lines', { method: 'POST', token: deviceToken, json: batch(reportId, [line(0)], 90000002) });
    expect(r.status).toBe(403);
    expect(ErrorBody.parse(await r.json()).error).toBe('character_not_linked');
  });

  it('closed report → 409 report_closed; unknown report → 404', async () => {
    const { deviceToken } = await signIn();
    const { reportId } = await ctl('/reports', {});
    await ctl(`/reports/${reportId}/close`);
    expect(ErrorBody.parse(await (await api('/companion/lines', { method: 'POST', token: deviceToken, json: batch(reportId) })).json()).error).toBe('report_closed');
    expect((await api('/companion/lines', { method: 'POST', token: deviceToken, json: batch('BR-NOPE') })).status).toBe(404);
  });

  it('validates batches: size, shape, raw length', async () => {
    const { deviceToken } = await signIn();
    const { reportId } = await ctl('/reports', {});
    const post = (json: unknown) => api('/companion/lines', { method: 'POST', token: deviceToken, json });
    expect((await post(batch(reportId, Array.from({ length: 501 }, (_, i) => line(i))))).status).toBe(413);
    expect((await post(batch(reportId, []))).status).toBe(400);
    expect((await post(batch(reportId, [line(0, 'x'.repeat(4001))]))).status).toBe(400);
    expect((await post({ ...batch(reportId), sessionId: 'NOT-HEX' })).status).toBe(400);
    expect((await post(batch(reportId, [{ offset: -1, timestamp: 'yesterday', raw: 'x' }]))).status).toBe(400);
    expect((await post(batch(reportId, Array.from({ length: 500 }, (_, i) => line(i * 100))))).status).toBe(200);
  });
});

describe('control commands', () => {
  it('fault injects N errors on a route, with Retry-After', async () => {
    const { deviceToken } = await signIn();
    await ctl('/fault', { route: 'status', status: 503, times: 2 });
    const r1 = await api('/companion/status', { token: deviceToken });
    expect(r1.status).toBe(503);
    expect(r1.headers.get('retry-after')).toBe('1');
    expect((await api('/companion/status', { token: deviceToken })).status).toBe(503);
    expect((await api('/companion/status', { token: deviceToken })).status).toBe(200);
  });

  it('offline drops connections until online', async () => {
    const { deviceToken } = await signIn();
    await ctl('/offline', {});
    await expect(api('/companion/status', { token: deviceToken })).rejects.toThrow();
    await ctl('/online');
    expect((await api('/companion/status', { token: deviceToken })).status).toBe(200);
  });

  it('revoke makes every token 401', async () => {
    const { deviceToken } = await signIn();
    await ctl('/revoke');
    expect((await api('/companion/status', { token: deviceToken })).status).toBe(401);
  });
});
