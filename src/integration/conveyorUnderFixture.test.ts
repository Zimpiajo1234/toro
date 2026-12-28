/**
 * The fixtures of what goes under a ceiling run (docs/CONVEYOR.md T2), test-only levels that neither the registry nor
 * `npm run levels` reads: src/data/levels/pruebas/cinta-debajo.level (a box and a zone on the floor under it) and
 * cinta-cruce.level (a floor belt crossing under it, its side exit there too). The autopilot (./autopilot.ts) plays them
 * to the end with the real controls at 60 fps and at Game's worst dt (1/20), and every drop the solver allows under a
 * ceiling is one the game takes. Both belts run at once through the crossing, and each button only moves its own.
 */
import { describe, expect, it } from 'vitest';
import { conveyorsOf } from '../core/conveyors';
import { sortableOf } from '../core/sorting';
import { slotFloorY } from '../core/storage';
import { cellToWorld, type GameEvent, type GameSnapshot, type InputFrame, type LevelData } from '../core/types';
import { formatLevel, parseLevel, renderLevel } from '../data/asciiLevel';
import { formatRange, formatTarget } from '../data/difficulty';
import { LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES } from '../data/levels';
import { DEAD_END_STATES, checkLevelTargets } from '../data/levels/metrics';
import { LevelGrid, boxCode, carrySearch, deadEnds, minMoves, occupancyOf, pickupStarts, reachableFrom, lift, stacksOf, validDrop } from '../data/levels/solver';
import { validateLevel } from '../data/validateLevel';
import { GameState } from '../logic/GameState';
import { autopilot } from './autopilot';
import crossText from '../data/levels/pruebas/cinta-cruce.level?raw';
import underText from '../data/levels/pruebas/cinta-debajo.level?raw';

const RATES = [
  ['60 fps', 1 / 60],
  ['20 fps (Game dt clamp)', 1 / 20],
] as const;
const fixture = (text: string, name: string) => {
  const file = `src/data/levels/pruebas/${name}.level`;
  const parsed = parseLevel(text, file);
  return { name, text, file, parsed, level: parsed.level, grid: new LevelGrid(parsed.level) };
};
const UNDER = fixture(underText, 'cinta-debajo');
const CROSS = fixture(crossText, 'cinta-cruce');

/** The autopilot's game, `seen` called after every frame of the logic with what it left. */
function play(level: LevelData, dt: number, opening: Parameters<typeof autopilot>[2], seen: (snap: GameSnapshot) => void) {
  const update = GameState.prototype.update;
  GameState.prototype.update = function (this: GameState, step: number, frame: InputFrame) {
    const events = update.call(this, step, frame);
    seen(this.getSnapshot());
    return events;
  };
  try {
    return autopilot(level, dt, opening);
  } finally {
    GameState.prototype.update = update;
  }
}
const delivered = (events: readonly GameEvent[]) =>
  events.flatMap((e) => (e.type === 'beltDelivered' ? [`${e.conveyorId} ${e.boxId} ${e.slotId} ${e.correct ? 'ok' : 'no'}`] : []));

