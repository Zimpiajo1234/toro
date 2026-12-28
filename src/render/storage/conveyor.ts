import { Box3, Group, Mesh, MeshStandardMaterial, Vector3, type BufferGeometry, type Material } from 'three';
import { conveyorOfUnit, conveyorsOf, isSideExit } from '../../core/conveyors';
import { FLOOR_BELT_LEVEL, rampExtra, type BeltProfile } from '../../core/beltProfile';
import { baseLevelOf, storageOf } from '../../core/storage';
import { cellToWorld, isFrontUnit, type GameSnapshot, type LevelData, type LevelStorage, type StorageSlotState } from '../../core/types';
import {
  BELT,
  BELT_BURST,
  BELT_CUE,
  beltPlacement,
  ceilingUnderside,
  beltRodsAt,
  beltTopY,
  buildBeltBand,
  buildBeltButtonHaloGeometry,
  buildBeltButtonIcon,
  buildBeltButtonPad,
  buildBeltCue,
  buildBeltDeck,
  buildBeltGlowGeometry,
  buildBeltGuards,
  buildBeltIcon,
  buildBeltMarkerGeometry,
  buildBeltPad,
  buildBeltRods,
  buildBeltSkirting,
  buildBeltTable,
  buildCeilingBand,
  buildCeilingTable,
  buildHighExitTable,
  buildRampBand,
  buildRampTable,
  buildHighTrayTable,
  buildTrayRods,
  type BeltPlacement,
  type BeltTray,
} from '../builders/conveyor';
import { addLoadingLines, outwardYaw } from '../builders/rack';
import type { FitBox } from '../CameraRig';
import { createOverlayMaterial } from '../materials';
import { BeltButton, BeltStripes, buttonLightTone } from '../views/ConveyorView';
import { RackBay, SlotLight, type SlotTone } from '../views/RackView';
import { cueLookOf, levelLightOf, yawTowardCamera } from './common';
import type { BurstPlace, MarkerPlace, Occluder, StorageBuildContext, StorageSkinRender, StorageUnitView } from './types';

/*
 * The conveyor belt (docs/CONVEYOR.md): one adapter for its two skins over builders/conveyor and views/ConveyorView,
 * the belt a table at its height (H1b: its unit's base level, dims rackSlotY: a floor belt's level 1) on a closed base
 * (H1c: no legs, its side walls a soft near-black down to the floor). `beltIn`, the input: the belt's table, its band
 * with the white stripes that slide (it moves: `animate` follows snapshot.conveyors), its pad in the belt's identity
 * colour with the drop icon painted on it, its closed black side guards (loaded from its front only) and, painted on
 * the floor in front of it, a rack's loading line; worked like a rack slot (F up to the table top), so it shows the
 * chosen-level marker, flat on the pad's rim, when the forks are set to its slot (none at the table's face, below it).
 * With a button (H2b), the input also draws it on its own cell: a pad on the floor like its own, in the belt's identity
 * colour, with a cream back arrow turned with the belt, and round it a halo of its light on the floor (H2c). It
 * brightens, with a faint halo, while the forklift stands on it, dips on an accepted press and stays brightly lit, pad
 * and halo, while the belt runs back (fading out once the box rests on the input), and flashes, muted, on a refused one
 * (views/ConveyorView BeltButton); while the belt runs back its stripes slide backwards.
 * `beltOut`, the end exit: the table's last stretch, its deck with the cue sticker of its level painted flat on it and
 * its low skirting in the belt's identity colour; it lights like a rack slot (views/RackView SlotLight: only with its
 * destined box; it pulses while a box that fits its cue is carried, with the target hints) — at once as the box slides
 * in, no drop glide to wait for (`landDelay` 0). A side exit (H3) is the same skin and the same unit: a tray of the
 * table beside a belt cell (the input draws it with the rest of the table, and opens the belt's rail there), its deck
 * and skirting reaching the belt; lights, burst and hints like the end exit's. A floor belt never ghosts (a table lower
 * than the forklift) nor keeps the camera from it; the forklift never works at the end exit (no marker).
 *
 * A belt with a ramp (T1) stands taller than the forklift from there on, so its ramp, its ceiling run (both the input's)
 * and its high end exit (the exit's own) are pieces that ghost while they hide it (BeltPiece, over a rack's bay), each
 * with the box that rides or rests on it; what is painted on the exit's deck never fades. The rods the ceiling hangs from
 * fade with their piece, but neither hide anything nor move the frame. A side exit off the ceiling run (T3) is one more
 * such piece, its unit's own like the high end exit: only the tray's thin top, hung from its own two rods.
 */

