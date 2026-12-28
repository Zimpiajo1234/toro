import { GAME_CONFIG } from '../config';
import { beltProfileOf, rampExtra, restOnSurface, type BeltProfile, type SurfacePoint } from '../core/beltProfile';
import { beltExitIdsOf, beltExitRulesOf, beltPathOf, beltRoute, conveyorsOf, FLOOR_BELT_LEVEL, sideExitsOf, type BeltExitRule } from '../core/conveyors';
import type { Sortable } from '../core/sorting';
import { slotFloorY, slotIdOf } from '../core/storage';
import { cellToWorld, type BeltButtonRefusal, type BeltRide, type BoxState, type ConveyorState, type LevelData, type Vec2 } from '../core/types';
import type { LevelGrid } from './grid';

/**
 * The belt's feel (docs/CONVEYOR.md «Ajustes»), safe to tune: calm like the forklift, a soft start and a soft stop.
 * A run takes length / speed + rampSec seconds (a 3-cell path: ≈ 3.9 s), either way.
 */
export const CONVEYOR = {
  /** Seconds a box set down on a belt's input rests there before the belt starts: its drop glide lands first. */
  settleSec: 0.5,
  /** Cruise speed of the belt's surface, and of the box riding it (cells / s). */
  speed: 0.9,
  /** Seconds the belt takes to reach its cruise speed, and to come to rest at the end exit (sine-eased both ways). */
  rampSec: 0.6,
  /**
   * Seconds between an accepted press of a belt's button (H2) and the belt starting back: the pad dips and glows
   * first, then it runs.
   */
  pressSec: 0.3,
  /**
   * Radius (cells, up to 0.5) of the quarter turn a box takes off the belt into a side exit (H3), round and at the same
   * pace, the box never spinning: small enough for its corners to clear the belt's rails beside the opening (a cell long)
   * and its input's guards.
   */
  turnRadius: 0.25,
} as const;

/**
 * A belt's button pad (docs/CONVEYOR.md H2b, «Ajustes»), safe to tune: the forklift stands on it, and the action
 * presses it, while its body centre is inside the pad's cell at least `margin` in from each edge, whatever its heading
 * and with the forks empty or carrying. Driven straight in from a side cell that is a little past the near edge; on the
 * cell's last `margin` all round the action is the forklift's own, as anywhere else.
 */
export const BUTTON_PAD = { margin: 0.15 } as const;

/** The forklift's body centre (x, z) stands on the button pad whose cell centre is `centre` (BUTTON_PAD). */
export function onButtonPad(x: number, z: number, centre: Vec2): boolean {
  const inner = 0.5 - BUTTON_PAD.margin;
  return Math.abs(x - centre.x) <= inner && Math.abs(z - centre.z) <= inner;
}

/**
 * What GameState does when a belt starts or a box reaches either end of it (it owns the slots, the events,
 * completion).
 */
export interface ConveyorHost {
  /** Belt `belt` starts carrying its box (it has settled on the input; or, running back, at its exit). */
  started(belt: number): void;
  /** Belt `belt`'s box starts turning off the belt into its side exit (H3), riding forward. */
  diverted(belt: number): void;
  /**
   * Belt `belt`'s box (`box`, index in the snapshot's boxes) has reached the centre of its exit (storage column `exit`):
   * move it in there.
   */
  arrived(belt: number, box: number, exit: number): void;
  /**
   * Belt `belt` ran back (H2, its button) and its box (`box`) has reached the centre of its input, whose slot already
   * holds it: it rests there again.
   */
  returned(belt: number, box: number): void;
}

/**
 * Whether a press of a belt's button (docs/CONVEYOR.md H2) runs it back, or why not (the first that applies, in
 * BeltButtonRefusal order): null = accepted. Pure: what GameState knows about the belt at the press.
 */
export function buttonRefusal(belt: {
  /** A box settles or rides on it (either way). */
  busy: boolean;
  /** A box rests on its input (its one slot). */
  inputTaken: boolean;
  /**
   * The empty tines or the carried load occupy its input's slot, where the box would land (H2c: in its cell at its
   * level or higher, over its table top; below it, in from a side, they leave the slot clear).
   */
  forksInInput: boolean;
  /** Boxes resting at its exits that may come back (not locked there). */
  returnable: number;
}): BeltButtonRefusal | null {
  if (belt.busy) return 'busy';
  if (belt.inputTaken) return 'input';
  if (belt.forksInInput) return 'forks';
  if (belt.returnable === 0) return 'nothing';
  return null;
}

