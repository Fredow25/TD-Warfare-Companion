// Copies the log parser, compiled to plain JavaScript, into the TD Warfare server so the
// server reads lines exactly like the companion. The server runs Node 20 (no TypeScript).
//
//   npm run vendor:parser                       → ../TD Warfare/server/src/companion/log-parser
//   npm run vendor:parser -- "<other folder>"
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dest = path.resolve(process.env.INIT_CWD ?? process.cwd(), process.argv[2] ?? path.join(root, '..', 'TD Warfare', 'server', 'src', 'companion', 'log-parser'));
const out = path.join(root, '.vendor', 'log-parser');

fs.rmSync(out, { recursive: true, force: true });
execFileSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(root, 'packages', 'log-parser', 'tsconfig.vendor.json')], { stdio: 'inherit' });

const version = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'log-parser', 'package.json'), 'utf8')).version;
fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(out, dest, { recursive: true });
fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ type: 'module', private: true }, null, 2) + '\n');
fs.writeFileSync(path.join(dest, 'README.md'),
`# log-parser (generated, do not edit)

Compiled from \`packages/log-parser\` (v${version}) in the TD Warfare Companion repository by
\`npm run vendor:parser\`. Change the parser there, run its tests, then re-run the script so the
server and the companion keep reading lines the same way.
`);
console.log(`log-parser v${version} → ${dest}`);
