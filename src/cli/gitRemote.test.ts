import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectGitHubRepos, parseGitRemoteUrl } from './gitRemote';

let dir: string;

beforeEach((): void => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'naniyaru-gitremote-test-'));
});

afterEach((): void => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeExecutable(filePath: string, body: string): void {
  fs.writeFileSync(filePath, body, { mode: 0o755 });
}

describe('parseGitRemoteUrl', () => {
  it('HTTPS / SCP / SSH 形式から owner/repo を抽出する', () => {
    expect(parseGitRemoteUrl('https://github.com/org/repo.git')).toBe('org/repo');
    expect(parseGitRemoteUrl('https://github.com/org/repo')).toBe('org/repo');
    expect(parseGitRemoteUrl('git@github.com:org/repo.git')).toBe('org/repo');
    expect(parseGitRemoteUrl('git@github.com:org/repo')).toBe('org/repo');
    expect(parseGitRemoteUrl('ssh://git@github.com/org/repo.git')).toBe('org/repo');
    expect(parseGitRemoteUrl('ssh://git@github.com/org/repo')).toBe('org/repo');
  });

  it('GitHub 以外の URL は null を返す', () => {
    expect(parseGitRemoteUrl('https://git.example/org/repo.git')).toBeNull();
    expect(parseGitRemoteUrl('git@git.example:org/repo.git')).toBeNull();
  });
});

describe('detectGitHubRepos', () => {
  it('origin を優先し、残りの remote を名前順で解決する（env.PATH のみを使用）', async () => {
    const binDir = path.join(dir, 'bin');
    fs.mkdirSync(binDir);
    writeExecutable(
      path.join(binDir, 'git'),
      `#!/bin/sh
if [ "$1" = "remote" ] && [ "$#" -eq 1 ]; then
  printf "zebra\\norigin\\nalpha\\n"
  exit 0
fi
if [ "$1" = "remote" ] && [ "$2" = "get-url" ]; then
  case "$3" in
    origin) printf "git@github.com:me/origin-repo.git\\n" ;;
    alpha)  printf "https://github.com/me/alpha-repo.git\\n" ;;
    zebra)  printf "ssh://git@github.com/me/zebra-repo.git\\n" ;;
  esac
  exit 0
fi
exit 1
`,
    );

    const repos = await detectGitHubRepos(dir, { PATH: binDir });
    expect(repos).toEqual(['me/origin-repo', 'me/alpha-repo', 'me/zebra-repo']);

    // PATH が空なら process.env.PATH へフォールバックせず空配列
    const empty = await detectGitHubRepos(dir, { PATH: '' });
    expect(empty).toEqual([]);
  });

  it('同名ディレクトリや実行権限のないファイルをスキップして次の PATH 候補を使う', async () => {
    const badDir1 = path.join(dir, 'bad1');
    const badDir2 = path.join(dir, 'bad2');
    const goodDir = path.join(dir, 'good');
    fs.mkdirSync(path.join(badDir1, 'git'), { recursive: true });
    fs.mkdirSync(badDir2);
    fs.writeFileSync(path.join(badDir2, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o644 });
    fs.mkdirSync(goodDir);
    writeExecutable(
      path.join(goodDir, 'git'),
      `#!/bin/sh
if [ "$1" = "remote" ] && [ "$#" -eq 1 ]; then
  printf "origin\\n"
  exit 0
fi
if [ "$1" = "remote" ] && [ "$2" = "get-url" ]; then
  printf "https://github.com/me/good-repo.git\\n"
  exit 0
fi
exit 1
`,
    );

    const repos = await detectGitHubRepos(dir, {
      PATH: [badDir1, badDir2, goodDir].join(path.delimiter),
    });
    expect(repos).toEqual(['me/good-repo']);
  });
});
