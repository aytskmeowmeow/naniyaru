import { describe, expect, it } from 'vitest';
import { STAGES } from '../../shared/types';
import { dragMime, dropStage, dropStageAtPoint, isOwnDrag, stageFromAttr } from './dragStage';

// ADR-0060
describe('dropStage', () => {
  it('掴んでいないときはどの列にも落とせない', () => {
    for (const stage of STAGES) {
      expect(dropStage(null, stage)).toBeNull();
    }
  });

  it('元の列には落とせない', () => {
    for (const stage of STAGES) {
      expect(dropStage({ taskId: 1, fromStage: stage }, stage)).toBeNull();
    }
  });

  it('別の列にはその列のステージを返す', () => {
    for (const from of STAGES) {
      for (const to of STAGES) {
        if (from === to) continue;
        expect(dropStage({ taskId: 1, fromStage: from }, to)).toBe(to);
      }
    }
  });
});

// ADR-0060
describe('dropStageAtPoint', () => {
  const drag = { taskId: 1, fromStage: 'waiting' } as const;

  it('離した位置の列と drop を受けた列が同じなら、その列のステージを返す', () => {
    expect(dropStageAtPoint(drag, 'ready', 'ready')).toBe('ready');
  });

  it('離した位置の列が drop を受けた列と違えば保存しない', () => {
    expect(dropStageAtPoint(drag, 'ready', 'waiting')).toBeNull();
    expect(dropStageAtPoint(drag, 'ready', 'inProgress')).toBeNull();
  });

  it('離した位置に列が無ければ保存しない', () => {
    expect(dropStageAtPoint(drag, 'ready', null)).toBeNull();
  });

  it('元の列・掴んでいないときは保存しない', () => {
    expect(dropStageAtPoint(drag, 'waiting', 'waiting')).toBeNull();
    expect(dropStageAtPoint(null, 'ready', 'ready')).toBeNull();
  });
});

// ADR-0060
describe('isOwnDrag', () => {
  it('このウィンドウの MIME 型があれば true', () => {
    expect(isOwnDrag(['Files', dragMime('abc-1')], 'abc-1')).toBe(true);
  });

  it('別のウィンドウの MIME 型・MIME 型なしは false', () => {
    expect(isOwnDrag([dragMime('abc-2')], 'abc-1')).toBe(false);
    expect(isOwnDrag(['text/plain'], 'abc-1')).toBe(false);
    expect(isOwnDrag([], 'abc-1')).toBe(false);
  });

  it('識別子の大文字小文字は区別しない（types は小文字になるため）', () => {
    expect(isOwnDrag(['application/x-naniyaru-task-abc-1'], 'ABC-1')).toBe(true);
  });
});

describe('stageFromAttr', () => {
  it('ステージの値はそのまま返す', () => {
    for (const stage of STAGES) {
      expect(stageFromAttr(stage)).toBe(stage);
    }
  });

  it('null・ステージでない値は null', () => {
    expect(stageFromAttr(null)).toBeNull();
    expect(stageFromAttr('')).toBeNull();
    expect(stageFromAttr('done')).toBeNull();
  });
});
