import { execFile } from 'node:child_process';

export type ExecResult = { ok: true; stdout: string } | { ok: false; message: string };

/** macOS 標準コマンド。PATH に頼らず絶対パスで実行する */
export const DITTO = '/usr/bin/ditto';
export const CODESIGN = '/usr/bin/codesign';
export const PLUTIL = '/usr/bin/plutil';

/** シェルを介さずに実行する。args は定数か検証済みの値を個別の要素として渡す */
export function runFile(
  file: string,
  args: readonly string[],
  timeoutMs = 120_000,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { shell: false, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr.trim().split('\n')[0] ?? '';
          resolve({ ok: false, message: detail || err.message });
          return;
        }
        resolve({ ok: true, stdout });
      },
    );
  });
}