/** The belt's identity colour (Theme.conveyor.identity, by its place among the level's belts). */
function identityOf(ctx: StorageBuildContext, index: number): string {
  const palette = ctx.theme.conveyor.identity;
  return palette[((index % palette.length) + palette.length) % palette.length];
}

/** The rubber of the band and the pad: painted, with a little more sheen than the furniture. */
function rubberMaterial(ctx: StorageBuildContext): MeshStandardMaterial {
  const material = ctx.bag.track(ctx.mats.painted.clone());
  material.roughness = 0.62;
  return material;
}

/** Half a box along the belt, a little short: the box is over a piece while more than its edge is. */
const HALF_BOX = 0.3;

/**
 * The volumes of a belt's high pieces, where a box is the belt's own: over its ramp, from the floor up (nothing goes under
 * it), and over its ceiling run, its high exit and its high side exits (T3), from their underside up (T2: what stands under
 * it is not on it).
 */
function highVolumes(placement: BeltPlacement, profile: BeltProfile): Box3[] {
  const sin = Math.sin(placement.ry ?? 0);
  const cos = Math.cos(placement.ry ?? 0);
  const volume = (from: number, to: number, bottom: number, left: number = -BELT.halfW, right: number = BELT.halfW) => {
    const box = new Box3();
    for (const x of [left, right])
      for (const z of [from, to]) box.expandByPoint(new Vector3((placement.x ?? 0) + cos * x + sin * z, x === left ? bottom : profile.high, (placement.z ?? 0) - sin * x + cos * z));
    return box;
  };
  const under = ceilingUnderside(profile.high);
  return [
    volume(profile.foot, profile.crestU, 0),
    volume(profile.crestU, placement.cells + 1.5 - BELT.endGap, under),
    ...placement.trays.filter((tray) => tray.high).map(({ z, side }) => volume(z - BELT.halfW, z + BELT.halfW, under, side - BELT.halfW, side + BELT.halfW)),
  ];
}

/**
 * The painted cues of the level's low belt exits: flat on their decks, a ceiling run over one or right in front of it
 * would cover it for good, so the high pieces ghost softly while they do (T2; Occluder `reveals`).
 */
function lowCues(level: LevelData): Box3[] {
  return storageOf(level).flatMap((unit) => {
    if (unit.skin !== 'beltOut' || !unit.columns[0]?.[0] || baseLevelOf(unit) !== FLOOR_BELT_LEVEL) return [];
    const at = cellToWorld(unit, level.size);
    const y = beltTopY(FLOOR_BELT_LEVEL);
    return [new Box3(new Vector3(at.x - BELT_CUE.halfW, y, at.z - BELT_CUE.halfH), new Vector3(at.x + BELT_CUE.halfW, y + BELT_CUE.lift, at.z + BELT_CUE.halfH))];
  });
}

/** The materials of one level's belts (a high piece fades on its own: it takes clones of them). */
interface BeltMaterials {
  readonly painted: MeshStandardMaterial;
  readonly rubber: MeshStandardMaterial;
  readonly stripe: MeshStandardMaterial;
}

/**
 * A high piece of a belt (T1): its ramp, its ceiling run, its high end exit or a high side one (T3). It ghosts by the racks' rule, look and pace
 * (views/RackView RackBay). What it hides behind is its own volume, and the box's too while one rides over it or rests on
 * it: so high a box hides the forklift where the bare belt does not. The boxes on the high pieces never make it ghost
 * (`holds`, highVolumes); one under its ceiling run does, softly, like any box behind it, and so do the cues of the floor
 * belts' exits (`reveals`, lowCues: T2).
 */
class BeltPiece {
  readonly bay: RackBay;
  private readonly top: number;

