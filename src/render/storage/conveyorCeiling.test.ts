import { Box3, Color, Mesh, Vector3, type BufferGeometry, type MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../../config';
import { beltProfileOf, surfaceAt, surfaceHeight } from '../../core/beltProfile';
import { UNDER_CEILING_STACK, ceilingCellsOf, conveyorsOf } from '../../core/conveyors';
import { storageOf } from '../../core/storage';
import { cellToWorld, type GameSnapshot, type LevelData } from '../../core/types';
import { parseLevel } from '../../data/asciiLevel';
import benchmarkText from '../../data/levels/especiales/benchmark.level?raw';
import ceilingText from '../../data/levels/pruebas/cinta-techo.level?raw';
import exitsText from '../../data/levels/pruebas/cinta-salidas.level?raw';
import floorText from '../../data/levels/pruebas/cinta.level?raw';
import crossText from '../../data/levels/pruebas/cinta-cruce.level?raw';
import underText from '../../data/levels/pruebas/cinta-debajo.level?raw';
import { GameState } from '../../logic/GameState';
import { defaultTheme } from '../../themes/default';
import { BELT, BELT_ROD, beltPlacement, beltRodsAt, beltTopY, buildBeltTable, buildCeilingBand, buildCeilingTable, buildHighExitTable, buildRampBand, buildRampTable, ceilingUnderside } from '../builders/conveyor';
import { DIORAMA, FORK, boxDims, rackSlotY } from '../dims';
import { LevelView } from '../LevelView';

/*
 * How a belt with a ramp and a ceiling run looks (docs/CONVEYOR.md T1): one continuous piece on a closed base up its
 * ramp, then a thin top with nothing under it but the rods at its sides, high enough for a box on a floor belt to pass
 * below; and how its high pieces, and the boxes on them, turn into ghosts while they hide the forklift, never its cue.
 * World space; the fixture's belt runs north along x = 3 (cells A (3,6) to B (3,0)).
 */

const level = (text: string, file = 'prueba.level'): LevelData => parseLevel(text, file).level;
const CEILING = level(ceilingText);
const BENCHMARK = level(benchmarkText);
const YAW = Math.PI / 4;
const boxHeight = boxDims(GAME_CONFIG).height;

const placementOf = (lvl: LevelData, belt = 0) => {
  const conveyor = conveyorsOf(lvl)[belt];
  const input = storageOf(lvl).find((u) => u.id === conveyor.input)!;
  if (input.access.kind !== 'front') throw new Error('a belt input is loaded from its front');
  return beltPlacement(conveyor, input, input.access.facing, lvl);
};
const placement = placementOf(CEILING);
const profile = placement.profile!;
/** Belt-local z (from A's centre toward B) of a world point of the fixture. */
const along = (p: Vector3) => placement.z! - p.z;

const triangles = (geometry: BufferGeometry) => {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos = flat.getAttribute('position');
  const nor = flat.getAttribute('normal');
  const col = flat.getAttribute('color');
  return Array.from({ length: pos.count / 3 }, (_, t) => {
    const at = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(pos, 3 * t + k));
    const n = nor ? [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(nor, 3 * t + k)) : [];
    const face = new Vector3().crossVectors(at[1].clone().sub(at[0]), at[2].clone().sub(at[0]));
    return { at, n, face, color: col ? new Color(col.getX(3 * t), col.getY(3 * t), col.getZ(3 * t)) : new Color() };
  });
};
const near = (a: Color, hex: string) => {
  const b = new Color(hex);
  return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) < 1e-4;
};
const boundsOf = (geometry: BufferGeometry) => new Box3().setFromPoints(triangles(geometry).flatMap((t) => t.at));

/** Every belt mesh of a view with this userData tag. */
function tagged(view: LevelView, tag: string, value?: unknown): Mesh<BufferGeometry, MeshStandardMaterial>[] {
  const out: Mesh<BufferGeometry, MeshStandardMaterial>[] = [];
  view.root.traverse((o) => {
    if (o instanceof Mesh && o.userData[tag] !== undefined && (value === undefined || o.userData[tag] === value)) out.push(o as Mesh<BufferGeometry, MeshStandardMaterial>);
  });
  return out;
}
const opacityOf = (view: LevelView, piece: 'rampa' | 'techo' | 'final') => tagged(view, 'beltPiece', piece)[0].material.opacity;
function step(view: LevelView, snap: GameSnapshot, seconds: number, yaw = YAW): void {
  for (let t = 0; t < seconds; t += 1 / 60) view.update(snap, 1 / 60, t, yaw, 0);
}
const viewOf = (lvl: LevelData) => {
  const snap = new GameState(lvl).getSnapshot();
  return { snap, view: new LevelView(snap, defaultTheme, GAME_CONFIG, YAW) };
};

