/**
 * Shared contracts between every module (logic, render, audio, UI, data).
 * This file is the single source of truth: change it deliberately.
 *
 * Coordinate system
 * - 1 world unit = 1 grid cell. Floor top surface is y = 0.
 * - The warehouse is centered on the origin. Cell (x, z) with x ∈ [0, width) and z ∈ [0, depth)
 *   has its center at world (x + 0.5 - width / 2, z + 0.5 - depth / 2)  → see cellToWorld().
 * - "north" wall runs along z = -depth/2, "west" wall along x = -width/2 (the two back walls
 *   seen by the default camera, which sits at +x / +z looking toward the origin).
 * - Heading (radians): forward vector = (sin h, cos h) in the XZ plane. h = 0 faces +Z.
 *   In three.js a mesh modelled facing +Z gets rotation.y = heading.
 */

/** Functional colors. Order matters: it is also the order new colors are introduced in levels. */
export const COLOR_IDS = ['blue', 'mint', 'yellow', 'coral', 'lavender'] as const;
export type ColorId = (typeof COLOR_IDS)[number];

/**
 * Symbols a box carries on its lid and a zone may ask for (engraved on its pad): the glyph shapes, never text.
 * Sorting rules (who accepts what) live in core/sorting.ts.
 */
export const SYMBOL_IDS = ['circle', 'triangle', 'square', 'diamond', 'cross'] as const;
export type SymbolId = (typeof SYMBOL_IDS)[number];

/**
 * Canonical colour → symbol. A box that names no `symbol` carries its colour's, and a zone of a level that never
 * names a symbol shows its colour's glyph tone on tone (a colour-blind aid). Levels 1–18 name none, so they play and
 * look exactly as before the sorting chapter.
 */
export const DEFAULT_SYMBOL: Readonly<Record<ColorId, SymbolId>> = {
  blue: 'circle',
  mint: 'triangle',
  yellow: 'square',
  coral: 'diamond',
  lavender: 'cross',
};

/** Box types. Only 'standard' exists today; the render layer keeps a registry keyed by kind. */
export const BOX_KINDS = ['standard'] as const;
export type BoxKind = (typeof BOX_KINDS)[number];

export interface CellPos {
  x: number;
  z: number;
}

/** A point on the floor plane (world units). */
export interface Vec2 {
  x: number;
  z: number;
}

/* ------------------------------------------------------------------ */
/* Level data (authored as text in src/data/levels/*.level, docs/LEVELS.md; parsed + validated into LevelData) */
/* ------------------------------------------------------------------ */

/** What sorting looks at on a box: its colour and its symbol (two boxes alike in both are interchangeable). */
export interface ColorSymbol {
  color: ColorId;
  symbol: SymbolId;
}

/**
 * A box of a level. Stacked starts: boxes listed with the same (x, z) form a stack, bottom → top in list order (the
 * first one on the floor, the next on top of it, …; a `.level` file writes it «pila azul,menta»). No height field for
 * floor boxes. A box that starts stored (docs/STORAGE.md) has (x, z) = the cell of its storage column (core/storage
 * `cellOf`: a storage rack's own cell; a truck's bed cell, outside the map beyond the dock door, z = -1 for a north
 * dock, x = -1 for a west one) and `level` = its level there (a rack slot, a truck level).
 */
export interface LevelBox {
  id: string;
  color: ColorId;
  /** Symbol on the lid. Omitted = its colour's canonical one (DEFAULT_SYMBOL), as in every level before 19. */
  symbol?: SymbolId;
  x: number;
  z: number;
  /**
   * Storage rack slot the box starts in (0 = bottom slot), or its truck level on a truck bed cell (0 = on the bed;
   * the levels below it hold boxes too): its level there, counted like the unit's slots (LevelStorage.baseLevel). Only
   * on rack cells and truck bed cells (outside the map); never on floor boxes (nor on a belt: it starts empty).
   */
  level?: number;
  kind?: BoxKind;
}

/**
 * A side of a cell, and so which way a storage unit is loaded from (docs/STORAGE.md «Acceso»): a rack's open front
 * looks that way, a truck is loaded from the room side of its wall (TRUCK_FACING).
 */
export const FACINGS = ['north', 'east', 'south', 'west'] as const;
export type Facing = (typeof FACINGS)[number];

/**
 * A delivery zone. It declares what it accepts, at least one criterion: `color` only = any box of that colour (the
 * classic rule), `symbol` only = any box with that symbol whatever its colour, both = that exact box.
 */
export interface LevelZone {
  id: string;
  /**
   * Colour criterion, drawn as the pad colour (a zone without one gets a neutral pad). With a recipe it must equal
   * recipe[0] (the first box that goes down).
   */
  color?: ColorId;
  /** Symbol criterion, engraved in the pad. Never together with a recipe longer than 1 (recipes are colour-only). */
  symbol?: SymbolId;
  x: number;
  z: number;
  /** Stack this zone asks for, bottom → top. Omitted = one box (the classic rule). Needs `color`. */
  recipe?: ColorId[];
}

/** What a zone asks of its box (the bottom box of a stack zone): a colour, a symbol, or both. At least one is set. */
export interface ZoneCriteria {
  color?: ColorId;
  symbol?: SymbolId;
}

