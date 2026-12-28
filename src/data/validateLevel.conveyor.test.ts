import { describe, expect, it } from 'vitest';
import { validateLevel } from './validateLevel';

/*
 * validateLevel with conveyor belts (docs/CONVEYOR.md «Datos y validación»): a belt (`conveyors[i]`) links its input (a
 * storage unit of skin beltIn, «libre», loaded from its front) and its end exit (skin beltOut, access `belt`) through
 * its cells, floor pieces (a table at level 1, its height, H1b) or, to climb (T1), floor pieces, a ramp of two and a
 * ceiling run at level 2, in one straight run, both ends facing away from it and standing on it (their units' base
 * level: the belt's height there); its cells are obstacles of
 * their own, and a belt starts empty. Raw objects, as a JSON level would give them; the .level side (and its Spanish
 * messages) is in asciiLevel.conveyor.test.ts.
 */

type Raw = Record<string, unknown>;

/**
 * A 7×5 warehouse: a belt along the west wall from its input (0,2) north over one floor cell (0,1) to its end exit (0,0),
 * «azul»; a mint zone; blue ● for the end exit, mint ▲ for the zone.
 */
function base(): Raw {
  return {
    id: 'cinta',
    order: 1,
    name: 'Cinta',
    size: { width: 7, depth: 5 },
    forklift: { x: 3, z: 4, heading: 180 },
    boxes: [
      { id: 'b1', color: 'blue', symbol: 'circle', x: 3, z: 2 },
      { id: 'b2', color: 'mint', symbol: 'triangle', x: 5, z: 3 },
    ],
    zones: [{ id: 'z1', color: 'mint', x: 5, z: 1 }],
    shelves: [],
    storage: [
      { skin: 'beltIn', x: 0, z: 2, access: { kind: 'front', facing: 'south' }, columns: [[null]] },
      { skin: 'beltOut', x: 0, z: 0, access: { kind: 'belt', facing: 'south' }, columns: [[{ color: 'blue' }]] },
    ],
    conveyors: [{ input: 'e1', output: 's1', cells: [{ x: 0, z: 1 }] }],
    decor: { plants: [], windows: [] },
    stackLimit: 1,
  };
}

const units = (raw: Raw) => raw.storage as Raw[];
const belt = (raw: Raw, i = 0) => (raw.conveyors as Raw[])[i];
const cells = (raw: Raw) => belt(raw).cells as Raw[];
const fails = (raw: Raw) => {
  try {
    validateLevel(raw, 'x');
  } catch (e) {
    return (e as Error).message.replace(/^\[x\] /, '');
  }
  return null;
};
/** The base level changed by `edit`, then validated: its error, or null. */
const failsWith = (edit: (raw: Raw) => void) => {
  const raw = base();
  edit(raw);
  return fails(raw);
};

