import { describe, expect, it } from 'vitest';
import { ceilingCellsOf, conveyorsOf } from '../core/conveyors';
import { storageOf } from '../core/storage';
import { LevelFormatError, formatLevel, parseLevel, renderLevel } from './asciiLevel';

/*
 * Belts with a ramp and a ceiling run in the .level format (docs/CONVEYOR.md T1): «/ = cinta rampa» and «- = cinta
 * techo» after «~ = cinta». Such a belt mixes characters: it is walked from its input, going on over a cell of another
 * piece or of the same character; the same piece in another character is another belt. The errors, in Spanish, point at
 * the cell or the legend entry to fix.
 */

const HEAD = ['# 1 · Una cinta alta', 'id: una-cinta-alta', 'limit: 1', ''];
/** A level from its map rows and its legend lines, less the belt pieces its map does not use. */
const text = (rows: readonly string[], legend: readonly string[]) => {
  const used = legend.map((line) => line.replace(/ {3}([~/-]) = cinta(?: rampa| techo)?/g, (entry, ch: string) => (rows.some((row) => row.includes(ch)) ? entry : '')));
  return `${[...HEAD, `  ${[...rows[0]].map((_, x) => x).join('')}`, ...rows.map((row, z) => `${z} ${row}`), '', ...used].join('\n')}\n`;
};
/** The map cell x,z in error positions. */
const at = (x: number, z: number) => ({ line: HEAD.length + 2 + z, column: 3 + x });
const LEGEND = ['1 = zona menta', 'a = caja azul ●     b = caja menta ▲', 'A = cinta entrada   B = cinta final: azul   ~ = cinta   / = cinta rampa   - = cinta techo'];

function errorOf(source: string): { line: number; column: number; reason: string } {
  try {
    parseLevel(source, 'x.level');
  } catch (e) {
    if (!(e instanceof LevelFormatError)) throw e;
    return { line: e.line, column: e.column, reason: e.reason };
  }
  throw new Error('expected a LevelFormatError');
}
const beltsOf = (source: string) =>
  conveyorsOf(parseLevel(source, 'x.level').level).map((b) => `${b.id} ${b.input}>${b.output} ${b.cells.map((c) => `${c.x},${c.z} ${c.piece}@${c.height}`).join(' ')}`);

/** The belt along the west wall, from A south to B north, over these cells (a character each, from A on). */
const climb = (cells: string) => text(['B....1.', ...[...cells].reverse().map((ch) => `${ch}......`), 'A..a.b.', '...^...'], LEGEND);

