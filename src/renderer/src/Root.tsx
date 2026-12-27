import { useEffect, useState, type JSX } from 'react';
import type { WindowContext } from '../../shared/types';
import { App } from './App';
import { CreateProject } from './CreateProject';

/** ウィンドウの文脈（作成画面かボードか）で画面を出し分ける */
export function Root(): JSX.Element | null {
  const [context, setContext] = useState<WindowContext | null>(null);

  useEffect(() => {
    void window.naniyaru.getWindowContext().then(setContext);
    return window.naniyaru.onWindowContext(setContext);
  }, []);

  if (context === null) return null;
  if (context.kind === 'create') return <CreateProject errors={context.errors} />;
  // 付け替え後は別のプロジェクトなので、projectId が変われば作り直す
  return <App key={context.projectId} projectName={context.name} projectRepos={context.repos} />;
}