describe.each([
  [UNDER, 3],
  [CROSS, 4],
] as const)('$name: what goes under a ceiling run', ({ text, file, parsed, level, grid }, moves) => {
  it('is canonical, validates and round-trips; the registry and npm run levels never see it; its «dificultad:» holds', () => {
    expect(formatLevel(text, file)).toBe(text);
    expect(renderLevel(level, parsed)).toBe(text);
    expect(validateLevel(structuredClone(level), level.id)).toStrictEqual(level);
    for (const sources of [LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES]) expect(sources.some((s) => s.file.includes('/pruebas/') || s.level.id === level.id)).toBe(false);
    expect(parsed.notes.join('\n')).toMatch(/conveyorUnderFixture\.test\.ts/);
    const failed = checkLevelTargets(level, parsed.targets).filter((c) => !c.ok);
    expect(failed.map((c) => `${formatTarget(c.target)}: medido ${formatRange(c.range)}`)).toEqual([]);
    expect(minMoves(level)).toMatchObject({ lower: moves, upper: moves });
  });

  it('no dead ends («callejones» = 0) as far as npm run levels looks', { timeout: 60_000 }, () => {
    expect(deadEnds(level, { plan: minMoves(level).plan, maxStates: DEAD_END_STATES })).toMatchObject({ found: 0, unknown: 0 });
  });

  it.each(RATES)('%s: the autopilot finishes it in the fewest moves', (_, dt) => {
    const out = autopilot(level, dt);
    expect([out.note, out.solved, out.moves, out.snapshot.moves]).toEqual(['', true, moves, moves]);
    expect(out.events.some((e) => e.type === 'beltButton')).toBe(false);
  });

  it.each(RATES)('%s: the first moves the solver allows into and out of the cells under it, the game takes', { timeout: 120_000 }, (_, dt) => {
    const stacks = stacksOf(grid, level);
    const occupancy = occupancyOf(grid, stacks);
    const region = reachableFrom(grid, occupancy, grid.index(level.forklift.x, level.forklift.z));
    const played: string[] = [];
    for (const box of level.boxes) {
      const from = grid.index(box.x, box.z);
      const lifted = lift(stacks, from);
      const { drops } = carrySearch(grid, occupancyOf(grid, lifted), lifted, pickupStarts(grid, region, from));
      for (const drop of drops.keys()) {
        if (!grid.low[from] && !grid.low[drop]) continue;
        if (!validDrop(grid, lifted, from, drop, boxCode(sortableOf(box)))) continue;
        // From under it, a few places are enough: its own zones and slots, and the floor right beside.
        if (!grid.low[drop] && !grid.isStorage(drop) && drop % 5 !== 0) continue;
        const out = autopilot(level, dt, [{ from, drop }]);
        const what = `${box.id} ${grid.cellOfPos(from).x},${grid.cellOfPos(from).z} > ${grid.cellOfPos(drop).x},${grid.cellOfPos(drop).z}`;
        expect([out.note, out.solved], what).toEqual(['', true]);
        played.push(what);
      }
    }
    expect(played.length).toBeGreaterThan(2);
  });
});

