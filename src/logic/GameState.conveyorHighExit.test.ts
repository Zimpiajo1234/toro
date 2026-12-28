import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../config';
import { beltProfileOf, surfaceHeight } from '../core/beltProfile';
import { ceilingCellsOf, conveyorsOf } from '../core/conveyors';
import { slotFloorY } from '../core/storage';
import { cellToWorld, type BoxState, type InputFrame } from '../core/types';
import { parseLevel } from '../data/asciiLevel';
import { LevelGrid as SolverGrid } from '../data/levels/solver';
import text from '../data/levels/pruebas/cinta-salida-alta.level?raw';
import { CollisionWorld, createContact } from './collision';
import { CONVEYOR, ConveyorSystem, type ConveyorHost } from './conveyor';
import { GameState } from './GameState';
import { LevelGrid } from './grid';

/*
 * The ride to a side exit off the ceiling run (docs/CONVEYOR.md T3): up the ramp, then round the turn up there, one run
 * at the belt's one speed; its button retraces it. The fixture's G opens off the first ceiling cell, the hardest one:
 * the box starts turning while its back still rocks over the crest. And what is solid under it. The whole level, driven,
 * is in integration/conveyorHighExitFixture.
 */

const LEVEL = parseLevel(text, 'prueba.level').level;
const BELT = conveyorsOf(LEVEL)[0];
const profile = beltProfileOf(BELT.cells)!;
const [LOW, HIGH] = BELT.exits!.map((e) => e.unit);
const G = { x: 4, z: 3 };
const RATES = [
  ['60 fps', 1 / 60],
  ['20 fps', 1 / 20],
] as const;

interface Frame {
  t: number;
  progress: number;
  y: number;
  pitch: number;
  x: number;
  z: number;
  /** Belt-local: along it from its input's centre, and off its middle. */
  along: number;
  aside: number;
}

/** One whole run of the belt to (or from) `exit`, with every host call noted. */
function ride(exit: string, dt: number, direction: 1 | -1 = 1) {
  const grid = new LevelGrid(LEVEL);
  const system = new ConveyorSystem(LEVEL, grid);
  const boxes = structuredClone(new GameState(LEVEL).getSnapshot().boxes) as BoxState[];
  const calls: string[] = [];
  const host: ConveyorHost = {
    started: () => calls.push('started'),
    diverted: () => calls.push('diverted'),
    arrived: () => calls.push('arrived'),
    returned: () => calls.push('returned'),
  };
  const column = grid.columns.findIndex((c) => c.unitId === exit);
  if (direction > 0) system.load(0, column, 0, boxes[0].id);
  else system.reverse(0, column, 0, boxes[0].id);
  const runSec = system.runSecOf(0);
  const state = system.states[0];
  const start = cellToWorld({ x: 3, z: 7 }, LEVEL.size);
  const frames: Frame[] = [];
  const wait = direction > 0 ? CONVEYOR.settleSec : CONVEYOR.pressSec;
  for (let i = 1; i < 5000; i++) {
    system.update(dt, boxes, host);
    if (!state.running && calls.length > 0) break;
    const { x, z } = boxes[0].pos;
    if (state.running) frames.push({ t: i * dt - wait, progress: state.progress, y: state.ride!.y, pitch: state.ride!.pitch, x, z, along: start.z - z, aside: x - start.x });
  }
  return { frames, calls, runSec };
}