/** Rectangular obstacle covering cells [x, x + w) × [z, z + d). */
export interface LevelShelf {
  x: number;
  z: number;
  w: number;
  d: number;
  /** Number of storage levels drawn (visual only). Default 2. */
  tiers?: number;
}

export type WallSide = 'north' | 'west';

export interface LevelWindow {
  wall: WallSide;
  /** First cell index along the wall (x for north, z for west). */
  at: number;
  /** Width in cells. */
  width: number;
}

/** Decorative potted plant. Occupies its cell (small obstacle). */
export interface LevelPlant {
  x: number;
  z: number;
  variant?: number;
}

/**
 * The side a unit of the `door` access is loaded from, by the wall its door is in (docs/STORAGE.md «Acceso»; the
 * truck, docs/DOCKS.md): a door in the north wall is worked from the south (its door cells, row 0, facing north through
 * it), one in the west wall from the east (column 0, facing west). With it a door column reads like a front column
 * whose cell lies one step beyond the wall (core/docks `truckCellOf`, outside the map; `truckFrontOf`, the door cell;
 * core/racks `inwardHeading` and `columnFrame`, depth 0 = the wall line): core/storage `facingOf`.
 */
export const TRUCK_FACING: Readonly<Record<WallSide, Facing>> = { north: 'south', west: 'east' };

/* ------------------------------------------------------------------ */
/* Storage units (docs/STORAGE.md): one model, a skin per look          */
/* ------------------------------------------------------------------ */

/**
 * The skin of a storage unit (docs/STORAGE.md «Modelo»): its drawing plus the few properties its row of core/storage
 * `STORAGE_SKINS` declares (support, heights, columns, access, id prefix, map letters, fill, sound). The logic is one.
 * A conveyor belt (docs/CONVEYOR.md) brings two: `beltIn`, its input (loaded from its front like a rack slot), and
 * `beltOut`, its exits (filled by the belt only): its end exit and, since H3, its side ones; they share one drawing
 * (render/storage/conveyor).
 */
export type StorageSkin = 'rack' | 'truck' | 'beltIn' | 'beltOut';

/**
 * How the levels of a unit's column hold boxes (`STORAGE_SKINS[skin].support`): `shelves` = every level is a slot of
 * its own, filled and emptied in any order and satisfied alone (a rack); `stack` = the boxes sit on each other from the
 * bottom up, and a level is satisfied only on satisfied levels (a truck bed).
 */
export type StorageSupport = 'shelves' | 'stack';

/**
 * Where a unit is loaded from (docs/STORAGE.md «Acceso»). `front`: from the floor cell next to each column on the
 * `facing` side; the unit's cells are map cells, solid (a rack, a belt's input). `door`: from the door cell of each
 * column, a map cell of row 0 / column 0 against `wall`; the column's cell lies one step beyond the wall, outside the map
 * (a truck). `belt`: by a conveyor belt only, from its `facing` side (its front cell is the belt's last cell); the
 * forklift never engages it (a belt's end exit, docs/CONVEYOR.md); its cell is a map cell, solid.
 */
export type StorageAccess = { kind: 'front'; facing: Facing } | { kind: 'door'; wall: WallSide } | { kind: 'belt'; facing: Facing };

/**
 * A storage unit of a level (docs/STORAGE.md «Modelo», rules 1–3): a straight run of 1‥maxColumns columns, one per
 * cell, each of 1‥maxLevels levels (its skin's row in core/storage `STORAGE_SKINS`; a stack never taller than
 * `stackLimit`; a skin with `fillToMax` gets min(maxLevels, stackLimit) levels in every column, the ones past its
 * written cues «libre», and in a stack the «libre» levels only sit above the ones with a cue: validateLevel). Level
 * data's one source of truth for storage, read as it is by every layer. The geometry of every unit: core/storage
 * (`cellOf`, `frontOf`, `facingOf`, `storageColumnsOf`, `storageSlotsOf`).
 */
export interface LevelStorage {
  /** Unique among all the level's units; generated: `idPrefix` + its number within its skin (r1, r2… / t1, t2…). */
  id: string;
  skin: StorageSkin;
  /**
   * First cell: a front unit's first own cell (the west-most of a run along x, the north-most of one along z); a door
   * unit's first door cell (the west-most of a north door, z = 0; the north-most of a west door, x = 0).
   */
  x: number;
  z: number;
  /** Columns along the run, one per cell (= columns.length). */
  w: number;
  access: StorageAccess;
  /**
   * Per column (first cell first), the cue of each level bottom → top (from `baseLevel` up): a colour, a symbol or
   * both, like a zone; null = «libre» (asks for nothing, never a target). An empty cue is always null here.
   */
  columns: (ZoneCriteria | null)[][];
  /**
   * The level of its bottom slot (docs/STORAGE.md «Nivel base»): its columns' levels are baseLevel, baseLevel + 1, …
   * (a slot's id and level, a stored box's `level`, the forks' level that reaches it). Omitted = 0, at the floor: every
   * rack and truck. A conveyor belt's input and end exit stand on its table (docs/CONVEYOR.md): at their belt's height
   * (validateLevel fills it from the belt's cells; a `.level` never writes it). Below it the unit is solid (a closed
   * base: the table under its top): the forks can still be set there with the keys, but nothing is picked or dropped
   * there and neither the tines nor a load go in; while they reach over it the forks keep their level (logic/GameState).
   */
  baseLevel?: number;
}

