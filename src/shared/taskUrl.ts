import { isAllowedExternalUrl } from './parse';

/** 1 タスクあたりの関連リンクの最大件数 */
export const MAX_TASK_URLS = 5;

/** 関連リンク URL の最大文字数 */
export const MAX_TASK_URL_LENGTH = 2000;

/** 関連リンクのラベルの最大文字数 */
export const MAX_TASK_URL_LABEL_LENGTH = 100;

export type ValidatedTaskUrl = { ok: true; url: string } | { ok: false; reason: string };
export type ValidatedTaskUrlLabel = { ok: true; label: string } | { ok: false; reason: string };

/**
 * 関連リンクの URL を検証する。
 * 前後の空白を除いたうえで、new URL で解釈でき、プロトコルが https: で、2,000 文字以内なら ok。
 */
export function parseTaskUrl(input: string): ValidatedTaskUrl {
  const url = input.trim();
  if (url === '') {
    return { ok: false, reason: 'URL を入力してください' };
  }
  if (url.length > MAX_TASK_URL_LENGTH) {
    return { ok: false, reason: `URL は ${MAX_TASK_URL_LENGTH} 文字以内で入力してください` };
  }
  if (!isAllowedExternalUrl(url)) {
    return { ok: false, reason: 'URL は https:// 形式で入力してください' };
  }
  return { ok: true, url };
}

/**
 * 関連リンクのラベルを検証する。
 * 任意。前後の空白を除いて 0〜100 文字（コードポイント数）なら ok。空なら空文字で返す。
 */
export function parseTaskUrlLabel(input: string): ValidatedTaskUrlLabel {
  const label = input.trim();
  if (Array.from(label).length > MAX_TASK_URL_LABEL_LENGTH) {
    return {
      ok: false,
      reason: `ラベルは ${MAX_TASK_URL_LABEL_LENGTH} 文字以内で入力してください`,
    };
  }
  return { ok: true, label };
}
