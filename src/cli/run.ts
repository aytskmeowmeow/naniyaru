import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pkg from '../../package.json';
import { loadConfig } from '../main/config';
import {
  MAX_MEMO_LENGTH,
  openCliTaskStore,
  openDatabase,
  openProjectStore,
  openTaskStore,
  readStageNames,
  type CliTaskRecord,
  type CliTaskStore,
  type Db,
  type ProjectRecord,
  type ProjectStore,
  type TaskStore,
} from '../main/db';
import { checkRepoExists } from '../main/gh';
import {
  isReloadServerRunning,
  reloadSocketPath,
  sendReloadRequest,
  type ReloadRequest,
} from '../main/reloadServer';
import { isBlocked } from '../shared/dependency';
import { parseGithubRef, parseRepoInput, REPO_NAME_RE } from '../shared/parse';
import {
  dedupeRepos,
  findRepoOwner,
  parseProjectName,
  projectDeleteBlockedReason,
} from '../shared/project';
import { isStage, stageMismatchMessage } from '../shared/task';
import { parseTitle } from '../shared/taskOps';
import { parseTaskUrl, parseTaskUrlLabel } from '../shared/taskUrl';
import { STAGES, type IssueRef, type Stage } from '../shared/types';
import {
  detectOutputFormat,
  formatHelp,
  parseCliArgs,
  type GlobalOptions,
  type ParsedCommand,
} from './args';
import { formatError, formatSuccess } from './format';
import { detectGitHubRepos } from './gitRemote';
import {
  CliError,
  type CliRunOptions,
  type CliRunResult,
  type CliSuccessData,
  type ProjectSummary,
  type StatusData,
  type TaskDetail,
} from './types';

export type { CliRunOptions, CliRunResult };

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const DB_FILENAME = 'naniyaru.db';

interface ExecContext {
  dataDir: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  stdin: string;
  global: GlobalOptions;
}

interface OpenedDb {
  db: Db;
  projects: ProjectStore;
  tasks: TaskStore;
  cliTasks: CliTaskStore;
}

type ProjectCommand = Extract<
  ParsedCommand,
  {
    kind:
      | 'project-list'
      | 'project-show'
      | 'project-create'
      | 'project-rename'
      | 'project-add-repo'
      | 'project-remove-repo'
      | 'project-delete';
  }
>;

type TaskCommand = Extract<
  ParsedCommand,
  {
    kind:
      | 'task-list'
      | 'task-show'
      | 'task-create'
      | 'task-rename'
      | 'task-stage'
      | 'task-memo'
      | 'task-link-issue'
      | 'task-unlink-issue'
      | 'task-link-pr'
      | 'task-unlink-pr'
      | 'task-add-dependency'
      | 'task-remove-dependency'
      | 'task-complete';
  }
>;

type TaskUrlCommand = Extract<
  ParsedCommand,
  { kind: 'task-url-list' | 'task-url-add' | 'task-url-update' | 'task-url-remove' }
>;

type DbCommand = ProjectCommand | TaskCommand | TaskUrlCommand;

function resolveDataDir(
  optDataDir: string | undefined,
  env: Record<string, string | undefined>,
  cwd: string,
): string {
  if (optDataDir !== undefined) return path.resolve(cwd, optDataDir);
  const fromEnv = env['NANIYARU_DATA_DIR'];
  if (fromEnv !== undefined && fromEnv.trim() !== '') return path.resolve(cwd, fromEnv);
  const home = env['HOME'] && env['HOME'].trim() !== '' ? env['HOME'] : os.homedir();
  return path.join(home, 'Library', 'Application Support', 'naniyaru');
}

function openCheckedDb(dataDir: string): OpenedDb {
  let db: Db;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    db = openDatabase(dataDir);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError('DB_ERROR', `DB を開けませんでした: ${message}`);
  }
  try {
    const mismatch = stageMismatchMessage(STAGES, readStageNames(db));
    if (mismatch !== null) {
      throw new CliError('DB_ERROR', mismatch);
    }
    return {
      db,
      projects: openProjectStore(db),
      tasks: openTaskStore(db),
      cliTasks: openCliTaskStore(db),
    };
  } catch (err) {
    db.close();
    if (err instanceof CliError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError('DB_ERROR', `DB の読み込みに失敗しました: ${message}`);
  }
}

