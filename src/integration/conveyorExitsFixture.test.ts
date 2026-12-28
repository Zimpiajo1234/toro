/**
 * The side exits fixture (src/data/levels/pruebas/cinta-salidas.level, docs/CONVEYOR.md H3): a test-only level that
 * neither the registry nor `npm run levels` reads. A belt of two floor cells runs north from A (3,3) to B (3,0) with a
 * side exit at each, one on each side: E (4,2) «■» first, G (2,1) «azul» next; its button is beside A. The autopilot
 * (./autopilot.ts) plays it to the end with the real controls at 60 fps and at Game's worst dt (1/20): the shortest way
 * (one box to each exit), and out of the trap (three boxes sent in the wrong order fill E, G and B; the button brings
 * them back one by one, the last that arrived first). The render makes each side exit a tray of the belt's own table:
 * the belt's rail opens there, its cue is painted flat on it, its skirting stands on its outer edges only.
 */
import { Box3, Mesh, type BufferGeometry, type MeshStandardMaterial, type Object3D, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../config';
import { conveyorsOf } from '../core/conveyors';
import type { GameEvent } from '../core/types';
import { formatLevel, parseLevel, renderLevel } from '../data/asciiLevel';
import { formatRange, formatTarget } from '../data/difficulty';
import { LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES } from '../data/levels';
import { DEAD_END_STATES, checkLevelTargets } from '../data/levels/metrics';
import { LevelGrid, deadEnds, minMoves } from '../data/levels/solver';
import { validateLevel } from '../data/validateLevel';
import { CONVEYOR } from '../logic/conveyor';
import { GameState } from '../logic/GameState';
import { BELT, BELT_CUE, BELT_SKIRTING } from '../render/builders/conveyor';
import { boxDims, rackSlotY } from '../render/dims';
import { LevelView } from '../render/LevelView';
import { defaultTheme } from '../themes/default';
import { autopilot } from './autopilot';
import text from '../data/levels/pruebas/cinta-salidas.level?raw';

const FILE = 'src/data/levels/pruebas/cinta-salidas.level';
const parsed = parseLevel(text, FILE);
const { level } = parsed;
const grid = new LevelGrid(level);
const [B, E, G] = ['s1:0:1', 's2:0:1', 's3:0:1'].map((id) => grid.positionOfSlot(id));
const delivered = (events: readonly GameEvent[]) =>
  events.flatMap((e) => (e.type === 'beltDelivered' ? [`${e.boxId} ${e.slotId}${e.correct ? ' ok' : e.wrongTarget ? ' no' : ''}`] : []));

describe('the side exits fixture (pruebas/cinta-salidas.level)', () => {
  it('is canonical (as levels:fmt writes it), validates and round-trips; the registry and npm run levels never see it; its «dificultad:» holds', () => {
    expect(formatLevel(text, FILE)).toBe(text);
    expect(renderLevel(level, parsed)).toBe(text);
    expect(validateLevel(structuredClone(level), level.id)).toStrictEqual(level);
    for (const sources of [LEVEL_SOURCES, SPECIAL_LEVEL_SOURCES]) expect(sources.some((s) => s.file.includes('/pruebas/') || s.level.id === level.id)).toBe(false);
    expect(parsed.notes.join('\n')).toMatch(/conveyorExitsFixture\.test\.ts/);
    expect(conveyorsOf(level)[0].exits).toEqual([
      { unit: 's2', cell: 0 },
      { unit: 's3', cell: 1 },
    ]);
    const failed = checkLevelTargets(level, parsed.targets).filter((c) => !c.ok);
    expect(failed.map((c) => `${formatTarget(c.target)}: medido ${formatRange(c.range)}`)).toEqual([]);
  });

  it('no dead ends («callejones» = 0) as far as npm run levels looks', { timeout: 60_000 }, () => {
    expect(deadEnds(level, { plan: minMoves(level).plan, maxStates: DEAD_END_STATES })).toMatchObject({ found: 0, unknown: 0 });
  });

  it.each([
    ['60 fps', 1 / 60],
    ['20 fps (Game dt clamp)', 1 / 20],
  ] as const)('%s: the autopilot finishes it in 4 moves, a box to each exit, never pressing the button', (_, dt) => {
    const out = autopilot(level, dt);
    expect([out.note, out.solved, out.moves, out.snapshot.moves]).toEqual(['', true, 4, 4]);
    expect(delivered(out.events).sort()).toEqual(['b1 s3:0:1 ok', 'b3 s1:0:1 ok', 'b4 s2:0:1 ok']);
    // One «diverted» for each box that turns off, none for the one that goes on to B.
    expect(out.events.flatMap((e) => (e.type === 'beltDiverted' ? [e.slotId] : [])).sort()).toEqual(['s2:0:1', 's3:0:1']);
    expect(out.events.some((e) => e.type === 'beltButton')).toBe(false);
  });

  it.each([
    ['60 fps', 1 / 60],
    ['20 fps (Game dt clamp)', 1 / 20],
  ] as const)('%s: out of the trap: E, G and B filled with wrong boxes, the button brings them back the last first', (_, dt) => {
    const out = autopilot(level, dt, [
      { from: grid.index(3, 6), drop: E },
      { from: grid.index(7, 6), drop: G },
      { from: grid.index(1, 6), drop: B },
    ]);
    expect([out.note, out.solved]).toEqual(['', true]);
    expect(delivered(out.events).slice(0, 3)).toEqual(['b2 s2:0:1 no', 'b4 s3:0:1 no', 'b1 s1:0:1 no']);
    const back = out.events.flatMap((e) => (e.type === 'beltButton' && e.accepted ? [`${e.boxId} ${e.fromSlotId}`] : []));
    expect(back).toEqual(['b1 s1:0:1', 'b4 s3:0:1', 'b2 s2:0:1']);
    expect(out.snapshot.boxes.every((b) => b.correct && b.locked)).toBe(true);
    // Presses and rides are no moves: only the autopilot's drops.
    expect(out.snapshot.moves).toBe(out.moves);
  });
});

describe('the side exits on screen', () => {
  const ANGLE = Math.PI / 4;
  const top = rackSlotY(1);
  const centre = (x: number, z: number) => ({ x: x + 0.5 - level.size.width / 2, z: z + 0.5 - level.size.depth / 2 });
  function view() {
    const snap = new GameState(level).getSnapshot();
    const v = new LevelView(snap, defaultTheme, GAME_CONFIG, ANGLE);
    v.update(snap, 1 / 60, 0, ANGLE, 0);
    const group = (tag: string, id: string) => v.root.children.find((c) => c.userData[tag] === id)!;
    const mesh = (parent: Object3D, tag: string) => parent.children.find((c) => c.userData[tag] !== undefined) as Mesh<BufferGeometry, MeshStandardMaterial>;
    return { snap, v, input: group('beltInId', 'e1'), exit: (id: string) => group('beltOutId', id), mesh };
  }
  /** World-space triangles of a mesh, as the bounds of each. */
  const triangles = (mesh: Mesh): Box3[] => {
    mesh.updateWorldMatrix(true, false);
    const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const pos = geometry.getAttribute('position');
    const out: Box3[] = [];
    for (let i = 0; i < pos.count; i += 3) {
      const box = new Box3();
      for (let k = 0; k < 3; k++) box.expandByPoint(new Vector3().fromBufferAttribute(pos, i + k).applyMatrix4(mesh.matrixWorld));
      out.push(box);
    }
    return out;
  };
  /** The side exits: their unit, cell, belt cell. */
  const SIDES = [
    { id: 's2', at: centre(4, 2), belt: centre(3, 2) },
    { id: 's3', at: centre(2, 1), belt: centre(3, 1) },
  ];

  it('a tray of the belt\'s own table: the same top, the same closed base from the floor, joined to the belt\'s side', () => {
    const { v, input, mesh } = view();
    const table = triangles(mesh(input, 'beltTable'));
    for (const { at } of SIDES) {
      const inCell = table.filter((t) => Math.abs((t.min.x + t.max.x) / 2 - at.x) < 0.5 && Math.abs((t.min.z + t.max.z) / 2 - at.z) < 0.5);
      const bounds = inCell.reduce((all, t) => all.union(t), new Box3());
      expect(bounds.min.y).toBeCloseTo(0, 6);
      expect(bounds.max.y).toBeCloseTo(top - BELT.skin, 6);
      expect([bounds.min.z, bounds.max.z]).toEqual([expect.closeTo(at.z - BELT.halfW, 6), expect.closeTo(at.z + BELT.halfW, 6)]);
      // Out to the far edge of its cell; in, to the belt's side.
      const toBelt = Math.sign(centre(3, 0).x - at.x);
      const xs = [bounds.min.x, bounds.max.x].map((x) => (x - at.x) * toBelt).sort((a, b) => a - b);
      expect(xs[0]).toBeCloseTo(-0.5 + BELT.endGap, 6);
      expect(xs[1]).toBeGreaterThanOrEqual(1 - BELT.halfW - 1e-6);
    }
    v.dispose();
  });

  it('the belt\'s rail opens along the exit\'s cell, on its side only, and nothing the box passes stands in its way', () => {
    const { v, input, exit, mesh } = view();
    const rails = triangles(mesh(input, 'beltBand')).filter((t) => t.max.y > top + 1e-4);
    const covers = (x: number, z: number) => rails.some((t) => t.min.x - 1e-6 <= x && x <= t.max.x + 1e-6 && t.min.z - 1e-6 <= z && z <= t.max.z + 1e-6);
    const railX = BELT.band + BELT.edge.width / 2;
    for (const { at, belt } of SIDES) {
      const side = Math.sign(at.x - belt.x);
      for (const dz of [-0.45, 0, 0.45]) {
        expect(covers(belt.x + side * railX, belt.z + dz)).toBe(false);
        expect(covers(belt.x - side * railX, belt.z + dz)).toBe(true);
      }
    }
    // The box's footprint, a square with rounded corners, swept along its turn: clear of the rails, the input's guards
    // and the skirting. Up to the rails' height its rounded base is a little narrower.
    const { size, bevel } = boxDims(GAME_CONFIG);
    const core = size / 2 - bevel;
    const atRail = Math.sqrt(bevel ** 2 - (bevel - BELT.edge.height) ** 2);
    const obstacles = [
      ...rails.map((o) => ({ o, round: atRail })),
      ...[mesh(input, 'beltGuards'), ...SIDES.map(({ id }) => mesh(exit(id), 'beltSkirting'))].flatMap((m) => triangles(m).map((o) => ({ o, round: bevel }))),
    ];
    const R = CONVEYOR.turnRadius;
    for (const { at, belt } of SIDES) {
      const side = Math.sign(at.x - belt.x);
      for (let i = 0; i <= 200; i++) {
        const a = ((i / 200) * Math.PI) / 2;
        const p = { x: belt.x + side * R * (1 - Math.cos(a)), z: belt.z + R * (1 - Math.sin(a)) };
        for (const { o, round } of obstacles) {
          // Distance from the footprint's inner square to the obstacle, less its corner rounding.
          const dx = Math.max(o.min.x - (p.x + core), p.x - core - o.max.x, 0);
          const dz = Math.max(o.min.z - (p.z + core), p.z - core - o.max.z, 0);
          expect(Math.hypot(dx, dz), `${i} ${JSON.stringify(o)}`).toBeGreaterThan(round);
        }
      }
    }
    v.dispose();
  });

  it('its deck flush with the band, its cue painted flat, a low skirting in the belt\'s colour on its three outer edges, open to the belt', () => {
    const { v, exit, mesh } = view();
    for (const { id, at, belt } of SIDES) {
      const group = exit(id);
      const side = Math.sign(at.x - belt.x);
      const deck = new Box3().setFromObject(mesh(group, 'beltDeck'));
      expect(deck.max.y).toBeCloseTo(top, 6);
      // Up to the band itself: a threshold where the rail was.
      expect(side > 0 ? deck.min.x : deck.max.x).toBeCloseTo(belt.x + side * BELT.band, 6);
      const cue = new Box3().setFromObject(mesh(group, 'beltCue'));
      expect(cue.getSize(new Vector3()).x).toBeCloseTo(2 * BELT_CUE.halfW, 6);
      expect(cue.max.y - top).toBeLessThan(0.02);
      const skirting = triangles(mesh(group, 'beltSkirting'));
      expect(Math.max(...skirting.map((t) => t.max.y))).toBeCloseTo(top + BELT_SKIRTING.top, 6);
      for (const t of skirting) {
        const inner = side > 0 ? t.min.x : t.max.x;
        // Reaches the edge of the belt's table, no further; never across the way in.
        expect((inner - belt.x) * side).toBeGreaterThanOrEqual(BELT.halfW - 1e-6);
        if ((inner - at.x) * side < -0.45) expect(Math.min(Math.abs(t.min.z - at.z), Math.abs(t.max.z - at.z))).toBeGreaterThan(0.43);
      }
    }
    v.dispose();
  });

  it('the hints (P) light the exits whose cue fits the carried box; the one holding its destined box glows', () => {
    const { v, snap, exit, mesh } = view();
    const run = () => {
      for (let i = 0; i < 90; i++) v.update(snap, 1 / 60, i / 60, ANGLE, 0);
    };
    const lit = () => ['s1', 's2', 's3'].map((id) => mesh(exit(id), 'beltGlow').visible);
    const azulC = snap.boxes.find((b) => b.id === 'b4')!;
    azulC.carried = true;
    azulC.cell = null;
    snap.forklift.carrying = 'b4';
    v.setTargetHints(true);
    run();
    // Azul ■ fits «■» and «azul», not «coral».
    expect(lit()).toEqual([false, true, true]);
    v.setTargetHints(false);
    run();
    expect(lit()).toEqual([false, false, false]);
    v.dispose();
  });
});
