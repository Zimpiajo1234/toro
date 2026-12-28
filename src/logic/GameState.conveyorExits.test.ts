import { describe, expect, it } from 'vitest';
import { angleDelta } from '../core/math';
import type { BoxState, GameEvent, GameSnapshot, InputFrame } from '../core/types';
import { parseLevel } from '../data/asciiLevel';
import { CONVEYOR, ConveyorSystem, type ConveyorHost } from './conveyor';
import { GameState } from './GameState';
import { LevelGrid } from './grid';
import { objectivesLeft } from './objectives';
import { IDLE, press, run, types } from './testUtils';

/*
 * A belt's side exits (docs/CONVEYOR.md H3). A box set down on the input goes to the first free side exit whose cue fits
 * it, in belt order, or else to the end exit; with no route it stays on the input, pickable, with the soft buzz. The
 * route is settled at the drop. It turns off the belt round a quarter circle, the surface easing to rest as it goes, one
 * `beltDiverted` as it starts; on arrival it behaves as at the end exit (its destined box locks and may complete the
 * level, any other buzzes and may come back). The button brings back the last wrong box that arrived at any exit, along
 * its own route mirrored. Deterministic at 60 and 20 fps.
 */

const level = (text: string) => parseLevel(`${text.trim()}\n`, 'prueba.level').level;
const input = (throttle = 0, steer = 0, forkStep: -1 | 0 | 1 = 0): InputFrame => ({ move: { x: 0, z: 0 }, drive: { throttle, steer }, actionPressed: false, forkStep });

/** The belt of the side exits' fixture on an open floor: E (4,2) «■» first, G (2,1) «azul» next, B (3,0) «coral» last. */
const EXITS = level(`
# 1 · Salidas laterales
id: salidas-laterales
limit: 1

  01234567
0 ...B....
1 ..G~....
2 ...~E...
3 ...Ao...
4 ........
5 1.....^.
6 .a.b.c.d
7 ........

1 = zona menta
a = caja azul ●     b = caja menta ■    c = caja coral ▲    d = caja azul ■
A = cinta entrada   B = cinta final: coral   E = cinta salida: ■   G = cinta salida: azul   ~ = cinta   o = cinta botón
`);
/** Each box's column on row 6. */
const AT = { azulO: 1, mentaC: 3, coral: 5, azulC: 7 } as const;

/** World centre of map cell (x, z) of an 8 × 8 level. */
const centre = (x: number, z: number) => ({ x: x + 0.5 - 4, z: z + 0.5 - 4 });

function face(state: GameState, dx: number, dz: number, dt: number): void {
  const heading = Math.atan2(dx, dz);
  for (let t = 0; t < 5 && Math.abs(angleDelta(state.getSnapshot().forklift.heading, heading)) > 0.005; t += dt)
    state.update(dt, { move: { x: dx * 0.08, z: dz * 0.08 }, actionPressed: false });
  run(state, 0.5, IDLE, dt);
}

function goTo(state: GameState, x: number, z: number, dt: number): void {
  const p = centre(x, z);
  for (let t = 0; t < 12; t += dt) {
    const f = state.getSnapshot().forklift.pos;
    const dx = p.x - f.x;
    const dz = p.z - f.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.04) break;
    const mag = Math.max(0.12, Math.min(1, dist / 0.9));
    state.update(dt, { move: { x: (dx / dist) * mag, z: (dz / dist) * mag }, actionPressed: false });
  }
  run(state, 0.6, IDLE, dt);
}

function forkTo(state: GameState, step: -1 | 1, dt: number): void {
  state.update(dt, input(0, 0, step));
  run(state, 1.5, IDLE, dt);
}

/** Carried box set down on A from behind its front cell: F, in, the action; then back out and the forks down. */
function dropOnA(state: GameState, dt: number): GameEvent[] {
  goTo(state, 3, 5, dt);
  face(state, 0, -1, dt);
  forkTo(state, 1, dt);
  run(state, 2, input(1), dt);
  return [...press(state, dt)];
}

