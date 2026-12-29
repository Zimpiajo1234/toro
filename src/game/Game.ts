import type { Store } from '../core/store';
import type { GameEvent, GameSnapshot, InputFrame, LevelData } from '../core/types';
import { clamp } from '../core/math';
import { zoneMatchKinds, type MatchKind } from '../core/sorting';
import { hasStorage } from '../core/storage';
import { hasBeltButtons } from '../core/conveyors';
import { GAME_CONFIG } from '../config';
import { BENCHMARK_ID, LEVELS, getLevel, getSpecialLevel } from '../data/levels';
import { levelMinimum } from '../data/levels/minimums';
import { GameState } from '../logic/GameState';
import { MOVE_EPSILON } from '../logic/forklift';
import { forkRiseRate } from '../logic/forkRise';
import { objectivesLeft } from '../logic/objectives';
import { Timer } from '../logic/Timer';
import { GameRenderer } from '../render/GameRenderer';
import { AudioEngine } from '../audio/AudioEngine';
import { ForkStepWatcher } from '../audio/forkSteps';
import { PROGRESS_STORAGE_KEY, ProgressStore } from '../storage/ProgressStore';
import { getTheme } from '../themes';
import type { GameActions, LevelResult, MoveMinimum, ScreenInsets, UIState } from '../ui/uiState';
import { Input, type InputSample } from './Input';
import { inputToDrive, inputToWorld, parseMoveMapping, type ControlMappings, type DriveInput } from './cameraInput';
import {
  Countdown,
  buildLevelSummaries,
  continueIndexAfter,
  continueTarget,
  resolveStartLevel,
  type SavedProgress,
} from './flow';
import { MessagePicker } from './messages';
import { forkMotion01, speed01 } from './motor';
import { ElapsedThrottle } from './throttle';
import { TipGuide } from './tips';

/** Longest simulated step: slow frames (or a tab coming back) never make anything jump. */
const MAX_DT = 1 / 20;
/** The HUD timer is pushed to the store at most every 100 ms of play (~10 Hz). */
const ELAPSED_STEP_MS = 100;
/** Hold-to-restart progress is published in steps of this size (the ↺ fill needs no more). */
const HOLD_STEP = 0.04;
/** How keys / d-pad and the stick map to the floor (gameConfig `controls`). */
const CONTROLS: ControlMappings = {
  keyboard: parseMoveMapping(GAME_CONFIG.controls.keyboardMapping, 'vehicle'),
  stick: parseMoveMapping(GAME_CONFIG.controls.stickMapping, 'screen'),
};

/**
 * The level's move minimum as the HUD and the card show it (precomputed, never solved at runtime): an exact one always;
 * a lower bound ("mín. ≥ N") unless gameConfig `moves.showLowerBound` is false; null when none is known.
 */
function shownMinimum(levelId: string): MoveMinimum | null {
  const min = levelMinimum(levelId);
  return min && (min.exact || GAME_CONFIG.moves.showLowerBound) ? min : null;
}

/** Subsystems that only exist between mount() and dispose(). */
interface Runtime {
  renderer: GameRenderer;
  audio: AudioEngine;
  progress: ProgressStore;
  input: Input;
}

/**
 * Orchestrator: owns the frame loop and wires logic → render / audio / UI store.
 * The constructor has no side effects; everything is created in mount() and torn down in dispose(),
 * so React StrictMode's mount → dispose → mount is safe.
 */
export class Game implements GameActions {
  private readonly container: HTMLElement;
  private readonly store: Store<UIState>;
  private readonly timer = new Timer();
  private readonly messages = new MessagePicker();
  private readonly elapsedThrottle = new ElapsedThrottle(ELAPSED_STEP_MS);
  private readonly completeDelay = new Countdown();
  /** Right after the completion card appears, keys / pad buttons cannot dismiss it yet. */
  private readonly confirmGrace = new Countdown();
  /** R / pad Back held while there is work to lose. */
  private readonly restartHold = new Countdown();
  /** "Modo prueba" level-jump key held while there is work to lose; `jumpStep` is its direction. */
  private readonly jumpHold = new Countdown();
  private jumpStep: -1 | 1 = 1;
  /** World-space input handed to the simulation; reused every frame. */
  private readonly frameInput: InputFrame & { drive: DriveInput; forkStep: -1 | 0 | 1 } = {
    move: { x: 0, z: 0 },
    drive: { throttle: 0, steer: 0 },
    actionPressed: false,
    forkStep: 0,
  };
  /**
   * The level on screen has storage (core/storage hasStorage): F / V, the wheel and pad X / B step the forks at every
   * one of its units (docs/STORAGE.md rule 9).
   */
  private levelStorage = false;
  /** Those levels: each fork step that takes effect at a storage column gets a soft click. */
  private readonly forkSteps = new ForkStepWatcher();