/**
 * A storage unit of the `front` access (a rack, a belt's input: its own map cells, loaded from the floor cell in front of
 * each column), of the `door` access (a truck: its door cells, each column's cell beyond the wall) or of the `belt`
 * access (a belt's end exit: its own map cell, fed by its belt), as the geometry and the builders of that access read it
 * (isFrontUnit / isDoorUnit / isBeltUnit).
 */
export type FrontUnit = LevelStorage & { readonly access: Extract<StorageAccess, { kind: 'front' }> };
export type DoorUnit = LevelStorage & { readonly access: Extract<StorageAccess, { kind: 'door' }> };
export type BeltUnit = LevelStorage & { readonly access: Extract<StorageAccess, { kind: 'belt' }> };

/* ------------------------------------------------------------------ */
/* Conveyor belts (docs/CONVEYOR.md)                                    */
/* ------------------------------------------------------------------ */

/**
 * The pieces a belt is built from (docs/CONVEYOR.md «Las tres piezas»): `suelo` = a flat band on a table standing on
 * the floor (its top at level 1: core/conveyors FLOOR_BELT_LEVEL), `rampa` = a ramp of two cells on the same closed base
 * that climbs to level 2, `techo` = a band at level 2 hung from thin rods, with nothing under it (T1). A belt is all
 * `suelo`, or `suelo`* → `rampa` ×2 → `techo` (one or more): it only climbs, and only once (validateLevel).
 */
export const CONVEYOR_PIECES = ['suelo', 'rampa', 'techo'] as const;
export type ConveyorPiece = (typeof CONVEYOR_PIECES)[number];

/**
 * One cell of a belt: its map cell, its piece and the height of its surface there, in levels like a storage slot's
 * (0 = the floor; a floor belt's table, 1: the floor of a rack's level-1 slot; a ceiling one, 2). On a ramp it is the
 * height at the cell's edge towards the input: 1 and 1.5 (core/beltProfile beltCellHeights: it follows from the pieces'
 * order, so validateLevel fills it in). The belt's input and end exit stand at the height of the cell next to each (their
 * units' `baseLevel`).
 */
export interface ConveyorCell {
  x: number;
  z: number;
  piece: ConveyorPiece;
  height: number;
}

/**
 * A side exit of a belt (docs/CONVEYOR.md H3): a storage unit of skin `beltOut` like the end exit (1×1, access `belt`,
 * always with a cue), beside one of the belt's cells, at that cell's height.
 */
export interface ConveyorExit {
  /** Its unit, by id (level.storage). */
  unit: string;
  /** The belt cell it opens onto: its index in `LevelConveyor.cells` (validateLevel works it out from the map). */
  cell: number;
}

/**
 * A conveyor belt (docs/CONVEYOR.md): a straight run of belt cells from its input, a storage unit of skin `beltIn`
 * (a 1×1 «libre» unit loaded from its front, the side away from the belt, at the belt's height: a rack's level-1 slot
 * for a floor belt), to its end exit, a unit of skin `beltOut` (a 1×1 unit with a cue or «libre», access `belt`: only
 * the belt fills it), at the belt's height too. A box set down on the input rides the belt into its first free side exit
 * (H3) whose cue fits it, in belt order, or else into the end exit (core/conveyors `beltRoute`). Its button (H2), if it
 * has one, runs it in reverse: the last box that reached one of its exits without being locked there comes back to its
 * input.
 */
export interface LevelConveyor {
  /** c1, c2… in the order of the inputs (generated), or the belt's own. */
  id: string;
  /** Its input and its end exit, by unit id (level.storage). */
  input: string;
  output: string;
  /** Its belt cells in order, from the one next to the input to the one next to the end exit (at least one). */
  cells: ConveyorCell[];
  /** Its side exits (H3) in belt order, at most one per belt cell. Omitted = none. */
  exits?: ConveyorExit[];
  /**
   * Its button (docs/CONVEYOR.md, H2 / H2b): a map cell of its own, a pad on the floor in the belt's identity colour
   * with a back arrow on it. Floor the forklift drives onto (never an obstacle) where no box ever rests; standing on it
   * (its body centre inside, any heading), the action presses it. Omitted = no button (at most one per belt).
   */
  button?: CellPos;
}

/**
 * The tips a level may give (`ayuda:` in a `.level`), in canonical order: `forks`, raising and lowering them with F / V
 * the first time the forklift works at a storage column; `camera`, turning it with Q / E as the level starts.
 */
export const LEVEL_TIPS = ['forks', 'camera'] as const;
export type LevelTip = (typeof LEVEL_TIPS)[number];

