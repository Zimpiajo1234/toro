/**
 * The high side exit fixture (src/data/levels/pruebas/cinta-salida-alta.level, docs/CONVEYOR.md T3): a test-only level
 * that neither the registry nor `npm run levels` reads. One belt climbs north from A (3,7) to B (3,1), «azul ●», with a
 * side exit off its floor cell, E (2,6) «■», and one off its first ceiling cell, G (4,3) «azul»: the azul ● fits G too,
 * so the azul ▲ goes first. The solver, the game and the autopilot (./autopilot.ts), with the real controls at 60 fps and
 * at Game's worst dt (1/20), agree on the shortest way, on the way out of the trap (the button brings the boxes back from
 * up there, the last that arrived first) and on where every box goes from every order. No box that rides it ever clips
 * the rods, the rails or the skirtings.
 */
import { Matrix4, Mesh, Vector3, type BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../config';
import { beltExitIdsOf, conveyorsOf } from '../core/conveyors';
import type { GameEvent, GameSnapshot, InputFrame } from '../core/types';
import { formatLevel, parseLevel, renderLevel } from '../data/asciiLevel';
import { formatRange, formatTarget } from '../data/difficulty';
import { LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES } from '../data/levels';
import { DEAD_END_STATES, checkLevelTargets } from '../data/levels/metrics';
import { LevelGrid, deadEnds, minMoves, movedStacks, routeOf, stacksOf } from '../data/levels/solver';
import { validateLevel } from '../data/validateLevel';
import { GameState } from '../logic/GameState';
import { boxDims } from '../render/dims';
import { LevelView } from '../render/LevelView';
import { defaultTheme } from '../themes/default';
import { autopilot } from './autopilot';
import text from '../data/levels/pruebas/cinta-salida-alta.level?raw';

const FILE = 'src/data/levels/pruebas/cinta-salida-alta.level';
const parsed = parseLevel(text, FILE);
const { level } = parsed;
const grid = new LevelGrid(level);
const [G, B] = ['s3:0:2', 's1:0:2'].map((id) => grid.positionOfSlot(id));
const at = (id: string) => {
  const b = level.boxes.find((x) => x.id === id)!;
  return grid.index(b.x, b.z);
};
const RATES = [
  ['60 fps', 1 / 60],
  ['20 fps (Game dt clamp)', 1 / 20],
] as const;
const delivered = (events: readonly GameEvent[]) =>
  events.flatMap((e) => (e.type === 'beltDelivered' ? [`${e.boxId} ${e.slotId}${e.correct ? ' ok' : e.wrongTarget ? ' no' : ''}`] : []));

/** The autopilot, with every frame of the game it plays seen by `each`. */
function watched(dt: number, opening: Parameters<typeof autopilot>[2], each: (snap: GameSnapshot) => void) {
  const update = GameState.prototype.update;
  GameState.prototype.update = function (this: GameState, step: number, frame: InputFrame) {
    const events = update.call(this, step, frame);
    each(this.getSnapshot());
    return events;
  };
  try {
    return autopilot(level, dt, opening);
  } finally {
    GameState.prototype.update = update;
  }
}

describe('the high side exit fixture (pruebas/cinta-salida-alta.level)', () => {
  it('is canonical, validates and round-trips; the registry and npm run levels never see it; its «dificultad:» holds', () => {
    expect(formatLevel(text, FILE)).toBe(text);
    expect(renderLevel(level, parsed)).toBe(text);
    expect(validateLevel(structuredClone(level), level.id)).toStrictEqual(level);
    for (const sources of [LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES]) expect(sources.some((s) => s.file.includes('/pruebas/') || s.level.id === level.id)).toBe(false);
    expect(parsed.notes.join('\n')).toMatch(/conveyorHighExitFixture\.test\.ts/);
    expect(conveyorsOf(level)[0].exits).toEqual([
      { unit: 's2', cell: 0 },
      { unit: 's3', cell: 3 },
    ]);
    expect(beltExitIdsOf(conveyorsOf(level)[0])).toEqual(['s2', 's3', 's1']);
    expect(level.storage!.map((u) => [u.id, u.baseLevel])).toEqual([['e1', 1], ['s1', 2], ['s2', 1], ['s3', 2]]);
    const failed = checkLevelTargets(level, parsed.targets).filter((c) => !c.ok);
    expect(failed.map((c) => `${formatTarget(c.target)}: medido ${formatRange(c.range)}`)).toEqual([]);
  });

  it('no dead ends («callejones» = 0) as far as npm run levels looks', { timeout: 60_000 }, () => {
    expect(deadEnds(level, { plan: minMoves(level).plan, maxStates: DEAD_END_STATES })).toMatchObject({ found: 0, unknown: 0 });
  });

  it.each(RATES)('%s: in order, the autopilot takes the fewest moves, a box to each exit, never pressing the button', (_, dt) => {
    const out = autopilot(level, dt);
    expect([out.note, out.solved, out.moves, out.snapshot.moves]).toEqual(['', true, 4, 4]);
    expect(minMoves(level)).toMatchObject({ lower: 4, upper: 4, exact: true });
    expect(delivered(out.events).sort()).toEqual(['b1 s1:0:2 ok', 'b2 s3:0:2 ok', 'b3 s2:0:1 ok']);
    // The azul ▲ before the azul ●.
    const order = delivered(out.events).map((d) => d.slice(0, 2));
    expect(order.indexOf('b2')).toBeLessThan(order.indexOf('b1'));
    expect(out.events.flatMap((e) => (e.type === 'beltDiverted' ? [e.slotId] : [])).sort()).toEqual(['s2:0:1', 's3:0:2']);
    expect(out.events.some((e) => e.type === 'beltButton')).toBe(false);
  });

  it.each(RATES)('%s: out of the trap: the azul ● turns off up there, the azul ▲ goes on to B; the button brings both back, the last first', (_, dt) => {
    const out = autopilot(level, dt, [
      { from: at('b1'), drop: G },
      { from: at('b2'), drop: B },
    ]);
    expect([out.note, out.solved, out.moves]).toEqual(['', true, 8]);
    expect(delivered(out.events).slice(0, 2)).toEqual(['b1 s3:0:2 no', 'b2 s1:0:2 no']);
    const back = out.events.flatMap((e) => (e.type === 'beltButton' && e.accepted ? [`${e.boxId} ${e.fromSlotId}`] : []));
    expect(back).toEqual(['b2 s1:0:2', 'b1 s3:0:2']);
    expect(out.events.flatMap((e) => (e.type === 'beltReturned' ? [`${e.boxId} ${e.slotId}`] : []))).toEqual(['b2 e1:0:1', 'b1 e1:0:1']);
    expect(out.snapshot.boxes.every((b) => b.correct && b.locked)).toBe(true);
    expect(out.snapshot.moves).toBe(out.moves);
  });

  it('every box goes where the solver says, in the game too: the first one sent, or once the azul ▲ is in G', () => {
    const input = grid.positionOfSlot('e1:0:1');
    const slotOf = new Map([[G, 's3:0:2'], [B, 's1:0:2'], [grid.positionOfSlot('s2:0:1'), 's2:0:1']]);
    const start = stacksOf(grid, level);
    // The azul ones stand at both sides of the way to A: no other box gets there before one of them is gone.
    const first: Parameters<typeof autopilot>[2] = [{ from: at('b2'), drop: G }];
    const cases = [
      { id: 'b1', opening: [], slot: 's3:0:2' },
      { id: 'b2', opening: [], slot: 's3:0:2' },
      { id: 'b1', opening: first, slot: 's1:0:2' },
      { id: 'b3', opening: first, slot: 's2:0:1' },
      { id: 'b4', opening: first, slot: 's2:0:1' },
    ];
    for (const { id, opening, slot } of cases) {
      const pos = at(id);
      const stacks = opening.reduce((now, move) => movedStacks(grid, now, move.from, move.drop), start);
      const exit = routeOf(grid, stacks, input, stacks[pos]);
      expect(slotOf.get(exit), id).toBe(slot);
      const sent = delivered(autopilot(level, 1 / 20, [...opening, { from: pos, drop: exit }]).events)[opening.length];
      expect(sent.split(' ').slice(0, 2), `${id} after ${opening.length}`).toEqual([id, slot]);
    }
  });

  it.each(RATES)('%s: no box riding it, there or back, ever clips a rod, a rail or a skirting', { timeout: 60_000 }, (_, dt) => {
    const state = new GameState(level);
    const view = new LevelView(state.getSnapshot(), defaultTheme, GAME_CONFIG, Math.PI / 4);
    view.root.updateMatrixWorld(true);
    /** Points a few hundredths apart on everything over the surface: the rods, the rails, the skirtings, the guards. */
    const points: { at: Vector3; tag: string }[] = [];
    view.root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const tag = ['beltRods', 'beltBand', 'beltSkirting', 'beltGuards'].find((t) => o.userData[t] !== undefined);
      if (!tag) return;
      const geometry = o.geometry as BufferGeometry;
      const pos = (geometry.index ? geometry.toNonIndexed() : geometry).getAttribute('position');
      for (let i = 0; i < pos.count; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(pos, i + k).applyMatrix4(o.matrixWorld));
        const n = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / 0.05));
        for (let u = 0; u <= n; u++)
          for (let v = 0; v <= n - u; v++) points.push({ at: a.clone().multiplyScalar((n - u - v) / n).addScaledVector(b, u / n).addScaledVector(c, v / n), tag });
      }
    });
    expect(new Set(points.map((x) => x.tag)).size).toBe(4);
    view.dispose();
    const { size, height, bevel } = boxDims(GAME_CONFIG);
    const half = size / 2 - 0.002;
    const inverse = new Matrix4();
    const p = new Vector3();
    let rides = 0;
    let highTurns = 0;
    watched(dt, [{ from: at('b1'), drop: G }, { from: at('b2'), drop: B }], (snap) => {
      const c = snap.conveyors[0];
      if (!c.running || c.boxId === null || !c.ride) return;
      rides++;
      const box = snap.boxes.find((b) => b.id === c.boxId)!;
      const { y, pitch, dx, dz } = c.ride;
      if (c.exitSlotId === 's3:0:2' && Math.abs(box.pos.x - (3.5 - level.size.width / 2)) > 0.02) highTurns++;
      // The belt runs north: its pitch turns the box about the x axis, its north side up.
      expect([dx, dz]).toEqual([0, -1]);
      inverse.makeRotationX(pitch).setPosition(box.pos.x, y, box.pos.z).invert();
      for (const { at: q, tag } of points) {
        if (Math.abs(q.x - box.pos.x) > 0.7 || Math.abs(q.z - box.pos.z) > 0.7) continue;
        p.copy(q).applyMatrix4(inverse);
        if (p.y < 0.004 || p.y > height) continue;
        // Its rounded base is narrower the lower down; its upright edges are as round.
        const reach = half - (p.y < bevel ? bevel - Math.sqrt(bevel ** 2 - (bevel - p.y) ** 2) : 0);
        const core = half - bevel;
        const [ox, oz] = [Math.max(0, Math.abs(p.x) - core), Math.max(0, Math.abs(p.z) - core)];
        if (Math.hypot(ox, oz) < reach - core)
          expect.fail(`${tag} inside ${box.id} at ${box.pos.x.toFixed(3)},${y.toFixed(3)},${box.pos.z.toFixed(3)}: ${p.toArray().map((v) => v.toFixed(3)).join()}`);
      }
    });
    expect(rides).toBeGreaterThan(100);
    expect(highTurns).toBeGreaterThan(10);
  });
});
