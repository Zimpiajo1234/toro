/**
 * The surface of a belt with a ramp (docs/CONVEYOR.md T1), seen from its side: one curve that logic (the ride), render
 * (the table, its band and its stripes) and tests all read. Pure, closed-form, no allocation past the profile itself.
 *
 * `u` is the distance along the map from the centre of the belt's input (cells), `s` the one along the surface (the same
 * up to the ramp's foot, longer after it), `y` the height of the surface in the world and `angle` its slope (rad). The
 * ramp keeps inside its RAMP_CELLS cells: a rounded foot, a straight slope and a rounded crest (both arcs of
 * RAMP_RADIUS), tangent to the level runs before and after it, so nothing on it ever meets a corner.
 */
import { slotFloorY } from './storage';
import type { ConveyorPiece } from './types';

/** The level a floor belt runs at (core/conveyors re-exports it with its story), and the one a ceiling belt does. */
export const FLOOR_BELT_LEVEL = 1;
export const CEILING_BELT_LEVEL = 2;

/** Cells a ramp takes, always. */
export const RAMP_CELLS = 2;

/** Radius (cells) of the ramp's rounded foot and crest: the slope between them stays under 26°. */
export const RAMP_RADIUS = 1;

/**
 * The height of each cell of a belt made of `pieces` (ConveyorCell.height), from their order alone: the level of its
 * surface at its edge towards the input. A floor piece FLOOR_BELT_LEVEL, a ramp's cells 1 and 1.5, a ceiling piece
 * CEILING_BELT_LEVEL; so the cell next to each unit stands at that unit's level (core/conveyors beltEndLevels).
 */
export function beltCellHeights(pieces: readonly ConveyorPiece[]): number[] {
  let climbed = 0;
  return pieces.map((piece) => {
    if (piece === 'suelo') return FLOOR_BELT_LEVEL;
    if (piece === 'techo') return CEILING_BELT_LEVEL;
    return FLOOR_BELT_LEVEL + ((CEILING_BELT_LEVEL - FLOOR_BELT_LEVEL) * climbed++) / RAMP_CELLS;
  });
}

/** The surface of a belt with a ramp (beltProfileOf). */
export interface BeltProfile {
  /** Where the ramp starts (its foot): the same along the map and along the surface. */
  readonly foot: number;
  /** Where it ends (its crest), along the map and along the surface. */
  readonly crestU: number;
  readonly crestS: number;
  /** Heights of the level runs before and after it. */
  readonly low: number;
  readonly high: number;
  /** Slope of its straight part (rad), and the surface length of each rounded end. */
  readonly slope: number;
  readonly arc: number;
}

/** A point of the surface: along the map, its height and its slope (rad, up towards the exit). */
export interface SurfacePoint {
  u: number;
  y: number;
  angle: number;
}

/** The surface of a belt whose cells are `cells`, or null when it is level all the way (no ramp). */
export function beltProfileOf(cells: readonly { readonly piece: ConveyorPiece }[]): BeltProfile | null {
  const first = cells.findIndex((c) => c.piece === 'rampa');
  if (first < 0) return null;
  // Cell j's centre is j + 1 cells from the input's.
  const foot = first + 0.5;
  const low = slotFloorY(FLOOR_BELT_LEVEL);
  const high = slotFloorY(CEILING_BELT_LEVEL);
  const rise = high - low;
  const R = RAMP_RADIUS;
  // The slope that joins two arcs of radius R with a straight part, over RAMP_CELLS across and `rise` up:
  // RAMP_CELLS · sin a − (rise − 2R) · cos a = 2R … written as one sine.
  const slope = Math.asin((2 * R) / Math.hypot(RAMP_CELLS, rise - 2 * R)) + Math.atan2(rise - 2 * R, RAMP_CELLS);
  const arc = R * slope;
  const straight = (RAMP_CELLS - 2 * R * Math.sin(slope)) / Math.cos(slope);
  return { foot, crestU: foot + RAMP_CELLS, crestS: foot + 2 * arc + straight, low, high, slope, arc };
}