  /** Toro's tips in the level on screen (LevelData.tips). */
  private readonly tips = new TipGuide({
    // "Modo prueba" always gives them, to try them, and never saves them (like times): the real progress stays as it was.
    wanted: (tip) => this.store.get().testMode || this.rt?.progress.hasLearnedTip(tip) === false,
    learned: (tip) => {
      if (!this.store.get().testMode) this.rt?.progress.learnTip(tip);
    },
    changed: (tip) => {
      this.store.set({ tip });
      if (tip !== null) this.rt?.audio.tip();
    },
  });

  private rt: Runtime | null = null;
  private rafId = 0;
  private lastFrameMs = -1;
  private levelIndex = 0;
  private level: LevelData | null = null;
  /**
   * The level on screen is the «Benchmark» (test mode's special level, SPECIAL_LEVELS): it never touches progress, and
   * `levelIndex` keeps naming the game level "Continuar" knows.
   */
  private benchmark = false;
  private state: GameState | null = null;
  /** How each zone of the level matches its box (color / symbol / exact): the timbre audio gives its chime. */
  private zoneMatch = new Map<string, MatchKind>();
  /** Result of the level just completed, shown once the completion delay runs out. */
  private pendingResult: LevelResult | null = null;
  /** A box was picked since the level loaded: restarting by key now needs a hold. */
  private workAtStake = false;
  /** The level on screen was left mid-way for the title (Esc): "Continuar" resumes it as it was. */
  private suspended = false;
  /** The timer was running when the level was suspended: it resumes on the player's next input. */
  private resumeTimerOnInput = false;
  /** Last hold-to-restart progress published to the store (0 … 1). */
  private publishedHold = 0;
  /** Last overlay bands the UI reported (setViewInsets); handed to a renderer created after them. */
  private viewInsets: ScreenInsets | null = null;

  constructor(container: HTMLElement, store: Store<UIState>) {
    this.container = container;
    this.store = store;
    // The overlay may pass these around as bare callbacks (onClick={actions.restart}).
    this.start = this.start.bind(this);
    this.restart = this.restart.bind(this);
    this.nextLevel = this.nextLevel.bind(this);
    this.toTitle = this.toTitle.bind(this);
    this.toggleMute = this.toggleMute.bind(this);
    this.toggleReverseBeep = this.toggleReverseBeep.bind(this);
    this.toggleHints = this.toggleHints.bind(this);
    this.dismissTip = this.dismissTip.bind(this);
    this.toggleTimer = this.toggleTimer.bind(this);
    this.toggleMoves = this.toggleMoves.bind(this);
    this.toggleObjectives = this.toggleObjectives.bind(this);
    this.toggleTestMode = this.toggleTestMode.bind(this);
    this.startBenchmark = this.startBenchmark.bind(this);
    this.setViewInsets = this.setViewInsets.bind(this);
  }

  /** Start the frame loop and show the title screen. */
  mount(): void {
    if (this.rt) return;
    let renderer: GameRenderer;
    try {
      renderer = new GameRenderer(this.container);
    } catch (error) {
      // No WebGL 2 context (blocklisted GPU, hardware acceleration off, old browser). Never rethrow: that would
      // unmount the whole React root and leave a blank page. The overlay still mounts; nothing else is created.
      console.warn('[Toro] WebGL 2 is not available, the game cannot start.', error);
      this.store.set({ screen: 'unsupported' });
      return;
    }
    const progress = new ProgressStore();
    const audio = new AudioEngine();
    const input = new Input(window, {
      onGesture: this.onUserGesture,
      isGameplay: () => this.store.get().screen === 'playing',
      buttonKeysLocked: () => this.confirmGrace.active,
      // Two fingers on the scene pinch the camera zoom while playing.
      touchSurface: this.container,
    });
    const rt: Runtime = { renderer, audio, progress, input };
    this.rt = rt;
    if (this.viewInsets) renderer.setViewInsets(this.viewInsets, true);

    const settings = progress.getSettings();
    audio.setMuted(settings.muted);
    audio.setReverseBeep(settings.reverseBeep);
    renderer.setTargetHints(settings.targetHints);
    const index = resolveStartLevel(undefined, this.savedProgress(rt), LEVELS.length);
    const level = this.loadLevel(rt, index);
    renderer.setIdleOrbit(true);
    audio.setScene('title');

    this.store.set({
      screen: 'title',
      levelCount: LEVELS.length,
      levelIndex: index,
      levelName: level.name,
      elapsedMs: 0,
      timerStarted: false,
      result: null,
      showTimer: settings.showTimer,
      showMoves: settings.showMoves,
      showObjectives: settings.showObjectives,
      muted: settings.muted,
      reverseBeep: settings.reverseBeep,
      targetHints: settings.targetHints,
      testMode: settings.testMode,
      benchmark: false,
      ...this.progressSummary(rt, settings.testMode),
    });

    // Another tab finished a level: the title's dots and "Continuar" follow it (ProgressStore re-reads storage).
    window.addEventListener('storage', this.onStorage);

    this.lastFrameMs = -1;
    this.rafId = requestAnimationFrame(this.onFrame);
  }

