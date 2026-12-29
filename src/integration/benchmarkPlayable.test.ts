/**
 * Integration check (Benchmark × logic × controls): the autopilot (./autopilot.ts) plays the test-mode «Benchmark»
 * (src/data/levels/especiales/benchmark.level) with the real GameState and the real controls — slot levels with
 * InputFrame.forkStep (one press per slot, like F / V), loads backed out of slots and off the truck with the reverse
 * gear (S), the truck loaded through its door with its levels chosen by F / V too
 * (docs/STORAGE.md rule 9), the conveyor belt fed from its input on its table, the forks raised there with F as at a
 * rack's level-1 slot and lowered with V only once backed out of it (docs/CONVEYOR.md, H1c) — at 60 fps and at Game's
 * worst dt (1/20). It also checks the level's gentle traps in the live state: a box that fits a cue but is not
 * the destined one leaves its slot or truck level dark (a soft `wrongTarget`, never anything negative), and a box put
 * on its destiny locks there for good (on the truck, the next level still loads on top of it).
 */
import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../config';
import { cueFits, isDestined } from '../core/sorting';
import { slotFloorY, storageOf, storageSlotsOf } from '../core/storage';
import { cellToWorld, type BoxState, type GameEvent, type GameSnapshot, type InputFrame } from '../core/types';
import { BENCHMARK_ID, getSpecialLevel } from '../data/levels';
import { LevelGrid, boxCode, misplacedCount, stacksOf } from '../data/levels/solver';
import { GameState } from '../logic/GameState';
import { ConveyorSystem, onButtonPad, type ConveyorHost } from '../logic/conveyor';
import { LevelGrid as LiveGrid } from '../logic/grid';
import { boxDims } from '../render/dims';
import { autopilot, liveStacks } from './autopilot';

const level = getSpecialLevel(BENCHMARK_ID)!;
const grid = new LevelGrid(level);
/** Every target: 2 zones, 6 slots with a cue, 3 truck levels, the floor belt's end exit and side exit (H3), the high exit (T1). */
const TARGETS = 14;

type Dropped = Extract<GameEvent, { type: 'boxDropped' }>;
type Picked = Extract<GameEvent, { type: 'boxPicked' }>;
type Delivered = Extract<GameEvent, { type: 'beltDelivered' }>;
const drops = (events: readonly GameEvent[]) => events.filter((e): e is Dropped => e.type === 'boxDropped');
const picks = (events: readonly GameEvent[]) => events.filter((e): e is Picked => e.type === 'boxPicked');
const deliveries = (events: readonly GameEvent[]) => events.filter((e): e is Delivered => e.type === 'beltDelivered');
/** The live storage slots of each skin (snapshot.storageSlots: rack slots, then truck levels). */
const rackSlots = (snap: GameSnapshot) => snap.storageSlots.filter((s) => s.skin === 'rack');
const truckSlots = (snap: GameSnapshot) => snap.storageSlots.filter((s) => s.skin === 'truck');

