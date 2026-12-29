// Control the running mock server.  npm run mock:ctl -- <command> [args]
const HELP = `Commands:
  state                                   what the mock holds
  open [system:id ...] [--title T]        open a report (default Jita:30000142)  e.g. open 4M6-GJ:30004759
  close <reportId>                        close a report (companion must stop within 10 s)
  reopen <reportId>
  fault <route|*> <status> [times]        next <times> calls to /companion/<route> fail   e.g. fault lines 503 3
                                          routes: lines status me auth.start auth.exchange auth.device
  clear-faults
  offline [seconds]                       drop every /companion connection (until "online" if no seconds)
  online
  revoke                                  invalidate every device token (next call → 401)
  location <characterId> [system[:id]]    "ESI" sees that character there (no system: forget it)  e.g. location 90000001 4M6-GJ:30004759
  lines [reportId] [--character id]       what the server received
  reset                                   forget everything
Env: MOCK_URL (default http://127.0.0.1:8787)`;

const base = process.env.MOCK_URL ?? 'http://127.0.0.1:8787';
const [cmd, ...args] = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + '/mock' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  console.log(res.ok ? '' : `HTTP ${res.status}`, text && JSON.stringify(JSON.parse(text), null, 2));
}

async function main() {
  switch (cmd) {
    case 'state': return call('GET', '/state');
    case 'open': {
      const title = flag('--title');
      const systems = args.map(a => { const [name, id] = a.split(':'); return { name, systemId: Number(id) }; }).filter(s => s.name && s.systemId > 0);
      return call('POST', '/reports', { title, systems: systems.length ? systems : undefined });
    }
    case 'close': return call('POST', `/reports/${encodeURIComponent(args[0] ?? '')}/close`);
    case 'reopen': return call('POST', `/reports/${encodeURIComponent(args[0] ?? '')}/reopen`);
    case 'fault': return call('POST', '/fault', { route: args[0] ?? '*', status: Number(args[1] ?? 503), times: Number(args[2] ?? 1) });
    case 'clear-faults': return call('DELETE', '/fault');
    case 'offline': return call('POST', '/offline', args[0] ? { seconds: Number(args[0]) } : {});
    case 'online': return call('POST', '/online');
    case 'revoke': return call('POST', '/revoke');
    case 'lines': {
      const ch = flag('--character');
      const q = new URLSearchParams({ ...(args[0] ? { reportId: args[0] } : {}), ...(ch ? { characterId: ch } : {}) });
      return call('GET', `/lines?${q}`);
    }
    case 'location': {
      const [name, systemId] = (args[1] ?? '').split(':');
      return call('POST', '/location', { characterId: Number(args[0]), ...(name ? { name, systemId: Number(systemId) || undefined } : {}) });
    }
    case 'reset': return call('POST', '/reset');
    default: console.log(HELP);
  }
}
main().catch(e => { console.error(`Cannot reach the mock at ${base}: ${e.message}`); process.exit(1); });
