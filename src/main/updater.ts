import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isNewerVersion, isReleaseTag, parseVersion } from '../shared/version';
import { CODESIGN, DITTO, PLUTIL, runFile } from './exec';
import { runGh } from './gh';
import { parseJson } from './ghParse';

/**
 * 自前のアップデータ。
 * GitHub Releases の最新版を gh で確認・ダウンロードし、検証してから .app を入れ替える。
 * - 認証は gh に任せ、トークンは扱わない
 * - gh でダウンロードしたファイルには quarantine が付かないため、アドホック署名でも起動できる
 * - 入れ替え前に「チェックサム・署名・バンドル ID・バージョン」を検証する
 */
export const UPDATE_REPO = 'aytskmeowmeow/naniyaru';
export const BUNDLE_ID = 'local.naniyaru.app';
export const ASSET_NAME = 'naniyaru-mac-arm64.zip';
export const CHECKSUM_NAME = `${ASSET_NAME}.sha256`;

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };

export interface LatestRelease {
  tag: string;
  version: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 最新リリースを確認する。current より新しければ返し、そうでなければ null */
export async function checkForUpdate(
  currentVersion: string,
): Promise<Result<LatestRelease | null>> {
  const res = await runGh(['release', 'view', '--repo', UPDATE_REPO, '--json', 'tagName,assets']);
  if (!res.ok) {
    // リリースがまだ無い場合も含め、確認できなかったことだけを返す
    return { ok: false, message: res.error.message };
  }
  const json = parseJson(res.stdout);
  if (!isRecord(json)) return { ok: false, message: 'リリース情報の形式を解釈できません。' };
  const tag = typeof json['tagName'] === 'string' ? json['tagName'] : '';
  if (!isReleaseTag(tag)) return { ok: false, message: `想定外のタグ形式です: ${tag}` };

  const assets = Array.isArray(json['assets']) ? json['assets'] : [];
  const names = new Set(assets.filter(isRecord).map((a) => a['name']));
  if (!names.has(ASSET_NAME) || !names.has(CHECKSUM_NAME)) {
    return { ok: false, message: `${tag} に配布ファイルがありません（ビルド中の可能性）。` };
  }
  if (!isNewerVersion(tag, currentVersion)) return { ok: true, value: null };
  return { ok: true, value: { tag, version: tag.slice(1) } };
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

async function plistValue(plist: string, key: string): Promise<string | null> {
  const res = await runFile(PLUTIL, ['-extract', key, 'raw', '-o', '-', plist]);
  return res.ok ? res.stdout.trim() : null;
}

/** ダウンロードして検証し、展開した .app のパスを返す */
export async function downloadAndVerify(release: LatestRelease): Promise<Result<string>> {
  if (!isReleaseTag(release.tag) || parseVersion(release.version) === null) {
    return { ok: false, message: '不正なリリース情報です。' };
  }
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'naniyaru-update-'));
  const fail = (message: string): Result<string> => {
    rmSync(workDir, { recursive: true, force: true });
    return { ok: false, message };
  };

  const dl = await runGh(
    [
      'release',
      'download',
      release.tag,
      '--repo',
      UPDATE_REPO,
      '--pattern',
      ASSET_NAME,
      '--pattern',
      CHECKSUM_NAME,
      '--dir',
      workDir,
    ],
    { timeoutMs: 300_000 },
  );
  if (!dl.ok) return fail(`ダウンロードに失敗しました: ${dl.error.message}`);

  const zip = path.join(workDir, ASSET_NAME);
  const sumFile = path.join(workDir, CHECKSUM_NAME);
  if (!existsSync(zip) || !existsSync(sumFile)) return fail('配布ファイルが揃っていません。');

  const expected = readFileSync(sumFile, 'utf8').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!/^[0-9a-f]{64}$/.test(expected)) return fail('チェックサムファイルの形式が不正です。');
  const actual = await sha256File(zip);
  if (actual !== expected) return fail('チェックサムが一致しません。');

  const extractDir = path.join(workDir, 'extract');
  const unzip = await runFile(DITTO, ['-x', '-k', zip, extractDir]);
  if (!unzip.ok) return fail(`展開に失敗しました: ${unzip.message}`);

  const newApp = path.join(extractDir, 'naniyaru.app');
  if (!existsSync(newApp)) return fail('展開結果に naniyaru.app がありません。');

  const sign = await runFile(CODESIGN, ['--verify', '--deep', '--strict', newApp]);
  if (!sign.ok) return fail(`署名の検証に失敗しました: ${sign.message}`);

  const plist = path.join(newApp, 'Contents', 'Info.plist');
  if ((await plistValue(plist, 'CFBundleIdentifier')) !== BUNDLE_ID) {
    return fail('バンドル ID が一致しません。');
  }
  if ((await plistValue(plist, 'CFBundleShortVersionString')) !== release.version) {
    return fail('バージョンがリリースタグと一致しません。');
  }
  return { ok: true, value: newApp };
}

/** 実行中の .app のパス（…/naniyaru.app）。.app の中で動いていなければ null */
export function currentBundlePath(exePath: string): string | null {
  const bundle = path.resolve(path.dirname(exePath), '..', '..');
  return bundle.endsWith('.app') ? bundle : null;
}

/**
 * 実行中の .app を新しいものに入れ替える。失敗したら元に戻す。
 * 呼び出し側はこのあと app.relaunch() と終了を行う。
 */
export async function replaceBundle(currentBundle: string, newApp: string): Promise<Result<void>> {
  const backup = path.join(
    path.dirname(currentBundle),
    `.${path.basename(currentBundle, '.app')}-old-${Date.now()}.app`,
  );
  try {
    renameSync(currentBundle, backup);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      message: `${currentBundle} を置き換えられません（書き込み権限を確認）: ${reason}`,
    };
  }

  let moved: boolean;
  try {
    renameSync(newApp, currentBundle);
    moved = true;
  } catch {
    // 別ボリュームなどで rename できない場合はコピーする
    const copy = await runFile(DITTO, [newApp, currentBundle]);
    moved = copy.ok;
  }

  if (!moved) {
    rmSync(currentBundle, { recursive: true, force: true });
    renameSync(backup, currentBundle);
    return { ok: false, message: '新しいアプリを配置できなかったため、元に戻しました。' };
  }
  rmSync(backup, { recursive: true, force: true });
  rmSync(path.dirname(path.dirname(newApp)), { recursive: true, force: true });
  return { ok: true, value: undefined };
}
