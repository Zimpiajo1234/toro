import { describe, expect, it } from 'vitest';
import { COLOR_IDS, SYMBOL_IDS } from '../../core/types';
import { parseLevel } from '../asciiLevel';
import { levelMetrics } from './metrics';
import exitsText from './pruebas/cinta-salidas.level?raw';
import { levelsReport } from './report';
import {
  LevelGrid,
  applyMove,
  boxCode,
  canLift,
  carrySearch,
  deadEnds,
  lift,
  lockedAt,
  minMoves,
  minMovesFrom,
  misplacedCount,
  movedStacks,
  movesLowerBounds,
  occupancyOf,
  pickupStarts,
  reachableFrom,
  replayMoves,
  routeOf,
  stacksOf,
  validDrop,
  writeArrivals,
  type Move,
  type Stacks,
} from './solver';

/*
 * A belt's side exits in the level tools (docs/CONVEYOR.md H3): a box set down on the input lands in the exit the route
 * rule gives it for the exits full at that moment (the first free side exit whose cue fits it, in belt order, else the
 * end exit; none: it stays on the input), and the button only brings back the last wrong box that arrived, so the order
 * they arrived in joins the state while there are two or more. The bounds stay admissible and consistent: checked on
 * every state a small level can reach.
 */

const FILE = 'src/data/levels/pruebas/cinta-salidas.level';
const EXITS = parseLevel(exitsText, FILE).level;
const level = (text: string) => parseLevel(`${text.trim()}\n`, 'prueba.level').level;

/**
 * The fixture's belt in a few cells: every state can be searched. A wrong box for each side exit that fits no other
 * (menta ■ in E, azul ▲ in G), so they may arrive in either order, and B, «libre», takes the rest.
 */
const TIGHT = level(`
# 1 · Salidas en poco sitio
id: salidas-poco-sitio
limit: 1

  01234
0 ppBpp
1 pG~pp
2 pp~Ep
3 ppAop
4 a..^2
5 bdc.1

1 = zona ▲          2 = zona menta
a = caja azul ●     b = caja azul ▲    c = caja menta ■    d = caja coral ■
A = cinta entrada   B = cinta final: libre   E = cinta salida: ■   G = cinta salida: azul   ~ = cinta   o = cinta botón
`);

const code = (color: (typeof COLOR_IDS)[number], symbol: (typeof SYMBOL_IDS)[number]) => boxCode({ color, symbol });
const AZUL_O = code('blue', 'circle');
const AZUL_C = code('blue', 'square');
const MENTA_C = code('mint', 'square');
const CORAL_T = code('coral', 'triangle');