describe('the Benchmark is playable with the real controls', () => {
  it.each([
    ['60 fps', 1 / 60],
    ['20 fps (Game dt clamp)', 1 / 20],
  ] as const)('%s: the autopilot finishes it with F / V and the reverse gear', (_, dt) => {
    const out = autopilot(level, dt);
    expect(out.note).toBe('');
    expect(out.solved).toBe(true);
    expect(out.moves).toBeGreaterThanOrEqual(misplacedCount(grid, liveStacks(grid, new GameState(level).getSnapshot()), level.boxes.length));
    expect(out.events.filter((e) => e.type === 'levelComplete')).toHaveLength(1);
    expect(out.snapshot.moves).toBe(out.moves); // the move counter agrees with the box moves driven
    // Real controls: fork level presses and driving in reverse.
    expect(out.controls.forkSteps).toBeGreaterThan(0);
    expect(out.controls.reverseFrames).toBeGreaterThan(0);
    // Both racks loaded, the top slots too; boxes taken out of slots, the one parked high in the back rack included.
    const inSlots = drops(out.events).filter((d) => d.skin === 'rack');
    const racks = storageOf(level).filter((unit) => unit.skin === 'rack');
    expect(racks).toHaveLength(2);
    for (const rack of racks) expect(inSlots.some((d) => d.slotId!.startsWith(`${rack.id}:`)), rack.id).toBe(true);
    expect(inSlots.some((d) => d.level === 2)).toBe(true);
    expect(inSlots.every((d) => d.zoneId === null)).toBe(true);
    const fromSlots = picks(out.events).filter((p) => p.skin === 'rack');
    expect(fromSlots.some((p) => p.level === 2)).toBe(true);
    // The truck: its wrong load taken off from the front, every level with a cue loaded, one on top of a locked box,
    // with F / V there too (the forks go by the keys at every unit: the level-2 drop needs a press at the truck).
    expect(picks(out.events).filter((p) => p.skin === 'truck').map((p) => p.fromSlotId)).toEqual(['t1:0:0']);
    const onTruck = drops(out.events).filter((d) => d.skin === 'truck');
    const truckTargets = storageSlotsOf(level).filter((s) => s.unit.skin === 'truck' && s.cue !== null);
    expect(onTruck.filter((d) => d.correct).map((d) => d.slotId).sort()).toEqual(truckTargets.map((s) => s.id).sort());
    expect(out.controls.forkStepsAt.truck).toBeGreaterThan(0);
    // At the belt's input, one press of F up to its slot on the table (docs/CONVEYOR.md, H1b), as at a rack's level 1,
    // and one of V once backed out of it (H1c: never inside it), for each of the two boxes of the floor belt and the two
    // of the belt that climbs.
    expect(out.controls.forkStepsAt.beltIn).toBe(8);
    expect(out.controls.forkStepsAt.beltOut).toBe(0);
    expect(out.controls.forkStepsAt.rack + out.controls.forkStepsAt.truck + out.controls.forkStepsAt.beltIn).toBe(out.controls.forkSteps);
    expect(onTruck.every((d) => d.zoneId === null && d.recipeLength === 1)).toBe(true);
    expect(onTruck.some((d) => d.level === 1 && d.correct)).toBe(true);
    // Everything lit at the end: the last box placed (set down, or brought in by the belt) completes the last target.
    const lit = out.events.filter((e): e is Dropped | Delivered => (e.type === 'boxDropped' || e.type === 'beltDelivered') && e.correct);
    expect(lit.at(-1)).toMatchObject({ satisfiedCount: TARGETS, total: TARGETS });
    // The conveyor belt (docs/CONVEYOR.md): the coral ◆ set down on its input turns off into its side exit (H3); then the
    // coral ✚ goes on to its end exit. Each lights it; the drop counts as the move, the ride as none.
    // The second belt (T1, T3): the coral ● set down on its input, at level 1 too, rides up into its high side exit; then
    // the mint ● into its high end exit.
    const [belt, climbing] = level.conveyors!;
    const high = deliveries(out.events).filter((d) => d.conveyorId === climbing.id);
    expect(high).toEqual([climbing.exits![0].unit, climbing.output].map((id) => expect.objectContaining({ slotId: `${id}:0:2`, skin: 'beltOut', correct: true })));
    for (const { boxId } of high) expect(drops(out.events).filter((d) => d.boxId === boxId)).toEqual([expect.objectContaining({ slotId: `${climbing.input}:0:1`, level: 1, correct: false })]);
    const ride = deliveries(out.events).filter((d) => d.conveyorId === belt.id);
    expect(ride.map((d) => d.slotId)).toEqual([belt.exits![0].unit, belt.output].map((id) => `${id}:0:1`));
    for (const d of ride) {
      expect(d).toMatchObject({ conveyorId: belt.id, skin: 'beltOut', correct: true });
      expect(d).not.toHaveProperty('wrongTarget');
    }
    const diverted = out.events.filter((e) => e.type === 'beltDiverted');
    expect(diverted).toHaveLength(2);
    for (const [id, first] of [[belt.id, ride[0]], [climbing.id, high[0]]] as const) expect(diverted).toContainEqual({ type: 'beltDiverted', conveyorId: id, boxId: first.boxId, slotId: first.slotId });
    const ontoBelt = drops(out.events).filter((d) => d.slotId?.startsWith(`${belt.input}:`));
    expect(ontoBelt).toEqual(ride.map((d) => expect.objectContaining({ boxId: d.boxId, slotId: `${belt.input}:0:1`, level: 1, correct: false, recipeLength: 0 })));
    expect(ontoBelt[0]).not.toHaveProperty('wrongTarget'); // a belt's input is «libre»
    const started = out.events.findIndex((e) => e.type === 'beltStarted' && e.conveyorId === belt.id);
    expect(started).toBeGreaterThan(out.events.indexOf(ontoBelt[0]));
    expect(out.events.indexOf(ride[0])).toBeGreaterThan(started);
    // Each box placed on its destiny locks there: it is never picked up again, and every target is lit once (the belt's
    // exits by their deliveries).
    const placed = [...drops(out.events).filter((d) => d.correct), ...ride.filter((d) => d.correct), ...high];
    expect(placed).toHaveLength(TARGETS);
    for (const d of placed) {
      expect(d).not.toHaveProperty('wrongTarget');
      const after = out.events.slice(out.events.indexOf(d) + 1);
      expect(picks(after).some((p) => p.boxId === d.boxId), d.boxId).toBe(false);
    }
    expect(out.events.some((e) => e.type === 'zoneReleased')).toBe(false);
    expect(out.events.filter((e) => e.type === 'beltBlocked')).toEqual([]);
    // T2: the mint ● is lifted off the floor under that belt's ceiling run.
    expect(picks(out.events).filter((p) => p.boxId === high[1].boxId)).toEqual([expect.objectContaining({ level: 0, fromZoneId: null })]);
    expect(level.boxes.find((b) => b.id === high[1].boxId)).toMatchObject({ x: 10, z: 4 });
  });
});

