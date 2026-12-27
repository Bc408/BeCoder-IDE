# Beacon 选区操作、辅助窗口与竞赛词典 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 学生能在阅读和编程现场询问、翻译、查词、引用追问或分析一条 GCC 错误，不丢失主聊天草稿，不被迟到的结果打断。

**Architecture:** 工作台负责内嵌悬浮面板、焦点、状态栏和可信来源路由；来源模块冻结材料并负责判断是否仍有效。Beacon 扩展在所属主窗口内独立维护临时标签及请求，只复用连接、预算、过滤和渲染，不借用主会话或整题翻译票据。专业术语随包，通用词典必须先通过选源检查。

**Tech Stack:** TypeScript、Code - OSS 1.150.0、Electron 43.10.1、React Webview、esbuild、Node.js 24.22.3、pnpm 12.16.0、Mocha、Playwright。

**Spec:** [已认可设计 §1–7](../specs/2026-12-25-beacon-auxiliary-window-design.md) · [仓库规则](../../../AGENTS.md) · [产品方向](../../../VISION.md) · [Beacon 合同入口](../../beacon/README.md) · [当前实现](../../beacon/implementation-status.md)

> **2026-12-26 范围更新：** 本文保留 12 月 25 日计划和当时的实施记录。T7–T9 及相关审查、验收清单中的词典部分由[离线词典专项设计](../specs/2026-12-26-beacon-offline-dictionary-design.md)另行承接，不再执行联网查词、仅专业义降级或来源与排序设置。专项设计已获认可，后续按[词典专项实施计划](2026-12-26-beacon-offline-dictionary.md)另行审批，旧计划不授权导入词库；普通翻译和其他任务边界不变。

## 本轮实施记录

- T1–T6、T8–T10、T12 已有源码和受控测试。T8、T9 的词条合并与来源选择仍依赖 T7，不把合成卡片视作真实数据。原型通过不等于桌面验收。
- T7 暂停在来源审核。公开样词检查没有确认可用的中文详释和授权组合；未引入词典服务、离线术语包或音频。T11 仅放行可核对的有限参考页，普通网页身份边界仍待决定。两项均不作为完成项。
- T13 已检查菜单矩阵、语言包、现有产物与许可声明。主聊天、临时请求、原生菜单、悬浮和渲染分别做过回归；没有进行 Windows 实机验收、真实模型评估或发行构建。下列清单保留原验收条件，不用单元测试代替未完成的验证。详见[当前状态](../../beacon/implementation-status.md)。

## Global Constraints

- 2026-12-25，`BeCoder_Perf` / `bc1b6ac6` / BeCoder 2.4.1。**设计及计划已获认可，按方案 A 分任务实施与审查。** B 修订版仅获原型布局认可。本计划不指定版本，不授权安装、Stage、Setup、真实账号或付费调用、提交、推送及发布。
- 普通代码选区仅「询问 Beacon」；BeCoder GCC Error 悬浮框仅新增「Beacon 报错分析」蓝字；OJ 独立题面仅「划词翻译」；网页正文和 PDF 文字层可询问、翻译；主聊天回答正文可引用追问、翻译。保留原生菜单与既有 Notebook 选区，不给 Notebook、Runner、CPH、记录页、登录验证增设入口。
- 询问只追加可移除材料到原主草稿；引用只开标签准备材料；诊断点击即尝试分析。外部有效操作每次新建标签，绝不去重或自动关闭。标签内追问、显式重试、改普通翻译不另开标签。
- 每主窗口一个非模态辅助窗口，主聊天一个模型请求、辅助窗口合计一个模型请求，可并行。微软划词翻译与查词不占模型槽；整题翻译不变。拒绝即结束，不等待空位、不自动补发、不重放。
- 工作区采集资格与模式读取权限分开。无根、Blackout、同根保存、运行门禁保持现状。辅助任务无九工具，不补读、不改写、不执行、不登录、不交题，不写主历史、恢复草稿、`.beaconWork` 或题面缓存。
- 所有用户文案同步中英文。沿用页面排除、凭据过滤、安全渲染及预算；日志只记非内容型原因和计数。保留英美 IPA，不引入音频、播放、录音、语音合成及其设置。

## Review Focus

1. **T1、T5**：冷启动时先后发起两次操作，用户已回主窗口中文输入；窗口就绪和后台完成均不得夺焦、换页、清稿或自动恢复。
2. **T2、T3**：旧流在停止、重试、关窗重开之后才返回，期间首次打开主聊天；旧 `finally` 不得释放新占用，主会话初始化不触碰辅助请求。
3. **T6、T9–T11**：右键后发生同 URL 重载、同题换语言、PDF 换页源、回答重新生成；只处理本次有效选区，没把握就拒绝，不读当前替代页。
4. **T12**：同一行多个相互重叠的 Error，编辑稿或诊断在受理期间替换；不猜第一条、不改选区、不拿磁盘内容或关联文件补齐。
5. **T7、T8**：本地有专业义但在线超时、仅一个口音、只有中文译名或来源撤下；不伪造详释、不丢本地内容、不静默改走翻译模型。

---

## 顺序、路径与检查约定