  dispose(): void {
    const rt = this.rt;
    if (!rt) return;
    this.rt = null;
    window.removeEventListener('storage', this.onStorage);
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.completeDelay.cancel();
    this.confirmGrace.cancel();
    this.restartHold.cancel();
    this.jumpHold.cancel();
    this.timer.stop();
    this.state = null;
    this.suspended = false;
    rt.input.dispose();
    rt.renderer.dispose();
    rt.audio.dispose();
  }

  /* ---------------------------------------------------------------- */
  /* Actions (GameActions)                                             */
  /* ---------------------------------------------------------------- */

  start(levelIndex?: number): void {
    const rt = this.rt;
    if (!rt) return;
    this.unlockAudio(rt); // called from a click / keydown, so this is a user gesture
    rt.audio.uiClick();
    // "Continuar" (no level asked for; a click event may come through as the argument) resumes the level left with
    // Esc, even one only "Modo prueba" opened (never saved as the last level), the Benchmark included.
    const resumeSuspended = typeof levelIndex !== 'number' && this.suspended && this.level !== null;
    if (resumeSuspended && this.benchmark) {
      this.playBenchmark(rt);
      return;
    }
    const index = resumeSuspended ? this.levelIndex : resolveStartLevel(levelIndex, this.savedProgress(rt), LEVELS.length);
    rt.renderer.setIdleOrbit(false);
    // Every level starts at the full view (a restart of the same level, restart(), keeps the zoom).
    rt.renderer.resetZoom();
    // The level left with Esc picks up exactly where it was; any other level (or a finished one) loads fresh.
    const resume = this.suspended && !this.benchmark && index === this.levelIndex && this.level !== null;
    this.suspended = false;
    const level = resume && this.level ? this.level : this.loadLevel(rt, index);
    // "Modo prueba" may open a level that is still locked: it never becomes the saved "Continuar" target.
    if (this.isGenuinelyOpen(rt, index)) rt.progress.setLastLevel(index);
    this.elapsedThrottle.markPublished(this.timer.elapsedMs);
    this.store.set({
      screen: 'playing',
      levelIndex: index,
      levelName: level.name,
      benchmark: false,
      elapsedMs: this.timer.elapsedMs,
      timerStarted: resume ? this.store.get().timerStarted : false,
      result: null,
      canContinue: rt.progress.hasProgress(),
    });
    rt.audio.setScene('playing');
  }

  /**
   * "Modo prueba": play the «Benchmark» (src/data/levels/especiales/benchmark.level, outside LEVELS). It never touches
   * progress: no best time, no unlock, never the saved "Continuar" level. A Benchmark left with Esc picks up where it
   * was, like the dot of a suspended level; otherwise it loads fresh.
   */
  startBenchmark(): void {
    const rt = this.rt;
    if (!rt || this.completeDelay.active || !this.store.get().testMode) return;
    this.unlockAudio(rt); // called from a click / keydown, so this is a user gesture
    rt.audio.uiClick();
    this.playBenchmark(rt);
  }

  restart(): void {
    const rt = this.rt;
    // During the completion delay the celebration plays out; the card that follows offers "Repetir".
    if (!rt || !this.level || this.completeDelay.active) return;
    rt.audio.uiClick();
    rt.renderer.setIdleOrbit(false);
    if (this.benchmark) this.loadBenchmark(rt, this.level);
    else this.loadLevel(rt, this.levelIndex);
    this.store.set({
      screen: 'playing',
      elapsedMs: 0,
      timerStarted: false,
      result: null,
    });
    rt.audio.setScene('playing');
  }

  nextLevel(): void {
    if (!this.rt) return;
    // The Benchmark is not part of the game's order: its card leads back to the title.
    if (this.benchmark || this.levelIndex >= LEVELS.length - 1) this.toTitle();
    else this.start(this.levelIndex + 1);
  }