describe('belts with a ramp and a ceiling run in the .level format', () => {
  it('reads one belt from its mixed characters, heights by the order of its pieces, its end exit at level 2; canonical, it round-trips', () => {
    const source = climb('~//-');
    const parsed = parseLevel(source, 'x.level');
    expect(beltsOf(source)).toEqual(['c1 e1>s1 0,4 suelo@1 0,3 rampa@1 0,2 rampa@1.5 0,1 techo@2']);
    expect(storageOf(parsed.level).map((u) => [u.id, u.baseLevel])).toEqual([
      ['e1', 1],
      ['s1', 2],
    ]);
    const canonical = formatLevel(source, 'x.level');
    expect(formatLevel(canonical, 'x.level')).toBe(canonical);
    expect(parseLevel(canonical, 'x.level').level).toStrictEqual(parsed.level);
    expect(canonical).toMatch(/~ = cinta\s+\/ = cinta rampa/);
    expect(canonical).toMatch(/- = cinta techo/);
  });

  it('a ramp right after the input, and any way it runs', () => {
    expect(beltsOf(climb('//-'))).toEqual(['c1 e1>s1 0,3 rampa@1 0,2 rampa@1.5 0,1 techo@2']);
    const east = text(['.......', '.A//--B', '...a.b.', '..^..1.'], LEGEND);
    expect(beltsOf(east)).toEqual(['c1 e1>s1 2,1 rampa@1 3,1 rampa@1.5 4,1 techo@2 5,1 techo@2']);
  });

  it('other characters of its own are read, and written back as the canonical ones', () => {
    const own = climb('~//-').replace(/^(\d )~/m, '$1s').replace(/^(\d )-/m, '$1t').replace('~ = cinta ', 's = cinta ').replace('- = cinta techo', 't = cinta techo');
    expect(own).toMatch(/^4 s/m);
    expect(formatLevel(own, 'x.level')).toBe(formatLevel(climb('~//-'), 'x.level'));
  });

  it('two belts side by side stay two, whichever characters they share', () => {
    const legend = ['1 = zona menta', 'a = caja azul ●     b = caja menta ▲    c = caja coral ■', 'A D = cinta entrada   B = cinta final: azul   E = cinta final: coral   ~ = cinta   / = cinta rampa   - = cinta techo'];
    // A climbing belt beside a floor one, cell against cell.
    const mixed = text(['BE...1.', '-~.....', '/~.....', '/~.....', 'AD.a.b.', '....c..', '...^...'], legend);
    expect(beltsOf(mixed)).toEqual(['c1 e1>s1 0,3 rampa@1 0,2 rampa@1.5 0,1 techo@2', 'c2 e2>s2 1,3 suelo@1 1,2 suelo@1 1,1 suelo@1']);
    // Two climbing ones in the same characters.
    const twins = text(['BE...1.', '--.....', '//.....', '//.....', 'AD.a.b.', '....c..', '...^...'], legend);
    expect(beltsOf(twins)).toEqual(['c1 e1>s1 0,3 rampa@1 0,2 rampa@1.5 0,1 techo@2', 'c2 e2>s2 1,3 rampa@1 1,2 rampa@1.5 1,1 techo@2']);
    for (const source of [mixed, twins]) {
      const parsed = parseLevel(source, 'x.level');
      const canonical = renderLevel(parsed.level, parsed);
      expect(parseLevel(canonical, 'x.level').level).toStrictEqual(parsed.level);
    }
  });

  it('the orders a belt cannot take, at the cell to fix', () => {
    // B (0,0), then the cells north to south: cell j of n lies at z = n − j.
    const cases: [string, number, RegExp][] = [
      ['~/-', 2, /^la rampa de una cinta ocupa siempre 2 casillas seguidas, y esta tiene 1;/],
      ['~///-', 4, /^la rampa de una cinta ocupa siempre 2 casillas seguidas, y esta tiene 3;/],
      ['~-', 1, /^a esta casilla de techo no se llega: antes va una rampa de 2 casillas/],
      ['~//-~', 1, /^después de la rampa la cinta sigue por el techo: aquí no va una casilla de suelo;/],
      ['~//-//', 2, /^una cinta no vuelve a bajar: después de su techo no va otra rampa;/],
      ['~//', 1, /^la rampa no puede dar directa a la salida final: entre las dos va al menos una casilla de techo/],
    ];
    for (const [cells, z, reason] of cases) expect(errorOf(climb(cells)), cells).toEqual({ ...at(0, z), reason: expect.stringMatching(reason) });
  });

  it('a climbing belt with no end exit past its last cell, at that cell', () => {
    const source = text(['.....1.', '.......', '-......', '/......', '/......', 'A..a.b.', '...^.B.', '.....~.', '.....A.'], LEGEND);
    expect(errorOf(source)).toEqual({ ...at(0, 2), reason: expect.stringMatching(/^la cinta que sale de la entrada «A» se acaba aquí sin salida final/) });
  });

  it('a side exit off the ramp is refused at the exit, saying why; off its floor cell or its ceiling one (T3), read and written back', () => {
    const legend = [LEGEND[0], `${LEGEND[1]}     c = caja lavanda ■`, `${LEGEND[2]}   E = cinta salida: lavanda`];
    const withExit = (z: number) => text(['B....1.', '-......', '/......', '/......', '~......', 'A..a.b.', '...^..c'].map((row, r) => (r === z ? `${row[0]}E${row.slice(2)}` : row)), legend);
    expect(errorOf(withExit(3))).toEqual({ ...at(1, 3), reason: expect.stringMatching(/^una salida lateral no va en la rampa: .*pon «E» al lado de una casilla de suelo o de techo de su cinta/) });
    for (const [z, height] of [[4, 1], [1, 2]] as const) {
      const { level } = parseLevel(withExit(z), 'x.level');
      expect(level.storage!.find((u) => u.id === 's2')).toMatchObject({ x: 1, z, baseLevel: height });
      const canonical = formatLevel(withExit(z), 'x.level');
      expect(formatLevel(canonical, 'x.level')).toBe(canonical);
      expect(parseLevel(canonical, 'x.level').level).toStrictEqual(level);
    }
  });

});