**执行顺序：** T1 验证工作台内承载，T2–T5 打通临时任务；T6 完成第一个端到端入口。T7 选源可提前只读开展，T8 依赖 T7；T9–T11 接入翻译及各阅读来源，T12 只依赖 T1–T5。T13 汇合验收。不同任务涉及同一清单、入口或测试脚本时串行合入，先核实前一任务的接口。未获许可的词源不阻塞独立的诊断和引用工作，但阻塞词典交付及整体完成声明。

**路径：** 以下 `B/`、`P/`、`O/`、`G/` 分别指 `extensions/becoder.beacon/`、`extensions/becoder.pdf/`、`extensions/becoder.oj-connect/`、`extensions/becoder.gcc-diagnostics/`；`W/` 指 `src/vs/workbench/`，`K/` 指 `src/vs/platform/`，`C/` 指 `W/contrib/becoder/`。其余相对仓库根。新增文件前看两份相邻文件的版权、测试与分层惯例；不手改生成目录。下列新增接口是拟定合同，不是已存在的 API。

**未来实施的验证命令，不是本轮运行记录。** 每批先按[开发约定](../../development.md)只读核对 Git 路径类别、工具、模块、配置、输入及已运行的 watch；按下表展开实际命令、冻结台账。新测试先注册并确保可加载，先看到指定行为断言失败，再实现并用同一入口重跑。缺模块、旧产物、未发现测试和命令错误不算红灯。记录目录、输入、退出码、输出、失败分类、受阻项和重跑结果；范围变化回到预检。

| 代号 | 在仓库根展开执行；每项成功才继续 |
| --- | --- |
| B | `pnpm --dir extensions/becoder.beacon run vscode:prepublish`，再 `pnpm --dir extensions/becoder.beacon run test`。每个新增 `B/test/name.test.ts` 同步登记到 `B/build.mjs` 的 `dist-test/name.test.cjs` 与 `B/package.json` 显式测试清单；依赖 VS Code 的测试沿用 `test/vscodeMock.ts`。 |
| R | B 产物最新后 `pnpm --dir extensions/becoder.beacon run test-render`；新辅助面测试在 `B/package.json` 此脚本中串接 `node test/auxiliary-render.mjs`。 |
| K | `pnpm run typecheck-client`；如无最新 watch 转译产物，再 `pnpm run transpile-client`，核对目标 `out/`。不以 `pnpm run compile` 代替。 |
| X(文件) | K 后 `./scripts/test.bat --run 文件`，文件为任务列出的展开后 `src/vs/...test.ts`，逐个执行。仅用于 browser / electron-browser；先确认 `.build/electron/BeCoder.exe` 与 `version` 匹配，避免脚本自动下载。 |
| N | K 后 `pnpm run test-node --run src/vs/platform/beacon/test/node/beaconCollectionAvailability.test.ts`、`pnpm run test-node --run src/vs/platform/beacon/test/node/beaconInfrastructure.test.ts`。 |
| P | `pnpm --dir extensions/becoder.pdf run vscode:prepublish`，再 `node --test extensions/becoder.pdf/test/selection.test.cjs extensions/becoder.pdf/test/selection-dom.test.mjs`。 |
| O | `pnpm --dir extensions/becoder.oj-connect run typecheck`、`pnpm --dir extensions/becoder.oj-connect run build`、`pnpm --dir extensions/becoder.oj-connect run test`、`pnpm --dir extensions/becoder.oj-connect run test-render`。 |
| G | `pnpm --dir extensions/becoder.gcc-diagnostics run compile`，再 `pnpm --dir extensions/becoder.gcc-diagnostics run test`。 |
| E | `pnpm run test-browser-session`，由 `scripts/run-browser-session-tests.mts` 显式登记主进程测试；不把 electron-main 测试塞进渲染进程。 |

上述检查要求退出码 0、目标用例实际运行且无意外跳过。渲染检查使用本地已安装浏览器和受控数据；缺运行时先报告，不自行安装。源码层检查由任务授权覆盖，真实网络、桌面实测和构建分开核准。每项完成先做只读差异审查，不把提交当作完成步骤。

### T1：工作台内承载 Beacon（2026-12-26 修订）

**Files:** `C/electron-browser/beaconAuxiliary.contribution.ts`、`beaconAuxiliaryWindow.ts`、`beaconAuxiliaryPanel.ts`、`media/beaconAuxiliary.css`，`W/contrib/browserView/electron-browser/overlayManager.ts` 及相邻测试。

- 每个工作台按需挂载一份面板，复用 `IWebviewService.createWebviewElement`。只允许内置 Beacon 的 `dist`，固定 HTML、nonce、消息白名单和实例校验。取消原生子窗方案及专属控制通道，不改变通用辅助窗口服务。
- 工作台在异步激活前登记用户操作。输入、切页、切标签和失焦使焦点授权失效；流式结果不恢复面板或移动焦点。面板位置与大小由工作台约束，移动或最小化时更新浏览器遮挡。
- K、X 覆盖延迟创建、失效、不同主窗口、装载失败、拖动、八向缩放、最小化与局部最大化；实机检查由负责人完成。

### T2：临时标签与请求按所有者隔离