function backOut(state: GameState, dt: number): GameEvent[] {
  const events = [...run(state, 1.6, input(-1), dt)];
  forkTo(state, -1, dt);
  return events;
}

/** The box on column `x` of row 6 picked from the row above and set down on A: the drop's events. */
function send(state: GameState, x: number, dt: number): GameEvent[] {
  goTo(state, x, 5, dt);
  face(state, 0, 1, dt);
  press(state, dt);
  expect(state.getSnapshot().forklift.carrying).not.toBeNull();
  return dropOnA(state, dt);
}

/** Every event until the belt is at rest, `sample` read each frame meanwhile. */
function untilIdle(state: GameState, dt: number, sample: (events: GameEvent[]) => void = () => {}): GameEvent[] {
  const all: GameEvent[] = [];
  for (let t = 0; t < 12 && state.getSnapshot().conveyors[0].phase !== 'idle'; t += dt) {
    const events = state.update(dt, IDLE);
    all.push(...events);
    sample(events);
  }
  return all;
}

const boxOf = (snap: GameSnapshot, id: string) => snap.boxes.find((b) => b.id === id)!;
const delivered = (events: readonly GameEvent[]) => events.find((e) => e.type === 'beltDelivered');
/** Onto the pad from the south, the action, and the belt's run back waited out. */
function callBack(state: GameState, dt: number): GameEvent[] {
  goTo(state, 4, 5, dt);
  goTo(state, 4, 3, dt);
  const events = [...press(state, dt), ...untilIdle(state, dt)];
  goTo(state, 4, 5, dt);
  return events;
}
/** The box resting on A picked back (forks at level 1) and set down again on column `x` of row 6. */
function clearA(state: GameState, x: number, dt: number): void {
  goTo(state, 3, 5, dt);
  face(state, 0, -1, dt);
  forkTo(state, 1, dt);
  run(state, 2, input(1), dt);
  press(state, dt);
  expect(state.getSnapshot().forklift.carrying).not.toBeNull();
  backOut(state, dt);
  goTo(state, x, 5, dt);
  face(state, 0, 1, dt);
  press(state, dt);
  expect(state.getSnapshot().forklift.carrying).toBeNull();
}

