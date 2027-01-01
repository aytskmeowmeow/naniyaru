/** カードの key。Issue は "owner/name#123"、タスクは "task:<id>" */
export type IssueKey = string;

export type IssueState = 'OPEN' | 'CLOSED';

export interface IssueRef {
  repo: string;
  number: number;
}

export interface IssueData {
  repo: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: IssueState;
  labels: string[];
  assignees: string[];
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

export type Stage = 'backlog' | 'ready' | 'inProgress' | 'mergeWait' | 'releaseWait';

export const STAGES: readonly Stage[] = [
  'backlog',
  'ready',
  'inProgress',
  'mergeWait',
  'releaseWait',
];

export const STAGE_LABEL: Record<Stage, string> = {
  backlog: 'バックログ',
  ready: '着手前',
  inProgress: '作業中',
  mergeWait: 'マージ待ち',
  releaseWait: 'リリース待ち',
};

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

/** 依存関係の相手のタスク 1 件 */
export interface TaskDependency {
  id: number;
  title: string;
  stage: Stage;
  /** 完了していなければ null */
  doneAt: string | null;
}

/** タスクカードに載せるタスク固有の情報 */
export interface TaskView {
  id: number;
  /** 待っている相手（id 順）。ブロックが外れた相手も含む */
  dependencies: TaskDependency[];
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
  /** PR・作業中ラベルから計算したステージ */
  stage: Stage;
  labels: string[];
  assignees: string[];
  prs: PrView[];
  /** 本文の「## ゴール」セクション */
  goal: string | null;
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
  /** 相手のタスクを待っていて、自分では進められない */
  blocked: boolean;
  labels: string[];
  assignees: string[];
  prs: PrView[];
  /** 本文の「## ゴール」セクション */
  goal: string | null;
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