**Files:** 扩展中新增 `B/src/auxiliaryTasks.ts`、`B/src/auxiliaryRuntime.ts`、`B/test/auxiliaryTasks.test.ts`；修改 `src/typings/becoder-beacon.d.ts`、`B/src/extension.ts`、`B/test/startup.test.ts` 和 B 测试清单。参照 `C/electron-browser/beaconContext.contribution.ts` 的退出与宿主停止处理。

**Interfaces:** 共享类型 `AuxKey = { instance: string; tabId: string; taskId: string; generation: number }`，`AuxMaterial` 按 `diagnostic / quote / translation / word` 区分设计 §3 四类材料。`openTask(material: AuxMaterial, intent: number): string` 返回新标签 ID；`begin(tabId: string, kind: 'model' | 'microsoft' | 'dictionary'): AuxKey | undefined`，`accepts(key: AuxKey): boolean`、`stop(key: AuxKey): void`、`closeTab(tabId: string): void`。窗口身份由本地绑定，UI 只接收渲染所需投影，不持有密钥、完整请求体或控制器。

- [ ] 先测 `same material twice`、`stop A → retry B → finally A`、`close during open → reopen`：断言 `tabs.length === 2`、`accepts(old) === false`、`accepts(next) === true`；后一实例不收旧消息。用受控 Promise 而非定时巧合复现。
- [ ] 跑 B，确认无代数校验时测试能捕获旧流覆盖和标签误复用。
- [ ] 先登记标签，再共享窗口创建 Promise。独立保存原始材料、临时对话、草稿修订号、阅读锚点、未读、执行与终态；仅共享建窗，不共享任务。需要立即请求的操作在受理时检查槽位，不能等窗口 ready 才重放；若建窗失败，取消并清理所属临时任务。仅最新有效用户动作可切换活动标签；只允许本代增量和终态写入，停止或关闭先作废再 abort，`finally` 比对完整 key；保留失败和已停止的输出，未执行时不出现停止键。
- [ ] 以 `_becoder.beacon.auxiliary`（扩展到工作台：创建、投影、关闭）和 `_becoder.beacon.auxiliaryAction`（工作台到扩展：就绪、交互、销毁）连接 T1。校验实例、修订及动作白名单，不直接转发任意 Webview 命令。关闭末标签、面板全部关闭、实际退出、重载、扩展宿主中断均幂等释放；关闭前保存被否决不得当作已退出。
- [ ] 重跑 B、K、X(T1 测试)、X(`C/test/electron-browser/beaconShutdown.test.ts`)。断言退役后活跃任务、监听和控制器均为空；查词路径 `bindHistory`、`ensureChat`、写草稿调用数均为 0。

### T3：一个主请求与一个辅助模型请求可并行

**Files:** 改 `B/src/auxiliaryRuntime.ts`、`B/src/extension.ts`、`B/src/context.ts`、`B/test/auxiliaryTasks.test.ts`、`B/test/startup.test.ts`、`B/test/context.test.ts`。核对 `B/src/chatRuntime.ts`、`K/beacon/node/beaconCoordinator.ts`、`K/beacon/test/node/beaconCollectionAvailability.test.ts`；只有发现既有门禁不符才另行评估修改原生合同。

**Interfaces:** `tryModel(tabId: string, run: (key: AuxKey, signal: AbortSignal) => Promise<void>): Promise<void>`。每主窗口一个辅助持有者；利用独立 `BeaconContextClient.readScope()` 的只读结果，按 `refreshForRequest()` 同一规则复核，不让旧读覆盖主会话缓存。模型占用不写入主聊天的 `setBusy`，也不绑定或释放主会话。

- [ ] 写 `chat + auxiliary + competing tab`：阻塞第一次异步门禁并同时发起第二次。断言 `modelStarts === 1`、`secondDraft === '保留'`，首任务结束后仍为一次。主聊天首次加载、停止、销毁不释放辅助占用，反向也成立；另一主窗口可独立开始。
- [ ] 跑 B、N，记录竞态红灯及现有同根保存基线。补测运行、保存、无根、Blackout、未知状态、连接加载中途状态改变、关闭后校验才返回。
- [ ] 第一个 `await` 前同步预占，复核实际受理时的作用域、`runtimeBusy`、`collectionPending` 与任务代数；失败归还本次占用，保留草稿材料，保存提示为「正在保存用户行为上下文」。界面阻止发送但不冒充本标签正在回答。主窗口上下文变更触发刷新，不因变空闲重发。
- [ ] 让诊断、引用发送、译后追问、模型翻译及显式重试共用 `tryModel`。微软和词典各有自己的取消信号。重跑 B、N；断言忙时仍能准备引用、查词、微软翻译，主聊天 `busy`、旧整题任务及另一窗口均不变。

### T4：临时模型请求只携带本标签材料

**Files:** 新增 `B/src/auxiliaryModel.ts`、`B/test/auxiliaryModel.test.ts`；改 `B/src/connections.ts`、`B/src/provider.ts`、`B/src/prompts.ts`、`B/src/auxiliaryRuntime.ts` 和 B 测试清单。复用 `B/src/contextBudget.ts`、`B/src/contextRedaction.ts`，回归 `B/test/requestRecovery.test.ts`、`B/test/prompts.test.ts`。

