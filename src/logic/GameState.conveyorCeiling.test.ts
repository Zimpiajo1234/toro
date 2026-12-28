import { describe, expect, it } from 'vitest';
import { beltProfileOf, rampExtra, surfaceHeight } from '../core/beltProfile';
import { conveyorsOf } from '../core/conveyors';
import { slotFloorY } from '../core/storage';
import type { BoxState, LevelData } from '../core/types';
import { parseLevel } from '../data/asciiLevel';
import { CONVEYOR, ConveyorSystem, type ConveyorHost } from './conveyor';
import { GameState } from './GameState';
import { LevelGrid } from './grid';

/*
 * The ride over a ramp and along the ceiling (docs/CONVEYOR.md T1): the same run as on a floor belt, measured along the
 * surface, with the box's height and tilt closed-form functions of the distance covered (ConveyorState.ride); its button
 * retraces it. A floor belt has no `ride` at all. The whole level, driven, is in integration/conveyorCeilingFixture.
 */

const level = (text: string): LevelData => parseLevel(`${text.trim()}\n`, 'prueba.level').level;

/** Two climbing belts and a floor one: A up to B, over a floor cell with a side exit E; D, its ramp right at it, to G; H to K. */
const LEVEL = level(`
# 1 · Tres cintas
id: tres-cintas
limit: 1

  0123456789
0 B....G...K
1 -....-...~
2 /..../...H
3 /..../....
4 ~E...Dq...
5 Ao........
6 ..........
7 .a.b.c.d..
8 ....^.....

a = caja azul ●     b = caja menta ▲     c = caja coral ■    d = caja lavanda ✚
A D H = cinta entrada   B = cinta final: azul   G = cinta final: coral   K = cinta final: lavanda   E = cinta salida: menta
~ = cinta   / = cinta rampa   - = cinta techo   o = cinta botón (c1)   q = cinta botón (c2)
`);
const [UP, DIRECT, FLOOR] = [0, 1, 2];
const BELTS = conveyorsOf(LEVEL);
const [B, G] = [BELTS[UP].output, BELTS[DIRECT].output];
/** The first belt's side exit, off its floor cell. */
const E = BELTS[UP].exits![0].unit;
const profile = beltProfileOf(BELTS[UP].cells)!;

/** The belts on their own, box `i` put on belt `i`'s input: a frame of `dt` at a time, every host call noted. */
function rig() {
  const grid = new LevelGrid(LEVEL);
  const system = new ConveyorSystem(LEVEL, grid);
  const boxes = structuredClone(new GameState(LEVEL).getSnapshot().boxes) as BoxState[];
  const calls: string[] = [];
  const host: ConveyorHost = {
    started: (b) => calls.push(`started ${b}`),
    diverted: (b) => calls.push(`diverted ${b}`),
    arrived: (b, box) => calls.push(`arrived ${b} ${box}`),
    returned: (b, box) => calls.push(`returned ${b} ${box}`),
  };
  const column = (unit: string) => grid.columns.findIndex((c) => c.unitId === unit);
  return { system, boxes, calls, host, column };
}

/** One whole run of a belt either way: each frame's distance along its route, box height, tilt and map position. */
function ride(belt: number, exit: string, dt: number, direction: 1 | -1 = 1) {
  const { system, boxes, calls, host, column } = rig();
  if (direction > 0) system.load(belt, column(exit), belt, boxes[belt].id);
  else system.reverse(belt, column(exit), belt, boxes[belt].id);
  const runSec = system.runSecOf(belt);
  const state = system.states[belt];
  const frames: { t: number; progress: number; y: number; pitch: number; x: number; z: number }[] = [];
  const wait = direction > 0 ? CONVEYOR.settleSec : CONVEYOR.pressSec;
  for (let i = 1; i < 5000; i++) {
    system.update(dt, boxes, host);
    if (!state.running && calls.length > 0) break;
    if (state.running) frames.push({ t: i * dt - wait, progress: state.progress, y: state.ride?.y ?? NaN, pitch: state.ride?.pitch ?? NaN, ...boxes[belt].pos });
  }
  return { frames, calls, runSec, state, system };
}

