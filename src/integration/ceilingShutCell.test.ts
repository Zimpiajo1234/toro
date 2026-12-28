import { describe, expect, it } from 'vitest';
import { cellToWorld } from '../core/types';
import { BENCHMARK_ID, getSpecialLevel } from '../data/levels';
import { GameState } from '../logic/GameState';

/**
 * docs/CONVEYOR.md T2, rule 12: in the Benchmark, (7,1) is floor under the ceiling run shut in by the high exit, the first
 * belt, its button's pad and, behind it, (6,0) and (7,0), floor nothing drives to. The forks reach over it from beside the
 * pad, at a corner, but nothing may be set down in any of the three: the solver has no such place.
 */
const level = getSpecialLevel(BENCHMARK_ID)!;
const idle = { move: { x: 0, z: 0 }, actionPressed: false };
const press = { ...idle, actionPressed: true };

/** The light-blue ✚ on the forks, held down. */
function carrying(dt: number): GameState {
  const state = new GameState(level);
  const { forklift } = state.getSnapshot();
  Object.assign(forklift.pos, cellToWorld({ x: 6, z: 4 }, level.size));
  forklift.heading = Math.PI;
  state.update(dt, idle);
  state.update(dt, press);
  for (let t = 0; t < 0.6; t += dt) state.update(dt, idle);
  expect(forklift.carrying).not.toBeNull();
  return state;
}

describe.each([1 / 60, 1 / 20])('a shut cell under the ceiling (dt %f)', (dt) => {
  it('is never offered to a carried box, from anywhere around the pad', () => {
    const pad = cellToWorld({ x: 7, z: 2 }, level.size);
    const state = carrying(dt);
    const { forklift } = state.getSnapshot();
    const offered = new Set<string>();
    for (let ix = -12; ix <= 6; ix++)
      for (let iz = -6; iz <= 12; iz++)
        for (let h = 0; h < 24; h++) {
          forklift.pos.x = pad.x + ix * 0.08;
          forklift.pos.z = pad.z + iz * 0.08;
          forklift.heading = (h / 24) * 2 * Math.PI;
          forklift.speed = 0;
          for (let i = 0; i < 4; i++) state.update(dt, idle);
          const cell = state.getSnapshot().hint.dropCell;
          if (cell) offered.add(`${cell.x},${cell.z}`);
        }
    for (const shut of ['7,1', '7,0', '6,0']) expect(offered).not.toContain(shut);
    expect(offered.size).toBeGreaterThan(0); // the sweep does reach other floor
  });

  it('while the open one, (10,1), takes a box once its own is out', () => {
    const state = new GameState(level);
    const { forklift } = state.getSnapshot();
    Object.assign(forklift.pos, cellToWorld({ x: 10, z: 2 }, level.size));
    forklift.heading = Math.PI;
    state.update(dt, idle);
    state.update(dt, press);
    for (let t = 0; t < 0.6; t += dt) state.update(dt, idle);
    expect(forklift.carrying).not.toBeNull();
    expect(state.getSnapshot().hint.dropCell).toEqual({ x: 10, z: 1 });
  });
});
