import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseLine, createSession, isShareable, parseHeader, parseFilename, sessionKey, type LogEvent } from '../src/index.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '../../../fixtures/en/lines.txt');
const fixtureLines = fs.readFileSync(FIXTURE, 'utf8').split(/\r?\n/).filter(l => l && !l.startsWith('#'));

// Real layouts (from the anonymized fixture), with parts swapped to test each branch.
const T = '[ 2026.11.25 01:32:22 ]';
const dmg = (dir: 'to' | 'from', party: string, rest: string, color = dir === 'to' ? '0xff00ffff' : '0xffcc0000', n = '412') =>
  `${T} (combat) <color=${color}><b>${n}</b> <color=0x77ffffff><font size=10>${dir}</font> <b><color=0xffffffff>${party}</b><font size=10><color=0x77ffffff> - ${rest}`;
const shipPilot = (ship: string, name: string, ticker?: string) =>
  `<font size=12><color="0xffBA80E2">  ${ship} </font size></color>  <color="0xffCCFF99"> ${name} </color>${ticker ? `  <color="0xff33FF99">(${ticker}) </color>` : ' '}`;
const support = (color: string, amount: string, phrase: string, party: string, module: string) =>
  `${T} (combat) <color=${color}><b>${amount}</b><color=0x77ffffff><font size=10> ${phrase} </font><b><color=0xffffffff>${party}</b><color=0x77ffffff><font size=10> - ${module}</font>`;
const tackle = (what: string, src: string, dst: string) =>
  `${T} (combat) <color=0xffffffff><b>${what}</b> <color=0x77ffffff><font size=10>from</font> <color=0xffffffff><b>${src}</b> <color=0x77ffffff><font size=10>to <b><color=0xffffffff></font>${dst}`;

/** No field anywhere may be an empty or whitespace-only string: missing means null. */
function assertNoBlankStrings(o: unknown, where = 'event'): void {
  if (typeof o === 'string') { expect(o.trim(), `${where} is blank`).not.toBe(''); return; }
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (k !== 'raw') assertNoBlankStrings(v, `${where}.${k}`);
}

describe('fixture: every real layout', () => {
  it('has lines', () => expect(fixtureLines.length).toBeGreaterThan(30));

  it.each(fixtureLines.map(l => [l.slice(0, 80), l]))('%s', (_label, line) => {
    const e = parseLine(line);
    expect(e.raw).toBe(line);
    if (e.lineType === 'combat') expect(e.kind, 'every combat layout in the fixture is recognised').not.toBe('unknown');
    if (e.amount !== null) expect(e.amount).toBeGreaterThanOrEqual(0);
    assertNoBlankStrings(e);
    expect(e).toMatchSnapshot();
  });
});

describe('damage', () => {
  it('dealt, full party', () => {
    const e = parseLine(dmg('to', 'Pilot 49[TK07](Arazu)', 'Hammerhead II - Penetrates'));
    expect(e).toMatchObject({ kind: 'damage_dealt', amount: 412, quality: 'penetrates', qualityText: 'Penetrates', weapon: 'Hammerhead II', weaponClass: 'other',
      party: { name: 'Pilot 49', ticker: 'TK07', ship: 'Arazu' }, timestamp: '2026-11-25T01:32:22Z', lineType: 'combat' });
  });
  it('taken from an NPC: no ticker, no ship, no weapon', () => {
    const e = parseLine(dmg('from', 'Guristas Arrogator', 'Hits'));
    expect(e).toMatchObject({ kind: 'damage_taken', weapon: null, quality: 'hits', party: { name: 'Guristas Arrogator', ticker: null, ship: null } });
  });
  it('missing name (overview shows only ticker and ship)', () => {
    expect(parseLine(dmg('to', '[TK01](Caracal)', '425mm AutoCannon II - Smashes')).party).toEqual({ name: null, ticker: 'TK01', alliance: null, ship: 'Caracal' });
  });
  it('missing ticker', () => {
    expect(parseLine(dmg('to', 'Pilot 02(Caracal)', 'Wrecks')).party).toEqual({ name: 'Pilot 02', ticker: null, alliance: null, ship: 'Caracal' });
  });
  it('missing ship', () => {
    expect(parseLine(dmg('to', 'Pilot 02[TK01]', 'Grazes')).party).toEqual({ name: 'Pilot 02', ticker: 'TK01', alliance: null, ship: null });
  });
  it('structure name containing " - " stays in the name', () => {
    const e = parseLine(dmg('to', '9KE-IT - Home Sweet[TK03](Fortizar)', 'Hammerhead II - Grazes'));
    expect(e.party).toEqual({ name: '9KE-IT - Home Sweet', ticker: 'TK03', alliance: null, ship: 'Fortizar' });
    expect(e.weapon).toBe('Hammerhead II');
  });
  it('two-word quality and deflected damage', () => {
    const e = parseLine(dmg('to', 'Pilot 9[TK35](Raitaru)', 'Mjolnir Fury Heavy Missile - Glances Off - Glances Off (<b>1586</b> deflected)'));
    expect(e).toMatchObject({ quality: 'glances_off', deflected: 1586, weapon: 'Mjolnir Fury Heavy Missile', weaponClass: 'missile', ammo: 'Mjolnir Fury Heavy Missile', ammoSource: 'weapon' });
  });
  it('thousands separators', () => expect(parseLine(dmg('to', 'X[Y](Z)', 'Hits', undefined, '17,073')).amount).toBe(17073));
});

