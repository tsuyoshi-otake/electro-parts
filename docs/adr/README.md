# Architecture Decision Records

| # | 題名 | 状態 |
|---|---|---|
| 0001 | [商品の同一性は `(store_id, external_product_id)`、自動名寄せをしない](0001-product-identity.md) | 採用 |
| 0002 | [共通ドメイン契約(整数の最小通貨単位、価格の状態・税・単位、Product と Offer)](0002-common-domain-contract.md) | 採用 |
| 0003 | [店舗スコープの SQLite に変化点だけを順序非依存で取り込む](0003-change-point-history-in-sqlite.md) | 採用 |
| 0004 | [不完全なクロールは取り込まない(fail-closed)](0004-fail-closed-completeness.md) | 採用 |
| 0005 | [隔離されたスナップショットでも公開は続ける](0005-quarantine-still-publishes.md) | 採用 |
| 0006 | [SQLite は git に入れず、最終化した状態を Pages に公開して次回の入力にする](0006-state-publication-on-pages.md) | 採用 |
| 0007 | [静的データ契約 v1(変化点のタプル、`datasetVersion`、メジャー版の分離)](0007-static-contract-v1.md) | 採用 |
| 0008 | [一覧ページは DOM ライブラリでなく正規表現で読み、保存済みページで検証する](0008-listing-page-regex-parser.md) | 採用 |
| 0009 | [クローラーの識別と丁寧さ](0009-polite-crawler-identification.md) | 採用 |
| 0010 | [ユーザースクリプトの stale-while-revalidate キャッシュと LRU](0010-userscript-swr-cache.md) | 採用 |
| 0011 | [Shadow DOM、`innerHTML` 禁止、CDN なし、fail-open](0011-userscript-rendering-safety.md) | 採用 |
| 0012 | [クロール対象はサイトマップから発見し、カバレッジの正解として使う](0012-sitemap-as-catalogue-authority.md) | 採用 |
| 0013 | [観測頻度は 1 か月に 1 回](0013-monthly-observation-cadence.md) | 採用 |
| 0014 | [Switch Science は HTML ではなく Shopify のカタログ JSON から読む](0014-shopify-catalog-api-over-html.md) | 採用 |
| 0015 | [Switch Science の商品同一性は Shopify の handle、商品 ID と SKU はエイリアス](0015-shopify-handle-as-identity.md) | 採用 |
| 0016 | [観測頻度は店舗ごとに宣言する(スイッチサイエンスは週 1、秋月は月 1)](0016-per-store-observation-cadence.md) | 採用 |
| 0017 | [店舗横断の対応表と価格比較承認を分離する](0017-cross-store-comparisons.md) | 採用 |
| 0018 | [保存カタログの候補探索と承認済み対応表の再生成を分離する](0018-reviewed-catalog-mapping-pipeline.md) | 採用 |
| 0019 | [Chrome 拡張はユーザースクリプトの第 2 のホスト束縛として出す](0019-chrome-extension-second-host.md) | 採用(配布方法は 0020 が置換) |
| 0020 | [審査に通る形をテストで固定し、Chrome ウェブストアに出す](0020-chrome-web-store-submission.md) | 採用 |
| 0021 | [店舗ページのテーマは閲覧ページだけに、1 つの実行体だけが掛ける](0021-page-theme-scope-and-ownership.md) | 採用 |
| 0022 | [USD の記録価格に、各ブラウザーが 1 日 1 回取得したレートで円の参考値を添える](0022-yen-reference-from-daily-exchange-rate.md) | 採用(表示の形と範囲は 0026 が更新) |
| 0023 | [Raspberry Pi Shop by KSY は公開一覧の JSON を offset で読み、ページ遷移のない商品ダイアログを追う](0023-ksy-public-list-and-in-place-product-dialog.md) | 採用 |
| 0024 | [せんごくネット通販は「電子工作部品」の分類一覧を 4000 件未満の単位で読み、事実だけを記録する](0024-sengoku-electronic-parts-category-listings.md) | 採用 |
| 0025 | [Pimoroni は基準通貨 GBP の Shopify カタログを転送なしで読み、日本向けの商品ページにも GBP の記録を出す](0025-pimoroni-gbp-base-catalogue-without-redirects.md) | 採用 |
| 0026 | [現在の記録価格を円で見出しにし、カード手数料と在庫数グラフを設定モーダルで切り替える](0026-yen-headline-card-fee-and-stock-chart-settings.md) | 採用 |
| 0027 | [スイッチサイエンスと M5Stack 公式の在庫数を商品ページから読む](0027-stock-counts-from-product-pages.md) | 採用 |
| 0028 | [グラフにポインターを重ねた位置の値を表示する](0028-chart-pointer-readout.md) | 採用 |
| 0029 | [サイトが閉じた店舗は観測を止め、公開済みの履歴だけを再生成し続ける](0029-stopped-store-observation.md) | 採用 |
| 0030 | [観測を全店舗で毎日行う](0030-daily-observation.md) | 採用 |
| 0031 | [グラフの表示期間と推定販売数](0031-chart-periods-and-estimated-sales.md) | 採用 |
| 0032 | [秋月は週 1 回だけ全一覧を読み、ほかの日は集合被覆で選んだ一覧だけを読む](0032-akizuki-cover-crawl.md) | 採用 |
| 0033 | [観測できなかった店舗は Issue で知らせ、書き込み権限は別ジョブに置く](0033-crawl-alert-issues.md) | 採用 |
| 0034 | [店舗の収集は並列のジョブで行い、取り込みと公開は 1 つのジョブで直列に行う](0034-parallel-collect-serial-import.md) | 採用 |
| 0035 | [拡張は対応表をページのスクリプトに入れず、開いた商品の分だけワーカーから読む](0035-relations-read-per-product.md) | 採用 |
| 0036 | [マルツオンラインは「明日出荷在庫品」に絞った分類一覧を読み、事実だけを記録する](0036-marutsu-stocked-category-listings.md) | 撤回（収集不能） |
| 0037 | [在庫数の未観測を保存し、店舗ごとに履歴の保持と配信版を管理する](0037-inventory-coverage-and-retention.md) | 採用 |

新しい ADR は次の番号で追加する。置き換える場合は古い ADR の状態を「置換」にして相互リンクする。