  constructor(
    private readonly ctx: StorageBuildContext,
    group: Group,
    holds: readonly Box3[],
    name: 'rampa' | 'techo' | 'final' | 'salida',
    table: BufferGeometry,
    material: MeshStandardMaterial,
  ) {
    this.bay = new RackBay(group, holds, 0, ctx.bag.track(table), ctx.bag.track(material.clone()), ctx.depthOnly, 'beltPiece', lowCues(ctx.level));
    this.bay.frame.userData.beltPiece = name;
    this.top = this.bay.bounds.max.y;
  }

  /** Another part of it, in a material of its own. */
  add(geometry: BufferGeometry, material: MeshStandardMaterial, cast: boolean): Mesh {
    return this.bay.addPart(this.ctx.bag.track(geometry), this.ctx.bag.track(material.clone()), cast);
  }

  /** `mesh` (one that keeps moving its own geometry: the stripes) as a part of it, in the material it comes with. */
  adopt(mesh: Mesh<BufferGeometry, MeshStandardMaterial>): void {
    this.ctx.bag.track(mesh.geometry);
    this.bay.adoptPart(mesh, false);
  }

  /** `loaded`: a box rides over it or rests on it (this frame's ghosts take it in). */
  load(loaded: boolean, boxTop: number): void {
    this.bay.bounds.max.y = loaded ? boxTop : this.top;
  }
}

/** Where a box rides over its belt, belt-local: `along` it from its input's centre and `aside`, off its middle (H3's turn). */
interface Rider {
  along: number;
  aside: number;
}

/** The box riding belt `belt` (one with a ramp), written into `out`; both NaN with none: over no piece at all. */
function riderAt(snapshot: GameSnapshot, belt: number, placement: BeltPlacement, out: Rider): Rider {
  out.along = out.aside = Number.NaN;
  const state = snapshot.conveyors[belt];
  if (!state?.ride || state.boxId === null) return out;
  for (let i = 0; i < snapshot.boxes.length; i++) {
    const { id, pos } = snapshot.boxes[i];
    if (id !== state.boxId) continue;
    const dx = pos.x - (placement.x ?? 0);
    const dz = pos.z - (placement.z ?? 0);
    const sin = Math.sin(placement.ry ?? 0);
    const cos = Math.cos(placement.ry ?? 0);
    out.along = sin * dx + cos * dz;
    out.aside = cos * dx - sin * dz;
  }
  return out;
}

/** The box is over the stretch `from` … `to` of its belt, or enough of it still is (HALF_BOX). */
function ridesOver({ along, aside }: Rider, from: number, to: number): boolean {
  return along > from - HALF_BOX && along < to + HALF_BOX && Math.abs(aside) < 0.5 + HALF_BOX;
}

/** Shared by both skins' units: nothing moves the frame; what ghosts, only on a belt with a ramp. */
abstract class BeltUnit implements StorageUnitView {
  readonly group = new Group();
  readonly bounds = new Box3();
  readonly occluders: Occluder[] = [];
  readonly beyondWall = null;
  fitBox: FitBox = { min: this.bounds.min, max: this.bounds.max };

  constructor(
    readonly id: string,
    private readonly boxHeight: number,
  ) {}

  /**
   * The unit's bounds and static frame, once it holds all its meshes: with high pieces, up to the top of a box riding
   * there (`top`), so the frame keeps it in.
   */
  protected seal(top = -Infinity): void {
    this.group.updateMatrixWorld(true);
    this.bounds.setFromObject(this.group);
    this.bounds.max.y = Math.max(this.bounds.max.y, top);
    this.fitBox = { min: this.bounds.min.clone(), max: this.bounds.max.clone() };
  }

  /** The rods high piece `piece` hangs from (so many `pairs`), added once the frame is taken: they cast shadows and fade, no more. */
  protected hang(piece: BeltPiece, rodsOf: BufferGeometry, pairs: number, painted: MeshStandardMaterial): void {
    const rods = piece.add(rodsOf, painted, true);
    rods.userData.beltRods = pairs;
    this.bounds.expandByObject(rods);
  }