describe('render/builders: a belt\'s ramp and ceiling run', () => {
  it('leaves room under the ceiling for a box riding a floor belt (T2)', () => {
    const under = ceilingUnderside(beltTopY(2));
    expect(rackSlotY(1) + boxHeight).toBeCloseTo(1.42, 3);
    expect(under).toBeGreaterThan(rackSlotY(1) + boxHeight + 0.03);
    // The lowest of it that is drawn: its table, its band and its exit's.
    for (const build of [buildCeilingTable, buildCeilingBand, buildHighExitTable]) expect(boundsOf(build(placement, defaultTheme)).min.y).toBeGreaterThanOrEqual(under - 1e-6);
  });

  it('holds what the rules say fits under it (UNDER_CEILING_STACK): a box on the low forks clears it, one lifted onto another does not', () => {
    const under = ceilingUnderside(beltTopY(2));
    expect(UNDER_CEILING_STACK).toBe(1);
    // A load rides FORK.upY over the level its forks stand at, a box height a level.
    const top = (stacked: number) => stacked * boxHeight + FORK.upY + boxHeight;
    expect(top(UNDER_CEILING_STACK - 1)).toBeLessThan(under - 0.4);
    expect(top(UNDER_CEILING_STACK)).toBeGreaterThan(under);
  });

  it('nothing stands under the ceiling run nor the high exit: the near-black base ends with the ramp', () => {
    const { view } = viewOf(CEILING);
    const low: number[] = [];
    view.root.updateMatrixWorld(true);
    view.root.traverse((o) => {
      if (!(o instanceof Mesh) || !Object.keys(o.userData).some((k) => k.startsWith('belt'))) return;
      if (['beltButton', 'beltButtonIcon', 'beltButtonHalo'].some((k) => o.userData[k] !== undefined)) return;
      for (const { at } of triangles(o.geometry as BufferGeometry)) {
        const c = at.reduce((s, p) => s.add(p), new Vector3()).divideScalar(3).applyMatrix4(o.matrixWorld);
        if (along(c) > profile.crestU + 1e-3) low.push(c.y);
      }
    });
    expect(low.length).toBeGreaterThan(0);
    expect(Math.min(...low)).toBeGreaterThanOrEqual(ceilingUnderside(profile.high) - 1e-6);
    view.dispose();
  });

  it('one continuous piece: floor table, ramp and ceiling meet flush, as wide, in the same two colours', () => {
    const floor = boundsOf(buildBeltTable(placement, beltTopY(1), defaultTheme));
    const ramp = boundsOf(buildRampTable(placement, defaultTheme));
    const ceiling = boundsOf(buildCeilingTable(placement, defaultTheme));
    const exit = boundsOf(buildHighExitTable(placement, defaultTheme));
    // North is −z: each one starts where the last ended.
    expect(ramp.max.z).toBeCloseTo(floor.min.z, 6);
    expect(ceiling.max.z).toBeCloseTo(ramp.min.z, 6);
    expect(exit.max.z).toBeCloseTo(ceiling.min.z, 6);
    expect([floor.max.y, ramp.max.y, ceiling.max.y]).toEqual([
      expect.closeTo(profile.low - BELT.skin, 6),
      expect.closeTo(profile.high - BELT.skin, 6),
      expect.closeTo(profile.high - BELT.skin, 6),
    ]);
    for (const box of [floor, ramp, ceiling, exit]) expect([box.min.x, box.max.x]).toEqual([floor.min.x, floor.max.x]);
    const c = defaultTheme.conveyor;
    for (const { color } of triangles(buildRampTable(placement, defaultTheme))) expect(near(color, c.side) || near(color, c.top)).toBe(true);
    // Its base is closed down to the floor, up to the slab all along.
    const base = triangles(buildRampTable(placement, defaultTheme)).filter((t) => near(t.color, c.side)).flatMap((t) => t.at);
    expect(Math.min(...base.map((p) => p.y))).toBeCloseTo(0, 6);
    for (const p of base) if (p.y > 1e-6) expect(surfaceHeight(profile, along(p)) - p.y).toBeGreaterThan(BELT.skin);
  });

  it('the ramp\'s faces look outward, their normals with them (it is never seen through)', () => {
    for (const build of [buildRampTable, buildRampBand]) {
      let volume = 0;
      for (const { at, n, face } of triangles(build(placement, defaultTheme))) {
        volume += at[0].dot(new Vector3().crossVectors(at[1], at[2])) / 6;
        if (face.length() < 1e-9) continue;
        for (const normal of n) expect(normal.dot(face)).toBeGreaterThan(0);
      }
      expect(volume).toBeGreaterThan(0);
    }
  });

  it('its band lies on the surface the boxes ride, all the way up', () => {
    const c = defaultTheme.conveyor;
    let tops = 0;
    for (const { at, n, color } of triangles(buildRampBand(placement, defaultTheme))) {
      if (!near(color, c.belt) || n[0].y < 0.5) continue;
      for (const p of at) {
        tops++;
        expect(p.y).toBeCloseTo(surfaceHeight(profile, along(p)), 5);
      }
    }
    expect(tops).toBeGreaterThan(0);
  });

  it('its stripes run on over the joints, one period apart from the foot of the ramp to the exit', () => {
    const { snap, view } = viewOf(CEILING);
    const { period, width } = BELT.stripe;
    const at = { u: 0, y: 0, angle: 0 };
    /** How far along the surface the point `u` along the map is (bisected: both only grow). */
    const lengthTo = (u: number) => {
      let [a, b] = [0, 10];
      for (let k = 0; k < 50; k++) {
        const s = (a + b) / 2;
        surfaceAt(profile, s, at);
        if (at.u < u) a = s;
        else b = s;
      }
      return a;
    };
    for (const travel of [0, 0.1, 0.37]) {
      const covered: [number, number][] = [];
      snap.conveyors[0].travel = travel;
      step(view, snap, 1 / 60);
      const stripes = tagged(view, 'beltStripes');
      expect(stripes.length).toBeGreaterThanOrEqual(3);
      for (const mesh of stripes) {
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i += 6) {
          const ends = [0, 1].map((k) => new Vector3().fromBufferAttribute(pos, i + k));
          // On the band: never under it, nor off it.
          for (const p of ends) {
            const lift = p.y - surfaceHeight(profile, along(p));
            expect(lift).toBeGreaterThan(0);
            expect(lift).toBeLessThan(0.01);
          }
          const [a, b] = ends.map((p) => lengthTo(along(p)));
          if (b - a > 1e-4) covered.push([a, b]);
        }
      }
      // One row along the whole surface: every stripe a period from the last, whole once its parts over a joint meet.
      covered.sort((a, b) => a[0] - b[0]);
      const row: [number, number][] = [];
      for (const [a, b] of covered) {
        const last = row.at(-1);
        if (last && a - last[1] < 3e-3) last[1] = b;
        else row.push([a, b]);
      }
      const inner = row.slice(1, -1);
      expect(inner.length).toBeGreaterThan(15);
      inner.forEach(([a, b], k) => {
        expect(b - a).toBeCloseTo(width, 2);
        if (k > 0) expect(a - inner[k - 1][0]).toBeCloseTo(period, 2);
      });
    }
    view.dispose();
  });

  it('thin rods in pairs, one pair a cell past the ramp, at the sides, from under the belt up to the walls\' top; they never widen the frame', () => {
    const { run, exit } = beltRodsAt(placement);
    expect([run, exit]).toEqual([[4, 5], [6]]);
    expect(BELT_ROD.top).toBe(DIORAMA.wallHeight);
    // Clear of the box riding between them, and of the belt's cell edges.
    expect(BELT_ROD.x - BELT_ROD.radius).toBeGreaterThan(BELT.halfW - 1e-9);
    expect(BELT_ROD.x + BELT_ROD.cap.radius).toBeLessThan(0.55);
    const { view } = viewOf(CEILING);
    const rods = tagged(view, 'beltRods');
    expect(rods.map((r) => r.userData.beltRods)).toEqual([2, 1]);
    const box = rods.reduce((b, r) => b.expandByObject(r), new Box3());
    expect([box.min.y, box.max.y]).toEqual([expect.closeTo(ceilingUnderside(profile.high), 6), expect.closeTo(DIORAMA.wallHeight, 6)]);
    // The frame is as tall as with a floor belt (the walls'), and no unit's box reaches past the top of a box on the ceiling.
    const floor = viewOf(level(floorText)).view;
    const tallest = (v: LevelView) => Math.max(...v.fitBoxes.map((fit) => fit.max.y));
    expect(tallest(view)).toBe(tallest(floor));
    expect(view.fitBoxes.filter((fit) => Math.abs(fit.max.y - (profile.high + boxHeight)) < 1e-6)).toHaveLength(2);
    floor.dispose();
    view.dispose();
  });

  it('a level without one is framed as it was: a floor belt\'s box is its table and what stands on it, nothing taller', () => {
    for (const text of [floorText, exitsText]) {
      const lvl = level(text);
      const { view } = viewOf(lvl);
      const inputs = storageOf(lvl).map((u, i) => ({ u, fit: view.fitBoxes.length - storageOf(lvl).length + i })).filter(({ u }) => u.skin === 'beltIn');
      expect(inputs.length).toBeGreaterThan(0);
      expect(tagged(view, 'beltPiece')).toEqual([]);
      expect(tagged(view, 'beltRods')).toEqual([]);
      const belts = tagged(view, 'beltTable').map((m) => new Box3().setFromObject(m));
      for (const box of belts) expect(box.max.y).toBeCloseTo(rackSlotY(1) - BELT.skin, 6);
      view.dispose();
    }
  });
});

