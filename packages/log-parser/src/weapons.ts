// Weapon classification and the turret → reload-group mapping, from type names alone (no
// static data). Names are not language specific: the client logs item names in English
// whatever the UI language.
//
// Turrets log the GUN ("425mm AutoCannon II"); the reload line logs the GROUP the gun
// belongs to ("Loading the EMP S into the Projectile Weapon"), not the gun. So turret ammo
// can only be matched through the group.
import type { WeaponClass } from './types.ts';

const TURRET_GROUPS: [RegExp, string][] = [
  [/\b(AutoCannon|Artillery|Howitzer|Repeating Cannon)\b/i, 'Projectile Weapon'],
  [/\b(Blaster|Railgun|Coilgun|Particle Accelerator)\b/i, 'Hybrid Weapon'],
  [/\b(Laser|Beam|Pulse)\b/i, 'Energy Weapon'],
  [/\bEntropic Disintegrator\b/i, 'Precursor Weapon'],
  [/\bVorton Projector\b/i, 'Vorton Projector'],
];

// Missile charges, as they appear in the weapon slot of a damage line.
const MISSILE = /\b(Missile|Rocket|Torpedo|Bomb)s?\b/i;

/** Reload group for a turret name, or null if it is not a recognised turret. */
export function turretGroup(weapon: string): string | null {
  for (const [re, group] of TURRET_GROUPS) if (re.test(weapon)) return group;
  return null;
}

export function weaponClass(weapon: string | null): WeaponClass | null {
  if (!weapon) return null;
  if (/\bLauncher\b/i.test(weapon)) return 'other';          // a launcher, not its charge
  if (MISSILE.test(weapon)) return 'missile';
  if (turretGroup(weapon)) return 'turret';
  return 'other';                                             // drones, smartbombs, modules…
}
