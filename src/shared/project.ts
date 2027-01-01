import type { Card } from './types';

/** プロジェクト名の最大文字数 */
export const MAX_PROJECT_NAME_LENGTH = 50;

/**
 * プロジェクト名を検証する。前後の空白を除いて 1〜50 文字なら trim 済みの名前、そうでなければ null。
 * 文字数は Unicode のコードポイントで数える（絵文字などを 2 文字に数えない）。
 */
export function parseProjectName(text: string): string | null {
  const name = text.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_PROJECT_NAME_LENGTH) return null;
  return name;
}

/** リポジトリ名の重複を、大文字小文字を区別せずに除く（先に出た表記を残す） */
export function dedupeRepos(repos: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const repo of repos) {
    const key = repo.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(repo);
  }
  return out;
}

export type ConfigImportPlan = 'import' | 'markOnly' | 'skip';

/**
 * config.repos を最初のプロジェクトとして取り込むかを決める。
 * - 取り込み済みなら skip
 * - プロジェクトが 1 件以上あれば markOnly（取り込み済みにするだけ）
 * - 0 件で configRepos が空なら skip（フラグを立てない。後から repos を足せば取り込める）
 * - 0 件で configRepos があれば import
 */
export function planConfigImport(args: {
  projectCount: number;
  imported: boolean;
  configRepos: readonly string[];
}): ConfigImportPlan {
  if (args.imported) return 'skip';
  if (args.projectCount > 0) return 'markOnly';
  if (args.configRepos.length === 0) return 'skip';
  return 'import';
}

/** app_state の openProjectIds（JSON 配列）を読む。壊れていれば空。正の整数だけを重複なく残す */
export function parseOpenProjectIds(text: string | null): number[] {
  if (text === null) return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(json)) return [];
  const out: number[] = [];
  for (const v of json) {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && !out.includes(v)) {
      out.push(v);
    }
  }
  return out;
}

/** リポジトリを外せない理由（そのリポジトリの Issue / PR を紐づけた未完了タスクが count 件） */
export function repoRemovalBlockedReason(count: number): string {
  return `このリポジトリの Issue / PR を紐づけた未完了タスクが ${count} 件あります（ほかのプロジェクトのタスクを含む場合があります）。紐付けを外すか、タスクを完了にしてください`;
}

/** プロジェクトを削除できない理由（未完了タスクが count 件） */
export function projectDeleteBlockedReason(count: number): string {
  return `未完了のタスクが ${count} 件あるため削除できません。タスクを完了にしてから削除してください`;
}

/** app_state の lastOpenedProjectId を読む。正の整数でなければ null */
export function parseStoredProjectId(text: string | null): number | null {
  if (text === null || !/^\d+$/.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * 「最後に開いたプロジェクト」を解決する。lastOpenedProjectId が今あるプロジェクトならそれ、
 * 無ければ（削除（アーカイブ）されたなど）id 最小＝いちばん古いプロジェクト。0 件なら null
 */
export function resolveLastOpenedProject(
  projectIds: readonly number[],
  lastOpenedProjectId: number | null,
): number | null {
  if (lastOpenedProjectId !== null && projectIds.includes(lastOpenedProjectId)) {
    return lastOpenedProjectId;
  }
  return projectIds.length > 0 ? Math.min(...projectIds) : null;
}

export type StartupWindows = { kind: 'create' } | { kind: 'projects'; ids: number[] };

/**
 * 起動時に開くウィンドウ。プロジェクト 0 件なら作成画面。
 * 前回表示していたプロジェクト（今もあるもの）があればそれら、無ければ最後に開いたプロジェクトを 1 枚
 */
export function pickStartupWindows(args: {
  projectIds: readonly number[];
  openProjectIds: readonly number[];
  lastOpenedProjectId: number | null;
}): StartupWindows {
  const last = resolveLastOpenedProject(args.projectIds, args.lastOpenedProjectId);
  if (last === null) return { kind: 'create' };
  const open = args.openProjectIds.filter((id) => args.projectIds.includes(id));
  return { kind: 'projects', ids: open.length > 0 ? open : [last] };
}

/** プロジェクト削除の確認ダイアログの文言（プロジェクト名と、一緒に消える完了済みタスクの件数） */
export function projectDeleteConfirmText(
  name: string,
  doneCount: number,
): { message: string; detail: string } {
  return {
    message: `プロジェクト『${name}』を削除しますか？`,
    detail: `完了済みのタスク ${doneCount} 件も一緒に画面から消えます（データはアーカイブとして残ります）。`,
  };
}

/** リポジトリ名を大文字小文字を区別せずに比べるためのキー */
function repoKey(repo: string): string {
  return repo.toLowerCase();
}

/** repos（大文字小文字を区別しない）に入っているリポジトリの要素だけを残す */
export function filterByRepos<T extends { repo: string }>(
  items: readonly T[],
  repos: readonly string[],
): T[] {
  const keys = new Set(repos.map(repoKey));
  return items.filter((item) => keys.has(repoKey(item.repo)));
}

/** そのリポジトリが入っているプロジェクト（大文字小文字を区別しない）。無ければ null */
export function findRepoOwner<T extends { repos: readonly string[] }>(
  projects: readonly T[],
  repo: string,
): T | null {
  const key = repoKey(repo);
  return projects.find((p) => p.repos.some((r) => repoKey(r) === key)) ?? null;
}

/** 全プロジェクトの「着手前」の合計。ブロック中のカードは数えない */
export function sumReady(
  snapshots: readonly {
    cards: readonly (Pick<Card, 'stage'> & Partial<Pick<Card, 'blocked'>>)[];
  }[],
): number {
  let n = 0;
  for (const s of snapshots) {
    n += s.cards.filter((c) => c.stage === 'ready' && c.blocked !== true).length;
  }
  return n;
}

/**
 * メニューバーを「着手 !」にするか（ADR-0071）。
 * プロジェクトが 0 件なら、全体のエラー（globalErrorCount）があるときだけ。
 * 1 件以上なら globalErrorCount は見ず、どれかのプロジェクトで gh での取得が失敗した（fetchFailed）とき。
 * 警告だけでは出さない
 */
export function shouldShowProjectsTrayAlert(
  projects: readonly { fetchFailed: boolean }[],
  globalErrorCount: number,
): boolean {
  if (projects.length === 0) return globalErrorCount > 0;
  return projects.some((p) => p.fetchFailed);
}
