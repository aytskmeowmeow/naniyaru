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

// ADR-0015
describe('loadConfig', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'naniyaru-config-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('config.json が無ければ既定値の ok: true（ADR-0015）', () => {
    const r = loadConfig(dir, null);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.config).toEqual({
        repos: [],
        labels: { inProgress: 'in progress' },
        pollIntervalSec: 60,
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
});