describe('render/storage: the high exit', () => {
  it('its cue lies flat on its deck at level 2, lit there, its skirting low around it', () => {
    const { view } = viewOf(CEILING);
    const [cue] = tagged(view, 'beltCue');
    const box = new Box3().setFromObject(cue);
    expect(box.min.y).toBeGreaterThan(rackSlotY(2) - 1e-6);
    expect(box.max.y).toBeLessThan(rackSlotY(2) + 0.02);
    const at = cellToWorld({ x: 3, z: 0 }, CEILING.size);
    const centre = box.getCenter(new Vector3());
    expect([centre.x, centre.z]).toEqual([expect.closeTo(at.x, 2), expect.closeTo(at.z, 2)]);
    const skirting = new Box3().setFromObject(tagged(view, 'beltSkirting')[0]);
    expect(skirting.min.y).toBeGreaterThanOrEqual(ceilingUnderside(profile.high) - 1e-6);
    expect(skirting.max.y).toBeLessThan(rackSlotY(2) + 0.25 * boxHeight);
    view.dispose();
  });

  it('with the target hints (P) its light pulses up there for the box that fits it, and only then; its burst bursts there too', () => {
    const { snap, view } = viewOf(CEILING);
    const [glow] = tagged(view, 'beltGlow');
    const carry = (id: string) => {
      snap.forklift.carrying = id;
      for (const box of snap.boxes) box.carried = box.id === id;
    };
    /** Whether its band of light shows at any moment of the next seconds. */
    const lights = () => {
      let on = false;
      for (let t = 0; t < 3; t += 1 / 60) {
        view.update(snap, 1 / 60, t, YAW, 0);
        on ||= glow.visible;
      }
      return on;
    };
    carry('b1');
    expect(lights()).toBe(false);
    view.setTargetHints(true);
    expect(lights()).toBe(true);
    const box = new Box3().setFromObject(glow);
    expect(box.min.y).toBeGreaterThan(rackSlotY(2));
    expect(box.max.y).toBeLessThan(rackSlotY(2) + 0.02);
    carry('b2');
    lights();
    expect(lights()).toBe(false);
    const slot = snap.storageSlots.find((s) => s.id === 's1:0:2')!;
    const burst = view['unitById'].get('s1')!.burstAt(slot, YAW, { x: 0, y: 0, z: 0, yaw: 0, halfW: 0, halfH: 0 });
    expect([burst.x, burst.y, burst.z]).toEqual([slot.pos.x, rackSlotY(2), slot.pos.z]);
    view.dispose();
  });
});