  protected add(geometry: BufferGeometry, material: Material, cast: boolean): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }

  syncSlot(_slot: StorageSlotState, _invite: number, _carried: SlotTone | null, _time: number, _dt: number): void {}

  playWave(_slotId: string, _delay: number): void {}

  /** A ring around the box resting on the table top, on the face the camera sees, and sparkles out of it. */
  burstAt(slot: StorageSlotState, cameraYaw: number, out: BurstPlace): BurstPlace {
    out.x = slot.pos.x;
    out.y = beltTopY(slot.level);
    out.z = slot.pos.z;
    out.yaw = yawTowardCamera(slot.facing, cameraYaw);
    out.halfW = BELT_BURST.halfW;
    out.halfH = this.boxHeight / 2;
    return out;
  }

  markerAt(_slot: StorageSlotState, _out: MarkerPlace): MarkerPlace | null {
    return null;
  }

  hidesActorAt(_slotId: string): boolean {
    return false;
  }
}

/**
 * A belt's input: the belt's table, its band (whose stripes slide with its surface), on the table top its pad with the
 * drop icon and its side guards, and the belt's button if it has one (H2b: a pad on its own floor cell).
 */
class BeltInputUnit extends BeltUnit {
  private readonly stripes: BeltStripes[] = [];
  /** Its high pieces (T1), from the input on, with where each starts and ends along the belt. */
  private readonly high: { piece: BeltPiece; from: number; to: number }[] = [];
  private readonly placement: BeltPlacement | null;
  private readonly rider: Rider = { along: 0, aside: 0 };
  /** World y of the top of a box on the ceiling run. */
  private readonly highTop: number;
  /** The high piece the box riding now is over (its slot is the input's all the way), or null. */
  private under: BeltPiece | null = null;
  private readonly button: BeltButton | null = null;
  /** Its belt's id (the hint names its button while the forklift stands on it), or '' without a belt. */
  private readonly beltId: string;

  constructor(
    ctx: StorageBuildContext,
    unit: LevelStorage,
    /** Its belt's index in level.conveyors (and snapshot.conveyors), -1 when it has none (validateLevel refuses that). */
    private readonly belt: number,
    materials: BeltMaterials,
  ) {
    super(unit.id, ctx.boxHeight);
    const { painted, rubber, stripe } = materials;
    this.group.userData.beltInId = unit.id;
    const { level, theme } = ctx;
    // The table at the input's level, its belt's height there (a floor belt: one height end to end; else up to its ramp).
    const top = beltTopY(baseLevelOf(unit));
    const conveyor = conveyorsOf(level)[belt];
    this.beltId = conveyor?.id ?? '';
    const placement = conveyor && unit.access.kind === 'front' ? beltPlacement(conveyor, unit, unit.access.facing, level) : null;
    this.placement = placement;
    this.highTop = placement?.profile ? placement.profile.high + ctx.boxHeight : -Infinity;
    if (conveyor && placement) {
      const table = this.add(ctx.bag.track(buildBeltTable(placement, top, theme)), painted, true);
      table.userData.beltTable = conveyor.id;
      const { profile } = placement;
      // Its band and stripes, up to the ramp if it has one (right after the input: none here).
      const flat = profile ? profile.foot : placement.cells + 0.5;
      if (flat > 0.5) {
        const band = this.add(ctx.bag.track(buildBeltBand(placement, top, theme)), rubber, false);
        band.userData.beltBand = conveyor.id;
        const stripes = new BeltStripes(stripe, placement, top, 0.5, flat);
        ctx.bag.track(stripes.mesh.geometry);
        this.group.add(stripes.mesh);
        this.stripes.push(stripes);
      }
      if (profile) this.buildHigh(ctx, placement, profile, materials);
    }
    let halo: Mesh | null = null;
    if (conveyor?.button) {
      // Its button: a pad on the floor in the belt's identity colour, in its input's pad's rubber but a material of its
      // own (it glows in that colour), and on it the back arrow in the icon's cream, turned with the belt (a child of
      // the pad: it dips with it).
      const at = cellToWorld(conveyor.button, level.size);
      const identity = identityOf(ctx, belt);
      const material = ctx.bag.track(rubber.clone());
      material.emissive.set(identity);
      material.emissiveIntensity = 0;
      const pad = this.add(ctx.bag.track(buildBeltButtonPad(identity)), material, false);
      pad.position.set(at.x, 0, at.z);
      pad.userData.beltButton = conveyor.id;
      const icon = new Mesh(ctx.bag.track(buildBeltButtonIcon(theme.conveyor.icon)), rubber);
      icon.receiveShadow = true;
      icon.rotation.y = placement?.ry ?? 0;
      icon.userData.beltButtonIcon = conveyor.id;
      pad.add(icon);
      // Round it, its light on the floor (H2c): a floor overlay of its own in a lighter tone of the identity colour, off
      // until it lights; outside the unit's bounds (added once they are taken: it never moves the frame).
      const haloMaterial = createOverlayMaterial(ctx.bag, buttonLightTone(identity), 0, true);
      halo = new Mesh(ctx.bag.track(buildBeltButtonHaloGeometry()), haloMaterial);
      halo.position.set(at.x, 0, at.z);
      halo.renderOrder = 1;
      halo.visible = false;
      halo.userData.beltButtonHalo = conveyor.id;
      this.button = new BeltButton(pad, material, halo, haloMaterial);
    }
    const pad = this.add(ctx.bag.track(buildBeltPad(unit, level, top, identityOf(ctx, belt))), rubber, false);
    pad.userData.beltPad = unit.id;
    if (unit.access.kind === 'front') {
      // Turned with its front (slot-local +z toward its loading face): the guards on its sides, the icon's arrow in.
      const at = cellToWorld(unit, level.size);
      const yaw = outwardYaw(unit.access.facing);
      const place = (mesh: Mesh) => {
        mesh.position.set(at.x, 0, at.z);
        mesh.rotation.y = yaw;
        return mesh;
      };
      const guards = place(this.add(ctx.bag.track(buildBeltGuards(top, theme)), painted, true));
      guards.userData.beltGuards = unit.id;
      const icon = place(this.add(ctx.bag.track(buildBeltIcon(top, theme.conveyor.icon)), rubber, false));
      icon.userData.beltIcon = unit.id;
    }
    this.seal(this.highTop);
    if (halo) this.group.add(halo);
    if (placement?.profile) {
      const { run } = beltRodsAt(placement);
      this.hang(this.high[1].piece, buildBeltRods(placement, run, theme), run.length, painted);
    }
  }

