/**
 * The storage safety net (docs/STORAGE.md «Red de seguridad»): today's behaviour of the storage racks and the dock
 * trucks of the Benchmark and of the three-truck fixture, section by section, must be exactly the one frozen in
 * ./storageCharacterization.json (./storageCharacterization.ts says what each section holds). Phases 1–5 of the shared
 * storage model left it unchanged and phase 7 must too: when a phase renames an API, it ports storageCharacterization.ts,
 * never the JSON. Phase 6 (the rule changes) regenerated it on purpose, with the command in storageCharacterization.ts,
 * which runs the last test below instead of the comparisons; so did the conveyor belt's H1 (docs/CONVEYOR.md: the
 * Benchmark gained a belt, its coral ✚ box and one target), H1b (the belt a table at level 1: its ends' slots and
 * base level, the F press at its input), H1c (its closed base: the autopilot backs out of the input after the drop
 * and lowers the forks with V out there), H2 (the belt's button beside its input: one more obstacle cell, the
 * routes round it; the presses counted, none in the Benchmark's plan), H2b (the button a pad on the floor, moved to
 * (7,3): floor again for the metrics, a cell the autopilot never picks or drops from) and H2c (the pad back at (7,2),
 * right beside the input: off the autopilot's work cells, so its routes are H1c's again) and H3 (its coral floor zone
 * became the belt's side exit: one zone less, one exit more, the coral ◆ sent down the belt) and T1 (a second belt in the
 * Benchmark, with a ramp and a high exit, its mint ● box and target, one column more: one move more) and the user's clearing of
 * the Benchmark (2026-12-28: its wooden shelves and the loose plant gone, the same plan parking the yellow ■ on the second
 * belt's input instead of the corner) and T2 (that second belt turned to cross over the first, in a map of 16 columns; its
 * mint ● box starts under it, and the «●» cue of the north rack moved to its top slot) and the user's margin
 * (2026-12-28: both belts three cells clear of every wall, in a map of 17 × 10, that cue back in its bottom slot)
 * and T3 (that cue is now the second belt's high side exit's: the coral ● rides up there, before the mint ●, instead of
 * going into the rack; the rest of the plan, the same).
 */
import { describe, expect, it } from 'vitest';
import stored from './storageCharacterization.json';
import fileText from './storageCharacterization.json?raw';
import {
  CHARACTERIZATION_PATH,
  CHARACTERIZATION_SECTIONS,
  CHARACTERIZED_LEVELS,
  characterizationFile,
  characterizeSection,
  formatCharacterization,
  type CharacterizationFile,
} from './storageCharacterization';