describe('the Benchmark\'s belt button (H2, docs/CONVEYOR.md; H2b: a pad on the floor; H2c: right beside A)', () => {
  it.each([
    ['60 fps', 1 / 60],
    ['20 fps (Game dt clamp)', 1 / 20],
  ] as const)('%s: a wrong box sent to B first (the yellow ●) comes back with the button, pressed standing on it, and the autopilot still finishes, one move more', (_, dt) => {
    const exit = grid.positionOfSlot('s1:0:1');
    // Where the forklift stands at every action pressed while the hint names the button.
    const onButton: { x: number; z: number }[] = [];
    const update = GameState.prototype.update;
    GameState.prototype.update = function (this: GameState, step: number, frame: InputFrame) {
      const snap = this.getSnapshot();
      if (frame.actionPressed && snap.hint.button) onButton.push({ ...snap.forklift.pos });
      return update.call(this, step, frame);
    };
    let out: ReturnType<typeof autopilot>;
    try {
      out = autopilot(level, dt, [{ from: grid.index(8, 6), drop: exit }]);
    } finally {
      GameState.prototype.update = update;
    }
    expect(out.note).toBe('');
    expect(out.solved).toBe(true);
    // The wrong ride (the soft «no» at B), the press (accepted: no move), the ride back, the box lifted off A at level 1.
    const delivered = deliveries(out.events);
    expect(delivered[0]).toMatchObject({ slotId: 's1:0:1', correct: false, wrongTarget: true });
    const pressedAt = out.events.findIndex((e) => e.type === 'beltButton');
    expect(out.events[pressedAt]).toEqual({ type: 'beltButton', conveyorId: 'c1', accepted: true, boxId: delivered[0].boxId, fromSlotId: 's1:0:1' });
    expect(out.events.filter((e) => e.type === 'beltButton')).toHaveLength(1);
    expect(onButton).toHaveLength(1);
    expect(onButtonPad(onButton[0].x, onButton[0].z, cellToWorld(level.conveyors![0].button!, level.size))).toBe(true);
    const back = out.events.findIndex((e) => e.type === 'beltReturned');
    expect(back).toBeGreaterThan(pressedAt);
    expect(out.events.slice(pressedAt, back).some((e) => e.type === 'beltStarted' && e.reverse === true)).toBe(true);
    expect(picks(out.events.slice(back)).find((p) => p.boxId === delivered[0].boxId)).toMatchObject({ fromSlotId: 'e1:0:1', level: 1, skin: 'beltIn' });
    // The press and the ride back are no moves: the 16 of the level and the wrong send.
    expect([out.moves, out.snapshot.moves]).toEqual([17, 17]);
    // The coral ✚ still ends at B, and the level completes once.
    expect(delivered.at(-1)).toMatchObject({ correct: true });
    expect(out.events.filter((e) => e.type === 'levelComplete')).toHaveLength(1);
  });
});

