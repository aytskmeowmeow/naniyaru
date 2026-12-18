export type Semver = readonly [number, number, number];

const VERSION_RE = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;

/** "v1.2.3" / "1.2.3" を解釈する。プレリリース表記などは扱わず null */
export function parseVersion(text: string): Semver | null {
  const m = VERSION_RE.exec(text.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** latest が current より新しいか。どちらかが解釈できなければ false（更新しない側に倒す） */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** リリースタグとして受け付ける形式（gh の引数に渡す前の検証用） */
export function isReleaseTag(tag: string): boolean {
  return /^v\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(tag);
}