describe('a ride to a high side exit', () => {
  it.each(RATES)('%s: up the ramp and off to the side, never faster than the belt nor off its surface, lying flat at the end', (_, dt) => {
    const { frames, calls } = ride(HIGH, dt);
    expect(calls).toEqual(['started', 'diverted', 'arrived']);
    const end = cellToWorld(G, LEVEL.size);
    expect([frames.at(-1)!.x, frames.at(-1)!.z]).toEqual([expect.closeTo(end.x, 2), expect.closeTo(end.z, 2)]);
    expect(frames[0].y).toBeCloseTo(slotFloorY(1), 6);
    expect(frames.at(-1)!.y).toBeCloseTo(slotFloorY(2), 6);
    expect(frames.at(-1)!.pitch).toBe(0);
    expect(Math.max(...frames.map((f) => f.pitch))).toBeCloseTo(profile.slope, 3);
    for (let i = 1; i < frames.length; i++) {
      const [a, b] = [frames[i - 1], frames[i]];
      expect(b.aside).toBeGreaterThanOrEqual(a.aside - 1e-9);
      expect(b.along).toBeGreaterThanOrEqual(a.along - 1e-9);
      // (The middle of its bottom swings a hair as it rocks over the crest.)
      expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)).toBeLessThanOrEqual(CONVEYOR.speed * dt * 1.04);
      const over = b.y - surfaceHeight(profile, b.along);
      expect(over).toBeGreaterThan(-1e-9);
      expect(over).toBeLessThan(0.08);
      // Its tilt eases out; it never freezes as the turn begins, nor jumps.
      expect(Math.abs(b.pitch - a.pitch)).toBeLessThan(CONVEYOR.speed * dt * 1.2);
      if (b.aside > 0.5) expect(b.pitch).toBe(0);
    }
  });

  it('60 and 20 fps go through the same poses, and take the same time', () => {
    const fast = ride(HIGH, 1 / 60);
    const slow = ride(HIGH, 1 / 20);
    expect(slow.runSec).toBe(fast.runSec);
    const at = new Map(fast.frames.map((f) => [f.t.toFixed(4), f]));
    let shared = 0;
    for (const f of slow.frames) {
      const same = at.get(f.t.toFixed(4));
      if (!same) continue;
      shared++;
      for (const key of ['progress', 'y', 'pitch', 'x', 'z'] as const) expect(f[key]).toBeCloseTo(same[key], 9);
    }
    expect(shared).toBeGreaterThan(40);
  });

  it.each(RATES)('%s: the button brings it back the same way, pose by pose', (_, dt) => {
    const up = ride(HIGH, dt).frames;
    const down = ride(HIGH, dt, -1);
    expect(down.calls).toEqual(['started', 'returned']);
    const at = (frames: Frame[], progress: number) => {
      const i = frames.findIndex((f, k) => k > 0 && (frames[k - 1].progress - progress) * (f.progress - progress) <= 0);
      const [a, b] = [frames[i - 1], frames[i]];
      const k = (progress - a.progress) / (b.progress - a.progress);
      return [a.y + k * (b.y - a.y), a.pitch + k * (b.pitch - a.pitch), a.x + k * (b.x - a.x), a.z + k * (b.z - a.z)];
    };
    for (let p = 0.05; p < 0.96; p += 0.01) at(up, p).forEach((v, i) => expect(at(down.frames, p)[i], `${p.toFixed(2)} ${i}`).toBeCloseTo(v, 1.7));
  });

  it('the low side exit of the same belt is as it always was: level all the way', () => {
    for (const dt of [1 / 60, 1 / 20]) {
      const { frames, calls } = ride(LOW, dt);
      expect(calls).toEqual(['started', 'diverted', 'arrived']);
      for (const f of frames) expect([f.y, f.pitch]).toEqual([slotFloorY(1), 0]);
    }
  });
});

describe('under a high side exit: solid down to the floor (as under the high end one)', () => {
  it('no ceiling cell, no drop, no position of the solver but its slot; the body and a carried box stop at it', () => {
    expect(ceilingCellsOf(LEVEL).some((c) => c.x === G.x && c.z === G.z)).toBe(false);
    const grid = new LevelGrid(LEVEL);
    expect([grid.isBlocked(G.x, G.z), grid.isLow(G.x, G.z), grid.canTakeBox(G.x, G.z)]).toEqual([true, false, false]);
    const at = cellToWorld(G, LEVEL.size);
    // The forks down or up, empty or loaded: the whole cell.
    for (const raised of [false, true])
      for (const load of [false, true]) {
        const world = CollisionWorld.fromLevel(LEVEL, GAME_CONFIG.box.size);
        world.setForksRaised(raised);
        expect(world.deepestContact(at.x + 0.7, at.z, 0.3, createContact(), load), `${raised} ${load}`).toBeCloseTo(0.1, 6);
      }
    const solver = new SolverGrid(LEVEL);
    expect([solver.solid[solver.index(G.x, G.z)], solver.low[solver.index(G.x, G.z)]]).toEqual([1, 0]);
    // Its slot is the belt's alone, in the game and in the solver.
    const slot = solver.positionOfSlot(`${HIGH}:0:2`);
    expect(solver.fedBy[slot]).toBe(solver.positionOfSlot(`${BELT.input}:0:1`));
  });

  it.each(RATES)('%s: driven at it from its three open sides, empty or with the forks up, the forklift never goes in', (_, dt) => {
    const drive: InputFrame = { move: { x: 0, z: 0 }, drive: { throttle: 1, steer: 0 }, actionPressed: false };
    const c = cellToWorld(G, LEVEL.size);
    for (const [dx, dz, heading] of [[2, 0, -Math.PI / 2], [0, -2, 0], [0, 2, Math.PI]] as const) {
      const state = new GameState(LEVEL);
      const f = state.getSnapshot().forklift;
      Object.assign(f.pos, { x: c.x + dx, z: c.z + dz });
      f.heading = heading;
      for (let i = 0; i < 3 / dt; i++) {
        state.update(dt, drive);
        const gap = Math.hypot(Math.max(0, Math.abs(f.pos.x - c.x) - 0.5), Math.max(0, Math.abs(f.pos.z - c.z) - 0.5));
        expect(gap).toBeGreaterThan(GAME_CONFIG.forklift.bodyRadius - 0.01);
      }
    }
  });
});
