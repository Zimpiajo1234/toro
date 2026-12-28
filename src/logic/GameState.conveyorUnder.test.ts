import { describe, expect, it } from 'vitest';
import { ceilingCellsOf } from '../core/conveyors';
import type { BoxState, GameEvent, InputFrame, LevelData } from '../core/types';
import { cellToWorld } from '../core/types';
import { GAME_CONFIG } from '../config';
import { parseLevel } from '../data/asciiLevel';
import crossText from '../data/levels/pruebas/cinta-cruce.level?raw';
import underText from '../data/levels/pruebas/cinta-debajo.level?raw';
import { CollisionWorld, createContact } from './collision';
import { GameState } from './GameState';

/*
 * Under a ceiling run (docs/CONVEYOR.md T2), driven as a player does: over plain floor the forklift's body never goes in,
 * its low forks do, empty or loaded, from any open side; raised forks and a raised load meet it, and nothing rises under
 * it. A box riding overhead shares the cell and has nothing to do with the one below. The whole levels, played to the
 * end, are in integration/conveyorUnderFixture.
 */

const level = (text: string): LevelData => parseLevel(text, 'prueba.level').level;
const UNDER = level(underText);
const CROSS = level(crossText);
const { bodyRadius, forkReach, carriedBoxRadius } = GAME_CONFIG.forklift;
const IDLE: InputFrame = { move: { x: 0, z: 0 }, actionPressed: false };
const ACTION: InputFrame = { move: { x: 0, z: 0 }, actionPressed: true };
const drive = (throttle: number, steer = 0): InputFrame => ({ move: { x: 0, z: 0 }, drive: { throttle, steer }, actionPressed: false });
const RATES = [
  ['60 fps', 1 / 60],
  ['20 fps', 1 / 20],
] as const;
/** The sides a cell is worked from: where the forklift stands (one cell away) and the heading it looks in with. */
const SIDES = {
  west: { dx: -1, dz: 0, heading: Math.PI / 2 },
  east: { dx: 1, dz: 0, heading: -Math.PI / 2 },
  north: { dx: 0, dz: -1, heading: 0 },
  south: { dx: 0, dz: 1, heading: Math.PI },
} as const;
type Side = keyof typeof SIDES;

function hold(state: GameState, frame: InputFrame, seconds: number, dt: number, each: () => void = () => {}): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    events.push(...state.update(dt, frame));
    each();
  }
  return events;
}

/** Stand the forklift on a cell (the snapshot is the state the controller moves), then let it settle. */
function place(state: GameState, cell: { x: number; z: number }, heading: number, dt: number, size: LevelData['size']): void {
  const f = state.getSnapshot().forklift;
  const p = cellToWorld(cell, size);
  f.pos.x = p.x;
  f.pos.z = p.z;
  f.heading = heading;
  f.speed = 0;
  hold(state, IDLE, 0.4, dt);
}

const boxOf = (state: GameState, id: string): BoxState => state.getSnapshot().boxes.find((b) => b.id === id)!;
/** Distance from a point to the square of a map cell (0 inside). */
const toCell = (p: { x: number; z: number }, cell: { x: number; z: number }, size: LevelData['size']) => {
  const c = cellToWorld(cell, size);
  return Math.hypot(Math.max(0, Math.abs(p.x - c.x) - 0.5), Math.max(0, Math.abs(p.z - c.z) - 0.5));
};
const lowCellsOf = (lvl: LevelData) => ceilingCellsOf(lvl).filter((c) => c.under === 'floor');