  toTitle(): void {
    const rt = this.rt;
    if (!rt || this.completeDelay.active) return;
    rt.audio.uiClick();
    const state = this.state;
    const leavingPlay = this.store.get().screen === 'playing' && state !== null && !state.getSnapshot().completed;
    // Still waiting to resume (Esc again right after "Continuar") counts as running.
    this.resumeTimerOnInput = leavingPlay && (this.timer.running || this.resumeTimerOnInput);
    this.timer.stop();
    this.restartHold.cancel();
    this.jumpHold.cancel();
    this.confirmGrace.cancel();
    this.pendingResult = null;
    // The title's idle orbit shows the whole warehouse: the zoom goes back to the full view.
    rt.renderer.resetZoom();
    let index = this.levelIndex;
    let level = this.level;
    if (leavingPlay && level) {
      // Non-destructive: the arrangement stays on screen behind the title and "Continuar" resumes it.
      this.suspended = true;
      this.publishElapsed(true); // the exact paused time, not the last throttled one
    } else {
      this.suspended = false;
      // Show the level "Continuar" leads to. If it is the one on screen (e.g. the finished last level), keep it; a
      // finished Benchmark always gives way to it.
      index = resolveStartLevel(undefined, this.savedProgress(rt), LEVELS.length);
      if (index !== this.levelIndex || !level || this.benchmark) level = this.loadLevel(rt, index);
    }
    rt.renderer.setIdleOrbit(true);
    rt.audio.setScene('title');
    this.store.set({
      screen: 'title',
      levelIndex: index,
      levelName: level ? level.name : '',
      benchmark: this.benchmark,
      result: null,
      ...this.progressSummary(rt),
    });
  }

  /**
   * The overlay's reserved bands, reported as a level starts, on a resize and for the title (never mid-level): the
   * camera frames the level clear of them (plumbing only; GameRenderer / CameraRig decide how).
   */
  setViewInsets(insets: ScreenInsets): void {
    this.viewInsets = { top: insets.top, right: insets.right, bottom: insets.bottom, left: insets.left };
    this.rt?.renderer.setViewInsets(this.viewInsets);
  }

  toggleMute(): void {
    const rt = this.rt;
    if (!rt) return;
    const muted = !this.store.get().muted;
    rt.audio.setMuted(muted);
    rt.progress.setSettings({ muted });
    this.store.set({ muted });
  }

  /**
   * The reverse beeper (B), persisted like the timer: off, backing up is silent (a beep sounding fades out at once).
   * Independent of mute. The overlay confirms it (a brief pill in a level, the footer wording on the title).
   */
  toggleReverseBeep(): void {
    const rt = this.rt;
    if (!rt) return;
    rt.audio.uiClick();
    const reverseBeep = !this.store.get().reverseBeep;
    rt.audio.setReverseBeep(reverseBeep);
    rt.progress.setSettings({ reverseBeep });
    this.store.set({ reverseBeep });
  }

  /**
   * The optional target hints (P), persisted like the timer, off by default: on, the destinations that would take the
   * carried box light up (the renderer eases them in / out, even mid-carry). The overlay confirms it (a brief pill in a
   * level, the footer wording on the title).
   */
  toggleHints(): void {
    const rt = this.rt;
    if (!rt) return;
    rt.audio.uiClick();
    const targetHints = !this.store.get().targetHints;
    rt.renderer.setTargetHints(targetHints);
    rt.progress.setSettings({ targetHints });
    this.store.set({ targetHints });
  }

  /** The × of Toro's tip: like doing what it says, it is not given again. */
  dismissTip(): void {
    const rt = this.rt;
    if (!rt || this.tips.current === null) return;
    rt.audio.uiClick();
    this.tips.dismiss();
  }

  toggleTimer(): void {
    const rt = this.rt;
    if (!rt) return;
    rt.audio.uiClick();
    const showTimer = !this.store.get().showTimer;
    rt.progress.setSettings({ showTimer });
    this.store.set({ showTimer });
  }

  /** The optional move counter (HUD pill + the card's moves), persisted like the timer. */
  toggleMoves(): void {
    const rt = this.rt;
    if (!rt) return;
    rt.audio.uiClick();
    const showMoves = !this.store.get().showMoves;
    rt.progress.setSettings({ showMoves });
    this.store.set({ showMoves });
  }

  /** The optional objectives counter (the HUD pill «Quedan N»), persisted like the timer. */
  toggleObjectives(): void {
    const rt = this.rt;
    if (!rt) return;
    rt.audio.uiClick();
    const showObjectives = !this.store.get().showObjectives;
    rt.progress.setSettings({ showObjectives });
    this.store.set({ showObjectives });
  }

  /** "Modo prueba": every level dot opens; turning it off shows the real (untouched) unlock state again. */
  toggleTestMode(): void {
    const rt = this.rt;
    if (!rt) return;
    rt.audio.uiClick();
    const testMode = !this.store.get().testMode;
    rt.progress.setSettings({ testMode });
    if (!testMode && (this.benchmark || (this.suspended && !this.isGenuinelyOpen(rt, this.levelIndex)))) {
      // A still-locked level left mid-way cannot stay behind the title as the "Continuar" target, nor can the
      // Benchmark (only test mode reaches it): show the real one.
      this.suspended = false;
      const index = resolveStartLevel(undefined, this.savedProgress(rt), LEVELS.length);
      const level = this.loadLevel(rt, index);
      this.store.set({
        testMode,
        levelIndex: index,
        levelName: level.name,
        benchmark: false,
        ...this.progressSummary(rt, testMode),
      });
      return;
    }
    this.store.set({ testMode, ...this.progressSummary(rt, testMode) });
  }