export interface LevelData {
  id: string;
  /** Sort key. Levels are played in ascending order. */
  order: number;
  /** Internal / completion-card name (never drawn in the 3D world). */
  name: string;
  size: { width: number; depth: number };
  forklift: { x: number; z: number; /** degrees, 0 = facing +Z */ heading: number };
  boxes: LevelBox[];
  zones: LevelZone[];
  shelves: LevelShelf[];
  /**
   * Storage units (docs/STORAGE.md): storage racks (docs/RACKS.md), then dock trucks (docs/DOCKS.md) — skin by skin in
   * `STORAGE_SKINS` order, each skin in legend order (rule 12: the order of box ids, targets, snapshot and solver
   * positions). Omitted when the level has none (validateLevel never adds an empty list, so the levels without storage
   * are exactly as before). A level with storage follows the target rules (destined boxes, locks, soft buzz: core/storage
   * `hasStorage`).
   */
  storage?: LevelStorage[];
  /**
   * Conveyor belts (docs/CONVEYOR.md), in the order of their inputs (storage order). Omitted when the level has none
   * (validateLevel never adds an empty list). Their inputs and end exits are units of `storage`.
   */
  conveyors?: LevelConveyor[];
  decor: {
    plants: LevelPlant[];
    windows: LevelWindow[];
  };
  /**
   * Tallest stack allowed (boxes per cell). Omitted in the raw level: gameConfig `stack.maxHeight` when the level uses
   * stacking (a recipe longer than 1 or a stacked start), else 1 — classic levels never stack.
   * validateLevel always fills it; hand-built LevelData without it counts as 1.
   */
  stackLimit?: number;
  /**
   * The tips Toro gives here (game/tips.ts), where the level first needs them; in LEVEL_TIPS order. Omitted when it
   * gives none (validateLevel never adds an empty list).
   */
  tips?: LevelTip[];
  /** Theme id registered in src/themes (checked by src/integration/themes.test.ts). Defaults to 'default'. */
  theme: string;
}

/* ------------------------------------------------------------------ */
/* Runtime state (owned by logic, read by render / audio / game)       */
/* ------------------------------------------------------------------ */

/**
 * The two tines of the forks, as the render draws them (render/builders/forklift) and the logic meets them (the empty
 * tines against a solid base, docs/STORAGE.md «Nivel base»): their tips reach `tip` box sizes past the fork point (the
 * centre of a carried box, forkReach ahead of the body); each is `width` wide, centred `spread` to either side of the
 * heading.
 */
export const TINES = { tip: 0.38, spread: 0.15, width: 0.076 } as const;

export interface ForkliftState {
  /** Center of the body collider, world units. */
  pos: Vec2;
  /** Radians. forward = (sin h, cos h). */
  heading: number;
  /** Signed scalar speed along forward, units / s. */
  speed: number;
  /** Current fork height 0 (down) … 1 (carrying height). Animated by logic. */
  forkLift: number;
  /**
   * Extra carriage height in stack levels (0 = floor, 1 = on top of one box, …), continuous while it moves.
   * Rises toward the drop height (carrying) or the target box's level (empty), and early enough to clear any floor
   * stack the load or the forks are over or about to reach (they never sink into one). At a storage column (any unit:
   * its forks go by the keys, docs/STORAGE.md rule 9) it goes to the level selected there (`hint.storage.level`; level
   * n sits at height n, a shelf's or a stack's). Animated by logic; 0 in classic levels.
   */
  forkHeight: number;
  /** Id of the box on the forks, or null. */
  carrying: string | null;
  /** Accumulated wheel rotation (radians) for visuals. */
  wheelSpin: number;
  /** -1 … 1, current turning intent (visual steer of rear wheels, body lean). */
  steer: number;
  /**
   * Backing up: the one signal the reverse beeper and the beacon on the roof follow, so the beep and the light switch
   * on and off on the same frames (core/reversing: latched with hysteresis on speed / maxSpeed; B and M never touch
   * it). Logic sets it every step; a hand-built state may omit it (reads as false).
   */
  reversing?: boolean;
}

export interface BoxState {
  id: string;
  color: ColorId;
  /** Symbol on the lid (its level entry, else its colour's canonical one). */
  symbol: SymbolId;
  kind: BoxKind;
  /** World position of the box center on the floor plane. While carried it follows the forks. */
  pos: Vec2;
  /**
   * Grid cell when resting (on the floor, on a stack; in storage its column's cell: a rack's own cell, a truck's bed
   * cell outside the map beyond the dock door), null while carried.
   */
  cell: CellPos | null;
  /** Height in its stack: 0 = on the floor, 1 = on one box, … ; in storage, its level there (0 while carried). */
  level: number;
  carried: boolean;
  /** Zone the box is resting on (accepting it or not), or null. */
  zoneId: string | null;
  /**
   * The storage slot the box rests in, in any skin (docs/STORAGE.md: StorageSlotState.id, `${unitId}:${column}:${level}`:
   * a rack slot, a truck level), else null (always null in levels without storage). `cell` is then its column's cell and
   * `level` its level there (zoneId null).
   */
  slotId: string | null;
  /**
   * True when resting on a zone and the stack from the floor up to this box fits it so far: the bottom box accepted
   * by the zone (core/sorting `accepts`), every box above it of the colour its recipe asks for there. In levels with
   * storage: the box rests alone on its zone, or in its storage slot, and is the destined one (zone / slot
   * `satisfied`).
   */
  correct: boolean;
  /**
   * Levels with storage: true while the box rests on its destined zone or storage slot (docs/STORAGE.md rule 5; the
   * target is `satisfied`). A locked box is done: it can no longer be picked up (the action there gives the gentle
   * `actionIdle`) and nothing can be dropped or stacked on it — except in a stack (a truck bed column), where the next
   * level can still be loaded on top of it. Always false in levels without storage.
   */
  locked: boolean;
}

