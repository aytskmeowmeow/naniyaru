import { buildBoardErrors, shouldShowTrayAlert, type BoardErrorInput } from './taskOps';
import type { BlockerView, Card, RepoError } from './types';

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

/** 通知候補から、通知を抑止中のリポジトリのカードを除く（Issue の無いタスクカードは残す） */
export function excludeSuppressedRepos<T extends Pick<Card, 'repo'>>(
  cards: readonly T[],
  suppressRepos: ReadonlySet<string>,
): T[] {
  if (suppressRepos.size === 0) return [...cards];
  const keys = new Set([...suppressRepos].map(repoKey));
  return cards.filter((c) => c.repo === null || !keys.has(repoKey(c.repo)));
}

/**
 * 取得が終わった後も抑止を続けるリポジトリ。
 * その回の fetchAll に渡し（requested）、Issue 一覧の取得に成功した（issueRepos）ものだけを外す
 */
export function remainingSuppressedRepos(
  suppressRepos: ReadonlySet<string>,
  requested: readonly string[],
  issueRepos: readonly string[],
): Set<string> {
  const requestedKeys = new Set(requested.map(repoKey));
  const okKeys = new Set(issueRepos.map(repoKey));
  const out = new Set<string>();
  for (const repo of suppressRepos) {
    const key = repoKey(repo);
    if (!(requestedKeys.has(key) && okKeys.has(key))) out.add(repo);
  }
  return out;
}

/** 全プロジェクトの「着手可能」の合計 */
export function sumReady(snapshots: readonly { cards: readonly Pick<Card, 'stage'>[] }[]): number {
  let n = 0;
  for (const s of snapshots) n += s.cards.filter((c) => c.stage === 'ready').length;
  return n;
}

/**
 * メニューバーを「着手 !」にするか。
 * プロジェクトが 0 件なら、全体のエラー（globalErrorCount）があるときだけ（design.md U20）。
 * 1 件以上なら globalErrorCount は見ず、どれかのプロジェクトで shouldShowTrayAlert が真、
 * またはボード外のブロッカーのあるカードがあるとき（design.md U14）
 */
export function shouldShowProjectsTrayAlert(
  projects: readonly {
    errorCount: number;
    cards: readonly Pick<Card, 'kind' | 'aliasKeys' | 'openBlockers'>[];
  }[],
  globalErrorCount: number,
): boolean {
  if (projects.length === 0) return globalErrorCount > 0;
  return projects.some(
    (p) => shouldShowTrayAlert(p.errorCount, p.cards) || countOffBoardBlockerCards(p.cards) > 0,
  );
}

/**
 * open のブロッカーのうち、取得結果に無い（'external'）もので、リポジトリがプロジェクトに無いものを
 * 'offBoard' に付け替える。リポジトリは大文字小文字を区別せず比べる（project_repos の NOCASE と揃える）。
 * プロジェクトのリポジトリにあるのに open 100 件の上限で漏れたものは 'external' のまま
 */
export function markOffBoardBlockers(
  cards: readonly Card[],
  projectRepos: readonly string[],
): Card[] {
  const keys = new Set(projectRepos.map(repoKey));
  return cards.map((card) => {
    if (!card.openBlockers.some((b) => b.place === 'external' && !keys.has(repoKey(b.repo)))) {
      return card;
    }
    return {
      ...card,
      openBlockers: card.openBlockers.map((b): BlockerView => {
        if (b.place === 'external' && !keys.has(repoKey(b.repo)))
          return { ...b, place: 'offBoard' };
        return b;
      }),
    };
  });
}

/** ボード外のブロッカー（'offBoard'）を持つカードの枚数 */
export function countOffBoardBlockerCards(cards: readonly Pick<Card, 'openBlockers'>[]): number {
  return cards.filter((c) => c.openBlockers.some((b) => b.place === 'offBoard')).length;
}

/**
 * プロジェクトのエラー欄の内容。buildBoardErrors の結果に、ボード外のブロッカーのあるカードの件数を足す。
 * 致命的エラーの回（statusError あり）は足さない
 */
export function buildProjectErrors(
  input: BoardErrorInput,
  cards: readonly Pick<Card, 'openBlockers'>[],
): RepoError[] {
  const errors = buildBoardErrors(input);
  if (input.statusError) return errors;
  const count = countOffBoardBlockerCards(cards);
  if (count > 0) {
    errors.push({
      repo: null,
      message: `ボード外のブロッカーがあるカードが ${count} 件あります。`,
    });
  }
  return errors;
}
