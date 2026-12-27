# BeCoder Dictionary · 内置离线竞赛英语词典 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 学生选中英文单词即可离线读懂竞赛义和通用义，能从原词形切换到正确词头，并就当时看到的内容追问。

**Architecture:** BeCoder 按批次维护通用词库、竞赛词库及来源记录，构建时生成只读词形索引和词条分片。Beacon 扩展宿主按需读取、选择候选和冻结追问材料；工作台只校验动作，辅助 Webview 只展示当前词卡，不读取词库文件。

**Tech Stack:** TypeScript、Node.js、现有 esbuild、React、KaTeX、node:test、Playwright、工作台 Electron 测试及 Windows 包验证脚本。无新增运行时服务、数据库或原生依赖。

**Spec:** [已认可专项设计 §1–7](../specs/2026-12-26-beacon-offline-dictionary-design.md) · [辅助窗口设计](../specs/2026-12-25-beacon-auxiliary-window-design.md) · [Beacon 需求与架构入口](../../beacon/README.md) · [实现状态](../../beacon/implementation-status.md)

**状态：2026-12-27，设计与实施计划已认可。** D1 的[来源核对](../../beacon/review/offline-dictionary-sources.md)和[首批样本](../../beacon/review/offline-dictionary-samples.md)（D1.1）已通过负责人验收。负责人已审阅并验收 D1.2 内容，包含六处精修；已确认[独立词典许可路线](../../beacon/review/offline-dictionary-attribution.md)。D1.3-r2 已获负责人授权正式入库并继续开发。D2–D7 已接入源码，D8 使用正式数据进行开发构建验证，未做 Stage、Setup 或桌面验收。D9 扩库 `D9.2-r1` 已入库，现有 518 个不同竞赛词头，达到首阶段 500 个下限。沿用 OEWN 固定源码，英文 Wiktionary 采用范围增至 477 个指定修订。[D9.2-r2](../../beacon/review/offline-dictionary-attribution.md) 已逐页核对并补署名，D9.2-r3 移除两组音标，现用 476 个修订；分发仍需独立批准。基线 `BeCoder_Perf@7fd59b60`，BeCoder 2.4.1。此前已验收的辅助窗口辉光改动保留。本文只接替[旧计划](2026-12-25-beacon-auxiliary-window.md)的词典部分。当前开发版本为 BeCoder 2.5.0，不代表正式发布。

## Global Constraints

- 采用已选的分任务独立实施与审查。先获计划及执行授权，D1.1 来源方案与 D1.2 的 20 个查询样本已验收，负责人已授权继续开发，后续按批次核对内容和来源，无需逐项人工签名。扩库与对外分发分别记录。任何阶段均不默认授权提交、推送、Stage、Setup、发布或代替负责人验收。
- 不扩展网页白名单、选区来源、工具或模型权限。保留 PDF、OJ 独立题面、已完成回答、现有受限网页各自的选区身份校验；不加 Notebook、Runner、CPH、登录或评测入口。
- 单词查询与切换全程离线、免密钥、不占模型或翻译名额。没有自动补义、语音、词源选择、排序开关或后台下载。每个词头必有分词性通用中文详释，竞赛义有则前置、无则省略。英美 IPA 分开核实，不互抄。
- 主聊天、临时标签、整题翻译及应用缓存互相独立。保持 Blackout、无根、运行／采集保存门禁和凭据过滤；冲突保留草稿，立即拒绝，不排队或重放。无查询历史或内容日志。中英文控件同步，词典正文保持英汉双语。
- 按[仓库规则](../../../AGENTS.md)执行。任务按序交接；同一文件只有一位写入者，每项先验收差异和测试，再交下一项。未通过的资料不进仓库发行数据；未获确认的行为、新依赖或许可冲突先报告，不靠变更范围绕过。

## Review Focus

1. D1–D3：有专业义但通用义未通过、来源失效或索引断链，不能发布；本地损坏不能显示为「未收录」。
2. D3、D6：`chosen` 精确命中不丢 `choose`，`queries` 不重复，`leaves` 切换不混义；主模型、凭据读取卡住仍能查词。
3. D4：旧 `contestFirst: false` 不改变排序；旧字段类型异常也不能导致整个模型配置不可读或触发重写。
4. D5–D7：按下发送后、门禁尚未返回时切换词头，首轮、后续轮和重试都不能把 `leaf` 的问题换成 `leave`。
5. D6–D8：关闭、重载、最小化或快速切换后的迟到结果不重开窗口、不抢焦点、不覆盖新草稿或释放其他任务的名额。

