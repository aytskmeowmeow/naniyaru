import type { TaskUrlRecord } from '../shared/task';
import type { IssueRef, Stage, TaskDependency } from '../shared/types';

export interface CliRunOptions {
  argv: string[];
  env?: Record<string, string | undefined>;
  cwd?: string;
  stdin?: string;
}

export interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type OutputFormat = 'json' | 'text';

export type CliErrorCode =
  | 'INVALID_ARGUMENT'
  | 'PROJECT_REQUIRED'
  | 'CONFIRMATION_REQUIRED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BLOCKED'
  | 'ALREADY_COMPLETED'
  | 'CONFIG_ERROR'
  | 'GH_ERROR'
  | 'DB_ERROR'
  | 'APP_NOT_RUNNING';

export const ERROR_EXIT_CODE: Record<CliErrorCode, number> = {
  INVALID_ARGUMENT: 2,
  PROJECT_REQUIRED: 2,
  CONFIRMATION_REQUIRED: 2,
  NOT_FOUND: 3,
  CONFLICT: 1,
  BLOCKED: 1,
  ALREADY_COMPLETED: 1,
  CONFIG_ERROR: 1,
  GH_ERROR: 1,
  DB_ERROR: 1,
  APP_NOT_RUNNING: 1,
};

export class CliError extends Error {
  readonly code: CliErrorCode;
  readonly exitCode: number;
  readonly hint?: string;

  constructor(code: CliErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = ERROR_EXIT_CODE[code];
    this.hint = hint;
  }
}

export interface ProjectSummary {
  id: number;
  name: string;
  repos: string[];
  taskCounts: {
    open: number;
    done: number;
  };
}

export interface TaskDetail {
  id: number;
  projectId: number;
  projectName: string;
  title: string;
  stage: Stage;
  lastComputedStage: Stage | null;
  memo: string;
  issue: IssueRef | null;
  pr: IssueRef | null;
  urls: TaskUrlRecord[];
  createdAt: string;
  doneAt: string | null;
  blocked: boolean;
  dependencies: TaskDependency[];
}

export interface StatusData {
  dataDir: string;
  dbPath: string;
  dbExists: boolean;
  configOk: boolean;
  configError: string | null;
  appRunning: boolean;
  detectedProject: { id: number; name: string } | null;
}

export interface ReloadResultData {
  reloaded: true;
  refreshed: boolean;
  projectIds: number[] | null;
}

export interface ProjectDeleteData {
  archivedProjectId: number;
  name: string;
  archivedDoneTasks: number;
  notified: boolean;
}

export type CliSuccessData =
  | { projects: ProjectSummary[] }
  | { project: ProjectSummary }
  | { project: ProjectSummary; notified: boolean }
  | { project: ProjectSummary; repo: string; notified: boolean }
  | ProjectDeleteData
  | { tasks: TaskDetail[] }
  | { task: TaskDetail }
  | { task: TaskDetail; notified: boolean }
  | { taskId: number; urls: TaskUrlRecord[] }
  | { taskId: number; url: TaskUrlRecord; urls: TaskUrlRecord[]; notified: boolean }
  | { taskId: number; removedUrlId: number; urls: TaskUrlRecord[]; notified: boolean }
  | ReloadResultData
  | StatusData;
