# Changelog

<!-- markdownlint-disable MD024 --><!-- repeated bucket headings -->

Generated from commit subjects (`scripts/changelog.sh`).
Single source: the tag-triggered workflow publishes each version's
section as the GitHub release notes, so this file and the release
page never diverge.

## [v1.11.0] - 2027-01-02

### Features

- add vcc_search contextLines and port excerpt budget and seq-range fixes ([`7fd41ca`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7fd41ca292916e6a4093bc53d4c98ecc92efcac7))

### Fixes

- re-elide droppable rows after Phase B summary marker unshift ([`6932e14`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6932e142428b8a3ac2af960a45c93cf4f6e2f25b))
- align prove:checkpoints assertions with 1.8.0 framing strip ([`2749ff7`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2749ff71d18b7a49394908de4823fcb084974d32))

### Documentation

- add DSH L0 research handoff brief ([`d5d5fc5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d5d5fc54ff0f4491e839a4d29c22b1559bf5ad42))
- add DSH handoff for Phase B summary-marker cap overshoot ([`8390d7d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8390d7dbb4bc28a1adbf4876c7514c524446a21a))
- correct elidePriorCheckpoints default-off byte-identity claim ([`1746917`](https://github.com/jwitmann/opencode-vcc-compaction/commit/17469177b06c77953bf8f9f7236910a3a37b85d7))

## [v1.10.1] - 2027-01-01

### Fixes

- polish allOf validation, legacy receipts, and benchmark coverage ([`da6bbde`](https://github.com/jwitmann/opencode-vcc-compaction/commit/da6bbdeb9c4b7ba549dcee27bb87490bc728795d))

## [v1.10.0] - 2027-01-01

### Features

- add per-cut body-loss telemetry to vcc-status ([`1247940`](https://github.com/jwitmann/opencode-vcc-compaction/commit/12479404a0d71a6e6a40d74ad6461ff3f7776e15))

### Documentation

- archive B1 handles negative pilot verdict and evidence ([`f713811`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f71381158d34416f483ba0867906beaf3cafd0ca))
- close RLM subcall track as mis-scoped and record archive locators ([`0ad4830`](https://github.com/jwitmann/opencode-vcc-compaction/commit/0ad4830e3f96f7d93bb6018e470298ae139684c1))

## [v1.9.0] - 2027-01-01

### Features

- add contextChars tight windows to vcc_recall ([`22829eb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/22829eba3995f81f8c23d05df432eab5e56a6fb5))
- add vcc_search allOf cross-line conjunction ([`700df6f`](https://github.com/jwitmann/opencode-vcc-compaction/commit/700df6f72b8131c48350befa51fdeaf11a760610))

### Documentation

- add Direction C elastic working-view handoff for VCC Brain ([`476bd03`](https://github.com/jwitmann/opencode-vcc-compaction/commit/476bd03a9965187d8f101b7fde3512a9c130929e))
- mark Direction C delegated to VCC Brain ([`42b2501`](https://github.com/jwitmann/opencode-vcc-compaction/commit/42b2501ca1a0fb224cbb103c4d552922b2dea71e))
- record allOf live pilot LIVE_SUPPORT verdict and evidence ([`dba3c44`](https://github.com/jwitmann/opencode-vcc-compaction/commit/dba3c44abdd44bdca30a6fabf4b7d42f43ed1bbe))

## [v1.8.2] - 2026-12-31

### Fixes

- surface host error messages in projection and align Code Mode tool metadata and slice row filter ([`5a15edd`](https://github.com/jwitmann/opencode-vcc-compaction/commit/5a15edd9fb2247bb441a8d88b7cbcfce921fbd9b))
- match host projection for empty user and assistant rows in slice detection ([`d3e249a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d3e249a663ebeef91d26fa4f497426e3f759fce3))
- rekey fork seed snapshot entries to child re-minted row ids ([`26ab83e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/26ab83e2af79b71621fdf5525ed61906a313643f))

### Documentation

- deep audit of upstream OpenCode changes through HEAD 6208e25094 ([`8624193`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8624193f9bd655ae569a6732065a3f5db6ba68a8))
- close audited notes and correct background-precompute version framing ([`86c4ebe`](https://github.com/jwitmann/opencode-vcc-compaction/commit/86c4ebe3c012d3f3398936201b902c249aebd1a8))
- document fork seed re-key, Code Mode tool metadata, and error projection ([`0d921d8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/0d921d88bec2fafaa3d33a6fb7b93ea3ae922420))

## [v1.8.1] - 2026-12-30

### Fixes

- bridge host background-precompute slices without static native tail gaps ([`95ce145`](https://github.com/jwitmann/opencode-vcc-compaction/commit/95ce145ab17141c5c4be97e7d519620be1b53905))

### Documentation

- record snapshot payload retention study with pre-registered null verdict ([`bfb5019`](https://github.com/jwitmann/opencode-vcc-compaction/commit/bfb5019c204c5003d266f6d77df4ef4a697c4a06))
- record Phase 2b replication verdict and park payload retention ([`aa1d4b8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/aa1d4b8f851056b8ff98e3059e47140709484afd))
- record blind-designed density-budget retention study verdict ([`10acab5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/10acab5869279435b03e6610f9c9f60fee46b450))
- record exploratory equal-live-body comparator findings ([`fb5abfb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/fb5abfbeafaefc9b8838e6a77ced27311cb19b0e))
- record live density extension pilot verdict NO_SIGNAL ([`394cbd3`](https://github.com/jwitmann/opencode-vcc-compaction/commit/394cbd34868b8eb46f5f39ccd678884eb6e4ebda))
- record natural-repeat-demand exploratory findings ([`d656030`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d6560309afee9ab261dc433b590790488189767b))
- record pilot #2 hygiene-fail evidence and answer-key leak audit ([`3208abb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3208abb6bd192ae9857964fd7029b2832a2c161b))
- record sealed live pilot verdict and park payload retention ([`21af922`](https://github.com/jwitmann/opencode-vcc-compaction/commit/21af922c3192d1a2913844f466906634278370b8))
- clarify maxTokens vs toolResultExcerptTokens retention trade-off ([`f52e42e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f52e42ed599f20e3814fe2e36e8af31ee4fcc2da))
- record live afterSeq paging behavioral probe verdict ([`373064a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/373064a323fc4355997d6956045f7883325f9219))
- record Study 2 live afterSeq rank probe PASS verdict ([`2493117`](https://github.com/jwitmann/opencode-vcc-compaction/commit/24931178e20b50a0e3a2a64217e4f31d92f5d6f3))
- sync README and plan status with afterSeq live results and 1.8.0 ([`14ff9c0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/14ff9c0025358f9149d2e953d6fa56051220a932))
- diagnose v2.7.0 background-precompute keepID/native tail gap incident ([`db68510`](https://github.com/jwitmann/opencode-vcc-compaction/commit/db6851030b23099871cef4a79870a70a39388125))
- prominently recommend compaction.background false and document bridge tradeoffs ([`41f7438`](https://github.com/jwitmann/opencode-vcc-compaction/commit/41f7438736832e08d61389b90bc717b0e2983793))
- park cross-version precompute slice-gap evidence in notes ([`f00ddcc`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f00ddccb2f5bf98dc95974a4851eb4f480e660fb))
- note background precompute spans v2.5.x through v2.7.0 ([`5c33bc8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/5c33bc865a545e888af8ace3ae257083756ee88d))

### Other

- pre-register snapshot payload retention offline study ([`009dae9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/009dae90db4354615faac6d88cd003418dc334aa))
- pre-register payload retention replication study ([`8f89d3e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8f89d3e0705825334f232c7794149b6cf65fb4d4))
- pre-register blind-designed density-budget payload retention study ([`4c87e6b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/4c87e6bb4267e3de3fd301d22b7a9e31a9328c5e))
- add exploratory equal-live-body comparator script ([`da2574a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/da2574a9144c014eb77b72905c55344904ffe13b))
- pre-register live density extension pilot ([`4538003`](https://github.com/jwitmann/opencode-vcc-compaction/commit/453800302d829c4e9e109961dbe74d9398170c21))
- escape bash loop k in live pilot filler prompt ([`f9c0847`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f9c08473055397924d45b3cf0ffa54d2a6fc7172))
- add natural-repeat-demand exploratory replay script ([`7822f54`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7822f54831a25d05c06fc254783df840e9a42160))
- pre-register realistic-size live density extension pilot ([`30dfaef`](https://github.com/jwitmann/opencode-vcc-compaction/commit/30dfaefd20c84b7cfc557ed045b53c8467c5ae5e))
- pre-register sealed live density extension pilot #3 ([`68ed81a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/68ed81a21e4f6407ae0ba57eaa50453fae89d744))
- pre-register live afterSeq paging behavioral probe ([`8d393d4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8d393d48920feff2d81cb548579c87ab442ba773))
- pass server auth env to live afterSeq probe ([`4018e2f`](https://github.com/jwitmann/opencode-vcc-compaction/commit/4018e2f0d136d3dee8fb81e2ae1985cf91217aae))
- pre-register non-narrowable rank afterSeq live probe ([`222d7ca`](https://github.com/jwitmann/opencode-vcc-compaction/commit/222d7ca732326fb63f8fe5edd6f4afd204ea15c9))

## [v1.8.0] - 2026-12-30

### Features

- strip prior checkpoint framing by default while keeping prior body entries verbatim ([`6681af0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6681af0d1e7408d3aec2d2184f3c30669bac98d2))

### Documentation

- add checkpoint body survival and budget investigation ([`2681f1a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2681f1a2e7e5b6cf5be6ad92e3c85c3f17741523))
- document default prior-checkpoint framing strip and survival follow-up ([`23d85d2`](https://github.com/jwitmann/opencode-vcc-compaction/commit/23d85d2a03d2a19d63262803acde04f6c3e562df))

### Other

- add offline checkpoint body survival replay analysis ([`6458ffa`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6458ffa09a2b4c747c472508ab772c022c4de79c))

## [v1.7.0] - 2026-12-29

### Features

- add afterSeq cursor paging to vcc_search with exhaustive page receipts ([`aee73cd`](https://github.com/jwitmann/opencode-vcc-compaction/commit/aee73cd6564dc87e28a0b45ba7f6270cbf226aa6))

### Documentation

- research Penro Loop concept borrows with offline study ([`b5124a3`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b5124a33fea20deef324ad270c5eac16c2eca8ba))
- note Live Compact v1.3.0 Penro integration provenance ([`8969a33`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8969a3379a4fae7936403bbd91b2a46df195c913))
- record upstream side-thread and tool-update watch notes ([`888eb4c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/888eb4c2029942cba48abb4716c8719b766e3173))
- add lossless context survey and DSH vs OpenCode research fit ([`2d20abf`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2d20abfb71a6e1006fb3337e49dd454959c21f1f))
- scope lossless survey to L0-L2 and drop L3 research tracks ([`98a7368`](https://github.com/jwitmann/opencode-vcc-compaction/commit/98a73686e02cc89d4a8b1d1b3a131ced84a0562b))
- align survey custom-event guidance with DSH plugin practices ([`a5114b8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a5114b8ebac8a4894f8c4a051481de045614d67f))
- add read-path paging and payload retention plan ([`425d988`](https://github.com/jwitmann/opencode-vcc-compaction/commit/425d988c549ac3510a91c83e0aaeff064e15c40e))

### Other

- pre-register stock-cap cache A/B pilot ([`02923c8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/02923c864514d7099b118efa7b65d79aa09a590a))
- record stock-cap elidePriorCheckpoints live cache A/B results ([`7372adb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7372adb1e1c0cc54012f9eb8aab321e9911efd60))

## [v1.6.0] - 2026-12-29

### Features

- window long-line search hits and add query/offset recall seeking ([`a2b609d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a2b609d741ac62ae1a18daf185bbce1db6b87fc3))

### Documentation

- clarify checkpoint query/offset paging and next-offset wording ([`575b423`](https://github.com/jwitmann/opencode-vcc-compaction/commit/575b423524578a9edd13e06ab7468b7bf4d5889b))

## [v1.5.0] - 2026-12-28

### Features

- add opt-in elidePriorCheckpoints and pinned checkpoint recall ([`4df806f`](https://github.com/jwitmann/opencode-vcc-compaction/commit/4df806f7818aaeb90ec37647bdf74b05dd24f719))

### Documentation

- record pi-tuck 1.19.15 to 1.21.1 review with no new borrow ([`47e80c7`](https://github.com/jwitmann/opencode-vcc-compaction/commit/47e80c75f1f257fc398f287328c7ff98bd2861db))
- correct cap-drop checkpoint recall comment and clear NOTES.md ([`9db3ae4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/9db3ae4861dad1ad55989cbdb5310cb3c8a9ae3f))
- record elidePriorCheckpoints live A/B pilot PASS ([`d302963`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d3029639551d39aaa4bdae153743e0c796443e4c))
- cross-link live A/B result and add enable note ([`24c542c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/24c542cb2f5339ea6b275ad0b9bacedbf734879b))

### Other

- pre-register elidePriorCheckpoints live A/B pilot ([`b3f7c76`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b3f7c769989483092b5848784132a4316b0f83db))

## [v1.4.0] - 2026-12-27

### Features

- add read-only parent snapshot recall fallback for seeded forks ([`b1ccd95`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b1ccd958226e1b83d712cd19c463c165b16c1876))

### Fixes

- consolidate expired-recall receipts and drop re-compact advice ([`96ad8d7`](https://github.com/jwitmann/opencode-vcc-compaction/commit/96ad8d74cc3820d8e0884c6b2b1d42ed17c5324e))
- abstain on truncated parent fallback recall to keep provenance exact ([`91b9f23`](https://github.com/jwitmann/opencode-vcc-compaction/commit/91b9f23e03a795406a14d364583a679054f6ec55))
- keep small-cap snapshot retention in newest order without seq churn ([`dd89667`](https://github.com/jwitmann/opencode-vcc-compaction/commit/dd89667017f6913450a1623b22d3d57014b46f96))

### Documentation

- plan recall recovery receipt and fork fallback borrows ([`41d74be`](https://github.com/jwitmann/opencode-vcc-compaction/commit/41d74be669a8b0fe7c90b1da1236c774bd431a17))
- pre-register expiry-receipt A/B pilot and add guarded harness ([`e4722b4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e4722b4fe4fdd7d25aefae1082e3f3604ac568ba))
- record null behavioral result for expiry-receipt live pilot ([`031dddf`](https://github.com/jwitmann/opencode-vcc-compaction/commit/031dddf4e32f11d052d1b7b6942baa7b5a04275c))
- document fork fallback recall and close borrow plan records ([`1c14e17`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1c14e17300f2e733f57d54373f3a7fbb97be388a))

### Other

- add pre-registered fork parent-fallback mechanism probe ([`12e4156`](https://github.com/jwitmann/opencode-vcc-compaction/commit/12e41566cc5f81472be8e75d0d0659f12b030b1e))
- re-pin fork fallback probe treatment arm to reviewed fix commit ([`dbe7fbb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/dbe7fbb0614dc7c32beb8bb66fd8781ce6c0cf51))
- fix probe attempts reference error found in first live attempt ([`151f77c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/151f77c6d4a7b53ba8a9d09dfc5bf5ab931d50a0))
- record live fork parent-fallback mechanism probe evidence ([`5d4176b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/5d4176b4d1602e55f4995873d9255714f743e4e1))
- remove unused trial parameter from pilot canary helper ([`7a96f4d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7a96f4dce5077637f012ae43fd581fe3aa59b51d))
- make expiry pilot dry run independent of removed worktrees ([`c266ff9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/c266ff96715f840042ed6eeecbe7e16d00bde601))

## [v1.3.0] - 2026-12-26

### Features

- report kept-tail tokens in cut stats and add G3 offline replay ([`314e185`](https://github.com/jwitmann/opencode-vcc-compaction/commit/314e185331e8d053343e7d0269cf963fbc22abf1))
- default keepTokens to 2500 and snapshotMaxMessages to 500 ([`e4d5d45`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e4d5d45f34e4308e5a20adda5a29454256ee4b0c))
- default snapshotFullPayloadMessages to 60 and add unconfounded live recall proof ([`8569879`](https://github.com/jwitmann/opencode-vcc-compaction/commit/856987915d02768aaa5c5e8d57bde68e550055b6))
- clarify recall tool descriptions and add guarded live probe harness ([`82c8ce8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/82c8ce801b6c45065e2a221cc4bf49c2c632b65d))
- report recall horizon in vcc-status and align missing-snapshot replies ([`597aaed`](https://github.com/jwitmann/opencode-vcc-compaction/commit/597aaed98c8bd663059addc1fe7d31c87dab2b6d))

### Documentation

- record live Tier A canary recall and token-cache verdict ([`ab33dd4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/ab33dd4a65da09a274123f960110eb2e56aa648b))
- add dated telemetry correction note to Tier A verdict ([`7fda5d0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7fda5d0ad8245ed9d750c25995fedd26ca491b16))
- synthesize pressure and recall-horizon tuning arc and audit pre-registered protocol ([`5ffdced`](https://github.com/jwitmann/opencode-vcc-compaction/commit/5ffdced2b9d75e13f41b8353b3e939dba10fc935))
- retire obsolete dsh-compaction-vcc 1.0.2 upstream proposals ([`57ecc51`](https://github.com/jwitmann/opencode-vcc-compaction/commit/57ecc51aa5025314663452bbc7b096a2f7d4925d))
- remove cross-repo items from parking lot ([`1554e0b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1554e0bc22aadae0887e51fb5cf2f1723a69ce70))
- refresh VCC-3 status ahead of release ([`f4f095a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f4f095a3f0fbdea40099cd07696ee8a8678aaa91))

### Other

- prove offline recall losslessness and extend G3 tail-budget curve ([`d8b80f8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d8b80f81cbe4f8a9a0e1b309e93e37b0929d6906))
- add offline snapshot payload-horizon benchmark ([`efb5887`](https://github.com/jwitmann/opencode-vcc-compaction/commit/efb58874a7a065496022c6b19962985a92c7aa55))
- update stale keepTokens label in wiring selftest ([`21ea841`](https://github.com/jwitmann/opencode-vcc-compaction/commit/21ea8410d10a484a155a1502dc87b2f580b58937))
- label superseded keepTokens and snapshot regimes as former defaults ([`11b3156`](https://github.com/jwitmann/opencode-vcc-compaction/commit/11b315690a7adaecc5046b9466bfa103a01a9193))

## [v1.2.1] - 2026-12-26

### Fixes

- strip OSC sequences in sanitize and harden recallSession fallback ([`2f600e0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2f600e0dc5e57ba308af356d73b94737b2acf0ca))

### Documentation

- record engine deviation note and upstream OSC/recall proposal ([`64c7224`](https://github.com/jwitmann/opencode-vcc-compaction/commit/64c7224a1d8881a9b7975df1adb76997fedd6531))

## [v1.2.0] - 2026-12-26

### Features

- add opt-in keepTokens tail budget and window-scaled maxTokensRatio ([`19a3ab8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/19a3ab8507d246b57c6a375b1ab909d59ec82834))
- enable keepTokens and floor-guarded maxTokensRatio defaults ([`63c9375`](https://github.com/jwitmann/opencode-vcc-compaction/commit/63c9375ba52203d6ec13efd231a71e5e5260c9b3))
- default checkpoint cap to static maxTokens while keeping keepTokens on ([`86f47c8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/86f47c8d7ac7ff431d862af9283c78f721426409))
- cache model context windows for opt-in maxTokensRatio lookups ([`7a3e718`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7a3e7184c384538ffb1ea33f56de739b43fcbe22))

### Fixes

- keep whole-history keepTokens budget from forcing cut zero ([`2014cce`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2014cce37bcddb830b15f48a9591a598c309f24f))

### Documentation

- add context-optimization plans for VCC, VCC Brain, and upstream DSH ([`2b5c5c5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2b5c5c55737e1ec8a5f93503ba01fb8c02bbf9b3))
- correct VCC Brain plan against existing coexistence contract ([`b44885d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b44885daadc810e159ecfd6a3791ad69e1d8aafb))
- add OpenCode pressure policy and pre-step pruning design proposal ([`4ac400f`](https://github.com/jwitmann/opencode-vcc-compaction/commit/4ac400f34e29460b85b7333d57a91f73bd0f2071))
- align pressure design with VCC Brain ownership and add proof gates ([`ace4f2b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/ace4f2be4518ae2012c002b0bb122da6282f8ed3))
- retire superseded VCC Brain context-optimization plan ([`45c564d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/45c564ddd5f02c2f702580d07aaeb1cb7ceccc66))

## [v1.1.0] - 2026-12-22

### Features

- report saved percentages in vcc-status cut history ([`d6aca0c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d6aca0c28d69fa49ebc389cd423bde3d6d98c2cf))

### Documentation

- plan host session-history access adoption ([`710aef8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/710aef850a8aeee97c5ec0812e188270e88570c0))
- plan DSH parity for >50-message history ([`9e51e75`](https://github.com/jwitmann/opencode-vcc-compaction/commit/9e51e758b7c1155ecd4831d429db9b667974e6b5))

## [v1.0.0] - 2026-12-22

### Fixes

- harden host 2.6.6 compatibility ([`581e3ea`](https://github.com/jwitmann/opencode-vcc-compaction/commit/581e3ea87e5944cd938f3063be005256309aa3c4))

### Documentation

- add search hardening options reference ([`81d384c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/81d384c94d62ced8263c0de6369edd843c00ef9b))
- note host native TUI compaction fold ([`8caca7a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8caca7a7ba8eb6499f0cace0fbe14cd8e307f95b))
- record host 2.6.6 compatibility validation ([`871218f`](https://github.com/jwitmann/opencode-vcc-compaction/commit/871218f5f40783654ad7251827b557a2923b067f))
- refresh host notes and release validation ([`01e396e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/01e396eaf0ad87622e60cd842172926c9c528f54))

### Other

- refresh host plugin lockfile to 2.6.6 ([`f0ead78`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f0ead78223edcde8338bd1de40bbcc867f88c7c2))

## [v0.10.0] - 2026-12-20

### Features

- seed fork snapshots and quarantine untrusted inherited pointers ([`e41a41d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e41a41d3496cae83deae1e041e5da0ba52ce8249))
- seed latest-row forks from proven active branch ([`a918f82`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a918f82ae560e29ce2d17cfeded603bf6321b9be))

### Fixes

- inherit compaction switch across fork sessions ([`250933d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/250933d0e724f430d86b864fa5eb51b273e24b3e))

### Documentation

- note live-compact pin 1.1.22 and reviewed range 1.1.16-1.1.22 ([`0c8a6d2`](https://github.com/jwitmann/opencode-vcc-compaction/commit/0c8a6d222c295c8bf277378f16bd1c1b9d622cbe))
- note pi-tuck 1.19.x review (no new borrow); park fork-seq check ([`65383b5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/65383b59e8c476993001658bc39599d3e086b8a2))
- design fork/transfer snapshot seq namespace seeding + quarantine ([`fdf2ebd`](https://github.com/jwitmann/opencode-vcc-compaction/commit/fdf2ebdf6deeea4ebf717e57397fcd48d9c37ca4))
- record fork namespace live-validation verdict ([`8aaa5db`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8aaa5dbb316d96caa534bd66bf77932ac439b7dc))

## [v0.9.3] - 2026-12-19

### Fixes

- claim last-resort excerpt budget for tail first ([`36c3d80`](https://github.com/jwitmann/opencode-vcc-compaction/commit/36c3d808f2d8f025f3eb009af8c0ba7aab83281a))

### Documentation

- note fail-open error rows in tail-cut cap floor ([`bdcfaf3`](https://github.com/jwitmann/opencode-vcc-compaction/commit/bdcfaf319b3b5079dd74c3a4bd442e28c72b151a))

### Other

- ignore local root opencode.jsonc ([`fab9743`](https://github.com/jwitmann/opencode-vcc-compaction/commit/fab974334ed8814d27777ab8ebc5eb37c1ee89c0))

## [v0.9.2] - 2026-12-19

### Fixes

- cap last-resort excerpt via filtered projection (upstream PR #3) ([`b67a9ba`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b67a9baa3f8ddf8426b4ef7a8e6f2b08aae3fc7a))

## [v0.9.1] - 2026-12-16

### Features

- add frozen fidelity round-trip suite ([`0b061d9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/0b061d9f31bedc93aac926cb9c5439a94eae6f04))

### Fixes

- inherit compaction switch from ancestor sessions ([`eed2fb5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/eed2fb531025fc1be143368f81d5828800efd4d9))

### Documentation

- forbid all remote mutations without explicit user action ([`a1c1e86`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a1c1e862c08f87947bad2a067fcea3c9d4998027))
- record paging-alternative evaluation with pi-tuck credit ([`5a9c958`](https://github.com/jwitmann/opencode-vcc-compaction/commit/5a9c9587b83046f7f7ec5e09356ba4ebbdc8e719))

## [v0.9.0] - 2026-12-08

### Features

- durable recall seqs with fail-closed retention and model tools ([`3760dc9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3760dc96941fdef885ef41514e910cbf966a3953))

### Fixes

- preserve keep tail in native compaction windows ([`c21aa03`](https://github.com/jwitmann/opencode-vcc-compaction/commit/c21aa035e9cabd0c2e28e8feb42bf5b93c6b420b))
- harden snapshot and adapter data integrity ([`55a3c67`](https://github.com/jwitmann/opencode-vcc-compaction/commit/55a3c672e300b04a8135a126deb1c559b1ea9858))

### Other

- include wiring and retention gates in release validation ([`6f5d5d6`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6f5d5d6ee091a327411b7b13c4f16a8c2d049408))

## [v0.8.0] - 2026-12-06

### Features

- expose snapshotMaxSessions (default 20, measured) ([`02025a5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/02025a59db302ea4a4cda9b4c6169c55da55ef32))
- head+tail text excerpts under shared budgets (D) ([`df6f137`](https://github.com/jwitmann/opencode-vcc-compaction/commit/df6f1373f314989269bdce4acbc83c5fd6cd2363))

### Fixes

- shield checkpoint tail from cap truncation ([`8a3b18e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8a3b18e0007c4ec02965ec76694e473beb8c67c7))
- narrow replay detection, cross-boundary pointers, status tailProtect ([`03a25ae`](https://github.com/jwitmann/opencode-vcc-compaction/commit/03a25ae2d748e58cc33906fd927084695a389d17))
- bound seen cache with LRU, keep elision markers past Phase B ([`e303367`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e303367497f1521a3ab0706431d73e6c22046ad8))

### Documentation

- refresh live-compact pin to 1.1.14, note 1.1.15 withdrawal ([`4eeca1e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/4eeca1e76a238f67444b448b95a90fdae2d40f2a))
- record tail-commitment compaction incident and sibling comparison ([`1e70098`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1e70098c8a1fb17f8fb7f4c906f9c9d12529bd98))
- expand tail-fidelity incident with options review and solution reasoning ([`e310bdf`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e310bdf88dd50204d8022bec5485b7b6145deaa9))
- fix stale example rev, note golden deviation, park two review findings ([`eac7372`](https://github.com/jwitmann/opencode-vcc-compaction/commit/eac7372adc3652a990281de5965886d46e32db6c))
- record truncation-shape evaluation outcome (A vs D) ([`91f280f`](https://github.com/jwitmann/opencode-vcc-compaction/commit/91f280f60ff186544f835cd89c28cf3925b3062a))
- park plugin-console observability gap ([`7eed3f6`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7eed3f629a49d3e28c99fe0ee6ed5dffb97107a2))
- sync status, example rev, research index with shipped behavior ([`2d24012`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2d24012f71f0b33294013ff98dda335159bf4bea))

### Other

- log snapshot cache evictions ([`a955007`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a95500759e81a872ef6a89ee75584134982a61b6))
- pin textless last-resort fallback ([`f0f78b9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f0f78b9cab35dd9ac24e728069871bdf3bbca4f4))

## [v0.7.1] - 2026-12-03

### Features

- default elideCheckpointInjectedBodies on ([`1659042`](https://github.com/jwitmann/opencode-vcc-compaction/commit/16590428222b5ddb915464d6ad2e8417053b3528))
- translate collapse markers to English ([`1cb4aa2`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1cb4aa26158a94719cd454eac2466579884fd3d6))

### Documentation

- credit true upstream lllyasviel/VCC ([`d5019c8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d5019c8b7a47ed3ae7266cf78a6bd05dec1d698f))
- record marker translation in plan status ([`2a6406d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2a6406d91c1970f5e17063934db4778f802ac638))

## [v0.7.0] - 2026-12-03

### Features

- add pre-publish clone checker (release gate, threshold 8 lines) ([`2ef7940`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2ef7940956d9b38d9a26aa0daff93be3574bcb36))
- lint JS/TS with Biome in gate and CI ([`823a02c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/823a02cdd894711fc645dbbfa0060e2cc5be573e))
- wire unreachable engine knobs (4.1) and checkpoint ordinals (4.2) ([`42e9673`](https://github.com/jwitmann/opencode-vcc-compaction/commit/42e9673efbc6faafe028585da09fd2804d5f1000))

### Fixes

- engine Batch A+B correctness and hardening (8 items + vectors) ([`6834b05`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6834b05af96c9602c06e6b8b556d9ab172885fd9))

### Documentation

- record deny-list rationale on adapter unknown-part default ([`01f1d88`](https://github.com/jwitmann/opencode-vcc-compaction/commit/01f1d88b655d5fc0889f7555f7afb50fb97f5db5))

## [v0.6.0] - 2026-11-25

### Features

- cut history in /vcc-status and retention benchmark gate ([`1955ebd`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1955ebd4074db249901e51c791adaac8061094d4))

### Documentation

- sync layout and research index with retention gate and collapse work ([`3def655`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3def6555f5ad72264d496be5d8b63b5b0404e7c2))

### Other

- alphabetical import order for formatAge in selftest ([`d383541`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d383541f89dd2082e1fcacc98c5bf1ae770ece0e))

## [v0.5.0] - 2026-11-24

### Features

- collapse TUI checkpoint row via one-line summary + native window ([`0f00bfa`](https://github.com/jwitmann/opencode-vcc-compaction/commit/0f00bfa538471e3d4ce9d9b4ac13fb56b1d12218))

### Fixes

- absolute plugin path in examples harness so shared server loads it ([`8a99012`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8a99012c14811ceb7a3b04f594abcf69cae68293))

### Documentation

- research TUI collapse options, native.messages window is the seam ([`f9089e0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f9089e01a7db8b96966ce340009ab1d7472cedde))
- live verdict for collapsed checkpoint emit (manual compact, chained verbatim) ([`222691a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/222691a2fa9e21598e258b54e6702faac25a6155))
- sync README with collapsed-checkpoint emit (summary label vs checkpoint payload) ([`e4755eb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e4755eb4c56b9d54c6b289e503f9b40f6ee27529))

### Other

- correct validation job name ([`3a169e6`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3a169e6b4b1754d9cc7d0bbda6e6f8d6ba07dcb9))
- ignore local Brain partitions ([`31bbc13`](https://github.com/jwitmann/opencode-vcc-compaction/commit/31bbc13e2151c6121b382400912ec88b87f5e85f))

## [v0.4.0] - 2026-11-22

### Features

- asymmetric tool-result cut (error budget, success pointers, fail-open) ([`733cad4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/733cad4bab1da42ed00fb6afa96a810c5156808d))
- per-session compaction on/off switch (/vcc-compaction) ([`a6b9dbc`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a6b9dbcdbe838e55499522a5895506748a696b6f))
- stamp engine rev + config hash in metadata; validate outcome before install ([`3fd7beb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3fd7beb9f98fd3b638e0c292df6b5037d74afc01))

### Documentation

- Live Compact pilot verdict (cutter never engaged, 6/6 both sides) ([`3a0d82b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3a0d82b7431a2e4b9f1cff3c0d1bb6d658f4c8c0))
- harness-bias caveat on Live Compact verdict (99% buffer starves 20k trigger) ([`762c12f`](https://github.com/jwitmann/opencode-vcc-compaction/commit/762c12f9228135b8c0539e125c2eb1696724aee3))
- fairness audit on Live Compact verdict (tilted harness, scope the never-fires claim) ([`8842f4e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8842f4e7437d3dc80c84666d73e96e921799da50))
- Live Compact engagement probe (tuned trigger, still zero engagement) ([`1f1871e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1f1871e741d77f2abd620ff868861a8bb49cab77))
- mark live-compact pilot complete (fix stale running status) ([`fcc3296`](https://github.com/jwitmann/opencode-vcc-compaction/commit/fcc3296a5449bd230366a0d5cdadf1616a69b3d9))
- badge row (npm, node, MIT, CI, OpenCode V2) ([`4be0da0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/4be0da03415f5f8d78f66c96a0b590aaf602d524))
- live checkpoint-degradation audit verdict (native-over-VCC missing, control 4/4) ([`a288dbd`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a288dbd378aeb265ec0751bbb9c1d7df11420a56))
- asymmetric-cut draft design + parity-lock vectors (no behavior change) ([`7a822d9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7a822d961d6b36962bb1c89bdfa5f0fe492bb602))
- close prefix-cache floor as investigated, no change ([`c42c108`](https://github.com/jwitmann/opencode-vcc-compaction/commit/c42c10851b7d68871aa6df393c6a2160cde3178f))
- sync command counts, close item 4/6 standing-list entries ([`6465b4a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6465b4a1c105cd6d74f5c86ba7ae3d889fdff55d))
- collapse non-applicable skip list to one line ([`db69564`](https://github.com/jwitmann/opencode-vcc-compaction/commit/db69564020d5b533d549268019da5b9121fb9efc))
- record profiled cost shape in Performance section ([`dc04c2c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/dc04c2c5c30432558b0f6457988f2f16763d339d))

### Other

- checkpoint-degradation audit vector (verbatim survival, ours + native) ([`90542b8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/90542b860913e8cec12ded46c1666de96ac6310e))
- length-density guard before tokenization in over-budget checks ([`9cf49f8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/9cf49f8be2b4152f873a248132bef926c1e426a3))

## [v0.3.4] - 2026-11-21

### Features

- append-mode snapshots with retention bound (K=50, payload aging, config) ([`b3279eb`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b3279eb98cb0838dc61418ca51511c8d4b73ed25))

### Fixes

- warn on compaction-hook abstain; docs: resolve round-5 host-template interleave cause ([`f6fb2d3`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f6fb2d321838071a1a8f698f8fad72a454d0e276))

### Documentation

- sync version references to 0.3.3 post-release ([`8e2e97e`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8e2e97e5558362a07d17c8df156fc5f860dca8d9))
- sync stale v0.3.2 status ref to v0.3.3 in README ([`5b78508`](https://github.com/jwitmann/opencode-vcc-compaction/commit/5b78508b2607bb15e646d39cdc905030604e46e6))
- drop hardcoded versions from README, changelog owns them ([`3dc74c5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3dc74c5dec8ac4cbcedbd7c85064b4806d5989f0))
- full README audit, fix 8 inconsistencies vs code and host docs ([`1542d20`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1542d202360c35eb66ec076e4402442fe4277f2b))
- resolve parked notes - bench script, research index, version-free AGENTS ([`7d66271`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7d66271f30f3526796ba2b3731f61e38e62be969))
- V2 comparison plan (compaction-model main event, borrow list) ([`d782be9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d782be9f469b92f389256e51a68ef153ed5df7e9))
- cite DCP manual-mode precedent for on/off switch ([`b478f2c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b478f2cc8c7a80441909ea0a033b998fa106ba6f))
- note claude-code is an in-OpenCode plan route ([`c981cea`](https://github.com/jwitmann/opencode-vcc-compaction/commit/c981cea4e6b28a3951caae7f7d2d58c32dd33dcc))
- drop cap-scaling and dry-run parked items ([`dc14602`](https://github.com/jwitmann/opencode-vcc-compaction/commit/dc14602161d14b70a771b24ad2ccb563b44c9bc1))
- add standing board to V2 comparison plan ([`6d131f3`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6d131f3540afdc5103a30adc6fa4467867255c54))
- single-contender comparison plan ([`d9162da`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d9162dad16481d9e968c4186dada93ed1a6c31d9))
- pilot prep for VCC vs compaction-model fight ([`133cb41`](https://github.com/jwitmann/opencode-vcc-compaction/commit/133cb41ffaf33bf8d6b0f1ca2405abe02d1a9732))
- pilot void verdict, plugin load blocked in sandbox ([`779f64a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/779f64a346eefe472bfac8fc16efb4f884bb8995))
- pilot round 2 baselines (absolute harness, default summarizer) ([`301cee0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/301cee0f00fb8bd6dc7f5f5cf68ade08670301ca))
- pilot round 2 running, warm-load proof ([`93ca73c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/93ca73c1e9b0b790b042df62e1f65216af327876))
- round-2 pilot verdict, both plugins genuine ([`284ce00`](https://github.com/jwitmann/opencode-vcc-compaction/commit/284ce003b0d4aa7b8892d10c7a24a165b9941f28))
- round-3 rematch verdict, fire-point asymmetry is noise ([`a75dfe5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a75dfe57997e99fa93da6e1022f639ddb68b245c))
- round-4 prefix-recall gap, snapshot covers live tail only ([`1053ee0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1053ee0dbf91810cc4702192503ced80386bfd93))
- dated correction (retention bound) + live merge verification ([`06086be`](https://github.com/jwitmann/opencode-vcc-compaction/commit/06086be396088e1c2d62e4bec31caee93bc636d0))
- round-5 multi-cycle needle-survival verdict (VCC 11 rows vs model 4 rows, both 4/4 continuation) ([`99396aa`](https://github.com/jwitmann/opencode-vcc-compaction/commit/99396aa2b4ae3e4324bf8942bf73abc7e8e2ae29))
- note upstream boundary (keepID/abstain/store are ours, engine is verbatim) ([`7a4f1ca`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7a4f1caa9e87110f189872d1202e88645f8b7003))

## [v0.3.3] - 2026-11-21

### Fixes

- sessionEventAt legacy miss returns undefined, not a wrong event ([`bde85b8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/bde85b8fa686cfff5ee43e68b8c9269a91095f9e))

### Documentation

- fix release.sh validation comment (engine-sync gate is gone) ([`94342ba`](https://github.com/jwitmann/opencode-vcc-compaction/commit/94342baa4c7c7c68597cb392bd829acaac4cf0e4))

### Other

- root-as-package layout, single README, one engine/ ([`1bd8634`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1bd8634b4de1dd16393575e10ec22ac841dcc633))

## [v0.3.2] - 2026-11-20

### Features

- wrap compaction summary in single collapsible details layer ([`b8f3185`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b8f318509ed5363bf906a49deba004d4b184fef2))

### Documentation

- live verdict for collapsible checkpoint wrapper ([`8b03ac3`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8b03ac37cf14b7fbf74330e30bfe2915da61984e))

## [v0.3.1] - 2026-11-20

### Features

- host-native toast attribution via sessionID; dialog broadcast declared ([`7a8b040`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7a8b0405bc2b26c63cca974b5b5084a6b83c9303))
- snapshot >1MB write tripwire with interim real-density note ([`d83c408`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d83c4087c300518ee2b2efb41874346991408e82))
- queryable O(N2) watch stats per session (vcc-stats key) ([`e421c02`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e421c026220e5963b5ceb84f310467c5ecaf3d6d))

### Fixes

- remove stray ternary colon breaking host plugin build ([`526e0a3`](https://github.com/jwitmann/opencode-vcc-compaction/commit/526e0a3f5c04280411f566b69712f2dd14810b50))
- searchSnapshot index-0 hole steals no hit slot or budget ([`49587c6`](https://github.com/jwitmann/opencode-vcc-compaction/commit/49587c6fd95c55bc9f1754991b45087dba491878))

### Documentation

- sync version references to 0.3.0 post-release ([`10a5f17`](https://github.com/jwitmann/opencode-vcc-compaction/commit/10a5f179af276d6ac6186547b6534d32ed03e1ba))
- post-session O(N2) revisit — tripwire suffices, incremental parked ([`7e911aa`](https://github.com/jwitmann/opencode-vcc-compaction/commit/7e911aa913c81850047f8628c6a3e44cc437693f))
- record seq-semantics resolution as dated correction note ([`b4aac47`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b4aac479eb8b4326158dfac68d988801f203ede7))

### Other

- skip redundant snapshot rebuild in compaction hook ([`d8f6de7`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d8f6de77d6597733c63b9517fc3d97240d750ec2))
- publish via npm Trusted Publishing (OIDC), drop NPM_TOKEN ([`55d4c2d`](https://github.com/jwitmann/opencode-vcc-compaction/commit/55d4c2d3f2f07877379249a2cbd2c94f855f9aaa))

## [v0.3.0] - 2026-11-19

### Features

- RPC event-push reply bridge with TUI companion; real-repo workspace ([`9d751c9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/9d751c9d0cecc87c075e17059632b4064d4a7ddc))

### Fixes

- wake-free command replies via synthetic resume:false ([`e1450ad`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e1450ad1ff88845158d21fc28d65de5fb4e46074))

### Documentation

- record TUI live proof; sync release script to workspace gates ([`5515776`](https://github.com/jwitmann/opencode-vcc-compaction/commit/55157763e134a7aacb18c0d0ddc65d33cdfee249))

### Other

- wake-free command replies via synthetic resume:false ([`05d7ba5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/05d7ba5c779f4983093cc054af6e52f19473ef00))

## [v0.2.0] - 2026-11-19

### Features

- snapshot store for vcc- commands (Phase 1) ([`74c268c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/74c268c4b78c7ec4557666e9a5291b3ec01246b0))
- wire /vcc-recall server command (Phase 2) ([`2f602e6`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2f602e6153a02531824e48cce8340a101fc1871f))
- wire /vcc-search + /vcc-status server commands (Phase 3) ([`63f2bf4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/63f2bf47af2ceed5be3a8844927503eeb0b6ea20))

### Fixes

- Effect v4 compat (catch/catchCause) + repair vcc-status chain ([`526f19a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/526f19a2ceca0773dcc07c535b36827ae7774e24))

### Documentation

- curate v0.1.0 changelog into ODF buckets, adopt conventional commits ([`e364566`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e364566bbab7ac4f1b334d4cd43389b1aa1cb8d9))
- plan vcc- commands for 0.2.0 (snapshot-via-hook) ([`560b563`](https://github.com/jwitmann/opencode-vcc-compaction/commit/560b563a4af5e144dc6fc356ac7c26c2bc1a35e8))
- document vcc- commands for 0.2.0 (recall/search/status, snapshot-via-hook) ([`0f0a6ab`](https://github.com/jwitmann/opencode-vcc-compaction/commit/0f0a6abdf628fa3afaeb2512a8a9c6a3cae82a3f))
- live proof verdict for vcc- commands (0.2.0 code) ([`2c2e27a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2c2e27ad8d97b56449d5cc09aef14b8409b178aa))

### Other

- fix validation comment (engine-sync, not evidence gate) ([`a3234c4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a3234c4789a149e98466d2042dfad96667870889))
- push only the release tag, fix validation comment ([`f02a07a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f02a07a23a515ce3ed29219fff97c044056b911c))
- generate full-history v0.1.0 section from commit subjects ([`ee32ed6`](https://github.com/jwitmann/opencode-vcc-compaction/commit/ee32ed6bef1622f2044e3c5b36a8039e87b0a7b0))

## [v0.1.0] - 2026-11-19

### Features

- Implement Branch A/B compaction probe hook ([`b021e91`](https://github.com/jwitmann/opencode-vcc-compaction/commit/b021e9135e34e4ec5bb7bffa04648fc8f231f5b9))
- Live Branch A/B runtime probe: PASS (marker persisted, keepID tail works) ([`37e74f0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/37e74f0805b4431a0ea06f3f19850fc1a3d2af1f))
- Compiler stage 1: tokenizer + budget primitives (verbatim port, self-tested) ([`ef01b9b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/ef01b9b857a032611abf62321584b92b778d30d1))
- Compiler stage 2: region compiler (verbatim port, self-tested) ([`69eb127`](https://github.com/jwitmann/opencode-vcc-compaction/commit/69eb127671a8ac7f94dbe77156a76cdbf1dcf1e1))
- Compiler stage 3: recall core + session-compat (verbatim port, self-tested) ([`3b389c2`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3b389c2521a8f7024c70ac98ae4534c769bce424))
- Compiler stage 4: search core (verbatim port, self-tested) ([`a32a5b9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a32a5b9cc71dce6c365a423b17217642f9616df0))
- Valid plugin opencode-vcc-compaction 0.1.0: Effect-direct hook + adapter (unit-tested, live-verified) ([`3c3e807`](https://github.com/jwitmann/opencode-vcc-compaction/commit/3c3e8076ae523391dcf3e796210d2fadc4b6d8af))
- Vendor engine into vcc-plugin + CI publish flow ([`aed56e9`](https://github.com/jwitmann/opencode-vcc-compaction/commit/aed56e9e99db38d8c79ffb5f1966d819a61afa48))
- Product-repo reorg: archive probe workspace, examples/, rename package to opencode-vcc-compaction ([`4079e0b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/4079e0b8cab464d8a683f254d42b47d7e53db444))

### Fixes

- Review follow-up: drop redundant header line in tokenize.mjs ([`1f10abf`](https://github.com/jwitmann/opencode-vcc-compaction/commit/1f10abf5193b22827cf864f651dea808bfd0a674))
- Plugin review follow-ups: contiguous seqs, guarded hook, buffer doc sync ([`180474c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/180474cb442a2347c664ac5257c18af52236837a))
- Revert bogus no-Effect rule (misread owner intent) ([`466d1f2`](https://github.com/jwitmann/opencode-vcc-compaction/commit/466d1f2f0c664f7870f5f5982be79473585c9fda))
- Harden engine-sync gate (review findings) ([`dc50338`](https://github.com/jwitmann/opencode-vcc-compaction/commit/dc503388e281c543bbdfe3bf6a2bb89e73d0278d))

### Documentation

- Organize durable docs under docs/ (typed layout) + verdict ([`81daf53`](https://github.com/jwitmann/opencode-vcc-compaction/commit/81daf534d454be7d77ae36a03925a82d2368e569))
- Resolutions stay in this repo (docs/research), no fold-back ([`e33fffe`](https://github.com/jwitmann/opencode-vcc-compaction/commit/e33fffe989b25cc1a5c62b13030c960bce9747ec))
- Port finnomena guidelines: NOTES.md parking lot, ask-first, plan compliance ([`56a05de`](https://github.com/jwitmann/opencode-vcc-compaction/commit/56a05defacd4fcf593d5b10808ac7f5ddf2f6368))
- Plan: record Effect as canonical plugin style for hook adapter ([`6e9c32c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/6e9c32c1291da4902d7773e5b7073ca6bc3669ee))
- Plan: name the end game - valid shippable plugin, Effect-direct adapter ([`c7d63e1`](https://github.com/jwitmann/opencode-vcc-compaction/commit/c7d63e1e402ae223a5d82948dd551bec18afa914))
- Public face batch A: root README rewrite, package metadata, LICENSE, install notes ([`dfe0815`](https://github.com/jwitmann/opencode-vcc-compaction/commit/dfe08152ad17170c8d6e5b988ae75011a00c2c3a))
- Docs sync: agent layout, plan package bullet, compaction.buffer install notes ([`8201b04`](https://github.com/jwitmann/opencode-vcc-compaction/commit/8201b04713cf0d2adc1fdd102ccaa367516177e7))
- Move closed specs PROBE/REUSE to docs/archive, fix references ([`f8c67a2`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f8c67a21b2b0d28abfcf50a34b4fec148f92c8ed))
- Enrich READMEs to full-manual standard ([`559f6c8`](https://github.com/jwitmann/opencode-vcc-compaction/commit/559f6c86c52d0318b62edd37ea0fc4620c308656))
- Cut publish-pipeline detail from install sections ([`f309364`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f309364a4a6fb37f7ae09fa80457c5d65995ceca))
- Add Performance section with measured sweep ([`22fe3e5`](https://github.com/jwitmann/opencode-vcc-compaction/commit/22fe3e526e737a89dd78dcd00069648933daee0b))
- Release-ready docs: npm-first install, single-manual structure, audit fixes ([`5dde34b`](https://github.com/jwitmann/opencode-vcc-compaction/commit/5dde34b1ff6d35bdd11cc2d1f21193793df56e70))

### Other

- Promote probe workspace to tracked project ([`fd5f30a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/fd5f30abab78a547212c20f58ce379719a87b3da))
- Untrack dev-framework config (local-only per .gitignore) ([`2afffac`](https://github.com/jwitmann/opencode-vcc-compaction/commit/2afffac23f212ee30cea41c6536b88e8a5d13003))
- Pin probe deps (bun.lock, @opencode/plugin 2.0.14) ([`39f5898`](https://github.com/jwitmann/opencode-vcc-compaction/commit/39f5898b70f435651fe757bb0d3c3c6cc4247de4))
- Rule: this workspace stays Effect-free (owner decision) ([`88ca33c`](https://github.com/jwitmann/opencode-vcc-compaction/commit/88ca33c99665793a79ef42267a9c97957f0d2c08))
- Author holder jwitmann per GitHub account ([`d54e2f0`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d54e2f08550c84d254a5e57786ea0d5a03fa5c95))
- Release process: release.sh + changelog.sh + CHANGELOG seed ([`d910375`](https://github.com/jwitmann/opencode-vcc-compaction/commit/d91037591631006d065bb12d87bc00e2efb4ad55))
- release.sh: fix validation comment (engine-sync, not evidence gate) ([`a3234c4`](https://github.com/jwitmann/opencode-vcc-compaction/commit/a3234c4789a149e98466d2042dfad96667870889))
- release.sh: push only the release tag, fix validation comment ([`f02a07a`](https://github.com/jwitmann/opencode-vcc-compaction/commit/f02a07a23a515ce3ed29219fff97c044056b911c))