---

## 执行与检查约定

`B` = `extensions/becoder.beacon`，`W` = `src/vs/workbench/contrib/becoder`。D1 只产出审阅材料；D2 负责数据编制与生成，D3 负责读取，D4 退出旧偏好，D5–D7 分别负责动作、临时状态和界面，D8 验证小批交付，D9 负责扩库与发行核对。每个新增文件先对照至少两个同类文件。下列命令从仓库根目录运行，**不是本次计划编制的执行记录**。

| 代号 | 执行时先核实入口、输入和依赖，再按顺序执行 |
| --- | --- |
| B1 | `pnpm --dir extensions/becoder.beacon run vscode:prepublish` → `pnpm --dir extensions/becoder.beacon run test`。新增 TS 测试同步登记 `B/build.mjs` 与 `B/package.json` 的显式清单，测试产物为 `dist-test/<同名>.test.cjs`。 |
| B2 | 最新 B1 后 `pnpm --dir extensions/becoder.beacon run test-render` 和 `node extensions/becoder.beacon/test/settings-ui-render.mjs`。后者为独立设置测试，不在现有 `test-render` 脚本内。 |
| W1 | `pnpm run typecheck-client`（120 秒），无最新 watch 产物时 `pnpm run transpile-client`，核实目标 `out/` 和匹配的本地 Electron 后 `./scripts/test.bat --run src/vs/workbench/contrib/becoder/test/electron-browser/beaconAuxiliaryWindow.test.ts`。 |
| V | `pwsh -NoProfile -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1`、`git diff --check`；另查未跟踪文件的编码、空白和本地链接。 |

每个代码任务先增加具名断言，以当次构建产物观察预期失败，再最小实现、同入口重跑并做只读审查。目标未执行、缺依赖、过期产物或超时不算预期失败。按[验证协议](../../../.agents/skills/develop-becoder/references/validation-protocol.md)登记命令、输入、超时、退出码、失败分类和重跑；只接受退出码 0 且目标确实执行的通过结果。工具缺失不自行安装。

## 第一阶段 · 来源与样本

### D1：先交付一批可以逐项审阅的真实词卡

**Files:** 新增 `docs/beacon/review/offline-dictionary-sources.md` 和 `docs/beacon/review/offline-dictionary-samples.md`。不修改扩展、设置、打包或发行清单，不批量下载词库。

**Interfaces:** 以 `sourceId` 标识具体版本的来源，`headwordId` 标识词头，`senseId` 标识义项；查询样本按设计 §6 的 01–20 编号关联词头。每个采用的字段都能追到依据，人工记录按原快照保留。

- [ ] 逐一核对候选资料的原站、数据版本、署名与许可原文。分别记录仅作语义参考、允许改编分发、不可采用及待核实的范围。区分提取器和数据许可；OI Wiki 等专业参考不能替代通用详释或音标依据。没有可用依据的必需字段列缺口，不复制受限正文。
- [x] 按顺序制作 `graph`、`edge`、`heap`、`permutation`、`constraint`、`algorithm`、`array`、`queue`、`path`、`Statement`、`distinct`、`consecutive`、`relax`、`umbrella`、`vertices`、`indices`、`queries`、`matrices`、`chosen`、`leaves`。每项保留选区，列出所有核实的候选、默认项、词形关系和完整可读词卡。多候选逐卡展示，不按 20 个词头计数。
- [ ] 按设计 §2、§6 逐项核查词性和中文详释、条件与搭配、短例／公式、英美 IPA、双语例句及缺项原因。区分自编、改编与引用；允许 AI 辅助起草，不要求逐项人工确认，不得代签。未核实的可选项不展示，必需项不合格则该词头暂缓。
- [x] 执行 V；把表内查询顺序与设计逐字比对，逐条核实来源定位和对应字段。已交付审阅版及缺口清单，**负责人已验收 D1.1 样本和来源方案**。有争议的材料修正后重审；不以缺词、机翻或单独的专业库冒充完成。