/** Surface length of the whole ramp, less the cells it takes on the map: what it adds to a path over it. */
export function rampExtra(p: BeltProfile): number {
  return p.crestS - p.crestU;
}

/** The surface `s` along it, written into `out`. */
export function surfaceAt(p: BeltProfile, s: number, out: SurfacePoint): void {
  const R = RAMP_RADIUS;
  const up = s - p.foot;
  const down = p.crestS - s;
  if (up <= 0) {
    out.u = s;
    out.y = p.low;
    out.angle = 0;
  } else if (down <= 0) {
    out.u = p.crestU - down;
    out.y = p.high;
    out.angle = 0;
  } else if (up < p.arc) {
    out.angle = up / R;
    out.u = p.foot + R * Math.sin(out.angle);
    out.y = p.low + R * (1 - Math.cos(out.angle));
  } else if (down < p.arc) {
    out.angle = down / R;
    out.u = p.crestU - R * Math.sin(out.angle);
    out.y = p.high - R * (1 - Math.cos(out.angle));
  } else {
    const t = up - p.arc;
    out.angle = p.slope;
    out.u = p.foot + R * Math.sin(p.slope) + t * Math.cos(p.slope);
    out.y = p.low + R * (1 - Math.cos(p.slope)) + t * Math.sin(p.slope);
  }
}

/** Height of the surface `u` along the map. */
export function surfaceHeight(p: BeltProfile, u: number): number {
  const R = RAMP_RADIUS;
  const up = u - p.foot;
  const down = p.crestU - u;
  if (up <= 0) return p.low;
  if (down <= 0) return p.high;
  const across = R * Math.sin(p.slope);
  if (up < across) return p.low + R - Math.sqrt(R * R - up * up);
  if (down < across) return p.high - R + Math.sqrt(R * R - down * down);
  return p.low + R * (1 - Math.cos(p.slope)) + (up - across) * Math.tan(p.slope);
}

/** The slope summed along the surface up to `s` (its integral): its mean over a stretch is a difference of two. */
function slopeSum(p: BeltProfile, s: number): number {
  const R = RAMP_RADIUS;
  const length = p.crestS - p.foot;
  const x = Math.min(length, Math.max(0, s - p.foot));
  const end = (p.arc * p.arc) / (2 * R);
  if (x < p.arc) return (x * x) / (2 * R);
  if (x > length - p.arc) return 2 * end + p.slope * (length - 2 * p.arc) - ((length - x) * (length - x)) / (2 * R);
  return end + p.slope * (x - p.arc);
}

/**
 * How a box `half` long to each side lies on the surface with the centre of its bottom over the point `s` along it,
 * written into `out`: its pitch (`angle`) is the mean slope under it, so it tips in and out of the ramp smoothly, and
 * its height the lowest that keeps its whole flat bottom on or above the surface (it bridges the rounded foot on its two
 * ends and rocks over the rounded crest). The same `s` always gives the same pose: the way back mirrors the way there.
 */
export function restOnSurface(p: BeltProfile, s: number, half: number, out: SurfacePoint): void {
  surfaceAt(p, s, out);
  const pitch = (slopeSum(p, s + half) - slopeSum(p, s - half)) / (2 * half);
  if (pitch !== 0) {
    const tan = Math.tan(pitch);
    const reach = half * Math.cos(pitch);
    const { u } = out;
    // The bottom's line has to clear the surface: at both ends, and where the crest runs parallel to it.
    const top = Math.min(u + reach, Math.max(u - reach, p.crestU - RAMP_RADIUS * Math.sin(pitch)));
    out.y = Math.max(
      surfaceHeight(p, u - reach) + reach * tan,
      surfaceHeight(p, u + reach) - reach * tan,
      surfaceHeight(p, top) - (top - u) * tan,
    );
  }
  out.angle = pitch;
}