/** Every rule of a ceiling run over plain floor, on the live state: checked after every frame of these tests. */
function checkUnder(state: GameState, lvl: LevelData): void {
  const { forklift: f, boxes, conveyors } = state.getSnapshot();
  const riding = new Set(conveyors.map((c) => c.boxId));
  for (const cell of lowCellsOf(lvl)) {
    expect(toCell(f.pos, cell, lvl.size), 'the body stays out').toBeGreaterThan(bodyRadius - 0.01);
    if (f.carrying !== null && f.forkHeight > 0.05)
      expect(toCell({ x: f.pos.x + Math.sin(f.heading) * forkReach, z: f.pos.z + Math.cos(f.heading) * forkReach }, cell, lvl.size), 'no raised load goes in').toBeGreaterThan(carriedBoxRadius - 0.02);
    const here = boxes.filter((b) => b.cell?.x === cell.x && b.cell.z === cell.z && !b.carried && !riding.has(b.id));
    expect(here.length, 'one box at most').toBeLessThanOrEqual(1);
    for (const b of here) expect(b.level).toBe(0);
  }
}

describe('under a ceiling run, over plain floor', () => {
  const CASES: [string, LevelData, { x: number; z: number }, Side][] = [
    ['a run going north', UNDER, { x: 3, z: 2 }, 'west'],
    ['a run going north', UNDER, { x: 3, z: 2 }, 'east'],
    ['a run going west', CROSS, { x: 5, z: 1 }, 'south'],
    ['a run going west', CROSS, { x: 5, z: 1 }, 'north'],
  ];
  for (const [fps, dt] of RATES)
    it.each(CASES)(`${fps}: %s (%#): a box goes in and out on the low forks, the body stopped at its edge`, (_, lvl, cell, side) => {
      const { dx, dz, heading } = SIDES[side];
      const state = new GameState(lvl);
      const snap = state.getSnapshot();
      const each = () => checkUnder(state, lvl);
      // A box to work with: the coral ■ already under it, or one carried there.
      const there = snap.boxes.find((b) => b.cell?.x === cell.x && b.cell.z === cell.z);
      const front = { x: cell.x + dx, z: cell.z + dz };
      const id = there?.id ?? 'b3';
      if (!there) {
        const from = snap.boxes.find((b) => b.id === id)!.cell!;
        place(state, { x: from.x, z: from.z + 1 }, Math.PI, dt, lvl.size);
        expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxPicked', boxId: id }));
        hold(state, IDLE, 0.6, dt, each);
        place(state, front, heading, dt, lvl.size);
        hold(state, drive(1), 1.5, dt, each);
        expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxDropped', boxId: id, cell }));
        hold(state, drive(-1), 1, dt, each);
        expect(boxOf(state, id)).toMatchObject({ carried: false, cell, level: 0 });
      }
      place(state, front, heading, dt, lvl.size);
      hold(state, drive(1), 2, dt, each);
      expect(toCell(snap.forklift.pos, cell, lvl.size)).toBeGreaterThan(bodyRadius - 0.01);
      expect(snap.hint.targetBoxId).toBe(id);
      expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxPicked', boxId: id, level: 0 }));
      // Lifted there, it stays low, whatever the keys say; it backs out, and goes in again.
      hold(state, { ...IDLE, forkStep: 1 }, 0.5, dt, each);
      expect(snap.forklift.forkHeight).toBeLessThan(0.01);
      hold(state, drive(-1), 1.5, dt, each);
      // (From the north, the warehouse's wall is right behind: no room to back out.)
      if (side !== 'north') expect(toCell(boxOf(state, id).pos, cell, lvl.size)).toBeGreaterThan(0.2);
      place(state, front, heading, dt, lvl.size);
      hold(state, drive(1), 2, dt, each);
      expect(snap.hint).toMatchObject({ dropCell: cell });
      expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxDropped', boxId: id, cell }));
      hold(state, drive(-1), 1, dt, each);
      expect(boxOf(state, id)).toMatchObject({ carried: false, cell, level: 0 });
    });

  it.each(RATES)('%s: holds one box: a second is never offered on top, though the level stacks two', (_, dt) => {
    const state = new GameState(UNDER);
    place(state, { x: 1, z: 7 }, 0, dt, UNDER.size);
    expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxPicked', boxId: 'b1' }));
    hold(state, IDLE, 0.6, dt);
    place(state, { x: 2, z: 2 }, Math.PI / 2, dt, UNDER.size);
    hold(state, drive(1), 2, dt, () => {
      checkUnder(state, UNDER);
      expect(state.getSnapshot().hint.dropCell).not.toEqual({ x: 3, z: 2 });
    });
    expect(state.update(dt, ACTION).some((e) => e.type === 'boxDropped' && e.cell?.x === 3)).toBe(false);
  });

  it.each(RATES)('%s: a box passing overhead is not in the way, nor lifted from below, nor stacked on', (_, dt) => {
    const state = new GameState(UNDER);
    const { size } = UNDER;
    // The azul ● onto A, sent on its way.
    place(state, { x: 1, z: 7 }, 0, dt, size);
    state.update(dt, ACTION);
    hold(state, IDLE, 0.6, dt);
    place(state, { x: 3, z: 8 }, Math.PI, dt, size);
    hold(state, { ...IDLE, forkStep: 1 }, dt, dt);
    hold(state, IDLE, 1.5, dt);
    hold(state, drive(1), 1.5, dt);
    expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxDropped', boxId: 'b1', slotId: 'e1:0:1' }));
    hold(state, drive(-1), 0.6, dt);
    const [belt] = state.getSnapshot().conveyors;
    // Beside the coral ■ under the ceiling, tines in under it, before it comes.
    place(state, { x: 2, z: 2 }, Math.PI / 2, dt, size);
    const over = () => belt.boxId === 'b1' && Math.abs(boxOf(state, 'b1').pos.z - cellToWorld({ x: 3, z: 2 }, size).z) < 0.45;
    const events: GameEvent[] = [];
    let frames = 0;
    while (!over() && frames++ < 20 / dt) {
      events.push(...state.update(dt, drive(1)));
      checkUnder(state, UNDER);
      expect(state.getSnapshot().hint.targetBoxId).not.toBe('b1');
    }
    expect(over()).toBe(true);
    // Lifted and set down again right under it.
    expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxPicked', boxId: 'b3', level: 0 }));
    hold(state, IDLE, 0.4, dt, () => checkUnder(state, UNDER));
    expect(over()).toBe(true);
    expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxDropped', boxId: 'b3', cell: { x: 3, z: 2 } }));
    expect(boxOf(state, 'b3').level).toBe(0);
    events.push(...hold(state, IDLE, 8, dt, () => checkUnder(state, UNDER)));
    expect(events).toContainEqual(expect.objectContaining({ type: 'beltDelivered', boxId: 'b1', correct: true }));
    expect(boxOf(state, 'b3')).toMatchObject({ cell: { x: 3, z: 2 }, level: 0, carried: false });
  });
});