describe('validateLevel: conveyor belts', () => {
  it('fills the defaults (units e1 / s1 on the belt, belt c1, floor pieces at level 1) and keeps `conveyors` right after `storage`', () => {
    const level = validateLevel(base(), 'x');
    // Both ends stand on the belt's table: their base level is its height (a .level never writes it).
    expect(level.storage).toStrictEqual([
      { id: 'e1', skin: 'beltIn', x: 0, z: 2, w: 1, access: { kind: 'front', facing: 'south' }, columns: [[null]], baseLevel: 1 },
      { id: 's1', skin: 'beltOut', x: 0, z: 0, w: 1, access: { kind: 'belt', facing: 'south' }, columns: [[{ color: 'blue' }]], baseLevel: 1 },
    ]);
    expect(level.conveyors).toStrictEqual([{ id: 'c1', input: 'e1', output: 's1', cells: [{ x: 0, z: 1, piece: 'suelo', height: 1 }] }]);
    expect(Object.keys(level)).toEqual(['id', 'order', 'name', 'size', 'forklift', 'boxes', 'zones', 'shelves', 'storage', 'conveyors', 'decor', 'stackLimit', 'theme']);
    // It gives a level back as it is; one without belts has no `conveyors` at all.
    expect(validateLevel(structuredClone(level), 'x')).toStrictEqual(level);
    const plain = validateLevel({ ...base(), storage: undefined, conveyors: undefined, boxes: [{ id: 'b1', color: 'mint', symbol: 'triangle', x: 5, z: 3 }] }, 'x');
    expect(plain).not.toHaveProperty('conveyors');
    expect(plain).not.toHaveProperty('storage');
  });

  it('the pieces of a floor belt: a table at level 1', () => {
    expect(failsWith((raw) => (cells(raw)[0].piece = 'escalera'))).toBe('conveyors[0].cells[0].piece must be suelo, rampa, techo');
    for (const height of [0, 2])
      expect(failsWith((raw) => (cells(raw)[0].height = height))).toBe(
        `conveyors[0].cells[0] has height ${height}: a floor belt («suelo») is a table at level 1 (the floor of a rack's level-1 slot)`,
      );
    expect(failsWith((raw) => (cells(raw)[0].height = 1))).toBeNull();
    expect(failsWith((raw) => (belt(raw).cells = []))).toBe('conveyors[0] needs at least one belt cell between its input and its end exit');
  });

  it('a belt\'s input and end exit stand on it: their base level is its height there, never another; every other unit stands at the floor', () => {
    // Given as it is (validateLevel gives a level back), fine; any other value, refused.
    expect(failsWith((raw) => (units(raw)[0].baseLevel = 1))).toBeNull();
    expect(failsWith((raw) => (units(raw)[1].baseLevel = 0))).toBe("beltExits[0].baseLevel must be 1: a belt's input and end exit stand at their belt's height");
    expect(failsWith((raw) => (units(raw)[0].baseLevel = 2))).toBe("beltInputs[0].baseLevel must be 1: a belt's input and end exit stand at their belt's height");
    const rack = { skin: 'rack', x: 6, z: 2, access: { kind: 'front', facing: 'west' }, columns: [[null]] };
    const withRack = (baseLevel?: number) => failsWith((raw) => (raw.storage = [...units(raw), { ...rack, ...(baseLevel === undefined ? {} : { baseLevel }) }]));
    expect(withRack()).toBeNull();
    expect(withRack(0)).toBeNull();
    expect(withRack(1)).toBe('racks[0].baseLevel must be 0: only a conveyor belt\'s input and end exit stand above the floor');
    // A rack keeps no base level in the level (0, the floor: omitted), a belt's ends keep theirs.
    const level = validateLevel({ ...base(), storage: [...units(base()), { ...rack, baseLevel: 0 }] }, 'x');
    expect(level.storage!.map((u) => [u.id, u.baseLevel])).toEqual([
      ['r1', undefined],
      ['e1', 1],
      ['s1', 1],
    ]);
    expect(level.storage![0]).not.toHaveProperty('baseLevel');
  });

  it('one straight run: input, cells and end exit one cell apart, always the same way; both ends facing away from the belt', () => {
    expect(failsWith((raw) => (cells(raw)[0].x = 1))).toBe('conveyors[0] is not a straight run from its input to its end exit at 1,1');
    expect(
      failsWith((raw) => {
        units(raw)[1].x = 1;
        units(raw)[1].z = 1;
      }),
    ).toBe('conveyors[0] is not a straight run from its input to its end exit at 1,1');
    expect(failsWith((raw) => (units(raw)[0].access = { kind: 'front', facing: 'north' }))).toBe(
      'beltInputs[0] must face south: a belt input is loaded from the side away from its belt',
    );
    expect(failsWith((raw) => (units(raw)[1].access = { kind: 'belt', facing: 'north' }))).toBe(
      "beltExits[0] must face south: a belt's end exit takes its box from the belt's last cell",
    );
    // Each skin has its access.
    expect(failsWith((raw) => (units(raw)[0].access = { kind: 'belt', facing: 'south' }))).toBe('beltInputs[0].access.kind must be "front": the access of a belt input');
    expect(failsWith((raw) => (units(raw)[1].access = { kind: 'front', facing: 'south' }))).toBe('beltExits[0].access.kind must be "belt": the access of a belt exit');
  });

  it('the input is «libre» with room in front; both ends belong to exactly one belt, of the right skins', () => {
    expect(failsWith((raw) => (units(raw)[0].columns = [[{ color: 'blue' }]]))).toBe('beltInputs[0] asks for a cue: a belt input is «libre» (any box set down there rides its belt)');
    expect(failsWith((raw) => (raw.decor = { plants: [{ x: 0, z: 3 }], windows: [] }))).toBe(
      'beltInputs[0] column 0 has no room in front: cell 0,3 is a wall, a shelf, a plant or another rack',
    );
    expect(failsWith((raw) => (belt(raw).input = 'e9'))).toBe('conveyors[0].input "e9" is not a belt input (a storage unit of skin beltIn)');
    expect(failsWith((raw) => (belt(raw).output = 'e1'))).toBe('conveyors[0].output "e1" is not a belt exit (a storage unit of skin beltOut)');
    expect(failsWith((raw) => (raw.conveyors = []))).toBe("beltInputs[0] belongs to no conveyor: a belt's input and end exit come with their belt");
    expect(failsWith((raw) => (raw.conveyors = [belt(raw), { ...belt(raw) }]))).toBe('beltInputs[0] belongs to conveyors[0] and to conveyors[1]: every belt has its own input and exits');
    expect(failsWith((raw) => (raw.conveyors = [{ ...belt(raw), id: 'k' }, { ...belt(raw), id: 'k' }]))).toBe('duplicate conveyor id "k"');
  });

  it('its cells are obstacles of their own, and a belt starts empty', () => {
    expect(failsWith((raw) => (raw.decor = { plants: [{ x: 0, z: 1 }], windows: [] }))).toBe('conveyors[0] overlaps another obstacle at 0,1');
    expect(failsWith((raw) => ((raw.boxes as Raw[])[0] = { id: 'b1', color: 'blue', symbol: 'circle', x: 0, z: 1 }))).toBe('box "b1" is inside an obstacle');
    expect(failsWith((raw) => ((raw.zones as Raw[])[0] = { id: 'z1', color: 'mint', x: 0, z: 1 }))).toBe('zone "z1" is inside an obstacle');
    expect(failsWith((raw) => (raw.forklift = { x: 0, z: 1, heading: 0 }))).toBe('forklift starts inside an obstacle');
    expect(failsWith((raw) => ((raw.boxes as Raw[])[0] = { id: 'b1', color: 'blue', symbol: 'circle', x: 0, z: 2, level: 0 }))).toBe(
      'box "b1" starts on beltInputs[0]: a conveyor belt starts empty (a box rides it once set down on its input)',
    );
    expect(failsWith((raw) => ((raw.boxes as Raw[])[0] = { id: 'b1', color: 'blue', symbol: 'circle', x: 0, z: 0, level: 0 }))).toBe(
      'box "b1" starts on beltExits[0]: a conveyor belt starts empty (a box rides it once set down on its input)',
    );
  });

  it('its button (H2b): a pad on a floor cell of its own, never where a unit is loaded from, driven onto from a free cell beside it; nothing that holds a box starts on it', () => {
    // Beside the input (1,2): kept as given, the level given back as it is.
    const withButton = () => {
      const raw = base();
      belt(raw).button = { x: 1, z: 2 };
      return raw;
    };
    const level = validateLevel(withButton(), 'x');
    expect(level.conveyors).toStrictEqual([{ id: 'c1', input: 'e1', output: 's1', cells: [{ x: 0, z: 1, piece: 'suelo', height: 1 }], button: { x: 1, z: 2 } }]);
    expect(validateLevel(structuredClone(level), 'x')).toStrictEqual(level);
    expect(validateLevel(base(), 'x').conveyors![0]).not.toHaveProperty('button');
    const failsWithButton = (edit: (raw: Raw) => void) => {
      const raw = withButton();
      edit(raw);
      return fails(raw);
    };
    expect(failsWithButton((raw) => (belt(raw).button = { x: 1.5, z: 2 }))).toBe('conveyors[0].button.x must be an integer');
    expect(failsWithButton((raw) => (belt(raw).button = { x: 7, z: 2 }))).toBe('conveyors[0].button leaves the warehouse at 7,2');
    expect(failsWithButton((raw) => (belt(raw).button = { x: 0, z: 1 }))).toBe('conveyors[0].button overlaps another obstacle at 0,1');
    expect(failsWithButton((raw) => (raw.decor = { plants: [{ x: 1, z: 2 }], windows: [] }))).toBe('conveyors[0].button overlaps another obstacle at 1,2');
    // Floor, never an obstacle, yet nothing starts on it: no box or zone (no box ever rests there), no forklift (it starts
    // beside it: its first action would press it, and a .level map draws one thing per cell).
    expect(failsWithButton((raw) => (raw.forklift = { x: 1, z: 2, heading: 0 }))).toBe('forklift starts on conveyors[0].button at 1,2: it starts beside the button');
    expect(failsWithButton((raw) => ((raw.boxes as Raw[])[0] = { id: 'b1', color: 'blue', symbol: 'circle', x: 1, z: 2 }))).toBe(
      'box "b1" starts on conveyors[0].button at 1,2: no box ever rests on a belt button (the forklift drives onto it to press it)',
    );
    expect(failsWithButton((raw) => ((raw.zones as Raw[])[0] = { id: 'z1', color: 'mint', x: 1, z: 2 }))).toBe(
      'zone "z1" is on conveyors[0].button at 1,2: no box ever rests on a belt button (the forklift drives onto it to press it)',
    );
    // Never where a unit is loaded from: there the forklift stands to load it, and on the pad the action presses.
    expect(failsWithButton((raw) => (belt(raw).button = { x: 0, z: 3 }))).toBe(
      'conveyors[0].button at 0,3 is where beltInputs[0] column 0 is loaded from: the forklift stands there to load it, and standing on a button the action presses it',
    );
    // Shut in (here: plants on its three free sides, A on the fourth).
    expect(failsWithButton((raw) => (raw.decor = { plants: [{ x: 2, z: 2 }, { x: 1, z: 1 }, { x: 1, z: 3 }], windows: [] }))).toBe(
      'conveyors[0].button at 1,2 has no free floor beside it to drive onto it from',
    );
    // One free side is enough.
    expect(failsWithButton((raw) => (raw.decor = { plants: [{ x: 2, z: 2 }, { x: 1, z: 1 }], windows: [] }))).toBeNull();
  });

  it('targets: an end exit with a cue is one (one box for it), a «libre» one none; the assignment names it', () => {
    expect(failsWith((raw) => (raw.boxes as Raw[]).push({ id: 'b3', color: 'coral', x: 6, z: 3 }))).toBe(
      'a level with storage needs one box per target (3 boxes, 1 zones, 0 slots with a cue, 0 truck levels, 1 belt exits with a cue)',
    );
    expect(failsWith((raw) => (units(raw)[1].columns = [[null]]))).toBe(
      'a level with storage needs one box per target (2 boxes, 1 zones, 0 slots with a cue, 0 truck levels, 0 belt exits with a cue)',
    );
    // Two belts, both end exits «azul», two blue boxes: which goes where is not decided.
    const two = base();
    two.zones = [];
    two.storage = [
      ...units(two),
      { skin: 'beltIn', x: 5, z: 2, access: { kind: 'front', facing: 'south' }, columns: [[null]] },
      { skin: 'beltOut', x: 5, z: 0, access: { kind: 'belt', facing: 'south' }, columns: [[{ color: 'blue' }]] },
    ];
    two.boxes = [
      { id: 'b1', color: 'blue', symbol: 'circle', x: 3, z: 2 },
      { id: 'b2', color: 'blue', symbol: 'square', x: 3, z: 3 },
    ];
    two.conveyors = [belt(two), { input: 'e2', output: 's2', cells: [{ x: 5, z: 1 }] }];
    expect(fails(two)).toBe('more than one complete assignment: beltExits[0].columns[0][0] may take blue/circle or blue/square');
  });
});