**Interfaces:** `Connections.auxiliaryRequest()` 在受理时固定聊天连接并返回 `(input: AuxModelInput, signal: AbortSignal) => AsyncIterable<string>`；`AuxModelInput` 只含本标签经投影的材料、已发生的本标签问答及本次问题。短文本翻译另走 T8，不走导师提示。

- [ ] 写 `wire payload excludes unrelated material`：在受控传输中给历史、推理、附件、绝对路径、网址参数、凭据及工具结果放不同哨兵，断言请求体无这些值、`(body.tools ?? []).length === 0`；模拟 429、断流、超限时依次断言请求次数 `1 / 1 / 0`。
- [ ] 跑 B，验证仅复用主生成器默认参数会带来错误的联网、重试或上下文行为。
- [ ] 分离无工具单次流式路径，复用模型校验、连接快照及导师风格；不调用主 `ChatSession`、压缩或 `RequestRecovery` 自动恢复，底层重试也关闭。无文件、网页、上下文工具，无自动修复调用。将外部文字作为数据；发送前过滤、按实际指令和整稿计量并预留输出，放不下明确拒绝，不截断或换模型。
- [ ] 仅投影安全正文与本地化原因。未配置时可主动打开设置；停止、超时、失败分别保留已显示文字，只有显式重试创建新一代。重跑 B，检查请求中途换模型只影响下一次、密钥不离开连接层、日志不含原始错误或材料、主聊天重试与工具不变。

### T5：交付 B 修订版与唯一恢复入口

**Files:** 改 T1 的面板及控制文件，新增 `C/electron-browser/media/beaconAuxiliary.css`、`B/webview/Auxiliary.tsx`、`B/webview/auxiliary.css`、`B/test/auxiliary-render.mjs`；改 `B/webview/main.tsx`、`B/src/auxiliaryRuntime.ts`、`B/package.json`、T1 测试。复用 `B/webview/elements.tsx`、`B/webview/Icon.tsx` 和 `W/browser/parts/notifications/notificationsStatus.ts` 的锚点。

**Interfaces:** 工作台只处理布局和受限消息，`data-surface="auxiliary"` 渲染当前任务正文及追问框；`AuxView` 带 `instance / tabId / revision`，`draft`、`send`、`stop`、`retry`、`translatePlain`、`settings` 按绑定路由。最小化只隐藏当前面板，不销毁 Webview。

- [ ] 写 `minimize → complete → restore`、`inactive stream preserves scroll and IME` 和 30 标签溢出测试。断言最小化图标数 `1 → 1 → 0`、后台 `focusCalls === 0`、`composition` 期间 Enter 不发送，切回后草稿、锚点及已读状态正确。
- [ ] 跑 K、X(T1 测试)、B、R，确认能捕获重复恢复按钮、自动滚底或误发。
- [ ] 面板顶栏一行放可拖空白区、可拖动切换关闭的标签、全部标签列表及最小化、最大化／还原、关闭按钮；不留标题行。用现有 `beacon.js` / `beacon.css` 入口加载辅助面，正文独立滚动，安全复用代码、公式和复制，底部完整输入框常驻。按标签保存草稿与位置；只确认已受理的草稿版本，未激活完成仅标未读。
- [ ] 面板不产生系统任务栏项；所属主窗口以 `StatusbarAlignment.LEFT` 相对 `status.notifications` 放纯图标，提供可访问名称。恢复、关闭及创建失败均释放入口。显式恢复回到原标签；新的有效外部动作可恢复到新标签，异步完成不可恢复。
- [ ] 重跑 K、X(T1 测试)、B、R。检查中英、明暗、窄宽、长公式、键盘、焦点轮廓、减少动画；对照已认可 B 版截图。真实多屏缩放、拖动、任务栏和输入法留给 T13，不用浏览器模拟冒充。

### T6：从主聊天回答引用追问，先证明零请求打开

**Files:** 新增 `B/webview/answerSelection.ts`；改 `B/webview/App.tsx`、`B/src/session.ts`、`B/src/chatRuntime.ts`、`B/src/extension.ts`、`B/package.json`、`B/package.nls.json`、`B/package.nls.zh-cn.json`、`B/test/session.test.ts`、`B/test/startup.test.ts`、`B/test/render.mjs`。

**Interfaces:** `captureAnswer(): AnswerSelection | undefined` 冻结正文选区、视图键、回答 ID、回答修订与一次性捕获 ID。`ChatSession.quote(answerId: number, revision: number): { question: string; answer: string } | undefined` 只返回当前有效分支中配对完成的正文。`becoder.beacon.quoteSelection` 只负责 T2 开标签。

- [ ] 写 `quote opens without a request` 和 `same id regenerated`：打开时 `requests.length === 0` 且辅助槽空闲，用户发送后恰一次，模型输入仅含原问题、完整回答、选中文字、追问和本标签后续对话。重生成、无配对、跨消息、思考区、引用来源、代码复制按钮及输入框不误取。
- [ ] 跑 B、R，确认缺少入口或错误配对的行为红灯。用含 Markdown、公式、代码高亮的真实渲染结果测试，不能要求 DOM 选区必定是原 Markdown 的连续子串。
- [ ] 仅包围 `MessageResponse` 正文，校验整个 Range 和右键目标；菜单只带一次性 ID 与显示标志，正文不进菜单参数；`webview/context` 限定 `becoder.beacon.chat` 和本次捕获标志，隐藏命令面板入口。运行时以本实例捕获 ID 取回文字，核对 `viewKey`、分支与修订，不信任页面提交的整轮内容。冻结后不跟踪主历史，不继承附件、许可、摘要、推理或工具交换。
- [ ] 重跑 B、R；核实聚焦只由有效操作触发，切主会话后原标签仍可就原文追问；发送被拒时保留草稿。选区翻译使用同一捕获机制但不调用 `quote`，在 T9 连接。