function requireValidConfig(dataDir: string): void {
  const loaded = loadConfig(dataDir, null);
  if (!loaded.ok) {
    throw new CliError(
      'CONFIG_ERROR',
      `config.json の読み込みに失敗しているため、プロジェクトを変更できません: ${loaded.message}`,
      'config.json の構文や設定値を修正してから再実行してください',
    );
  }
}

function requireRepoInput(raw: string): string {
  const parsed = parseRepoInput(raw);
  if (parsed === null) {
    throw new CliError(
      'INVALID_ARGUMENT',
      `${raw} は owner/name または https://github.com/owner/name 形式で指定してください`,
    );
  }
  return parsed;
}

function requireStage(raw: string): Stage {
  if (!isStage(raw)) {
    throw new CliError(
      'INVALID_ARGUMENT',
      `不正なステージです: ${raw}`,
      `指定可能: ${STAGES.join(', ')}`,
    );
  }
  return raw;
}

function toProjectSummary(projects: ProjectStore, record: ProjectRecord): ProjectSummary {
  const counts = projects.countTasks(record.id);
  return {
    id: record.id,
    name: record.name,
    repos: [...record.repos],
    taskCounts: { open: counts.open, done: counts.done },
  };
}

function toTaskDetail(record: CliTaskRecord): TaskDetail {
  return {
    id: record.id,
    projectId: record.projectId,
    projectName: record.projectName,
    title: record.title,
    stage: record.stage,
    lastComputedStage: record.lastComputedStage,
    memo: record.memo,
    issue: record.issue,
    pr: record.pr,
    urls: record.urls,
    createdAt: record.createdAt,
    doneAt: record.doneAt,
    blocked: isBlocked(record.dependencies, record.doneAt),
    dependencies: record.dependencies,
  };
}

function resolveExplicitProject(projects: readonly ProjectRecord[], spec: string): ProjectRecord {
  const byName = projects.find((p) => p.name === spec);
  if (byName !== undefined) return byName;
  if (POSITIVE_INT_RE.test(spec)) {
    const id = Number(spec);
    const byId = projects.find((p) => p.id === id);
    if (byId !== undefined) return byId;
  }
  throw new CliError('NOT_FOUND', `プロジェクトが見つかりません: ${spec}`);
}

function availableProjectsHint(projects: readonly ProjectRecord[]): string {
  if (projects.length === 0) {
    return 'プロジェクトがまだありません。まず `naniyaru project create <name>` で作成してください';
  }
  const list = projects.map((p) => `${p.id}:${p.name}`).join(', ');
  return `--project <id|name> または NANIYARU_PROJECT を指定してください。利用可能なプロジェクト: ${list}`;
}

