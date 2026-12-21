import { describe, expect, it } from 'vitest';
import type { ReadyNoticeOp } from '../shared/taskOps';
import { applyReload, type ReloadHandlerDeps } from './reloadHandler';
import type { ReloadRequest } from './reloadServer';

describe('applyReload', () => {
  it('手順 1〜5 を仕様どおりの順序と対象で実行する', () => {
    const log: string[] = [];
    const deps: ReloadHandlerDeps = {
      listProjects: (): readonly { id: number; name: string }[] => [
        { id: 1, name: 'alpha-renamed' },
        { id: 3, name: 'gamma' },
      ],
      knownProjectIds: (): readonly number[] => [1, 2],
      ensureRuntime: (id: number): void => {
        log.push(`ensureRuntime:${id}`);
      },
      removeProject: (id: number): void => {
        log.push(`removeProject:${id}`);
      },
      syncProjectName: (id: number, name: string): void => {
        log.push(`syncProjectName:${id}:${name}`);
      },
      rebuildMenusAndTray: (): void => {
        log.push('rebuildMenusAndTray');
      },
      suppressReadyNotice: (id: number, op: ReadyNoticeOp): void => {
        const target = op.kind === 'import' ? op.ids.join(',') : String(op.id);
        log.push(`suppressReady:${id}:${op.kind}:${target}`);
      },
      suppressLinkNotice: (id: number, taskId: number): void => {
        log.push(`suppressLink:${id}:${taskId}`);
      },
      publishProject: (id: number): void => {
        log.push(`publish:${id}`);
      },
      requestRefresh: (id: number): void => {
        log.push(`refresh:${id}`);
      },
    };

    const req: ReloadRequest = {
      kind: 'reload',
      projectIds: [1, 2, 3, 1],
      refreshProjectIds: [2, 3],
      suppressReady: [
        { projectId: 1, op: { kind: 'create', id: 10 } },
        { projectId: 2, op: { kind: 'create', id: 20 } },
      ],
      suppressLinkTaskIds: [
        { projectId: 3, taskId: 30 },
        { projectId: 99, taskId: 99 },
      ],
    };

    applyReload(req, deps);

    expect(log).toEqual([
      'ensureRuntime:3',
      'removeProject:2',
      'syncProjectName:1:alpha-renamed',
      'syncProjectName:3:gamma',
      'rebuildMenusAndTray',
      'suppressReady:1:create:10',
      'suppressLink:3:30',
      'publish:1',
      'publish:3',
      'refresh:3',
    ]);
  });

  it('projectIds 省略時は全現存プロジェクトを publish し、refreshAll: true なら全現存プロジェクトを refresh する', () => {
    const published: number[] = [];
    const refreshed: number[] = [];
    const deps: ReloadHandlerDeps = {
      listProjects: (): readonly { id: number; name: string }[] => [
        { id: 1, name: 'a' },
        { id: 2, name: 'b' },
      ],
      knownProjectIds: (): readonly number[] => [1, 2],
      ensureRuntime: (): void => undefined,
      removeProject: (): void => undefined,
      syncProjectName: (): void => undefined,
      rebuildMenusAndTray: (): void => undefined,
      suppressReadyNotice: (): void => undefined,
      suppressLinkNotice: (): void => undefined,
      publishProject: (id: number): void => {
        published.push(id);
      },
      requestRefresh: (id: number): void => {
        refreshed.push(id);
      },
    };

    applyReload({ kind: 'reload', refreshAll: true }, deps);
    expect(published).toEqual([1, 2]);
    expect(refreshed).toEqual([1, 2]);
  });
});
