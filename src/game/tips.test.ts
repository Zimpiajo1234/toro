import { describe, expect, it } from 'vitest';
import type { LevelTip } from '../core/types';
import { TIP_DELAY_SEC, TIP_GAP_SEC, TIP_SHOW_SEC, TipGuide, type TipFrame } from './tips';

const IDLE: TipFrame = { rotated: false, forkStepped: false, atStorage: false };

function guide(known: LevelTip[] = []) {
  const log: string[] = [];
  const tips = new TipGuide({
    wanted: (tip) => !known.includes(tip),
    learned: (tip) => log.push(`learned ${tip}`),
    changed: (tip) => log.push(`show ${tip}`),
  });
  return { tips, log };
}

describe('TipGuide', () => {
  it('gives one tip at a time, with a rest in between', () => {
    const { tips, log } = guide();
    tips.load(['forks', 'camera']);
    tips.update(TIP_DELAY_SEC / 2, IDLE);
    expect(tips.current).toBeNull();
    tips.update(TIP_DELAY_SEC, IDLE);
    expect(tips.current).toBe('camera');
    // At a rack meanwhile: the forks tip waits its turn.
    tips.update(1, { ...IDLE, atStorage: true });
    expect(tips.current).toBe('camera');
    tips.update(0.01, { ...IDLE, atStorage: true, rotated: true });
    expect(tips.current).toBeNull();
    tips.update(TIP_GAP_SEC, { ...IDLE, atStorage: true });
    expect(tips.current).toBe('forks');
    expect(log).toEqual(['show camera', 'learned camera', 'show null', 'show forks']);
  });

  it('a tip leaves on its own after a few seconds; doing it later in the attempt still counts as learned', () => {
    const { tips, log } = guide();
    tips.load(['camera']);
    tips.update(TIP_DELAY_SEC, IDLE);
    tips.update(TIP_SHOW_SEC - 0.1, IDLE);
    expect(tips.current).toBe('camera');
    tips.update(0.2, IDLE);
    expect(tips.current).toBeNull();
    tips.update(10, IDLE); // once per attempt
    expect(log).toEqual(['show camera', 'show null']);
    tips.update(0.1, { ...IDLE, rotated: true });
    tips.update(0.1, { ...IDLE, rotated: true });
    expect(log).toEqual(['show camera', 'show null', 'learned camera']);
  });

  it('skips a tip already learned, and one whose control was used before it showed', () => {
    const { tips, log } = guide(['camera']);
    tips.load(['forks', 'camera']);
    tips.update(5, IDLE);
    tips.update(0.1, { ...IDLE, atStorage: true, forkStepped: true });
    tips.update(5, { ...IDLE, atStorage: true });
    expect(log).toEqual([]);
  });

  it('a level without tips says nothing, and loading one takes away the tip on screen', () => {
    const { tips, log } = guide();
    tips.load(['camera']);
    tips.update(5, IDLE);
    tips.load(undefined);
    tips.update(5, { rotated: true, forkStepped: true, atStorage: true });
    tips.dismiss();
    expect(log).toEqual(['show camera', 'show null']);
  });
});