  /** Enter the Benchmark: resume the one left with Esc, else load it fresh (timer reset). */
  private playBenchmark(rt: Runtime): void {
    const resume = this.suspended && this.benchmark && this.level !== null;
    const level = resume && this.level ? this.level : getSpecialLevel(BENCHMARK_ID);
    if (!level) return;
    rt.renderer.setIdleOrbit(false);
    rt.renderer.resetZoom(); // entered from the title: the full view, like any level
    this.suspended = false;
    if (!resume) this.loadBenchmark(rt, level);
    this.elapsedThrottle.markPublished(this.timer.elapsedMs);
    this.store.set({
      screen: 'playing',
      levelName: level.name,
      benchmark: true,
      elapsedMs: this.timer.elapsedMs,
      timerStarted: resume ? this.store.get().timerStarted : false,
      result: null,
    });
    rt.audio.setScene('playing');
  }

  /** "Modo prueba" while playing: load the previous / next level fresh (timer reset). Never from the Benchmark. */
  private jumpLevel(step: -1 | 1): void {
    if (this.benchmark) return;
    const index = clamp(this.levelIndex + step, 0, LEVELS.length - 1);
    if (index === this.levelIndex) return;
    this.suspended = false;
    this.start(index);
  }

  /** The level is open without "Modo prueba" (index within the real unlock progress). */
  private isGenuinelyOpen(rt: Runtime, index: number): boolean {
    return index === 0 || index <= rt.progress.getHighestUnlocked();
  }

  /* ---------------------------------------------------------------- */
  /* Frame loop                                                        */
  /* ---------------------------------------------------------------- */

  private readonly onFrame = (now: number): void => {
    const rt = this.rt;
    if (!rt) return;
    this.rafId = requestAnimationFrame(this.onFrame);
    const dt = this.lastFrameMs < 0 ? 0 : clamp((now - this.lastFrameMs) / 1000, 0, MAX_DT);
    this.lastFrameMs = now;
    this.step(rt, dt);
  };

  private step(rt: Runtime, dt: number): void {
    const input = rt.input.poll(dt);
    // Off the playing screen the action button (Space / gamepad A) confirms, like a focused primary button.
    // That press is consumed there: it must not also act in the level it just started.
    const wasPlaying = this.store.get().screen === 'playing';
    const confirm = input.confirmPressed || (input.actionPressed && !wasPlaying);
    this.handleCommands(rt, input, confirm, dt);
    if (this.rt !== rt) return;
    this.publishRestartHold();
    this.confirmGrace.tick(dt);
    if (this.completeDelay.tick(dt)) this.showCompletion();

    const state = this.state;
    if (!state) return;
    const playing = this.store.get().screen === 'playing';
    const frame = this.frameInput;
    if (playing) {
      inputToWorld(input, rt.renderer.getCameraYaw(), CONTROLS, frame.move);
      inputToDrive(input, CONTROLS, frame.drive);
      frame.actionPressed = input.actionPressed && wasPlaying;
      frame.forkStep = wasPlaying ? input.forkStep : 0;
      // Camera zoom: + / − taps and Ctrl + wheel notches are steps the renderer eases in; held keys, LT / RT and
      // pinches follow the input as it moves. The renderer clamps both. The title and the card never zoom.
      if (wasPlaying && input.zoomStep !== 0) rt.renderer.zoomBy(input.zoomStep);
      if (wasPlaying && input.zoom !== 0) rt.renderer.zoomTrack(input.zoom);
      const driving = Math.abs(frame.drive.throttle) > MOVE_EPSILON || Math.abs(frame.drive.steer) > MOVE_EPSILON;
      const forking = frame.forkStep !== 0 && this.levelStorage;
      if (this.resumeTimerOnInput && (frame.actionPressed || driving || forking || Math.hypot(frame.move.x, frame.move.z) > MOVE_EPSILON)) {
        // A resumed level's clock picks up on the first input, like a fresh level's.
        this.resumeTimerOnInput = false;
        this.timer.start();
      }
    } else {
      // Title / completion card: no control, but the scene keeps settling (forklift coasts, forks lower).
      frame.move.x = 0;
      frame.move.z = 0;
      frame.drive.throttle = 0;
      frame.drive.steer = 0;
      frame.actionPressed = false;
      frame.forkStep = 0;
    }

    const liftBefore = state.getSnapshot().forklift.forkLift;
    const heightBefore = state.getSnapshot().forklift.forkHeight;
    const events = state.update(dt, frame);
    const snapshot = state.getSnapshot();
    for (let i = 0; i < events.length; i++) this.dispatch(rt, events[i], snapshot);
    if (this.rt !== rt || this.state !== state) return; // torn down or reloaded by an event handler

    if (playing) {
      this.timer.tick(dt);
      this.publishElapsed(false);
    }
    // The move counter follows the simulation (a count changes on a drop only: a store write a few times a level).
    if (snapshot.moves !== this.store.get().moves) this.store.set({ moves: snapshot.moves });
    // So do the objectives left, which only a pick or a drop changes: recounted on a frame with events, written on a
    // change.
    if (events.length > 0) {
      const left = objectivesLeft(snapshot);
      if (left !== this.store.get().objectivesLeft) this.store.set({ objectivesLeft: left });
    }

    let forkStep: -1 | 0 | 1 = 0;
    if (this.levelStorage) {
      // One soft click per fork step that took effect at a storage column (none at the top / bottom, none off a unit).
      const at = snapshot.hint.storage;
      forkStep = this.forkSteps.observe(at, frame.forkStep);
      if (at && forkStep !== 0) rt.audio.forkClick(at.level, forkStep);
    }
    // (Not once the level is done: its last drop cleared them.)
    if (playing && wasPlaying) {
      this.tips.update(dt, {
        rotated: input.rotateCamera !== 0,
        forkStepped: forkStep !== 0,
        atStorage: (snapshot.hint.storage?.levels ?? 0) > 1,
      });
    }

    const forklift = snapshot.forklift;
    const cfg = GAME_CONFIG.forklift;
    // The climb slows with height (rate set by the higher of the current and target levels; while rising the target
    // is the next whole level up): normalise by that rate so a slower climb whines just as clearly.
    const climb = forklift.forkHeight - heightBefore;
    const climbRate = forkRiseRate(GAME_CONFIG, climb > 0 ? Math.ceil(forklift.forkHeight) : heightBefore);
    // The fork sounds answer both the carry lift and the climb to a stack / slot height (whichever moves faster), with
    // its direction: raising = the pump whir, lowering = the soft tone and hiss. They sit higher up a stack.
    const lift = forklift.forkLift - liftBefore;
    const liftMotion = forkMotion01(lift, dt, cfg.forkLiftSpeed);
    const climbMotion = forkMotion01(climb, dt, climbRate);
    const forkMotion = liftMotion >= climbMotion ? Math.sign(lift) * liftMotion : Math.sign(climb) * climbMotion;
    rt.audio.setMotor(
      // Signed: backing up (speed < 0, S or leaving a rack slot) sounds the reverse beeper, on the frames logic's
      // reversing latch says so: the same ones the beacon on the roof lights on.
      Math.sign(forklift.speed) * speed01(forklift.speed, cfg.maxSpeed),
      forkMotion,
      forklift.forkHeight,
      forklift.reversing,
    );
    rt.renderer.update(snapshot, dt);
  }