**D1.2 内容复测（2026-12-26）。** 旧样本在新增的约束条件断言处失败。精修六义后，隔离编制定向测试 9/9、Beacon 类型检查与编制、850 项测试（含上述 9 项）、生产 Webview 渲染和 lint 通过。仅 B 的标题和版本随稿更新，保留已被禁止发行的测试清单标记。此轮自动化未生成正式词库，不代表人工审校、桌面验收或发行包验证。

**D1.2 内容验收（2026-12-26）。** 负责人确认已验收与审阅。保持 `D1.2-r1` 的内容摘要、审阅页和原测试数据不变。逐项意见按原批次归档，不推定新批次已获批准。

**D1.3 来源重编（2026-12-26）。** 负责人确认方案 A。BeCoder 有权授权的词典自编和改编内容采用 CC BY-SA 4.0。按 OEWN 固定源码和英文 Wiktionary 指定修订整理[本地候选](../../beacon/review/offline-dictionary-sources.md)，Kaikki 只作交叉核对。来源、摘要和审校进度与 D1.2 隔离。当时只制作独立候选，后续入库范围见下。

**D1.3-r2 措辞复核（2026-12-26）。** 按原快照核对 `D1.2-r1` 的 27 项和 `D1.3-r1` 的 38 项记录。仅 `relax.c1` 收到修改意见，已另制[本地复核稿](../../beacon/review/offline-dictionary-sources.md)，保留原词卡与算例，不将旧稿记录计为新稿通过。

**D1.3-r2 正式入库（2026-12-26）。** 负责人明确允许免逐项人工审阅直接入库。`dictionary-src/` 保存三份正式内容、四份许可原文的映射和独立的批次授权。旧稿审校记录不回填，正式分发未放行。

## 第二阶段 · 随包数据和离线查询

### D2：由正式数据与批次授权生成可复现的只读包

**Files:** 新增 `B/dictionary-src/compile.mjs`、`B/src/dictionaryFormat.mts`、`B/test/dictionary-build.test.mjs` 和隔离测试夹具。正式输入为 `B/dictionary-src/{general,contest,sources,licenses,review}.json`；修改 `B/build.mjs`、`B/package.json`、`B/.gitignore`、`B/.vscodeignore`、`B/UPSTREAM.md`、`licenses/README.md`。变更写入或发行路径前、复审时均遵循[文件系统安全检查](../../../.agents/skills/develop-becoder/references/filesystem-safety-review.md)。

**Interfaces:** `compileDictionary(inputDir, outputDir, { development = false } = {})` 返回随包声明。按词头 ID 关联通用、专业记录；字段引用可追溯到来源、版本、署名、许可和改编说明。`review.json` 记录负责人授权、日期、版本、内容与许可摘要，以及独立的分发范围。`development-only` 只允许显式开发编制，正式流程设置 `RELEASE_VERSION` 时拒绝。编制器只检查材料完整性，不能授予许可。`test/fixtures/dictionary/` 中的 D1.2 记录只在独立测试目录展开。

- [x] 增加 `rejects incomplete or unaudited data`：逐项注入空通用义、孤立专业义、重复 ID、悬空词形、缺少来源／批次授权／许可材料和非法公式，断言 `await assert.rejects(compileDictionary(bad, output))`。用临时输出检测无效输入在写出前失败；不触碰现有安装包。把 `.mjs` 测试显式加入 B 的 `test`。
- [x] 在 `B/build.mjs` 从固定源目录生成 `B/resources/dictionary/`，不放入两个 Webview 允许读取的 `dist/`。生成 `manifest.json`（格式版本 1、数据版本、分发范围、声明与许可摘要、`headwordCount`、`contestCount`、索引和分片的大小与 SHA-256）、`index.json`（规范键到词头 ID 和关系集合，分片由规范词头首字母确定）、`entries-a.json` 至 `entries-z.json`（按词头首字母分片，空片为空表）。不把选区或外部路径拼入文件名。
- [x] 源记录与编制脚本由 `.vscodeignore` 排除，生成目录仅由 `.gitignore` 忽略；保留随包署名、适用许可及来源标识，在生成的 `dist/ThirdPartyNotices.txt` 中列明。不要把审校人、草稿或整份参考资料投影到产品。数据许可与源码许可分列。
- [x] `rebuild is deterministic after packaging`：两次生成逐文件比对 `assert.deepEqual(firstBytes, secondBytes)`；用 `JSON.stringify(JSON.parse(text))` 复现 `build/lib/extensions.ts` 的 JSON 压缩，确保紧凑 UTF-8 文件无末尾换行、摘要不变。执行 B1，另核实 `node --test extensions/becoder.beacon/test/dictionary-build.test.mjs` 确实覆盖坏数据与真实小批数据。