  /** The ramp and the ceiling run (T1): two pieces that ghost on their own, each with its band and its stripes. */
  private buildHigh(ctx: StorageBuildContext, placement: BeltPlacement, profile: BeltProfile, materials: BeltMaterials): void {
    const { theme } = ctx;
    const holds = highVolumes(placement, profile);
    const end = placement.cells + 0.5 + rampExtra(profile);
    const pieces = [
      { name: 'rampa', table: buildRampTable(placement, theme), band: buildRampBand(placement, theme), from: profile.foot, to: profile.crestS, climb: profile },
      { name: 'techo', table: buildCeilingTable(placement, theme), band: buildCeilingBand(placement, theme), from: profile.crestS, to: end, climb: profile },
    ] as const;
    for (const { name, table, band, from, to, climb } of pieces) {
      const piece = new BeltPiece(ctx, this.group, holds, name, table, materials.painted);
      piece.add(band, materials.rubber, false).userData.beltBand = name;
      const stripes = new BeltStripes(ctx.bag.track(materials.stripe.clone()), placement, profile.high, from, to, climb);
      piece.adopt(stripes.mesh);
      this.stripes.push(stripes);
      this.high.push(name === 'rampa' ? { piece, from, to: profile.crestU } : { piece, from: profile.crestU, to: placement.cells + 0.5 });
      this.occluders.push(piece.bay);
    }
  }

