import type { LevelTip } from '../core/types';

/** Seconds of play before a level's first tip: the player sees the warehouse first (and audio has woken up). */
export const TIP_DELAY_SEC = 1.2;
/** Seconds of play a tip stays on screen. */
export const TIP_SHOW_SEC = 4;
/** Rest between a tip leaving and the next one: two never swap in place. */
export const TIP_GAP_SEC = 0.9;

/** What happened in a frame of play that the tips care about. */
export interface TipFrame {
  /** The camera was turned a step (Q / E, pad LB / RB). */
  rotated: boolean;
  /** A fork step took effect at a storage column (ForkStepWatcher). */
  forkStepped: boolean;
  /** The forklift works at a storage column with more than one level. */
  atStorage: boolean;
}

export interface TipHost {
  /** Whether the player still needs this tip (asked just before it would show). */
  wanted(tip: LevelTip): boolean;
  /** The player followed a tip given in this attempt (on screen or already gone) or closed it. */
  learned(tip: LevelTip): void;
  /** The tip on screen changed (null: none). */
  changed(tip: LevelTip | null): void;
}

/**
 * The tips Toro gives in a level (LevelData.tips), one at a time, each at most once per attempt and where it is needed:
 * `camera` as the level starts, `forks` the first time the forklift works at a storage column. A tip leaves
 * after TIP_SHOW_SEC, or before if the player does what it says or closes it. One that left on its own is learned only if
 * the player does it later in the attempt; if not, the next attempt gives it again. Doing it beforehand in the same attempt means the tip is not needed there; it
 * does not count as learned, so a stray Q in level 1 never silences the camera tip of a later level.
 */
export class TipGuide {
  private pending: LevelTip[] = [];
  /** Given in this attempt and not yet learned. */
  private readonly given = new Set<LevelTip>();
  private shown: LevelTip | null = null;
  private left = 0;
  private rest = 0;

  constructor(private readonly host: TipHost) {}

  get current(): LevelTip | null {
    return this.shown;
  }

  /** A level (re)loads: its tips, all still to give. */
  load(tips: readonly LevelTip[] = []): void {
    this.pending = [...tips];
    this.given.clear();
    this.rest = TIP_DELAY_SEC;
    this.show(null);
  }

  /** The level is over: nothing more to say. */
  clear(): void {
    this.pending = [];
    this.given.clear();
    this.show(null);
  }

  /** Once per frame of play. */
  update(dt: number, frame: TipFrame): void {
    if (frame.rotated) this.done('camera');
    if (frame.forkStepped) this.done('forks');
    if (this.shown !== null) {
      this.left -= dt;
      if (this.left <= 0) this.leave();
      return;
    }
    this.rest = Math.max(0, this.rest - dt);
    if (this.rest > 0) return;
    const next = this.pending.find((tip) => tip === 'camera' || frame.atStorage);
    if (next === undefined) return;
    this.pending = this.pending.filter((tip) => tip !== next);
    if (!this.host.wanted(next)) return;
    this.given.add(next);
    this.left = TIP_SHOW_SEC;
    this.show(next);
  }

  /** The player closed the tip on screen. */
  dismiss(): void {
    if (this.shown !== null) this.done(this.shown);
  }

  private done(tip: LevelTip): void {
    this.pending = this.pending.filter((other) => other !== tip);
    if (!this.given.delete(tip)) return;
    this.host.learned(tip);
    if (this.shown === tip) this.leave();
  }

  private leave(): void {
    this.rest = TIP_GAP_SEC;
    this.show(null);
  }

  private show(tip: LevelTip | null): void {
    if (tip === this.shown) return;
    this.shown = tip;
    this.host.changed(tip);
  }
}
