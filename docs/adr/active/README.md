# 有効な ADR の索引

このプロジェクトの今の仕様。運用は `docs/adr/README.md`。

| ID | タイトル | 出典 |
|---|---|---|
| [ADR-0002](0002-task-link-count.md) | 1 タスクに紐づけられる Issue・PR はそれぞれ 0〜1 件で、DB の一意制約で守る | docs/local-tasks「紐づけられる数と範囲」（Q2・Q5・R1・R2・R3）、docs/db-review「リンク用のテーブル」（論点 6） |
| [ADR-0003](0003-open-task-per-link.md) | 1 つの Issue / PR に紐づけられる未完了のタスクは 1 件までで、アプリ側で数えて守る | docs/local-tasks「紐づけられる数と範囲」（Q2・Q5・R1・R2・R3）、docs/db-review「リンク用のテーブル」（論点 6）・「リポジトリ名の大文字小文字」（論点 3） |
| [ADR-0004](0004-link-scope-project-repos.md) | タスクに紐づけられるのはそのプロジェクトのリポジトリの Issue / PR だけで、Issue と PR は別々のリポジトリでもよい | docs/local-tasks「紐づけられる数と範囲」（Q2・Q5・R1・R2・R3）、docs/projects「要件」「現状（実装の前提）」 |
| [ADR-0007](0007-stage-conflict-warning.md) | 保存済みのステージが計算ステージと違う間は「矛盾」として警告する | docs/local-tasks「ステージ」（Q3・R3・R5）、docs/backlog-and-block D5 |
| [ADR-0008](0008-unknown-state-no-move.md) | 紐づけた Issue / PR の状態が分からない間は、そのタスクのステージを自動で動かさない | docs/local-tasks「ステージ」（Q3・R3・R5）、docs/tasks-only-board D8、docs/release-wait-stage D8、docs/backlog-and-block D8 |
| [ADR-0010](0010-closed-pr-display.md) | 紐づけた PR が merged / closed になっても、タスクのカードに表示し続ける | docs/local-tasks「閉じた PR の表示」（Q6） |
| [ADR-0013](0013-projects-managed-in-app.md) | プロジェクトはアプリ内の画面で作成・編集し、SQLite に保存する | docs/projects「プロジェクトの管理（アプリ内で管理）」、docs/cli D1 |
| [ADR-0014](0014-config-repos-initial-import.md) | config.json の `repos` は DB にプロジェクトが無いときだけ取り込み、読み込みに失敗している間はプロジェクトの作成・変更・削除を拒否する | docs/projects「config.json の扱い（U1 / U2）」（U1・U2・U18-4・U29）、docs/projects「既存データの移行」、docs/adr-db-tests D5、docs/tasks-only-board D4 |
| [ADR-0016](0016-project-name-rules.md) | プロジェクト名は前後の空白を除いて 1〜50 文字で、重複を許さず、大文字小文字を区別する | docs/projects「プロジェクト名（U9）」（U9・U24） |
| [ADR-0017](0017-repo-belongs-to-one-project.md) | 1 つのリポジトリは 1 つのプロジェクトにしか入れられない | docs/projects「リポジトリの所属（1 repo は 1 project）」 |
| [ADR-0018](0018-repo-add-checks-gh-visibility.md) | リポジトリを追加するとき、gh で見えるかを 1 回確認し、見えなければ拒否する | docs/projects「リポジトリの追加・削除」 |
| [ADR-0019](0019-repo-removal-blocked-by-open-tasks.md) | 未完了タスクが紐づいているリポジトリは、プロジェクトから外せない | docs/projects「リポジトリの追加・削除」 |
| [ADR-0020](0020-project-deletion-archives-data.md) | プロジェクトの削除は、未完了タスクが無いときだけ確認のうえで行い、データはアーカイブして名前とリポジトリを解放する | docs/projects「プロジェクトの削除」（U16・U25・U16 追加確認） |
| [ADR-0021](0021-create-screen-when-no-projects.md) | プロジェクトが 0 件のときはウィンドウに作成画面だけを出し、作成画面は全体のエラーを出して、開き直しの対象に含めない | docs/projects「プロジェクトの作成画面と設定（U3 / U4）」（U3・U4・U21・U26） |
| [ADR-0022](0022-project-settings-panel.md) | プロジェクトの設定変更は各ウィンドウ上部の「プロジェクト設定」パネルで行い、ウィンドウのタイトルはプロジェクト名にする | docs/projects「プロジェクトの作成画面と設定（U3 / U4）」（U3・U4） |
| [ADR-0023](0023-tray-ready-count-is-total.md) | メニューバーの「着手 N」は全プロジェクトの「着手前」にあってブロック中でないタスクのカードの合計にする | docs/projects「メニューバーと通知」、docs/local-tasks「メニューバーと通知」（R4）、docs/tasks-only-board D7、docs/backlog-and-block D6・D11、docs/task-block D4 |
| [ADR-0025](0025-tray-menu-and-click.md) | メニューバーの右クリックメニューにプロジェクト一覧と「新しいプロジェクト…」を出し、左クリックとショートカットは最後に開いたウィンドウを出す | docs/projects「メニューバーと通知」（U4・U18） |
| [ADR-0026](0026-project-windows.md) | ウィンドウは 1 プロジェクトにつき 1 枚で、起動時と自動更新後は前回表示していたウィンドウを開き直す | docs/projects「ウィンドウ」（U5・U8・U15・U18・U19）、「変更履歴」（U15） |
| [ADR-0027](0027-fetch-all-projects.md) | ポーリングは全プロジェクトを取得し、「今すぐ更新」はウィンドウのボタンなら 1 プロジェクト、メニューバーなら全プロジェクトを取得する | docs/projects「GitHub からの取得」（U6） |
| [ADR-0028](0028-error-display-scope.md) | 各ウィンドウには自分のプロジェクトのエラーだけを出し、全体の致命的エラーは全ウィンドウに出す | docs/projects「エラーの表示先」（U7） |
| [ADR-0031](0031-app-menu.md) | ウィンドウを開いている間だけ Dock にアイコンと「naniyaru」のアプリメニューを出す | docs/projects「アプリメニュー」（U11・U17・U27） |
| [ADR-0032](0032-repo-input-format.md) | リポジトリの入力は GitHub の URL と `owner/name` の両方を受け付ける | docs/projects「リポジトリの入力形式」（U13） |
| [ADR-0034](0034-startup-stage-check.md) | 起動時にコードのステージ一覧と `stages` テーブルを突き合わせ、ずれていたらエラーダイアログを出して終了する | docs/db-review「ステージのマスタテーブル」、docs/release-wait-stage D9 |
| [ADR-0035](0035-foreign-keys-everywhere.md) | テーブル間の参照にはすべて外部キーを張り、DB を開くたびに `foreign_keys` を ON にする | docs/db-review「外部キー」 |
| [ADR-0036](0036-task-project-id-required.md) | `tasks.project_id` は必須（NOT NULL）にする | docs/db-review「タスクの所属」、docs/tasks-only-board D10 |
| [ADR-0037](0037-split-link-tables.md) | タスクのリンクは、GitHub のリンクと表示するだけのリンクを別のテーブルで持つ | docs/db-review「リンク用のテーブル」、docs/tasks-only-board D2・D3・D10 |
| [ADR-0038](0038-repo-name-case-insensitive-in-db.md) | DB でもリポジトリ名は大文字小文字を区別しない | docs/db-review「リポジトリ名の大文字小文字」 |
| [ADR-0039](0039-versioned-migrations.md) | DB の移行は版ごとに段を足す形にする | docs/db-review「移行」、docs/db-review「レビューで挙がった論点」（論点 2）、docs/tasks-only-board D10 |
| [ADR-0042](0042-migration-failure-dialog.md) | 移行が失敗したら、エラーダイアログを出してアプリを終了する | docs/db-review「移行が失敗したときの見せ方」（U12）、docs/tasks-only-board D10 |
| [ADR-0043](0043-board-shows-tasks-only.md) | ボードにはタスクのカードだけを並べ、Issue を紐づけたタスクのカードにその Issue の情報を載せる | docs/local-tasks「ボード上の表示」（Q1）、docs/tasks-only-board D1・D2・D6、docs/tasks-only-board「基本方針」「スコープ」、docs/backlog-and-block D8 |
| [ADR-0044](0044-memo-belongs-to-task-only.md) | メモはタスクだけが持ち、Issue のメモは持たない | docs/local-tasks「メモ」（Q8）、「完了」（Q4・R6）、docs/tasks-only-board D3 |
| [ADR-0045](0045-ready-notification.md) | 「着手可能になりました」通知はプロジェクトごとに出し、自分の操作で着手可能になったときは通知しない | docs/projects「メニューバーと通知」（U18・U28）、docs/local-tasks「メニューバーと通知」（R4）、docs/tasks-only-board D9、docs/backlog-and-block D4・D6、docs/task-block D4・D12、docs/task-block「「着手 N」と通知」 |
| [ADR-0047](0047-db-recreated-without-old-migrations.md) | DB は今のスキーマを版 1 として作り直し、それより前の DB からの移行は持たない | docs/tasks-only-board D4・D10、docs/tasks-only-board「基本方針」 |
| [ADR-0048](0048-task-fields.md) | タスクの項目はタイトル・Issue・PR・メモ・関連リンク・依存関係だけで、本文・担当者・ゴールは持たない | docs/local-tasks「タスクの項目」（Q7）、docs/task-links「要件」（R1・R2・R3・R4）、docs/task-links「関連リンクの編集」、docs/task-block「機能要件」（R1） |
| [ADR-0049](0049-related-link-limit.md) | 1 タスクの関連リンクは 5 件までで、画面と保存の両方で守る | docs/task-links D1・D8、docs/task-links「テストが依存するコードの契約」 |
| [ADR-0050](0050-related-link-url-rules.md) | 関連リンクの URL は https: だけを受け付け、GitHub の URL や同じ URL の重複も表示するだけのリンクとして受け付ける | docs/task-links D3・D5・D9 |
| [ADR-0051](0051-related-link-label.md) | 関連リンクのラベルは任意で、空ならカードにホスト名を出す | docs/task-links D2・D10・D13 |
| [ADR-0052](0052-related-link-missing-target.md) | そのタスクに無い関連リンクの編集は失敗にし、削除は何も消さずに成功として扱う | docs/task-links D11 |
| [ADR-0053](0053-task-editor-modal.md) | タスクの編集と操作はカードの「編集」で開く編集ビュー（モーダル）で行い、カードは表示だけにする | docs/task-links D4・D6・D7・D18・D20、docs/task-links「関連リンクの編集」、docs/drag-stage D2・D3、docs/task-block「機能要件」（R6） |
| [ADR-0054](0054-task-editor-escape.md) | 編集ビューの Esc は、入力欄の外ではモーダルを閉じ、入力欄の中ではモーダルを閉じない | docs/task-links D12、docs/task-block D13 |
| [ADR-0055](0055-task-editor-close-and-disappear.md) | 編集ビューを閉じたときは関連リンクの入力を捨て、編集中のタスクがボードから消えたらモーダルを閉じてトーストを出す | docs/task-links D14・D15・D16・D17・D19、docs/task-block D13 |
| [ADR-0056](0056-agent-cli-local-db.md) | CLI はローカル SQLite DB を直接読み書きし、GitHub の状態取得は gh に任せ、AI エージェント向けの構造化出力とプロジェクト自動解決を持つ | docs/cli D1・D2・D4・D7・D9、docs/task-block D5 |
| [ADR-0057](0057-cli-app-reload-ipc.md) | CLI の書き込みは Unix ドメインソケットで起動中のアプリへ自動通知し、明示的な reload コマンドも用意する | docs/cli D3・D6 |
| [ADR-0058](0058-cli-bundled-in-app.md) | CLI は .app にバンドルとラッパーを同梱し、ELECTRON_RUN_AS_NODE=1 で .app 内の Electron バイナリから実行する | docs/cli D5 |
| [ADR-0059](0059-cli-project-delete-yes-flag.md) | CLI のプロジェクト削除は誤操作防止のため --yes フラグを必須にし、タスク完了はフラグなしで実行する | docs/cli D8 |
| [ADR-0060](0060-drag-card-to-change-stage.md) | ボードのカードを別の列にドラッグ&ドロップすると、そのタスクのステージを変える | docs/drag-stage D1・D3・D4・D5・D6・D7・D8・D9・D10・D11・D12、docs/drag-stage「スコープ」「ドラッグの開始」「ドロップ」「ドラッグ中の表示」 |
| [ADR-0061](0061-task-dependencies-table.md) | タスク間の依存関係は同一プロジェクト内に限定し、task_dependencies と archived_task_dependencies で持つ | docs/task-deps D2・D3・D4・D5・D6・D7、docs/task-block D2 |
| [ADR-0062](0062-config-global-settings-and-defaults.md) | config.json の他の項目は全プロジェクト共通で、ファイルが無ければ既定値（ポーリング 900 秒）で動き、不正ならエラーにする | docs/projects「config.json の扱い（U1 / U2）」（U1・U2・U22）、docs/default-poll-interval D1・D2（design.md の決定事項） |
| [ADR-0063](0063-cli-skill-bundled-in-app.md) | AI エージェント向けの naniyaru CLI スキルを .app に同梱し、薄い実務ガイドとして提供する | docs/cli-skill D1・D2・D3（design.md の決定事項） |
| [ADR-0064](0064-import-github-issues-as-tasks.md) | 任意のタイミングでプロジェクトのリポジトリの open Issue を一括インポートしてタスクを作成できる | docs/import-issues D1・D2・D3・D4・D5・D6・D7・D8・D9（design.md の決定事項）、docs/backlog-and-block D4・D8（design.md の決定事項） |
| [ADR-0067](0067-manual-completion.md) | タスクは手動で「完了」にしたときだけ完了し、リリースは検知せずカードの文言で完了を促す | docs/local-tasks「完了」（Q4・R6）、docs/release-wait-stage D3（design.md の決定事項） |
| [ADR-0068](0068-stages-master-table.md) | ステージの値は `stages` マスタテーブルで持ち、`tasks` から外部キーで参照する | docs/db-review「ステージのマスタテーブル」、docs/release-wait-stage D1（design.md の決定事項）、docs/release-wait-stage「DB」 |
| [ADR-0069](0069-manual-stage-and-auto-overwrite.md) | タスクのステージは「バックログ」から「リリース待ち」までの 5 列から手動で選べ、計算ステージが変わったときだけ自動で上書きする | docs/local-tasks「ステージ」（Q3・R3・R5）、docs/release-wait-stage D1・D2・D4・D5・D7、docs/backlog-and-block D2・D3・D5（design.md の決定事項） |
| [ADR-0070](0070-computed-stage-rules.md) | 計算ステージは PR・作業中ラベル・Issue の状態だけで決め、GitHub のブロッカーは使わない | docs/local-tasks「ステージ」（Q3・R3・R5）、docs/release-wait-stage D1・D5・D7、docs/backlog-and-block D8（design.md の決定事項）、docs/backlog-and-block「計算ステージ」、docs/task-block D4（design.md の決定事項） |
| [ADR-0071](0071-tray-alert-on-fetch-failure.md) | メニューバーの「着手 !」は、gh での取得の失敗と config.json の読み込みの失敗で出し、警告では出さない | docs/projects「エラーの表示先」（U7・U14・U20・U23）、「変更履歴」（U14）、docs/tasks-only-board D8、docs/tasks-only-board「基本方針」、docs/backlog-and-block D8（design.md の決定事項） |
| [ADR-0072](0072-block-is-task-dependency.md) | ブロックは naniyaru のタスク間の依存関係だけで表し、GitHub の blocked by は取得も表示もしない | docs/backlog-and-block D1・D8・D9（design.md の決定事項）、docs/task-block D1（design.md の決定事項） |
| [ADR-0073](0073-new-task-starts-in-backlog.md) | 新しいタスクは「バックログ」で作り、インポートで進んでいるものだけ計算ステージの列に入れる | docs/backlog-and-block D4（design.md の決定事項）、docs/backlog-and-block「新しいタスク」 |
| [ADR-0074](0074-blocked-until-release-wait-or-done.md) | 待っている相手に「リリース待ち」でも完了でもないタスクが 1 件でもあれば、そのタスクをブロック中とする | docs/task-block D2（design.md の決定事項）、docs/task-block「ブロックの判定」 |
| [ADR-0075](0075-dependency-registration-rules.md) | 依存関係は未完了のタスクに何件でも登録でき、自分自身・別プロジェクト・登録済み・循環になる相手は拒否する | docs/task-block D11（design.md の決定事項）、docs/task-block「機能要件」（R1・R2）・「非機能要件」（N1）・「登録・解除」 |
| [ADR-0076](0076-blocked-card-appearance.md) | ブロック中のカードは背景と文字をグレーにして「ブロック中」のバッジを出し、操作と並び順は変えない | docs/task-block D3・D9・D14（design.md の決定事項）、docs/task-block「カード」 |
| [ADR-0077](0077-dependency-editor.md) | 編集ビューの「依存関係」の欄では、待っている相手を一覧で出し、セレクトボックスから選んで追加する | docs/task-block D8・D10（design.md の決定事項）、docs/task-block「編集ビュー」 |
| [ADR-0078](0078-cli-task-dependencies.md) | CLI は `task add-dependency` / `task remove-dependency` で依存関係を付け外しし、出力に `blocked` と `dependencies` を出す | docs/task-block D5・D7・D15（design.md の決定事項）、docs/task-block「CLI」 |