### D3：按需查词、还原和排序

**Files:** 新增 `B/src/offlineDictionary.ts`、`B/test/offlineDictionary.test.ts`；在 `B/src/auxiliaryProtocol.ts` 新增 `WordCard` 数据类型，登记 B1 测试。沿用 `B/src/selectionTranslation.ts` 的 `classifySelection`，不重写分词器。

**Interfaces:** `lookupWord(root: string, word: string, signal: AbortSignal): Promise<LookupResult>`；结果为 `{ kind: 'hit'; candidates: readonly WordCandidate[] } | { kind: 'miss' } | { kind: 'unavailable' }`。`WordCandidate` 包含 `id`、`relations` 和完整的 `card: WordCard`。卡片保留 `word`、必需 `senses` 与 `sources`，另有可选 `ukIpa`、`usIpa`、`forms`、`examples` 和按义项分组的 `contest`，每项有对应来源标识。`DictionaryView` 在 D4 统一为 `WordCard`。

- [x] `restores and ranks candidates`：对 D1 的查询逐个用真实小包核对；`assert.deepEqual(words('leaves'), ['leaf', 'leave'])`（无独立精确词头且仅 `leaf` 有专业义的夹具），`assert.deepEqual(words('queries'), ['query'])` 且保留两种关系。本批已包含精确词头与变形共存的样本，要求 `assert.deepEqual(words('chosen'), ['chosen', 'choose'])`，样本验收不等同于正式收录。
- [x] 首次实际查询才异步读取固定清单和索引，每次只加载候选所在分片。校验格式、大小、摘要、关联和必需字段；同词头按 ID 合并关系，精确词头优先，其余有竞赛义优先，同级按规范拼写稳定排序。无删尾猜词、上下文采集或网络调用。只共享已验证的只读数据，不共享标签的取消信号、未完成请求或失败结果。
- [x] `distinguishes miss, damage and cancellation`：有效索引无键才断言 `result.kind === 'miss'`；缺文件、坏摘要、版本不符、候选失效或缺通用义均为 `unavailable`，不返回部分残卡。取消不改写状态；并行查相同词时取消一个不影响另一个。以读文件计数断言冷启动零读取、未命中不读内容片。执行 B1。

## 第三阶段 · 从选区到真实词卡

### D4：移除整个「英文单词」分组及排序偏好

**Files:** 修改 `B/webview/{TranslationSettings,Settings,DictionaryCard}.tsx`、`B/src/{modelConfiguration,connections,auxiliaryController,auxiliaryTasks,auxiliaryProtocol}.ts`，复核 `B/package.json`；更新 `B/test/{settings,auxiliaryTasks,auxiliaryRuntime}.test.ts`、`B/test/{settings-ui-render,auxiliary-render}.mjs`。

**Interfaces:** 用 `type DictionaryView = WordCard` 替换旧投影，同步更新组件与夹具。`AuxMaterial` 的单词分支只保留 `{ kind: 'word'; raw: string; word: string }`。删除 `setContestFirst` 命令、回执、读写和投影，词卡固定专业义在前。配置解析仍只提取已支持的字段，保留 `additionalProperties: false` 的约束；只在 JSON schema 中保留原布尔字段以兼容旧文件，不提供默认值或运行时选项。