  /** Keyboard / gamepad shortcuts that act on the flow rather than the forklift. */
  private handleCommands(rt: Runtime, input: InputSample, confirm: boolean, dt: number): void {
    if (input.mutePressed) this.toggleMute();
    if (input.beepPressed) this.toggleReverseBeep();
    if (input.hintsPressed) this.toggleHints();
    if (input.timerPressed) this.toggleTimer();
    if (input.movesPressed) this.toggleMoves();
    if (input.objectivesPressed) this.toggleObjectives();
    const testMode = this.store.get().testMode;
    if (input.rotateCamera !== 0) rt.renderer.rotateCamera(input.rotateCamera);
    switch (this.store.get().screen) {
      case 'title':
        if (input.testModePressed) this.toggleTestMode();
        else if (confirm) this.start();
        break;
      case 'playing': {
        if (this.completeDelay.active) {
          // The level is done: let the celebration play out.
          this.restartHold.cancel();
          this.jumpHold.cancel();
          break;
        }
        // Level jumps walk the game's order: the Benchmark is outside it, so they do nothing there.
        const step = testMode && !this.benchmark ? this.levelJumpRequested(input, dt) : 0;
        if (step !== 0) this.jumpLevel(step);
        else if (input.backPressed) this.toTitle();
        else if (this.restartRequested(input, dt)) this.restart();
        break;
      }
      case 'complete':
        if (this.confirmGrace.active) break; // a stray press must not skip the card before it can be read
        if (input.restartPressed || input.retryPressed) this.restart();
        else if (input.backPressed) this.toTitle();
        else if (confirm) this.nextLevel();
        break;
      default:
        break;
    }
  }

  /**
   * R / gamepad Back mid-level. Instant while nothing has been moved yet; once a box was picked it must be held
   * for `flow.restartHoldSec`, so a slip of the finger (R sits next to E) never wipes a half-tidied warehouse.
   * The HUD button stays a single click: mouse clicks are deliberate.
   */
  private restartRequested(input: InputSample, dt: number): boolean {
    if (input.restartPressed && !this.restartHold.active) {
      if (!this.workAtStake) return true;
      this.restartHold.arm(GAME_CONFIG.flow.restartHoldSec);
      return false;
    }
    if (!this.restartHold.active) return false;
    if (!input.restartHeld) {
      this.restartHold.cancel();
      return false;
    }
    return this.restartHold.tick(dt);
  }

