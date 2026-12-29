// CCP compliance guards: the required texts stay word for word and are actually shown.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { t } from '../src/strings.ts';

// Content Creation Terms of Use (disclaimer) and Developer License Agreement 7.1 (notice).
const DISCLAIMER = 'This material is used with limited permission of CCP Games. No official affiliation or endorsement by CCP Games is stated or implied.';
const NOTICE = '© 2014 CCP hf. All rights reserved. "EVE", "EVE Online", "CCP", and all related logos and images are trademarks or registered trademarks of CCP hf.';
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');

describe('required CCP texts', () => {
  it('are word for word', () => {
    expect(t.legal.disclaimer).toBe(DISCLAIMER);
    expect(t.legal.notice).toBe(NOTICE);
  });
  it('are shown in Settings → About', () => {
    for (const k of ['disclaimer', 'notice', 'risk', 'whoSees', 'stored']) expect(src('Settings.tsx')).toContain(`t.legal.${k}`);
  });
  it('setup tells pilots the risk and who sees what they share', () => {
    for (const k of ['risk', 'whoSees', 'stored']) expect(src('Setup.tsx')).toContain(`t.legal.${k}`);
  });
  it('installer metadata carries the disclaimer and the trademark line', () => {
    const conf = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
    expect(conf.bundle.longDescription).toContain(DISCLAIMER);
    expect(conf.bundle.copyright).toContain('trademarks or registered trademarks of CCP hf.');
  });
  it('nothing claims CCP approval or endorsement', () => {
    const all = JSON.stringify(t).replaceAll(DISCLAIMER, '');
    expect(all).not.toMatch(/(approved|endorsed|sanctioned)\s+by\s+(CCP|Fenris)/i);
  });
});