  /**
   * The stripes follow the distance the belt's surface has moved (they stand still while it is stopped, and slide back
   * while it runs back); its button follows its presses, whether the belt runs back (it stays lit) and whether the
   * action presses it now.
   */
  animate(snapshot: GameSnapshot, dt: number): void {
    const state = this.belt >= 0 ? snapshot.conveyors[this.belt] : undefined;
    if (!state) return;
    for (let i = 0; i < this.stripes.length; i++) this.stripes[i].sync(state.travel);
    if (this.high.length > 0) {
      const rider = riderAt(snapshot, this.belt, this.placement!, this.rider);
      this.under = null;
      for (let i = 0; i < this.high.length; i++) {
        const { piece, from, to } = this.high[i];
        piece.load(ridesOver(rider, from, to), this.highTop);
        if (rider.along >= from && rider.along < to) this.under = piece;
      }
    }
    const back = state.direction < 0 && state.phase !== 'idle';
    this.button?.sync(state.presses, state.accepted, back, snapshot.hint.button === this.beltId, dt);
  }

  /** The box riding the belt holds the input's slot: it ghosts with the high piece it is over (at rest there, never). */
  override hidesActorAt(): boolean {
    return this.under !== null && this.under.bay.hidesActor;
  }

  /** The marker lies flat on the table top round the pad, at the chosen slot's floor. */
  override markerAt(slot: StorageSlotState, out: MarkerPlace): MarkerPlace {
    out.x = slot.pos.x;
    out.y = beltTopY(slot.level);
    out.z = slot.pos.z;
    out.yaw = outwardYaw(slot.facing);
    return out;
  }
}

/**
 * An exit of a belt, its end one or a side one (H3): its deck, the cue painted flat on it (lit like a rack slot, at once) and its low skirting in its
 * belt's identity colour.
 */
class BeltExitUnit extends BeltUnit {
  readonly landDelay = 0;
  private readonly light: SlotLight | null = null;
  /** Itself, high up at the end of a ceiling run (T1) or beside it (T3): it ghosts whole but for its cue; null on a floor belt's table. */
  private readonly high: BeltPiece | null = null;
  /** Its tray, a side exit's (H3); null at the end of the belt. */
  private readonly tray: BeltTray | null = null;
  private readonly rider: Rider = { along: 0, aside: 0 };
  private readonly placement: BeltPlacement | null = null;
  private readonly highTop: number = -Infinity;
  private taken = false;

  constructor(
    ctx: StorageBuildContext,
    unit: LevelStorage,
    slot: StorageSlotState | undefined,
    /** Its belt's index in level.conveyors, -1 when it has none (validateLevel refuses that). */
    private readonly belt: number,
    painted: MeshStandardMaterial,
  ) {
    super(unit.id, ctx.boxHeight);
    this.group.userData.beltOutId = unit.id;
    const { theme } = ctx;
    const conveyor = conveyorsOf(ctx.level)[belt];
    const tray = conveyor !== undefined && isSideExit(conveyor, unit.id);
    const facing = unit.access.kind === 'door' ? 'south' : unit.access.facing;
    const top = beltTopY(slot?.level ?? baseLevelOf(unit));
    const at = { x: slot?.pos.x ?? 0, z: slot?.pos.z ?? 0 };
    // Its deck and skirting turn with the belt (open toward it); the sticker and its glow keep the world's axes.
    const place = (mesh: Mesh, turned: boolean) => {
      mesh.position.set(at.x, 0, at.z);
      if (turned) mesh.rotation.y = outwardYaw(facing);
      return mesh;
    };
    const input = conveyor && storageOf(ctx.level).find((u) => u.id === conveyor.input);
    const placement = conveyor && input?.access.kind === 'front' ? beltPlacement(conveyor, input, input.access.facing, ctx.level) : null;
    this.tray = placement?.trays.find((t) => t.unit === unit.id) ?? null;
    if (placement?.profile && this.tray?.high !== false) {
      // The belt's thin top goes on under it: its own, so they fade as one.
      this.placement = placement;
      const table = this.tray ? buildHighTrayTable(placement, this.tray, theme) : buildHighExitTable(placement, theme);
      this.highTop = placement.profile.high + ctx.boxHeight;
      this.high = new BeltPiece(ctx, this.group, highVolumes(placement, placement.profile), this.tray ? 'salida' : 'final', table, painted);
      this.occluders.push(this.high.bay);
    }
    const { high } = this;
    /** A part of it: of its high piece, fading with it, or a plain mesh. */
    const part = (geometry: BufferGeometry, material: MeshStandardMaterial, cast: boolean) =>
      high ? high.add(geometry, material, cast) : this.add(ctx.bag.track(geometry), material, cast);
    const skirting = place(part(buildBeltSkirting(top, identityOf(ctx, belt), tray), painted, true), true);
    skirting.userData.beltSkirting = unit.id;
    const cue = slot?.accepts ?? null;
    if (slot && cue) {
      // A cue: the deck glows (its panel), the sticker brightens, a band of light round it (views/RackView SlotLight).
      const light = levelLightOf(ctx, slot, cue);
      const geometry = ctx.bag.track(buildBeltDeck(top, theme, tray));
      // The panel glows in the light's own material, on a high piece too.
      const deck = place(high ? high.bay.addPart(geometry, light.panel, false) : this.add(geometry, light.panel, false), true);
      deck.userData.beltDeck = unit.id;
      const sticker = place(new Mesh(ctx.bag.track(buildBeltCue(cueLookOf(ctx, cue), top)), light.cue), false);
      sticker.userData.beltCue = slot.id;
      const band = place(new Mesh(ctx.bag.track(buildBeltGlowGeometry(top)), light.band), false);
      band.renderOrder = 1;
      band.visible = false;
      band.userData.beltGlow = slot.id;
      this.group.add(sticker, band);
      this.light = new SlotLight(slot, light.panel, light.cue, band, light.band, light.destined, this.landDelay);
    } else {
      // «Libre»: a plain deck, no light.
      const deck = place(part(buildBeltDeck(top, theme, tray), painted, false), true);
      deck.userData.beltDeck = unit.id;
    }
    this.seal(this.highTop);
    if (high && placement) this.hang(high, this.tray ? buildTrayRods(placement, this.tray, theme) : buildBeltRods(placement, beltRodsAt(placement).exit, theme), 1, painted);
  }