describe('the Benchmark\'s second belt, with a ramp and a ceiling run (T1, docs/CONVEYOR.md)', () => {
  it.each([
    ['60 fps', 1 / 60],
    ['20 fps (Game dt clamp)', 1 / 20],
  ] as const)('%s: a wrong box sent up to G (the blue ✚) comes back down with its own button, the first belt still all the while, and the level still finishes', (_, dt) => {
    const travels: number[][] = [];
    const update = GameState.prototype.update;
    GameState.prototype.update = function (this: GameState, step: number, frame: InputFrame) {
      const events = update.call(this, step, frame);
      const [floor, high] = this.getSnapshot().conveyors;
      if (high.boxId !== null) travels.push([floor.travel, floor.presses, high.direction]);
      return events;
    };
    let out: ReturnType<typeof autopilot>;
    try {
      out = autopilot(level, dt, [{ from: grid.index(11, 2), drop: grid.positionOfSlot('s3:0:2') }]);
    } finally {
      GameState.prototype.update = update;
    }
    expect([out.note, out.solved, out.moves]).toEqual(['', true, 17]);
    expect(deliveries(out.events)[0]).toMatchObject({ conveyorId: 'c2', slotId: 's3:0:2', correct: false, wrongTarget: true });
    expect(out.events.filter((e) => e.type === 'beltButton')).toEqual([expect.objectContaining({ conveyorId: 'c2', accepted: true, fromSlotId: 's3:0:2' })]);
    expect(out.events.filter((e) => e.type === 'beltReturned')).toEqual([expect.objectContaining({ conveyorId: 'c2', slotId: 'e2:0:1' })]);
    // While it carries the wrong box up and back down, nothing of the first belt moves, and its button is never pressed.
    const back = travels.map(([, , direction]) => direction).lastIndexOf(-1);
    expect(back).toBeGreaterThan(0);
    expect(new Set(travels.slice(0, back + 1).map(([travel, presses]) => `${travel} ${presses}`))).toEqual(new Set(['0 0']));
  });
});