### T7：先决定哪些词条可以交付，再接真实来源

**Files:** 通过检查后新增 `B/src/contestTerms.ts`、`B/src/dictionarySource.ts`、`B/test/dictionarySource.test.ts`、`B/licenses/dictionary-sources.txt`；登记 B 测试清单，更新 `B/UPSTREAM.md`、`B/build.mjs`、`licenses/README.md`。无合格来源时只报告评估证据，不引入候选数据或伪造可选项。

**Interfaces:** `lookupContest(word: string): ContestEntry | undefined`；`lookupGeneral(sourceId: string, word: string, signal: AbortSignal): Promise<GeneralResult>`。`GeneralResult` 区分 `found`、`missing`、`unavailable`；词条只含词头、可选 `ukIpa / usIpa`、按词性的中文义项、词形、双语例句和出处。专业义另有搭配、审校与参考信息。

- [ ] 逐源记录版本、原始出处、数据与解析器的许可区别、署名、修改、再分发、访问条件、免密钥可用性及缺项。Wiktionary／Kaikki、NIST 仅是候选。只用公开样词，不发送用户材料。许可或使用方式不确定就停在该来源，不抓取商业词典、不把公开访问视作分发许可。
- [ ] 建九词证据表：`graph`、`edge`、`heap`、`permutation`、`constraint`、`algorithm`、`array`、`queue`、`path`。逐词列实际中文详释、口音标签、例句、专业参考与缺项。只有中文译名不能通过「详细释义」检查。**没有可用通用来源时交负责人决定，不自行改为机器补义、付费接入或只交专业库。**
- [ ] 用自编合成数据写 `regional IPA is not inferred`、`missing is not unavailable`、`lookup sends only headword`。断言 `usIpa === undefined` 时不复写英音；只有明确未收录才为 `missing`，超时、限流、坏响应与未知路径为 `unavailable`。跑 B 确认失败。
- [ ] 实现通过检查的单一来源适配与审校术语索引，来源 ID 映射到固定查询方式，禁止输入任意服务 URL；限制响应大小和耗时、支持取消、只取已核验字段，不保存原始响应。若是随包数据，先确认体积、许可文本和随包路径再导入。专业释义独立审校，不照抄候选网页。
- [ ] 重跑 B，离线检查九词专业义及来源，核实扩展 `dist/ThirdPartyNotices.txt` 的生成输入包含必要声明。分别记录模拟解析通过、真实查询结果、内容审校和许可结论，任何一项都不能代替其余三项。

### T8：短文本翻译与词典降级共用同一标签

**Files:** 新增 `B/src/selectionTranslation.ts`、`B/src/dictionary.ts`、`B/test/selectionTranslation.test.ts`、`B/test/dictionary.test.ts`；改 `B/src/auxiliaryRuntime.ts`、`B/src/microsoftTranslation.ts`、`B/src/translation.ts`、`B/src/translationContent.ts`、`B/src/translationPrompts.ts`、B 测试清单；回归 `B/test/translation.test.ts`、`B/test/translationContent.test.ts`、`B/test/microsoftTranslation.test.ts`。

**Interfaces:** `classifySelection(raw: string): { raw: string; word?: string }`，`translateSelection(text: string, target: string, connection: TranslationConnection, signal: AbortSignal): Promise<string>`，`mergeEntry(local: ContestEntry | undefined, general: GeneralResult, contestFirst: boolean): DictionaryView`。`translatePlain` 明确绕过分类。普通划词自动判断方向：中文译为英语，英语及其他语种译为简体中文。不借用整题票据，不新增语言设置。

- [ ] 写 `whole word only`：`“graph”` 命中且保留原文，`a graph`、`max_flow`、`getValue()`、`$x$`、URL、中文段落不是拆词输入。另测数值、公式、代码与换行保护；服务只收必要文字与翻译指令，`statementCacheWrites === 0`。
- [ ] 写 `dictionary outcomes` 参数化测试覆盖下表。普通翻译的调用计数先为 0，明确点击才变为 1；原标签 ID 不变、查询次数不增加，繁忙或失败时保留原文与已有结果。跑 B 确认行为红灯。

| 可靠本地义 | 通用结果 | 必须看到 |
| --- | --- | --- |
| 有 | 完整或部分 | 分别标源，默认专业在前，偏好关闭只换序 |
| 有 | 明确未收录 / 不可用 | 仍显示专业义，分别提示「通用词典未收录」或「通用词典暂不可用」 |
| 无 | 至少有可靠字段 | 只显示实际通用内容，无空白专业卡 |
| 无 | 明确未收录 | 「未找到可靠词条」和「使用普通翻译」 |
| 无 | 不可用 | 「通用词典暂不可用」和「使用普通翻译」 |