/** Stacks beside and beyond a ceiling run (x = 3): a pile at (4,2) past it, one at (1,2) this side. */
const STACKS = level(`
# 1 · Pilas junto al techo
id: pilas-junto-al-techo
limit: 3

  0123456
0 ...B...
1 ...-...
2 .c.-d..
3 ...-...
4 .../...
5 .../...
6 ...A...
7 ......3
8 .a...12
9 ...^...

1 = zona menta      2 = zona azul ▲     3 = zona azul ●
a = caja azul ●     c = pila menta ▲,coral ■      d = caja azul ▲
A = cinta entrada   B = cinta final: coral ■      / = cinta rampa   - = cinta techo
`.trimStart());

describe('raised forks at a ceiling run', () => {
  it.each(RATES)('%s: they do not rise for a stack beyond it: the load goes in under it, low', (_, dt) => {
    const state = new GameState(STACKS);
    const { size } = STACKS;
    place(state, { x: 1, z: 7 }, 0, dt, size);
    state.update(dt, ACTION);
    hold(state, IDLE, 0.6, dt);
    expect(state.getSnapshot().forklift.carrying).not.toBeNull();
    place(state, { x: 1, z: 1 }, Math.PI / 2, dt, size);
    place(state, { x: 2, z: 2 }, Math.PI / 2, dt, size);
    hold(state, drive(1), 2, dt, () => {
      checkUnder(state, STACKS);
      expect(state.getSnapshot().forklift.forkHeight).toBeLessThan(0.01);
    });
    expect(state.getSnapshot().hint.dropCell).toEqual({ x: 3, z: 2 });
  });

  it.each(RATES)('%s: a box off the top of a stack, turned toward it still high, only goes in once it is down', (_, dt) => {
    const state = new GameState(STACKS);
    const { size } = STACKS;
    place(state, { x: 2, z: 2 }, -Math.PI / 2, dt, size);
    hold(state, drive(1), 0.6, dt);
    expect(state.update(dt, ACTION)).toContainEqual(expect.objectContaining({ type: 'boxPicked', level: 1 }));
    let highest = 0;
    const toward: InputFrame = { move: { x: 1, z: 0 }, actionPressed: false };
    hold(state, toward, 5, dt, () => {
      checkUnder(state, STACKS);
      highest = Math.max(highest, state.getSnapshot().forklift.forkHeight);
    });
    expect(highest).toBeGreaterThan(0.5);
    expect(state.getSnapshot().hint.dropCell).toEqual({ x: 3, z: 2 });
  });

  it('CollisionWorld: the body always meets the cell, a load and the tines only while the forks are raised', () => {
    const world = CollisionWorld.fromLevel(UNDER, GAME_CONFIG.box.size);
    const cell = cellToWorld({ x: 3, z: 2 }, UNDER.size);
    expect(world.hasCeilings).toBe(true);
    expect([world.underCeiling(cell.x - 0.9, cell.z, 0.3), world.underCeiling(cell.x - 0.7, cell.z, 0.3)]).toEqual([false, true]);
    /** How deep the body, a load and the tines are in the cell's west edge, a touch in, at this fork height. */
    const depths = (raised: boolean) => {
      world.setForksRaised(raised);
      const x = cell.x - 0.5 - 0.29;
      return [
        world.deepestContact(x, cell.z, 0.3, createContact()),
        world.deepestContact(x, cell.z, 0.3, createContact(), true),
        world.tineContact(x, cell.z, 0.3, raised ? 1 : 0, createContact()),
      ].map((d) => d > 0.005);
    };
    expect(depths(false)).toEqual([true, false, false]);
    expect(depths(true)).toEqual([true, true, true]);
  });

  it.each(RATES)('%s: driven at random beside it, picking and dropping, none of its rules ever breaks', { timeout: 60_000 }, (_, dt) => {
    let seed = 7;
    const random = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
    let [under, picked, high] = [0, 0, 0];
    for (const lvl of [UNDER, CROSS, STACKS]) {
      for (let game = 0; game < 6; game++) {
        const state = new GameState(lvl);
        const low = lowCellsOf(lvl);
        for (let leg = 0; leg < 25; leg++) {
          // Off to a random spot near a low cell every few legs, else on as it is.
          const goal = cellToWorld(low[Math.floor(random() * low.length)], lvl.size);
          const spread = 2.4;
          const aim = { x: goal.x + (random() - 0.5) * spread, z: goal.z + (random() - 0.5) * spread };
          const back = random() < 0.25;
          for (let t = 0; t < 1.6; t += dt) {
            const f = state.getSnapshot().forklift;
            const [dx, dz] = [aim.x - f.pos.x, aim.z - f.pos.z];
            const d = Math.max(0.3, Math.hypot(dx, dz));
            const frame: InputFrame = back ? drive(-1, random() - 0.5) : { move: { x: dx / d, z: dz / d }, actionPressed: random() < dt * 0.8 };
            if (random() < dt) frame.forkStep = random() < 0.6 ? 1 : -1;
            picked += state.update(dt, frame).filter((e) => e.type === 'boxPicked').length;
            checkUnder(state, lvl);
            high = Math.max(high, f.forkHeight);
            if (low.some((c) => toCell({ x: f.pos.x + Math.sin(f.heading) * forkReach, z: f.pos.z + Math.cos(f.heading) * forkReach }, c, lvl.size) === 0)) under++;
          }
        }
      }
    }
    // It did go in, lift boxes, and raise the forks.
    expect([under > 100, picked > 10, high > 0.5]).toEqual([true, true, true]);
  });
});