describe('the Benchmark\'s high side exit «●» (T3, docs/CONVEYOR.md)', () => {
  const [mint, coral, yellow] = [grid.index(10, 4), grid.index(13, 1), grid.index(8, 6)];
  const [exit, side] = ['s3:0:2', 's4:0:2'].map((id) => grid.positionOfSlot(id));
  const deliveredTo = (events: readonly GameEvent[]) => deliveries(events).filter((d) => d.conveyorId === 'c2').map((d) => `${d.boxId} ${d.slotId} ${d.correct ? 'ok' : 'no'}`);
  const returned = (events: readonly GameEvent[]) => events.flatMap((e) => (e.type === 'beltButton' && e.conveyorId === 'c2' && e.accepted ? [e.fromSlotId] : []));
  const idAt = (pos: number) => level.boxes.find((b) => b.level === undefined && grid.index(b.x, b.z) === pos)!.id;
  const [M, C, Y] = [mint, coral, yellow].map(idAt);
  const RATES = [
    ['60 fps', 1 / 60],
    ['20 fps (Game dt clamp)', 1 / 20],
  ] as const;

  it.each(RATES)('%s: its trap: the mint ● sent before the coral ● turns off up there and buzzes; the button brings it down and the level still finishes', { timeout: 90_000 }, (_, dt) => {
    const out = autopilot(level, dt, [{ from: mint, drop: side }]);
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(deliveredTo(out.events)).toEqual([`${M} s4:0:2 no`, `${C} s4:0:2 ok`, `${M} s3:0:2 ok`]);
    expect(returned(out.events)).toEqual(['s4:0:2']);
    expect([out.moves, out.snapshot.moves]).toEqual([18, 18]);
  });

  it.each(RATES)('%s: both sent the wrong way round: the coral ● goes on to G, wrong; the button brings it back first, the mint ● next', { timeout: 90_000 }, (_, dt) => {
    const out = autopilot(level, dt, [{ from: mint, drop: side }, { from: coral, drop: exit }]);
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(deliveredTo(out.events)).toEqual([`${M} s4:0:2 no`, `${C} s3:0:2 no`, `${C} s4:0:2 ok`, `${M} s3:0:2 ok`]);
    expect(returned(out.events)).toEqual(['s3:0:2', 's4:0:2']);
  });

  it('any other ● turns off there too (the yellow one), and comes back down the same way', () => {
    const out = autopilot(level, 1 / 60, [{ from: yellow, drop: side }]);
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(deliveredTo(out.events)[0]).toBe(`${Y} s4:0:2 no`);
    expect(returned(out.events)).toEqual(['s4:0:2']);
  });

  it.each(RATES)('%s: both belts at once: the coral ◆ turns off into E under the coral ● on its way to K, never touching it', (_, dt) => {
    const live = new LiveGrid(level);
    const belts = new ConveyorSystem(level, live);
    const boxes = structuredClone(new GameState(level).getSnapshot().boxes) as BoxState[];
    const calls: string[] = [];
    const host: ConveyorHost = {
      started: () => {},
      diverted: (belt) => calls.push(`diverted ${belt}`),
      arrived: (belt) => calls.push(`arrived ${belt}`),
      returned: () => {},
    };
    const low = boxes.findIndex((b) => b.color === 'coral' && b.symbol === 'diamond');
    const high = boxes.findIndex((b) => b.id === C);
    const column = (unit: string) => live.columns.findIndex((c) => c.unitId === unit);
    const { size } = GAME_CONFIG.box;
    const { height } = boxDims(GAME_CONFIG);
    // The first one set down at different moments of the other's ride: they meet at the crossing in some of them.
    let crossed = 0;
    for (let late = 0; late <= 6; late += 0.25) {
      calls.length = 0;
      belts.load(1, column('s4'), high, C);
      let loaded = false;
      for (let t = 0; t < 20 && !(loaded && belts.states.every((state) => state.boxId === null)); t += dt) {
        if (!loaded && t >= late) {
          belts.load(0, column('s2'), low, boxes[low].id);
          loaded = true;
        }
        belts.update(dt, boxes, host);
        if (!belts.states[1].running) continue;
        const [a, b] = [boxes[low].pos, boxes[high].pos];
        if (!loaded || Math.abs(a.x - b.x) >= size || Math.abs(a.z - b.z) >= size) continue;
        crossed++;
        expect(belts.states[1].ride!.y - (slotFloorY(1) + height)).toBeGreaterThan(0.03);
      }
      expect(calls.filter((c) => c.startsWith('arrived')).sort()).toEqual(['arrived 0', 'arrived 1']);
      expect(calls.filter((c) => c.startsWith('diverted')).sort()).toEqual(['diverted 0', 'diverted 1']);
    }
    expect(crossed).toBeGreaterThan(0);
  });
});

