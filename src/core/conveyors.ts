/**
 * Conveyor belts (docs/CONVEYOR.md), the shared geometry: a level's belts (`level.conveyors`), each a straight run of
 * belt cells from its input (a storage unit of skin `beltIn`) to its end exit (one of skin `beltOut`), with side exits
 * beside its cells (H3: `LevelConveyor.exits`, of skin `beltOut` too), all units of the shared storage model
 * (docs/STORAGE.md), and its button (H2: `LevelConveyor.button`, a cell of its own: since H2b a pad on the floor); and
 * the one rule that says which exit a box takes (`beltRoute`). Validation, logic, the level solver and the render all
 * read a belt through these. Pure.
 */
import { FLOOR_BELT_LEVEL } from './beltProfile';
import type { CellPos, ConveyorExit, LevelConveyor, LevelData, LevelStorage, ZoneCriteria } from './types';
import { cueOf, meets, type Sortable } from './sorting';
import { storageOf } from './storage';

/**
 * The level a floor belt («suelo») runs at (docs/CONVEYOR.md, H1b): a table whose top is the floor of a rack's
 * level-1 slot, so a box set down on its input with the forks at level 1 (F, as at a rack) rides level into its end
 * exit. Its cells carry it as their `height`; its input and end exit stand there (their units' `baseLevel`). The
 * ceiling belt («techo», T1) runs one slot higher, at the end of a ramp (core/beltProfile: the surface between them).
 */
export { CEILING_BELT_LEVEL, FLOOR_BELT_LEVEL } from './beltProfile';

/** A level's belts (none → an empty list), in the order of their inputs. */
export function conveyorsOf(level: Pick<LevelData, 'conveyors'>): readonly LevelConveyor[] {
  return level.conveyors ?? [];
}

/** The level has at least one conveyor belt. */
export function hasConveyors(level: Pick<LevelData, 'conveyors'>): boolean {
  return (level.conveyors?.length ?? 0) > 0;
}

/** A belt's side exits (H3) in belt order (none → an empty list). */
export function sideExitsOf(conveyor: Pick<LevelConveyor, 'exits'>): readonly ConveyorExit[] {
  return conveyor.exits ?? NO_EXITS;
}

const NO_EXITS: readonly ConveyorExit[] = [];

/** Every exit of a belt, by unit id, in the order a box meets them: its side exits in belt order, its end exit last. */
export function beltExitIdsOf(conveyor: Pick<LevelConveyor, 'output' | 'exits'>): string[] {
  return [...sideExitsOf(conveyor).map((exit) => exit.unit), conveyor.output];
}

/** An exit of a belt as the route reads it: its cue (null = «libre») and whether it stands at the end of the belt. */
export interface BeltExitRule {
  readonly cue: ZoneCriteria | null;
  readonly end: boolean;
}

/** The exits of a belt (beltExitIdsOf order) as `beltRoute` reads them. Empty when a unit is missing. */
export function beltExitRulesOf(level: Pick<LevelData, 'storage'>, conveyor: Pick<LevelConveyor, 'input' | 'output' | 'exits'>): BeltExitRule[] {
  const units = beltUnitsOf(level, conveyor);
  if (!units) return [];
  const cueOfUnit = (unit: LevelStorage) => {
    const cue = unit.columns[0]?.[0];
    return cue ? cueOf(cue) : null;
  };
  return [...units.exits.map((unit) => ({ cue: cueOfUnit(unit), end: false })), { cue: cueOfUnit(units.output), end: true }];
}

/**
 * The route rule (docs/CONVEYOR.md H3), the same for the game, the solver and the autopilot: a box set down on a belt's
 * input goes to the first free side exit whose cue fits it (its cue, not its destiny), in belt order; else to the end
 * exit, which takes any box; -1 when that one is full too (no route: the box stays on the input). `full(i)` says whether
 * exit `i` of `exits` (beltExitIdsOf order) holds a box.
 */
export function beltRoute(exits: readonly BeltExitRule[], box: Sortable, full: (exit: number) => boolean): number {
  for (let i = 0; i < exits.length; i++) {
    const { cue, end } = exits[i];
    if ((end || (cue !== null && meets(cue, box))) && !full(i)) return i;
  }
  return -1;
}

/**
 * A belt's input, end exit and side exits (in belt order), as units (level.storage), or null when one of them is missing
 * (validateLevel refuses it).
 */
export function beltUnitsOf(
  level: Pick<LevelData, 'storage'>,
  conveyor: Pick<LevelConveyor, 'input' | 'output' | 'exits'>,
): { input: LevelStorage; output: LevelStorage; exits: LevelStorage[] } | null {
  const units = storageOf(level);
  const unitOf = (id: string) => units.find((unit) => unit.id === id);
  const input = unitOf(conveyor.input);
  const output = unitOf(conveyor.output);
  const exits = sideExitsOf(conveyor).map((exit) => unitOf(exit.unit));
  return input && output && exits.every((unit) => unit !== undefined) ? { input, output, exits: exits as LevelStorage[] } : null;
}

/**
 * The levels a belt's input, end exit and side exits (in belt order) stand at: the height of the belt cell next to each
 * (validateLevel gives their units that `baseLevel`). A floor belt: all on its table, FLOOR_BELT_LEVEL; with a ramp and a
 * ceiling run (T1), the end exit up there, CEILING_BELT_LEVEL, and so is a side exit off its ceiling run (T3).
 */