  /** A high exit: whether a box rests on it or rides over it (what it hides, BeltPiece). */
  animate(snapshot: GameSnapshot): void {
    if (!this.high || !this.placement) return;
    const rider = riderAt(snapshot, this.belt, this.placement, this.rider);
    const { tray } = this;
    const from = this.placement.cells + 0.5;
    const over = tray ? Math.abs(rider.along - tray.z) < 0.5 && rider.aside * tray.side > 0.5 - HALF_BOX : ridesOver(rider, from, from + 1);
    this.high.load(this.taken || over, this.highTop);
  }

  override hidesActorAt(): boolean {
    return this.high !== null && this.high.bay.hidesActor;
  }

  override syncSlot(slot: StorageSlotState, invite: number, carried: SlotTone | null, time: number, dt: number): void {
    this.taken = slot.occupiedBy !== null;
    this.light?.sync(slot.satisfied, invite, carried, time, dt);
  }

  override playWave(_slotId: string, delay: number): void {
    this.light?.playWave(delay);
  }
}

/** The belt's stripes: white, just off the band (they slide over it), as glossy as its rubber. */
function stripeMaterial(ctx: StorageBuildContext): MeshStandardMaterial {
  return ctx.bag.track(
    new MeshStandardMaterial({
      color: ctx.theme.conveyor.stripe,
      roughness: 0.62,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
}

export const BELT_IN_RENDER: StorageSkinRender = {
  /** Loaded like a rack column: the same loading line painted on the floor in front of it. */
  paintFloor(floor, unit, level, theme) {
    if (isFrontUnit(unit)) addLoadingLines(floor, unit, level, theme);
  },
  /** Worked like a rack slot: the marker frames its slot on the table top when the forks are set to it. */
  markerGeometry: buildBeltMarkerGeometry,
  builder(ctx) {
    const materials: BeltMaterials = { painted: ctx.mats.painted, rubber: rubberMaterial(ctx), stripe: stripeMaterial(ctx) };
    return {
      build(unit) {
        return new BeltInputUnit(ctx, unit, conveyorOfUnit(ctx.level, unit.id), materials);
      },
    };
  },
};

export const BELT_OUT_RENDER: StorageSkinRender = {
  builder(ctx) {
    return {
      build(unit, slots) {
        return new BeltExitUnit(ctx, unit, slots[0], conveyorOfUnit(ctx.level, unit.id), ctx.mats.painted);
      },
    };
  },
};
