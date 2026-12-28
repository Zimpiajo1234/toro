/**
 * The ramp and ceiling belt fixture (src/data/levels/pruebas/cinta-techo.level, docs/CONVEYOR.md T1): a test-only level
 * that neither the registry nor `npm run levels` reads. A belt runs north from A (3,6) over one floor cell, a ramp of two
 * and two ceiling cells to B (3,0), at level 2, with its button beside A. The autopilot (./autopilot.ts) plays it to the
 * end with the real controls at 60 fps and at Game's worst dt (1/20): the shortest way, and out of the trap (the wrong
 * box sent up first, brought back down by the button). On the way, the box is drawn on the band all along (LevelView):
 * never in it, never far over it, never jumping.
 */
import { Euler, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../config';
import { beltProfileOf, surfaceHeight } from '../core/beltProfile';
import { conveyorsOf } from '../core/conveyors';
import type { GameEvent, GameSnapshot, InputFrame } from '../core/types';
import { formatLevel, parseLevel, renderLevel } from '../data/asciiLevel';
import { formatRange, formatTarget } from '../data/difficulty';
import { LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES } from '../data/levels';
import { DEAD_END_STATES, checkLevelTargets } from '../data/levels/metrics';
import { LevelGrid, deadEnds, minMoves } from '../data/levels/solver';
import { validateLevel } from '../data/validateLevel';
import { GameState } from '../logic/GameState';
import { rackSlotY } from '../render/dims';
import { LevelView } from '../render/LevelView';
import { defaultTheme } from '../themes/default';
import { autopilot } from './autopilot';
import text from '../data/levels/pruebas/cinta-techo.level?raw';

const FILE = 'src/data/levels/pruebas/cinta-techo.level';
const parsed = parseLevel(text, FILE);
const { level } = parsed;
const grid = new LevelGrid(level);
const B = grid.positionOfSlot('s1:0:2');
const [belt] = conveyorsOf(level);
const RATES = [
  ['60 fps', 1 / 60],
  ['20 fps (Game dt clamp)', 1 / 20],
] as const;
const delivered = (events: readonly GameEvent[]) =>
  events.flatMap((e) => (e.type === 'beltDelivered' ? [`${e.boxId} ${e.slotId}${e.correct ? ' ok' : e.wrongTarget ? ' no' : ''}`] : []));
/** The wrong box (coral ■) sent up first. */
const TRAP = [{ from: grid.index(5, 8), drop: B }];

/** The autopilot's game, `seen` called after every frame of the logic with what it left. */
function play(dt: number, opening: Parameters<typeof autopilot>[2], seen: (snap: GameSnapshot, dt: number) => void) {
  const update = GameState.prototype.update;
  GameState.prototype.update = function (this: GameState, step: number, frame: InputFrame) {
    const events = update.call(this, step, frame);
    seen(this.getSnapshot(), step);
    return events;
  };
  try {
    return autopilot(level, dt, opening);
  } finally {
    GameState.prototype.update = update;
  }
}

describe('the ramp and ceiling fixture (pruebas/cinta-techo.level)', () => {
  it('is canonical (as levels:fmt writes it), validates and round-trips; the registry and npm run levels never see it; its «dificultad:» holds', () => {
    expect(formatLevel(text, FILE)).toBe(text);
    expect(renderLevel(level, parsed)).toBe(text);
    expect(validateLevel(structuredClone(level), level.id)).toStrictEqual(level);
    for (const sources of [LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES]) expect(sources.some((s) => s.file.includes('/pruebas/') || s.level.id === level.id)).toBe(false);
    expect(parsed.notes.join('\n')).toMatch(/conveyorCeilingFixture\.test\.ts/);
    expect(belt.cells.map((c) => `${c.x},${c.z} ${c.piece}@${c.height}`)).toEqual(['3,5 suelo@1', '3,4 rampa@1', '3,3 rampa@1.5', '3,2 techo@2', '3,1 techo@2']);
    const failed = checkLevelTargets(level, parsed.targets).filter((c) => !c.ok);
    expect(failed.map((c) => `${formatTarget(c.target)}: medido ${formatRange(c.range)}`)).toEqual([]);
  });

  it('no dead ends («callejones» = 0) as far as npm run levels looks', { timeout: 60_000 }, () => {
    expect(deadEnds(level, { plan: minMoves(level).plan, maxStates: DEAD_END_STATES })).toMatchObject({ found: 0, unknown: 0 });
  });

  it.each(RATES)('%s: the autopilot finishes it in 2 moves, never pressing the button', (_, dt) => {
    const out = autopilot(level, dt);
    expect([out.note, out.solved, out.moves, out.snapshot.moves]).toEqual(['', true, 2, 2]);
    expect(delivered(out.events)).toEqual(['b1 s1:0:2 ok']);
    expect(out.events.some((e) => e.type === 'beltButton')).toBe(false);
  });

  it.each(RATES)('%s: out of the trap: the wrong box goes up, the button brings it back down to A, and the level still finishes', (_, dt) => {
    const out = autopilot(level, dt, TRAP);
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(delivered(out.events)).toEqual(['b2 s1:0:2 no', 'b1 s1:0:2 ok']);
    expect(out.events.filter((e) => e.type === 'beltButton')).toEqual([{ type: 'beltButton', conveyorId: 'c1', accepted: true, boxId: 'b2', fromSlotId: 's1:0:2' }]);
    expect(out.events.filter((e) => e.type === 'beltReturned')).toHaveLength(1);
    // Picked up again off A, at level 1.
    const back = out.events.findIndex((e) => e.type === 'beltReturned');
    expect(out.events.slice(back).find((e) => e.type === 'boxPicked')).toMatchObject({ boxId: 'b2', fromSlotId: 'e1:0:1', level: 1 });
    expect(out.snapshot.moves).toBe(out.moves);
  });

  it.each(RATES)('%s: drawn on the band all the way, up and back down, through the press too: never in it, never off it, never jumping', (_, dt) => {
    const profile = beltProfileOf(belt.cells)!;
    const YAW = Math.PI / 4;
    const view = new LevelView(new GameState(level).getSnapshot(), defaultTheme, GAME_CONFIG, YAW);
    const half = GAME_CONFIG.box.size / 2;
    const south = new Vector3();
    const angles = new Euler();
    let time = 0;
    const last = new Map<string, { y: number; frame: number }>();
    const heights: number[] = [];
    let frames = 0;
    let riding = 0;
    let steepest = 0;
    play(dt, TRAP, (snap, step) => {
      view.update(snap, step, (time += step), YAW, 0);
      frames++;
      const { boxId, phase, direction } = snap.conveyors[0];
      if (boxId === null) return;
      // Just set down, the box still glides onto A.
      if (phase === 'settling' && direction > 0) return;
      riding++;
      const group = view.root.children.find((c) => c.userData.boxId === boxId)!;
      // Belt-local: north is ahead, A's centre at u = 0.
      const a = 6.5 - level.size.depth / 2;
      angles.setFromQuaternion(group.quaternion, 'YXZ');
      let gap = Infinity;
      for (let k = -20; k <= 20; k++) {
        south.set(0, 0, (k / 20) * half).applyQuaternion(group.quaternion).add(group.position);
        gap = Math.min(gap, south.y - surfaceHeight(profile, a - south.z));
      }
      expect(gap).toBeGreaterThan(-1e-6);
      expect(gap).toBeLessThan(0.004);
      const before = last.get(boxId);
      // At its cruise speed, up the slope at most: no jump, the press included.
      if (before && before.frame === frames - 1) expect(Math.abs(group.position.y - before.y)).toBeLessThan(0.9 * step * Math.sin(profile.slope) * 1.25 + 1e-6);
      last.set(boxId, { y: group.position.y, frame: frames });
      heights.push(group.position.y);
      steepest = Math.max(steepest, Math.abs(snap.conveyors[0].ride!.pitch));
    });
    view.dispose();
    expect(riding * dt).toBeGreaterThan(20); // three rides: up, back, up
    expect(Math.min(...heights)).toBeCloseTo(rackSlotY(1), 6);
    // Level with B at the end; a touch over it only while it rocks over the crest.
    expect(heights.at(-1)).toBeCloseTo(rackSlotY(2), 6);
    expect(Math.max(...heights)).toBeLessThan(rackSlotY(2) + 0.01);
    expect(steepest).toBeCloseTo(profile.slope, 3);
  });
});
