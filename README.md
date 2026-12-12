# Electronics Price History (electro-parts)

電子部品通販サイトの商品ページに、**観測した価格・在庫表示・掲載状況の履歴**を表示するプロジェクトです。

マルツオンラインへの追加対応は、通常の取得がHTTP403で拒否されたため取り消しました。経緯と撤回方針は [ADR-0036](docs/adr/0036-marutsu-stocked-category-listings.md) に記録しています。

- クローラーが定期的に(現在はKSYを除く5店舗が毎日、KSYは観測停止 → [ADR-0016](docs/adr/0016-per-store-observation-cadence.md)、[ADR-0029](docs/adr/0029-stopped-store-observation.md))対象サイトのカタログを巡回して生スナップショットを保存し、
- 6店舗で共有する SQLite に**変化点だけ**を取り込み、
- 静的 JSON(契約 v1)として GitHub Pages に公開し、
- **Electronics Price History** が商品ページにパネルを差し込みます。Tampermonkey ユーザースクリプトと Chrome 拡張の 2 つの形があり、中身は同じバンドルです([ADR-0019](docs/adr/0019-chrome-extension-second-host.md))。

**インストール**: Chrome は [Chrome ウェブストア](https://chromewebstore.google.com/detail/electronics-price-history/jklcjijjlombfgmagcbmfkjglomaiipj) から入れるのがいちばん簡単です(ストア経由で自動更新)。Tampermonkey の場合は [ユーザースクリプト](https://tsuyoshi-otake.github.io/electro-parts/electronics-price-history.user.js) を開きます。詳しくは [Chrome 拡張のインストール](#chrome-拡張のインストール) と [ユーザースクリプトのインストール](#ユーザースクリプトのインストール)。

対象は **秋月電子通商**(`akizuki`、一覧HTML)、**スイッチサイエンス**(`switch-science`、Shopifyカタログ)、**M5Stack公式ショップ**(`m5stack`、Shopifyカタログ)、**Raspberry Pi Shop by KSY**(`ksy`、公開一覧のJSON。サイト閉鎖のため2026-11-04に観測を止め、2026-11-02までの記録だけを公開、[ADR-0029](docs/adr/0029-stopped-store-observation.md))、**せんごくネット通販**(`sengoku`、「電子工作部品」の分類一覧HTML)、**Pimoroni**(`pimoroni`、英国、Shopifyカタログ)の6店舗です。M5Stackの収集・USD・バリエーションの扱いは [対応仕様](docs/roadmap/m5stack-support.md)、KSYの収集範囲と商品ダイアログの扱いは [ADR-0023](docs/adr/0023-ksy-public-list-and-in-place-product-dialog.md)、せんごくの収集範囲と記録しないものは [ADR-0024](docs/adr/0024-sengoku-electronic-parts-category-listings.md)、PimoroniのGBPと地域別の転送の扱いは [ADR-0025](docs/adr/0025-pimoroni-gbp-base-catalogue-without-redirects.md) を参照してください。aitendoは未実装です。

> データについて: 表示される値はこのプロジェクトが観測した時点の店頭表示の記録で、店舗の公式データではありません。KSYを除く5店舗は毎日1回の観測設定で、観測間の変化は記録されません。KSYは2026-11-02の観測が最後です。M5StackはUSD、PimoroniはGBPのまま記録・表示し、税・送料・関税込みの支払額を表しません。現在の記録価格に添える円換算は、1日1回取得した為替レートによる参考値です。詳しくは [データの注意点](#データの注意点) を読んでください。

## 目次

- [ユーザースクリプトのインストール](#ユーザースクリプトのインストール)
- [Chrome 拡張のインストール](#chrome-拡張のインストール)
- [アーキテクチャ](#アーキテクチャ)
- [静的データ契約 v1](#静的データ契約-v1)
- [ローカルでの実行](#ローカルでの実行)
- [GitHub Actions と公開](#github-actions-と公開)
- [テスト](#テスト)
- [性能予算と実測](#性能予算と実測)
- [データの注意点](#データの注意点)
- [プライバシーとセキュリティ](#プライバシーとセキュリティ)
- [新しい店舗を追加するには](#新しい店舗を追加するには)
- [設計判断(ADR)](#設計判断adr)

## ユーザースクリプトのインストール

1. ブラウザに [Tampermonkey](https://www.tampermonkey.net/) を入れる。
2. 公開サイトの `https://tsuyoshi-otake.github.io/electro-parts/electronics-price-history.user.js` を開き、インストールする。更新は `@updateURL` 経由で自動配信されます。
3. 対応店舗の商品ページを開くと「Electronics Price History」パネルが出ます。
4. パネル見出し横の「ライト」「ダーク」で、履歴パネルと店舗ページ全体の表示モードを切り替えられます。初回はライトです。選択後は再読み込みや対応店舗の移動後も設定を保持します。商品写真は反転しません。テーマを適用するのはトップ・カテゴリ・検索・商品などの閲覧ページだけで、カート・購入手続き・会員ページは店舗本来の配色のままです。ダークが適用されているのにパネルを表示していないページ（商品ページ以外、商品番号を読めない商品ページ、パネルの挿入位置が見つからない商品ページ）では、左下の「ライトに戻す」で店舗本来の配色へ戻せます。拡張機能とユーザースクリプトを両方入れた場合は、先に起動した一方だけがそのページを担当します。同じ並びの「設定」ボタンで開く表示設定では、円換算の参考値にカードの海外事務手数料を加えるか(初期は加えない)と、在庫数グラフと推定販売数の表示(初期は表示)を切り替えられます([ADR-0026](docs/adr/0026-yen-headline-card-fee-and-stock-chart-settings.md))。
   - 秋月電子通商 `https://akizukidenshi.com/catalog/g/g<通販コード>/` → 購入エリアの下。
   - スイッチサイエンス `https://www.switch-science.com/products/<handle>`(`/collections/<コレクション>/products/<handle>` も同じ商品として扱います)→ 右の列の「カートに追加」の下、商品説明の上。
   - M5Stack公式ショップ `https://shop.m5stack.com/products/<handle>` → 左の列の商品画像の下、商品説明の上(画面幅 1024px 未満では購入欄の下)。
   - Pimoroni `https://shop.pimoroni.com/products/<handle>` と、日本から開いたときの `https://shop.pimoroni.com/en-jp/products/<handle>` → 左の列の商品画像の下、商品説明の上(画面幅 1024px 未満では購入欄の下)。ページが円を表示していても、パネルは記録したGBPの価格を出します。

パネルの内容:

- 現在の記録価格、前回の記録価格からの変化(差額と %)、観測期間内の最低〜最高
- 直近 30 / 90 / 365 日の最低・最高
- 最新の在庫表示(店舗表示の在庫数を含む)
- 段階(ステップ)チャート。掲載が途切れた期間は線を切り、価格幅がある場合は帯で示します
- 0.7.9 から、Chrome 拡張は店舗間の対応表をページのスクリプトに入れず、開いた商品の分だけ読みます。表示は変わりません。保存済みページでの実測で、タブごとの JS ヒープが 7.6 MB → 1.9 MB、ページでのスクリプト実行が 14 ms → 0.8 ms になりました([ADR-0035](docs/adr/0035-relations-read-per-product.md))
- 0.7.8 から、グラフの上の「1ヶ月・3ヶ月・半年・1年・2年・3年・全期間」で、価格グラフと在庫数グラフの表示期間を切り替えられます(1ヶ月は直近30日で、統計欄と同じ数え方。記録より長い期間は記録の全体を表示。初期は全期間)。在庫数を記録している店舗では、選んだ期間の在庫数の減少分の合計を「推定販売数」として在庫数グラフの下に出します。入荷や返品・在庫数の修正は区別できないので目安です([ADR-0031](docs/adr/0031-chart-periods-and-estimated-sales.md))
- 0.7.7 から観測は全店舗で毎日1回になり、注意書きは「おおむね1日に1回」と表示します。スイッチサイエンスの在庫数は商品ページを4組に分けて読むため、1商品の更新は約4日に1回です([ADR-0030](docs/adr/0030-daily-observation.md))
- 0.7.16 から、価格と在庫数のグラフは同じ横軸を使います。ポインターを重ねるかタップすると、両方に同じ日時のガイドが出ます。Tabでグラフに移り、左右キーで変更点、Home・Endで最初と最後の点を選べます。Escでガイドを閉じます。値はその時点までの記録から読み、線の切れ目は「記録なし」、観測の前後は「観測期間外」と表示します。店舗をすべて外したら「すべて表示」で戻せます([ADR-0028](docs/adr/0028-chart-pointer-readout.md))
- 在庫数を記録している商品(秋月電子通商・KSY、0.7.5 からスイッチサイエンス・M5Stack公式ショップ)では、記録した在庫数の推移を価格グラフの下に描きます。店舗の上限表示(スイッチサイエンスの「100+」)は「100+」と表示します。店舗の切り替えボタンで価格と一緒に隠れ、設定で非表示にできます。実在庫の保証ではありません。スイッチサイエンスとM5Stackの数は商品ページから読みます([ADR-0027](docs/adr/0027-stock-counts-from-product-pages.md))
- 変更点の一覧表(折りたたみ)、データの注意点、観測期間・データ版・取得時刻
- 対応表のある商品では、他店の同一商品・類似商品・要確認候補を分けて表示。販売条件まで確認済みの同一商品だけを共通グラフに重ね、記録価格差を表示します。その他は参考記録価格と商品リンクに留めます。類似商品は、閲覧中の商品との違いが同じものを1枚のカードにまとめ、店舗ごとに並べます。

0.7.11 の対応表は6店舗間の7,475組です。同一商品は照合済み5,716組、類似商品は照合済み1,581組、要確認は170組です。秋月電子通商の型番欄にメーカー名なしの数字だけの製品番号(例: 3954)が入っている行を全店舗の保存カタログで調べ、Adafruit・Pololu・Kitronik の番号として商品名から確認できる行に確認済みの別名を付け、新しい61組(同一商品59・要確認2)をすべて判定し、同じ基準で既存の要確認1組を同一商品に判定し直しました。数字が偶然一致するだけの20組と、新しい候補を生まない行には別名を付けていません。照合範囲はこの3メーカーだけで、素の番号を書く他のメーカーは調べていません。商品名の一致は保存した商品名だけで判断し、どの店舗のページも開いていません。範囲と手順は [照合範囲](docs/roadmap/three-store-mapping.md#0711-秋月の素のメーカー番号2026-11-10判定) と [ADR-0018](docs/adr/0018-reviewed-catalog-mapping-pipeline.md#0711-秋月の素のメーカー番号) を参照してください。

0.7.10 の対応表は6店舗間の7,414組です(Pimoroni を加えました)。同一商品は照合済み5,656組、類似商品は照合済み1,581組、要確認は169組で、0.6.8 より同一商品が1,694組、類似商品が69組、要確認が20組増えています。Pimoroni の2026-11-09の保存カタログ(2,854商品・3,789バリエーション)を探索し、Pimoroni を含む候補1,718組(同一商品1,694、要確認20、却下4)をすべて判定しました。Pimoroni の2,854商品のうち1,829商品には候補がありません。これは保存したカタログに共有するコードがなかったという意味で、他店で売っていないことを示しません。秋月の行が素のAdafruit・Pololuの番号を持つ組はつないでいません。Pimoroni は GBP・税区分不明なので、価格比較を承認した組はありません。他店の商品ページには Pimoroni の行が円の参考値と記録価格で出て、Pimoroni のページには他店の行が出ますが、差額と「最安」の印は付きません。範囲と手順は [照合範囲](docs/roadmap/three-store-mapping.md#0710-pimoroniの追加2026-11-10判定) と [ADR-0018](docs/adr/0018-reviewed-catalog-mapping-pipeline.md#0710-pimoroniの追加) を参照してください。

0.6.8 の対応表は5店舗間の5,631組です。同一商品は保存カタログ照合済み3,962組・未確定候補2組、類似商品は照合済み1,512組・候補6組、要確認は149組。0.6.8 で、0.6.7 に同一商品の可能性として保留した49組を確認しました。商品情報から違いを示せる6組（金メッキの `P-416-5` と `P-416`、オムロン `D2F-01` と `D2F-01-D`、M5Camera と魚眼版）は類似商品にし、残る43組は末尾の記号の意味やランク・色が分からないため、不足する情報を書いた要確認にしました。0.6.7 で、片方の型番がそのまま語幹になる組（`U035` と `U035-B` 等）を、商品名に共通の語がなくても類似商品の候補として提案し、提案478組をすべて確認しました。版・構成違いを新しい79の製品群にまとめ、既存の10製品群に31行を加えて類似商品を472組増やしました。別製品32組と、同一商品の可能性がある49組（`MP-121M` と `MP-121M-1`、トランジスターのランク違い等）は類似商品にせず、0.6.8 で確認しました。0.6.6 で同一商品の可能性として保留した13組は、同一商品3組・要確認9組・類似商品1組に分けました。名前の語だけを共有する組と、多くの商品が共有する語幹（10行超）や兄弟の型番（`MK-617-5` と `MK-617-6` 等）だけでつながる組は、まだ比べていません。0.6.6 で、両側に型番がある商品どうしのうち、商品名の型番らしい語と型番の語幹（`U078-M12` と `U078-USB` の `U078` 等）を両方共有する組を類似商品の候補として提案し、提案234組をすべて確認しました。版・構成違いの41系列（UnitV2、CoreS3、M5Paper、G2R-1-Eのコイル電圧違い等）を製品群にして類似商品を190組増やし、別製品33組と、同一商品の可能性がある13組は類似商品にせず記録しています。0.6.5 で、型番欄に有効な型番がない商品も、商品名の型番らしい語（`NJM555D`、`T-50-10` 等）から他店の商品と組にして提案し、提案107組（同一商品28組・類似商品18組・要確認24組・対象外37組）をすべて確認しました。名前の提案は候補そのものではなく、確認した探索キー（alias）を通して候補にし、組ごとに判定しています。0.6.4 で、型番の後ろの注記（`TC74HC138AP(F)`、`/NOPB` 等）・`/` で並べた型番・スイッチサイエンスのメーカー接頭辞（`SFE-`、`DFROBOT-` 等）・せんごくの再販表記（`SSCI-012164/1216`、M5STACK等の表示の `【N】`）からも探索キーを作り、新しい型番一致候補245組（同一商品208組・要確認15組・除外22組）をすべて確認しました。0.6.3 で、せんごくの `【…】` 付き型番・`SEEED-` 付きSKU・秋月の `SKU(旧部品番号)` 形式のSeeed SKU・Raspberry Piの製造記号付き型番から探索キーを導出し、型番欄に公式コードのない26商品に確認済みのaliasを付け、2026-10-31取得分で増えた商品（秋月25・スイッチサイエンス60・公式10・せんごく19）を補完しました。新しい型番一致候補250組（同一商品230組・要確認15組・除外5組）をすべて確認し、製品群からの類似商品を全店舗の組に広げています。0.6.1 でせんごくネット通販の「電子工作部品」19,706商品（2026-10-30）を加え、せんごくを含む型番一致候補2,348組（同一商品2,281組・要確認18組・除外49組）をすべて確認しました。0.5.1 で Raspberry Pi Shop by KSY の公開一覧776商品（2026-10-29）を加え、KSYを含む型番一致候補324組（同一商品320組・要確認4組）をすべて確認しました。以下は0.4.9までの3店舗分です。秋月8,677商品（2026-09-06）、スイッチサイエンス10,343商品（2026-08-02）、M5Stack公式664商品・706バリエーション（2026-09-12）に、2026-10-03取得分で増えた商品（秋月4,130・スイッチサイエンス101・公式9）を補完した全23,922行を探索しました。型番一致候補920組をすべて確認し、公式ショップとの同一商品は536組です。既存行は照合時の内容で固定しており、現在の全商品・全別名を網羅したものでも、詳細ページの全件再確認でもありません。 詳細は[3店舗の照合範囲](docs/roadmap/three-store-mapping.md)を参照してください。

M5Stack公式は確認したバリエーションのUSD参考記録価格・リンクを表示します。選択中と異なる構成は混ぜません。差額・重ね合わせの承認は、引き続き ATOM Lite と Arduino UNO R4 Minima の **2 組だけ**です。他は参考記録価格として、店舗ごとの観測日時・条件を表示します。関連リンクは省略せず、他商品の履歴取得は 1 ページ最大 8 商品・同時 2 件に制限します。設計は [ADR-0017](docs/adr/0017-cross-store-comparisons.md)、根拠ファイル・件数・更新手順は [ADR-0018](docs/adr/0018-reviewed-catalog-mapping-pipeline.md) を参照してください。

0.6.9 から、同一商品の他店の行は、円で記録した店舗 → 最後に観測した在庫(在庫あり → 入荷待ち等 → 在庫なし → 未掲載) → 記録価格の安い順 → 最終観測の新しい順に並べます。先頭3店舗を表示し、残りは「他の店舗（N件）」に折りたたみます。USD など円以外で記録した店舗は送料・関税が入っていないので、円の店舗の後ろに置きます。「最安」の印は、比較を承認した組で在庫ありの行のうち、閲覧中の店舗より高くない最安の行だけに付けます。並び順は観測した記録の順であり、今の最安値を示すものではありません(ADR-0017 の 0.6.9 追記)。

0.7.16 から、どの画面幅でも店舗別の記録価格、比較できる場合の差額、在庫と観測日時をグラフの前に表示します。統計や推定販売数の計算方法、グラフの操作説明は必要なときに開けます。観測の遅れや比較条件が未確認のときの注意は閉じても残ります。詳しくは[導入ページ](https://tsuyoshi-otake.github.io/electro-parts/)と[更新履歴](https://tsuyoshi-otake.github.io/electro-parts/history.html)を参照してください。

M5Stack公式などUSDで記録した商品では、現在の記録価格を円換算の参考値（例: 「約 ￥868」）で大きく表示し、その下に記録価格（「記録価格 $5.50」）を併記します。0.7.0 から、他店の行と類似商品のカードに出るUSD・GBPの現在の記録価格も同じ形で表示し、閲覧中の商品が円でもそのためにレートを取得します。パネルの末尾には、使ったレート・提供元の更新日時・カード手数料の有無・出典「Rates By Exchange Rate API」を表示します。レートは [ExchangeRate-API](https://www.exchangerate-api.com) の公開エンドポイント `https://open.er-api.com/v6/latest/USD`（APIキー不要）から、各ブラウザーが直接取得します。規約で再配布が禁止されているため、公開データセットには含めません。0.7.0 から、PimoroniなどGBPで記録した商品にも同じ参考値を添えます。GBPのレートは同じUSDの応答の `JPY ÷ GBP` で求めるクロスレートで、取得先・通信回数・権限は増えません(「USD/JPY と USD/GBP から算出」と表示します)。

- 取得は1ブラウザーにつき原則1日1回です。保存したレートは、提供元の次回更新時刻と取得から24時間後の両方を過ぎるまで使い回します。複数タブが同時に開いても、保存領域の短いリースで1回にまとめます。
- 失敗時は 1 h → 2 h → 4 h …（上限24 h、ジッタ付き）の間隔を空け、429 は24時間待ちます。取得できなくても前回のレートを表示し、提供元の更新から7日を超えたレートは表示しません。
- 円換算するのは現在の記録価格だけです。変化幅・統計・グラフ・変更点の表は記録した通貨のままで、通貨をまたいだ差額や並び順・最安判定にも使いません。税・送料・関税・決済時の換算は含みません。
- 設定でカードの海外事務手数料を有効にすると、選んだカードの公表料率(2026-11-03 確認の11種類、または 0〜10% の入力値)を参考値に掛け、「カード手数料 3.63%込み」のように表示します。初期は無効です。設定は端末内にだけ保存し、カード番号などは扱いません。
- 取得と保存の設計は [ADR-0022](docs/adr/0022-yen-reference-from-daily-exchange-rate.md)、円で出す範囲・カード手数料・在庫数グラフは [ADR-0026](docs/adr/0026-yen-headline-card-fee-and-stock-chart-settings.md) を参照してください。

0.4.6では単店グラフも表示欄の幅に合わせて描画します。狭い画面で日付・価格の文字が小さくなりすぎる問題を修正し、画面幅を変えた場合も追従します。

状態の表示: `最新`(今回取得)、`キャッシュ表示`(取得に失敗したので保存済みデータを表示)、`記録なし`(まだデータセットに含まれていない)、`取得できません`。取得に失敗してもページの動作は妨げません(fail-open)。

データ取得先を変えたいとき(自分でホストする場合)は、Tampermonkey のストレージに `dataBaseUrl` を `https://` の URL で設定します。`@connect` に無いホストは Tampermonkey が確認を出します。

## Chrome 拡張のインストール

Tampermonkey を入れずに使う場合はこちらです。表示されるパネル・取得するデータ・観測頻度はユーザースクリプトとまったく同じで、ソースも同じものをビルドしています。

**Chrome ウェブストア: <https://chromewebstore.google.com/detail/electronics-price-history/jklcjijjlombfgmagcbmfkjglomaiipj>**。「Chrome に追加」で入り、ストア経由で自動更新されます。ストアの版は審査を通ってから切り替わるので、Pages の zip より遅れることがあります。提出する文言(掲載情報・単一用途・権限の理由・データ使用の回答)と手順は [docs/chrome-web-store-listing.md](docs/chrome-web-store-listing.md) が原本です。

ストアを使わずに Pages の最新版を入れる場合は、zip をデベロッパーモードで読み込みます。

1. `https://tsuyoshi-otake.github.io/electro-parts/electronics-price-history-extension.zip` を落として展開する。
2. Chrome の `chrome://extensions` を開き、右上の「デベロッパーモード」を入れる。
3. 「パッケージ化されていない拡張機能を読み込む」で展開したフォルダを選ぶ。
4. 対応店舗の商品ページを開くとパネルが出ます(表示モードの切り替えも同じです)。

- **zip で入れた場合、自動更新はありません。** 版を上げたときは取り直してください(ユーザースクリプトは `@updateURL` で自動更新されます)。デベロッパーモードの拡張機能に関する Chrome の警告も毎回出ます。ストアから入れた場合は、ストア経由で自動更新されます。
- 権限は `storage`(設定 1 個)とデータ取得先 `https://tsuyoshi-otake.github.io/*` だけです。閲覧履歴・タブ・Cookie にはアクセスしません。
- データの取得はサービスワーカーが `credentials: 'omit'` で行い、URL は上記データオリジンだけを許可します。店舗のページから中継として使うことはできません。
- 店舗間の対応表はパッケージ内の `relations/`(索引 1 つと 64 個の分割)にあり、サービスワーカーが開いた商品の分割だけを読みます。店舗のページからは読めません(`web_accessible_resources` なし)。
- 取得先を変えたいとき(自分でホストする場合)は `chrome.storage.local` の `dataBaseUrl` に `https://` の URL を入れます。データオリジン以外を入れた場合は既定値に戻ります。
- プライバシーポリシー: <https://tsuyoshi-otake.github.io/electro-parts/privacy.html>(原本は `public/privacy.html`)。
- 自分でビルドする場合:

```bash
npm run build:extension
```

`dist/extension/` が「パッケージ化されていない拡張機能」として読み込めるフォルダです。`--zip <ファイル>` を付けると配布用 zip も作ります。マニフェストとアイコンは生成物で、手書きしません。掲載用のスクリーンショット(1280×800)も生成物です:

```bash
npm run build:store-assets
```

E2E と同じ保存済み商品ページ・同じ未展開拡張を実ブラウザに読み込んで撮るので、パネルを変えれば画像も変わります(`npx playwright install chromium` が必要)。4 枚のうち先頭 2 枚は店舗をまたいだ価格比較で、公開済みデータセットを読みます(比較には 1 商品について両店舗の記録が必要で、リポジトリ内のスナップショットには対応表のある組が入っていないため)。残り 2 枚はスナップショットから作ったデータセットで撮ります。同じコマンドがプロモーション タイル(440×280 と 1400×560)も作ります。ショップアイコンは生成せず、パッケージ同梱の `dist/extension/icons/icon-128.png` をそのまま使います。
審査で機械的に落ちる条件 — 名前 45 文字・説明 132 文字の上限、版番号の形式、アップロードで禁止されるマニフェストキー、余分な権限、`eval` などのリモートコード、コンテンツスクリプトからの通信 — は `tests/contract/chrome-web-store.test.ts` が検査します([ADR-0020](docs/adr/0020-chrome-web-store-submission.md))。

## アーキテクチャ

```
Collector ─▶ Raw Snapshot ─▶ Store Snapshot Adapter ─▶ Common Normalized Domain
   (店舗別)      (gzip JSON)         (店舗別)                 (共通)
                                                            │
                                                            ▼
                                       Store-scoped SQLite(変化点履歴、隔離記録)
                                                            │
                                                            ▼
                                       Static Publisher ─▶ site/data/v1/… + site/state/
                                                            │
                                                            ▼ GitHub Pages
                                       Data Client(共通) ─▶ Store Page Adapter(店舗別) ─▶ History UI(共通)
```

| 層 | 場所 | 店舗を知っているか |
|---|---|---|
| Collector | `src/collectors/akizuki/`(一覧ページの正規表現パーサー)、`src/collectors/switch-science/`(Shopify のカタログ JSON)。丁寧な fetcher は共通で `src/collectors/politeFetcher.ts` | 店舗別 |
| Snapshot Adapter | `src/adapters/akizuki/`、`src/adapters/switch-science/`(生スキーマ → 共通ドメイン、在庫表現の解釈、capabilities) | 店舗別 |
| 共通ドメイン・履歴コア | `src/core/`(domain / price / history / stats / sanity / identity / validation) | 知らない |
| SQLite | `src/db/`(migrations、順序非依存の取り込み、在庫の保持期間、最終化と検証) | 知らない(`store_id` 列で分離) |
| Publisher | `src/publisher/`(契約 v1 型・検証・生成・原子的書き込み) | 知らない |
| Pipeline / CLI | `src/pipeline/`, `src/cli/main.ts` | 知らない(`config/<store>.json` とレジストリで解決) |
| 店舗レジストリ | `src/stores/`(`registry.ts` = adapter、`collectorRegistry.ts` = collector) | ここだけ |
| ユーザースクリプト共通コア | `userscript/core/`(dataClient、cache、controller、format)、`userscript/ui/`(panel、chart) | 知らない |
| Page Adapter | `userscript/adapters/akizuki.ts`、`userscript/adapters/switch-science.ts`、`registry.ts` | 店舗別 |
| ブラウザ束縛(ホスト) | `userscript/main.ts`(Tampermonkey)、`extension/`(Chrome 拡張: `host.ts` / `background.ts` / `content.ts`) | 知らない(`@match` もマニフェストの `matches` も Page Adapter 登録簿から生成) |

共通コアに `if (store === 'akizuki')` は存在しません(CI の grep と設計レビューで確認)。店舗差は `StoreCapabilities`(範囲価格の有無、在庫数の意味など)としてデータに載り、UI はそれを見て表示を変えます。実際に効いているのが在庫数で、秋月は店舗のページが示す在庫数を出し、せんごくネット通販は数を出さない(`inventoryQuantitySemantics: 'not_exposed'`)ので、パネルは在庫数の行そのものを出しません。スイッチサイエンスの「100+」のような上限表示は、店舗の `inventoryQuantityCap` が在庫系列の `cappedAt` として配信され、UI は店舗名を見ずに「100+」と表示します。

### ドメインの要点

- **同一性** は `(store_id, external_product_id)`。秋月では通販コードが、スイッチサイエンスでは Shopify の handle が `external_product_id` かつ `pageKey` です([ADR-0015](docs/adr/0015-shopify-handle-as-identity.md))。これはアダプター内の前提であり、共通コアは両者を別の文字列として扱います。店舗をまたぐ名寄せ、型番による自動マージはしません(handle の多くは `9381` のような数字で、秋月の通販コードと見た目が区別できません。同一性が店舗スコープである理由がこれです)。
- **Product と Offer**: 秋月は商品 = 1 オファー(`__default__`)。スイッチサイエンスは Shopify の variant を 1 オファーとし、variant ID をオファー ID にします(現在はすべて 1 variant ですが、2 つ目が付いた日に履歴が切れないため)。集約オファーは型と DB にあり、合成データでテストしています。
- **価格** は整数の最小通貨単位(JPY は円)。`state`(`exact` / `range` / `unavailable`)、`quoteKind`(`selling` / `compare_at`)、`taxTreatment`、`unitLabel`(`1個`、`1パック` など)を持ち、これらが履歴の**基準(basis)** を決めます。基準が違えば別の系列です(「1 個 100 円」と「1 袋 100 円」を同じ系列にしない)。
- **在庫** は `availability`(`in_stock`、`low_stock`、`out_of_stock`、`restocking`、`preparing`、`checking`、`discontinued`、`unknown`、`not_displayed`)、`purchasable`、`quantity` と `quantitySemantics`(`site_reported` / `unknown`)、`rawStatus`(元の文言)を保持します。
- **掲載(presence)**: 一覧から消えた商品は「掲載なし」として記録され、販売終了とは区別します。

### SQLite 履歴

- テーブルは店舗横断で共通、すべて `store_id` で分離。`stores`、`crawl_runs`(観測ごと)、`products` / `product_aliases` / `offers`、`price_bases` と系列ごとの変化点テーブル(`price_events`、`availability_events`、`presence_events`、`metadata_events`)、在庫数の `inventory_samples` / `inventory_rollups`、`rejected_runs`(隔離)。
- **取り込みは冪等かつ順序非依存**: 同じスナップショットを 2 回入れても変化なし、古い観測を後から入れても時系列順に入れた結果と同じ系列になります(プロパティテストで検証)。
- **変化点のみ保存**: 値が変わらない観測は行を増やしません。
- **在庫数** は店舗ごとの保持期間(既定 400 日)と公開点数上限(既定 730)を持ちます。掲載中でも数量を取得しなかった回は、直前の数量を確認した回に数えません。旧 DB の制約は [ADR-0037](docs/adr/0037-inventory-coverage-and-retention.md) に記載しています。
- **不完全なスナップショットは取り込みません**(`complete: false` は validate 段階で拒否)。
- **健全性チェック**(件数 20 % 減、既知商品 20 % 消失、価格変更 30 % 超、価格不明 50 % 超)に落ちたスナップショットは `rejected_runs` に理由付きで隔離され、履歴は変わりません。

## 静的データ契約 v1

パス(`site/` 直下):

```
data/v1/stores/<storeId>/manifest.json
data/v1/stores/<storeId>/products/<pageKey>.json
state/state.json            最終化した SQLite のメタデータ(SHA-256、サイズ、スキーマ版、店舗別 run 数)
state/history.sqlite        次回クロールの入力(VACUUM 済み、integrity_check 済み)
electronics-price-history.user.js
```

`manifest.json` の主な項目は `contractVersion`(semver、破壊的変更でメジャーを上げ `data/v2/` に分離)、`datasetVersion`(取り込んだ観測、生成規則、公開する在庫系列などから決まる店舗ごとの 16 桁の版)、`generatedAt`、`capabilities`、`observation`(run 数、最初と最新の観測時刻)、`productCount`、`productPathTemplate`、`versions`(SQLite スキーマ、ソースのスキーマ版)、`caveats` です。

価格系列の `segments[].presence` は商品・オファー・価格条件がすべて掲載された期間です。グラフと期間別の最低・最高価格は同じ期間を使います。再掲載で価格が同じなら価格変化点を増やさずに線を再開します。

商品ファイルは変化点の**タプル配列**で小さく保ちます。

```jsonc
{
  "contractVersion": "1.0.0", "datasetVersion": "…", "storeId": "akizuki", "pageKey": "109951",
  "externalProductId": "109951", "generatedAt": "…",
  "metadata": { "name": "FT232RQ USBシリアル変換モジュールキット", "modelNumber": "AE-FT232RQ", "category": "…", "canonicalUrl": "…" },
  "offers": [{
    "externalOfferId": "__default__", "offerKind": "default",
    "presence": [[t, 1]],
    "segments": [{
      "basis": { "quoteKind": "selling", "taxTreatment": "tax_included", "currency": "JPY", "unitLabel": "1個" },
      "primary": true,
      "points": [[t0, "exact", 1150, 1150], [t1, "exact", 1200, 1200]],   // [時刻, state, min, max]
      "stats": { "current": …, "previousDistinct": …, "change": { "differenceMinor": 50, "percent": 4.35, "direction": "up" },
                 "observedMin": 1150, "observedMax": 1200, "changePointCount": 2, "windows": { "d30": …, "d90": …, "d365": … } }
    }],
    "availability": [[t, "in_stock", true, "site_reported", "在庫あり"]],
    "inventory": [[t, 781]]
  }],
  "caveats": ["observation_window", "sampling_interval", "absence_not_discontinued", "site_reported_quantity"]
}
```

契約の型と検証関数は `src/publisher/contract.ts` にあり、Publisher とユーザースクリプトが**同じコード**を使います。互換性ルールは [ADR-0007](docs/adr/0007-static-contract-v1.md)。

## ローカルでの実行

必要なもの: Node.js 26(`.node-version`)。SQLite は `node:sqlite` を使うので追加インストールは不要です。

```bash
npm ci
```

```bash
npm run typecheck
```

パイプライン全体(前回状態の取得 → クロール → 検証 → 取り込み → 生成 → 最終化 → 検証)を回す:

```bash
npm run pipeline -- --config config/akizuki.json --bootstrap
```

- `--bootstrap` は**公開済み状態が無いときだけ**許可されます。状態があるのに付けると失敗します。既に公開されているサイトに 2 店舗目を足すのはブートストラップ**ではありません**(`--bootstrap` なしの通常 run で、その店舗の run 数 0 から始まります)。
- 2 回目以降は `--bootstrap` なし。`config/<store>.json` の `previousStateUrl` から `state.json` と SQLite を `previousStateTimeoutMs`(既定60秒)以内に取得し、SHA-256・サイズ・`integrity_check`・スキーマ版を検証してから使います。取得できなければ失敗します(履歴の巻き戻しを防ぐため)。
- ローカルで前回状態を渡すときは `--previous-dir site/state`。
- 保存済みスナップショットを取り込むときは `--snapshot snapshots/akizuki-….json.gz`(クロールをスキップ)。

### 2 店舗を 1 つのサイトに公開する

店舗は **SQLite 履歴・`state/` ディレクトリ・`site/` ツリー**の 3 つを共有します。だから**順番に**回し、後の店舗は前の店舗が最終化した状態から続けます。

```bash
node --import tsx src/cli/main.ts pipeline --config config/akizuki.json --previous-dir site/state
```

```bash
node --import tsx src/cli/main.ts pipeline --config config/switch-science.json --previous-dir site/state
```

- 同じ前回状態から**並行に**回してはいけません。後から最終化したほうが、もう一方の run を無かったことにします。
- 生成は自分の店舗のディレクトリ(`site/data/v1/stores/<storeId>/`)だけを置き換えるので、隣の店舗のデータセットは触りません。
- Pages はサイト全体を差し替えます。**ある店舗がこの run で何も書かなければ、公開サイトからその店舗が消えます。** 失敗した店舗は公開済み履歴から `--republish` で作り直してからデプロイします(ワークフローが自動でやります。下記)。この不変条件は `tests/integration/multi-store-pipeline.test.ts` が検証しています。

終了コード: `0` 公開可(published / unchanged)、`3` 隔離(quarantined、履歴は変わらず公開はされる)、`1` 失敗(何も公開しない)。レポートは `reports/pipeline-akizuki.json`、Markdown 要約は標準出力と `node --import tsx src/cli/main.ts summary --report reports/pipeline-akizuki.json`。

その他:

```bash
npm run crawl -- --config config/akizuki.json --out snapshots
```

```bash
npm run verify -- --config config/akizuki.json --site site
```

```bash
npm run build:userscript -- --out site --base-url https://tsuyoshi-otake.github.io/electro-parts
```

設定は `config/<storeId>.json`。共通のキーは `collector.userAgent`(識別可能な UA、連絡先入り)、`collector.minIntervalMs` / `jitterMs`(既定 1500 ms + 0〜750 ms)、`maxAttempts`、`timeoutMs`、`maxRequests`(1 回の上限)、`collector.maxUncoveredProducts`(サイトマップにあって本体の巡回に出なかった商品の許容数 → ADR-0012)、`sanity.*`(隔離しきい値)、`inventory.retentionDays` / `pointLimit`、`paths.*`、`previousStateUrl`、`previousStateTimeoutMs`。

店舗固有:

| キー | 店舗 | 意味 |
|---|---|---|
| `collector.listingKinds` | akizuki | 巡回する一覧の系統。`c` = 分類ツリー、`r` = ジャンルタグ。個々の slug はサイトマップから発見するので設定に書きません(ADR-0012) |
| `collector.maxPagesPerListing` | akizuki | 1 つの一覧で辿るページ数の上限 |
| `collector.collection` | switch-science | 巡回する Shopify コレクション。`all` = 公開中の全商品 |
| `collector.pageLimit` / `maxPages` | switch-science | カタログ JSON 1 ページの件数(Shopify の上限は 250)とページ数の上限 |
| `collector.maxSubSitemaps` | switch-science | サイトマップ索引から読む子サイトマップ数の上限 |

`maxUncoveredProducts` は店舗で桁が違います。秋月は 600(実測の残差 255 件はすべて販売終了で一覧から外れた商品)、スイッチサイエンスは 25(カタログ JSON とサイトマップは同じカタログの 2 つのビューなので、ずれは更新のラグぶんしか出ません)。

## GitHub Actions と公開

| ワークフロー | トリガー | 内容 |
|---|---|---|
| `crawl-publish.yml` | 毎日20:00 UTC(翌05:00 JST)に起動して毎日収集、`workflow_dispatch`(`stores` = 観測する店舗を空白区切りで指定、空なら全部、`bootstrap`、`dry_run`、`snapshot_retention_days`、`reimport_snapshot_from_run` = 過去 run のスナップショットを再取り込みしてクロールを省く、`republish` = 公開済み履歴からサイトを作り直すだけで観測を増やさない) | 観測する店舗を決める → 店舗ごとのジョブで並列に収集してスナップショットを成果物に上げる → 1 つのジョブで店舗を順に取り込む(後の店舗は前の店舗が最終化した状態から) → 履歴にあるのにサイトに無い店舗を `--republish` で復元 → Actions summary にレポート → `site/` にユーザースクリプト・Chrome 拡張 zip・index を追加 → サイトの完全性を検査 → 成果物アップロード(店舗ごとのスナップショット 90 日、レポートと状態 90 日)→ 完全なときだけ Pages へデプロイ → 公開後に店舗ごとの `datasetVersion` を確認 |
| `ci.yml` | push(main)、pull_request、手動 | `npm audit`、typecheck、vitest(全プロジェクト)、ユーザースクリプトと Chrome 拡張のビルドおよび禁止 API・CDN 参照の検査、Playwright E2E、Stryker(PR 以外) |

- 公開は `pages-publish` の concurrency グループで**単一ライター**。実行中の公開はキャンセルされず、後続はキューに入ります。
- 収集(クロール)は店舗ごとのジョブで**並列**に、取り込みと公開は 1 つの job の中で**直列**に行います(ADR-0034)。店舗は別のホストなので、並列にしても各店舗へのリクエスト数・間隔・同時接続数は変わりません。共有するのは 1 つの SQLite と 1 つの `state/` なので、取り込みを並行にすると後から最終化したほうが他方の run を捨てます。取り込みのジョブは 1 店舗目のあと `--previous-dir site/state` を足して連結します。
- **1 店舗が失敗しても、走った店舗の公開は止めません。** ただしデプロイはサイト全体の差し替えなので、失敗した店舗をそのままにすると公開データが消えます。そこで、履歴に run がある(`state.json` の `stores.<id>.runCount > 0`)のにサイトにマニフェストが無い店舗を `--republish` で作り直し、それでも欠けていればゲートがデプロイを**拒否**します(fail-closed)。ジョブ自体は失敗した店舗があれば最後に失敗します。
- 秋月は週 1 回だけ全一覧を読み、ほかの日は前回の全一覧の結果から集合被覆で選んだ一覧だけを読みます(ADR-0032)。選んだ一覧に出なかった商品は追加で読み、多すぎれば全一覧を読み直します。記録は Actions のキャッシュで、無ければその日は全一覧です。戻し方と確認項目は [運用手順](docs/runbook.md#秋月の-cover-クロール) にあります。
- **どの店舗を観測するかは cron には書いてありません。** 毎朝05:00 JSTに起動し、毎日収集します(ADR-0030)。各 `config/<store>.json` の `observation.cadence` を `scripts/observed-stores.ts` が読み、`daily` の店舗を対象にします。現在はKSYを除く5店舗が `daily` で、KSYは `stopped`(サイト閉鎖、2026-11-04)です。`stopped` の店舗は定期実行でも `stores` を空にした手動実行でも観測せず、`stores` に書くとエラーになります。対象外の店舗は `--republish` で維持します。
- Pages への反映は 1 つのアーティファクト(データ + 状態 + ユーザースクリプト + 拡張 zip)で行うので、読者が中途半端なデータセットを見ることはありません(原子的公開)。
- SQLite は git にコミットしません。最終化した DB は Pages の `state/` に公開し、次回の入力になります。バックアップは Actions の成果物(90 日)。ロールバックは「該当 run の `state-<run id>` 成果物を `--previous-dir` で読み直して公開する」手順([docs/runbook.md](docs/runbook.md))。
- 権限は最小(`contents: read`、デプロイジョブだけ `pages: write` + `id-token: write`)。アクションはコミット SHA でピン留め。シークレットは使いません。

## テスト

```bash
npm test
```

```bash
npm run test:e2e
```

```bash
npm run test:mutation
```

```bash
npm run bench
```

```bash
npm run bench:extension
```

| 種類 | 場所 | 内容 |
|---|---|---|
| ユニット | `tests/unit/` | 価格正規化、在庫文言、履歴コア、統計、一覧パーサー、Shopify カタログの読み取りと handle の検証、丁寧な fetcher、設定 |
| プロパティ(fast-check) | `tests/property/` | 取り込み順序非依存、系列の不変条件、パーサーの頑健性 |
| DB | `tests/db/` | 冪等取り込み、変化点、在庫保持、隔離、メタデータ変化 |
| 契約 | `tests/contract/` | 生成物の検証、決定性(同じ DB → 同じ `datasetVersion`)、Chrome 拡張マニフェストが Page Adapter 登録簿・データホスト・版と一致すること、ウェブストアの審査条件(文字数・版形式・禁止キー・権限・リモートコード不在・プライバシーポリシーの公開)を満たすこと |
| 統合 | `tests/integration/` | 保存済み一覧ページ / 偽 Shopify ストアに対するクロール、**実データ**(2026-08-02 と 2026-09-06 の秋月全量スナップショット。FT232RQ キット 109951: 1150 → 1200 円、RE-280RA 106438: 250 → 280 円。スイッチサイエンスは 2026-09-07 の 10,382 商品)、パイプラインの状態機械、**2 店舗が 1 つのサイトを共有する場合**(後発店舗の合流、1 サイクルで両方の履歴を進める、失敗した店舗を republish で戻す) |
| ユーザースクリプト(jsdom) | `tests/userscript/` | キャッシュ/LRU、SWR、Page Adapter、コントローラー、チャート、為替レートの1日1回取得・リース・バックオフと円換算の表示範囲・カード手数料、表示設定の保存と設定ダイアログ(フォーカス・Escape・保存失敗)、在庫数グラフ、グラフにポインターを重ねた位置の値(線の切れ目・観測期間外・隠した店舗・上限「100+」)、拡張のホスト束縛(`chrome.storage.local`、ワーカーへのメッセージ、保存済みページでの描画) |
| E2E(Playwright) | `tests/e2e/` | ビルド済みユーザースクリプトを**保存済み**商品ページ(秋月とスイッチサイエンス)で実行。店舗ページとデータの両オリジンを route interception で提供し、本物のサイトには触れません。キャッシュ再利用、障害時の fail-open、価格グラフと在庫数グラフにマウスを重ねたときのラベル、未収録商品、コレクション URL 経由の同一性、対応表のない商品では自店だけを読むこと、店舗横断比較の双方向性・取得上限・狭幅表示を検証。**展開済みの Chrome 拡張を実際に読み込む** spec もあり、サービスワーカーが取得したデータでパネルが出ること・通信が 2 回であることを確認します。M5Stackの保存済みページでは、USD価格・円換算の参考値(為替レートの通信は 1 回)・設定ダイアログでのカード手数料の加算と再読込後の保持・バリエーション切替・テーマ保存・狭幅表示を拡張機能で検証します。KSYの保存済みページでは、ページ遷移なしで開く商品ダイアログに合わせてパネルが切り替わることと、在庫数グラフとその設定での切替を拡張機能で検証します。Pimoroniの保存済みページ(日本向けの /en-jp)では、GBPの価格・USDの応答1回から求めた円換算の参考値(再読込後も通信1回)・バリエーション切替・店舗のCSS変数によるダーク表示とヘッダーの配色維持・狭幅での位置を拡張機能で検証します。KSYとせんごくの保存済みページでは、0.7.10 から、同じ商品のPimoroniの行(GBPの円換算の参考値・記録価格・商品リンク、差額と「最安」の印なし)が出ることも拡張機能で検証します。ビルド済みのユーザースクリプトを使う店舗横断のspecは、Pimoroniのページで、表示中のバリエーションに対応する他店の行だけが出ることと、バリエーションを切り替えるとその行が入れ替わることを検証します |
| 変異(Stryker) | `stryker.config.mjs` | `src/core/` の履歴・価格・統計・健全性・同一性・時刻 |
| ベンチ | `tests/bench/run-bench.ts` | 合成カタログで 1 / 3 / 5 年分を毎日取り込み(実運用より高頻度の上限側テスト) |
| ベンチ(拡張) | `tests/bench/extension-load.ts` | 保存済み商品ページを未展開の拡張で開き、ページのスクリプト実行・タスク時間・JS ヒープ・パネルが出るまでの時間を測る。`npm run test:e2e` と `npm run build:extension` のあとに実行する。`-- --ext none` で拡張なしの基準値(ADR-0035) |

Playwright は初回に `npx playwright install chromium` が必要です。

実績: ユニット〜統合 433 テスト(39 ファイル、13 s)、E2E 11 テスト(11 s)、変異スコア **89.60 %**(704 変異体: killed 595 / timeout 8 / survived 60 / no coverage 10 / ignored 31、しきい値 break 70)。

## 性能予算と実測

予算(秋月約 13,000 商品 + スイッチサイエンス約 10,400 商品):

| 項目 | 予算 |
|---|---|
| 1 回のクロール(秋月、全一覧の日) | サイトマップ 7 + 分類ツリー 458 一覧(約 780 ページ)+ ジャンルタグ 1,412 一覧(約 1,940 ページ)、1.5〜2.25 s 間隔で約 85 分。週 1 回だけ(ADR-0032) |
| 1 回のクロール(秋月、ほかの日) | 全商品を覆うように選んだ約 600 一覧(約 900 ページ)、同じ間隔で約 30 分。実データの再生で全一覧の日と同じ商品集合・内容、形式の記録がまだないため上限側の見積もり(ADR-0032) |
| 1 回のクロール(スイッチサイエンス) | サイトマップとカタログに加えて、在庫数を読む対象商品の 1/4 を毎日取得。2026-12-11 は合計 1,206 リクエストで収集約 38 分([実測と内訳](docs/adr/0034-parallel-collect-serial-import.md#2026-12-12-日次処理の内訳)) |
| 取り込み(1 スナップショット) | 5 年分の履歴があっても 10 s 以内 |
| 生成 + 書き込み | 30 s 以内 |
| 商品ファイル | 中央値 2 KB 以下、最大 64 KB 以下(5 年分) |
| データセット全体 | 5 年分で 50 MB 以下 |
| ユーザースクリプト | 1 商品ページで通信 2 回以下(マニフェスト + 商品)、キャッシュ有効時 0 回。描画コード 100 KB 以下(同梱する生成済み対応表は別勘定)。Chrome 拡張の `content.js` は対応表を含まず 300 KB 未満(契約テスト) |
| Actions 実行時間 | 120 分以内(収集ジョブ上限 150 分、取り込み・生成ジョブ上限 60 分) |

実測(`npm run bench -- --products 9000 --years 1,3,5 --interval-days 1`、Windows 11 / Node 26。合成データは毎日 1 % の価格変更、3 % の在庫表示変化、20 % の在庫数変動、0.2 % の掲載変化):

<!-- bench:start -->
| 期間 | run 数 | 取り込み p50 | p95 | 最大 | 取り込み合計 | 履歴読み出し | 生成 | 書き込み | 最終化 | SQLite | 静的データ | 最大の商品ファイル | 価格変化点 | ピーク RSS |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 年 | 365 | 328.0 ms | 460.7 ms | 946.2 ms | 148.9 s | 840.1 ms | 97.5 ms | 5372.2 ms | 208.6 ms | 14.73 MB | 27.08 MB | 4.7 KB | 33,879 | 464.32 MB |
| 3 年 | 1,095 | 453.8 ms | 740.5 ms | 3841.4 ms | 610.2 s | 941.7 ms | 175.3 ms | 5473.0 ms | 493.5 ms | 35.39 MB | 32.23 MB | 6.4 KB | 72,756 | 562.75 MB |
| 5 年 | 1,825 | 413.3 ms | 719.9 ms | 4508.0 ms | 905.3 s | 877.9 ms | 95.2 ms | 4281.5 ms | 509.9 ms | 53.86 MB | 39.00 MB | 7.8 KB | 110,020 | 666.30 MB |

「取り込み合計」は履歴を作るために 365〜1,825 回の取り込みを連続で回した合計で、実運用では 1 run ぶん(p95 で 0.5〜0.8 秒)だけです。KSYを除く5店舗の収集設定は1日に1回・05:00 JSTです。この表は9,000商品の合成データであり、現在の全店舗の商品数・変化率での実測ではありません。5 年の p50 が 3 年より小さいのは同じマシンでの測定ばらつきです。「最大」は SQLite が WAL/ページを整理する run に当たったときの値。

予算に対する実測(5 年時点): 取り込み 4.5 s < 10 s、生成 + 書き込み 4.4 s < 30 s、最大の商品ファイル 7.8 KB < 64 KB、静的データ 39.0 MB < 50 MB、SQLite 53.9 MB(Pages の 1 ファイル 100 MB 制限内)。すべて予算内です。
<!-- bench:end -->

観測頻度を上げたときのサイズも測りました(23,000 商品 × 5 年、観測のたびに 1 % の商品の価格が動く合成負荷なので上限側)。

| | 月 1(60 run) | 週 1(260 run) |
|---|---|---|
| SQLite | 19.37 MB | 37.65 MB |
| 配信サイト合計 | 40.64 MB | 49.87 MB |
| 価格変化点 | 35,399 | 70,958 |
| 取り込み p50 | 756.4 ms | 872.5 ms |
| 最大の商品ファイル | 2.3 KB | 3.3 KB |

観測回数は 4.33 倍でも配信サイズは 1.23 倍にしかなりません。変化点中心で保存し、商品名や型番のような 1 商品あたりの固定費が観測回数で増えないからです。毎日化後もアクセス間隔を維持します。長期容量の制約と検証方法は[収集頻度と表示の検証](docs/observation-verification.md)を参照してください。

実データ(統合テストの保存済みスナップショット): 秋月は 2 run(2026-08-02、2026-09-06)から 8,809 商品ファイルを生成。これは 18 ジャンルを手書きしていた頃のスナップショットで、サイトマップ由来の巡回(ADR-0012)に切り替えたあとの公開データは 12,772 商品(datasetVersion `3ccce668810808ca`、2026-09-06〜09-07 の 2 run)。スイッチサイエンスは 2026-09-07 の実クロール(10,382 商品、カタログ 42 ページ、商品サイトマップ 11)から 60 商品を切り出したものを使い、`¥165` のカメラケーブルから `¥8,910,000` の装置まで、価格 0 円の 4 商品も含めて写像を検証しています。0.4.1のユーザースクリプトは対応表を含め677,674バイト(圧縮なし)。内訳は生成済み対応表が588,237バイト、描画コードが89,437バイトで、上の予算表の「描画コード 100 KB 以下」はこの後者を指します。Chrome 拡張は同じバンドルで、配布 zip が 90,619 バイト、展開後が 683,672 バイト(バンドル + マニフェスト + 生成アイコン 4 枚)。照合元カタログ全体はバンドルに含めません。

## データの注意点

パネルとマニフェストの `caveats` に同じ内容が載ります。

- **observation_window**: 履歴はこのプロジェクトが観測を始めた日以降のものです。それ以前の価格は分かりません。
- **収集間隔**: KSYを除く5店舗は約1日に1回の観測です。観測の間に起きた変化(短時間の値下げ、在庫の増減)は記録されません。「変化点の時刻」は**変化を初めて観測した時刻**で、実際に変わった時刻ではありません。契約v1.1の省略可能フィールド `observation.samplingIntervalDays: 1` から注意書きを表示します(2 は隔日だった間のデータ用に拡張が読みます)。旧版は未知のcaveatキーを拒否するため、この間隔を新しいキーとして配信しません。従来の月次・週次の注意書きも読み込めます。観測を止めた店舗(KSY)は間隔を表明せず、`samplingIntervalDays` も間隔の注意書きも出しません。表示されるのは観測期間(最初と最後の観測日、回数)だけです(ADR-0029)。
- **absence_not_discontinued**: 一覧から消えたことは「掲載なし」と記録します。販売終了とは限りません(一時的な非掲載、ジャンル変更、クロール範囲外など)。
- **site_reported_quantity**: 在庫数は店舗のページが示す数値そのものです。店舗側の集計ルールや倉庫の実数とは異なることがあります。M5Stack公式ショップはページの「10+ In Stock」のような段階表示ではなく、その元になっているページのデータの数を記録します。スイッチサイエンスの「100+」は100以上を意味する下限として記録し、`cappedAt: 100` を付けて配信します。
- **suspicious_identity**: 同じ商品コードで名前や型番が大きく変わった場合に付きます。コードの再利用の可能性があります。
- 価格は税込・表示単位あたりの販売価格です。数量割引や送料は含みません。
- せんごくネット通販は「電子工作部品」の分類一覧に載る商品だけを記録します。在庫は「在庫あり / 在庫なし(欠品中)」だけで、数量は出ません。価格は価格欄の1行目(店舗が最初に示す売り方)の税込価格で、2行目以降の数量割引や包装違いは表示しません。「価格お見積り」の商品は価格なしとして記録します。商品説明と画像は記録しません。
- Pimoroniは店舗の基準通貨GBPの価格を記録します。日本から開いたページの円の表示(店舗の換算)は記録しません。VAT・送料・関税を含むかは記録しておらず、税区分は「不明」です。GBPの円換算の参考値は、USDの応答から求めたクロスレートで添えます(取得は増えません)。在庫は「在庫あり / 在庫なし」だけです。

## プライバシーとセキュリティ

- ユーザースクリプトは **Cookie を使わず、テレメトリを送らず**、アクセス先は `@connect` に書かれたデータホスト(`tsuyoshi-otake.github.io`)と為替レートの取得先(`open.er-api.com`、固定の 1 URL・1 日 1 回まで)だけです。閲覧中のページの内容は外に送りません(ページキーだけをデータ URL に使います。為替レートの URL にはページの情報を含めません)。
- 取得は `GM_xmlhttpRequest` の `anonymous` モード(Cookie なし)。キャッシュは Tampermonkey のストレージにあり、LRU で 200 商品まで。
- Chrome 拡張も同じで、Cookie もテレメトリもありません。公開しているプライバシーポリシーは `public/privacy.html`(→ `/privacy.html`)で、GitHub Pages 側に通常のアクセスログが残り得ることも含めて書いています。取得はサービスワーカーが `credentials: 'omit'` で行い(店舗のページは発行元にならない)、受け付けるメッセージは 1 種類・送り主は自分の拡張のみ・URL はデータオリジンと為替レートの固定 URL 1 件のみ・待ち時間の上限は 30 秒です。権限は `storage` とデータオリジンだけで、キャッシュは `chrome.storage.local`。為替レートの取得先は CORS で公開読み取りを許可しているため、ホスト権限を足していません。
- 描画は Shadow DOM 内で、`textContent` と DOM API だけを使います(`innerHTML` などは CI が禁止)。外部スクリプトや CDN は読み込みません。チャートは同梱の SVG 実装です。
- ページキーなど URL に入る文字列は `src/core/identity.ts` の安全な文字集合に限定し、Publisher はサイトルートの外に書きません。
- クローラーは連絡先入りの UA、1 リクエストずつ、1.5 s(せんごくは 2 s)+ ジッタの間隔、`Retry-After` 尊重、4xx は即中止。アクセス制御を回避する仕組みはありません。
- 依存は完全ピン留め、`npm audit` を CI で実行。`.npmrc` の `min-release-age=7` で公開 7 日未満のパッケージは採用しません。
- シークレットは不要です。Pages のデプロイは OIDC トークン(`id-token: write`)だけを使います。

## 新しい店舗を追加するには

共通コアを変えずに、次を足します(Phase 2 / 3 の手順そのもの)。

1. `src/adapters/<store>/`: 生スナップショットのスキーマ、`StoreSnapshotAdapter` 実装、`StoreCapabilities`。
2. `src/collectors/<store>/`: `StoreCollector` 実装(`politeFetcher` を使う)。
3. `src/stores/registry.ts` と `collectorRegistry.ts` に登録、`config/<store>.json` を追加。
4. `userscript/adapters/<store>.ts`: `StorePageAdapter`(URL 判定、ページキー抽出、差し込み位置)。`registry.ts` に登録すると、ユーザースクリプトの `@match` も拡張マニフェストの `matches` も自動で増えます。
5. `.github/workflows/crawl-publish.yml` の `env.STORES` に店舗 ID を足す。`STORES` に載せるだけで、収集ジョブ(店舗ごと、スナップショット成果物のアップロードを含む)・パイプラインの実行・失敗時の復元・デプロイ前の完全性検査はすべて追随します(ADR-0034)。
6. テスト: 保存済みページのフィクスチャ、実データ統合テスト、E2E。

新しい店舗を既存のサイトに足すのは `--bootstrap` **ではありません**。公開済み状態を前回状態として通常どおり回すと、その店舗だけ run 数 0 から始まります。`--bootstrap` は状態がある限り拒否されます(他店舗の履歴を消さないため)。

共通コアに店舗名が現れたらレビューで差し戻します。

## 設計判断(ADR)

[docs/adr/](docs/adr/) に設計判断を記録しています。

| # | 題名 |
|---|---|
| [0001](docs/adr/0001-product-identity.md) | 商品の同一性は `(store_id, external_product_id)`、自動名寄せをしない |
| [0002](docs/adr/0002-common-domain-contract.md) | 共通ドメイン契約: 整数の最小通貨単位、価格の状態・税・単位、Product と Offer |
| [0003](docs/adr/0003-change-point-history-in-sqlite.md) | 店舗スコープの SQLite に変化点だけを順序非依存で取り込む |
| [0004](docs/adr/0004-fail-closed-completeness.md) | 不完全なクロールは取り込まない(fail-closed) |
| [0005](docs/adr/0005-quarantine-still-publishes.md) | 隔離されたスナップショットでも公開は続ける |
| [0006](docs/adr/0006-state-publication-on-pages.md) | SQLite は git に入れず、最終化した状態を Pages に公開して次回の入力にする |
| [0007](docs/adr/0007-static-contract-v1.md) | 静的データ契約 v1: 変化点のタプル、`datasetVersion`、メジャー版の分離 |
| [0008](docs/adr/0008-listing-page-regex-parser.md) | 一覧ページは DOM ライブラリでなく正規表現で読み、保存済みページで検証する |
| [0009](docs/adr/0009-polite-crawler-identification.md) | クローラーの識別と丁寧さ |
| [0010](docs/adr/0010-userscript-swr-cache.md) | ユーザースクリプトの stale-while-revalidate キャッシュと LRU |
| [0011](docs/adr/0011-userscript-rendering-safety.md) | Shadow DOM、`innerHTML` 禁止、CDN なし、fail-open |
| [0012](docs/adr/0012-sitemap-as-catalogue-authority.md) | クロール対象はサイトマップから発見し、カバレッジの正解として使う |
| [0013](docs/adr/0013-monthly-observation-cadence.md) | 観測頻度は 1 か月に 1 回 |
| [0014](docs/adr/0014-shopify-catalog-api-over-html.md) | Switch Science は HTML ではなく Shopify のカタログ JSON から読む |
| [0015](docs/adr/0015-shopify-handle-as-identity.md) | Switch Science の商品同一性は Shopify の handle、商品 ID と SKU はエイリアス |
| [0016](docs/adr/0016-per-store-observation-cadence.md) | 観測頻度は店舗ごとに宣言する(スイッチサイエンスは週 1、秋月は月 1) |
| [0017](docs/adr/0017-cross-store-comparisons.md) | 店舗横断の対応表と価格比較承認を分離する |
| [0018](docs/adr/0018-reviewed-catalog-mapping-pipeline.md) | 保存カタログの候補探索と承認済み対応表の再生成を分離する |
| [0019](docs/adr/0019-chrome-extension-second-host.md) | Chrome 拡張はユーザースクリプトの第 2 のホスト束縛として出す |
| [0020](docs/adr/0020-chrome-web-store-submission.md) | 審査に通る形をテストで固定し、Chrome ウェブストアに出す |

ライセンス: MIT。観測データは店舗の表示を記録したもので、権利は各店舗にあります。