- [ ] 先去外围空白和明确成对的包装标点，整串判断，不能从标识符或公式抽一个词。查词先投影本地结果，网络补充只进原代；仅按词形查询。当前任务冻结来源与顺序偏好。不得用推断音标、自动译文或聊天输出填词条。
- [ ] 提取可复用的纯文本保护、受限传输及恢复校验，不创建 `StatementTranslationTicket`，不调用 `translateStatement` 或整题重试。按本次 `translationConnection()` 固定微软或模型，模型使用翻译思考策略、无导师人格，走 T3；微软不占槽。译后追问才把原文与译文、或单词和已展示的词条交给 T4。
- [ ] 重跑 B。验证撤销网络后本地仍可读、切换普通翻译后迟到词条无效、连接更新只影响下次、坏保护符不发布；整题取消、手动修复及缓存路径无变化。

### T9：翻译设置、词卡与主回答划词入口

**Files:** 改 `B/src/modelConfiguration.ts`、`B/src/connections.ts`、`B/src/extension.ts`、`B/webview/Settings.tsx`、`B/webview/TranslationSettings.tsx`、`B/webview/Auxiliary.tsx`、`B/webview/auxiliary.css`、T6 菜单清单与语言文件，新增 `B/webview/DictionaryCard.tsx`。测试 `B/test/settings.test.ts`、`B/test/render.mjs`、`B/test/auxiliary-render.mjs`、`B/test/startup.test.ts`。

**Interfaces:** `dictionarySource?: string`、`contestFirst?: boolean`，缺省用 T7 确认的免密钥来源和 `true`；`setDictionarySource`、`setContestFirst` 复用设置修订校验。`becoder.beacon.translateAnswerSelection` 将 T6 的有效原文送入 T8。

- [ ] 写 `legacy settings survive`、`graph reordered, not hidden`：旧模型与思考配置原样保留，新配置默认微软，思考仅选模型时可见；`graph` 切换后普通义在前但专业义仍在。模拟撤下来源，断言不私自向其他源发词。跑 B、R 观察失败。
- [ ] 导航及对应标题从「题面翻译」改为「翻译」，不改整题操作名称；新增「英文单词」下的「词典来源」「优先显示算法竞赛释义」。只展示已通过 T7 的来源。词卡依次展示词头、带口音标签的 IPA、专业义、分词性通用中文详释、词形、双语例句、来源；缺项省略，无音频请求或控件。
- [ ] 接入回答划词；普通译文有原文、译文与服务标识，手动回退仍标译文。重跑 B、R，确认回答选区翻译不带原问题或其他回答；在无模型、断网、明暗、中英和窄窗口下核对界面与设置持久化。

### T10：PDF 和 OJ 独立题面分别核对选区

**Files:** 改 `B/src/extension.ts`、T6 菜单清单与语言文件、`B/test/startup.test.ts`；PDF 在原 `P/src/extension.ts`、`P/src/selectionBridge.js` 和 `P/preview-src/selection.mjs` 上补充捕获身份，扩展 `P/test/selection.test.cjs`、`P/test/selection-dom.test.mjs`。OJ 改 `O/src/extension.ts`、`O/src/views/problemPanel.ts`、`O/src/views/webview.ts`、`O/webview/luogu/problem.tsx`，新增 `O/webview/problemSelection.ts`，测试 `O/test/problemPanelLifecycle.test.ts`、`O/test/render.mts`。

**Interfaces:** `becoder.beacon.translatePdfSelection` 复用 PDF `captureSelection()`；`becoder.beacon.translateProblemSelection` 通过 OJ 扩展导出的 `captureProblemSelection(): Promise<{ contents: string; isCurrent(): boolean } | undefined>` 拉取，不复用 `_becoder.beacon.translateProblem`。两个入口都先校验捕获，再调用 T8。

- [ ] 分别写 `pdf physical pages survive selection`、`problem locale changed while menu open`。断言 PDF 跨页保留实际首末物理页、只送选中文字；同题切语种再切回、替换题面、关闭、记录页和非正文均 `requests.length === 0`。先跑 P、O、B。
- [ ] PDF 菜单沿用 `webviewId == pdf.view && beCoderPdfSelection`，保留询问；核对活动实例、版本、页面排除及当前性，不调用 `readPage`、OCR 或读磁盘。为两个相继打开的菜单做乱序测试，翻译只接受对应冻结 ID，不允许回退到当前新选区；在原桥补齐标识并回归原询问。
- [ ] OJ 菜单仅 `becoder.ojConnect.problem` 正文。右键冻结 Range 与所属题面，宿主按面板、内容修订及语种切换代数领取；用请求 ID 关联响应，关闭、更新、超时释放。题面页面不能指定命令、模型、目标或来源身份。排除工具栏、复制控件、输入框和所有 record/login 界面。
- [ ] 重跑 P、O、B，抽查五站题面、跨页、无字 PDF 和网页题目的入口差异。整题翻译、获取、登录、提交与结果页焦点既有测试保持通过。

### T11：内置浏览器原生右键与主草稿