- [x] `ignores legacy word preference`：旧值分别为 `true`、`false`、异常类型和缺省时，断言 `assert.deepEqual(parseConfiguration(legacy), parseConfiguration(clean))`；读取无任何写操作，模型、服务、思考策略和密钥不变。旧命令按无效命令拒绝，不能触发模型启用或保存。
- [x] 去掉分组标题、来源行、开关、失效通知和排序分支，清理仅供它们使用的导入。同步替换旧任务与词卡夹具，保留共享开关及其他使用者。验证中英文设置均无上述控件，微软默认不显示思考策略，选择模型后仍可修改且能切回微软。
- [x] 执行 B1、B2；检索 `contestFirst`、`setContestFirst`，逐一核对剩余引用仅为兼容说明、schema 或反例测试。此时尚不宣称查词已接通。

### D5：在工作台动作白名单中接入候选切换

**Files:** `W/electron-browser/beaconAuxiliaryWindow.ts`、`W/test/electron-browser/beaconAuxiliaryWindow.test.ts`、`B/src/auxiliaryProtocol.ts`。不改变面板创建、拖动、遮挡、焦点和状态栏实现。

**Interfaces:** 新动作 `{ type: 'selectWord'; instance: string; tabId: string; index: number; listRevision: number }`。命中词卡的 `send` 附加 `wordIndex`、`listRevision`；其他发送沿用旧结构。`AuxTabView` 增加 `wordChoice?: { listRevision: number; index: number; options: { word: string; relations: string[] }[] }`；`dictionary` 只含当前卡，消息可带 `headword?: string`。列表修订号随查询结果更换，不随草稿、流式增量或同一列表内切换改变。

- [x] `routes only bounded word actions`：合法消息断言 `assert.deepStrictEqual(f.actions.at(-1), selectWord)`。旧窗口、已关标签、负数、小数、非安全整数、只带一个发送附加字段、额外路径／词条／命令都不转发；普通 `draft` 不接受这些字段。
- [x] 同步动作联合类型与 `receive` 的字段白名单。工作台只校验形状和存活身份，扩展按当前列表复核范围和选择。不得把全局视图修订号当词头身份，也不放宽模型选择或停止请求的校验。执行 W1，回归原有动作和双窗口用例。

### D6：接通离线查询，隔离切换、追问和手动翻译

**Files:** `B/src/{extension,auxiliaryController,auxiliaryRuntime,auxiliaryTasks}.ts`、`B/l10n/bundle.l10n.zh-cn.json`、`B/test/{auxiliaryRuntime,auxiliaryTasks,auxiliaryModel,startup}.test.ts`，回归既有 `selectionTranslation` 测试。复用 `B/src/auxiliaryModel.ts` 的预算和过滤，不另建聊天通道。

**Interfaces:** `AuxiliaryHost.lookup(word: string, signal: AbortSignal): Promise<LookupResult>` 由 `context.extensionUri` 派生固定资源根，调用 D3。每个 `Detail` 私有保存查询结果、列表修订和选中下标。`Operation` 的 `ask` 与 `AuxTask.turns` 同步增加 `wordContext?: Readonly<{ raw: string; card: DictionaryView; relations: readonly string[] }>`，只保存发送时的只读快照；完整候选不进请求。