describe('the Benchmark\'s side exit «coral» (H3, docs/CONVEYOR.md)', () => {
  const code = (color: 'coral', symbol: 'cross' | 'diamond') => boxCode({ color, symbol });
  const start = stacksOf(grid, level);
  const at = (box: string) => start.findIndex((stack) => stack.endsWith(box));
  const [cross, diamond] = [at(code('coral', 'cross')), at(code('coral', 'diamond'))];
  const [exit, side] = ['s1:0:1', 's2:0:1'].map((id) => grid.positionOfSlot(id));
  /** The yellow ● in front of A, out of the way first (parked east). */
  const clear = { from: grid.index(8, 6), drop: grid.index(10, 7) };
  const deliveredTo = (events: readonly GameEvent[]) => deliveries(events).filter((d) => d.conveyorId === 'c1').map((d) => `${d.slotId} ${d.correct ? 'ok' : 'no'}`);
  /** What the first belt's button brought back (the plan may also park a box up at G and call it down: not looked at). */
  const returned = (events: readonly GameEvent[]) => events.flatMap((e) => (e.type === 'beltButton' && e.conveyorId === 'c1' && e.accepted ? [e.fromSlotId] : []));

  it.each([
    ['60 fps', 1 / 60],
    ['20 fps (Game dt clamp)', 1 / 20],
  ] as const)('%s: its trap: the coral ✚ sent before the coral ◆ turns off there and buzzes; the button brings it back and the level still finishes', { timeout: 90_000 }, (_, dt) => {
    const out = autopilot(level, dt, [clear, { from: cross, drop: side }]);
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(deliveredTo(out.events)).toEqual(['s2:0:1 no', 's2:0:1 ok', 's1:0:1 ok']);
    expect(returned(out.events)).toEqual(['s2:0:1']);
    expect(out.snapshot.moves).toBe(out.moves);
  });

  it('both sent the wrong way round: the coral ◆ then goes on to B, wrong; the button brings back the ◆ first, the ✚ next', { timeout: 90_000 }, () => {
    const out = autopilot(level, 1 / 60, [clear, { from: cross, drop: side }, { from: diamond, drop: exit }]);
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(deliveredTo(out.events)).toEqual(['s2:0:1 no', 's1:0:1 no', 's2:0:1 ok', 's1:0:1 ok']);
    expect(returned(out.events)).toEqual(['s1:0:1', 's2:0:1']);
  });
});