async function resolveProject(
  projects: readonly ProjectRecord[],
  explicitSpec: string | undefined,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<ProjectRecord> {
  if (explicitSpec !== undefined) {
    return resolveExplicitProject(projects, explicitSpec);
  }
  const fromEnv = env['NANIYARU_PROJECT'];
  if (fromEnv !== undefined && fromEnv !== '') {
    return resolveExplicitProject(projects, fromEnv);
  }
  const gitRepos = await detectGitHubRepos(cwd, env);
  for (const repo of gitRepos) {
    const owner = findRepoOwner(projects, repo);
    if (owner !== null) return owner;
  }
  if (projects.length === 1) {
    const only = projects[0];
    if (only !== undefined) return only;
  }
  throw new CliError(
    'PROJECT_REQUIRED',
    '対象プロジェクトを自動解決できませんでした',
    availableProjectsHint(projects),
  );
}

/** status 用。解決できなくても例外を投げず null を返す */
async function tryDetectProject(
  projects: readonly ProjectRecord[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<{ id: number; name: string } | null> {
  try {
    const resolved = await resolveProject(projects, undefined, env, cwd);
    return { id: resolved.id, name: resolved.name };
  } catch {
    return null;
  }
}

function parseLinkRefFormat(raw: string, kind: 'issue' | 'pr'): IssueRef {
  const parsed = parseGithubRef(raw, kind);
  if (parsed === null) {
    throw new CliError(
      'INVALID_ARGUMENT',
      kind === 'issue'
        ? 'Issue は owner/repo#123 または Issue の URL（/issues/123）で指定してください'
        : 'PR は owner/repo#123 または PR の URL（/pull/123）で指定してください',
    );
  }
  if (!REPO_NAME_RE.test(parsed.repo)) {
    throw new CliError('INVALID_ARGUMENT', `リポジトリ名 ${parsed.repo} の形式が正しくありません`);
  }
  return parsed;
}

function matchProjectRepo(ref: IssueRef, project: ProjectRecord): IssueRef {
  const lower = ref.repo.toLowerCase();
  const matched = project.repos.find((r) => r.toLowerCase() === lower);
  if (matched === undefined) {
    throw new CliError(
      'CONFLICT',
      `${ref.repo} はプロジェクト『${project.name}』のリポジトリにありません`,
      `先に \`naniyaru project add-repo ${project.id} ${ref.repo}\` で追加してください`,
    );
  }
  return { repo: matched, number: ref.number };
}

function requireTaskForRead(
  opened: OpenedDb,
  taskId: number,
  explicitProject: string | undefined,
): CliTaskRecord {
  let filterProjectId: number | undefined;
  if (explicitProject !== undefined) {
    const project = resolveExplicitProject(opened.projects.list(), explicitProject);
    filterProjectId = project.id;
  }
  const task = opened.cliTasks.getById(taskId);
  if (task === null) {
    throw new CliError('NOT_FOUND', `タスク #${taskId} が見つかりません`);
  }
  if (filterProjectId !== undefined && task.projectId !== filterProjectId) {
    throw new CliError('NOT_FOUND', `タスク #${taskId} は指定されたプロジェクトに属していません`);
  }
  return task;
}

function requireOpenTask(
  opened: OpenedDb,
  taskId: number,
  explicitProject: string | undefined,
): CliTaskRecord {
  const task = requireTaskForRead(opened, taskId, explicitProject);
  if (task.doneAt !== null) {
    throw new CliError(
      'ALREADY_COMPLETED',
      `タスク #${taskId} はすでに完了済みのため変更できません`,
    );
  }
  return task;
}

function mustGetTaskDetail(cliTasks: CliTaskStore, taskId: number): TaskDetail {
  const rec = cliTasks.getById(taskId);
  if (rec === null) {
    throw new CliError('DB_ERROR', `更新後のタスク #${taskId} を読み込めませんでした`);
  }
  return toTaskDetail(rec);
}

function mustGetProjectSummary(projects: ProjectStore, projectId: number): ProjectSummary {
  const rec = projects.get(projectId);
  if (rec === null) {
    throw new CliError('DB_ERROR', `更新後のプロジェクト #${projectId} を読み込めませんでした`);
  }
  return toProjectSummary(projects, rec);
}

async function notifyApp(ctx: ExecContext, req: ReloadRequest): Promise<boolean> {
  if (ctx.global.noNotify) return false;
  const res = await sendReloadRequest(reloadSocketPath(ctx.dataDir), req);
  return res.ok;
}

async function executeStatus(ctx: ExecContext): Promise<StatusData> {
  const dbPath = path.join(ctx.dataDir, DB_FILENAME);
  const dbExists = fs.existsSync(dbPath);
  const configRes = loadConfig(ctx.dataDir, null);
  const appRunning = await isReloadServerRunning(reloadSocketPath(ctx.dataDir));

  let detectedProject: { id: number; name: string } | null = null;
  if (dbExists) {
    let db: Db | null = null;
    try {
      db = openDatabase(ctx.dataDir);
      if (stageMismatchMessage(STAGES, readStageNames(db)) === null) {
        const projects = openProjectStore(db).list();
        detectedProject = await tryDetectProject(projects, ctx.env, ctx.cwd);
      }
    } catch {
      detectedProject = null;
    } finally {
      db?.close();
    }
  }

  return {
    dataDir: ctx.dataDir,
    dbPath,
    dbExists,
    configOk: configRes.ok,
    configError: configRes.ok ? null : configRes.message,
    appRunning,
    detectedProject,
  };
}

async function executeReload(
  ctx: ExecContext,
  cmd: Extract<ParsedCommand, { kind: 'reload' }>,
): Promise<CliSuccessData> {
  let targetProjectId: number | null = null;
  if (cmd.project !== undefined) {
    const opened = openCheckedDb(ctx.dataDir);
    try {
      const project = resolveExplicitProject(opened.projects.list(), cmd.project);
      targetProjectId = project.id;
    } finally {
      opened.db.close();
    }
  }

  const req: ReloadRequest = { kind: 'reload' };
  if (targetProjectId !== null) {
    req.projectIds = [targetProjectId];
    if (cmd.refresh) req.refreshProjectIds = [targetProjectId];
  } else if (cmd.refresh) {
    req.refreshAll = true;
  }

  const res = await sendReloadRequest(reloadSocketPath(ctx.dataDir), req);
  if (!res.ok) {
    if (res.kind === 'not-running') {
      throw new CliError(
        'APP_NOT_RUNNING',
        res.message,
        'naniyaru アプリを起動してから再実行してください',
      );
    }
    throw new CliError('APP_NOT_RUNNING', res.message);
  }

  return {
    reloaded: true,
    refreshed: cmd.refresh,
    projectIds: targetProjectId !== null ? [targetProjectId] : null,
  };
}

async function executeProjectCommand(
  ctx: ExecContext,
  opened: OpenedDb,
  cmd: ProjectCommand,
): Promise<CliSuccessData> {
  switch (cmd.kind) {
    case 'project-list': {
      const list = opened.projects.list().map((p) => toProjectSummary(opened.projects, p));
      return { projects: list };
    }
    case 'project-show': {
      const project = await resolveProject(opened.projects.list(), cmd.project, ctx.env, ctx.cwd);
      return { project: toProjectSummary(opened.projects, project) };
    }
    case 'project-create': {
      requireValidConfig(ctx.dataDir);
      const name = parseProjectName(cmd.name);
      if (name === null) {
        throw new CliError(
          'INVALID_ARGUMENT',
          'プロジェクト名は前後の空白を除いて 1〜50 文字で指定してください',
        );
      }
      const parsedRepos = cmd.repos.map(requireRepoInput);
      const existingProjects = opened.projects.list();
      if (existingProjects.some((p) => p.name === name)) {
        throw new CliError('CONFLICT', `同じ名前のプロジェクト『${name}』が既にあります`);
      }
      const uniqueRepos = dedupeRepos(parsedRepos);
      for (const repo of uniqueRepos) {
        const owner = findRepoOwner(existingProjects, repo);
        if (owner !== null) {
          throw new CliError('CONFLICT', `${repo} はプロジェクト『${owner.name}』に入っています`);
        }
      }
      const foundRepos: string[] = [];
      for (const repo of uniqueRepos) {
        const check = await checkRepoExists(repo, { env: ctx.env, cwd: ctx.cwd });
        if (!check.ok) {
          throw new CliError('GH_ERROR', check.reason);
        }
        foundRepos.push(check.nameWithOwner);
      }
      const finalRepos = dedupeRepos(foundRepos);
      const created = opened.projects.create(name, finalRepos);
      if (!created.ok) {
        throw new CliError('CONFLICT', created.reason);
      }
      const req: ReloadRequest = {
        kind: 'reload',
        projectIds: [created.id],
        ...(finalRepos.length > 0 ? { refreshProjectIds: [created.id] } : {}),
      };
      const notified = await notifyApp(ctx, req);
      return { project: mustGetProjectSummary(opened.projects, created.id), notified };
    }
    case 'project-rename': {
      requireValidConfig(ctx.dataDir);
      const newName = parseProjectName(cmd.newName);
      if (newName === null) {
        throw new CliError(
          'INVALID_ARGUMENT',
          'プロジェクト名は前後の空白を除いて 1〜50 文字で指定してください',
        );
      }
      const project = resolveExplicitProject(opened.projects.list(), cmd.project);
      const res = opened.projects.rename(project.id, newName);
      if (!res.ok) {
        throw new CliError('CONFLICT', res.reason);
      }
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [project.id] });
      return { project: mustGetProjectSummary(opened.projects, project.id), notified };
    }
    case 'project-add-repo': {
      requireValidConfig(ctx.dataDir);
      const parsed = requireRepoInput(cmd.repo);
      const allProjects = opened.projects.list();
      const project = resolveExplicitProject(allProjects, cmd.project);
      const owner = findRepoOwner(allProjects, parsed);
      if (owner !== null) {
        throw new CliError('CONFLICT', `${parsed} はプロジェクト『${owner.name}』に入っています`);
      }
      const check = await checkRepoExists(parsed, { env: ctx.env, cwd: ctx.cwd });
      if (!check.ok) {
        throw new CliError('GH_ERROR', check.reason);
      }
      const res = opened.projects.addRepo(project.id, check.nameWithOwner);
      if (!res.ok) {
        throw new CliError('CONFLICT', res.reason);
      }
      const notified = await notifyApp(ctx, {
        kind: 'reload',
        projectIds: [project.id],
        refreshProjectIds: [project.id],
      });
      return {
        project: mustGetProjectSummary(opened.projects, project.id),
        repo: check.nameWithOwner,
        notified,
      };
    }
    case 'project-remove-repo': {
      requireValidConfig(ctx.dataDir);
      const parsed = requireRepoInput(cmd.repo);
      const project = resolveExplicitProject(opened.projects.list(), cmd.project);
      const matched = project.repos.find((r) => r.toLowerCase() === parsed.toLowerCase());
      if (matched === undefined) {
        throw new CliError('NOT_FOUND', `${parsed} はプロジェクト『${project.name}』にありません`);
      }
      const res = opened.projects.removeRepo(project.id, matched);
      if (!res.ok) {
        throw new CliError('BLOCKED', res.reason);
      }
      const notified = await notifyApp(ctx, {
        kind: 'reload',
        projectIds: [project.id],
        refreshProjectIds: [project.id],
      });
      return {
        project: mustGetProjectSummary(opened.projects, project.id),
        repo: matched,
        notified,
      };
    }
    case 'project-delete': {
      requireValidConfig(ctx.dataDir);
      const project = resolveExplicitProject(opened.projects.list(), cmd.project);
      const counts = opened.projects.countTasks(project.id);
      if (counts.open > 0) {
        throw new CliError('BLOCKED', projectDeleteBlockedReason(counts.open));
      }
      if (!cmd.yes) {
        throw new CliError(
          'CONFIRMATION_REQUIRED',
          `プロジェクト『${project.name}』（完了済みタスク ${counts.done} 件）を削除（アーカイブ）するには --yes が必要です`,
          `\`naniyaru project delete ${project.id} --yes\` を実行してください`,
        );
      }
      const res = opened.projects.archive(project.id);
      if (!res.ok) {
        throw new CliError('BLOCKED', res.reason);
      }
      const notified = await notifyApp(ctx, { kind: 'reload' });
      return {
        archivedProjectId: project.id,
        name: project.name,
        archivedDoneTasks: counts.done,
        notified,
      };
    }
  }
}

async function executeTaskCommand(
  ctx: ExecContext,
  opened: OpenedDb,
  cmd: TaskCommand,
): Promise<CliSuccessData> {
  switch (cmd.kind) {
    case 'task-list': {
      if (cmd.allProjects && cmd.project !== undefined) {
        throw new CliError(
          'INVALID_ARGUMENT',
          '--all-projects と --project は同時に指定できません',
        );
      }
      const stage = cmd.stage !== undefined ? requireStage(cmd.stage) : undefined;
      const issue = cmd.issue !== undefined ? parseLinkRefFormat(cmd.issue, 'issue') : undefined;
      const pr = cmd.pr !== undefined ? parseLinkRefFormat(cmd.pr, 'pr') : undefined;

      let projectId: number | undefined;
      if (!cmd.allProjects) {
        const project = await resolveProject(opened.projects.list(), cmd.project, ctx.env, ctx.cwd);
        projectId = project.id;
      }

      const tasks = opened.cliTasks
        .list({
          projectId,
          stage,
          issue,
          pr,
          includeDone: cmd.includeDone,
        })
        .map(toTaskDetail);
      return { tasks };
    }
    case 'task-show': {
      const task = requireTaskForRead(opened, cmd.id, cmd.project);
      return { task: toTaskDetail(task) };
    }
    case 'task-create': {
      if (cmd.memo !== undefined && cmd.memoStdin) {
        throw new CliError('INVALID_ARGUMENT', '--memo と --memo-stdin は同時に指定できません');
      }
      const title = parseTitle(cmd.title);
      if (title === null) {
        throw new CliError(
          'INVALID_ARGUMENT',
          'タイトルは前後の空白を除いて 1〜200 文字で指定してください',
        );
      }
      const stage: Stage = cmd.stage !== undefined ? requireStage(cmd.stage) : 'backlog';
      const memo = cmd.memoStdin ? ctx.stdin : (cmd.memo ?? '');
      if (memo.length > MAX_MEMO_LENGTH) {
        throw new CliError(
          'INVALID_ARGUMENT',
          `メモは ${MAX_MEMO_LENGTH} 文字以内で指定してください`,
        );
      }
      const rawIssue = cmd.issue !== undefined ? parseLinkRefFormat(cmd.issue, 'issue') : null;
      const rawPr = cmd.pr !== undefined ? parseLinkRefFormat(cmd.pr, 'pr') : null;

      const project = await resolveProject(opened.projects.list(), cmd.project, ctx.env, ctx.cwd);
      const issue = rawIssue !== null ? matchProjectRepo(rawIssue, project) : null;
      const pr = rawPr !== null ? matchProjectRepo(rawPr, project) : null;

      const created = opened.cliTasks.createWithOptions({
        projectId: project.id,
        title,
        stage,
        memo,
        issue,
        pr,
      });
      if (!created.ok) {
        throw new CliError('CONFLICT', created.reason);
      }

      const req: ReloadRequest = {
        kind: 'reload',
        projectIds: [project.id],
      };
      if (stage === 'ready') {
        req.suppressReady = [{ projectId: project.id, op: { kind: 'create', id: created.id } }];
      }
      if (issue !== null) {
        req.suppressLinkTaskIds = [{ projectId: project.id, taskId: created.id }];
      }
      if (issue !== null || pr !== null) {
        req.refreshProjectIds = [project.id];
      }
      const notified = await notifyApp(ctx, req);
      return { task: mustGetTaskDetail(opened.cliTasks, created.id), notified };
    }
    case 'task-rename': {
      const title = parseTitle(cmd.title);
      if (title === null) {
        throw new CliError(
          'INVALID_ARGUMENT',
          'タイトルは前後の空白を除いて 1〜200 文字で指定してください',
        );
      }
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      opened.tasks.rename(task.projectId, task.id, title);
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-stage': {
      const stage = requireStage(cmd.stage);
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      opened.tasks.setStage(task.projectId, task.id, stage);
      const req: ReloadRequest = {
        kind: 'reload',
        projectIds: [task.projectId],
      };
      if (stage === 'ready') {
        req.suppressReady = [
          { projectId: task.projectId, op: { kind: 'setStage', id: task.id, stage: 'ready' } },
        ];
      }
      const notified = await notifyApp(ctx, req);
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-memo': {
      const hasText = cmd.text !== undefined;
      const sourceCount = Number(hasText) + Number(cmd.stdin) + Number(cmd.clear);
      if (sourceCount !== 1) {
        throw new CliError(
          'INVALID_ARGUMENT',
          '<text>・--stdin・--clear のいずれか 1 つを指定してください',
        );
      }
      if (cmd.clear && cmd.append) {
        throw new CliError('INVALID_ARGUMENT', '--clear と --append は同時に指定できません');
      }
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      let nextMemo: string;
      if (cmd.clear) {
        nextMemo = '';
      } else {
        const input = cmd.stdin ? ctx.stdin : (cmd.text ?? '');
        if (cmd.append) {
          nextMemo = task.memo === '' ? input : `${task.memo}\n${input}`;
        } else {
          nextMemo = input;
        }
      }
      if (nextMemo.length > MAX_MEMO_LENGTH) {
        throw new CliError(
          'INVALID_ARGUMENT',
          `メモは ${MAX_MEMO_LENGTH} 文字以内で指定してください`,
        );
      }
      opened.tasks.setMemo(task.projectId, task.id, nextMemo);
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-link-issue': {
      const rawRef = parseLinkRefFormat(cmd.ref, 'issue');
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      const project = opened.projects.get(task.projectId);
      if (project === null) {
        throw new CliError('NOT_FOUND', `プロジェクト #${task.projectId} が見つかりません`);
      }
      const ref = matchProjectRepo(rawRef, project);
      const res = cmd.replace
        ? opened.cliTasks.replaceLink(task.projectId, task.id, 'issue', ref)
        : opened.tasks.linkIssue(task.projectId, task.id, ref);
      if (!res.ok) {
        throw new CliError('CONFLICT', res.reason);
      }
      const notified = await notifyApp(ctx, {
        kind: 'reload',
        projectIds: [task.projectId],
        refreshProjectIds: [task.projectId],
        suppressLinkTaskIds: [{ projectId: task.projectId, taskId: task.id }],
      });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-unlink-issue': {
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      opened.tasks.linkIssue(task.projectId, task.id, null);
      const notified = await notifyApp(ctx, {
        kind: 'reload',
        projectIds: [task.projectId],
        refreshProjectIds: [task.projectId],
      });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-link-pr': {
      const rawRef = parseLinkRefFormat(cmd.ref, 'pr');
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      const project = opened.projects.get(task.projectId);
      if (project === null) {
        throw new CliError('NOT_FOUND', `プロジェクト #${task.projectId} が見つかりません`);
      }
      const ref = matchProjectRepo(rawRef, project);
      const res = cmd.replace
        ? opened.cliTasks.replaceLink(task.projectId, task.id, 'pr', ref)
        : opened.tasks.linkPr(task.projectId, task.id, ref);
      if (!res.ok) {
        throw new CliError('CONFLICT', res.reason);
      }
      const notified = await notifyApp(ctx, {
        kind: 'reload',
        projectIds: [task.projectId],
        refreshProjectIds: [task.projectId],
      });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-unlink-pr': {
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      opened.tasks.linkPr(task.projectId, task.id, null);
      const notified = await notifyApp(ctx, {
        kind: 'reload',
        projectIds: [task.projectId],
        refreshProjectIds: [task.projectId],
      });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-add-dependency': {
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      if (cmd.dependsOnId === task.id) {
        throw new CliError('INVALID_ARGUMENT', '自分自身は登録できません');
      }
      if (opened.cliTasks.getById(cmd.dependsOnId) === null) {
        throw new CliError('NOT_FOUND', `タスク #${cmd.dependsOnId} が見つかりません`);
      }
      const res = opened.tasks.addDependency(task.projectId, task.id, cmd.dependsOnId);
      if (!res.ok) {
        throw new CliError('CONFLICT', res.reason);
      }
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-remove-dependency': {
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      const res = opened.tasks.removeDependency(task.projectId, task.id, cmd.dependsOnId);
      if (!res.ok) {
        throw new CliError('DB_ERROR', res.reason);
      }
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
    case 'task-complete': {
      const task = requireOpenTask(opened, cmd.id, cmd.project);
      opened.tasks.complete(task.projectId, task.id);
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { task: mustGetTaskDetail(opened.cliTasks, task.id), notified };
    }
  }
}

async function executeTaskUrlCommand(
  ctx: ExecContext,
  opened: OpenedDb,
  cmd: TaskUrlCommand,
): Promise<CliSuccessData> {
  switch (cmd.kind) {
    case 'task-url-list': {
      const task = requireTaskForRead(opened, cmd.taskId, cmd.project);
      return { taskId: task.id, urls: task.urls };
    }
    case 'task-url-add': {
      const checkedUrl = parseTaskUrl(cmd.url);
      if (!checkedUrl.ok) {
        throw new CliError('INVALID_ARGUMENT', checkedUrl.reason);
      }
      const checkedLabel = parseTaskUrlLabel(cmd.label ?? '');
      if (!checkedLabel.ok) {
        throw new CliError('INVALID_ARGUMENT', checkedLabel.reason);
      }
      const task = requireOpenTask(opened, cmd.taskId, cmd.project);
      const res = opened.cliTasks.addUrl(
        task.projectId,
        task.id,
        checkedUrl.url,
        checkedLabel.label,
      );
      if (!res.ok) {
        throw new CliError('CONFLICT', res.reason);
      }
      const updated = mustGetTaskDetail(opened.cliTasks, task.id);
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { taskId: task.id, url: res.url, urls: updated.urls, notified };
    }
    case 'task-url-update': {
      if (cmd.url === undefined && cmd.label === undefined) {
        throw new CliError(
          'INVALID_ARGUMENT',
          '--url または --label の少なくとも一方を指定してください',
        );
      }
      let nextUrl: string | undefined;
      if (cmd.url !== undefined) {
        const checkedUrl = parseTaskUrl(cmd.url);
        if (!checkedUrl.ok) throw new CliError('INVALID_ARGUMENT', checkedUrl.reason);
        nextUrl = checkedUrl.url;
      }
      let nextLabel: string | undefined;
      if (cmd.label !== undefined) {
        const checkedLabel = parseTaskUrlLabel(cmd.label);
        if (!checkedLabel.ok) throw new CliError('INVALID_ARGUMENT', checkedLabel.reason);
        nextLabel = checkedLabel.label;
      }
      const task = requireOpenTask(opened, cmd.taskId, cmd.project);
      const existing = task.urls.find((u) => u.id === cmd.urlId);
      if (existing === undefined) {
        throw new CliError(
          'NOT_FOUND',
          `タスク #${task.id} に関連リンク #${cmd.urlId} が見つかりません`,
        );
      }
      const finalUrl = nextUrl ?? existing.url;
      const finalLabel = nextLabel ?? existing.label;
      const res = opened.tasks.updateUrl(task.projectId, task.id, cmd.urlId, finalUrl, finalLabel);
      if (!res.ok) {
        throw new CliError('NOT_FOUND', res.reason);
      }
      const updated = mustGetTaskDetail(opened.cliTasks, task.id);
      const updatedUrl = updated.urls.find((u) => u.id === cmd.urlId) ?? {
        id: cmd.urlId,
        url: finalUrl,
        label: finalLabel,
      };
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { taskId: task.id, url: updatedUrl, urls: updated.urls, notified };
    }
    case 'task-url-remove': {
      const task = requireOpenTask(opened, cmd.taskId, cmd.project);
      const res = opened.tasks.removeUrl(task.projectId, task.id, cmd.urlId);
      if (!res.ok) {
        throw new CliError('DB_ERROR', res.reason);
      }
      const updated = mustGetTaskDetail(opened.cliTasks, task.id);
      const notified = await notifyApp(ctx, { kind: 'reload', projectIds: [task.projectId] });
      return { taskId: task.id, removedUrlId: cmd.urlId, urls: updated.urls, notified };
    }
  }
}

async function executeWithDb(ctx: ExecContext, cmd: DbCommand): Promise<CliSuccessData> {
  const opened = openCheckedDb(ctx.dataDir);
  try {
    switch (cmd.kind) {
      case 'project-list':
      case 'project-show':
      case 'project-create':
      case 'project-rename':
      case 'project-add-repo':
      case 'project-remove-repo':
      case 'project-delete':
        return await executeProjectCommand(ctx, opened, cmd);
      case 'task-list':
      case 'task-show':
      case 'task-create':
      case 'task-rename':
      case 'task-stage':
      case 'task-memo':
      case 'task-link-issue':
      case 'task-unlink-issue':
      case 'task-link-pr':
      case 'task-unlink-pr':
      case 'task-add-dependency':
      case 'task-remove-dependency':
      case 'task-complete':
        return await executeTaskCommand(ctx, opened, cmd);
      case 'task-url-list':
      case 'task-url-add':
      case 'task-url-update':
      case 'task-url-remove':
        return await executeTaskUrlCommand(ctx, opened, cmd);
    }
  } finally {
    opened.db.close();
  }
}

export async function runCli(options: CliRunOptions): Promise<CliRunResult> {
  const env: NodeJS.ProcessEnv =
    options.env !== undefined ? { ...options.env } : { ...process.env };
  const cwd = options.cwd ?? process.cwd();
  const stdin = options.stdin ?? '';
  let format = detectOutputFormat(options.argv, env);

  try {
    const parsed = parseCliArgs(options.argv, env);
    format = parsed.global.format;

    if (parsed.command.kind === 'help') {
      return { exitCode: 0, stdout: formatHelp(parsed.command.topic), stderr: '' };
    }
    if (parsed.command.kind === 'version') {
      return { exitCode: 0, stdout: `${pkg.version}\n`, stderr: '' };
    }

    const ctx: ExecContext = {
      dataDir: resolveDataDir(parsed.global.dataDir, env, cwd),
      env,
      cwd,
      stdin,
      global: parsed.global,
    };

    let data: CliSuccessData;
    if (parsed.command.kind === 'status') {
      data = await executeStatus(ctx);
    } else if (parsed.command.kind === 'reload') {
      data = await executeReload(ctx, parsed.command);
    } else {
      data = await executeWithDb(ctx, parsed.command);
    }

    return {
      exitCode: 0,
      stdout: formatSuccess(format, data),
      stderr: '',
    };
  } catch (err) {
    const cliErr =
      err instanceof CliError
        ? err
        : new CliError('DB_ERROR', err instanceof Error ? err.message : String(err));
    return {
      exitCode: cliErr.exitCode,
      stdout: '',
      stderr: formatError(format, cliErr),
    };
  }
}
