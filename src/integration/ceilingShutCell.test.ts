import { describe, expect, it } from 'vitest';
import { cellToWorld } from '../core/types';
import { parseLevel } from '../data/asciiLevel';
import { GameState } from '../logic/GameState';

/**
 * docs/CONVEYOR.md T2, rule 12: here (4,1) is floor under the ceiling run shut in by the high exit, the first belt, its
 * button's pad and, behind it, (3,0) and (4,0), floor nothing drives to (the Benchmark's corner before its belts moved
 * away from the walls). The forks reach over it from beside the pad, at a corner, but nothing may be set down in any of
 * the three: the solver has no such place.
 */
const { level } = parseLevel(`
# 1 · Casilla cerrada
id: casilla-cerrada
limit: 2

  0123456789012
0 ..#..B.......
1 ...G-%Ei//D..
2 ....oA....O..
3 ...h.........
4 .............
5 ...^....j....

h = caja coral ✚
j = caja coral ◆
i = cinta techo + caja menta ●
A D = cinta entrada
B = cinta final: coral ✚
E = cinta techo + cinta salida: coral
G = cinta final: menta ●
/ = cinta rampa
- = cinta techo
% = cinta techo + cinta
o = cinta botón (c1)
O = cinta botón (c2)
`);
const idle = { move: { x: 0, z: 0 }, actionPressed: false };
const press = { ...idle, actionPressed: true };

/** The coral ✚ on the forks, held down. */
function carrying(dt: number): GameState {
  const state = new GameState(level);
  const { forklift } = state.getSnapshot();
  Object.assign(forklift.pos, cellToWorld({ x: 3, z: 4 }, level.size));
  forklift.heading = Math.PI;
  state.update(dt, idle);
  state.update(dt, press);
  for (let t = 0; t < 0.6; t += dt) state.update(dt, idle);
  expect(forklift.carrying).not.toBeNull();
  return state;
}

describe.each([1 / 60, 1 / 20])('a shut cell under the ceiling (dt %f)', (dt) => {
  it('is never offered to a carried box, from anywhere around the pad', () => {
    const pad = cellToWorld({ x: 4, z: 2 }, level.size);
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
    for (const shut of ['4,1', '4,0', '3,0']) expect(offered).not.toContain(shut);
    expect(offered.size).toBeGreaterThan(0); // the sweep does reach other floor
  });

  it('while the open one, (7,1), takes a box once its own is out', () => {
    const state = new GameState(level);
    const { forklift } = state.getSnapshot();
    Object.assign(forklift.pos, cellToWorld({ x: 7, z: 2 }, level.size));
    forklift.heading = Math.PI;
    state.update(dt, idle);
    state.update(dt, press);
    for (let t = 0; t < 0.6; t += dt) state.update(dt, idle);
    expect(forklift.carrying).not.toBeNull();
    expect(state.getSnapshot().hint.dropCell).toEqual({ x: 7, z: 1 });
  });
});
