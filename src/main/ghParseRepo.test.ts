import { describe, expect, it } from 'vitest';
import { parseRepoView, repoCheckFailureReason } from './ghParse';

describe('parseRepoView', () => {
  it('nameWithOwner を返す（gh が返す表記のまま）', () => {
    expect(parseRepoView({ nameWithOwner: 'Me/App' })).toBe('Me/App');
  });

  it('nameWithOwner が無い・不正・オブジェクトでなければ null', () => {
    expect(parseRepoView({})).toBeNull();
    expect(parseRepoView({ nameWithOwner: 'bad' })).toBeNull();
    expect(parseRepoView({ nameWithOwner: 1 })).toBeNull();
    expect(parseRepoView(null)).toBeNull();
    expect(parseRepoView([])).toBeNull();
  });
});

describe('repoCheckFailureReason', () => {
  it('未インストール・未認証は gh のメッセージをそのまま返す', () => {
    expect(repoCheckFailureReason('me/app', 'not-installed', 'gh がありません')).toBe(
      'gh がありません',
    );
    expect(repoCheckFailureReason('me/app', 'not-authenticated', '未認証です')).toBe('未認証です');
  });

  it('ネットワークは専用の文言', () => {
    expect(repoCheckFailureReason('me/app', 'network', 'GitHub に接続できません: dial tcp')).toBe(
      '確認できませんでした（ネットワーク）',
    );
  });

  it('存在しないリポジトリの "Could not resolve to a Repository" はネットワーク扱いにしない', () => {
    expect(
      repoCheckFailureReason(
        'me/app',
        'network',
        "GitHub に接続できません（ネットワークを確認してください）: GraphQL: Could not resolve to a Repository with the name 'me/app'.",
      ),
    ).toBe('me/app が見つかりません（gh で見えません）');
  });

  it('それ以外は見つかりません', () => {
    expect(repoCheckFailureReason('me/app', 'other', 'HTTP 404')).toBe(
      'me/app が見つかりません（gh で見えません）',
    );
  });
});
