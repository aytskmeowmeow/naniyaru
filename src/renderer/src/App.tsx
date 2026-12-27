import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type JSX } from 'react';
import { formatImportToast } from '../../shared/issueImport';
import type { BlockerView, BoardSnapshot, Card, IssueKey, Stage } from '../../shared/types';
import { STAGE_LABEL, STAGES } from '../../shared/types';
import { CardView } from './CardView';
import { ImportIssuesModal } from './ImportIssuesModal';
import { ProjectSettings } from './ProjectSettings';
import {
  dropStage,
  dropStageAtPoint,
  isOwnDrag,
  STAGE_ATTR,
  stageFromAttr,
  WINDOW_DRAG_ID,
  type DragState,
} from './dragStage';
import { editButtonSelector, shouldRestoreEditFocus } from './editFocus';
import { TaskEditor, type TaskActions } from './TaskEditor';

const EMPTY: BoardSnapshot = { cards: [], errors: [], fetchedAt: null, loading: true };
const HIGHLIGHT_MS = 2000;

export function App({
  projectName,
  projectRepos,
}: {
  projectName: string;
  projectRepos: string[];
}): JSX.Element {
  const [board, setBoard] = useState<BoardSnapshot>(EMPTY);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 新しく開いたウィンドウで、最初のボードを受け取った後にジャンプするカード
  const pendingFocus = useRef<IssueKey | null>(null);
  const [highlight, setHighlight] = useState<IssueKey | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const importOpenRef = useRef(false);
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const restoreImportFocusRef = useRef(false);
  const cardEls = useRef(new Map<IssueKey, HTMLElement>());

  // 編集ビューで開いているタスクの id（editingIdRef はボードの更新の受信側から読む用の写し）
  const [editingId, setEditingId] = useState<number | null>(null);
  const editingIdRef = useRef<number | null>(null);
  // 「完了」を押したタスクの id。main は完了の応答より先にボードの更新を送るので、
  // 完了を呼ぶ前に印を付けて、ボードから消えたときにトーストを出さないようにする（D14）
  const completingIdRef = useRef<number | null>(null);
  // タスクがボードから消えて編集ビューを閉じた。閉じるときの blur で保存しないための印（D17）
  const discardEditsRef = useRef(false);

  const openEditor = (id: number): void => {
    completingIdRef.current = null;
    discardEditsRef.current = false;
    editingIdRef.current = id;
    setEditingId(id);
  };

  const closeEditor = useCallback((): void => {
    editingIdRef.current = null;
    setEditingId(null);
  }, []);

  // 閉じた後に「編集」ボタンへフォーカスを戻すタスクの id（D20）
  const restoreFocusIdRef = useRef<number | null>(null);

  /** 編集ビュー自身の閉じる操作（閉じるボタン・Esc・背景・「完了」）。カードがあればフォーカスを戻す */
  const closeEditorRestoringFocus = useCallback((): void => {
    const id = editingIdRef.current;
    if (id === null) return;
    if (shouldRestoreEditFocus(id, completingIdRef.current)) {
      restoreFocusIdRef.current = id;
    }
    closeEditor();
  }, [closeEditor]);

  // 背後の inert が外れた後（描画の反映後）に、今のカードの「編集」ボタンを id で引いてフォーカスする
  useEffect(() => {
    const id = restoreFocusIdRef.current;
    if (id === null || editingId !== null) return;
    restoreFocusIdRef.current = null;
    const button = document.querySelector(editButtonSelector(id));
    if (button instanceof HTMLElement) button.focus();
  }, [editingId]);

  /** ボードを受け取る。編集中のタスクが消えていたら、編集ビューを閉じる（D14・D17） */
  const applyBoard = useCallback(
    (b: BoardSnapshot): void => {
      const id = editingIdRef.current;
      if (id !== null && !b.cards.some((c) => c.task.id === id)) {
        discardEditsRef.current = true;
        if (completingIdRef.current !== id) setToast('編集中のタスクがボードから無くなりました');
        closeEditor();
      }
      setBoard(b);
    },
    [closeEditor],
  );

  useEffect(() => {
    void window.naniyaru.getBoard().then(async (b) => {
      pendingFocus.current = await window.naniyaru.takePendingFocus();
      applyBoard(b);
    });
    return window.naniyaru.onBoardUpdated(applyBoard);
  }, [applyBoard]);

  const openImportModal = useCallback((): void => {
    if (projectRepos.length === 0) return;
    if (editingIdRef.current !== null) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      closeEditor();
    }
    importOpenRef.current = true;
    setImportOpen(true);
  }, [closeEditor, projectRepos.length]);

  const closeImportModal = useCallback((restoreFocus: boolean): void => {
    if (importingRef.current) return;
    restoreImportFocusRef.current = restoreFocus;
    importOpenRef.current = false;
    setImportOpen(false);
  }, []);

  useEffect(() => {
    if (!restoreImportFocusRef.current || importOpen) return;
    restoreImportFocusRef.current = false;
    importButtonRef.current?.focus();
  }, [importOpen]);

  /**
   * プロジェクト設定のパネルを開く（開く経路はすべてここを通す）。編集ビューを開いていたら、
   * 「閉じる」ボタンと同じく先に閉じる。入力欄のフォーカスを外して、タイトル・メモを保存させる（D19）
   */
  const openSettings = useCallback((): void => {
    if (importingRef.current) return;
    if (importOpenRef.current) {
      restoreImportFocusRef.current = false;
      importOpenRef.current = false;
      setImportOpen(false);
    }
    if (editingIdRef.current !== null) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      closeEditor();
    }
    setSettingsOpen(true);
  }, [closeEditor]);

  useEffect(() => window.naniyaru.onOpenSettings(openSettings), [openSettings]);

  // ドラッグ中の状態。判定は同期で読める ref、見た目（半透明・強調）は state。
  // 半透明の反映は dragstart の同期処理では行わず、次のフレームに遅らせる（ドラッグ画像のため）
  const dragRef = useRef<DragState | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [overStage, setOverStage] = useState<Stage | null>(null);

  const clearDrag = useCallback((): void => {
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    dragRef.current = null;
    setDraggingId(null);
    setOverStage(null);
  }, []);

  const onCardDragStart = useCallback((card: Card): void => {
    const drag: DragState = { taskId: card.task.id, fromStage: card.stage };
    dragRef.current = drag;
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = null;
      if (dragRef.current === drag) setDraggingId(drag.taskId);
    });
  }, []);

  // dragend が届かないことがあるため、ボタンが押されていない mousemove でも state を消す
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      if (e.buttons === 0 && dragRef.current !== null) clearDrag();
    };
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, [clearDrag]);

  const onColumnDragOver = (e: DragEvent<HTMLElement>, stage: Stage): void => {
    // このウィンドウで始めたドラッグでなければ落とせない。残っていた掴んだ状態は消す（D7）
    if (!isOwnDrag(e.dataTransfer.types, WINDOW_DRAG_ID)) {
      if (dragRef.current !== null) clearDrag();
      return;
    }
    if (dropStage(dragRef.current, stage) === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOverStage(stage);
  };

  const onColumnDragLeave = (e: DragEvent<HTMLElement>, stage: Stage): void => {
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    setOverStage((prev) => (prev === stage ? null : prev));
  };

  const onColumnDrop = (e: DragEvent<HTMLElement>, stage: Stage): void => {
    const drag = dragRef.current;
    if (drag === null) return;
    e.preventDefault();
    // 離した位置の列が、drop を受けた列と同じかを確かめる（直前に通った列で発火することがある）
    const pointStage = stageFromAttr(
      document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest(`[${STAGE_ATTR}]`)
        ?.getAttribute(STAGE_ATTR) ?? null,
    );
    const target = dropStageAtPoint(drag, stage, pointStage);
    clearDrag();
    if (target === null) return;
    // 失敗しても何も表示しない（D6）。成功時はボードの更新に任せる
    window.naniyaru.setTaskStage(drag.taskId, target).catch(() => undefined);
  };

  const jumpTo = useCallback((key: IssueKey): boolean => {
    const el = cardEls.current.get(key);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    setHighlight(key);
    return true;
  }, []);

  useEffect(() => window.naniyaru.onFocusCard((key) => void jumpTo(key)), [jumpTo]);

  // 保留中のジャンプ先は、カードが描画された回で試す。読み込みが終わっても無ければ諦める
  useEffect(() => {
    const key = pendingFocus.current;
    if (key === null) return;
    if (jumpTo(key) || !board.loading) pendingFocus.current = null;
  }, [board, jumpTo]);

  useEffect(() => {
    if (!highlight) return;
    const t = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => clearTimeout(t);
  }, [highlight]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  const onJump = useCallback(
    (target: BlockerView): void => {
      if (jumpTo(target.key)) return;
      setToast(
        target.place === 'closed'
          ? `${target.key} は完了済みです`
          : `${target.key} はこのプロジェクトのボードにありません`,
      );
    },
    [jumpTo],
  );

  const registerRef = useCallback((key: IssueKey, el: HTMLElement | null): void => {
    if (el) cardEls.current.set(key, el);
    else cardEls.current.delete(key);
  }, []);

  const actions = useMemo<TaskActions>(
    () => ({
      rename: (id, title) => window.naniyaru.renameTask(id, title),
      setStage: (id, stage) => window.naniyaru.setTaskStage(id, stage),
      linkIssue: (id, text) => window.naniyaru.linkTaskIssue(id, text),
      linkPr: (id, text) => window.naniyaru.linkTaskPr(id, text),
      setMemo: (id, memo) => window.naniyaru.setTaskMemo(id, memo),
      addUrl: (id, url, label) => window.naniyaru.addTaskUrl(id, url, label),
      updateUrl: (id, urlId, url, label) => window.naniyaru.updateTaskUrl(id, urlId, url, label),
      removeUrl: (id, urlId) => window.naniyaru.removeTaskUrl(id, urlId),
      complete: async (id) => {
        completingIdRef.current = id;
        try {
          await window.naniyaru.completeTask(id);
        } catch (err) {
          completingIdRef.current = null;
          throw err;
        }
      },
    }),
    [],
  );

  const editingCard =
    editingId === null ? null : (board.cards.find((c) => c.task.id === editingId) ?? null);
  const modalOpen = editingCard !== null || importOpen;

  const createTask = (): void => {
    const title = newTitle.trim();
    setCreating(false);
    setNewTitle('');
    if (title === '') return;
    window.naniyaru.createTask(title).catch(() => setToast('タスクを作成できませんでした'));
  };

  const fetchedAt = board.fetchedAt ? new Date(board.fetchedAt).toLocaleTimeString() : '—';

  return (
    <div className="app">
      <header className="topbar" inert={modalOpen}>
        <h1>{projectName}</h1>
        <span className="muted">最終更新 {fetchedAt}</span>
        {creating ? (
          <input
            className="task-input task-new"
            autoFocus
            value={newTitle}
            maxLength={200}
            placeholder="タスクのタイトル（Enter で作成、Esc で取り消し）"
            onChange={(e) => setNewTitle(e.target.value)}
            onBlur={() => {
              setCreating(false);
              setNewTitle('');
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') createTask();
              if (e.key === 'Escape') {
                setCreating(false);
                setNewTitle('');
              }
            }}
          />
        ) : (
          <button type="button" className="refresh" onClick={() => setCreating(true)}>
            ＋ タスク
          </button>
        )}
        <button
          ref={importButtonRef}
          type="button"
          className="refresh"
          disabled={projectRepos.length === 0}
          title={
            projectRepos.length === 0
              ? 'プロジェクトにリポジトリを追加するとインポートできます'
              : undefined
          }
          onClick={openImportModal}
        >
          Issue をインポート
        </button>
        <button
          type="button"
          className="refresh"
          disabled={board.loading}
          onClick={() => void window.naniyaru.refresh()}
        >
          {board.loading ? '更新中…' : '今すぐ更新'}
        </button>
        <button
          type="button"
          className="refresh"
          onClick={() => (settingsOpen ? setSettingsOpen(false) : openSettings())}
        >
          プロジェクト設定
        </button>
      </header>

      {settingsOpen && (
        <div inert={modalOpen}>
          <ProjectSettings onClose={() => setSettingsOpen(false)} />
        </div>
      )}

      {board.errors.length > 0 && (
        <div className="errors" role="alert" inert={modalOpen}>
          {board.errors.map((e, i) => (
            <div key={i} className="error">
              {e.repo && <strong>{e.repo}: </strong>}
              {e.message}
            </div>
          ))}
        </div>
      )}

      <main className="board" inert={modalOpen}>
        {STAGES.map((stage) => {
          const cards = board.cards.filter((c) => c.stage === stage);
          return (
            <section
              key={stage}
              data-stage={stage}
              className={`column column-${stage} ${overStage === stage ? 'column-drop-over' : ''}`}
              onDragEnter={(e) => onColumnDragOver(e, stage)}
              onDragOver={(e) => onColumnDragOver(e, stage)}
              onDragLeave={(e) => onColumnDragLeave(e, stage)}
              onDrop={(e) => onColumnDrop(e, stage)}
            >
              <h2>
                {STAGE_LABEL[stage]} <span className="count">{cards.length}</span>
              </h2>
              <div className="cards">
                {cards.map((card) => (
                  <CardView
                    key={card.key}
                    card={card}
                    memo={card.task.memo}
                    highlighted={
                      highlight !== null &&
                      (highlight === card.key || card.aliasKeys.includes(highlight))
                    }
                    onJump={onJump}
                    dragging={draggingId === card.task.id}
                    onDragStart={onCardDragStart}
                    onDragEnd={clearDrag}
                    onEdit={() => openEditor(card.task.id)}
                    registerRef={registerRef}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </main>

      {editingCard && (
        <TaskEditor
          key={editingCard.task.id}
          card={editingCard}
          isDiscarded={() => discardEditsRef.current}
          actions={actions}
          onClose={closeEditorRestoringFocus}
          onToast={setToast}
        />
      )}

      {importOpen && (
        <ImportIssuesModal
          repos={projectRepos}
          importing={importing}
          onStart={() => {
            importingRef.current = true;
            setImporting(true);
          }}
          onFinish={() => {
            importingRef.current = false;
            setImporting(false);
          }}
          onSuccess={(createdCount, skippedCount) => {
            closeImportModal(true);
            setToast(formatImportToast(createdCount, skippedCount));
          }}
          onClose={() => closeImportModal(true)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
