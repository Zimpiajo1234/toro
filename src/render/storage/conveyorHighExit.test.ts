import { Box3, Mesh, Vector3, type BufferGeometry, type MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../../config';
import { conveyorsOf } from '../../core/conveyors';
import { storageOf } from '../../core/storage';
import { cellToWorld, type GameSnapshot } from '../../core/types';
import { parseLevel } from '../../data/asciiLevel';
import text from '../../data/levels/pruebas/cinta-salida-alta.level?raw';
import { GameState } from '../../logic/GameState';
import { defaultTheme } from '../../themes/default';
import { BELT, BELT_CUE, BELT_ROD, BELT_SKIRTING, beltPlacement, beltRodsAt, beltTopY, ceilingUnderside } from '../builders/conveyor';
import { DIORAMA, boxDims } from '../dims';
import { LevelView } from '../LevelView';

/*
 * How a side exit off a ceiling run looks (docs/CONVEYOR.md T3): a tray of the run's own thin top beside it, hung from a
 * pair of rods of its own, nothing under it, open to the belt on its side; and how it ghosts, never its cue. World
 * space; the fixture's belt runs north along x = 3 and G, its high side exit, is at (4,3), east of the first ceiling cell.
 */

const LEVEL = parseLevel(text, 'prueba.level').level;
const YAW = Math.PI / 4;
const boxHeight = boxDims(GAME_CONFIG).height;
const top = beltTopY(2);
const under = ceilingUnderside(top);
const G = cellToWorld({ x: 4, z: 3 }, LEVEL.size);
const conveyor = conveyorsOf(LEVEL)[0];
const input = storageOf(LEVEL).find((u) => u.id === conveyor.input)!;
const placement = beltPlacement(conveyor, input, 'south', LEVEL);

type BeltMesh = Mesh<BufferGeometry, MeshStandardMaterial>;
function setup() {
  const snap = new GameState(LEVEL).getSnapshot();
  const view = new LevelView(snap, defaultTheme, GAME_CONFIG, YAW);
  view.root.updateMatrixWorld(true);
  const all = (tag: string, value?: unknown): BeltMesh[] => {
    const out: BeltMesh[] = [];
    view.root.traverse((o) => {
      if (o instanceof Mesh && o.userData[tag] !== undefined && (value === undefined || o.userData[tag] === value)) out.push(o as BeltMesh);
    });
    return out;
  };
  const exit = view.root.children.find((c) => c.userData.beltOutId === 's3')!;
  const own = (tag: string) => exit.children.find((c) => c.userData[tag] !== undefined) as BeltMesh;
  const step = (seconds: number, yaw = YAW) => {
    for (let t = 0; t < seconds; t += 1 / 60) view.update(snap, 1 / 60, t, yaw, 0);
  };
  return { snap, view, all, own, step };
}
const bounds = (mesh: Mesh) => new Box3().setFromObject(mesh, true);
/** World-space triangle bounds of a mesh. */
const triangles = (mesh: Mesh): Box3[] => {
  const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const pos = geometry.getAttribute('position');
  return Array.from({ length: pos.count / 3 }, (_, t) => new Box3().setFromPoints([0, 1, 2].map((k) => new Vector3().fromBufferAttribute(pos, 3 * t + k).applyMatrix4(mesh.matrixWorld))));
};
const boxOpacity = (view: LevelView, id: string) => {
  let out = NaN;
  view.root.children.find((c) => c.userData.boxId === id)!.traverse((o) => {
    if (Number.isNaN(out) && o instanceof Mesh && (o.material as MeshStandardMaterial).isMeshStandardMaterial) out = (o.material as MeshStandardMaterial).opacity;
  });
  return out;
};

describe('a high side exit on screen', () => {
  it('a tray as thin as the ceiling run, flush with it, on no base: nothing of the belt is under it', () => {
    const { view, all, own } = setup();
    const tray = bounds(own('beltPiece'));
    expect(own('beltPiece').userData.beltPiece).toBe('salida');
    expect([tray.min.y, tray.max.y]).toEqual([expect.closeTo(under, 6), expect.closeTo(top - BELT.skin, 6)]);
    expect([tray.min.x, tray.max.x]).toEqual([expect.closeTo(G.x - 1 + BELT.halfW, 6), expect.closeTo(G.x + 0.5 - BELT.endGap, 6)]);
    expect([tray.min.z, tray.max.z]).toEqual([expect.closeTo(G.z - BELT.halfW, 6), expect.closeTo(G.z + BELT.halfW, 6)]);
    for (const tag of ['beltTable', 'beltPiece', 'beltBand', 'beltDeck', 'beltSkirting', 'beltRods'])
      for (const mesh of all(tag))
        for (const t of triangles(mesh)) {
          const c = t.getCenter(new Vector3());
          if (Math.abs(c.x - G.x) < 0.49 && Math.abs(c.z - G.z) < 0.49) expect(t.min.y, tag).toBeGreaterThanOrEqual(under - 1e-6);
        }
    // The low side exit of the same belt keeps its closed base in the floor table.
    const low = cellToWorld({ x: 2, z: 6 }, LEVEL.size);
    const base = triangles(all('beltTable')[0]).filter((t) => t.max.x < low.x + 0.4);
    expect(Math.min(...base.map((t) => t.min.y))).toBeCloseTo(0, 6);
    view.dispose();
  });

  it('the run\'s rail opens along its cell on its side only; the floor one still ends at the ramp', () => {
    const { view, all } = setup();
    const railX = BELT.band + BELT.edge.width / 2;
    const rails = triangles(all('beltBand', 'techo')[0]).filter((t) => t.max.y > top + 1e-4);
    const covers = (x: number, z: number) => rails.some((t) => t.min.x - 1e-6 <= x && x <= t.max.x + 1e-6 && t.min.z - 1e-6 <= z && z <= t.max.z + 1e-6);
    for (const dz of [-0.45, 0, 0.45]) {
      expect(covers(G.x - 1 + railX, G.z + dz)).toBe(false);
      expect(covers(G.x - 1 - railX, G.z + dz)).toBe(true);
    }
    // Past it, the rail goes on.
    expect(covers(G.x - 1 + railX, G.z - 1)).toBe(true);
    const foot = cellToWorld({ x: 3, z: 6 }, LEVEL.size).z - 0.5;
    const floor = all('beltBand').filter((m) => typeof m.userData.beltBand !== 'string' || !['rampa', 'techo'].includes(m.userData.beltBand));
    for (const mesh of floor) if (bounds(mesh).max.y < top - 0.1) expect(bounds(mesh).min.z).toBeGreaterThanOrEqual(foot - 1e-6);
    view.dispose();
  });

  it('hangs from its own pair of rods, at the middle of its sides; the run has none where the box turns off, and the rest stay', () => {
    const { view, all, own } = setup();
    expect(beltRodsAt(placement)).toEqual({ run: [4, 5], exit: [6] });
    const posts = (mesh: Mesh) => {
      const at = new Set<string>();
      const pos = mesh.geometry.getAttribute('position');
      const box = new Vector3();
      for (let i = 0; i < pos.count; i++) {
        box.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        const z = Math.round((box.z - G.z) * 2) / 2;
        at.add(`${box.x < G.x - 1 ? 'w' : box.x < G.x - 0.25 ? 'e' : 'tray'} ${z}`);
      }
      return [...at].sort();
    };
    const run = all('beltRods').find((m) => m.userData.beltRods === 2)!;
    expect(posts(run)).toEqual(['e -1', 'w -1', 'w 0']);
    const pair = own('beltRods');
    expect(posts(pair)).toEqual(['tray -0.5', 'tray 0.5']);
    const box = bounds(pair);
    expect([box.min.y, box.max.y]).toEqual([expect.closeTo(under, 6), expect.closeTo(DIORAMA.wallHeight, 6)]);
    expect([box.min.z, box.max.z]).toEqual([expect.closeTo(G.z - BELT_ROD.x - BELT_ROD.cap.radius, 2), expect.closeTo(G.z + BELT_ROD.x + BELT_ROD.cap.radius, 2)]);
    view.dispose();
  });

  it('its cue painted flat at level 2, its skirting low on its three outer edges, in the belt\'s colour', () => {
    const { view, own, all } = setup();
    const cue = bounds(own('beltCue'));
    expect(cue.min.y).toBeGreaterThan(top - 1e-6);
    expect(cue.max.y).toBeLessThan(top + 0.02);
    expect(cue.getSize(new Vector3()).x).toBeCloseTo(2 * BELT_CUE.halfW, 6);
    const skirting = own('beltSkirting');
    expect(bounds(skirting).max.y).toBeCloseTo(top + BELT_SKIRTING.top, 6);
    // Open to the belt: none of it across the way in.
    for (const t of triangles(skirting)) if (t.min.x < G.x - 0.45) expect(Math.min(Math.abs(t.min.z - G.z), Math.abs(t.max.z - G.z))).toBeGreaterThan(0.43);
    // The same tint as the belt's other exits.
    for (const other of all('beltSkirting')) expect(other.geometry.getAttribute('color').getX(0)).toBeCloseTo(skirting.geometry.getAttribute('color').getX(0), 6);
    view.dispose();
  });

  it('ghosts over the forklift behind it, whole but for its cue; softly over a box behind it; solid again in the open', () => {
    const { snap, view, own, step } = setup();
    const park = (x: number, z: number) => (snap.forklift.pos = cellToWorld({ x, z }, LEVEL.size));
    park(1, 9);
    step(1.5);
    expect(own('beltPiece').material.opacity).toBe(1);
    // Behind it from the default camera (which looks from the south-east).
    park(3, 1);
    snap.forklift.pos = { x: G.x - 0.6, z: G.z - 0.9 };
    step(1.5);
    for (const tag of ['beltPiece', 'beltSkirting', 'beltRods']) expect(own(tag).material.opacity, tag).toBeLessThan(0.45);
    expect(own('beltCue').material.opacity).toBe(1);
    park(1, 9);
    step(2);
    expect(own('beltPiece').material.opacity).toBe(1);
    // A box resting behind it asks for less.
    const box = snap.boxes.find((b) => b.id === 'b4')!;
    box.cell = { x: 3, z: 2 };
    box.pos = { x: G.x - 0.6, z: G.z - 0.9 };
    step(1.5);
    const soft = own('beltPiece').material.opacity;
    expect(soft).toBeGreaterThan(0.5);
    expect(soft).toBeLessThan(0.7);
    expect(own('beltCue').material.opacity).toBe(1);
    view.dispose();
  });

  it('the box turning off onto it is the tray\'s from half way over: it fades with it, and one resting there never makes it ghost', () => {
    const { snap, view, own, step } = setup();
    const rider = snap.boxes.find((b) => b.id === 'b2')!;
    const state = snap.conveyors[0];
    Object.assign(state, { phase: 'running', running: true, boxId: rider.id, exitSlotId: 's3:0:2', progress: 0.95 });
    state.ride!.y = top;
    rider.slotId = 'e1:0:1';
    rider.cell = null;
    snap.storageSlots.find((s) => s.id === 'e1:0:1')!.occupiedBy = rider.id;
    rider.pos = { x: G.x - 0.1, z: G.z };
    snap.forklift.pos = cellToWorld({ x: 1, z: 9 }, LEVEL.size);
    step(1.5);
    expect(own('beltPiece').material.opacity).toBe(1);
    expect(boxOpacity(view, rider.id)).toBe(1);
    snap.forklift.pos = { x: G.x - 0.6, z: G.z - 0.9 };
    step(1.5);
    expect(own('beltPiece').material.opacity).toBeLessThan(0.45);
    expect(boxOpacity(view, rider.id)).toBeLessThan(0.6);
    // Arrived and at rest: solid in the open, both of them.
    snap.storageSlots.find((s) => s.id === 'e1:0:1')!.occupiedBy = null;
    snap.storageSlots.find((s) => s.id === 's3:0:2')!.occupiedBy = rider.id;
    Object.assign(rider, { slotId: 's3:0:2', cell: { x: 4, z: 3 }, level: 2, pos: { ...G } });
    Object.assign(state, { phase: 'idle', running: false, boxId: null, exitSlotId: undefined, progress: 0 });
    snap.forklift.pos = cellToWorld({ x: 1, z: 9 }, LEVEL.size);
    step(2);
    expect(own('beltPiece').material.opacity).toBe(1);
    expect(boxOpacity(view, rider.id)).toBe(1);
    // Its unit is framed as tall as a box on it, no more.
    expect(view.fitBoxes.filter((fit) => Math.abs(fit.max.y - (top + boxHeight)) < 1e-6)).toHaveLength(3);
    view.dispose();
  });

  it('the target hints (P) light it up there for the boxes its cue fits', () => {
    const { snap, view, own } = setup();
    const lights = (snapshot: GameSnapshot, id: string) => {
      snapshot.forklift.carrying = id;
      for (const box of snapshot.boxes) box.carried = box.id === id;
      let on = false;
      for (let t = 0; t < 5; t += 1 / 60) {
        view.update(snapshot, 1 / 60, t, YAW, 0);
        // Once the last one's light is out.
        if (t > 2) on ||= own('beltGlow').visible;
      }
      return on;
    };
    view.setTargetHints(true);
    expect([lights(snap, 'b1'), lights(snap, 'b2')]).toEqual([true, true]);
    expect(lights(snap, 'b3')).toBe(false);
    view.dispose();
  });
});