/** The quarter turn of a route into a side exit (H3): round the corner of its belt cell, off the belt. */
interface Turn {
  /** World centre of the belt cell it turns at. */
  readonly x: number;
  readonly z: number;
  /** The belt's direction (unit vector) and the one off it, towards the exit. */
  readonly dx: number;
  readonly dz: number;
  readonly sx: number;
  readonly sz: number;
  readonly radius: number;
  /** Distance along the route where it starts, and where it ends. */
  readonly start: number;
  readonly end: number;
}

/** One way through a belt: from its input to one of its exits (H3), and, its button pressed, back. */
interface Route {
  /** The exit's storage column (LevelGrid.columns), its one slot (flat index) and that slot's id. */
  readonly exit: number;
  readonly slot: number;
  readonly slotId: string;
  /** World x, z of each point of its path: the input's centre, every belt cell's centre up to the exit, the exit's centre. */
  readonly path: Float64Array;
  /** Its turn off the belt; null to the end exit, straight on. */
  readonly turn: Turn | null;
  /** The surface it climbs along (T1), when its way goes up the belt's ramp (T3: into a high side exit too); null = level all the way. */
  readonly climb: BeltProfile | null;
  /** Length of the path (cells), the turn's corner rounded; up a ramp, along the surface. */
  readonly length: number;
  /** Peak speed of a run (CONVEYOR.speed, lower only on a path too short to reach it) and the run's cruise time (s). */
  readonly peak: number;
  readonly cruise: number;
  /** Seconds a whole run takes (either way: the same path). */
  readonly runSec: number;
}

/** One belt as the logic keeps it; its public part is `state` (GameSnapshot.conveyors). */
interface Belt {
  readonly state: ConveyorState;
  /** Its input's storage column (LevelGrid.columns) and its one slot (flat index). */
  readonly input: number;
  readonly inputSlot: number;
  /** Its routes, one per exit in the order a box meets them (core/conveyors beltExitIdsOf), and those exits' cues. */
  readonly routes: readonly Route[];
  readonly rules: readonly BeltExitRule[];
  /** state.ride, to write into (a belt with a ramp), or null. */
  readonly ride: BeltRide | null;
  /** The route of the box on it (or of the last one). */
  route: Route;
  /** The box settling or riding on it (index in the snapshot's boxes), -1 = none. */
  box: number;
  /** Seconds into the current phase. */
  elapsed: number;
  /** Distance covered in the current run (cells). */
  covered: number;
  /**
   * The boxes resting at its exits, side ones included, that its button may bring back (H2: they reached one without
   * being locked there), in the order they arrived: the last one comes back first.
   */
  readonly returnable: number[];
}

/**
 * Conveyor belts (docs/CONVEYOR.md), the logic: one per level.conveyors entry. A box set down on a belt's input (its
 * slot on the belt's table, at the belt's height) rests there a moment (`settleSec`, the belt `settling`), then the
 * belt runs and carries it along its cells (`running`, level all the way: `box.pos` only), and it comes to rest in its
 * exit's slot, at the belt's height there, where GameState places it (ConveyorHost.arrived). Which exit (H3) is settled
 * as it is set down (`routeFor`: core/conveyors beltRoute, with the exits free at that moment): the first side exit that
 * fits it, turning off the belt there round a quarter circle (ConveyorHost.diverted as it starts), or the end one. One
 * box at a time: while a box settles or rides, the input holds it in its slot, sealed (no other box goes in, and it is
 * never picked up; its exit stays free for it, since only its belt ever fills it). GameState asks before loading: with no
 * route (the end exit full, no free side exit for it) the box simply stays on the input (pickable again) and the belt
 * never starts.
 * Its button (H2) runs it the other way: GameState moves the last returnable box (`takeLast`) into the input's slot,
 * sealed, and `reverse` sends the belt back from the exit it is in (`pressSec`, then the same ride mirrored, direction
 * −1, its surface going back); at the input's centre the box rests again (ConveyorHost.returned).
 * On a belt with a ramp (T1) the run is the same, measured along the surface (core/beltProfile): how high the box rides
 * and how it tips are closed-form functions of the distance covered too, written into `state.ride` (BoxState.level stays
 * the level of the slot that holds the box), and the way back retraces them. A side exit off its ceiling run (T3) is both
 * at once: up the ramp, then round the turn up there.
 * Deterministic: a run's position is a closed-form function of the time since it started (sine-eased ramps, a cruise),
 * so 60 and 20 fps go through the same states, the arrival differing by less than a frame. Allocates nothing per frame.
 */