describe('support', () => {
  it.each([
    ['remote armor repaired to', 'repair_given', 'armor'],
    ['remote armor repaired by', 'repair_received', 'armor'],
    ['remote shield boosted to', 'repair_given', 'shield'],
    ['remote shield boosted by', 'repair_received', 'shield'],
    ['remote hull repaired to', 'repair_given', 'hull'],
  ])('%s', (phrase, kind, layer) => {
    const e = parseLine(support('0xffccff66', '768', phrase, shipPilot('Guardian', 'Pilot 02'), 'Large Remote Armor Repairer II'));
    expect(e).toMatchObject({ kind, layer, amount: 768, weapon: 'Large Remote Armor Repairer II', party: { name: 'Pilot 02', ship: 'Guardian', ticker: null } });
  });
  it('cap transfer both ways', () => {
    expect(parseLine(support('0xffccff66', '311', 'remote capacitor transmitted to', shipPilot('Basilisk', 'Pilot 21'), 'X')).kind).toBe('cap_transfer_given');
    expect(parseLine(support('0xffccff66', '311', 'remote capacitor transmitted by', shipPilot('Basilisk', 'Pilot 21'), 'X')).kind).toBe('cap_transfer_received');
  });
  it('neut direction comes from the colour', () => {
    expect(parseLine(support('0xffe57f7f', '375 GJ', 'energy neutralized', shipPilot('Armageddon', 'Pilot 7'), 'Heavy Energy Neutralizer I'))).toMatchObject({ kind: 'neut_taken', amount: 375 });
    expect(parseLine(support('0xff7fffff', '317 GJ', 'energy neutralized', shipPilot('Sabre', 'Pilot 96', 'TK06'), 'Heavy Gremlin Compact Energy Neutralizer')))
      .toMatchObject({ kind: 'neut_dealt', amount: 317, party: { name: 'Pilot 96', ticker: 'TK06', ship: 'Sabre' } });
  });
  it('neut with an unknown colour is unknown, not guessed', () => {
    expect(parseLine(support('0xff123456', '1 GJ', 'energy neutralized', shipPilot('A', 'B'), 'C')).kind).toBe('unknown');
  });
  it('nos', () => {
    expect(parseLine(support('0xffe57f7f', '-8 GJ', 'energy drained to', shipPilot('Cenotaph', 'Pilot 1'), 'Small Energy Nosferatu II'))).toMatchObject({ kind: 'nos_taken', amount: 8 });
    expect(parseLine(support('0xff7fffff', '+10 GJ', 'energy drained from', shipPilot('Machariel', 'Pilot 2'), 'Small Energy Nosferatu II'))).toMatchObject({ kind: 'nos_dealt', amount: 10 });
  });
  it('bare party (NPC) and empty party', () => {
    expect(parseLine(support('0xffe57f7f', '400 GJ', 'energy neutralized', 'Drone Energy Neutralizer Sentry III', 'X')).party).toEqual({ name: 'Drone Energy Neutralizer Sentry III', ticker: null, alliance: null, ship: null });
    expect(parseLine(support('0xffccff66', '0', 'remote capacitor transmitted by', '', 'X')).party).toEqual({ name: null, ticker: null, alliance: null, ship: null });
  });
});