- [x] `cold lookup is independent`：挂起 `connections.ensureLoaded()`、关闭聊天、无模型／无工作区及模型正忙时都能查到 `graph`。先验证来源身份和打开意图，单词分支不等凭据加载，模型选择器单独刷新；不得让加载中的设置误用默认翻译服务。复测四类受支持来源、过期选区和同词两次调用。断言 `assert.deepEqual([modelCalls, translationCalls, networkCalls, historyWrites], [0, 0, 0, 0])`。
- [x] 使用 `tasks.begin(id, 'dictionary')`、`signal`、`accepts` 和现有关闭清理机制。每次查询只向有效标签发布；显式区分查词中、命中、未收录、资源不可用、已转普通翻译，修正 `tab()` 用 `!detail.plain` 把命中误作翻译的分支。命中后保留全部已核验候选在宿主；切换只换当前投影，不重开请求、不占用或中断 `task.key`。
- [x] `rejects stale views without changing draft`：使用 D5 形状，扩展拒绝错窗口、错标签、旧列表、越界、未命中时的切换，以及画面与宿主选择不一致的发送。快速 `0 → 1 → 0` 最后一次有效选择胜出；`assert.equal(tab.draft, '保留')`。最小化不取消，停止、关闭和重载废弃旧代；迟到回调不能发布、抢焦点或释放新任务。
- [x] `freezes each question before gate`：在任何异步门禁之前固定选中词卡、关系和原词，分别存入待发、可重试和已完成轮次。改 `messages()` 当前只给首轮附材料的单词分支，按轮构造过滤后的引用数据；只发送既有对话和本次所选卡，不发送候选列表、页面、内部来源记录或工具。`pending` 和 `turns` 的消息都标记当时的词头。
- [x] 挂起 `readScope`，对 `leaf` 发送后切到 `leave`，恢复门禁；断言首请求和失败重试均含 `leaf` 卡、不含 `leave` 卡的专属标记，下一轮新问题才引用 `leave`，旧轮仍标 `leaf`。覆盖同标签流式切换、另标签竞争、停止后重试、预算拒绝、凭据脱敏和新草稿不被旧操作清空；模型门禁、主聊天与微软翻译互不越权。
- [x] `fallback requires a click`：有效未命中提示「未找到可靠词条」，资源异常提示「词典暂不可用」。两者才展示「使用普通翻译」，点击在同一标签传原选词、绕过再分类，`assert.deepEqual(translations, ['“Graph”'])`；重复点击不并发。失败、拒绝或停止保留原文、已有内容、草稿和显式重试。普通短语、中文、其他语言、数字、代码和公式仍走既有保护路径。执行 B1。

### D7：词卡呈现与交互验收

**Files:** `B/webview/{Auxiliary,DictionaryCard}.tsx`、`B/webview/auxiliary.css`、`B/test/auxiliary-render.mjs`。沿用 `./elements` 的 `MathFormula`、当前面板和输入框，不替换已有辉光或模型选择器。

**Interfaces:** `DictionaryCard` 接收 `entry: DictionaryView`、`raw: string`、`choice: NonNullable<AuxTabView['wordChoice']>`、`onChoose(index: number): void`。`Auxiliary` 以 D5 的实例、标签和列表发送动作；当前视图确认切换后再允许按新词头发问。显示 `headword` 是视图行为，不拼进用户输入。

- [x] `checkDictionarySamples`：在 `B/build.mjs` 将 D3 读取器另行打包为仅供测试的 `dist-test/offlineDictionary.cjs`，在 Playwright 的 Node 侧读取 D1.1 的隔离测试小包，只把视图投影交给页面，逐卡检查顺序、来源和缺项。`Statement` 保留原文大小写，`umbrella` 专业标题数为 0，`queries` 切换器数为 0，`leaves` 有两个可选词头。另用受控夹具覆盖单侧 IPA、无例句、超长来源和恶意标记；不执行 HTML、脚本、命令，不提供音频或自动联网。
- [x] 按设计 §2 实现中英文关系及无障碍名称。词形或大小写变化时原选词和词头都可见。只有多候选显示切换，可用键盘操作并标示已选项。切换时不残留前一词头的专业义、音标和例句，不清草稿、不夺主输入焦点。公式用安全渲染和可读文本回退，普通正文不按 Markdown 列表解析。
- [x] `checkWordConversation`：用 D5 消息双向驱动，断言 `assert.equal(after.tabId, before.tabId)`、切换无 `send`、输入法组合和草稿修订不丢、旧问答词头仍可辨认。覆盖中英、明暗、窄窗、长词卡、减少动态效果、重开与后台更新。执行 B1、B2，保留原面板回归测试。

## 第四阶段 · 小批交付与隔离回归

### D8：用同一批数据核对源码、发行边界与实机行为

**Files:** `build/lib/test/oiExtensionBoundary.test.ts`、`build/azure-pipelines/win32/verify-becoder-package.ps1`、`resources/oi-defaults/BUNDLED-COMPONENTS.json` 的 Beacon 条目；按真实交付同步 `B/README.md`、`B/resources/product-info/beacon.md`、`B/test/productInfo.test.ts`、`docs/beacon/architecture.md` 和 `docs/beacon/implementation-status.md`。根 README 仅涉及现有描述时中英同步。