export function beltEndLevels(conveyor: Pick<LevelConveyor, 'cells' | 'exits'>): { input: number; output: number; exits: number[] } {
  const cells = conveyor.cells;
  const heightAt = (cell: number) => cells[cell]?.height ?? FLOOR_BELT_LEVEL;
  return { input: heightAt(0), output: heightAt(cells.length - 1), exits: sideExitsOf(conveyor).map((exit) => heightAt(exit.cell)) };
}

/**
 * The cells a box rides through on belt `conveyor` into its exit `unitId` (its end exit by default), in order: its
 * input's cell, the belt cells up to that exit (every one to the end exit, up to the one it opens onto for a side one)
 * and the exit's cell. Empty when a unit is missing.
 */
export function beltPathOf(level: Pick<LevelData, 'storage'>, conveyor: LevelConveyor, unitId: string = conveyor.output): CellPos[] {
  const units = beltUnitsOf(level, conveyor);
  const side = sideExitsOf(conveyor).findIndex((exit) => exit.unit === unitId);
  if (!units || (side < 0 && unitId !== conveyor.output)) return [];
  const exit = side < 0 ? units.output : units.exits[side];
  const cells = side < 0 ? conveyor.cells : conveyor.cells.slice(0, sideExitsOf(conveyor)[side].cell + 1);
  return [{ x: units.input.x, z: units.input.z }, ...cells.map((c) => ({ x: c.x, z: c.z })), { x: exit.x, z: exit.z }];
}

/**
 * What stands under a ceiling cell (docs/CONVEYOR.md T2): `floor` = plain floor, where a box may rest (on a zone or not);
 * `belt` = a floor belt crossing under it; `exit` = a floor belt's side exit. Nothing else ever does (validateLevel).
 */
export type UnderCeiling = 'floor' | 'belt' | 'exit';

/** A ceiling cell («techo») of a level's belts: its cell and what stands under it. */
export interface CeilingCell extends CellPos {
  readonly under: UnderCeiling;
}

/**
 * Most boxes a floor cell under a ceiling run holds (T2). Its belly hangs at 1.455 and a load rides 0.34 over the stack
 * level its forks stand at, 0.64 to a level: set down on the floor it tops out at 0.98, onto another box at 1.62, so only
 * the floor itself fits (render/dims has the measures; render/storage/conveyorCeiling.test.ts holds this to them).
 */
export const UNDER_CEILING_STACK = 1;

/**
 * Every ceiling cell of the level (none → an empty list), belt by belt, from its input on: the one place that says which
 * cells have something over them. Over plain floor the forklift's body never goes in, but its low forks reach in, empty
 * or loaded; over a belt or its side exit the cell is as solid as they are. A ramp and the high exits, the end one and
 * the side ones (T3), are none of these: solid down to the floor, for good.
 */
export function ceilingCellsOf(level: Pick<LevelData, 'conveyors' | 'storage'>): CeilingCell[] {
  const belts = conveyorsOf(level);
  const same = (a: CellPos) => (b: CellPos) => a.x === b.x && a.z === b.z;
  return belts.flatMap((belt) =>
    belt.cells
      .filter((cell) => cell.piece === 'techo')
      .map(({ x, z }): CeilingCell => {
        const here = same({ x, z });
        const crossed = belts.some((other) => other.cells.some((cell) => cell.piece !== 'techo' && here(cell)));
        const exit = storageOf(level).some((unit) => unit.skin === 'beltOut' && here(unit));
        return { x, z, under: crossed ? 'belt' : exit ? 'exit' : 'floor' };
      }),
  );
}

/** Index (in conveyorsOf) of the belt whose input or exit (its end one or a side one) is unit `unitId`, or -1. */
export function conveyorOfUnit(level: Pick<LevelData, 'conveyors'>, unitId: string): number {
  return conveyorsOf(level).findIndex((c) => c.input === unitId || c.output === unitId || isSideExit(c, unitId));
}

/** Unit `unitId` is a side exit (H3) of belt `conveyor`. */
export function isSideExit(conveyor: Pick<LevelConveyor, 'exits'>, unitId: string): boolean {
  return sideExitsOf(conveyor).some((exit) => exit.unit === unitId);
}

/**
 * Some belt of the level has a button (docs/CONVEYOR.md H2): the action also presses (the control hint says so, and
 * the snapshot's hint names the button the forklift stands on).
 */
export function hasBeltButtons(level: Pick<LevelData, 'conveyors'>): boolean {
  return conveyorsOf(level).some((c) => c.button !== undefined);
}

/**
 * The cells the forklift drives onto a belt's button from (docs/CONVEYOR.md H2b: a pad on the floor, pressed standing
 * on it): its four neighbours (east, south, west, north) for which `free` holds (a floor cell of the map with no static
 * obstacle: validateLevel asks for one at least).
 */
export function buttonEntriesOf(button: CellPos, free: (x: number, z: number) => boolean): CellPos[] {
  const out: CellPos[] = [];
  for (const [dx, dz] of BUTTON_SIDES) if (free(button.x + dx, button.z + dz)) out.push({ x: button.x + dx, z: button.z + dz });
  return out;
}

/** A button's four sides, in grid direction order (east, south, west, north). */
const BUTTON_SIDES = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;