describe('grid model with side exits (H3)', () => {
  const grid = new LevelGrid(EXITS);
  const [input, end, first, second] = ['e1:0:1', 's1:0:1', 's2:0:1', 's3:0:1'].map((id) => grid.positionOfSlot(id));
  const cell = (x: number, z: number) => grid.index(x, z);
  const start = stacksOf(grid, EXITS);
  const [azulO, mentaC, coral, azulC] = [cell(1, 6), cell(3, 6), cell(5, 6), cell(7, 6)];
  const walk = (...moves: [from: number, drop: number][]) => moves.reduce((stacks, [from, drop]) => movedStacks(grid, stacks, from, drop), start);

  it('one input feeds every exit, side ones in belt order and the end one last; all worked from the input, all with the button', () => {
    expect(grid.feeds[input]).toEqual([first, second, end]);
    for (const exit of [first, second, end]) {
      expect(grid.fedBy[exit]).toBe(input);
      expect([grid.front[exit], grid.inward[exit]]).toEqual([grid.front[input], grid.inward[input]]);
      expect(grid.pressFrom[exit]).toEqual([cell(4, 3)]);
      expect(grid.levelAt(exit)).toBe(1);
    }
    // One entry more, after the positions: the belt's arrivals.
    expect(grid.entryCount).toBe(grid.posCount + 1);
    expect(start).toHaveLength(grid.entryCount);
    expect([grid.solid[cell(4, 2)], grid.solid[cell(2, 1)]]).toEqual([1, 1]);
  });

  it('the route: the first free side exit whose cue fits, a full one skipped, else the end exit, else none (it stays on the input)', () => {
    expect([MENTA_C, AZUL_C, AZUL_O, CORAL_T].map((box) => routeOf(grid, start, input, box))).toEqual([first, first, second, end]);
    // E full: azul ■ goes on to G; both full, to B; B full too, nowhere, while azul ● still fits a free G.
    const one = walk([mentaC, first]);
    expect(routeOf(grid, one, input, AZUL_C)).toBe(second);
    const two = movedStacks(grid, one, azulC, second);
    expect(routeOf(grid, two, input, AZUL_O)).toBe(end);
    const three = movedStacks(grid, two, azulO, end);
    expect(routeOf(grid, three, input, CORAL_T)).toBe(input);
    const endFull = walk([coral, end]);
    expect(routeOf(grid, endFull, input, AZUL_O)).toBe(second);
    expect(routeOf(grid, movedStacks(grid, endFull, azulO, second), input, AZUL_O)).toBe(input);
  });

  it('validDrop: only the routed exit takes the box; the input keeps it only without a route', () => {
    const lifted = lift(start, azulC);
    expect([first, second, end, input].map((drop) => validDrop(grid, lifted, azulC, drop, AZUL_C))).toEqual([true, false, false, false]);
    const full = lift(walk([mentaC, first], [azulC, second], [azulO, end]), coral);
    expect([first, second, end, input].map((drop) => validDrop(grid, full, coral, drop, CORAL_T))).toEqual([false, false, false, true]);
    // Without a button, only a box that ends at its destined exit rides (decision I).
    const bare = structuredClone(EXITS);
    delete bare.conveyors![0].button;
    const plain = new LevelGrid(bare);
    expect(plain.entryCount).toBe(plain.posCount);
    const s = stacksOf(plain, bare);
    expect(validDrop(plain, lift(s, azulC), azulC, first, AZUL_C)).toBe(true);
    expect([first, second, end, input].map((drop) => validDrop(plain, lift(s, mentaC), mentaC, drop, MENTA_C))).toEqual([false, false, false, false]);
  });

  it('the arrivals: empty under two returnable boxes, then oldest first; only the last one can be lifted, and a locked box never counts', () => {
    const at = grid.posCount;
    const one = walk([mentaC, first]);
    expect(one[at]).toBe('');
    expect(canLift(grid, one, first)).toBe(true);
    const two = movedStacks(grid, one, azulC, second);
    expect(two[at]).toHaveLength(2);
    expect([first, second].map((pos) => canLift(grid, two, pos))).toEqual([false, true]);
    const three = movedStacks(grid, two, azulO, end);
    expect(three[at]).toHaveLength(3);
    expect([first, second, end].map((pos) => canLift(grid, three, pos))).toEqual([false, false, true]);
    // Back one by one, the last first.
    const backTwo = movedStacks(grid, three, end, azulO);
    expect(backTwo).toEqual(two);
    expect(movedStacks(grid, backTwo, second, azulC)).toEqual(one);
    // Other order, other state, the same boxes in the same places only when they arrived alike.
    const other = [...two];
    other[at] = '';
    writeArrivals(grid, other, [second, first]);
    expect(other).not.toEqual(two);
    expect([first, second].map((pos) => canLift(grid, other, pos))).toEqual([true, false]);
    // The destined box locks: no arrival.
    const locked = walk([azulC, first], [azulO, second]);
    expect([lockedAt(grid, locked, first), lockedAt(grid, locked, second), locked[at]]).toEqual([true, true, '']);
  });

  it('4 moves, none wrong; from the traps, the last box back first; no dead ends', () => {
    const result = minMoves(EXITS);
    expect(result).toMatchObject({ lower: 4, upper: 4, exact: true });
    expect(replayMoves(EXITS, result.plan!)).toBe(true);
    expect(deadEnds(EXITS, { maxStates: 40 })).toMatchObject({ found: 0, unknown: 0 });
    let state: { stacks: Stacks; forklift: number } | null = { stacks: start, forklift: cell(6, 6) };
    for (const move of [
      { from: mentaC, drop: first },
      { from: azulC, drop: second },
    ])
      state = applyMove(grid, state!.stacks, state!.forklift, move);
    expect(applyMove(grid, state!.stacks, state!.forklift, { from: first, drop: cell(1, 5) })).toBeNull();
    const rest = minMovesFrom(grid, state!.stacks, state!.forklift, 4);
    // Azul ■ out of G first (parked: E is still taken), then menta ■ home, azul ■ to E, azul ● to G, coral ▲ to B.
    expect(rest).toMatchObject({ exact: true, lower: 5 });
    expect(rest.plan!.map((m) => m.from).filter((pos) => pos === first || pos === second)).toEqual([second, first]);
  });
});