- [x] `Beacon Dictionary builds authorized data, not editorial inputs`：核验清单、分片数量与摘要、通用词头和专业词头数、来源及许可，确认 `dictionary-src/`、测试、审校材料不进包，Webview 资源根仍只指向 `dist/`。对临时副本去掉分片、改写摘要或加入源目录均应被检查拒绝，不修改实际 Stage。核对直接包验证器和生成声明一致。
- [x] 用 20 例跑隔离的真实样本记录 → 生成 → 查词 → 生产词卡的逐项对照；在受控请求下复测查词与切换零联网、仅点击转译、追问只含选中材料。复核主聊天、整题缓存、定位与关闭、原有报错分析、普通划词和引用追问不退化。交叉检查 `B/resources/product-info/beacon.md` 的英文说明不再与真实能力冲突。
- [x] 重跑 B1、B2、W1、`pnpm --dir extensions/becoder.beacon run lint`、`pnpm -C build run typecheck`、`pnpm run test-build-scripts`、`pnpm run valid-layers-check`、`pnpm run eslint`、`pnpm run stylelint`、V。最终按 `pnpm run typecheck-client` → `pnpm run compile-oi-extensions`（各 120 秒）检查，记录未测项；独立审查后主执行者再做只读终审。有修正则重跑受影响检查。
- [ ] 按下方构建边界另行取得可供验收的产物。交负责人实测断网、未配置模型、两主窗口、最小化恢复、关末标签、输入中后台完成、运行和保存中查词，核对 20 个查询的真实词卡和切换追问。记录内容、交互、真实服务效果和未测项。**未达目标不以完整词典名义发布。**

**隔离验证记录（2026-12-26）。** Beacon 848 项宿主与编制测试、26 项工作台 Electron 测试、378 项构建脚本测试通过；生产 Webview 和独立设置渲染回归通过。D1.1 的 22 张测试词卡覆盖 59 个通用义、22 个专业义、43 组例句、19 组英美音标。四类来源使用宿主替身；模型适配器使用受控请求，未调用线上服务。包验证只在临时夹具内执行词典专项函数，未验证实际 Stage 或 Setup。全局 stylelint 退出码为 0，仍提示本轮未改动的 `connectedEditorTabs.css` 中 `--new-tab-gap` 未登记。

**D1.1 来源校订复测（2026-12-26）。** 先复现 `vertexes` 的引用错误，修正三处来源归属后定向回归通过。Beacon 重新编制、849 项测试、Webview 渲染及 lint 均通过。只更新隔离样本、回归用例及审阅材料，未将初次 D8 的其他检查计为此次复测。

**D1.3-r2 正式数据验证（2026-12-26）。** Beacon 类型检查、编制、853 项测试（含 11 项编制测试）、生产 Webview 与独立设置渲染、扩展 lint、构建类型检查、378 项构建脚本测试、客户端类型检查及 OI 扩展编制通过。按 `vsce.listFiles` 枚举开发扩展并在临时副本运行 Windows 词典专项验证：28 份 JSON 共 69,030 字节（含 3,862 字节索引，不含声明），20 个查询与全部 67 个索引键均命中。验证器拒绝开发批次进入正式发布环境，也拒绝损坏许可、缺失贡献历史和损坏分片。未构建或验证 Stage、Setup，未进行实机验收；本次不引用先前的 Electron 和全局样式结果作为新证据。

## 第五阶段 · 扩充与发行核对

### D9：分批扩到 500～1,000 个不同竞赛词头

**Files:** 复用 D1 来源与审校记录、D2 数据与许可、D3 语义回归和 D8 验包边界；更新 `docs/beacon/implementation-status.md`，不新建运行时更新机制。

**D9.1-r1 · 题面阅读（2026-12-26）。** 新增 53 个词头，完整保留 D1.3-r2 的 22 个词头和原 20 组查询。开发批次为 75 个通用词头、72 个竞赛词头、211 个查询键，距 500 还差 428 个。`increasing`、`decreasing` 的精确词头排在动词原形前；`read` 的同形关系合并。来源、缺项和内容摘要见[第 8 节](../../beacon/review/offline-dictionary-sources.md)。

