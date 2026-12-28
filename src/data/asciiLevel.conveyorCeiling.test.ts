import { describe, expect, it } from 'vitest';
import { conveyorsOf } from '../core/conveyors';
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

  it('a side exit off the ramp or the ceiling: later, at the exit; off its floor cell, read', () => {
    const legend = [...LEGEND.slice(0, 2), `${LEGEND[2]}   E = cinta salida: menta`];
    const withExit = (z: number) => text(['B....1.', '-......', '/......', '/......', '~......', 'A..a.b.', '...^...'].map((row, r) => (r === z ? `${row[0]}E${row.slice(2)}` : row)), legend);
    expect(errorOf(withExit(3))).toEqual({ ...at(1, 3), reason: expect.stringMatching(/^las salidas laterales no van en la rampa: por ahora «E» va pegada a una casilla de suelo/) });
    expect(errorOf(withExit(1))).toEqual({ ...at(1, 1), reason: expect.stringMatching(/^las salidas laterales en el techo llegan más adelante: por ahora «E»/) });
  });

  it('something under a ceiling cell («cinta techo + …», T2): later, at the «+»', () => {
    const line = 'A = cinta entrada   B = cinta final: azul   ~ = cinta   / = cinta rampa   - = cinta techo + caja coral ■';
    const source = climb('~//-').replace(LEGEND[2], line);
    const e = errorOf(source);
    expect(e.column).toBe(line.indexOf('+') + 1);
    expect(e.reason).toMatch(/^poner algo debajo de una cinta de techo llega más adelante/);
  });
});