  /**
   * "Modo prueba" level jump ([ / ], PageUp / PageDown), guarded like R: instant while nothing has been moved yet,
   * held for `flow.restartHoldSec` once a box was picked (PageDown sits by the arrows, ] by Enter), with the wait
   * shown on the HUD's ↺ fill. Returns the step to take this frame, or 0.
   */
  private levelJumpRequested(input: InputSample, dt: number): -1 | 0 | 1 {
    if (input.levelStep !== 0) {
      if (!this.workAtStake) return input.levelStep;
      this.jumpStep = input.levelStep;
      this.jumpHold.arm(GAME_CONFIG.flow.restartHoldSec);
      return 0;
    }
    if (!this.jumpHold.active) return 0;
    if (input.levelStepHeld !== this.jumpStep) {
      this.jumpHold.cancel();
      return 0;
    }
    return this.jumpHold.tick(dt) ? this.jumpStep : 0;
  }

  private dispatch(rt: Runtime, event: GameEvent, snapshot: GameSnapshot): void {
    rt.renderer.handleEvent(event, snapshot);
    rt.audio.handleEvent(event, this.matchOf(event));
    switch (event.type) {
      case 'firstInput':
        this.timer.start();
        this.store.set({ timerStarted: true });
        break;
      case 'boxPicked':
        this.workAtStake = true;
        break;
      case 'levelComplete':
        this.onLevelComplete(rt, snapshot);
        break;
      default:
        break;
    }
  }

  private onLevelComplete(rt: Runtime, snapshot: GameSnapshot): void {
    const level = this.level;
    if (!level) return;
    // Counted on the final drop, before this event: the finished attempt's box moves.
    const moves = snapshot.moves;
    this.timer.stop();
    this.tips.clear();
    this.restartHold.cancel();
    this.jumpHold.cancel();
    this.publishElapsed(true);
    const timeMs = Math.round(this.timer.elapsedMs);
    const benchmark = this.benchmark;
    const isLast = !benchmark && this.levelIndex >= LEVELS.length - 1;
    // A level only "Modo prueba" opened leaves the real progress untouched: a stored time would unlock the next one
    // (a completed level always unlocks its successor), so its time is shown but not recorded. The Benchmark never
    // reaches ProgressStore at all (its times and unlocks are keyed by the game's levels).
    const genuine = !benchmark && this.isGenuinelyOpen(rt, this.levelIndex);
    const previousBest = benchmark ? null : rt.progress.getBest(level.id);
    const record = genuine
      ? rt.progress.record(level.id, timeMs)
      : { bestMs: Math.min(timeMs, previousBest ?? timeMs), isNewBest: false, previousBestMs: previousBest };
    // Fewest moves go exactly where times go: never the Benchmark, never a level only test mode opened.
    const movesRecord = genuine ? rt.progress.recordMoves(level.id, moves) : null;
    if (genuine) {
      if (!isLast) rt.progress.unlock(this.levelIndex + 1);
      rt.progress.setLastLevel(continueIndexAfter(this.levelIndex, LEVELS.length));
    }

    this.pendingResult = {
      timeMs,
      bestMs: record.bestMs,
      // A first clear has nothing to beat: keep the card's "✦ nuevo récord" for real improvements.
      isNewBest: record.isNewBest && record.previousBestMs !== null,
      moves,
      bestMoves: movesRecord ? movesRecord.bestMoves : null,
      // Likewise a first clear sets the move record without a "✦ nuevo récord".
      isNewBestMoves: movesRecord !== null && movesRecord.isNewBest && movesRecord.previousBestMoves !== null,
      minMoves: this.store.get().minMoves,
      message: this.messages.next(),
      isLast,
      practice: !genuine,
    };
    // The move pill may now show its accent (finished at the minimum), through the celebration and the card.
    this.store.set({ ...this.progressSummary(rt), moves, finished: true });
    this.completeDelay.arm(GAME_CONFIG.flow.completeDelaySec);
    rt.audio.setScene('complete');
  }

  private showCompletion(): void {
    const result = this.pendingResult;
    if (!result) return;
    this.confirmGrace.arm(GAME_CONFIG.flow.confirmGraceSec);
    this.store.set({ screen: 'complete', result });
  }

  /* ---------------------------------------------------------------- */
  /* Helpers                                                           */
  /* ---------------------------------------------------------------- */

  /**
   * Kind of match of the zone or storage slot (any skin) a drop / restore event is about, by its id (core/sorting
   * zoneMatchKinds lists every zone and every storage slot with a cue); the classic color bell for anything else (a
   * «libre» slot, plain floor).
   */
  private matchOf(event: GameEvent): MatchKind {
    if (event.type !== 'boxDropped' && event.type !== 'zoneRestored' && event.type !== 'beltDelivered') return 'color';
    // A conveyor belt's delivery chimes by its end exit's cue (docs/CONVEYOR.md), like a drop into that slot.
    const target = event.type === 'boxDropped' ? (event.slotId ?? event.zoneId) : event.type === 'beltDelivered' ? event.slotId : event.zoneId;
    return (target !== null && this.zoneMatch.get(target)) || 'color';
  }

