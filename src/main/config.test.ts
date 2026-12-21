import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, validateConfig } from './config';

describe('validateConfig の repos', () => {
  // ADR-0014
  it('repos が無くても [] で通る', () => {
    const r = validateConfig({ labels: { inProgress: 'wip' } });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.repos).toEqual([]);
  });

  // ADR-0014
  it('repos: [] も通る', () => {
    const r = validateConfig({ repos: [], labels: { inProgress: 'wip' } });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.repos).toEqual([]);
  });

  it('repos があれば今までどおり検証する', () => {
    const ok = validateConfig({ repos: ['me/app', 'me/app'], labels: { inProgress: 'wip' } });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.config.repos).toEqual(['me/app']);
    expect(validateConfig({ repos: ['bad'], labels: { inProgress: 'wip' } }).ok).toBe(false);
  });

  it('repos が配列でなければエラー', () => {
    expect(validateConfig({ repos: 'me/app', labels: { inProgress: 'wip' } }).ok).toBe(false);
  });

  it('labels.inProgress は今までどおり必須', () => {
    expect(validateConfig({ repos: [] }).ok).toBe(false);
  });
});

// ADR-0062
describe('validateConfig の pollIntervalSec', () => {
  it('省略時は既定値 900 になる', () => {
    const r = validateConfig({ labels: { inProgress: 'wip' } });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.pollIntervalSec).toBe(900);
  });

  it('undefined のときも既定値 900 になる', () => {
    const r = validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: undefined });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.pollIntervalSec).toBe(900);
  });

  it('15 は境界値として受け入れる', () => {
    const r = validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: 15 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.pollIntervalSec).toBe(15);
  });

  it('小数は切り捨てる', () => {
    const r = validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: 900.9 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.pollIntervalSec).toBe(900);
  });

  it.each([14.9, 14, 0, -1])('15 未満 (%s) はエラー', (value: number): void => {
    expect(validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: value }).ok).toBe(
      false,
    );
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    '非有限 (%s) はエラー',
    (value: number): void => {
      expect(validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: value }).ok).toBe(
        false,
      );
    },
  );

  it.each<[unknown]>([['900'], [null], [true], [{}], [[]]])(
    '数値以外 (%j) はエラー',
    (value: unknown): void => {
      expect(validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: value }).ok).toBe(
        false,
      );
    },
  );
});

// ADR-0062
describe('loadConfig', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'naniyaru-config-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('config.json が無ければ既定値の ok: true（ADR-0062）', () => {
    const r = loadConfig(dir, null);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.config).toEqual({
        repos: [],
        labels: { inProgress: 'in progress' },
        pollIntervalSec: 900,
        shortcut: 'CommandOrControl+Shift+T',
        autoUpdate: true,
      });
      expect(r.path).toBe(path.join(dir, 'config.json'));
    }
  });

  it('不正な JSON は ok: false', () => {
    writeFileSync(path.join(dir, 'config.json'), '{');
    expect(loadConfig(dir, null).ok).toBe(false);
  });

  it('不正な値は ok: false', () => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ labels: {} }));
    expect(loadConfig(dir, null).ok).toBe(false);
  });

  it('正しい config.json は読める', () => {
    writeFileSync(
      path.join(dir, 'config.json'),
      JSON.stringify({ repos: ['me/app'], labels: { inProgress: 'wip' } }),
    );
    const r = loadConfig(dir, null);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.repos).toEqual(['me/app']);
  });

  it('pollIntervalSec を省略した config.json は既定値 900 になる', () => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ labels: { inProgress: 'wip' } }));
    const r = loadConfig(dir, null);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config.pollIntervalSec).toBe(900);
  });
});
