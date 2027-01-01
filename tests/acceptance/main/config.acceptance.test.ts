import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, validateConfig } from '../../../src/main/config';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ADR-0062
describe('config.json のポーリング間隔の既定値', (): void => {
  let dir: string;

  beforeEach((): void => {
    dir = mkdtempSync(path.join(tmpdir(), 'naniyaru-config-ac-'));
  });

  afterEach((): void => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('AC-1: config.json が無いときの既定の pollIntervalSec が 900 で、他項目は変わらない', (): void => {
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
    }
  });

  it('AC-2: config.json に pollIntervalSec が省略されているときの既定値が 900 である', (): void => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ labels: { inProgress: 'wip' } }));
    const loaded = loadConfig(dir, null);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.config.pollIntervalSec).toBe(900);
    }

    const validated = validateConfig({ labels: { inProgress: 'wip' } });
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.config.pollIntervalSec).toBe(900);
    }
  });

  it('AC-3: pollIntervalSec を明示指定したときの動作と下限（15 秒）の検証が変わらない', (): void => {
    const min = validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: 15 });
    expect(min.ok).toBe(true);
    if (min.ok) {
      expect(min.config.pollIntervalSec).toBe(15);
    }

    const truncated = validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: 120.9 });
    expect(truncated.ok).toBe(true);
    if (truncated.ok) {
      expect(truncated.config.pollIntervalSec).toBe(120);
    }

    for (const invalid of [14, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '60']) {
      const res = validateConfig({ labels: { inProgress: 'wip' }, pollIntervalSec: invalid });
      expect(res.ok).toBe(false);
    }
  });

  it('AC-4: config.example.json と README.md の pollIntervalSec が 900 になっている', (): void => {
    const repoRoot = path.resolve(__dirname, '../../..');
    const exampleRaw = readFileSync(path.join(repoRoot, 'config.example.json'), 'utf8');
    const exampleParsed: unknown = JSON.parse(exampleRaw);
    expect(isRecord(exampleParsed)).toBe(true);
    if (isRecord(exampleParsed)) {
      expect(exampleParsed['pollIntervalSec']).toBe(900);
    }

    const readme = readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const sectionHeader = '## 設定（config.json）';
    const startIdx = readme.indexOf(sectionHeader);
    expect(startIdx).toBeGreaterThanOrEqual(0);
    const rest = readme.slice(startIdx + sectionHeader.length);
    const nextHeadingIdx = rest.indexOf('\n## ');
    const section = nextHeadingIdx >= 0 ? rest.slice(0, nextHeadingIdx) : rest;

    expect(section).toContain('"pollIntervalSec": 900');
    const descLine = section
      .split('\n')
      .find((line: string): boolean => line.includes('`pollIntervalSec`:'));
    expect(descLine).toBeDefined();
    expect(descLine).toContain('既定 `900`');
  });
});