describe.each([
  ['60 fps', 1 / 60],
  ['20 fps', 1 / 20],
] as const)('a belt\'s side exits in the game state (%s)', (_, dt) => {
  it('the first free side exit that fits: the box rides, turns off the belt and rests there; its destined box locks', () => {
    const state = new GameState(EXITS);
    const snap = state.getSnapshot();
    const drop = send(state, AT.azulC, dt);
    expect(drop.find((e) => e.type === 'boxDropped')).toMatchObject({ boxId: 'b4', slotId: 'e1:0:1', correct: false });
    expect(snap.conveyors[0]).toMatchObject({ phase: 'settling', boxId: 'b4', exitSlotId: 's2:0:1' });
    expect([snap.moves, objectivesLeft(snap)]).toEqual([1, 4]);
    const box = boxOf(snap, 'b4');
    const path: { x: number; z: number; travel: number }[] = [];
    const ride = untilIdle(state, dt, () => path.push({ ...box.pos, travel: snap.conveyors[0].travel }));
    expect(types(ride)).toEqual(['beltStarted', 'beltDiverted', 'beltDelivered']);
    expect(ride[1]).toEqual({ type: 'beltDiverted', conveyorId: 'c1', boxId: 'b4', slotId: 's2:0:1' });
    expect(delivered(ride)).toMatchObject({ boxId: 'b4', slotId: 's2:0:1', correct: true, satisfiedCount: 1, total: 4 });
    expect(box).toMatchObject({ slotId: 's2:0:1', level: 1, locked: true, cell: { x: 4, z: 2 }, pos: centre(4, 2) });
    expect(snap.conveyors[0].exitSlotId).toBeUndefined();
    // Never faster than the belt, never backwards, inside the corner; the surface goes with it only along the belt.
    const corner = centre(3, 2);
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]];
      expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeLessThanOrEqual(CONVEYOR.speed * dt + 1e-9);
      expect(b.z).toBeLessThanOrEqual(a.z + 1e-9);
      expect(b.x).toBeGreaterThanOrEqual(a.x - 1e-9);
      expect(b.z).toBeGreaterThanOrEqual(corner.z - 1e-9);
      if (i < path.length - 1) expect(b.travel - a.travel).toBeCloseTo(a.z - b.z, 9);
    }
    expect(snap.conveyors[0].travel).toBeCloseTo(1, 9);
    // The ride and its arrival count no move.
    expect([snap.moves, objectivesLeft(snap)]).toEqual([1, 3]);
  });

  it('the trap: wrong boxes fill E, then G (E skipped, full), then B; the last has no route and stays on A, pickable; the button brings them back last first', () => {
    const state = new GameState(EXITS);
    const snap = state.getSnapshot();
    // Menta ■ fits E: it buzzes and stays there.
    send(state, AT.mentaC, dt);
    expect(delivered(untilIdle(state, dt))).toMatchObject({ boxId: 'b2', slotId: 's2:0:1', correct: false, wrongTarget: true });
    expect(boxOf(snap, 'b2').locked).toBe(false);
    backOut(state, dt);
    // Azul ■, E's own box: E is full, so G, which fits it too.
    send(state, AT.azulC, dt);
    expect(delivered(untilIdle(state, dt))).toMatchObject({ boxId: 'b4', slotId: 's3:0:1', correct: false, wrongTarget: true });
    backOut(state, dt);
    // Azul ●: both side exits full, on to B, straight, no turn.
    send(state, AT.azulO, dt);
    const third = untilIdle(state, dt);
    expect(types(third)).toEqual(['beltStarted', 'beltDelivered']);
    expect(delivered(third)).toMatchObject({ boxId: 'b1', slotId: 's1:0:1', wrongTarget: true });
    backOut(state, dt);
    // Coral ▲: nowhere to go.
    const stuck = send(state, AT.coral, dt);
    expect(types(stuck)).toEqual(['boxDropped', 'beltBlocked']);
    expect(snap.conveyors[0]).toMatchObject({ phase: 'idle', boxId: null });
    expect(run(state, 2, IDLE, dt).filter((e) => e.type.startsWith('belt'))).toEqual([]);
    expect(boxOf(snap, 'b3')).toMatchObject({ slotId: 'e1:0:1', locked: false });
    expect([snap.moves, objectivesLeft(snap)]).toEqual([4, 4]);
    backOut(state, dt);
    // With A taken the button does nothing.
    goTo(state, 4, 5, dt);
    goTo(state, 4, 3, dt);
    expect(press(state, dt)).toEqual([{ type: 'beltButton', conveyorId: 'c1', accepted: false, reason: 'input' }]);
    goTo(state, 4, 5, dt);
    clearA(state, AT.coral, dt);
    expect(snap.moves).toBe(5);
    // Then the last that arrived, first: azul ● (B), azul ■ (G), menta ■ (E), each from the exit it is in.
    for (const [id, slot, x] of [
      ['b1', 's1:0:1', AT.azulO],
      ['b4', 's3:0:1', AT.azulC],
      ['b2', 's2:0:1', AT.mentaC],
    ] as const) {
      const moves = snap.moves;
      const events = callBack(state, dt);
      expect(events[0]).toEqual({ type: 'beltButton', conveyorId: 'c1', accepted: true, boxId: id, fromSlotId: slot });
      expect(types(events)).toEqual(['beltButton', 'beltStarted', 'beltReturned']);
      expect(boxOf(snap, id)).toMatchObject({ slotId: 'e1:0:1', pos: centre(3, 3) });
      expect([snap.moves, objectivesLeft(snap)]).toEqual([moves, 4]);
      clearA(state, x, dt);
    }
    expect(snap.conveyors[0].travel).toBeCloseTo(0, 9);
    goTo(state, 4, 5, dt);
    goTo(state, 4, 3, dt);
    expect(press(state, dt)).toMatchObject([{ accepted: false, reason: 'nothing' }]);
  });

  it('B full (its own box, locked) and a free side exit that fits: the box still rides there', () => {
    const state = new GameState(EXITS);
    const snap = state.getSnapshot();
    send(state, AT.coral, dt);
    expect(delivered(untilIdle(state, dt))).toMatchObject({ slotId: 's1:0:1', correct: true });
    backOut(state, dt);
    const drop = send(state, AT.azulO, dt);
    expect(types(drop)).toEqual(['boxDropped']);
    expect(delivered(untilIdle(state, dt))).toMatchObject({ boxId: 'b1', slotId: 's3:0:1', correct: true, satisfiedCount: 2 });
    expect([snap.moves, objectivesLeft(snap)]).toEqual([2, 2]);
  });

  it('the last target satisfied at a side exit completes the level as the box arrives, not at the drop', () => {
    const one = level(`
# 1 · Solo una salida
id: solo-una-salida
limit: 1

  01234567
0 ...B....
1 ...~....
2 ...~E...
3 ...A....
4 ........
5 ......^.
6 .......d
7 ........

d = caja azul ■
A = cinta entrada   B = cinta final: libre   E = cinta salida: azul   ~ = cinta
`);
    const state = new GameState(one);
    const snap = state.getSnapshot();
    expect(types(send(state, 7, dt))).toEqual(['boxDropped']);
    expect(snap.completed).toBe(false);
    const ride = untilIdle(state, dt);
    expect(types(ride)).toEqual(['beltStarted', 'beltDiverted', 'beltDelivered', 'levelComplete']);
    expect([snap.completed, snap.moves, objectivesLeft(snap)]).toEqual([true, 1, 0]);
  });
});