describe('validateLevel: side exits (H3)', () => {
  /** The base level with a second belt cell and two side exits: s2 beside its first cell, s3 beside its second one. */
  const withSides = (edit: (raw: Raw) => void = () => {}) => {
    const raw = base();
    units(raw)[0].z = 3;
    raw.storage = [
      ...units(raw),
      { skin: 'beltOut', x: 1, z: 2, access: { kind: 'belt', facing: 'west' }, columns: [[{ symbol: 'square' }]] },
      { skin: 'beltOut', x: 1, z: 1, access: { kind: 'belt', facing: 'west' }, columns: [[{ color: 'coral' }]] },
    ];
    belt(raw).cells = [
      { x: 0, z: 2 },
      { x: 0, z: 1 },
    ];
    belt(raw).exits = ['s3', 's2'];
    raw.boxes = [...(raw.boxes as Raw[]), { id: 'b3', color: 'yellow', symbol: 'square', x: 4, z: 0 }, { id: 'b4', color: 'coral', symbol: 'diamond', x: 6, z: 0 }];
    edit(raw);
    return raw;
  };
  const failsSides = (edit: (raw: Raw) => void) => fails(withSides(edit));

  it('works out each one\'s belt cell and their belt order from the map, at that cell\'s height; gives a level back as it is', () => {
    const level = validateLevel(withSides(), 'x');
    expect(level.conveyors![0].exits).toStrictEqual([
      { unit: 's2', cell: 0 },
      { unit: 's3', cell: 1 },
    ]);
    expect(level.storage!.map((u) => [u.id, u.baseLevel])).toEqual([
      ['e1', 1],
      ['s1', 1],
      ['s2', 1],
      ['s3', 1],
    ]);
    expect(validateLevel(structuredClone(level), 'x')).toStrictEqual(level);
    expect(validateLevel(base(), 'x').conveyors![0]).not.toHaveProperty('exits');
  });

  it('refuses one that touches no belt side, two on one belt cell, a wrong facing, no cue, another belt\'s unit, a box on it', () => {
    expect(failsSides((raw) => (units(raw)[2].x = 3))).toBe('conveyors[0].exits[1] "s2" touches no side of its belt: a side exit stands right beside one of its belt cells');
    // Beside the input: no belt cell there.
    expect(failsSides((raw) => (units(raw)[2].z = 3))).toBe('conveyors[0].exits[1] "s2" touches no side of its belt: a side exit stands right beside one of its belt cells');
    // Opposite sides of one belt cell (the belt moved off the wall).
    const opposite = withSides((raw) => {
      for (const unit of units(raw).slice(0, 2)) unit.x = 2;
      belt(raw).cells = [
        { x: 2, z: 2 },
        { x: 2, z: 1 },
      ];
      units(raw)[2].access = { kind: 'belt', facing: 'east' };
      Object.assign(units(raw)[3], { x: 3, z: 2 });
      Object.assign((raw.boxes as Raw[])[0], { x: 4, z: 4 });
    });
    expect(fails(opposite)).toMatch(/^conveyors\[0\] has two side exits at its belt cell 2,2 \("s[23]" and "s[23]"\): one per belt cell, or their order would be undefined$/);
    expect(failsSides((raw) => (units(raw)[2].access = { kind: 'belt', facing: 'south' }))).toBe('beltExits[1] must face west: a side exit takes its box from the belt cell beside it');
    expect(failsSides((raw) => (units(raw)[2].columns = [[null]]))).toBe('beltExits[1] needs a cue: a «libre» side exit would take every box');
    expect(failsSides((raw) => (belt(raw).exits = ['s2', 's9']))).toBe('conveyors[0].exits[1] "s9" is not a belt exit (a storage unit of skin beltOut)');
    expect(failsSides((raw) => (belt(raw).exits = ['s2', 's1']))).toBe('beltExits[0] belongs to conveyors[0] and to conveyors[0]: every belt has its own input and exits');
    expect(failsSides((raw) => (belt(raw).exits = ['s2']))).toBe("beltExits[2] belongs to no conveyor: a belt's input and end exit come with their belt");
    expect(failsSides((raw) => (belt(raw).exits = [{ unit: 's2', cell: 1 }, 's3']))).toBe('conveyors[0].exits[0].cell must be 0: "s2" stands beside that belt cell');
    expect(failsSides((raw) => Object.assign((raw.boxes as Raw[])[2], { x: 1, z: 2, level: 1 }))).toBe(
      'box "b3" starts on beltExits[1]: a conveyor belt starts empty (a box rides it once set down on its input)',
    );
  });
});