export interface ZoneState {
  id: string;
  /**
   * Pad colour: the zone's colour criterion (= `accepts.color`), or null for a neutral pad (a zone that asks for a
   * symbol only). Display only: whether a box fits is always decided by `accepts` (core/sorting).
   */
  color: ColorId | null;
  /** What the zone asks of its box (the bottom box of a stack zone): a colour, a symbol, or both. */
  accepts: ZoneCriteria;
  cell: CellPos;
  pos: Vec2;
  /**
   * The colour of each box the zone holds when done, bottom → top (length 1 = a single-box zone). The bottom box
   * answers to `accepts`, so its entry is only the colour criterion (null when the zone asks no colour); boxes above
   * it follow this colour recipe.
   */
  recipe: (ColorId | null)[];
  /** Box ids resting on this zone, bottom → top. */
  stack: string[];
  /** Top box resting on this zone (accepted or not), or null. */
  occupiedBy: string | null;
  /**
   * True when the zone holds exactly what it asks for: an accepted bottom box and, above it, the recipe's colours.
   * Levels with storage: exactly one box, of the `destined` kind (a box that merely fits `accepts` leaves it neutral).
   */
  satisfied: boolean;
  /**
   * Colour the zone needs next while its stack is a correct, unfinished prefix, else null (also null for an empty
   * zone that asks no colour). Whether the zone would take a given box next: core/sorting `takesNext`.
   */
  next: ColorId | null;
  /**
   * Levels with storage: the kind of box the level's unique solution puts here (docs/STORAGE.md rule 4); only that one
   * satisfies it. null in levels without storage (satisfied by `accepts`, as always).
   */
  destined: ColorSymbol | null;
}

/**
 * One storage slot (docs/STORAGE.md «Modelo»): one level of one column of one storage unit, in any skin (a rack slot,
 * a truck level), in GameSnapshot.storageSlots: unit by unit (rule 12: racks, then trucks), column by column, bottom →
 * top (core/storage `storageSlotsOf`). How its levels hold boxes is its skin's support (core/storage
 * `STORAGE_SKINS[skin].support`): on shelves each level is a slot apart; in a stack the boxes sit on each other from
 * the bottom up (the levels below an occupied one are occupied). Whether a carried box fits its cue (what breathes):
 * core/sorting `cueFits`; whether it is the destined one (what lights it): `isDestined`.
 */
export interface StorageSlotState {
  /** `${unitId}:${column}:${level}` (core/storage `slotIdOf`, the same form in every skin). */
  id: string;
  unitId: string;
  skin: StorageSkin;
  /** Column along the unit (0 = its first cell, see LevelStorage). */
  column: number;
  /**
   * Height: its unit's base level (LevelStorage.baseLevel) + its place in the column; 0 = the floor level (a rack's
   * bottom slot, a truck's bed), a floor belt's input and end exit 1 (on its table). The fork level that reaches it and
   * the box's `level` in it.
   */
  level: number;
  /**
   * Its column's cell: a rack's own cell (inside the map, solid), a truck's bed cell (OUTSIDE the map, one step beyond
   * the wall from its door cell: a north dock { x, z: -1 }, a west dock { x: -1, z }). Boxes stored there carry it.
   */
  cell: CellPos;
  /**
   * Where the forklift stands, facing the column, to load or unload it: the floor cell in front of a rack column, a
   * truck column's door cell (row 0 / column 0, against the wall).
   */
  front: CellPos;
  /** The side it is loaded from (a truck's: TRUCK_FACING[wall]). */
  facing: Facing;
  /** World position of the centre of `cell`. */
  pos: Vec2;
  /**
   * The level's cue (a rack slot's back panel, a cell of the sign above a dock door): a colour, a symbol or both; null =
   * «libre» (plain storage, never a target; in a stack only above the levels with a cue).
   */
  accepts: ZoneCriteria | null;
  /** The kind of box the level's unique solution puts here; null for a «libre» slot. Only it lights the slot. */
  destined: ColorSymbol | null;
  /** Box resting at this level, or null. */
  occupiedBy: string | null;
  /**
   * Holds its destined box (never true for a «libre» slot); in a stack also every level below it is satisfied (a
   * column is right from the bottom up). Its box is then locked; in a stack the level above can still be loaded.
   */
  satisfied: boolean;
  /**
   * Loading its destined box now satisfies it (docs/STORAGE.md rule 8): on shelves, empty; in a stack, the lowest empty
   * level of its column (where the next box loaded there lands) with every level below it satisfied. Only for the
   * light (the target hints, the drop preview's tone), never for whether a drop is allowed.
   */
  loadable: boolean;
}