describe('cinta-cruce: two belts at a crossing', () => {
  const { level, grid } = CROSS;
  const [low, high] = conveyorsOf(level);
  const { size } = level;
  const spot = cellToWorld({ x: 3, z: 1 }, size);

  it('the floor belt runs on under it, each belt with its own button, in the order of their inputs', () => {
    expect(low.cells.map((c) => `${c.x},${c.z} ${c.piece}`)).toEqual(['3,1 suelo']);
    expect(high.cells.map((c) => `${c.x},${c.z} ${c.piece}`)).toEqual(['7,1 rampa', '6,1 rampa', '5,1 techo', '4,1 techo', '3,1 techo', '2,1 techo']);
    expect([low.id, high.id, low.button, high.button]).toEqual(['c1', 'c2', { x: 2, z: 3 }, { x: 9, z: 2 }]);
  });

  it.each(RATES)('%s: a box on each at once, one over the other at the crossing, a box\'s height apart: both arrive', (_, dt) => {
    const state = new GameState(level);
    const snap = state.getSnapshot();
    const boxAt = (id: string) => snap.boxes.find((b) => b.id === id)!;
    const events: GameEvent[] = [];
    const hold = (frame: InputFrame, seconds: number) => {
      for (let i = 0; i < Math.round(seconds / dt); i++) events.push(...state.update(dt, frame));
    };
    const idle: InputFrame = { move: { x: 0, z: 0 }, actionPressed: false };
    const drive = (throttle: number): InputFrame => ({ ...idle, drive: { throttle, steer: 0 } });
    const stand = (x: number, z: number, heading: number) => {
      const p = cellToWorld({ x, z }, size);
      Object.assign(snap.forklift.pos, p);
      snap.forklift.heading = heading;
      snap.forklift.speed = 0;
      hold(idle, 0.2);
    };
    /** Lift the box at (x,4) from the south; carry it to an input's front, forks up, tines in. */
    const bring = (x: number, front: [number, number, number]) => {
      stand(x, 5, Math.PI);
      events.push(...state.update(dt, { ...idle, actionPressed: true }));
      expect(snap.forklift.carrying).not.toBeNull();
      hold(idle, 0.5);
      stand(...front);
      events.push(...state.update(dt, { ...idle, forkStep: 1 }));
      hold(idle, 1.2);
      hold(drive(1), 1);
    };
    // The menta ▲ onto D; then the azul ● onto A as it comes to the crossing.
    bring(5, [9, 1, -Math.PI / 2]);
    events.push(...state.update(dt, { ...idle, actionPressed: true }));
    const [mint, blue] = ['b3', 'b1'].map(boxAt);
    expect(snap.conveyors[1].boxId).toBe('b3');
    hold(drive(-1), 0.3);
    bring(1, [3, 3, Math.PI]);
    events.push(...state.update(dt, { ...idle, actionPressed: true }));
    expect(events).toContainEqual(expect.objectContaining({ type: 'boxDropped', boxId: 'b1', slotId: 'e1:0:1' }));
    let both = 0;
    let closest = Infinity;
    for (let t = 0; t < 12; t += dt) {
      events.push(...state.update(dt, idle));
      if (!snap.conveyors.every((c) => c.running)) continue;
      both++;
      closest = Math.min(closest, Math.max(Math.hypot(mint.pos.x - spot.x, mint.pos.z - spot.z), Math.hypot(blue.pos.x - spot.x, blue.pos.z - spot.z)));
      // The one overhead rides a whole box over the other wherever their squares meet.
      if (Math.abs(mint.pos.x - blue.pos.x) < 0.8 && Math.abs(mint.pos.z - blue.pos.z) < 0.8)
        expect(snap.conveyors[1].ride!.y - slotFloorY(1)).toBeGreaterThan(0.64);
    }
    expect(both).toBeGreaterThan(0);
    expect(closest).toBeLessThan(1);
    expect(delivered(events).sort()).toEqual(['c1 b1 s1:0:1 ok', `c2 b3 ${high.output}:0:2 ok`]);
  });

  it.each(RATES)('%s: a wrong box at the end of each: each button brings back its own, the other belt still meanwhile, and the level still finishes', (_, dt) => {
    const at = (x: number) => grid.index(x, 4);
    const [E, B, G] = [`${low.exits![0].unit}:0:1`, `${low.output}:0:1`, `${high.output}:0:2`].map((id) => grid.positionOfSlot(id));
    const moved: string[] = [];
    let last = [0, 0];
    const out = play(level, dt, [{ from: at(3), drop: E }, { from: at(5), drop: B }, { from: at(1), drop: G }], ({ conveyors }) => {
      const travel = conveyors.map((c) => c.travel);
      const back = conveyors.findIndex((c) => c.running && c.direction < 0);
      if (back >= 0 && !conveyors[1 - back].running && travel[1 - back] !== last[1 - back]) moved.push(conveyors[1 - back].id);
      last = travel;
    });
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(delivered(out.events).slice(0, 3)).toEqual([`c1 b2 ${low.exits![0].unit}:0:1 ok`, `c1 b3 ${low.output}:0:1 no`, `c2 b1 ${high.output}:0:2 no`]);
    const pressed = out.events.flatMap((e) => (e.type === 'beltButton' && e.accepted ? [`${e.conveyorId} ${e.boxId}`] : []));
    const returned = out.events.flatMap((e) => (e.type === 'beltReturned' ? [`${e.conveyorId} ${e.boxId}`] : []));
    expect(pressed.sort()).toEqual(['c1 b3', 'c2 b1']);
    expect(returned.sort()).toEqual(['c1 b3', 'c2 b1']);
    expect(moved).toEqual([]);
  });
});