**Files:** 改 `K/browserView/common/browserView.ts`、`K/browserView/electron-main/browserViewMainService.ts`，新增 `K/browserView/test/electron-main/browserSelection.test.ts` 并登记 `scripts/run-browser-session-tests.mts`；新增 `C/electron-browser/beaconBrowserSelection.ts`、`C/test/electron-browser/beaconBrowserSelection.test.ts`，由 T1 贡献注册。改 `B/src/extension.ts`、`B/src/chatRuntime.ts`、`B/test/startup.test.ts`、`B/test/attachments.test.ts`、`B/package.json`。

**Interfaces:** `onDidRequestBrowserSelection` 事件只携带所属窗口、视图、动作 `ask / translate` 与一次性 ID；`takeBrowserSelection(windowId: number, id: string): Promise<{ text: string; viewId: string; revision: number } | undefined>` 在主进程检查并消费。导航或解绑通知使旧 revision 失效；失效状态同步给扩展，草稿落笔前再次确认。工作台从自身窗口取 ID，私有入口 `_becoder.beacon.browserSelection` 显式支持冷激活。跨异步草稿写入沿用 `SelectionCapture.isCurrent()`，浏览器的本地身份不得包含真实 URL。

- [ ] 写 `reload same URL before click`、`other window cannot consume`、`first ask while restoring`。断言重载、后台事务、登录验证、密码和可编辑框、空白、已销毁或已换页均不投递；同次领取最多一次，非目标窗口不接收正文。先跑 E、K、X(本测试)、B。
- [ ] 只在 `showContextMenu` 里对允许的可见普通正文追加两项，保留复制、链接、图片、粘贴与导航。以菜单时 `params.selectionText`、宿主视图对象及导航代数为准；导航、脱离、菜单取消和消费后释放。禁止再执行脚本读页面、访问 Cookie 或后台交题视图。不能可靠区分受保护页面时收窄入口并报告，不靠猜测站点 DOM。
- [ ] 按所属工作台定向路由，异步激活后复核视图和页面代数。询问沿用 `addSelection` 的 `viewKey`、工作区、会话、过滤、附件数量与字节预算，附加前和聚焦前分别检查；保留主草稿、原有附件、移除预览与手动发送。翻译只交 T8，不恢复主聊天。
- [ ] 重跑 E、K、X(本测试)、B、`pnpm --dir extensions/becoder.beacon run test-attachments-render`；检查主聊天忙、切分支、满 64 个附件、空草稿冷启动和取消菜单。网页题目按普通网页处理，OJ 独立题面仍无询问。

### T12：GCC 蓝字只分析准确诊断和当前整稿

**Files:** 在 `C/electron-browser/beaconAuxiliary.contribution.ts` 绑定桌面动作；改 `src/vs/editor/contrib/hover/browser/markerHoverParticipant.ts` 和 `src/vs/editor/contrib/hover/test/browser/markerHoverParticipant.test.ts`；改 `G/src/extension.ts`、`G/src/diagnosticStore.ts`、`G/test/diagnosticStore.test.ts`；新增 `B/src/diagnosticAnalysis.ts`、`B/test/diagnosticAnalysis.test.ts`，改 `B/src/extension.ts`、`B/test/startup.test.ts`、B 测试及激活清单。编辑器只提供带目标的通用动作接口，不反向导入工作台或扩展。共用类型置于 `src/typings/becoder-beacon.d.ts`，若 GCC 侧使用则同步 `G/tsconfig.json` 和 `G/tsconfig.test.json` 的类型输入。

**Interfaces:** 工作台以一次性动作 ID 绑定本次悬浮和用户点击，`_becoder.beacon.analyzeDiagnostic` 只凭有效 ID 领取宿主悬浮目标 `DiagnosticTargetRef`（文档、版本、来源、级别、范围、消息及关联位置指纹）；GCC 导出 `resolvePublishedDiagnostic(ref: DiagnosticTargetRef)`，仅对唯一有效发布返回诊断及当前性检查。`captureDiagnostic(ref: DiagnosticTargetRef): Promise<AuxMaterial | undefined>` 从同一已打开文档取稿；本地身份不进提示。

- [ ] 先测 `hover must not select`、`two errors overlap`、`dirty edit invalidates streaming`：同位置不同消息或同消息不同关联信息不能误取；无法唯一定位或伪造命令参数时请求为零。`editor.getSelection()` 不变；首尾带哨兵的未保存长稿完整入模，改稿后迟到增量计数为零。先跑 K、X(悬浮测试)、G、B。
- [ ] 针对现有 `sortedHoverParts[0]` 与通用菜单 `setSelection` 单独接入有目标的操作；不改变其余菜单。仅普通 C/C++、`BeCoder GCC`、Error、唯一可定位时，在原生动作后追加蓝字，覆盖有／无快速修复及异步返回。不注册选区分析，不靠颜色、光标或自动选中。排除 Notebook 映射目标、Warning 和其他来源。
- [ ] GCC 在发布／撤销时维护与发布版本对应的身份，不改变调度、合并去重或诊断显示。点击及受理前核对源实例、版本、当前诊断和访问权限，整稿用 `document.getText()`，过滤保留换行。只带语言、错误正文、范围及关联说明和位置，不附绝对路径、不补读头文件、不重新编译。
- [ ] 点击后 T2 创建标签并立即尝试 T3、T4；门禁冲突仅保留材料与提示。原稿失效前尚未受理则提示重新打开最新诊断；初次分析中改变或关闭文档则取消、保留已有文字并标记旧稿，不能重试旧稿冒充新分析。完成后解除监听，已完成内容不随编辑改写。
- [ ] 重跑 K、X(悬浮测试)、G、B、R。验证关闭重开同路径、诊断替换、跨文件关联、超预算和凭据过滤；不请求局部替代稿，不运行、不修复。悬浮目标与 GCC 发布身份若不能对应，阻断入口，不退回「第一条错误」。

