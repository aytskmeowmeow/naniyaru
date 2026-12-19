import { describe, expect, it } from 'vitest';
import { fullScreenMenuLabel } from './menuLabel';

describe('fullScreenMenuLabel', () => {
  it('通常は「フルスクリーンにする」', () => {
    expect(fullScreenMenuLabel(false)).toBe('フルスクリーンにする');
  });
  it('フルスクリーン中は「フルスクリーンを解除」', () => {
    expect(fullScreenMenuLabel(true)).toBe('フルスクリーンを解除');
  });
});