  /**
   * Fresh simulation + scene for a level of the game (LEVELS); resets the timer and any pending completion or suspended
   * level.
   */
  private loadLevel(rt: Runtime, index: number): LevelData {
    const level = getLevel(index);
    this.levelIndex = clamp(index, 0, Math.max(0, LEVELS.length - 1));
    this.benchmark = false;
    return this.loadScene(rt, level);
  }

  /** Fresh Benchmark, like loadLevel; `levelIndex` stays on the game level "Continuar" knows. */
  private loadBenchmark(rt: Runtime, level: LevelData): LevelData {
    this.benchmark = true;
    return this.loadScene(rt, level);
  }

  private loadScene(rt: Runtime, level: LevelData): LevelData {
    this.level = level;
    this.zoneMatch = zoneMatchKinds(level);
    this.levelStorage = hasStorage(level);
    this.forkSteps.reset();
    this.tips.load(level.tips);
    this.state = new GameState(level);
    rt.renderer.loadLevel(this.state.getSnapshot(), getTheme(level.theme));
    this.timer.reset();
    this.elapsedThrottle.markPublished(0);
    this.completeDelay.cancel();
    this.confirmGrace.cancel();
    this.restartHold.cancel();
    this.jumpHold.cancel();
    this.pendingResult = null;
    this.workAtStake = false;
    this.suspended = false;
    this.resumeTimerOnInput = false;
    // The control hint's fork row (and its «pulsar», with a belt button) goes with the level on screen; the move counter
    // starts over, against this level's minimum; the objectives counter starts at every box this level still needs put
    // in its place.
    this.store.set({
      storage: this.levelStorage,
      beltButton: hasBeltButtons(level),
      moves: 0,
      minMoves: shownMinimum(level.id),
      objectivesLeft: objectivesLeft(this.state.getSnapshot()),
      finished: false,
    });
    return level;
  }

  /**
   * Drives the soft fill on the HUD's ↺ pill while R / pad Back (or a "Modo prueba" level-jump key) is held
   * (0 when no hold is running).
   */
  private publishRestartHold(): void {
    const total = GAME_CONFIG.flow.restartHoldSec;
    const countdown = this.restartHold.active ? this.restartHold : this.jumpHold;
    const hold = countdown.active && total > 0 ? clamp(1 - countdown.secondsLeft / total, 0, 1) : 0;
    if (hold === this.publishedHold) return;
    if (hold !== 0 && hold !== 1 && Math.abs(hold - this.publishedHold) < HOLD_STEP) return;
    this.publishedHold = hold;
    this.store.set({ restartHold: hold });
  }

  private publishElapsed(force: boolean): void {
    const ms = this.timer.elapsedMs;
    if (force) {
      this.elapsedThrottle.markPublished(ms);
      this.store.set({ elapsedMs: ms });
    } else if (this.elapsedThrottle.shouldPublish(ms)) {
      this.store.set({ elapsedMs: ms });
    }
  }

  private savedProgress(rt: Runtime): SavedProgress {
    const { progress } = rt;
    const highestUnlocked = progress.getHighestUnlocked();
    const cleared = (index: number) => index >= 0 && index < LEVELS.length && progress.getBest(LEVELS[index].id) !== null;
    return {
      // A save from before new levels were added: its final level, already cleared, leads on to the first new one.
      lastLevel: continueTarget(progress.getLastLevel(), highestUnlocked, cleared),
      highestUnlocked,
      hasProgress: progress.hasProgress(),
    };
  }

  private progressSummary(rt: Runtime, testMode = this.store.get().testMode): Pick<UIState, 'levels' | 'canContinue'> {
    const { progress } = rt;
    const highest = testMode ? LEVELS.length - 1 : progress.getHighestUnlocked();
    return {
      levels: buildLevelSummaries(LEVELS, (id) => progress.getBest(id), highest),
      // A level left mid-way can always be continued, even on a fresh save.
      canContinue: progress.hasProgress() || this.suspended,
    };
  }

  private readonly onStorage = (e: StorageEvent): void => {
    const rt = this.rt;
    if (!rt || (e.key !== null && e.key !== PROGRESS_STORAGE_KEY)) return;
    if (this.store.get().screen === 'title') this.store.set(this.progressSummary(rt));
  };

  private readonly onUserGesture = (): void => {
    const rt = this.rt;
    if (rt) this.unlockAudio(rt);
  };

  private unlockAudio(rt: Runtime): void {
    rt.audio.unlock().catch(() => {
      // Autoplay still blocked: the next key press or click retries (unlock is idempotent).
    });
  }
}