describe('ConveyorSystem with side exits (logic/conveyor.ts)', () => {
  const grid = new LevelGrid(EXITS);
  const columnOf = (unit: string) => grid.columns.findIndex((c) => c.unitId === unit);
  function belt() {
    const calls: string[] = [];
    const host: ConveyorHost = {
      started: (b) => calls.push(`started ${b}`),
      diverted: (b) => calls.push(`diverted ${b}`),
      arrived: (b, box, exit) => calls.push(`arrived ${b} ${box} ${exit}`),
      returned: (b, box) => calls.push(`returned ${b} ${box}`),
    };
    return { system: new ConveyorSystem(EXITS, grid), boxes: structuredClone(new GameState(EXITS).getSnapshot().boxes), calls, host };
  }
  /** A run forward to `unit` (or back from it), at `dt`: the box and the surface after every frame. */
  function ride(unit: string, dt: number, back = false) {
    const { system, boxes, calls, host } = belt();
    const box: BoxState = boxes[0];
    if (back) system.reverse(0, columnOf(unit), 0, 'b1');
    else system.load(0, columnOf(unit), 0, 'b1');
    const frames: { t: number; x: number; z: number; travel: number; progress: number }[] = [];
    for (let f = 1; !system.isIdle(0) && f < 10_000; f++) {
      system.update(dt, boxes, host);
      frames.push({ t: f * dt, ...box.pos, travel: system.states[0].travel, progress: system.states[0].progress });
    }
    return { frames, calls, runSec: system.runSecOf(0), system };
  }
  const R = CONVEYOR.turnRadius;
  const turned = (cells: number) => cells - 2 * R + (Math.PI * R) / 2;

  it('each route has its own length: the straight one as before, a side one with its corner rounded', () => {
    const sec = (length: number) => length / CONVEYOR.speed + CONVEYOR.rampSec;
    expect(ride('s1', 1 / 60).runSec).toBeCloseTo(sec(3), 12);
    expect(ride('s2', 1 / 60).runSec).toBeCloseTo(sec(turned(2)), 12);
    expect(ride('s3', 1 / 60).runSec).toBeCloseTo(sec(turned(3)), 12);
    expect(ride('s1', 1 / 60).calls).toEqual(['started 0', `arrived 0 0 ${columnOf('s1')}`]);
  });

  it('the same curve at 60 and 20 fps, one «diverted» as the turn starts (even in one long frame), none on the way back', () => {
    const [fast, slow] = [1 / 60, 1 / 20].map((dt) => ride('s3', dt));
    for (const frame of slow.frames.slice(0, -1)) {
      const same = fast.frames.find((f) => Math.abs(f.t - frame.t) < 1e-6)!;
      expect(frame.x).toBeCloseTo(same.x, 9);
      expect(frame.z).toBeCloseTo(same.z, 9);
      expect(frame.travel).toBeCloseTo(same.travel, 9);
    }
    for (const dt of [1 / 60, 1 / 20, 20]) expect(ride('s3', dt).calls).toEqual(['started 0', 'diverted 0', `arrived 0 0 ${columnOf('s3')}`]);
    expect(ride('s3', 1 / 60, true).calls).toEqual(['started 0', 'returned 0 0']);
  });

  it('smooth: at the turn neither the pace nor the direction jumps; the end is the exit\'s centre, the surface at rest', () => {
    const dt = 1 / 240;
    const { frames, runSec } = ride('s2', dt);
    const running = frames.filter((f) => f.t > CONVEYOR.settleSec + dt && f.t < CONVEYOR.settleSec + runSec - dt);
    for (let i = 2; i < running.length; i++) {
      const [a, b, c] = [running[i - 2], running[i - 1], running[i]];
      const [v, w] = [
        [b.x - a.x, b.z - a.z],
        [c.x - b.x, c.z - b.z],
      ];
      expect(Math.abs(Math.hypot(w[0], w[1]) - Math.hypot(v[0], v[1])) / dt).toBeLessThan(0.02);
      if (Math.hypot(v[0], v[1]) / dt > 0.05) expect(Math.abs(angleDelta(Math.atan2(v[0], v[1]), Math.atan2(w[0], w[1])))).toBeLessThan(0.02);
    }
    expect(frames.at(-1)).toMatchObject({ x: expect.closeTo(centre(4, 2).x, 9), z: expect.closeTo(centre(4, 2).z, 9), travel: expect.closeTo(1, 9) });
  });

  it('back from a side exit it rides the same way mirrored, the surface going back as far', () => {
    const dt = 1 / 60;
    const out = ride('s3', dt);
    const back = ride('s3', dt, true);
    expect(back.runSec).toBe(out.runSec);
    const at = (r: typeof out, wait: number, t: number) => {
      const i = r.frames.findIndex((f) => f.t >= wait + t - 1e-9);
      return r.frames[i];
    };
    for (const k of [0.25, 0.5, 0.75]) {
      const there = at(out, CONVEYOR.settleSec, k * out.runSec);
      const here = at(back, CONVEYOR.pressSec, (1 - k) * out.runSec);
      expect(Math.hypot(there.x - here.x, there.z - here.z)).toBeLessThan(CONVEYOR.speed * dt * 2);
      expect(there.progress).toBeCloseTo(here.progress, 1);
    }
    expect(back.frames.at(-1)).toMatchObject({ x: expect.closeTo(centre(3, 3).x, 9), z: expect.closeTo(centre(3, 3).z, 9), travel: expect.closeTo(-2, 9) });
    expect(back.system.states[0].exitSlotId).toBeUndefined();
  });

  it('routeFor: what core/conveyors beltRoute says for the slots full now', () => {
    const { system } = belt();
    const slot = (unit: string) => grid.columns[columnOf(unit)].firstSlot;
    const route = (box: Parameters<typeof system.routeFor>[1], ...full: string[]) => system.routeFor(0, box, (s) => full.map(slot).includes(s));
    const square = { color: 'blue', symbol: 'square' } as const;
    expect([route(square), route(square, 's2'), route(square, 's2', 's3'), route(square, 's2', 's3', 's1'), route(square, 's1')]).toEqual(
      ['s2', 's3', 's1', null, 's2'].map((unit) => (unit === null ? -1 : columnOf(unit))),
    );
  });
});