export class ConveyorSystem {
  /** Every belt's live state, in level.conveyors order (GameSnapshot.conveyors). */
  readonly states: ConveyorState[] = [];
  private readonly belts: Belt[] = [];
  /** Half a box: what lies on the surface each side of its centre. */
  private readonly half: number;
  private readonly lie: SurfacePoint = { u: 0, y: 0, angle: 0 };

  constructor(level: LevelData, grid: LevelGrid, boxSize: number = GAME_CONFIG.box.size) {
    this.half = boxSize / 2;
    const columnOf = (unitId: string) => grid.columns.findIndex((c) => c.unitId === unitId);
    for (const conveyor of conveyorsOf(level)) {
      const input = columnOf(conveyor.input);
      const sides = sideExitsOf(conveyor).length;
      const profile = beltProfileOf(conveyor.cells);
      const routes = beltExitIdsOf(conveyor).map((unitId, r): Route => {
        const exit = columnOf(unitId);
        const cells = beltPathOf(level, conveyor, unitId);
        const path = new Float64Array(cells.length * 2);
        cells.forEach((cell, i) => {
          const p = cellToWorld(cell, level.size);
          path[2 * i] = p.x;
          path[2 * i + 1] = p.z;
        });
        let length = 0;
        for (let i = 1; i < cells.length; i++) length += Math.hypot(path[2 * i] - path[2 * i - 2], path[2 * i + 1] - path[2 * i - 1]);
        // Up the ramp to the end exit and to a side exit off the ceiling run (T3); one off a floor cell comes before it.
        const climb = r < sides && conveyor.cells[sideExitsOf(conveyor)[r].cell].piece !== 'techo' ? null : profile;
        if (climb) length += rampExtra(climb);
        const turn = r < sides ? turnOf(path, length) : null;
        if (turn) length += turn.end - turn.start - 2 * turn.radius;
        const ramp = CONVEYOR.rampSec;
        // A run: sine-eased up to its peak speed over rampSec (covering peak · ramp / 2), a cruise, and the same ease down.
        const peak = ramp > 0 ? Math.min(CONVEYOR.speed, length / ramp) : CONVEYOR.speed;
        const cruise = Math.max(0, length / peak - ramp);
        const { firstSlot, baseLevel } = grid.columns[exit];
        return { exit, slot: firstSlot, slotId: slotIdOf(unitId, 0, baseLevel), path, turn, climb, length, peak, cruise, runSec: cruise + 2 * ramp };
      });
      const { path } = routes[routes.length - 1];
      const ride: BeltRide | null = profile && { y: profile.low, pitch: 0, dx: Math.sign(path[2] - path[0]), dz: Math.sign(path[3] - path[1]) };
      const state: ConveyorState = {
        id: conveyor.id,
        phase: 'idle',
        boxId: null,
        progress: 0,
        running: false,
        direction: 1,
        travel: 0,
        presses: 0,
        accepted: 0,
        ...(ride ? { ride } : {}),
      };
      this.states.push(state);
      this.belts.push({
        state,
        input,
        inputSlot: grid.columns[input].firstSlot,
        routes,
        rules: beltExitRulesOf(level, conveyor),
        ride,
        route: routes[routes.length - 1],
        box: -1,
        elapsed: 0,
        covered: 0,
        returnable: [],
      });
    }
  }

  /** Number of belts in the level. */
  get count(): number {
    return this.belts.length;
  }

  /** The belt whose input is storage column `column` (LevelGrid.columns), or -1. */
  atInput(column: number): number {
    for (let b = 0; b < this.belts.length; b++) if (this.belts[b].input === column) return b;
    return -1;
  }

  /** Its input's storage column, and its slot (flat index). */
  inputOf(belt: number): number {
    return this.belts[belt].input;
  }

  inputSlotOf(belt: number): number {
    return this.belts[belt].inputSlot;
  }

  /**
   * The storage column of the exit a box `box` set down now on belt `belt`'s input rides to (H3: core/conveyors
   * beltRoute), or -1 when it has no route; `full(slot)` says whether a slot (flat index) holds a box.
   */
  routeFor(belt: number, box: Sortable, full: (slot: number) => boolean): number {
    const { routes, rules } = this.belts[belt];
    const route = beltRoute(rules, box, (i) => full(routes[i].slot));
    return route < 0 ? -1 : routes[route].exit;
  }

  /** The box settling or riding on belt `belt` (index in the snapshot's boxes), -1 = none. */
  boxOn(belt: number): number {
    return this.belts[belt].box;
  }

  /** Seconds the run of belt `belt`'s box takes (either way): its route's. */
  runSecOf(belt: number): number {
    return this.belts[belt].route.runSec;
  }