### T13：全链路回归、随包声明与负责人验收

**Files:** 修改 `build/lib/test/oiExtensionBoundary.test.ts`、`extensions/MS-CEINTL.vscode-language-pack-zh-hans/translations/main.i18n.json`、`B/l10n/bundle.l10n.zh-cn.json` 及对应菜单语言文件；复核 `B/build.mjs`、`B/.vscodeignore`、`build/azure-pipelines/win32/verify-becoder-package.ps1`。仅新增独立随包文件时补对应包检查。最后按实现事实同步 `B/README.md`、`O/README.md`、`P/README.md`、`docs/beacon/prd.md`、`docs/beacon/architecture.md`、`docs/beacon/implementation-status.md`，根 `README.md` 与 `README.en.md` 仅在对应描述变化时同步。

**Interfaces:** 入口清单以设计 §1 为断言表，产物沿用 `dist/extension.cjs`、`dist/beacon.js`、`dist/beacon.css`、`dist/syntax-worker.js` 和 `dist/ThirdPartyNotices.txt`。不给临时标签新增磁盘格式、模型工具或公开扩展 API。

- [ ] 加 `selection menu matrix` 与 `auxiliary assets and notices`，分别用错误菜单位置和缺声明的测试样本证明断言能失败；不删除真实资源。核对中英键、私有命令隐藏、无多余入口或语音资源。跑 `pnpm run test-build-scripts`，修正归属清单后重跑。
- [ ] 用唯一合成标记跑诊断、引用、翻译、查词、取消、重开全链路，比较受控传输、日志与存储前后差异。除用户明确交给主草稿的材料和偏好设置外，临时标记不得进入持久化。重跑 B、R、P、O、G、E、K、N、全部 X、附件渲染及 `pnpm --dir extensions/becoder.beacon run lint`。补 `pnpm --dir extensions/becoder.cph run test-focus` 和最新 Notebook 构建后的 `pnpm --dir extensions/becoder.notebook run test`。
- [ ] 最终工作区执行 `pnpm run typecheck-client`、`pnpm run compile-oi-extensions`（各 120 秒），`pnpm -C build run typecheck`、`pnpm run test-build-scripts`、`node build/azure-pipelines/win32/verify-becoder-language-pack.ts extensions/MS-CEINTL.vscode-language-pack-zh-hans/translations/main.i18n.json`、`pnpm run valid-layers-check`、`pnpm run eslint`、`pnpm run stylelint`。核对现有产物包含真实术语、许可与 UI，并确认测试未混入发行文件。失败先重跑最小归属检查，再按影响重跑后续项。
- [ ] 按真实结果更新文档，执行 `pwsh -NoProfile -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1`、`git diff --check` 并单独检查未跟踪文件。最终只读复核范围、接口、错误路径、退出清理、语言、许可和证据。未测、阻塞、通过分别记录，不提前勾选。
- [ ] **另行获准才构建**：确认仓库同级 `VSCode-win32-x64` 无需保护的个人数据或运行进程，按标准顺序复核源码后 `pnpm run gulp vscode-win32-x64-min`（300 秒）。只授权 Stage 则成功后交付即停；不自动验包、安装、启动、提交或发布。
- [ ] **负责人桌面验收**：两主窗口同根与不同根，重复右键、最小化、任务栏、跨屏缩放、长标签、关末标签、主窗重载、中文输入中后台完成；再走原有代码／Notebook 询问、整题翻译、Runner、CPH、交题与评测焦点。真实模型分析效果、九词逐条质量、Windows 外观与使用体验分别记录，本地模拟或 Stage 不替代任何一项。

## 设计覆盖与停止条件

| 设计 | 归属任务 | 合并前要求的证据 |
| --- | --- | --- |
| §1 入口 | T6、T9–T12 | 正反菜单矩阵、主草稿不误投、无额外入口 |
| §2 窗口 | T1、T2、T5 | 首次创建竞态、最小化恢复、工作台焦点与终止清理 |
| §3 材料 | T2、T4、T6、T8、T10–T12 | 请求体白名单、选区与诊断当前性、无额外持久化 |
| §4 并发与故障 | T2–T5、T8 | 双槽并行、拒绝不重放、旧代无权写入、主聊天冷启动 |
| §5 翻译与词典 | T7–T9 | 九词实证、五种降级、仅手动普通翻译、无音频 |
| §6 职责 | T1–T13 | 分层检查、旧路径回归、许可和本地化 |
| §7 验收 | T13 | 分列源码、真实服务、构建、负责人实机结论 |

当前按方案 A 实施，任一任务遇到无法保证来源身份、材料权限、焦点或许可的情形，停在受影响边界，提供复现与选项。不得用降低保护、扩大材料、偷偷换源或绕开用户操作来换取通过。Git 提交、推送和发布另等明确指令。