describe('the Benchmark in the live game state', () => {
  it('starts with its trap: mint ◆ fits the «menta» slot but is not its box (dark, not wrong); mint ▲ sits in a slot it does not fit', () => {
    const snap = new GameState(level).getSnapshot();
    const boxOf = (slotId: string) => snap.boxes.find((b) => b.id === rackSlots(snap).find((s) => s.id === slotId)!.occupiedBy)!;
    const mintSlot = rackSlots(snap).find((s) => s.accepts?.color === 'mint' && s.accepts.symbol === undefined)!;
    const trap = boxOf(mintSlot.id);
    expect(trap).toMatchObject({ color: 'mint', symbol: 'diamond', correct: false });
    expect(cueFits(mintSlot, trap)).toBe(true);
    expect(isDestined(mintSlot, trap)).toBe(false);
    expect(mintSlot.satisfied).toBe(false);
    const diamondSlot = rackSlots(snap).find((s) => s.accepts?.symbol === 'diamond' && s.accepts.color === undefined)!;
    const wrong = boxOf(diamondSlot.id);
    expect(wrong).toMatchObject({ color: 'mint', symbol: 'triangle', correct: false });
    expect(cueFits(diamondSlot, wrong)).toBe(false);
    // Its destiny is the trap box's slot, and the trap box's destiny is its slot: a swap.
    expect(isDestined(mintSlot, wrong)).toBe(true);
    expect(isDestined(diamondSlot, trap)).toBe(true);
    expect(snap.progress).toEqual({ satisfied: 0, total: TARGETS });
  });

  it('starts with a wrong truck load: yellow ■ on the «azul» level, whose destiny is the «■» level right above it', () => {
    const snap = new GameState(level).getSnapshot();
    const [azul, square, exact, free] = truckSlots(snap);
    expect([azul.accepts, square.accepts, exact.accepts]).toEqual([{ color: 'blue' }, { symbol: 'square' }, { color: 'yellow', symbol: 'cross' }]);
    // Over «amarillo ✚», its column's «libre» level (docs/STORAGE.md rule 7): parking, never a target.
    expect(free).toMatchObject({ id: 't1:1:1', accepts: null, destined: null, satisfied: false, loadable: false });
    const load = snap.boxes.find((b) => b.id === azul.occupiedBy)!;
    expect(load).toMatchObject({ color: 'yellow', symbol: 'square', slotId: azul.id, correct: false, locked: false });
    expect(cueFits(azul, load)).toBe(false);
    expect(isDestined(square, load)).toBe(true);
    expect([azul.satisfied, azul.loadable, square.loadable, exact.loadable]).toEqual([false, false, false, true]);
  });

  it('parks at height: the mint swap done in its own column, through the «libre» slot on top, in the fewest moves', () => {
    const snap = new GameState(level).getSnapshot();
    const [mintSlot, diamondSlot, top] = rackSlots(snap).filter((s) => s.unitId === 'r1' && s.column === 0);
    expect([mintSlot.accepts, diamondSlot.accepts, top.accepts]).toEqual([{ color: 'mint' }, { symbol: 'diamond' }, null]);
    const at = (id: string) => grid.positionOfSlot(id);
    const swap = [
      { from: at(diamondSlot.id), drop: at(top.id) },
      { from: at(mintSlot.id), drop: at(diamondSlot.id) },
      { from: at(top.id), drop: at(mintSlot.id) },
    ];
    const out = autopilot(level, 1 / 60, swap);
    expect(out.note).toBe('');
    expect(out.solved).toBe(true);
    const [park, second, third] = drops(out.events);
    expect(park).toMatchObject({ slotId: top.id, level: 2, correct: false, recipeLength: 0 });
    expect(park).not.toHaveProperty('wrongTarget'); // a «libre» slot is never a wrong target
    expect(second).toMatchObject({ slotId: diamondSlot.id, level: 1, correct: true });
    expect(third).toMatchObject({ slotId: mintSlot.id, level: 0, correct: true });
    // No move wasted: the two parks (this one and the truck's wrong load) are the extra moves the level needs.
    expect(out.moves).toBe(level.boxes.length + 2);
  });

  it('a truck level that fits but is not the destiny: blue ▲ loaded on «azul» buzzes softly, stays pickable, then moves on', () => {
    const snap = new GameState(level).getSnapshot();
    const [azul] = truckSlots(snap);
    const bed = grid.posOf(azul.cell.x, azul.cell.z); // its bed column, outside the map
    const pile = snap.boxes.find((b) => b.color === 'blue' && b.symbol === 'triangle')!;
    // Unload the wrong box (parked east, out of the way), then the trap: blue ▲ off the floor stack onto «azul».
    const opening = [
      { from: bed, drop: grid.index(10, 7) },
      { from: grid.index(pile.cell!.x, pile.cell!.z), drop: bed },
    ];
    const out = autopilot(level, 1 / 60, opening);
    expect(out.note).toBe('');
    expect(out.solved).toBe(true);
    const [unload, trap] = drops(out.events);
    expect(unload).toMatchObject({ cell: { x: 10, z: 7 }, zoneId: null, correct: false });
    expect(unload).not.toHaveProperty('wrongTarget'); // plain floor is never a target
    expect(trap).toMatchObject({ boxId: pile.id, slotId: azul.id, skin: 'truck', level: 0, zoneId: null, correct: false, recipeLength: 1, wrongTarget: true });
    // It is taken back off the truck later, and ends on its own destiny (the ▲ zone).
    expect(picks(out.events).some((p) => p.boxId === pile.id && p.fromSlotId === azul.id)).toBe(true);
    expect(drops(out.events).filter((d) => d.boxId === pile.id).at(-1)).toMatchObject({ correct: true, zoneId: expect.any(String) });
  });

  it('recovers from a cue that fits but is not the destiny: lavender ✚ into the «lavanda» slot stays dark, then moves on', () => {
    const snap = new GameState(level).getSnapshot();
    const cross = snap.boxes.find((b) => b.color === 'lavender' && b.symbol === 'cross')!;
    const lavender = rackSlots(snap).find((s) => s.accepts?.color === 'lavender' && s.accepts.symbol === undefined)!;
    expect(cueFits(lavender, cross)).toBe(true);
    expect(isDestined(lavender, cross)).toBe(false);
    const out = autopilot(level, 1 / 60, [{ from: grid.index(cross.cell!.x, cross.cell!.z), drop: grid.positionOfSlot(lavender.id) }]);
    expect(out.note).toBe('');
    expect(out.solved).toBe(true);
    const all = drops(out.events);
    expect(all[0]).toMatchObject({ boxId: cross.id, slotId: lavender.id, zoneId: null, correct: false, recipeLength: 1, wrongTarget: true });
    const last = all.filter((d) => d.boxId === cross.id).at(-1)!;
    expect(last.correct).toBe(true);
    expect(last.slotId).not.toBe(lavender.id);
    expect(out.moves).toBeGreaterThan(misplacedCount(grid, liveStacks(grid, snap), level.boxes.length));
  });
});