该批 Beacon 类型检查、编制、854 项测试、生产 Webview 全部词卡与公式、独立设置渲染、扩展 lint、构建类型检查、378 项构建测试、客户端类型检查与 OI 扩展编制通过。开发扩展临时副本中的 28 份词典 JSON 共 196,864 字节，索引 12,340 字节；全部 211 键可查。Windows 词典专项函数拒绝发布环境、损坏许可、丢失贡献历史及损坏分片。这不是 Stage、Setup 或桌面验收。

**D9.2-r1 · 八组扩库（2026-12-27）。** 新增 446 个不同词头，均含通用义、竞赛义、搭配与双语例句。共 521 个词头、518 个不同竞赛词头，超过 500 的最低目标。旧版 211 个查询键的候选与关系不变。来源、缺项与数据摘要见[第 9 节](../../beacon/review/offline-dictionary-sources.md)。

开发构建通过 Beacon 类型检查、编制、856 项测试、生产 Webview 的 521 张词卡和 24 个公式、设置渲染、lint、构建类型检查、378 项构建测试、客户端类型检查和 OI 扩展编制。扩展临时副本中 28 份词典 JSON 合计 1,215,867 字节，其中索引 82,583 字节；1,429 个单词拼写均可查。Windows 词典专项校验通过开发副本，并按预期拒绝发布环境、许可被改、缺少贡献历史或分片损坏的副本。

在该临时副本上，Node 进程首次查 `increasing` 为 7.19 ms，随后 31 次的中位数为 3.02 ms。D9.1 同一脚本记录为 3.35 ms、1.49 ms。两次均未控制操作系统缓存，不据此推断桌面冷启动性能。以上数字不含安装包增量或桌面内存测量，不代表完成 D8 全矩阵、整库人工验收或发行核准。

**D9.2-r3 · 授权和编制收尾（2026-12-27）。** [第 10、11 节](../../beacon/review/offline-dictionary-sources.md)记录逐页核对、补充署名和两组音标的移除。正式数据不再接受待核许可。编制器分别检查入库与分发批准；开发批次只供本地验收。保留 D9.2-r1 的历史测量，不将其算作本批结果。

- [x] 依设计 §5 的八类语境按读题价值选词。每批沿用 D1 的来源、批次授权和缺项规则，修改已有词条时重审相关字段和反向索引。按 `headwordId` 去重，断言 `assert.equal(manifest.contestCount, new Set(contest.map(row => row.id)).size)`；不拿词形、搭配或通用义凑规模。若不足 500，报告差距并暂停发行结论。
- [ ] 每批运行 D2、D3、D7 回归；新精确词头改变旧查询排序时逐例复审，不通过删候选保持旧断言。最终对同一数据版本重复 D8 全矩阵，记录通用及专业词头数、包体和安装增量、首次／重复查询耗时、峰值内存、数据版本和样本差异。相同设备、配置和查询序列与小批基线对照，未实测不填写估计结果。
- [ ] 核对最终产物中的许可、署名、对应源码与离线读取；样本认可不替代新增内容校审、整库验收或正式发布授权。保留最后通过审核的源记录版本，问题批次不得混入下一版，不回写用户配置或下载替代词库。

## 设计覆盖与停止边界

设计 §1–2 的读题目标、内容与设置由 D1、D4、D7 验证；§3 的离线索引和候选由 D2–D3 验证；§4 的请求、隔离和清理由 D5–D8 验证；§5–6 的编写、审校与样本由 D1、D2、D8–D9 验证。§7 各阶段分别取证，不能交叉替代。

**D8、D9 的构建边界：**

- 仅在获准后，核实目标目录及进程，按标准顺序重验源码后执行 `pnpm run gulp vscode-win32-x64-min`（300 秒）。若只授权 Stage，成功即交付并停止。需要运行验收时，由负责人实测或另行授权，不自动启动应用。
- 明确授权验包时，核实本次 Stage 路径，再从根目录执行 `& .\build\azure-pipelines\win32\verify-becoder-package.ps1 -PackagePath ..\VSCode-win32-x64 -IncludeCompiler $true`。Setup 构建和直接验证须另获授权并按[发行维护](../../distribution.md)预检。不同源码或数据版本的旧产物不作新证据。
- 各项分别记录来源审校、负责人内容结论、自动化、桌面观感、包验证和发行状态。任何必需证据缺失都保持未验，不因测试通过推断已发布。