/**
 * Levels with storage (docs/STORAGE.md): the storage column the forklift works at and the level chosen there, in any
 * skin (`skin`; its support, core/storage `STORAGE_SKINS[skin].support`, says how the forks reach that level: a shelf's
 * height, dims `rackSlotY`, or a stack level). The forks go by the keys at every unit (F / V, the mouse wheel, gamepad
 * X / B: rule 9): it is there while the forklift faces the column or is still held at it (and does not lift a floor
 * box there), the level being the one selected.
 */
export interface StorageHint {
  unitId: string;
  skin: StorageSkin;
  column: number;
  /**
   * Levels the forks can be set to there: from 0 up to its top slot (a rack's 1–3 slots, a truck's 1–2 levels; a
   * floor belt's input 2: its table's face below its base level, then its one slot on the table top).
   */
  levels: number;
  /** The level chosen (0 = bottom): the one selected with F / V (the forks go there and pick / drop act on it). */
  level: number;
  /**
   * The slot at that level, or null below its unit's base level (LevelStorage.baseLevel: a belt's table face, solid;
   * nothing to pick or drop there, the load meets it like a full rack slot).
   */
  slotId: string | null;
  /**
   * Empty forks: the action lifts the box at that level (also `targetBoxId`; in a stack only its top box). Carrying:
   * the action drops the box into it (`dropCell` = the column's cell, `dropLevel` = the level; in a stack only its next
   * free level).
   */
  ready: boolean;
}

/**
 * What a conveyor belt is doing (docs/CONVEYOR.md): `idle` (nothing on it, a box waiting on its input because its end
 * exit is full, or one its button brought back), `settling` (a box just set down on its input about to ride, or its
 * button just pressed: the box at its exit about to ride back) or `running` (carrying it, either way: `direction`).
 */
export type ConveyorPhase = 'idle' | 'settling' | 'running';

/** One conveyor belt, live (GameSnapshot.conveyors, in level.conveyors order): what the render and the tests read. */
export interface ConveyorState {
  /** Its LevelConveyor id. */
  id: string;
  phase: ConveyorPhase;
  /**
   * The box settling on its input or riding it (either way), else null (a box merely resting on the input or at an
   * exit is not on its way).
   */
  boxId: string | null;
  /**
   * The exit slot that box rides to, or comes back from (H3: its route, chosen as it is set down on the input); absent
   * while `boxId` is null.
   */
  exitSlotId?: string;
  /**
   * 0‥1: where the box is along its route while running (0 = the input's centre, 1 = its exit's), from 0 up going
   * forward, from 1 down going back; 0 otherwise.
   */
  progress: number;
  /** Its surface is moving (phase `running`): its stripes slide. */
  running: boolean;
  /**
   * Which way it runs, or is about to (H2): 1 forward, from its input to its exit; −1 in reverse, its button bringing a
   * box back to its input. 1 at rest.
   */
  direction: 1 | -1;
  /**
   * Distance (cells) its surface has moved since the level started, signed: forward adds, in reverse it goes back. The
   * stripes slide by it, so they slide backwards while it returns a box.
   */
  travel: number;
  /**
   * Its button (H2; always 0 without one): every press so far, and of those the accepted ones (the belt ran back). The
   * render dips its pad on an accepted press and flashes it, muted, on a refused one (H2b); it lights it while the belt
   * runs back (H2c: `direction` −1).
   */
  presses: number;
  accepted: number;
  /**
   * How the box on it lies (T1), only on a belt with a ramp and only meant while `boxId` is set, from the moment it is
   * set down (or its button pressed) until it rests in a slot again: the render draws it there instead of at its slot's
   * height. The same object all along, written in place.
   */
  readonly ride?: BeltRide;
}

/** A box riding a belt with a ramp (ConveyorState.ride): `pos` in BoxState stays where it is on the map. */
export interface BeltRide {
  /** Height (u) of the centre of its bottom. */
  y: number;
  /** Its tilt (rad): its side towards the exit up. 0 off the ramp. */
  pitch: number;
  /** The belt's way over the map, towards its exit (unit vector), whichever way it runs. */
  readonly dx: number;
  readonly dz: number;
}

/**
 * Why a press of a belt's button did nothing (docs/CONVEYOR.md H2; GameEvent `beltButton`), checked in this order:
 * `busy` = a box settling or riding on it; `input` = a box resting on its input (the one coming back needs its slot);
 * `forks` = the tines or the carried load occupy its input's slot (H2c: in its cell at its level or higher, over its
 * table top, where the box would land); `nothing` = no box to bring back (none rests at one of its exits without being
 * locked there).
 */
export type BeltButtonRefusal = 'busy' | 'input' | 'forks' | 'nothing';

/** Guidance the render layer uses to teach through design (no text). */
export interface InteractionHint {
  /** Box that would be picked up if the action were pressed now. */
  targetBoxId: string | null;
  /**
   * While carrying: the cell the box would be dropped on (null if nowhere valid; into storage its column's cell: a rack
   * cell, or a truck's bed cell outside the map).
   */
  dropCell: CellPos | null;
  /** While carrying: the zone at dropCell, if any. */
  dropZoneId: string | null;
  /** While carrying: height the box would land at on dropCell (0 = floor, 1 = on one box, …; a storage level). */
  dropLevel: number;
  /** Levels with storage: the column worked at and the level chosen there (StorageHint), else null (always without). */
  storage: StorageHint | null;
  /**
   * Levels with a belt button (docs/CONVEYOR.md H2; absent in every other level, so their hint is as it always was): the
   * id of the belt whose button the action presses now (H2b: the forklift stands on its pad, the forks empty or
   * carrying), else null. While it is set nothing is picked or dropped: the action is the press.
   */
  button?: string | null;
}

