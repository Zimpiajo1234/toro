import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../config';
import { RAMP_CELLS, beltCellHeights, beltProfileOf, rampExtra, restOnSurface, surfaceAt, surfaceHeight, type SurfacePoint } from './beltProfile';
import { slotFloorY } from './storage';
import type { ConveyorPiece } from './types';

/*
 * The surface of a belt with a ramp and how a box lies on it (docs/CONVEYOR.md T1), as functions of the distance along
 * it: what the logic's ride, the stripes and the ramp's own geometry are all made from.
 */

const cellsOf = (pieces: readonly ConveyorPiece[]) => beltCellHeights(pieces).map((height, j) => ({ x: 0, z: j, piece: pieces[j], height }));
const CLIMB = cellsOf(['suelo', 'rampa', 'rampa', 'techo', 'techo']);
const profile = beltProfileOf(CLIMB)!;
const HALF = GAME_CONFIG.box.size / 2;
const point = (): SurfacePoint => ({ u: 0, y: 0, angle: 0 });
/** The whole ride, from the input's centre to the end exit's, every `step`. */
const along = (step: number) => {
  const length = CLIMB.length + 1 + rampExtra(profile);
  return Array.from({ length: Math.floor(length / step) + 1 }, (_, i) => i * step);
};

describe('core/beltProfile', () => {
  it('heights by the pieces: a ramp cell holds the level of its edge toward the input', () => {
    expect(beltCellHeights(['suelo', 'suelo'])).toEqual([1, 1]);
    expect(beltCellHeights(['suelo', 'rampa', 'rampa', 'techo'])).toEqual([1, 1, 1.5, 2]);
    expect(beltProfileOf(cellsOf(['suelo', 'suelo']))).toBeNull();
  });

  it('the surface: level 1 up to the foot, level 2 from the crest, the ramp within its two cells, no kink nor step', () => {
    expect([profile.foot, profile.crestU]).toEqual([1.5, 1.5 + RAMP_CELLS]);
    expect([profile.low, profile.high]).toEqual([slotFloorY(1), slotFloorY(2)]);
    const p = point();
    const step = 1e-3;
    let before = point();
    surfaceAt(profile, 0, before);
    for (const s of along(step).slice(1)) {
      surfaceAt(profile, s, p);
      // `s` is the length along it, its angle that of the step, and the same height read over the map.
      expect(Math.hypot(p.u - before.u, p.y - before.y)).toBeCloseTo(step, 6);
      expect(Math.abs(p.angle - before.angle)).toBeLessThan(1.01 * step);
      expect(surfaceHeight(profile, p.u)).toBeCloseTo(p.y, 9);
      before = { ...p };
    }
    expect(p.y).toBe(profile.high);
    // Gentle: under 30°.
    expect((profile.slope * 180) / Math.PI).toBeLessThan(30);
  });

  it('a box on it: its bottom never sinks in nor hangs over it, and it tips in and out of the ramp with no jerk', () => {
    const p = point();
    const step = 2e-3;
    const poses = along(step).map((s) => {
      restOnSurface(profile, s, HALF, p);
      let gap = Infinity;
      for (let k = -40; k <= 40; k++) {
        const reach = (k / 40) * HALF;
        gap = Math.min(gap, p.y + reach * Math.sin(p.angle) - surfaceHeight(profile, p.u + reach * Math.cos(p.angle)));
      }
      expect(gap, `s ${s.toFixed(3)}`).toBeGreaterThan(-1e-9);
      expect(gap, `s ${s.toFixed(3)}`).toBeLessThan(0.002);
      return { ...p };
    });
    // Flat at both ends; leaning at most as the ramp does.
    for (const end of [poses[0], poses.at(-1)!]) expect(end.angle).toBe(0);
    expect([poses[0].y, poses.at(-1)!.y]).toEqual([profile.low, profile.high]);
    expect(Math.max(...poses.map((q) => q.angle))).toBeCloseTo(profile.slope, 9);
    // The climb and the tilt change speed smoothly: no step between one slice and the next.
    for (let i = 2; i < poses.length; i++) {
      const turn = (poses[i].angle - 2 * poses[i - 1].angle + poses[i - 2].angle) / step;
      const lift = (poses[i].y - 2 * poses[i - 1].y + poses[i - 2].y) / step;
      expect(Math.abs(turn)).toBeLessThan(0.02);
      expect(Math.abs(lift)).toBeLessThan(0.02);
    }
  });
});
