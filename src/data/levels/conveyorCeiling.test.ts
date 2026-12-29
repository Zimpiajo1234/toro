import { describe, expect, it } from 'vitest';
import { conveyorsOf } from '../../core/conveyors';
import { parseLevel } from '../asciiLevel';
import { levelMetrics } from './metrics';
import ceilingText from './pruebas/cinta-techo.level?raw';
import floorText from './pruebas/cinta.level?raw';
import { levelsReport } from './report';
import { LevelGrid, minMoves, stacksOf, validDrop } from './solver';

/*
 * A belt with a ramp and a ceiling run in the level tools (docs/CONVEYOR.md T1): to the search it is any other belt (a
 * box set down on the input lands at the end exit), only that its exit stands at level 2 and its cells are full
 * obstacles; the metrics and the report name its pieces.
 */

const FILE = 'src/data/levels/pruebas/cinta-techo.level';
const source = (text: string, file: string) => {
  const parsed = parseLevel(text, file);
  return { file, text, format: 'level' as const, ...parsed };
};
const CEILING = source(ceilingText, FILE);
const grid = new LevelGrid(CEILING.level);

describe('a belt with a ramp and a ceiling run in the level tools', () => {
  it('its end exit is a slot at level 2 only its input feeds; its cells and that exit, full obstacles to the forklift; a box only goes under its ceiling (T2)', () => {
    const [input, exit] = ['e1:0:1', 's1:0:2'].map((id) => grid.positionOfSlot(id));
    expect([grid.feeds[input], grid.fedBy[exit]]).toEqual([[exit], input]);
    const { cells } = conveyorsOf(CEILING.level)[0];
    const none = stacksOf(grid, CEILING.level);
    for (const { x, z, piece } of [...cells, { x: 3, z: 0, piece: 'final' }]) {
      const under = piece === 'techo';
      expect([grid.solid[grid.index(x, z)], grid.low[grid.index(x, z)]], `${x},${z}`).toEqual([1, under ? 1 : 0]);
      expect(validDrop(grid, none, grid.index(1, 8), grid.index(x, z), 'x'), `${x},${z}`).toBe(under);
    }
  });

  it('the shortest plan sends the azul ● through it in one move', () => {
    const { plan, lower, upper } = minMoves(CEILING.level);
    expect([lower, upper]).toEqual([2, 2]);
    expect(plan!.map((m) => m.drop)).toContain(grid.positionOfSlot('s1:0:2'));
  });

  it('metrics and report name its pieces; a floor belt\'s stay as they were', () => {
    expect(levelMetrics(CEILING.level).belts).toEqual({ belts: 1, cells: 5, floor: 1, ramp: 2, ceiling: 2, exits: 1, cued: 1, buttons: 1 });
    expect(levelsReport([CEILING], [], { deadEndStates: 5 })).toContain('cinta 1 (5 casillas (1 de suelo, 2 de rampa, 2 de techo); 1 salida final con pista; 1 botón)');
    const floor = levelMetrics(parseLevel(floorText, 'x.level').level).belts;
    expect(floor).not.toHaveProperty('ramp');
    expect(floor).not.toHaveProperty('ceiling');
  });
});