describe('tackle', () => {
  it('on you', () => {
    const e = parseLine(tackle('Warp scramble attempt', shipPilot('Gnosis', 'Pilot 02'), 'you!'));
    expect(e).toMatchObject({ kind: 'tackle_taken', tackle: 'scramble', party: { name: 'Pilot 02', ship: 'Gnosis' } });
  });
  it('by you', () => {
    const e = parseLine(tackle('Warp disruption attempt', 'you', shipPilot('Omen', 'Pilot 5')));
    expect(e).toMatchObject({ kind: 'tackle_dealt', tackle: 'disruption', actor: null, party: { name: 'Pilot 5', ship: 'Omen' } });
  });
  it('multi-block overview layout: ship, [corp], [alliance], [name]', () => {
    const block = (ship: string, ...br: string[]) => `<font size=12><color=0xFFFFFFFF><b>${ship}</b></color></font>` +
      br.map((b, i) => i === br.length - 1 ? ` <font size=11>[${b}] -</font>` : `<font size=11> [${b}]</font>`).join('');
    const e = parseLine(tackle('Warp disruption attempt', block('Retribution', 'TK1', 'AL1', 'Pilot 1'), block('Cyclone', 'TK2', 'Pilot 2')));
    expect(e.actor).toEqual({ ship: 'Retribution', ticker: 'TK1', alliance: 'AL1', name: 'Pilot 1' });
    expect(e.party).toEqual({ ship: 'Cyclone', ticker: 'TK2', alliance: null, name: 'Pilot 2' });
  });
  it('between two others is "seen", unless the source is the listener', () => {
    const line = tackle('Warp scramble attempt', shipPilot('Sabre', 'Pilot 1'), shipPilot('Rapier', 'Pilot 6'));
    expect(parseLine(line)).toMatchObject({ kind: 'tackle_seen', actor: { name: 'Pilot 1', ship: 'Sabre' }, party: { name: 'Pilot 6' } });
    expect(parseLine(line, { listener: 'Pilot 1' }).kind).toBe('tackle_dealt');
  });
});

describe('misses', () => {
  it.each([
    ['Your group of Heavy Ion Blaster II misses Pilot 20 completely - Heavy Ion Blaster II', 'miss_dealt', 'Pilot 20', 'Heavy Ion Blaster II'],
    ['Your Hammerhead II misses Pilot 3 completely - Hammerhead II', 'miss_dealt', 'Pilot 3', 'Hammerhead II'],
    ['Hammerhead II misses Pilot 3 completely - Hammerhead II', 'miss_dealt', 'Pilot 3', 'Hammerhead II'],
    ['Wasp II belonging to Pilot 106 misses you completely - Wasp II', 'miss_taken', 'Pilot 106', 'Wasp II'],
    ['Pilot 70 misses you completely - 425mm AutoCannon II', 'miss_taken', 'Pilot 70', '425mm AutoCannon II'],
    ['Guristas Arrogator misses you completely', 'miss_taken', 'Guristas Arrogator', null],
  ])('%s', (body, kind, name, weapon) => {
    const e = parseLine(`${T} (combat) ${body}`);
    expect(e).toMatchObject({ kind, weapon, party: { name } });
  });
});

describe('reload and location', () => {
  it('reload', () => {
    expect(parseLine(`${T} (notify) Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.`))
      .toMatchObject({ kind: 'reload', reload: { charge: 'EMP S', moduleGroup: 'Projectile Weapon', seconds: 5 } });
  });
  it('jump and undock', () => {
    expect(parseLine(`${T} (None) Jumping from Palas to Gidali`).location).toEqual({ system: 'Gidali', from: 'Palas', via: 'jump' });
    expect(parseLine(`${T} (None) Undocking from Amarr VIII (Oris) - Emperor Family Academy to Amarr solar system.`).location)
      .toEqual({ system: 'Amarr', from: null, via: 'undock' });
  });
});

describe('never throws, never invents', () => {
  const bad: unknown[] = ['', ' ', 'garbage', '[ 2026.13.45 99:99:99 ] (combat) x', '------', '  Listener: Pilot 1', null, undefined, 42, {},
    `${T} (combat) <color=0xff00ffff><b>412</b> <color=0x77ffffff><font size=10>to</font> <b><color=0xffff`,     // partial
    `${T} (combat)`, `${T} (combat) <b></b>`, '\uFEFF' + `${T} (notify) Loading the  into the ; this will take approximately  seconds.`];
  it.each(bad.map(b => [JSON.stringify(b)?.slice(0, 60) ?? String(b), b]))('%s', (_l, b) => {
    let e!: LogEvent;
    expect(() => { e = parseLine(b as string); }).not.toThrow();
    if (e.lineType === null || e.lineType === 'combat') expect(['unknown'].includes(e.kind) || e.lineType === 'combat').toBe(true);
    assertNoBlankStrings({ ...e, raw: undefined });
  });
  it('invalid calendar date yields a null timestamp', () => expect(parseLine('[ 2026.13.45 99:99:99 ] (combat) x').timestamp).toBeNull());
  it('every truncation of every fixture line is safe', () => {
    for (const l of fixtureLines) for (let i = 0; i < l.length; i += 7) {
      const e = parseLine(l.slice(0, i));
      assertNoBlankStrings({ ...e, raw: undefined });
    }
  });
});