  /**
   * Box `box` (index in the snapshot's boxes, id `boxId`) was just set down on belt `belt`'s input, bound for its exit
   * `exit` (a storage column: routeFor), free: it settles there, then rides (it is on its way from now on: the input
   * holds it sealed).
   */
  load(belt: number, exit: number, box: number, boxId: string): void {
    this.begin(belt, exit, box, boxId, 1);
  }

  /**
   * H2, its button: box `box` (id `boxId`), resting at belt `belt`'s exit `exit` (a storage column), is on its way back
   * (GameState has moved it into the input's slot, sealed): after CONVEYOR.pressSec the belt runs back and brings it
   * along that exit's route, mirrored, to the input's centre.
   */
  reverse(belt: number, exit: number, box: number, boxId: string): void {
    this.begin(belt, exit, box, boxId, -1);
  }

  /** A box that reached an exit of belt `belt` without being locked there (H2): its button may bring it back. */
  keep(belt: number, box: number): void {
    this.belts[belt].returnable.push(box);
  }

  /** Boxes resting at belt `belt`'s exits that its button may bring back. */
  returnableCount(belt: number): number {
    return this.belts[belt].returnable.length;
  }

  /**
   * The last box that reached one of belt `belt`'s exits without being locked there (index in the boxes), taken off the
   * list; -1 = none.
   */
  takeLast(belt: number): number {
    return this.belts[belt].returnable.pop() ?? -1;
  }

  /** Belt `belt` is at rest: no box settling or riding on it, either way. */
  isIdle(belt: number): boolean {
    return this.belts[belt].box < 0;
  }

  /** Its button was pressed (`accepted`: the belt runs back): the counts the render follows (ConveyorState). */
  pressed(belt: number, accepted: boolean): void {
    const s = this.belts[belt].state;
    s.presses++;
    if (accepted) s.accepted++;
  }

  /**
   * Advance every belt by `dt` s: a settled box starts riding (host.started), a riding one moves along its route (its
   * `pos` written into `boxes`; host.diverted as it starts turning into a side exit), and one that reaches the far end
   * is handed over (host.arrived at its exit, or host.returned at the input running back), the belt then idle again.
   */
  update(dt: number, boxes: BoxState[], host: ConveyorHost): void {
    if (!(dt > 0)) return;
    for (let i = 0; i < this.belts.length; i++) {
      const b = this.belts[i];
      if (b.box < 0) continue;
      const s = b.state;
      const back = s.direction < 0;
      b.elapsed += dt;
      if (s.phase === 'settling') {
        const wait = back ? CONVEYOR.pressSec : CONVEYOR.settleSec;
        if (b.elapsed < wait) continue;
        // The run starts within this frame: carry the rest of it over, so every frame rate rides the same curve.
        b.elapsed -= wait;
        s.phase = 'running';
        s.running = true;
        host.started(i);
      }
      const { length, runSec, turn } = b.route;
      const covered = b.elapsed >= runSec ? length : this.coveredAt(b.route, b.elapsed);
      const before = b.covered;
      b.covered = covered;
      const along = back ? length - covered : covered;
      // The surface moves with the box along the belt: all the way on a straight run, up a ramp or not; into a side exit it eases to rest
      // as the box turns off it (and, running back, picks up as it turns in).
      s.travel += turn ? beltTravel(turn, along) - beltTravel(turn, back ? length - before : before) : s.direction * (covered - before);
      s.progress = length > 0 ? along / length : back ? 0 : 1;
      if (turn && along > turn.start) {
        // Right past the crest its back still rocks over it (T3): it lies as far along the belt as it has gone.
        if (b.ride) this.lieAt(b, b.ride, beltTravel(turn, along));
        placeOnTurn(turn, along, boxes[b.box]);
      } else this.place(b.route, b.ride ? this.lieAt(b, b.ride, along) : along, boxes[b.box]);
      if (turn && !back && before < turn.start && covered >= turn.start) host.diverted(i);
      if (b.elapsed < runSec) continue;
      const box = b.box;
      s.phase = 'idle';
      s.running = false;
      s.progress = 0;
      s.boxId = null;
      s.exitSlotId = undefined;
      s.direction = 1;
      b.box = -1;
      if (back) host.returned(i, box);
      else host.arrived(i, box, b.route.exit);
    }
  }

  /**
   * A run of belt `belt` with box `box` (id `boxId`), to or from its exit `exit`: settling first, then riding `direction`
   * (1 forward, −1 back).
   */
  private begin(belt: number, exit: number, box: number, boxId: string, direction: 1 | -1): void {
    const b = this.belts[belt];
    b.route = b.routes.find((route) => route.exit === exit)!;
    b.state.exitSlotId = b.route.slotId;
    b.box = box;
    b.elapsed = 0;
    b.covered = 0;
    b.state.phase = 'settling';
    b.state.boxId = boxId;
    b.state.direction = direction;
    // Where the box is along its route: at the input going forward, at its exit going back.
    b.state.progress = direction > 0 ? 0 : 1;
    b.state.running = false;
    if (b.ride) this.lieAt(b, b.ride, direction > 0 ? 0 : b.route.length);
  }