describe('a belt with a ramp and a ceiling run in the logic', () => {
  it('only it has a `ride` (a floor belt\'s state is as it always was), at rest on its input to start with', () => {
    const { states } = rig().system;
    expect(states[UP].ride).toEqual({ y: slotFloorY(1), pitch: 0, dx: 0, dz: -1 });
    expect(states[DIRECT].ride).toEqual({ y: slotFloorY(1), pitch: 0, dx: 0, dz: -1 });
    expect(states[FLOOR]).not.toHaveProperty('ride');
  });

  it.each([
    ['60 fps', 1 / 60],
    ['20 fps', 1 / 20],
  ] as const)('%s: up the ramp and along the ceiling at the belt\'s one speed along its surface, from level 1 to level 2', (_, dt) => {
    const { frames, calls, runSec } = ride(UP, B, dt);
    expect(calls).toEqual(['started 0', 'arrived 0 0']);
    const length = 5 + rampExtra(profile);
    expect(runSec).toBeCloseTo(length / CONVEYOR.speed + CONVEYOR.rampSec, 9);
    // One cell of floor, the ramp, the ceiling: the height goes from one level to the other, never back down before the crest.
    expect(frames[0].y).toBeCloseTo(slotFloorY(1), 6);
    expect(frames.at(-1)!.y).toBeCloseTo(slotFloorY(2), 6);
    expect(Math.max(...frames.map((f) => f.pitch))).toBeCloseTo(profile.slope, 3);
    expect(frames.at(-1)!.pitch).toBe(0);
    for (let i = 1; i < frames.length; i++) {
      const [a, b] = [frames[i - 1], frames[i]];
      // Straight north, never faster along the surface than the belt.
      expect(b.x).toBe(a.x);
      expect(b.z).toBeLessThanOrEqual(a.z + 1e-12);
      expect((b.progress - a.progress) * length).toBeLessThanOrEqual(CONVEYOR.speed * dt + 1e-9);
      // Never inside the surface under its centre, never far over it.
      const u = 0.5 + 5 - LEVEL.size.depth / 2 - b.z;
      expect(b.y - surfaceHeight(profile, u)).toBeGreaterThan(-1e-9);
      expect(b.y - surfaceHeight(profile, u)).toBeLessThan(0.08);
    }
  });

  it('60 and 20 fps go through the same poses', () => {
    const fast = new Map(ride(UP, B, 1 / 60).frames.map((f) => [f.t.toFixed(4), f]));
    let shared = 0;
    for (const f of ride(UP, B, 1 / 20).frames) {
      const same = fast.get(f.t.toFixed(4));
      if (!same) continue;
      shared++;
      for (const key of ['progress', 'y', 'pitch', 'x', 'z'] as const) expect(f[key]).toBeCloseTo(same[key], 9);
    }
    expect(shared).toBeGreaterThan(50);
  });

  it('its button\'s ride back retraces the way up, pose by pose', () => {
    const up = ride(UP, B, 1 / 60);
    const down = ride(UP, B, 1 / 60, -1);
    expect(down.calls).toEqual(['started 0', 'returned 0 0']);
    // The run is symmetric in time: t from its start going up, t from its end coming back.
    const at = (frames: typeof up.frames, progress: number) => {
      const i = frames.findIndex((f, k) => k > 0 && (frames[k - 1].progress - progress) * (f.progress - progress) <= 0);
      const [a, b] = [frames[i - 1], frames[i]];
      const k = (progress - a.progress) / (b.progress - a.progress);
      return { y: a.y + k * (b.y - a.y), pitch: a.pitch + k * (b.pitch - a.pitch), z: a.z + k * (b.z - a.z) };
    };
    for (let p = 0.05; p < 0.96; p += 0.05) {
      const [a, b] = [at(up.frames, p), at(down.frames, p)];
      expect(b.y).toBeCloseTo(a.y, 3);
      expect(b.pitch).toBeCloseTo(a.pitch, 3);
      expect(b.z).toBeCloseTo(a.z, 3);
    }
    expect(down.system.states[UP].ride).toMatchObject({ y: slotFloorY(1), pitch: 0 });
  });

  it('a ramp right after the input: the box starts level and climbs at once', () => {
    const { frames, calls } = ride(DIRECT, G, 1 / 60);
    expect(calls).toEqual(['started 1', 'arrived 1 1']);
    expect(frames[0].pitch).toBeLessThan(0.01);
    expect(frames[0].y).toBeCloseTo(slotFloorY(1), 3);
    expect(frames.at(-1)!.y).toBeCloseTo(slotFloorY(2), 6);
  });

  it('a side exit off its floor cell never climbs: level all the way, off the belt there', () => {
    const { frames, calls } = ride(UP, E, 1 / 60);
    expect(calls).toEqual(['started 0', 'diverted 0', 'arrived 0 0']);
    for (const f of frames) expect([f.y, f.pitch]).toEqual([slotFloorY(1), 0]);
  });

  it('every belt goes its own way: one running leaves the others as they are', () => {
    const { system, boxes, host, column } = rig();
    const before = structuredClone([system.states[DIRECT], system.states[FLOOR]]);
    system.load(UP, column(B), 0, boxes[0].id);
    for (let i = 0; i < 120; i++) system.update(1 / 60, boxes, host);
    system.pressed(UP, true);
    expect(system.states[UP].travel).toBeGreaterThan(0.5);
    expect([system.states[DIRECT], system.states[FLOOR]]).toEqual(before);
  });
});