describe('turret ammo', () => {
  const reload = (t: string, charge: string, group = 'Projectile Weapon') => `[ 2026.11.25 ${t} ] (notify) Loading the ${charge} into the ${group}; this will take approximately 5 seconds.`;
  const shot = (t: string, gun = '425mm AutoCannon II', dir: 'to' | 'from' = 'to') =>
    dmg(dir, 'Pilot 1[TK01](Rifter)', `${gun} - Hits`).replace(T, `[ 2026.11.25 ${t} ]`);

  it('unknown before the first reload, then the reloaded charge', () => {
    const s = createSession();
    expect(s.parse(shot('01:00:00'))).toMatchObject({ ammo: null, ammoSource: 'unknown', weaponClass: 'turret' });
    s.parse(reload('01:00:05', 'EMP M'));
    expect(s.parse(shot('01:00:12'))).toMatchObject({ ammo: 'EMP M', ammoSource: 'reload' });
  });
  it('incoming turret fire is always unknown', () => {
    const s = createSession();
    s.parse(reload('01:00:05', 'EMP M'));
    expect(s.parse(shot('01:00:12', '425mm AutoCannon II', 'from'))).toMatchObject({ ammo: null, ammoSource: 'unknown' });
  });
  it('two racks of one group with different charges → unknown, until a clean reload', () => {
    const s = createSession();
    s.parse(reload('01:00:00', 'EMP M'));
    s.parse(reload('01:00:02', 'Fusion M'));
    expect(s.parse(shot('01:00:10')).ammoSource).toBe('unknown');
    s.parse(reload('01:05:00', 'Barrage M'));
    expect(s.parse(shot('01:05:10'))).toMatchObject({ ammo: 'Barrage M', ammoSource: 'reload' });
  });
  it('groups are independent; sessions are independent', () => {
    const s = createSession();
    s.parse(reload('01:00:00', 'Antimatter Charge M', 'Hybrid Weapon'));
    expect(s.parse(shot('01:00:10')).ammoSource).toBe('unknown');
    expect(s.parse(shot('01:00:10', 'Heavy Ion Blaster II'))).toMatchObject({ ammo: 'Antimatter Charge M', ammoSource: 'reload' });
    expect(createSession().parse(shot('01:00:10', 'Heavy Ion Blaster II')).ammoSource).toBe('unknown');
  });
  it('missiles carry their own name, drones carry none', () => {
    const s = createSession();
    expect(s.parse(dmg('to', 'A[B](C)', 'Scourge Heavy Missile - Hits'))).toMatchObject({ ammo: 'Scourge Heavy Missile', ammoSource: 'weapon' });
    expect(s.parse(dmg('to', 'A[B](C)', 'Hammerhead II - Hits'))).toMatchObject({ ammo: null, ammoSource: 'unknown', weaponClass: 'other' });
  });
});

describe('default deny', () => {
  it.each([
    [`${T} (combat) ${'Pilot 70 misses you completely - 425mm AutoCannon II'}`, true],
    [`${T} (notify) Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.`, true],
    [`${T} (None) Jumping from Palas to Gidali`, false],
    [`${T} (notify) Trade with Pilot 3 completed.`, false],
    [`${T} (question) Are you sure you want to join the fleet commanded by Pilot 2?`, false],
    [`${T} (hint) Attempting to join a channel`, false],
    [`[ 2026.11.25 01:32:22 ] Pilot 4 > hello o7`, false],
    ['Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.', false],   // no frame
    [`${T} (info) Loading the EMP S into the Projectile Weapon; this will take approximately 5 seconds.`, false],
  ])('%s → %s', (line, ok) => expect(isShareable(line)).toBe(ok));
});

describe('file header', () => {
  it('filename with and without character id', () => {
    expect(parseFilename('C:\\x\\20261124_151647_90000001.txt')).toEqual({ startedAt: '2026-11-24T15:16:47Z', characterId: 90000001 });
    expect(parseFilename('20261124_151529.txt')).toEqual({ startedAt: '2026-11-24T15:15:29Z', characterId: null });
    expect(parseFilename('notes.txt')).toBeNull();
  });
  it('header', () => {
    const lines = ['\uFEFF------------------------------------------------------------', '  Gamelog', '  Listener: Pilot 01',
      '  Session Started: 2026.01.01 12:00:00', '------------------------------------------------------------', `${T} (None) Jumping from A to B`];
    expect(parseHeader(lines)).toEqual({ listener: 'Pilot 01', sessionStarted: '2026-01-01T12:00:00Z', lines: 5 });
    expect(parseHeader(['------', '  Gamelog', '  Listener: ', '  Session Started: 2026.01.01 12:00:00', '------'])).toMatchObject({ listener: null });
  });
  it('session key is stable and distinct', () => {
    const h = { listener: 'Pilot 01', sessionStarted: '2026-01-01T12:00:00Z' };
    expect(sessionKey('a\\20260101_120000_1.txt', h)).toBe(sessionKey('20260101_120000_1.txt', h));
    expect(sessionKey('20260101_120000_1.txt', h)).not.toBe(sessionKey('20260101_120000_2.txt', h));
    expect(sessionKey('x.txt', h)).toMatch(/^[0-9a-f]{16}$/);
  });
});