/** Regeneration run (a deliberate rule change only): `TORO_CARACTERIZAR=1 npx vitest run src/integration/storageCharacterization.test.ts -u`. */
const WRITE = import.meta.env.TORO_CARACTERIZAR === '1';
const FROZEN = stored as unknown as CharacterizationFile;
const CHANGED = `the storage behaviour changed: phase 7 of docs/STORAGE.md must leave ${CHARACTERIZATION_PATH} as it is (port storageCharacterization.ts to a renamed API, never the JSON); only a deliberate rule change regenerates it, as phase 6 did`;
/** As the file stores it (JSON has no undefined, no -0). */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe.skipIf(WRITE)('storage characterization (src/integration/storageCharacterization.json)', () => {
  it('covers the Benchmark and the three-truck fixture, every section, in the form the helper writes', () => {
    expect(Object.keys(FROZEN.levels)).toEqual(CHARACTERIZED_LEVELS.map((level) => level.id));
    for (const entry of Object.values(FROZEN.levels)) expect(Object.keys(entry)).toEqual([...CHARACTERIZATION_SECTIONS]);
    expect(fileText.replace(/\r\n/g, '\n')).toBe(formatCharacterization(FROZEN));
  });

  for (const level of CHARACTERIZED_LEVELS) {
    describe(level.id, () => {
      it.each([...CHARACTERIZATION_SECTIONS])('%s is unchanged', (section) => {
        expect(plain(characterizeSection(level, section)), CHANGED).toStrictEqual(FROZEN.levels[level.id]?.[section]);
      });
    });
  }

  it('the Benchmark: 16 moves (exact), one complete assignment, 14 targets; the autopilot finishes it at 60 and 20 fps, F / V at the truck too, its belts delivering', () => {
    const benchmark = FROZEN.levels.benchmark;
    expect(benchmark.solver).toMatchObject({ lower: 16, upper: 16, exact: true, unsolvable: false });
    expect(benchmark.solver.plan).toHaveLength(16);
    expect(benchmark.targets.counts).toEqual({ zones: 2, slots: 5, truckLevels: 3, beltExits: 4, assignments: 1 });
    // Its truck's second column: «amarillo ✚» and a «libre» level on top (phase 6, docs/STORAGE.md rule 7).
    expect(benchmark.storage.slots.filter((s) => s.startsWith('t1:1:'))).toEqual(['t1:1:0 cell 2,-1 front 2,0 south · yellow/cross', 't1:1:1 cell 2,-1 front 2,0 south · libre']);
    // Its floor belt (docs/CONVEYOR.md): one floor cell, a table at level 1 (H1b), from its «libre» input e1 to its
    // end exit s1, both standing on it (their one slot at level 1), and its button beside the input (H2; H2b: a pad on
    // the floor; H2c: right beside the input, west of it); its side exit s2 beside that cell (H3). And its
    // climbing one (T1), over the first (T2): the ramp, four ceiling cells and its exits s3, the end one,
    // and s4, beside its second ceiling cell (T3), at level 2.
    expect(benchmark.storage.conveyors).toEqual([
      'c1 e1 (8,5) → 8,4 → s1 (8,3) · suelo@1 · salida s2 (9,4) en 8,4 · botón 7,5',
      'c2 e2 (13,4) → 12,4 11,4 10,4 9,4 8,4 7,4 → s3 (6,4) · rampa@1 rampa@1.5 techo@2 techo@2 techo@2 techo@2 · salida s4 (9,3) en 9,4 · botón 13,5',
    ]);
    expect(benchmark.storage.units.filter((u) => u.baseLevel !== undefined).map((u) => [u.id, u.baseLevel])).toEqual([
      ['e1', 1],
      ['e2', 1],
      ['s1', 1],
      ['s2', 1],
      ['s3', 2],
      ['s4', 2],
    ]);
    for (const run of [benchmark.autopilot60, benchmark.autopilot20]) {
      // The ride counts no move: the counter is the box moves driven; at a belt's input F once up to its slot and, once
      // backed out of it, V once down (H1c), for each of their four boxes.
      expect(run).toMatchObject({ solved: true, moves: 16, counter: 16 });
      expect(run.forkStepsAt.truck).toBeGreaterThan(0);
      expect(run.forkStepsAt.beltIn).toBe(8);
      expect(run.log.filter((line) => line.endsWith('(cinta)'))).toEqual([
        'b13 e1:0:1 → s2:0:1 ok 7/14 (cinta)',
        'b9 e1:0:1 → s1:0:1 ok 8/14 (cinta)',
        'b1 e2:0:1 → s4:0:2 ok 9/14 (cinta)',
        'b10 e2:0:1 → s3:0:2 ok 10/14 (cinta)',
      ]);
      // Its shortest plan never needs the buttons (H2): the coral ◆ goes first, to the side exit, and the coral ✚ on to B;
      // the coral ● first, to the high one (T3), and the mint ● on to G.
      expect(run.buttonPresses).toBe(0);
      expect(run.log.some((line) => line.endsWith('(botón)'))).toBe(false);
    }
  });
});

it.runIf(WRITE)('rewrites src/integration/storageCharacterization.json (TORO_CARACTERIZAR=1, with -u)', async () => {
  await expect(formatCharacterization(characterizationFile())).toMatchFileSnapshot('./storageCharacterization.json');
});