  /**
   * How the box on belt `b` (one with a ramp) lies `along` its route, measured on the surface: its height and tilt
   * written into `ride`; returns how far along the map that is.
   */
  private lieAt(b: Belt, ride: BeltRide, along: number): number {
    const { climb } = b.route;
    if (!climb) {
      ride.y = slotFloorY(FLOOR_BELT_LEVEL);
      ride.pitch = 0;
      return along;
    }
    restOnSurface(climb, along, this.half, this.lie);
    ride.y = this.lie.y;
    ride.pitch = this.lie.angle;
    return this.lie.u;
  }

  /** Distance covered `t` s into a run along route `b`: sine-eased up to its peak, a cruise, sine-eased down to rest. */
  private coveredAt(b: Route, t: number): number {
    const ramp = CONVEYOR.rampSec;
    if (t <= 0) return 0;
    if (t < ramp) return rampDistance(b.peak, ramp, t);
    if (t < ramp + b.cruise) return (b.peak * ramp) / 2 + b.peak * (t - ramp);
    return Math.min(b.length, b.length - rampDistance(b.peak, ramp, Math.max(0, b.runSec - t)));
  }

  /** The point `along` cells from the input along route `b`'s straight part, written into the riding box's position. */
  private place(b: Route, along: number, box: BoxState): void {
    const p = b.path;
    let left = along;
    const last = p.length / 2 - 1;
    for (let i = 0; i < last; i++) {
      const dx = p[2 * i + 2] - p[2 * i];
      const dz = p[2 * i + 3] - p[2 * i + 1];
      const segment = Math.hypot(dx, dz);
      if (left <= segment || i === last - 1) {
        const k = segment > 0 ? Math.min(1, Math.max(0, left / segment)) : 1;
        box.pos.x = p[2 * i] + dx * k;
        box.pos.z = p[2 * i + 1] + dz * k;
        return;
      }
      left -= segment;
    }
  }
}

/**
 * The turn of a route whose path (world x, z of each cell centre, `length` cells long corner to corner, up a ramp along
 * the surface) leaves the belt
 * at its last cell but one: a quarter circle of CONVEYOR.turnRadius round that corner, from the belt's direction to the
 * exit's.
 */
function turnOf(path: Float64Array, length: number): Turn {
  const last = path.length / 2 - 1;
  const x = path[2 * last - 2];
  const z = path[2 * last - 1];
  const radius = CONVEYOR.turnRadius;
  const start = length - 1 - radius;
  return {
    x,
    z,
    dx: Math.sign(x - path[0]),
    dz: Math.sign(z - path[1]),
    sx: path[2 * last] - x,
    sz: path[2 * last + 1] - z,
    radius,
    start,
    end: start + (radius * Math.PI) / 2,
  };
}

/** The point `along` cells into a route past the start of its turn: round it, then straight into the exit. */
function placeOnTurn(turn: Turn, along: number, box: BoxState): void {
  const { x, z, dx, dz, sx, sz, radius } = turn;
  const angle = Math.min(1, (along - turn.start) / (turn.end - turn.start)) * (Math.PI / 2);
  const ahead = radius * (Math.sin(angle) - 1);
  const aside = radius * (1 - Math.cos(angle)) + Math.max(0, along - turn.end);
  box.pos.x = x + dx * ahead + sx * aside;
  box.pos.z = z + dz * ahead + sz * aside;
}

/** How far the belt's surface has moved with a box `along` cells into a route with a turn: its way along the belt. */
function beltTravel(turn: Turn, along: number): number {
  if (along <= turn.start) return along;
  return turn.start + turn.radius * Math.sin(Math.min(1, (along - turn.start) / (turn.end - turn.start)) * (Math.PI / 2));
}

/**
 * Distance covered `u` s into a sine-eased start up to speed `peak` over `ramp` s (speed = peak · (1 − cos(π u / ramp))
 * / 2): no jolt at either end of the ramp; the whole ramp covers peak · ramp / 2.
 */
function rampDistance(peak: number, ramp: number, u: number): number {
  if (!(ramp > 0)) return peak * u;
  return (peak / 2) * (u - (ramp / Math.PI) * Math.sin((Math.PI * u) / ramp));
}