describe('the exact search with the arrival order, on every state a small level can reach', () => {
  const grid = new LevelGrid(TIGHT);
  const total = TIGHT.boxes.length;
  const [input, ...exits] = ['e1:0:1', 's2:0:1', 's3:0:1', 's1:0:1'].map((id) => grid.positionOfSlot(id));
  const keyOf = (stacks: Stacks, region: Uint8Array) => `${stacks.join('|')}#${region.indexOf(1)}`;
  const start = stacksOf(grid, TIGHT);
  const startCell = grid.index(TIGHT.forklift.x, TIGHT.forklift.z);
  interface Node {
    stacks: Stacks;
    forklift: number;
    region: Uint8Array;
    to: { node: number; move: Move }[];
    /** The exits holding a box that may come back, oldest arrival first: kept apart from the solver's own entry. */
    order: string;
  }
  const nodes: Node[] = [{ stacks: start, forklift: startCell, region: reachableFrom(grid, occupancyOf(grid, start), startCell), to: [], order: '' }];
  const index = new Map([[keyOf(start, nodes[0].region), 0]]);
  const problems: string[] = [];
  let viaButton = 0;
  let ordered = 0;
  for (let n = 0; n < nodes.length; n++) {
    const s = nodes[n];
    const occupancy = occupancyOf(grid, s.stacks);
    if (s.order.length > 1) ordered++;
    for (let from = 0; from < grid.posCount; from++) {
      if (!canLift(grid, s.stacks, from)) continue;
      const lifted = lift(s.stacks, from);
      const box = s.stacks[from].slice(-1);
      const fromExit = exits.indexOf(from);
      if (fromExit >= 0) {
        viaButton++;
        if (s.order.at(-1) !== String(fromExit)) problems.push(`state ${n}: ${from} came back before ${s.order}`);
        // Set down on the input again it would ride to the same exit: a move that changes nothing, left out.
        if (routeOf(grid, lifted, input, box) !== from) problems.push(`state ${n}: ${from} would ride elsewhere`);
      }
      if (from < grid.cellCount) occupancy[from] = lifted[from].length > 0 ? 0 : -1;
      for (const [drop, cells] of carrySearch(grid, occupancy, lifted, pickupStarts(grid, s.region, from)).drops) {
        if (!validDrop(grid, lifted, from, drop, box)) continue;
        const after = movedStacks(grid, s.stacks, from, drop);
        let order = fromExit >= 0 ? s.order.slice(0, -1) : s.order;
        if (exits.includes(drop) && !lockedAt(grid, after, drop)) order += exits.indexOf(drop);
        const occ = occupancyOf(grid, after);
        for (const cell of new Set(cells)) {
          const region = reachableFrom(grid, occ, cell);
          const key = keyOf(after, region);
          let m = index.get(key);
          if (m === undefined) {
            m = nodes.length;
            index.set(key, m);
            nodes.push({ stacks: after, forklift: cell, region, to: [], order });
          } else if (nodes[m].order !== order) problems.push(`state ${m}: ${nodes[m].order} and ${order} share a key`);
          s.to.push({ node: m, move: { from, drop, after: cell } });
        }
      }
      if (from < grid.cellCount) occupancy[from] = s.stacks[from].length > 0 ? 0 : -1;
    }
  }
  // The true fewest moves left from each state: breadth first back from the finished ones.
  const left = new Array<number>(nodes.length).fill(Infinity);
  const back: number[][] = nodes.map(() => []);
  nodes.forEach((s, n) => s.to.forEach(({ node }) => back[node].push(n)));
  const queue = nodes.flatMap((s, n) => (misplacedCount(grid, s.stacks, total) === 0 ? [n] : []));
  for (const n of queue) left[n] = 0;
  for (let q = 0; q < queue.length; q++) for (const p of back[queue[q]]) if (left[p] === Infinity) (left[p] = left[queue[q]] + 1), queue.push(p);

  it('the states tell the arrival orders apart, only the last box comes back, and a box sent down again rides to the same exit', () => {
    expect(nodes.length).toBeGreaterThan(1000);
    expect(viaButton).toBeGreaterThan(100);
    expect(ordered).toBeGreaterThan(100);
    // Menta ■ in E and azul ▲ in G, one before the other or the other way round; and three at once.
    const orders = new Set(nodes.map((s) => s.order));
    expect([...orders]).toEqual(expect.arrayContaining(['01', '10', '012', '102']));
    expect(problems.slice(0, 5)).toEqual([]);
  });

  it('the bound never overshoots, no move lowers it by more than one, and every state can still be finished', () => {
    const h = movesLowerBounds(grid, start, total);
    const bounds = nodes.map((s) => h(s.stacks));
    const bad: string[] = [];
    nodes.forEach((s, n) => {
      if (bounds[n] > left[n]) bad.push(`state ${n}: bound ${bounds[n]} over ${left[n]}`);
      for (const { node } of s.to) if (bounds[n] - bounds[node] > 1) bad.push(`state ${n} → ${node}: ${bounds[n]} → ${bounds[node]}`);
    });
    expect(bad.slice(0, 5)).toEqual([]);
    expect(left.filter((moves) => moves === Infinity)).toEqual([]);
    expect(deadEnds(TIGHT, { maxStates: 60 })).toMatchObject({ found: 0, unknown: 0 });
  });

  it('the exact search finds those very numbers, from the start and from states with an order to undo', () => {
    expect(minMoves(TIGHT)).toMatchObject({ exact: true, lower: left[0], upper: left[0] });
    const some = nodes.map((_, n) => n).filter((n) => nodes[n].order.length > 1 || n % 97 === 0);
    for (const n of some.filter((_, i) => i % Math.ceil(some.length / 60) === 0)) {
      const { stacks, forklift } = nodes[n];
      const found = minMovesFrom(grid, stacks, forklift, total);
      expect([n, found.exact, found.lower]).toEqual([n, true, left[n]]);
      // Its plan can be played: the arrivals it kept in its layouts are the real ones.
      let at: { stacks: Stacks; forklift: number } | null = { stacks, forklift };
      for (const move of found.plan!) at = at && applyMove(grid, at.stacks, at.forklift, move);
      expect(at && misplacedCount(grid, at.stacks, total)).toBe(0);
    }
  });
});

describe('metrics and report with side exits', () => {
  it('counted apart from the end exits; the report names each exit by its letter', () => {
    expect(levelMetrics(EXITS, { skipMoves: true }).belts).toEqual({ belts: 1, cells: 2, floor: 2, exits: 1, cued: 1, buttons: 1, sides: 2 });
    const report = levelsReport([{ file: FILE, format: 'level', level: EXITS, text: exitsText, targets: [], notes: [] }], ['cinta-salidas-prueba']);
    expect(report).toContain('1 (2 casillas de suelo; 1 salida final con pista; 2 salidas laterales; 1 botón)');
    expect(report).toMatch(/caja azul ■ \(7,6\) → cinta A \(3,3\) → salida E \(4,2\)\n/);
    expect(report).toMatch(/caja azul ● \(1,6\) → cinta A \(3,3\) → salida G \(2,1\)\n/);
    expect(report).toMatch(/caja coral ▲ \(5,6\) → cinta A \(3,3\) → final B \(3,0\)\n/);
  });
});