describe('render: a high belt that hides the forklift turns into a ghost', () => {
  const park = (snap: GameSnapshot, lvl: LevelData, cell: { x: number; z: number }) => {
    snap.forklift.pos = cellToWorld(cell, lvl.size);
  };

  it('each piece on its own while it hides it, solid again once it does not; the floor run and the cue never fade', () => {
    const { snap, view } = viewOf(CEILING);
    park(snap, CEILING, { x: 5, z: 7 });
    step(view, snap, 1);
    expect([opacityOf(view, 'rampa'), opacityOf(view, 'techo'), opacityOf(view, 'final')]).toEqual([1, 1, 1]);

    // Right behind the ramp, from the default camera (which looks from the south-east).
    park(snap, CEILING, { x: 2, z: 3 });
    step(view, snap, 1.5);
    expect(opacityOf(view, 'rampa')).toBeLessThan(0.45);
    const rampParts = [...tagged(view, 'beltPiece', 'rampa'), ...tagged(view, 'beltBand', 'rampa')];
    for (const part of rampParts) {
      expect(part.material.opacity).toBeLessThan(0.45);
      expect(part.material.depthWrite).toBe(false);
    }
    expect(tagged(view, 'beltTable')[0].material.opacity).toBe(1);

    // Behind the ceiling run: only that one.
    park(snap, CEILING, { x: 2, z: 1 });
    step(view, snap, 2);
    expect(opacityOf(view, 'techo')).toBeLessThan(0.45);
    expect(opacityOf(view, 'rampa')).toBe(1);

    // The camera turned round, behind the high exit: it fades but for its cue.
    park(snap, CEILING, { x: 4, z: 1 });
    step(view, snap, 2, YAW + Math.PI);
    expect(opacityOf(view, 'final')).toBeLessThan(0.45);
    expect(tagged(view, 'beltSkirting')[0].material.opacity).toBeLessThan(0.45);
    expect(tagged(view, 'beltCue')[0].material.opacity).toBe(1);

    // Back to the default camera, in the open: all solid.
    park(snap, CEILING, { x: 5, z: 7 });
    step(view, snap, 2);
    expect([opacityOf(view, 'rampa'), opacityOf(view, 'techo'), opacityOf(view, 'final')]).toEqual([1, 1, 1]);
    view.dispose();
  });

  it('the box riding a ghosted piece fades with it, and is solid again past it', () => {
    const state = new GameState(CEILING);
    const snap = state.getSnapshot();
    const view = new LevelView(snap, defaultTheme, GAME_CONFIG, YAW);
    const box = snap.boxes[0];
    const length = placement.cells + 1 + (profile.crestS - profile.crestU);
    const s = (profile.foot + profile.crestS) / 2;
    Object.assign(snap.conveyors[0], { phase: 'running', running: true, boxId: box.id, exitSlotId: 's1:0:2', progress: s / length });
    snap.conveyors[0].ride!.y = 1.15;
    snap.conveyors[0].ride!.pitch = profile.slope;
    box.slotId = 'e1:0:1';
    const slot = snap.storageSlots.find((x) => x.id === 'e1:0:1')!;
    slot.occupiedBy = box.id;
    box.pos = cellToWorld({ x: 3, z: 3.5 }, CEILING.size);
    const material = () => {
      const group = view.root.children.find((c) => c.userData.boxId === box.id)!;
      let out: MeshStandardMaterial | null = null;
      group.traverse((o) => {
        if (!out && o instanceof Mesh && (o.material as MeshStandardMaterial).isMeshStandardMaterial) out = o.material as MeshStandardMaterial;
      });
      return out! as MeshStandardMaterial;
    };
    park(snap, CEILING, { x: 5, z: 7 });
    step(view, snap, 1);
    expect(material().opacity).toBe(1);
    park(snap, CEILING, { x: 2, z: 3 });
    step(view, snap, 1.5);
    expect(opacityOf(view, 'rampa')).toBeLessThan(0.45);
    expect(material().opacity).toBeLessThan(0.6);
    park(snap, CEILING, { x: 5, z: 7 });
    step(view, snap, 2);
    expect(material().opacity).toBe(1);
    view.dispose();
  });

  /** The opacity box `id` is drawn with. */
  const boxOpacity = (view: LevelView, id: string) => {
    let out = NaN;
    view.root.children.find((c) => c.userData.boxId === id)!.traverse((o) => {
      if (Number.isNaN(out) && o instanceof Mesh && (o.material as MeshStandardMaterial).isMeshStandardMaterial) out = (o.material as MeshStandardMaterial).opacity;
    });
    return out;
  };
  /** Softly see-through: what a resting thing behind it asks for, never what the forklift does. */
  const soft = (opacity: number) => opacity > 0.5 && opacity < 0.7;

  it('a box or a zone under the ceiling run (T2) shows through it, softly, and never fades with it; the box overhead does', () => {
    const lvl = level(underText);
    const { snap, view } = viewOf(lvl);
    park(snap, lvl, { x: 6, z: 9 });
    step(view, snap, 1.5);
    const under = snap.boxes.find((b) => b.cell?.x === 3 && b.cell.z === 2)!;
    expect(soft(opacityOf(view, 'techo'))).toBe(true);
    expect(boxOpacity(view, under.id)).toBe(1);
    // One riding right over it goes with the belt; the forklift behind both, the belt fades more; the lower box, never.
    const rider = snap.boxes.find((b) => b.id === 'b1')!;
    Object.assign(snap.conveyors[0], { phase: 'running', running: true, boxId: rider.id, exitSlotId: 's1:0:2', progress: 0.75 });
    snap.conveyors[0].ride!.y = rackSlotY(2);
    rider.slotId = 'e1:0:1';
    snap.storageSlots.find((s) => s.id === 'e1:0:1')!.occupiedBy = rider.id;
    rider.pos = cellToWorld({ x: 3, z: 2 }, lvl.size);
    park(snap, lvl, { x: 2, z: 1 });
    step(view, snap, 1.5);
    expect(opacityOf(view, 'techo')).toBeLessThan(0.45);
    expect(boxOpacity(view, rider.id)).toBeLessThan(0.6);
    expect(boxOpacity(view, under.id)).toBe(1);
    view.dispose();
  });

  it('the cues of the low exits (T2) show through a ceiling run over them or in front of them, from every side of the camera', () => {
    for (const lvl of [level(crossText), BENCHMARK]) {
      const { snap, view } = viewOf(lvl);
      expect(ceilingCellsOf(lvl).some((c) => c.under === 'exit')).toBe(true);
      for (let turn = 0; turn < 4; turn++) {
        step(view, snap, 1.5, YAW + (turn * Math.PI) / 2);
        expect(opacityOf(view, 'techo'), `${lvl.id} ${turn}`).toBeLessThan(0.7);
        for (const cue of tagged(view, 'beltCue')) expect(cue.material.opacity).toBe(1);
      }
      view.dispose();
    }
  });

  it('the Benchmark starts with its ceiling run softly see-through, over the first belt and the box under it', () => {
    const { snap, view } = viewOf(BENCHMARK);
    step(view, snap, 1.5);
    // Its ramp, its run, G and its side exit K (T3).
    expect(tagged(view, 'beltPiece').map((m) => m.userData.beltPiece)).toEqual(['rampa', 'techo', 'final', 'salida']);
    expect(soft(opacityOf(view, 'techo'))).toBe(true);
    for (const mesh of tagged(view, 'beltPiece')) expect(mesh.material.opacity).toBeGreaterThan(0.5);
    view.dispose();
  });

  it('floor belts never ghost (decision W)', () => {
    for (const text of [floorText, exitsText]) {
      const lvl = level(text);
      const { snap, view } = viewOf(lvl);
      const cell = conveyorsOf(lvl)[0].cells[0];
      park(snap, lvl, { x: cell.x - 1, z: cell.z });
      step(view, snap, 1);
      for (const tag of ['beltTable', 'beltBand', 'beltDeck', 'beltSkirting']) for (const mesh of tagged(view, tag)) expect(mesh.material.opacity, tag).toBe(1);
      view.dispose();
    }
  });
});

it('beltProfileOf is null on every floor belt of the fixtures: nothing of the above touches them', () => {
  for (const text of [floorText, exitsText]) for (const belt of conveyorsOf(level(text))) expect(beltProfileOf(belt.cells)).toBeNull();
});