describe('a side exit between a ceiling run and another belt (T3)', () => {
  /** Two belts north, c1 up to the ceiling along x = 0 and c2 on the floor along x = 2, and `E` between them at (1,1). */
  const between = (exit: string, z = 1) =>
    text(['B.D..1.', '-.~....', '/.~....', '/.~....', 'A.C....', '..a.b..', '..^.c.d'].map((row, r) => (r === z ? `${row[0]}E${row.slice(2)}` : row)), [
      LEGEND[0],
      `${LEGEND[1]}     c = caja lavanda ■     d = caja coral ✚`,
      `A C = cinta entrada   B = cinta final: azul   D = cinta final: coral   E = ${exit}   ~ = cinta   / = cinta rampa   - = cinta techo`,
    ]);

  it('touches both: it says of which by its id, the ceiling one included, and its id is written back', () => {
    expect(errorOf(between('cinta salida: lavanda'))).toMatchObject({ reason: expect.stringMatching(/id/) });
    for (const [id, height] of [['c1', 2], ['c2', 1]] as const) {
      const source = between(`cinta salida (${id}): lavanda`);
      const { level } = parseLevel(source, 'x.level');
      expect(conveyorsOf(level).find((c) => c.exits)!.id).toBe(id);
      expect(level.storage!.find((u) => u.x === 1)!.baseLevel).toBe(height);
      const canonical = formatLevel(source, 'x.level');
      expect(canonical).toContain(`cinta salida (${id}): lavanda`);
      expect(parseLevel(canonical, 'x.level').level).toStrictEqual(level);
    }
  });
});

