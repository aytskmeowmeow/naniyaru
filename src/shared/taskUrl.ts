/** 1 タスクあたりの関連リンクの上限（ADR-0049） */
export const MAX_TASK_URLS = 5;
/** URL の上限（前後の空白を除いた後の文字数。ADR-0050） */
export const MAX_TASK_URL_LENGTH = 2000;
/** ラベルの上限（前後の空白を除いた後の文字数。ADR-0051） */
export const MAX_TASK_URL_LABEL_LENGTH = 100;

export const TASK_URL_INVALID_REASON = 'https:// で始まる URL を入力してください';
export const TASK_URL_TOO_LONG_REASON = `URL は ${MAX_TASK_URL_LENGTH.toLocaleString('en-US')} 文字までです`;
export const TASK_URL_LABEL_TOO_LONG_REASON = `ラベルは ${MAX_TASK_URL_LABEL_LENGTH} 文字までです`;
export const TASK_URL_LIMIT_REASON = `関連リンクは ${MAX_TASK_URLS} 件までです`;

export type TaskUrlInputResult =
  { ok: true; url: string; label: string } | { ok: false; field: 'url' | 'label'; reason: string };

export type ValidatedTaskUrl = { ok: true; url: string } | { ok: false; reason: string };
export type ValidatedTaskUrlLabel = { ok: true; label: string } | { ok: false; reason: string };

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * 関連リンクの URL を検証する。
 * 前後の空白を除いたうえで、new URL で解釈でき、プロトコルが https: で、2,000 文字以内なら ok。
 */
export function parseTaskUrl(input: string): ValidatedTaskUrl {
  const trimmedUrl = input.trim();
  if (!isHttpsUrl(trimmedUrl)) {
    return { ok: false, reason: TASK_URL_INVALID_REASON };
  }
  if (trimmedUrl.length > MAX_TASK_URL_LENGTH) {
    return { ok: false, reason: TASK_URL_TOO_LONG_REASON };
  }
  return { ok: true, url: trimmedUrl };
}

/**
 * 関連リンクのラベルを検証する。
 * 任意。前後の空白を除いて 0〜100 文字なら ok。空なら空文字で返す。
 */
export function parseTaskUrlLabel(input: string): ValidatedTaskUrlLabel {
  const trimmedLabel = input.trim();
  if (trimmedLabel.length > MAX_TASK_URL_LABEL_LENGTH) {
    return { ok: false, reason: TASK_URL_LABEL_TOO_LONG_REASON };
  }
  return { ok: true, label: trimmedLabel };
}

/**
 * 関連リンクの入力の判定。保存するのは前後の空白を除いただけの文字列（正規化はしない）。
 * URL とラベルの両方が不正なら URL を先に返す
 */
export function parseTaskUrlInput(url: string, label: string): TaskUrlInputResult {
  const urlResult = parseTaskUrl(url);
  if (!urlResult.ok) {
    return { ok: false, field: 'url', reason: urlResult.reason };
  }
  const labelResult = parseTaskUrlLabel(label);
  if (!labelResult.ok) {
    return { ok: false, field: 'label', reason: labelResult.reason };
  }
  return { ok: true, url: urlResult.url, label: labelResult.label };
}

/** カードに出す文字。ラベルが空でなければラベル、空なら URL のホスト名（ポートなし・小文字） */
export function linkDisplayText(url: string, label: string): string {
  if (label !== '') return label;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