describe('validateLevel: belts with a ramp and a ceiling run (T1)', () => {
  /** base() in a deeper map, its belt's cells of these pieces from A (0, n + 1) north to B (0,0). */
  function climbing(pieces: readonly string[]): Raw {
    const raw = base();
    const n = pieces.length;
    raw.size = { width: 7, depth: n + 4 };
    (raw.forklift as Raw).z = n + 3;
    units(raw)[0].z = n + 1;
    belt(raw).cells = pieces.map((piece, j) => ({ x: 0, z: n - j, piece }));
    return raw;
  }
  const S = 'suelo';
  const R = 'rampa';
  const T = 'techo';

  it('floor (or none), a ramp of two, ceiling: heights by the order of the pieces, A at level 1 and B at level 2', () => {
    for (const [pieces, heights] of [
      [[S, R, R, T], [1, 1, 1.5, 2]],
      [[R, R, T], [1, 1.5, 2]],
      [[S, S, R, R, T, T], [1, 1, 1, 1.5, 2, 2]],
    ] as const) {
      const level = validateLevel(climbing(pieces), 'x');
      expect(level.conveyors![0].cells.map((c) => c.height), pieces.join(' ')).toEqual(heights);
      expect(level.storage!.map((u) => [u.id, u.baseLevel])).toEqual([
        ['e1', 1],
        ['s1', 2],
      ]);
      // Given back as it is, heights and base levels included.
      expect(validateLevel(structuredClone(level), 'x')).toStrictEqual(level);
    }
    const raw = climbing([S, R, R, T]);
    units(raw)[1].baseLevel = 1;
    expect(fails(raw)).toBe("beltExits[0].baseLevel must be 2: a belt's input and end exit stand at their belt's height");
  });

  it('every other order is refused, saying which cell and why', () => {
    const cases: [readonly string[], string][] = [
      [[S, R, R, T, R, R, S], 'conveyors[0].cells[4] (0,3) is a rampa piece after a techo one: a belt never comes back down'],
      [[S, R, T], 'conveyors[0] has a ramp of 1 cells: a ramp («rampa») takes exactly 2'],
      [[R, R, R, T], 'conveyors[0] has a ramp of 3 cells: a ramp («rampa») takes exactly 2'],
      [[S, R], 'conveyors[0] has a ramp of 1 cells: a ramp («rampa») takes exactly 2'],
      [[S, T], 'conveyors[0].cells[1] (0,1) is a techo piece with no ramp before it: a belt climbs there by a ramp of 2 cells'],
      [[T], 'conveyors[0].cells[0] (0,1) is a techo piece with no ramp before it: a belt climbs there by a ramp of 2 cells'],
      [[S, R, R, S], 'conveyors[0].cells[3] (0,1) is a suelo piece after a rampa one: past its ramp a belt stays at the ceiling'],
      [[R, R, T, S], 'conveyors[0].cells[3] (0,1) is a suelo piece after a techo one: past its ramp a belt stays at the ceiling'],
      [[S, R, R], 'conveyors[0] ends in its ramp: it needs a techo piece at least before its end exit'],
    ];
    for (const [pieces, message] of cases) expect(fails(climbing(pieces)), pieces.join(' ')).toBe(message);
  });

  it('a height that is not the piece\'s, and a side exit off the ramp, are refused; off a floor cell or a ceiling one (T3) it is fine, at that cell\'s height', () => {
    const wrong = climbing([S, R, R, T]);
    cells(wrong)[2].height = 2;
    expect(fails(wrong)).toBe('conveyors[0].cells[2] has height 2: that rampa piece is at level 1.5');
    const withExit = (z: number) => {
      const raw = climbing([S, R, R, T]);
      units(raw).push({ skin: 'beltOut', x: 1, z, access: { kind: 'belt', facing: 'west' }, columns: [[{ color: 'lavender' }]] });
      belt(raw).exits = [{ unit: 's2', cell: 4 - z }];
      (raw.boxes as Raw[]).push({ id: 'b3', color: 'lavender', symbol: 'square', x: 5, z: 4 });
      return raw;
    };
    for (const [z, height] of [[4, 1], [1, 2]] as const) {
      const lvl = validateLevel(withExit(z), 'x');
      expect(lvl.storage!.find((u) => u.id === 's2')!.baseLevel).toBe(height);
      expect(lvl.conveyors![0].exits).toEqual([{ unit: 's2', cell: 4 - z }]);
      expect(validateLevel(structuredClone(lvl), 'x')).toStrictEqual(lvl);
    }
    for (const z of [3, 2])
      expect(fails(withExit(z))).toBe(`beltExits[1] stands beside the rampa piece at 0,${z}: side exits open off level pieces («suelo», «techo»), never off a ramp`);
    // Up there, at the height of its belt, whatever the raw level says.
    const low = withExit(1);
    units(low)[2].baseLevel = 1;
    expect(fails(low)).toMatch(/^beltExits\[1\]\.baseLevel must be 2/);
  });

  it('nothing stands under a high side exit (T3): solid down to the floor, like the high end one', () => {
    const high = () => {
      const raw = climbing([S, R, R, T]);
      units(raw).push({ skin: 'beltOut', x: 1, z: 1, access: { kind: 'belt', facing: 'west' }, columns: [[{ color: 'lavender' }]] });
      belt(raw).exits = ['s2'];
      (raw.boxes as Raw[]).push({ id: 'b3', color: 'lavender', symbol: 'square', x: 5, z: 4 });
      return raw;
    };
    expect(fails(high())).toBeNull();
    const at = { x: 1, z: 1 };
    const box = high();
    Object.assign((box.boxes as Raw[])[0], at);
    const zone = high();
    Object.assign((zone.zones as Raw[])[0], at);
    const plant = high();
    (plant.decor as Raw).plants = [at];
    const start = high();
    Object.assign(start.forklift as Raw, at);
    for (const raw of [box, zone, plant, start]) expect(fails(raw)).not.toBeNull();
  });

  it('nothing stands on or under the ramp or the high exit; under the ceiling run (T2) one box, or a zone for one, and nothing else', () => {
    const withBox = (z: number) => {
      const raw = climbing([S, R, R, T]);
      (raw.boxes as Raw[])[0] = { id: 'b1', color: 'blue', symbol: 'circle', x: 0, z };
      return raw;
    };
    for (const z of [4, 3, 2, 0]) expect(fails(withBox(z)), `0,${z}`).not.toBeNull();
    expect(fails(withBox(1))).toBeNull();
    const zone = climbing([S, R, R, T]);
    Object.assign((zone.zones as Raw[])[0], { x: 0, z: 1 });
    expect(fails(zone)).toBeNull();
    const stack = withBox(1);
    stack.stackLimit = 2;
    Object.assign((stack.boxes as Raw[])[1], { x: 0, z: 1 });
    expect(fails(stack)).toBe('stack at 0,1 is under the ceiling run of conveyors[0]: only 1 box fits there');
    const plant = climbing([S, R, R, T]);
    (plant.decor as Raw).plants = [{ x: 0, z: 1 }];
    expect(fails(plant)).not.toBeNull();
    const start = climbing([S, R, R, T]);
    Object.assign(start.forklift as Raw, { x: 0, z: 1 });
    expect(fails(start)).not.toBeNull();
  });

  it('no floor belt crosses under a high side exit (T3)', () => {
    const under = (z: number) => {
      const raw = crossing(
        [
          { skin: 'beltIn', x: 1, z, access: { kind: 'front', facing: 'west' }, columns: [[null]] },
          { skin: 'beltOut', x: 6, z, access: { kind: 'belt', facing: 'west' }, columns: [[{ color: 'coral' }]] },
        ],
        [2, 3, 4, 5].map((x) => ({ x, z })),
        false,
      );
      // Off the climbing belt's first ceiling cell, (3,2), to the east.
      units(raw).push({ skin: 'beltOut', x: 4, z: 2, access: { kind: 'belt', facing: 'west' }, columns: [[{ color: 'lavender' }]] });
      belt(raw).exits = ['s3'];
      (raw.boxes as Raw[]).push({ id: 'b4', color: 'lavender', symbol: 'square', x: 5, z: 5 });
      return fails(raw);
    };
    // Past it, under the plain run, it does.
    expect(under(1)).toBeNull();
    expect(under(2)).toMatch(/overlaps another obstacle at 4,2$/);
  });

  /** The belt of climbing() north along x = 3, and a floor belt over `floor` cells, whichever comes first in the list. */
  function crossing(ends: [Raw, Raw], floor: { x: number; z: number }[], floorFirst: boolean): Raw {
    const raw = climbing([R, R, T, T]);
    const [input, output] = units(raw);
    input.x = output.x = 3;
    for (const cell of cells(raw)) cell.x = 3;
    Object.assign((raw.boxes as Raw[])[0], { x: 5, z: 6 });
    Object.assign((raw.zones as Raw[])[0], { x: 6, z: 6 });
    (raw.boxes as Raw[]).push({ id: 'b3', color: 'coral', symbol: 'square', x: 6, z: 5 });
    const low: Raw = { cells: floor };
    const own = belt(raw);
    if (floorFirst) {
      raw.storage = [ends[0], input, ends[1], output];
      raw.conveyors = [{ ...low, input: 'e1', output: 's1' }, { ...own, input: 'e2', output: 's2' }];
    } else {
      raw.storage = [input, ends[0], output, ends[1]];
      raw.conveyors = [own, { ...low, input: 'e2', output: 's2' }];
    }
    return raw;
  }

  it('a floor belt crosses under the ceiling run from side to side, whichever is listed first; never along it', () => {
    const across: [Raw, Raw] = [
      { skin: 'beltIn', x: 1, z: 1, access: { kind: 'front', facing: 'west' }, columns: [[null]] },
      { skin: 'beltOut', x: 5, z: 1, access: { kind: 'belt', facing: 'west' }, columns: [[{ color: 'coral' }]] },
    ];
    const under = [2, 3, 4].map((x) => ({ x, z: 1 }));
    for (const floorFirst of [true, false]) expect(fails(crossing(across, under, floorFirst)), `${floorFirst}`).toBeNull();
    // Over a ramp cell, no.
    const low = crossing([{ ...across[0], z: 3 }, { ...across[1], z: 3 }], under.map(({ x }) => ({ x, z: 3 })), true);
    expect(fails(low)).not.toBeNull();
  });
});
