import type { TaskUrlRecord } from '../shared/task';
import type { CliError, CliSuccessData, OutputFormat, ProjectSummary, TaskDetail } from './types';

function formatProjectLine(p: ProjectSummary): string {
  const repos = p.repos.length > 0 ? p.repos.join(', ') : '(no repos)';
  return `#${p.id}\t${p.name}\topen:${p.taskCounts.open}\tdone:${p.taskCounts.done}\t${repos}`;
}

function formatProjectDetail(p: ProjectSummary): string {
  const lines = [
    `id: ${p.id}`,
    `name: ${p.name}`,
    `repos: ${p.repos.length > 0 ? p.repos.join(', ') : '(none)'}`,
    `tasks: open=${p.taskCounts.open}, done=${p.taskCounts.done}`,
  ];
  return lines.join('\n');
}

function formatTaskLine(t: TaskDetail): string {
  const refs: string[] = [];
  if (t.issue !== null) refs.push(`issue:${t.issue.repo}#${t.issue.number}`);
  if (t.pr !== null) refs.push(`pr:${t.pr.repo}#${t.pr.number}`);
  const status = t.doneAt !== null ? 'done' : t.stage;
  const suffix = refs.length > 0 ? `\t${refs.join(' ')}` : '';
  const blocked = t.blocked ? '\tblocked' : '';
  return `#${t.id}\t[${status}]\t${t.projectName}\t${t.title}${suffix}${blocked}`;
}

function formatUrlLine(u: TaskUrlRecord): string {
  return u.label !== '' ? `#${u.id}\t${u.label}\t${u.url}` : `#${u.id}\t${u.url}`;
}

function formatTaskDetail(t: TaskDetail): string {
  const lines = [
    `id: ${t.id}`,
    `project: ${t.projectName} (#${t.projectId})`,
    `title: ${t.title}`,
    `stage: ${t.stage}`,
    `status: ${t.doneAt !== null ? `done (${t.doneAt})` : 'open'}`,
    `issue: ${t.issue !== null ? `${t.issue.repo}#${t.issue.number}` : '(none)'}`,
    `pr: ${t.pr !== null ? `${t.pr.repo}#${t.pr.number}` : '(none)'}`,
    `blocked: ${t.blocked ? 'yes' : 'no'}`,
    `dependencies: ${t.dependencies.length}`,
  ];
  for (const d of t.dependencies) {
    lines.push(`  #${d.id}\t${d.doneAt !== null ? 'done' : d.stage}\t${d.title}`);
  }
  lines.push(`urls: ${t.urls.length}`);
  for (const u of t.urls) {
    lines.push(`  ${formatUrlLine(u)}`);
  }
  if (t.memo !== '') {
    lines.push('memo:');
    lines.push(t.memo);
  }
  return lines.join('\n');
}

function formatTextData(data: CliSuccessData): string {
  if ('projects' in data) {
    if (data.projects.length === 0) return '(no projects)';
    return data.projects.map(formatProjectLine).join('\n');
  }
  if ('archivedProjectId' in data) {
    return `archived project #${data.archivedProjectId} (${data.name}), done tasks: ${data.archivedDoneTasks}`;
  }
  if ('project' in data) {
    const base = formatProjectDetail(data.project);
    if ('repo' in data) return `${base}\nrepo: ${data.repo}`;
    return base;
  }
  if ('tasks' in data) {
    if (data.tasks.length === 0) return '(no tasks)';
    return data.tasks.map(formatTaskLine).join('\n');
  }
  if ('task' in data) {
    return formatTaskDetail(data.task);
  }
  if ('taskId' in data) {
    if ('removedUrlId' in data) {
      return `task #${data.taskId}: removed url #${data.removedUrlId} (${data.urls.length} remaining)`;
    }
    if ('url' in data) {
      return `task #${data.taskId}: ${formatUrlLine(data.url)}`;
    }
    if (data.urls.length === 0) return '(no urls)';
    return data.urls.map(formatUrlLine).join('\n');
  }
  if ('reloaded' in data) {
    const target = data.projectIds === null ? 'all' : data.projectIds.join(',');
    return `reloaded (projects: ${target}, refreshed: ${String(data.refreshed)})`;
  }
  const lines = [
    `dataDir: ${data.dataDir}`,
    `dbPath: ${data.dbPath}`,
    `dbExists: ${String(data.dbExists)}`,
    `configOk: ${String(data.configOk)}`,
    ...(data.configError !== null ? [`configError: ${data.configError}`] : []),
    `appRunning: ${String(data.appRunning)}`,
    `detectedProject: ${
      data.detectedProject !== null
        ? `${data.detectedProject.name} (#${data.detectedProject.id})`
        : '(none)'
    }`,
  ];
  return lines.join('\n');
}

export function formatSuccess(format: OutputFormat, data: CliSuccessData): string {
  if (format === 'json') {
    return `${JSON.stringify({ ok: true, data })}\n`;
  }
  return `${formatTextData(data)}\n`;
}

export function formatError(format: OutputFormat, error: CliError): string {
  if (format === 'json') {
    const body: { code: string; message: string; hint?: string } = {
      code: error.code,
      message: error.message,
    };
    if (error.hint !== undefined) body.hint = error.hint;
    return `${JSON.stringify({ ok: false, error: body })}\n`;
  }
  const lines = [`Error [${error.code}]: ${error.message}`];
  if (error.hint !== undefined) lines.push(`Hint: ${error.hint}`);
  return `${lines.join('\n')}\n`;
}