export interface GameSnapshot {
  level: LevelData;
  forklift: ForkliftState;
  boxes: BoxState[];
  zones: ZoneState[];
  /** Every storage slot (docs/STORAGE.md), in core/storage `storageSlotsOf` order; empty in levels without storage. */
  storageSlots: StorageSlotState[];
  /** Every conveyor belt (docs/CONVEYOR.md), in level.conveyors order; empty in levels without belts. */
  conveyors: ConveyorState[];
  hint: InteractionHint;
  completed: boolean;
  /** Targets currently satisfied / total: the zones, plus the storage slots with a cue in levels with storage. */
  progress: { satisfied: number; total: number };
  /**
   * Box moves so far this attempt (the optional move counter): one per box picked up and put down somewhere else,
   * the same count as the solver's «movimientos» metric (src/data/levels/solver.ts), so it compares with
   * levelMinimum() (src/data/levels/minimums.ts). Putting a box back exactly where it was picked up (same cell and
   * height, same rack slot) counts nothing. Counted on the drop (before its boxDropped event); 0 on a fresh GameState
   * (level load, restart).
   */
  moves: number;
}

/** Per-frame input, already converted to world space by the Game orchestrator. */
export interface InputFrame {
  /** Desired move direction in world XZ. Length 0 … 1 (analog-friendly). */
  move: Vec2;
  /**
   * Vehicle-relative control (keyboard mapping 'vehicle'): `throttle` −1 … 1 drives forward / in reverse along the
   * forklift's own heading, `steer` −1 … 1 turns it (+1 = left, i.e. heading increases). When non-zero it takes
   * precedence over `move`. Optional: omitted means no vehicle input.
   */
  drive?: { throttle: number; steer: number };
  /** True only on the frame the action button was pressed (edge). */
  actionPressed: boolean;
  /**
   * Edge: fork one level up (+1: F, mouse wheel up, gamepad X) or down (−1: V, wheel down, gamepad B). Acts only at a
   * storage column (every unit: docs/STORAGE.md rule 9); elsewhere the fork height is automatic, as on the floor.
   * Optional: omitted = 0.
   */
  forkStep?: -1 | 0 | 1;
}

/**
 * Events produced by GameState.update(). Consumed by render (feedback), audio and game/UI. Storage slots (docs/
 * STORAGE.md, any skin) only add optional fields, present only when the event is about one: its id (`fromSlotId`,
 * `slotId`) and, with it, the skin of its unit (`skin`: how it sounds and looks: core/storage `STORAGE_SKINS[skin]`), so
 * events in levels without storage are exactly as before.
 */