describe('what stands under a ceiling run in the .level format («cinta techo + …», T2)', () => {
  /** climb('~//--') with entry `under` («u») on its first ceiling cell, (0,2). */
  const withUnder = (under: string, limit = 1) => climb('~//u-').replace('limit: 1', `limit: ${limit}`).replace(LEGEND[1], `${LEGEND[1]}    u = ${under}`);
  const stable = (source: string) => {
    const parsed = parseLevel(source, 'x.level');
    const canonical = formatLevel(source, 'x.level');
    expect(formatLevel(canonical, 'x.level')).toBe(canonical);
    expect(parseLevel(canonical, 'x.level').level).toStrictEqual(parsed.level);
    return { level: parsed.level, canonical };
  };

  it('a box, a zone, a zone with its box: the belt runs on over them; canonical, they round-trip', () => {
    const run = 'c1 e1>s1 0,5 suelo@1 0,4 rampa@1 0,3 rampa@1.5 0,2 techo@2 0,1 techo@2';
    const box = stable(withUnder('cinta techo + caja menta ▲').replace('A..a.b.', 'A..a...').replace('     b = caja menta ▲', ''));
    expect(conveyorsOf(box.level)[0].cells.map((c) => c.piece)).toEqual(['suelo', 'rampa', 'rampa', 'techo', 'techo']);
    expect(box.level.boxes.filter((b) => b.x === 0).map((b) => [b.z, b.color, b.level])).toEqual([[2, 'mint', undefined]]);
    expect(box.canonical).toContain('= cinta techo + caja menta ▲');
    const zone = withUnder('cinta techo + zona menta').replace('....1.', '......').replace('1 = zona menta\n', '');
    expect(beltsOf(zone)).toEqual([run]);
    expect(stable(zone).level.zones.map((z) => [z.x, z.z, z.color])).toEqual([[0, 2, 'mint']]);
    const both = stable(withUnder('cinta techo + zona coral + caja coral ■'));
    expect(both.level.zones.filter((z) => z.x === 0)).toHaveLength(1);
    expect(both.level.boxes.filter((b) => b.x === 0)).toHaveLength(1);
  });

  it('nothing taller or fixed: a stack, a recipe, a rack, a ramp, another belt\'s ends; the error at its words', () => {
    const cases: [string, string, RegExp][] = [
      ['cinta techo +', '+', /^falta qué hay debajo de la cinta de techo/],
      ['cinta techo + pila azul ●,menta ▲', 'pila', /cabe una sola caja/],
      ['cinta techo + zona menta + pila azul ●,menta ▲', 'pila', /cabe una sola caja/],
      ['cinta techo + planta', 'planta', /^«planta» no va debajo de una cinta de techo: cabe una caja/],
      ['cinta techo + cinta rampa', 'rampa', /^debajo de una cinta de techo, de otra cinta solo van/],
      ['cinta techo + cinta entrada', 'entrada', /^debajo de una cinta de techo, de otra cinta solo van/],
      ['cinta techo + cinta techo', 'techo', /^debajo de una cinta de techo, de otra cinta solo van/],
    ];
    for (const [under, word, reason] of cases) {
      const source = withUnder(under, 2);
      const e = errorOf(source);
      expect(e.reason, under).toMatch(reason);
      const line = source.split('\n')[e.line - 1];
      expect(e.column, under).toBe(line.indexOf('u = ') + 4 + under.lastIndexOf(word) + 1);
    }
  });

  const CROSS = ['a = caja azul ●    b = caja coral ■', 'A D = cinta entrada   B = cinta final: azul   G = cinta final: coral   ~ = cinta   / = cinta rampa   - = cinta techo   % = cinta techo + cinta'];
  const crossing = (rows: readonly string[], legend = CROSS) => text(rows, legend);

  it('a floor belt crosses under it: both read straight through the crossing, each its own, ids by the order of the inputs', () => {
    const rows = ['...B.....', '...~.....', 'G--%-//D.', '...~.....', '...A.....', '.........', '.a..b.^..'];
    const { level, canonical } = stable(crossing(rows));
    const runs = ['c1 e1>s1 3,3 suelo@1 3,2 suelo@1 3,1 suelo@1', 'c2 e2>s2 6,2 rampa@1 5,2 rampa@1.5 4,2 techo@2 3,2 techo@2 2,2 techo@2 1,2 techo@2'];
    expect(beltsOf(crossing(rows))).toEqual(runs);
    expect(canonical).toContain('% = cinta techo + cinta');
    expect(ceilingCellsOf(level).map((c) => c.under)).toEqual(['floor', 'belt', 'floor', 'floor']);
    // Another character for the crossing, or the climbing belt first in the legend: the same two belts.
    expect(formatLevel(crossing(rows).replace('%-//', 'x-//').replace('% = ', 'x = '), 'x.level')).toBe(canonical);
    expect(beltsOf(crossing(rows, [CROSS[0], CROSS[1].replace('A D', 'D A')]))).toEqual([
      'c1 e1>s2 6,2 rampa@1 5,2 rampa@1.5 4,2 techo@2 3,2 techo@2 2,2 techo@2 1,2 techo@2',
      'c2 e2>s1 3,3 suelo@1 3,2 suelo@1 3,1 suelo@1',
    ]);
  });

  it('the crossing as the floor belt\'s only cell; two crossings side by side', () => {
    const one = ['...B.....', 'G--%-//D.', '...A.....', '.........', '.a..b.^..'];
    expect(beltsOf(crossing(one))[0]).toBe('c1 e1>s1 3,1 suelo@1');
    stable(crossing(one));
    const legend = [`${CROSS[0]}    c = caja menta ▲`, `${CROSS[1].replace('A D', 'A C D')}   K = cinta final: menta`];
    const two = ['..BK.....', 'G-%%-//D.', '..AC.....', '.........', '.a.cb.^..'];
    expect(beltsOf(crossing(two, legend)).slice(0, 2)).toEqual(['c1 e1>s1 2,1 suelo@1', 'c2 e2>s3 3,1 suelo@1']);
    stable(crossing(two, legend));
  });

  it('a low side exit under it', () => {
    const rows = ['...B......', 'G--%E-//D.', '...A......', '..........', '.a.c.b.^..'];
    const { level, canonical } = stable(crossing(rows, [`${CROSS[0]}    c = caja menta ▲`, `${CROSS[1]}   E = cinta techo + cinta salida: menta`]));
    expect(ceilingCellsOf(level)).toContainEqual({ x: 4, z: 1, under: 'exit' });
    expect(conveyorsOf(level)[0].exits).toEqual([{ unit: 's3', cell: 0 }]);
    expect(canonical).toMatch(/[A-Z] = cinta techo \+ cinta salida: menta/);
    // Under a ceiling run and beside no floor belt: nobody feeds it (the belt over it does not touch it).
    const alone = crossing(['...B......', 'G-E%--//D.', '...A......', '..........', '.a.c.b.^..'], [`${CROSS[0]}    c = caja menta ▲`, `${CROSS[1]}   E = cinta techo + cinta salida: menta`]);
    expect(errorOf(alone.replace('G-E%', 'GE-%'))).toMatchObject({ reason: expect.stringMatching(/^esta salida lateral \(«E»\) va debajo de una cinta de techo, así que es de una cinta de suelo, y no toca el lado de ninguna/) });
  });
});
