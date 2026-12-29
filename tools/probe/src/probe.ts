// TD Warfare Companion — phase 0 probe.
//
//   npm run probe                              # report on your Gamelogs folder
//   npm run probe -- <file-or-folder>          # report on a specific file or folder
//   npm run probe -- --anonymize [path]        # also write anonymized copies + report
//   npm run probe -- --follow [path]           # tail the newest log live
//
// Read-only. This program makes no network requests, and it never opens Chatlogs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveGamelogsDir, listLogFiles, readLogFile, parseLogText, decode, parseLine, type LogFile } from './logfiles.ts';
import { buildReport, formatReport } from './report.ts';
import { createAnonymizer } from './anonymize.ts';
import { shapeOf, stripMarkup } from './shapes.ts';

const HELP = `Usage: npm run probe -- [options] [file-or-folder]

  (no path)          use <Documents>\\EVE\\logs\\Gamelogs (Documents resolved via Windows)
  --anonymize        write anonymized copies of the logs and an anonymized report to
                     fixtures/incoming/<timestamp>/ (git-ignored). Review before sharing.
  --out <dir>        where --anonymize writes (default fixtures/incoming/<timestamp>)
  --last <n>         only the n most recent files (default: all)
  --shapes <n>       how many line shapes to list (default 80)
  --json             print the report as JSON instead of Markdown
  --follow           tail the newest log in the folder, print each new line's type & shape
  -h, --help         this help`;

interface Args { target?: string; anonymize: boolean; out?: string; last?: number; shapes: number; json: boolean; follow: boolean }
function parseArgs(argv: string[]): Args {
  const a: Args = { anonymize: false, shapes: 80, json: false, follow: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '-h' || x === '--help') { console.log(HELP); process.exit(0); }
    else if (x === '--anonymize') a.anonymize = true;
    else if (x === '--follow') a.follow = true;
    else if (x === '--json') a.json = true;
    else if (x === '--out') a.out = argv[++i];
    else if (x === '--last') a.last = Number(argv[++i]);
    else if (x === '--shapes') a.shapes = Number(argv[++i]);
    else if (x.startsWith('-')) { console.error(`Unknown option ${x}\n\n${HELP}`); process.exit(2); }
    else a.target = x;
  }
  return a;
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function main() {
  const args = parseArgs(process.argv.slice(2));
  // npm runs workspace scripts from the package folder; resolve user paths from where they typed.
  const target = path.resolve(process.env.INIT_CWD ?? process.cwd(), args.target ?? resolveGamelogsDir());
  if (!fs.existsSync(target)) { console.error(`Not found: ${target}`); process.exit(1); }
  if (args.follow) return follow(target);

  let paths = listLogFiles(target);
  if (args.last) paths = paths.slice(-args.last);
  if (!paths.length) { console.error(`No .txt logs in ${target}`); process.exit(1); }
  console.error(`Reading ${paths.length} file(s) from ${target} …`);
  let files: LogFile[] = paths.map(readLogFile);

  if (args.anonymize) {
    const out = path.resolve(process.env.INIT_CWD ?? process.cwd(), args.out ?? path.join(REPO_ROOT, 'fixtures', 'incoming', stamp()));
    fs.mkdirSync(path.join(out, 'logs'), { recursive: true });
    const anon = createAnonymizer();
    files.forEach(f => anon.collect(f));
    // Rebuild the report from the anonymized text so the examples in it are scrubbed too.
    files = files.map(f => {
      const { name, text } = anon.apply(f);
      fs.writeFileSync(path.join(out, 'logs', name), text, 'utf8');
      return parseLogText(path.join(out, 'logs', name), text, f.encoding, f.size, f.mtime);
    });
    const r = buildReport(files, args.shapes);
    fs.writeFileSync(path.join(out, 'report.md'), formatReport(r));
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(r, null, 2));
    const s = anon.stats();
    console.error(`Anonymized ${files.length} file(s): ${s.pilots} names, ${s.tickers} tickers, ${s.ids} character ids replaced; ${s.shapedLines} non-combat lines reduced to their shape.`);
    console.error(`Wrote ${out}\n  report.md, report.json, logs/*.txt`);
    console.error(`Read report.md before sharing it: names the probe could not recognise are left as-is.`);
    process.stdout.write(args.json ? JSON.stringify(r, null, 2) + '\n' : formatReport(r));
    return;
  }

  const r = buildReport(files, args.shapes);
  process.stdout.write(args.json ? JSON.stringify(r, null, 2) + '\n' : formatReport(r));
  console.error('\nThis report contains real names. Use --anonymize for a copy you can share.');
}

// ---- --follow: poll the newest file for appended bytes, switch when a newer one appears ----
function follow(target: string) {
  const dir = fs.statSync(target).isDirectory() ? target : null;
  const newest = () => (dir ? listLogFiles(dir).map(f => ({ f, t: fs.statSync(f).mtimeMs })).sort((a, b) => b.t - a.t)[0]?.f : target);
  let file = newest(), offset = file ? fs.statSync(file).size : 0, pending = Buffer.alloc(0), lineNo = 0;
  console.error(`Following ${file ?? '(waiting for a log)'} from byte ${offset}. Ctrl+C to stop.`);

  const tick = () => {
    const n = newest();
    if (n && n !== file) { file = n; offset = 0; pending = Buffer.alloc(0); lineNo = 0; console.error(`\n→ now following ${path.basename(n)}`); }
    if (!file) return;
    const size = fs.statSync(file).size;
    if (size < offset) { console.error('(file shrank — restarting from 0)'); offset = 0; pending = Buffer.alloc(0); }
    if (size === offset) return;
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      offset = size;
      pending = Buffer.concat([pending, buf]);
    } finally { fs.closeSync(fd); }
    // Only complete lines; a trailing partial line waits for the next tick.
    let nl: number;
    while ((nl = pending.indexOf(0x0a)) >= 0) {
      const raw = decode(pending.subarray(0, nl)).text.replace(/\r$/, '');
      pending = pending.subarray(nl + 1);
      lineNo++;
      if (!raw.trim()) continue;
      const e = parseLine(raw, lineNo);
      const time = e.ts ? e.ts.slice(11, 19) : '--:--:--';
      console.log(`${time}  ${(e.type ?? '-').padEnd(8)}  ${shapeOf(e.body)}\n${' '.repeat(20)}${stripMarkup(e.body)}`);
    }
  };
  tick();
  setInterval(tick, 500);
}

main();
