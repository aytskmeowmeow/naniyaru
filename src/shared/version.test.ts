import { describe, expect, it } from 'vitest';
import { isNewerVersion, isReleaseTag, parseVersion } from './version';

describe('parseVersion', () => {
  it('v 付き・なしを解釈する', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('0.10.0')).toEqual([0, 10, 0]);
  });
  it('それ以外は null', () => {
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('v1.2.3-beta')).toBeNull();
    expect(parseVersion('latest')).toBeNull();
  });
});

describe('isNewerVersion', () => {
  it('数値として比較する', () => {
    expect(isNewerVersion('v0.1.10', '0.1.9')).toBe(true);
    expect(isNewerVersion('v1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('v0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('v0.0.9', '0.1.0')).toBe(false);
  });
  it('解釈できなければ更新しない', () => {
    expect(isNewerVersion('nightly', '0.1.0')).toBe(false);
  });
});

describe('isReleaseTag', () => {
  it('vX.Y.Z のみ', () => {
    expect(isReleaseTag('v0.1.0')).toBe(true);
    expect(isReleaseTag('0.1.0')).toBe(false);
    expect(isReleaseTag('v0.1.0; rm -rf /')).toBe(false);
    expect(isReleaseTag('--repo=x')).toBe(false);
  });
});
