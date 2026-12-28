/** カードの key。Issue は "owner/name#123"、タスクは "task:<id>" */
export type IssueKey = string;

export type IssueState = 'OPEN' | 'CLOSED';

export interface IssueRef {
  repo: string;
  number: number;
}

/** 依存関係の相手側（GitHub の blockedBy / blocking ノード、または本文パース結果） */
export interface DepRef extends IssueRef {
  title: string | null;
  /** 不明（本文パースで取得できなかった）なら null */
  state: IssueState | null;
}

/** 依存関係の取得元 */
export type DepSource = 'github' | 'body';

export interface IssueData {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: IssueState;
  labels: string[];
  assignees: string[];
  blockedBy: DepRef[];
  blocking: DepRef[];
  depSource: DepSource;
}

export type CiState = 'SUCCESS' | 'FAILURE' | 'PENDING' | 'NONE';
export type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | 'NONE';
export type MergeableState = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';

export interface PrData {
  repo: string;
  number: number;
  title: string;
  url: string;
  closingIssues: IssueRef[];
  ci: CiState;
  review: ReviewState;
  mergeable: MergeableState;
}

export type Stage = 'waiting' | 'ready' | 'inProgress' | 'mergeWait' | 'releaseWait';

export const STAGES: readonly Stage[] = [
  'waiting',
  'ready',
  'inProgress',
  'mergeWait',
  'releaseWait',
];

export const STAGE_LABEL: Record<Stage, string> = {
  waiting: '待機',
  ready: '着手可能',
  inProgress: '作業中',
  mergeWait: 'マージ待ち',
  releaseWait: 'リリース待ち',
};

/**
 * ブロッカーの現在位置。ボード上ならそのステージ、ボード外なら closed / external / offBoard。
 * 'external' は取得結果に無い open の Issue（open 100 件の上限で漏れたものを含む）、
 * 'offBoard' はそのうちプロジェクトのリポジトリに無いもの（markOffBoardBlockers が付け替える）
 */
export type BlockerPlace = Stage | 'closed' | 'external' | 'offBoard' | 'unknown';

export interface BlockerView {
  key: IssueKey;
  repo: string;
  number: number;
  title: string | null;
  place: BlockerPlace;
}

export interface PrView {
  repo: string;
  number: number;
  title: string;
  url: string;
  ci: CiState;
  review: ReviewState;
  mergeable: MergeableState;
  /** CI 通過・承認済み・コンフリクトなし */
  ready: boolean;
}

export type PrState = 'OPEN' | 'MERGED' | 'CLOSED';

/** 紐づけ PR の表示用データ（PrView + state）。PrData / PrView は変えない */
export interface LinkedPrView extends PrView {
  state: PrState;
}

/** 紐づけ Issue の表示用データ */
export interface LinkedIssueView {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: IssueState;
}

/** 紐づけ入力・変更操作の結果。失敗時は画面に出す理由を持つ */
export type LinkResult = { ok: true } | { ok: false; reason: string };

/** タスクの関連リンク 1 件。label は空のことがある */
export interface TaskUrlRecord {
  id: number;
  url: string;
  label: string;
}

/** タスクカードに載せるタスク固有の情報 */
export interface TaskView {
  id: number;
  memo: string;
  /** 関連リンク（追加順） */
  urls: TaskUrlRecord[];
  issueRef: IssueRef | null;
  /** 状態を取得できていれば値あり */
  issue: LinkedIssueView | null;
  prRef: IssueRef | null;
  pr: LinkedPrView | null;
  /** 紐づけの状態が分からない（ステージを自動では動かさない） */
  unknown: boolean;
  /** 紐づけから計算したステージ。なし・不明なら null */
  computedStage: Stage | null;
  /** 保存済みステージが計算ステージと食い違っている */
  conflict: boolean;
  /** 完了にできる状態。カードに出す文言は completionNotice が決める */
  completable: boolean;
}

/** 取得結果から計算した open の Issue 1 件の情報。ボードのカードではない（タスクのカードに載せる） */
export interface ComputedIssue {
  key: IssueKey;
  repo: string;
  number: number;
  title: string;
  url: string;
  /** 依存関係と状態から計算したステージ */
  stage: Stage;
  labels: string[];
  assignees: string[];
  /** 未完了のブロッカー */
  openBlockers: BlockerView[];
  /** このIssueが待たせている未完了のIssue */
  blocking: BlockerView[];
  prs: PrView[];
  /** 本文の「## ゴール」セクション */
  goal: string | null;
  /** 循環依存に含まれる */
  inCycle: boolean;
  depSource: DepSource;
}

/** ボードのカード。タスク 1 件につき 1 枚 */
export interface Card {
  /** task:<id> */
  key: IssueKey;
  /** このカードを指す別名（紐づけた Issue が open 一覧にあるとき、その Issue の key） */
  aliasKeys: IssueKey[];
  /** Issue のないタスクは null */
  repo: string | null;
  number: number | null;
  title: string;
  url: string | null;
  task: TaskView;
  stage: Stage;
  labels: string[];
  assignees: string[];
  /** 未完了のブロッカー */
  openBlockers: BlockerView[];
  /** このIssueが待たせている未完了のIssue */
  blocking: BlockerView[];
  prs: PrView[];
  /** 本文の「## ゴール」セクション */
  goal: string | null;
  /** 循環依存に含まれる */
  inCycle: boolean;
  depSource: DepSource;
}

export interface RepoError {
  repo: string | null;
  message: string;
}

export interface BoardSnapshot {
  cards: Card[];
  errors: RepoError[];
  /** 取得完了時刻（ISO 文字列）。未取得なら null */
  fetchedAt: string | null;
  loading: boolean;
}

/**
 * ウィンドウの文脈。board はそのプロジェクトのボード、create はプロジェクトの作成画面。
 * create の errors は全体のエラー（config.json の読み込みエラー・ショートカットの登録失敗など。ADR-0021）
 */
export type WindowContext =
  | { kind: 'board'; projectId: number; name: string; repos: string[] }
  | { kind: 'create'; errors: RepoError[] };

/** プロジェクト設定パネルに出すプロジェクトの情報 */
export interface ProjectView {
  id: number;
  name: string;
  /** 追加順 */
  repos: string[];
}

/** プロジェクト操作の結果。失敗時は画面に出す理由を持つ */
export type ProjectOpResult = { ok: true } | { ok: false; reason: string };

/** プロジェクト削除の結果。確認ダイアログでキャンセルしたら cancelled（画面には何も出さない） */
export type ProjectDeleteResult = ProjectOpResult | { ok: false; cancelled: true };

/** Issue インポートの対象モード */
export type ImportMode = 'all' | 'assigned';

/** Issue インポートの入力 */
export interface ImportIssuesInput {
  mode: ImportMode;
  repos: string[];
}

/** Issue インポートの結果 */
export type ImportIssuesResult =
  | { ok: true; createdCount: number; skippedCount: number; errors: RepoError[] }
  | { ok: false; reason: string };