export type GameEvent =
  | { type: 'firstInput' }
  | {
      type: 'boxPicked';
      boxId: string;
      fromZoneId: string | null;
      /** Height it was lifted from (a storage level: a rack slot's, a truck level). */
      level: number;
      /** The storage slot it was lifted from (only then present; `fromZoneId` null). */
      fromSlotId?: string;
      /** The skin of that slot's unit (present with `fromSlotId`). */
      skin?: StorageSkin;
    }
  | {
      type: 'boxDropped';
      boxId: string;
      cell: CellPos;
      /** Zone it landed on; null on plain floor and in storage. */
      zoneId: string | null;
      /** Height it landed at (0 = floor; a storage level: a rack slot's, a truck level). */
      level: number;
      /**
       * This drop completed its zone: a single-box zone now holds a box it accepts (classic: one of its colour), a
       * stack zone its recipe. Levels with storage: its zone or storage slot is now satisfied (holds its destined box;
       * in a stack, on satisfied levels).
       */
      correct: boolean;
      /**
       * Recipe length of that zone (1 = classic zone), 0 when not on a zone. In storage: 1 in a slot with a cue, 0 in a
       * «libre» one (any skin).
       */
      recipeLength: number;
      /** 1-based count of satisfied zones (and storage slots) after this drop (for rising chimes). */
      satisfiedCount: number;
      total: number;
      /** The storage slot it landed in (only then present; `cell` is its column's cell, outside the map on a truck). */
      slotId?: string;
      /** The skin of that slot's unit (present with `slotId`). */
      skin?: StorageSkin;
      /**
       * Levels with storage only: true when the box landed on a target it does not satisfy — a floor zone or a storage
       * slot with a cue (a trap box that fits the cue included; in a stack also on top of a level that is not
       * satisfied). Absent otherwise: its destined target (`correct`), a «libre» slot, plain floor, and every drop in
       * levels without storage.
       */
      wrongTarget?: boolean;
    }
  /** Action pressed but nothing to do (no box in reach / no free cell). Feedback must stay gentle. */
  | { type: 'actionIdle'; carrying: boolean }
  /**
   * A satisfied zone stopped being satisfied (its box lifted, or one stacked on top). Neutral, never negative. For a
   * storage slot (its box lifted), `zoneId` is null and `slotId` names the slot, `skin` its unit's skin (never emitted
   * while a satisfied box is locked: docs/STORAGE.md rule 5).
   */
  | { type: 'zoneReleased'; zoneId: string | null; boxId: string; slotId?: string; skin?: StorageSkin }
  /**
   * Lifting a box (`boxId`) off a zone left it satisfied again: the wrong box on top came off (stacking levels
   * only). Positive, like a completing drop; the counts are as in boxDropped.
   */
  | {
      type: 'zoneRestored';
      zoneId: string;
      boxId: string;
      /** Recipe length of that zone. */
      recipeLength: number;
      /** 1-based count of satisfied zones after this pick (for rising chimes). */
      satisfiedCount: number;
      total: number;
    }
  /**
   * Conveyor belts (docs/CONVEYOR.md): belt `conveyorId` starts carrying `boxId` from its input (the box has settled
   * there), or with `reverse` (H2: its button) back from its exit to its input. The run lasts `runSec`, easing in and
   * out over `rampSec` at each end: the audio's hum follows it. `reverse` is absent on a forward run.
   */
  | { type: 'beltStarted'; conveyorId: string; boxId: string; runSec: number; rampSec: number; reverse?: boolean }
  /**
   * The box riding belt `conveyorId` starts turning off it into its side exit (H3: `slotId`), once per forward ride (a
   * box its button brings back makes none): the audio's soft «clac».
   */
  | { type: 'beltDiverted'; conveyorId: string; boxId: string; slotId: string }
  /**
   * The box reached its exit, the belt's end one or a side one (H3), and rests in its slot (`slotId`, of a unit of skin
   * `skin`): no box move (the move counter counted the drop on the input). `correct` = that slot is now satisfied (its
   * destined box, which locks there); `wrongTarget` = a slot with a cue it does not satisfy (the soft buzz; absent
   * otherwise, e.g. a «libre» end exit). The counts are as in boxDropped.
   */
  | {
      type: 'beltDelivered';
      conveyorId: string;
      boxId: string;
      slotId: string;
      skin: StorageSkin;
      correct: boolean;
      /** 1 for an exit with a cue, 0 for a «libre» one. */
      recipeLength: number;
      satisfiedCount: number;
      total: number;
      wrongTarget?: boolean;
    }
  /**
   * A box was set down on the input of belt `conveyorId` with no route (its end exit full, and no free side exit whose cue
   * fits it: core/conveyors beltRoute): it stays there (pickable again) and the soft wrong-target buzz says so (after
   * its boxDropped, in the same frame). Nothing visual.
   */
  | { type: 'beltBlocked'; conveyorId: string; boxId: string }
  /**
   * The action pressed the button of belt `conveyorId` (docs/CONVEYOR.md H2: standing on its pad, H2b; empty forks or
   * carrying). No box move. Accepted: the belt runs in reverse (after CONVEYOR.pressSec: beltStarted with `reverse`) and
   * brings `boxId`, the last box that reached one of its exits without being locked there (from slot `fromSlotId`), back
   * to its input (beltReturned). Refused (`reason`: BeltButtonRefusal): nothing moves, a soft «no».
   */
  | { type: 'beltButton'; conveyorId: string; accepted: true; boxId: string; fromSlotId: string }
  | { type: 'beltButton'; conveyorId: string; accepted: false; reason: BeltButtonRefusal }
  /**
   * The box the button of belt `conveyorId` sent back rests on its input again (`slotId`, a unit of skin `skin`, at
   * `level`), a box like any other there: pickable at that level. No box move, no target: «Quedan N» and the progress
   * stay as they were.
   */
  | { type: 'beltReturned'; conveyorId: string; boxId: string; slotId: string; skin: StorageSkin; level: number }
  | { type: 'levelComplete' };

export type GameEventType = GameEvent['type'];

/* ------------------------------------------------------------------ */
/* Helpers (pure, shared)                                              */
/* ------------------------------------------------------------------ */

export function cellToWorld(cell: CellPos, size: { width: number; depth: number }): Vec2 {
  return { x: cell.x + 0.5 - size.width / 2, z: cell.z + 0.5 - size.depth / 2 };
}

export function worldToCell(p: Vec2, size: { width: number; depth: number }): CellPos {
  return { x: Math.floor(p.x + size.width / 2), z: Math.floor(p.z + size.depth / 2) };
}

export function cellKey(c: CellPos): string {
  return `${c.x},${c.z}`;
}

export function forwardOf(heading: number): Vec2 {
  return { x: Math.sin(heading), z: Math.cos(heading) };
}

/** A storage unit of the `front` access (a rack) / of the `door` access (a truck): see FrontUnit, DoorUnit. */
export function isFrontUnit(unit: LevelStorage): unit is FrontUnit {
  return unit.access.kind === 'front';
}

export function isDoorUnit(unit: LevelStorage): unit is DoorUnit {
  return unit.access.kind === 'door';
}

export function isBeltUnit(unit: LevelStorage): unit is BeltUnit {
  return unit.access.kind === 'belt';
}
