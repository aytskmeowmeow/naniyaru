#!/usr/bin/env bash
# release-pr.yml から使う、リリース用 PR の操作
#
#   release-pr.sh find
#     開いているリリース用 PR（同じリポジトリの RELEASE_BRANCH → main）の番号を出す。無ければ何も出さない
#   release-pr.sh sync <version> <create|edit-only>
#     リリース用 PR のタイトルと本文を <version> に合わせる。PR が無いとき、create なら作り、edit-only なら何もしない
#
# 環境変数: GH_TOKEN・GH_REPO・RELEASE_BRANCH・RUNNER_TEMP
set -euo pipefail

find_pr() {
  # fork から同じ名前のブランチで出された PR を拾わないよう、同じリポジトリの PR だけを見る
  gh pr list --head "${RELEASE_BRANCH}" --base main --state open \
    --json number,isCrossRepository \
    --jq 'map(select(.isCrossRepository | not)) | .[0].number // empty'
}

sync_pr() {
  local version="$1" mode="$2"
  local number body title
  number="$(find_pr)"
  if [ -z "${number}" ] && [ "${mode}" != "create" ]; then
    echo "開いているリリース用 PR が無いので、何もしない"
    return 0
  fi

  body="${RUNNER_TEMP}/release-pr-body.md"
  {
    echo "この PR をマージすると、v${version} のタグと Release が自動で作られます。"
    echo "minor / major に上げるときは、このブランチの上でバージョンを上げて push してください（手順は CONTRIBUTING.md の「リリースの手順」）。"
    echo
    gh api -X POST "repos/${GH_REPO}/releases/generate-notes" \
      -f tag_name="v${version}" \
      -f target_commitish=main \
      --jq .body
  } > "${body}"
  title="bump version to ${version}"

  if [ -n "${number}" ]; then
    gh pr edit "${number}" --title "${title}" --body-file "${body}"
  else
    gh pr create --base main --head "${RELEASE_BRANCH}" --title "${title}" --body-file "${body}"
  fi
}

case "${1:-}" in
  find) find_pr ;;
  sync) sync_pr "$2" "$3" ;;
  *)
    echo "usage: release-pr.sh find | sync <version> <create|edit-only>" >&2
    exit 2
    ;;
esac
