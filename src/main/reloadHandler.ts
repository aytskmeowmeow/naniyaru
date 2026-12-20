import type { ReadyNoticeOp } from '../shared/taskOps';
import type { ReloadRequest } from './reloadServer';

export interface ReloadHandlerDeps {
  listProjects(): readonly { id: number; name: string }[];
  knownProjectIds(): readonly number[];
  ensureRuntime(projectId: number): void;
  removeProject(projectId: number): void;
  syncProjectName(projectId: number, name: string): void;
  rebuildMenusAndTray(): void;
  suppressReadyNotice(projectId: number, op: ReadyNoticeOp): void;
  suppressLinkNotice(projectId: number, taskId: number): void;
  publishProject(projectId: number): void;
  requestRefresh(projectId: number): void;
}

function dedupeIds(ids: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * CLI からのリロード要求をアプリ側のランタイム・ウィンドウ・メニュー・通知抑止・再取得へ反映する。
 *
 * 手順:
 * 1. 新設プロジェクトに ensureRuntime、削除済みプロジェクトに removeProject
 * 2. 現存する全プロジェクトに syncProjectName、および常に rebuildMenusAndTray
 * 3. 現存プロジェクトに対して suppressReadyNotice / suppressLinkNotice を適用
 * 4. projectIds 省略時は現存する全プロジェクト、指定時は現存するもののみに publishProject
 * 5. refreshAll が true なら現存する全プロジェクト、それ以外は refreshProjectIds のうち現存するもののみに requestRefresh
 */
export function applyReload(req: ReloadRequest, deps: ReloadHandlerDeps): void {
  const current = deps.listProjects();
  const currentIds = new Set<number>(current.map((p) => p.id));
  const knownIds = new Set<number>(deps.knownProjectIds());

  // 1. プロジェクト増減の反映
  for (const p of current) {
    if (!knownIds.has(p.id)) deps.ensureRuntime(p.id);
  }
  for (const id of knownIds) {
    if (!currentIds.has(id)) deps.removeProject(id);
  }

  // 2. プロジェクト名の同期とメニュー・トレイ再構築
  for (const p of current) {
    deps.syncProjectName(p.id, p.name);
  }
  deps.rebuildMenusAndTray();

  // 3. 通知抑止（ADR-0045）の反映
  for (const item of req.suppressReady ?? []) {
    if (currentIds.has(item.projectId)) {
      deps.suppressReadyNotice(item.projectId, item.op);
    }
  }
  for (const item of req.suppressLinkTaskIds ?? []) {
    if (currentIds.has(item.projectId)) {
      deps.suppressLinkNotice(item.projectId, item.taskId);
    }
  }

  // 4. ボード再構成と配信
  const publishTargets =
    req.projectIds === undefined
      ? current.map((p) => p.id)
      : dedupeIds(req.projectIds).filter((id) => currentIds.has(id));
  for (const id of publishTargets) {
    deps.publishProject(id);
  }

  // 5. GitHub からの再取得
  const refreshTargets =
    req.refreshAll === true
      ? current.map((p) => p.id)
      : dedupeIds(req.refreshProjectIds ?? []).filter((id) => currentIds.has(id));
  for (const id of refreshTargets) {
    deps.requestRefresh(id);
  }
}
