# OJ Connect 会话、提交与结果可靠性 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复已有正式快照丢失、登录刷新反馈与取消缺口，并在实际协议证据支持下改善蓝桥只读恢复及 CF 提交准备，保持一次发送与记录归属。

**Architecture:** 原生 SessionClient 继续拥有真实 Session、身份核验及本站协议；扩展负责提交编排、登录视图和结果展示，Beacon 只观察既有事实。公共确定缺口先独立回归；CF 静态解析及蓝桥官网状态解释分别受现场证据门控制，不重建统一会话框架。

**Tech Stack:** TypeScript、Electron Session／IPC、Code - OSS services、VS Code extension／Webview、Acorn、Node test／Mocha、现有 JSDOM／Playwright 测试。

**Spec:** [已批准设计](../specs/2026-12-01-oj-connect-session-submission-reliability-design.md)。日期：2026-12-01；更新：2026-12-02。状态：Native 公共修复、最终验证和 stage 交付已完成，负责人已确认五站提交体验达到基线并授权 Git 归档；蓝桥首次回执异常与协议证据门仍保留，协议专项部分阻断。

## Global Constraints

- 基线：`BeCoder_Perf@edb614bd9d9ce4fd7df1defbba569c9330866756`，跟踪 `origin/BeCoder_Perf`。执行前重新检查；保护工作区已有修改，不自动建备份提交。
- 产品服务同一份 C/C++ 源码的竞赛工作流。本批覆盖蓝桥、CF 及五站公共回归，不扩展题型、语言或认证方式。
- 用户主动交题；source／report 各最多一次。受理不明、取消、超时后的继续查询只 GET 原尝试，不补发 source／report。
- 记录继续强核对账号、题目、语言、仅 CRLF→LF 归一化的源码及本人列表中的同 ID；不认领最近 AC，不用全 AC 点卡推导整体 AC。
- 蓝桥每个允许的读取阶段首轮加最多两次恢复，退避 `1000／2000 ms`，可取消；整轮约 `120000 ms`。不叠加 transport、account 与外层网络重试，不延长期限。
- 登录检查状态独立于 `LoginSummary.state`；只合并正在进行的同上下文登录探测，不增加完成结果 TTL 或提交身份缓存。
- 保留上一批同步接管／异步保存、未保存源码、CPH／Runner／Notebook、目录、题面、阅读布局及 Beacon 权限／存储边界。
- 不执行网站脚本、不隐藏预热、不伪造令牌，不持久化待发事务，不改共享 TLS／代理／证书；不增加生产依赖、版本或许可变更。
- 计划编写阶段未修改产品；负责人现已批准本计划并授权 Native 实施。网站登录／验证和最终运行验收由负责人完成，代理真实交题不在授权内。
- 实施阶段的最终 Windows 序列为 `typecheck-client` → `compile-oi-extensions` → `vscode-win32-x64-min`，外部上限分别 `120／120／300 秒`；stage 成功后交付负责人，不自动追加 package／Setup／GUI／Git。

## Review Focus

1. 已有终态快照后网络失败、旧读取或旧进度晚到：保留已核验结果，不能回退或重复观察（Task 2：`seed survives failed refresh and stale progress`）。
2. 两个登录等待者中一个取消、最后一个取消：前者不杀共享请求，后者确实终止底层（Task 4：`one waiter cancels`／`last waiter cancels`）。
3. 凭据轮换与网络失败交错、接近总期限：不产生嵌套重试或额外 dispatch（Task 5：`credential rotation shares read budget`／`deadline forbids another dispatch`）。
4. 取消先于 Session 获取完成、范围变化后旧 finally 返回：不晚发请求、不清掉新任务（Task 3／4：`reset retires old round`／`cancel before session acquisition`）。
5. CF 有初始字面量，但后续函数、未知条件或可达语句改令牌：Task 6 的设计目标是仍拒绝准备且源码发送为零（`unknown token write remains blocked`）。本任务因 E-CF 阻断尚未实施，基线对方括号／复合写入的识别缺口仍存在，不能当作当前保证。

---

## 文件与责任

下文 `O/` = `extensions/becoder.oj-connect/`，`N/` = `src/vs/platform/browserView/`，`W/` = `src/vs/workbench/contrib/browserView/`。所有命令从仓库根运行，命令中的路径写全。

| 切片 | 拟修改的产品文件 | 测试／证据文件 |
| --- | --- | --- |
| Task 1：安全阶段事实 | `N/electron-main/{lanqiaoTransport,lanqiaoSessionClient,codeforcesSessionClient,browserViewMainService}.ts`；`O/src/messages.ts`；`O/l10n/bundle.l10n.zh-cn.json` | `scripts/test-lanqiao-session.cts`；`N/test/electron-main/codeforcesSessionClient.test.ts`；`O/test/submissionUi.test.ts`；新建 `docs/oj-connect/session-submission-reliability-evidence-2026-12-01.md` |
| Task 2：初始快照 | `O/src/{domain,workflowController,extension,recordController}.ts`；`O/src/views/recordPanel.ts` | `O/test/{domain,workflowController,submissionController,pendingQuery,recordController,views}.test.ts` |
| Task 3：登录刷新 | `O/src/views/{loginModel,loginView,loginContent}.ts`；`O/l10n/bundle.l10n.zh-cn.json` | `O/test/loginView.test.ts`；`O/test/submissionUi.test.ts`；`O/test/render.mts` |
| Task 4：登录原生拥有者与取消 | `N/common/browserView.ts`；`N/electron-main/{browserViewMainService,lanqiaoSessionClient}.ts`；`W/electron-browser/features/browserOjConnectFeature.ts`；`O/src/browserHost.ts`；`O/src/adapters/lanqiao/adapter.ts` | `scripts/test-lanqiao-session.cts`；`W/test/electron-browser/browserOjConnectFeature.test.ts`；`O/test/lanqiaoAdapter.test.ts`；`O/test/browserHost.test.ts` |
| Task 5：蓝桥 GET 恢复 | `N/electron-main/lanqiaoSessionClient.ts`；仅证据证明映射有误时修改 `N/electron-main/lanqiaoProtocol.ts`；安全传输分类沿 Task 1 | `scripts/test-lanqiao-session.cts`；`N/test/electron-main/lanqiaoProtocol.test.ts`；Task 1 证据文档 |
| Task 6：CF 有限静态提取 | `N/electron-main/codeforcesProtocol.ts` | `N/test/electron-main/{codeforcesProtocol,codeforcesSessionClient}.test.ts`；`N/test/electron-main/codeforcesFixtures.ts`；`scripts/test-codeforces-host.cts`；Task 1 证据文档 |
| Task 7／8：回归与交付 | 当前 `O/README.md`、`docs/oj-connect/architecture.md`、`docs/oj-connect/lanqiao-runtime-contract.md`、本计划／设计状态 | 既有五站测试、Task 1 证据文档及本批独立验证台账 |

不直接编辑 `out/`、`out-test/`、`.build/` 或依赖。新增文件前在该所有权区域读两份邻近文件；测试遵循现有 fixture、屏障、copyright 与导入习惯。文件表是预计影响面，新增越界文件须先解释其必要性。

每个任务第一次正式 RED／GREEN 前均先完成该命令及其依赖的只读预检，冻结实际参数、输入和超时并记台账；后续文件或命令变化先更新冻结清单。Task 8 是最终复核，不是第一次执行预检。

## Task 1：建立安全阶段诊断与证据门

**Files:** 使用文件表 Task 1；证据文档只记录脱敏事实、未证事项和实际读取次数，不保存完整响应。

**Interfaces:**

- 保留 `LanqiaoTransport.request(operation, signal, beforeDispatch?)` 签名；在 transport 内定义 `LanqiaoRequestError extends Error`，只携带固定 `operation: LanqiaoOperation['kind']`、`failure: 'transient-network' | 'timeout' | 'cancelled' | 'invalid-response' | 'other'`、`dispatchReached: boolean` 与安全错误码。
- `LanqiaoSessionPorts` 增加 `trace?(event: string, details: Record<string, string | number | boolean>): void`，与 CF 既有 trace 约定一致；主进程接入现有日志所有者，记录失败不影响请求。
- 保留 `userError(error: unknown): string`；具体操作上下文仍由提交／结果拥有者表达，不把任意原始异常跨 IPC 公开。
- 产出 E-CF／E-LQ／E-LOGIN／E-REOPEN 证据表，记录构建、场景、时间、固定操作、分类及未满足条件；Task 6 消费 E-CF，任何蓝桥判词映射变更消费 E-LQ。

- [x] **Step 1：准备本批验证编排。** 只读参考旧 `run-check.mjs`／`run-electron.mjs`，在 `tmp/oj-connect-reliability-20261201/` 新建本批 runner 与 `validation.jsonl`；预检本任务 P1/P2/Q3/N5/N6 的真实依赖与 fixture，冻结命令、输入、子进程环境和超时。runner 的 lint／文档输入清单在实际变更确定后再冻结，不覆盖旧证据。
- [x] **Step 2：补阶段与脱敏失败回归。** 原生用已拦截 Session／fake transport：`parse failure follows successful GET` 断言 CF 请求完成后独立出现解析失败，`assert.equal(sourcePosts, 0)`；`dispatch facts are distinct` 分别断言 source/report 已消费、到 dispatch 边界、收到响应三项，不互相推导；`diagnostics redact secrets` 用哨兵 Cookie／token／源码／HTML／报告，断言日志 JSON 不含任何哨兵，未知异常只输出固定分类。
- [x] **Step 3：运行 RED。** 先 P1/P2，再 `node --test extensions/becoder.oj-connect/out-test/test/submissionUi.test.js`；Q3 后运行 N5/N6 覆盖原生断言，要求缺失阶段分类／诊断导致指定断言失败。记录 RED 及命令，不将编排失败当 RED。
- [x] **Step 4：实现诊断和最小错误映射。** CF 网络与 parse 分别记开始／结束／失败；蓝桥 request 记操作、耗时、状态、安全类别，client 记 generation/revision、关联 ID 是否存在及发送事实。transport 不重试；暂时网络首批仅识别 `net::ERR_CONNECTION_RESET`、`net::ERR_CONNECTION_CLOSED`、`net::ERR_TIMED_OUT`、`net::ERR_NETWORK_CHANGED`，未知创建异常／其他代码标 `other`，本地 timeout／cancelled 独立分类。仅已知固定安全码和受限 HTTP 状态可进入日志／UI 插值，不回显任意异常消息。固定码 `codeforces-nonliteral-token` 提示“提交准备失败，源码未发送”；保留明确登录、验证、重复源码分类，未知结构不统一归咎登录。英文／简中同步。
- [x] **Step 5：运行 GREEN。** 重跑本任务 RED 命令，断言通过；检查 trace 抛异常时主流程与清理仍完成。产品结果提示仍由实际阶段决定，未确认不能写成未发送。
- [x] **Step 6：建立 E1 与只读 E2 采证清单。** 创建证据文档，先填用户已提供现象／当前源码事实／待证三栏。记录负责人实际使用的构建路径、版本、可核对的源码信息、退出类型、存储范围、操作步骤及登录刷新各阶段耗时；旧构建现象不能标成新源码已复现。
- [ ] **Step 7：按以下界限采证并记录证据门。** 由负责人在合法当前会话完成登录／验证与采证；代理操作产品须有对应明确授权。没有可用会话或题号时记阻断，Task 2–5 可以继续；不得为补证新交题。

| 证据门 | 固定入口、次数与输入 | 产出与停止条件 |
| --- | --- | --- |
| E-CF | 使用负责人确认的本次普通结束场练习题；入口沿 `CodeforcesSessionClient.prepare`：`codeforcesOrigin + '/contest/' + contest + '/submit?problemIndex=' + index`，contest/index 来自 `codeforcesProblemParts(problem)`。分别在当前进程、完全退出重开、窗口重开、页面重开各读一次；故障时该场景最多额外读一次，表单总量最多 8 次 GET，不做 POST，不先预热。2192/A 仅是历史 fixture，不能代作本次题号 | 保存令牌赋值的 AST 类别、顺序、作用域、条件及成功／失败对照，不保存值或脚本；若缺故障结构或实际依赖动态初始化，CF 兼容切片保持阻断 |
| E-LQ | 仅问题 2097 的两条既有记录；第二 ID `6b0ecbf54ba6241180188eb4`，第一完整 ID 由负责人从官网提供。每轮顺序为 account-before → 两条 detail → 同题本人列表 → account-after，共 5 GET；最多在 0/5/15 秒三个时点取样，前轮未完跳过，总上限 120 秒，不调用 execute/source/report | 对照官网词、详情／列表公开状态类型与有界值、完成标志、已有点卡和时间；未知 ID 不猜认，身份变化立即停止。未证实前不改 Fail／Pass 映射，不声称第二次提交改变第一条 |
| E-LOGIN／E-REOPEN | 记录现有登录刷新触发次数及固定 account 读取的耗时；按 Task 7 三类重开步骤检查，不增加隐藏请求 | 区分 UI 等待、真实网络、凭据轮换和失效；不从“半分钟”倒推两次 15 秒超时或共同根因 |

## Task 2：贯通初始正式快照并保留后续失败前的结果

**Files:** 文件表 Task 2；四条入口及 Beacon 观察路径必须一起核对。

**Interfaces:**

- `domain.ts` 新增 `validateRecordForRef(ref: RecordRef, raw: unknown): RecordSnapshot`，复用现有 ref／snapshot 校验，再匹配 site、nativeId、problem URL、record ID／URL；`validateOutcome` 与 `RecordController.track` 共用，不放宽字段或身份规则。
- `SubmissionHost.openRecord(record: RecordRef, sourceUri: string, scope?: IBeaconCollectionScope, attemptId?: string, presentation?: ImportPresentation, initial?: RecordSnapshot): Promise<void>`。
- `RecordPanel.open(input: RecordRef, sourceUri = '', scope?, attemptId?, presentation?, initial?: RecordSnapshot): Promise<void>`；`queryPending` 的接管回调改为 `adopt(record: RecordRef, initial?: RecordSnapshot): void`，继续查询本地回调同步追加同一可选参数。
- `RecordController.track(input, onUpdate, signal)`、`RecordCapture.accept/finish` 签名保持；initial 用于展示，首次观察仍由原提交／继续查询发布者负责一次。

- [x] **Step 1：补四入口与错误归属回归。** `initial snapshot reaches all record entry points` 通过真实 workflow／pending／panel，分别覆盖直接提交、预览升级、继续查询、通用 open；断言首帧 `assert.deepStrictEqual(state.snapshot, initial)`，完整 `finished` 初始快照 `assert.equal(reads, 0)`，无 initial 时实际读取一次。把 `views.test.ts` 中“升级后 snapshot 仍 undefined、必须等重读”的旧预期替换为新要求。
- [x] **Step 2：补交错与观察回归。** `seed survives failed refresh and stale progress`：显式继续查询失败后 snapshot／点卡不变、更新失败提示与继续查询可用；旧 track／旧 preview progress 晚到不能覆盖。`mismatched seed never displays or publishes`：逐项改 site／题目／ID／URL，断言显示与观察次数均为零。`initial observation stays single and asynchronous`：`assert.equal(initialObservations, 1)`，慢保存／拒绝保存不拖住清理或下一次提交；关闭预览不复活，release 保持一次。
- [x] **Step 3：运行 RED。** P1/P2 后运行 A2，断言失败点为快照丢失／旧行为／缺归属校验，不删原有生命周期与关闭保护断言。
- [x] **Step 4：实现校验与交付。** 上游在发布与交付前校验；`workflowController`、`extension.ts` 的直接／继续查询路径传递 `observed.snapshot`；`RecordPanel.finish/adopt/open` 先退役旧读取、同步设置合格快照再展示／安排跟踪。已有面板也处理当前有效 initial，布局 await 后再次检查 owner/version/closed。只有引用时保持旧读取；完整终态免立即首读；queued/judging/unknown 仍遵守本站跟踪与 Luogu unknown 手动继续规则。
- [x] **Step 5：运行 GREEN。** 重跑 P1/P2/A2；确认显式继续查询仍真实发起读取、后续真实新快照仍进入原 capture、保存失败只记录既有安全错误。

## Task 3：登录刷新即时反馈、逐站完成与有界合并

**Files:** 文件表 Task 3；不改公共 `src/typings/becoder-oj-connect.d.ts` 中认证枚举。

**Interfaces:**

- `loginModel.ts` 导出 `interface LoginRow extends LoginSummary { readonly checkState: 'idle' | 'checking' | 'complete' | 'failed' }`。
- `loginRows(adapters: readonly OjAdapter[], signal: AbortSignal, onUpdate?: (row: LoginRow) => void): Promise<LoginRow[]>`，每站完成即可回调，返回仍按现有五站顺序；取消后不回调。
- `LoginView.refresh(reset = false): Promise<void>` 保持入口。round 保存 controller／promise／again；同范围重复调用返回当前 promise 并设置一个 again 意图，当前轮结束后最多启动一次尾随轮；强 reset 取消旧轮并创建新轮。
- `loginContent` 首参改为 `readonly LoginRow[]`，末尾增加检查状态文案 `checks: Record<LoginRow['checkState'], string>`，由 view／render 调用方显式提供；SSR 与 postMessage 同时携带 `checkState`，认证仍为 `data-state`，检查状态用 `data-check-state`。所有直接调用与行 fixture 同步更新，不依靠类型断言绕过。

- [x] **Step 1：补可见反馈与慢站回归。** `refresh shows checking before any response` 断言任何 promise resolve 前五行已发 checking；`fast sites publish before slow Lanqiao` 用屏障挂住蓝桥，断言其他四行 complete 已发布；`failed probe remains unknown` 断言网络／结构失败为 `{ state: 'unknown', checkState: 'failed' }`，不会显示 signed-out。初始未请求为 idle，无 adapter 为 unavailable/complete。
- [x] **Step 2：补合并与上下文回归。** `refresh burst keeps one trailing intent`：首轮未完成连续点十次，首轮每站调用一次，结束后仅尾随一次；`reset retires old round`：切范围立即取消、清旧标签，旧结果／finally 不发布也不清新 round；dispose 后 `postMessage` 和 `onSignedIn` 均无新增。保留并调整原测试中刷新废弃旧轮的预期，强 reset 失效保护不得删除。
- [x] **Step 3：运行 RED。** P1/P2 后运行 A3；确认上述即时与逐站断言失败。
- [x] **Step 4：实现模型与视图 round。** 用站点行级回调更新，round 身份守卫所有回调和 finally；checking 行使用 `{ site, state: 'unknown', checkState: 'checking' }`，私有保存上次完成摘要用于真实 signed-in 转换，不以旧标签／profile 表示当前身份。unknown 对应 failed；`onSignedIn` 只对当前轮真实状态转换触发。保留名称按钮、原站点图标、账号入口、ACM／目录／题面侧设置。英语／简中检查文案同步，SSR 与动态更新一致。
- [x] **Step 5：运行 GREEN。** P1/P2/A3，并在 Task 7 的 Q4 验证真实渲染代码下中英文 checking／failed、按钮与设置交互；不得以 JSDOM 通过声称产品视觉验收。

## Task 4：蓝桥登录探测共享、等待者取消与 bridge 贯通

**Files:** 文件表 Task 4。先补原生等待者测试，再贯通固定命令；不把 AbortSignal 跨 IPC 传输。

**Interfaces:**

- 原生 `LanqiaoSessionClient.loginSummary(signal: AbortSignal): Promise<LoginSummary>` 签名保持；仅同 client 的 window／Session／generation／credentialRevision 相同请求复用一个 `loginRead`，保存 controller、promise 和 waiter 集合。
- `IBrowserViewService.readOjLogin(id: string, windowId: number, site: 'luogu' | 'atcoder' | 'nowcoder' | 'codeforces' | 'lanqiao', requestId?: string): Promise<LoginSummary>` 末尾追加可选 ID；新增 `cancelOjLoginRead(windowId: number, requestId: string): Promise<void>`，仅取消所属窗口该等待者。
- 固定命令 `_becoder.ojConnect.lanqiao.loginSummary(requestId)`／`_becoder.ojConnect.lanqiao.cancelLoginSummary(requestId)`；`LanqiaoHost.loginSummary(signal?: AbortSignal): Promise<LoginSummary>`，CommandLanqiaoHost 及 adapter 传递信号。其他四站保持现有参数与协议。
- requestId 遵现有 `[a-zA-Z0-9-]{1,100}`，主进程以 `login:${windowId}:${requestId}` 登记至 `ojReads`、操作类型 `loginLanqiao`；重复活动 ID 拒绝，未知／他窗 ID 取消无效。

- [x] **Step 1：补原生共享回归。** `same-context login reads share one request` 断言并发两次 account GET=1；`one waiter cancels` 断言第一调用结束、第二正常收到真实摘要且底层未 abort；`last waiter cancels` 断言最后退出后底层 abort=1、监听器清理。`new revision cannot join retired read` 覆盖凭据轮换／真实换号／dispose，旧 finally 不清新 loginRead；连续完成后再查询仍新 GET，无 TTL。
- [x] **Step 2：运行原生共享 RED。** N6 记录指定次数／取消断言失败。
- [x] **Step 3：实现原生共享。** 只在 loginSummary 拥有者实现 waiter 退役和当前性检查；提交 `account` 强核验不使用共享结果。credentialRevision 变化先按既有 account 规则确认真实身份，不直接当换号。
- [x] **Step 4：运行原生共享 GREEN。** N6 的共享、取消、revision 与清理断言全部通过。
- [x] **Step 5：补取消链回归。** `cancel before session acquisition` 在 workbench 获取 Session 的 await 前用屏障取消，断言 service.readOjLogin=0；`login cancel remains window scoped` 检查未知 ID／他窗取消、重复 ID、已结束 ID、新 scope、信任撤销和 lifecycleEpoch 变化。扩展 adapter／CommandHost 测真实信号触发固定取消命令，取消后旧回包不得呈现。
- [x] **Step 6：运行取消链 RED。** P1/P2/A4、B0/B1 与 N6 记录断言失败。
- [x] **Step 7：实现必要 bridge 接点。** CommandHost 分配 ID 并及时注销监听；workbench 在任何 Session await 前同步登记请求 owner，取消／范围变化退役 owner，await 后再验 owner／epoch；主进程把该等待者 controller 传给真实 client。沿 `ojReads` 与既有 cancelLanqiaoOperations/cancelOjOperations 清理；finally 只移除同一 owner，不增加无限取消墓碑。IPC 仍走既有 ProxyChannel，不新增任意 URL 网络接口。
- [x] **Step 8：运行取消链 GREEN。** 重跑 P1/P2/A4、B0/B1、N6；同时验证页面 Browser Get Session 与提交持久 Session 的既有归属不变。

## Task 5：蓝桥只读恢复与整轮期限，保护发送事实

**Files:** 文件表 Task 5；依赖 Task 1 的安全分类、Task 4 的原生取消。E-LQ 未通过时允许改善已有 GET 可靠性，不调整官网判词或 report 语义。

**Interfaces:**

- client 内新增 `type LanqiaoReadOperation = LanqiaoOperation & { kind: 'account' | 'execute' | 'record' | 'records' }`；`interface LanqiaoReadStage { readonly deadline: number; requests: number; recoveries: number }`，计数从 0 开始，deadline 为该轮绝对期限。
- `readJson(operation: LanqiaoReadOperation, signal: AbortSignal, stage: LanqiaoReadStage): Promise<Record<string, unknown>>` 仅负责一次逻辑只读阶段的有限恢复；`account(signal: AbortSignal, stage?: LanqiaoReadStage)` 复用同阶段计数。无 stage 的普通登录保留既有凭据重读，不增加网络重试。
- `send/confirm/reconcile/readRecord` 贯通该轮唯一绝对 deadline 和合成取消信号；仅接入提交执行及记录确认中的 account／execute／record／records，题面／目录不新增恢复策略。每次逻辑 account／execute poll／detail／own-list 单独 stage，同一 account 的凭据重读与网络恢复共享最多三次物理 GET。沿既有 `ports.now/pause` 测量，保留正常 execute 轮询间隔。

- [x] **Step 1：补恢复次数与范围回归。** `transient read recovers twice` 用 fake clock／pause 逐个覆盖四种允许 GET，断言 `requests===3`、`delays` 为 `[1000, 2000]`；成功恢复不额外重复本次逻辑读取。`nonrecoverable read never retries` 表驱动覆盖 401/403/429、取消、非法目标、JSON 结构、身份变化、源码／语言 mismatch 以及未分类异常，断言恢复次数为零。
- [x] **Step 2：补总预算与发送权回归。** `credential rotation shares read budget`：轮换夹杂暂时失败最多三次物理 GET；`deadline forbids another dispatch`：剩余时间不足时无额外 dispatch，整体 `<=120000 ms`；`cancel during retry delay`：1 秒／2 秒等待各取消一次，后续 GET/POST 无新增；`persistent failure does not restart outer retries`：耗尽立即退出该轮。`report response lost stays read only`／`stop before report stays read only`：继续查询时 `assert.equal(sourcePosts, 1)`、`assert.ok(reportPosts <= 1)`，原流程已消费的 report 永不补发。
- [x] **Step 3：运行 RED。** N6 启动真实 client＋拦截传输，要求次数／退避／期限断言失败，不只测试 readJson helper。
- [x] **Step 4：实现读取阶段。** 只接入 allowlist GET；暂时网络、单请求读取超时和 HTTP 5xx 首轮后最多两次恢复，每次等待及 dispatch 前检查上下文、取消、阶段次数和同轮剩余期限。单请求仍最多 15 秒，并被剩余整轮期限更早终止；超时、取消、失效清理所有等待。account 的 revision 重读不另开网络预算；transport 零重试，外层对耗尽错误直接退场。
- [x] **Step 5：保留原受理与发送规则。** detail 404／本人列表未出现沿原 pending 轮询，不当暂时异常叠加恢复；真实未完成 execute 沿原间隔。原流程仍有效且 report 未消费时才可继续一次发送；已经返回 pending/cancel/timeout 的尝试只走 reconcile GET。无合法 ID 不扫描最近记录。
- [x] **Step 6：运行 GREEN。** N6 加既有 lanqiaoProtocol 测试；校验原始源码只做 CRLF→LF、同题不同账号／语言／ID 仍无法通过，20 个 AC 点卡且缺正式汇总仍非整体 AC。
- [ ] **Step 7：处理证据支持的状态映射差异。** E-LQ 若证明当前映射错误，先在证据表冻结实际字段／值／官网含义，再在 `lanqiaoProtocol.test.ts` 写 `official status follows evidenced completion fields`，记录 N6 RED，最小修改 `lanqiaoProtocol.ts` 后记录 N6 GREEN；没有差异则记录无需改动，没有证据则保留 L05 待证。若需补 report／新核对来源，停止并返回设计审阅。

## Task 6：依据本次表单证据修复 CF 静态提取

**Files:** 文件表 Task 6；只在 Task 1 E-CF 通过后实施本任务解析修改。诊断改善本身不算协议修复。

**Interfaces:** 保留 `parseCodeforcesForm(problem: ProblemRef, html: string): Promise<CodeforcesForm>`。内部集中为 `staticCodeforcesTokens(scripts: readonly string[]): { ftaa: string; bfaa: string }`，按 HTML 中脚本顺序做有限 AST 判定；目录 `parseCodeforcesLanguages` 不授予发送许可。

- [ ] **Step 1：冻结允许结构。** 用当次脱敏结构确认是否落在以下有限语法：顶层按序的 `window._ftaa/_bfaa = 非空字符串字面量`；后续无 else 的 `if (!window._ftaa)`／`if (!window._bfaa)`，且条件可由同次已知非空初值证明为 false。只排除这个已证实不执行的分支；保留既有长度 1024／AST 节点 100000 限制。若本次结构不在此边界，停止解析切片并返回设计，不扩成 JS 解释器。
- [ ] **Step 2：补正反例。** `evidenced dead fallback keeps current literal tokens` 把本次结构替换成无真实令牌 fixture，断言字段来自该次有效初值；准确替换现有“有效初值之后无效 fallback 仍必拒绝”的断言。`unknown token write remains blocked` 覆盖未知条件、可达非字面量、函数／回调中的写入、作用域／顺序不明；加缺失、空、冲突、超长、真正动态初始化、output-only／账号／题目／Practice／CSRF 异常，全部保留拒绝。
- [ ] **Step 3：运行 RED。** N5 含 protocol／SessionClient／host；已证实成功结构在现有发送解析器失败，且未知结构原有拒绝仍通过。
- [ ] **Step 4：实现有限静态证明。** 只在冻结语法内排除可证明不执行的 token 赋值；未知 token 写入继续 `codeforces-nonliteral-token`。不 eval、不执行网页、不借旧值，不因读目录成功或找到过字面量而放行。其他表单核验与实时语言核验保持。
- [ ] **Step 5：运行 GREEN。** N5，集成断言有效 prepare 才产生 prepared，任一解析拒绝均 `sourcePosts===0`；真实 `codeforces-duplicate-source` 仍是源码 POST 后独立网站拒绝，不能认领旧 AC 或提示本次产生新记录。

## Task 7：五站公共回归、重开边界与当前说明

**Files:** 文件表 Task 7；沿 Task 2–6 测试文件加缺失交错，不新建跨站会话框架。

**Interfaces:** 无新增公共协议；消费 Task 2 initial、Task 3 LoginRow、Task 4 取消与 Task 5 deadline。证据文档追加“自动化／负责人实测／待证”，三个栏位分开。

- [x] **Step 1：补五站组合回归。** 在实际 controller／adapter 与 native host fixture 中覆盖同题直接提交、已有记录继续查询、慢保存、取消、失败后下一次提交、换号、Global／Workspace／临时页面 Session、信任撤销；断言不同站点语言／验证码／原生推送／轮询／唯一记录规则原样成立，所有路径最多一次发送、首帧不重复观察。运行相应 A2/A4、N1–N6、B1 的 RED→最小修复→GREEN；已有通过案例不为凑 RED 改坏。
- [x] **Step 2：补重开边界自动测试。** `new client does not resume old sends`：销毁旧 client/feature 后，用同合法持久 Session 建新拥有者，断言首次重新读当前账号／表单，源码／report 计数不因重建增加、旧 attempt 不可恢复；`new window never adopts previous owner response` 覆盖窗口 owner 更换和旧响应，页面重开不重建合法持久身份，也不自动交题。B1/N5/N6 验证；不宣称这些模拟即为全进程实测。
- [x] **Step 3：同步当前说明和本地化。** README／架构／蓝桥契约只写实际落地行为及未证边界，不将计划当实现。补现有 render 测试的中英文 checking／failed、保留快照与更新失败画面；运行 Q1–Q4，检查 JSON、文案键和交互。不得改安装包协议、版本或其他收尾专项。
- [x] **Step 4：整理负责人验收表。** 完全退出所有 BeCoder 进程后重开、关闭窗口后新开、仅关闭并重开题面／结果页三行分别记录构建与实际结果；每行检查首次登录反馈、CF 首次准备、蓝桥已有两记录继续查询、全局／工作区归属、无预热／自动提交。源码检查／stage 不能替填“通过”；新实交若需要，先明确题目、源码、语言、次数与停止条件后另获授权。

## Task 8：最终审查、冻结验证与 stage 交付

**Files:** 当前源文件、说明、独立 `tmp/oj-connect-reliability-20261201/` 台账；本计划／设计只更新真实阶段状态。

**Interfaces:** 台账每条包含 `id, phase, command, args, cwd, inputs, timeoutMs, startedAt, exitCode, failureClass, logPath, invalidates, requiredReruns`；缺入口／输入／依赖或 shell 错误记 orchestration，不归为源码失败。

- [x] **Step 1：主代理进行单独只读审查。** 按设计 C01–B01 逐项查文件／测试／现场证据，检查五个 Review Focus、所有接口调用、取消清理、未解决阻断、本地化与打包边界。若本轮选择 Native，在此安排一次新的只读审查；不得把自己审查称为独立批准。修正具体发现并重跑受影响最小检查。
- [x] **Step 2：完成正式验证预检并冻结命令。** 按下一节逐项核对真实入口、依赖、配置和普通输入，生成本批 runner／清单；只读参考此前 `tmp/oj-submission-lifecycle-20261201/run-check.mjs`、`run-electron.mjs`，不覆盖旧台账。Windows `.cmd` 参数按既有安全字符规则或结构化参数启动；Electron 仅对子进程移除 `ELECTRON_RUN_AS_NODE`。有意 RED 与最终 GREEN 明确分开。
- [x] **Step 3：运行最终源码矩阵。** 运行 Q1–Q4、N0–N6、B0/B1、L1–L4；A2–A4 已由 Q2 覆盖但保留各任务证据。发现缺入口或依赖先修验证编排并记录，不以旧 out 或替换命令静默通过。最终源码有新修改则只重跑受影响检查；最终矩阵必须全部对应交付源码。
- [x] **Step 4：运行获授权的 Windows 序列。** W1→W2→W3；非零或外部超时均失败，记录命令／原输出／类别，修正后从最小受影响项重跑，不能跳过失败进入构建。W3 成功即停止自动操作并交付该 stage 路径与源码标识。
- [x] **Step 5：交付验收边界。** 汇报落地切片、最终检查、现场采证与尚待负责人验收项。E-CF／关键 E-LQ 未解决时将专项标为部分完成且列阻断；只有关键协议问题解决且负责人运行验收通过才标整个专项完成。后续 commit／push、package／Setup 或代理 GUI 操作不由本计划默认触发。

## 验证命令矩阵与预检输入

以下是批准的实施命令清单；逐次结果见本地 `tmp/oj-connect-reliability-20261201/validation.jsonl`。预检通过只证明入口可用；执行结果才是验证证据。除 W3 为 300 秒、Electron 子进程为 60 秒外，外部上限均为 120 秒；长任务异步轮询，持续发送进展，不改变用户环境。

| ID | 精确命令／输入 | 依赖和通过标准 |
| --- | --- | --- |
| P1 | `npm.cmd --prefix extensions/becoder.oj-connect run compile-site-scripts` | package scripts、`build-site-scripts.mts`／esbuild 存在；生成当前 site-scripts，exit 0 |
| P2 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.oj-connect/tsconfig.test.json` | P1；tsc6、test config 存在；不得复用旧 out-test |
| A2 | `node --test extensions/becoder.oj-connect/out-test/test/domain.test.js extensions/becoder.oj-connect/out-test/test/workflowController.test.js extensions/becoder.oj-connect/out-test/test/submissionController.test.js extensions/becoder.oj-connect/out-test/test/pendingQuery.test.js extensions/becoder.oj-connect/out-test/test/recordController.test.js extensions/becoder.oj-connect/out-test/test/views.test.js` | P1/P2 后逐个检查生成文件；Task 2 断言通过 |
| A3 | `node --test extensions/becoder.oj-connect/out-test/test/loginView.test.js extensions/becoder.oj-connect/out-test/test/submissionUi.test.js` | P1/P2；Task 3 断言通过 |
| A4 | `node --test extensions/becoder.oj-connect/out-test/test/lanqiaoAdapter.test.js extensions/becoder.oj-connect/out-test/test/browserHost.test.js` | P1/P2；取消信号到真实固定命令 |
| Q1 | `npm.cmd --prefix extensions/becoder.oj-connect run typecheck` | 完整 tsconfig／site-scripts／webview／content configs；exit 0 |
| Q2 | `npm.cmd --prefix extensions/becoder.oj-connect test` | 编译当前全部 tests＋Node tests＋content-parser；不只跑 helper |
| Q3 | `npm.cmd --prefix extensions/becoder.oj-connect run vscode:prepublish` | 当前生产扩展与 Webview bundle 成功 |
| Q4 | `npm.cmd --prefix extensions/becoder.oj-connect run test-render` | Q3；真实 `test/render.mts` 导入根 `node_modules/@playwright/test/index.mjs`、扩展 esbuild、浏览器可执行文件；进程级 `BECODER_OJ_CONNECT_RENDER_AUDIT` 指向本批 render 目录。通过仅表示离线渲染回归 |
| N0 | `node scripts/build-oj-connect-fixtures.mts` | 生成当前 AtCoder／Luogu 原生 fixture 后检查实际文件 |
| N1 | `node tmp/oj-connect-reliability-20261201/run-electron.mjs scripts/test-atcoder-shortcut.cjs` | Q3/N0、`tmp/oj-connect-audit/shortcut-main.cjs` 与当前 workflow 产物；拦截请求，exit 0 |
| N2 | `node tmp/oj-connect-reliability-20261201/run-electron.mjs scripts/test-luogu-session.cts` | N0、`tmp/oj-connect-audit/native-luogu-client.cjs`；exit 0 |
| N3 | `node tmp/oj-connect-reliability-20261201/run-electron.mjs scripts/test-luogu-session-host.cjs` | N0、`tmp/oj-connect-audit/native-luogu-main.cjs`；exit 0 |
| N4 | `node scripts/test-nowcoder.mts` | 实际脚本、esbuild、Mocha／Electron 及 fixture；exit 0 |
| N5 | `node scripts/test-codeforces.mts` | 当前 protocol／SessionClient 单元与 `scripts/test-codeforces-host.cts` 主进程回归，不用 `--unit-only`；Q3 产物齐全，exit 0 |
| N6 | `npm.cmd run test-lanqiao-session` | `scripts/run-lanqiao-session-tests.mts`、`scripts/test-lanqiao-session.cts`；当前 protocol/client/host 拦截回归，exit 0 |
| B0 | `npm.cmd run transpile-client` | 无适用 watch 时生成当前 core 测试 out；不使用 `npm run compile`，exit 0 |
| B1 | `scripts/test.bat --run src/vs/workbench/contrib/browserView/test/electron-browser/browserOjConnectFeature.test.ts` | B0、`test/unit/electron/index.js`、脚本选用的 `.build/electron/BeCoder.exe` 与当前生成测试文件；bridge fixture，不访问真站，exit 0 |
| L1 | `node tmp/oj-connect-reliability-20261201/run-check.mjs L1 green` | runner 读取本批 `eslint-inputs.json`，用参数数组向 `node_modules/.bin/eslint.cmd` 传 `--max-warnings 0` 及冻结普通文件清单，并将展开结果入台账。输入为文件表实际新增／修改且存在的受影响 TS／JS 文件；先用 Git status 分类删除、目录，排除生成物；确认 `eslint.config.js`，exit 0 |
| L2 | `npm.cmd run valid-layers-check` | 核对实际 script／配置；core 接点变更无分层违反 |
| L3 | `node --test build/lib/test/oiExtensionBoundary.test.ts` | 核对入口／依赖；既有打包／边界策略通过 |
| L4 | `git diff --check`；`node tmp/oj-connect-reliability-20261201/run-check.mjs L4 green` | runner 读取本批 `content-inputs.json`，直接检查新增文档尾随空白／本地链接并 JSON.parse 变更 JSON；tracked diff 无错误，所有普通文件内容检查通过，文案键有 Q4 实际渲染覆盖。只有独立 CSS 文件实际变更才加入对应 stylelint |
| W1 | `npm.cmd run typecheck-client` | 所有必需源码检查 GREEN，外部 120 秒，exit 0 |
| W2 | `npm.cmd run compile-oi-extensions` | W1，外部 120 秒，exit 0 |
| W3 | `npm.cmd run gulp vscode-win32-x64-min` | W2，外部 300 秒，exit 0；生成当前 stage，随后停止自动操作 |

执行前把 L1 清单与 Q4 子进程环境等展开后的精确参数写入台账并冻结。新增／删除文件或更换入口时先修订预检与失效关系，不能把尚未存在的文件当检查通过。原生 fixture 必须拦截网站请求；真实账号访问不混入自动化测试。

## 设计覆盖与计划自审

| 设计验收编号 | 任务／证据 |
| --- | --- |
| C01–C04 | Task 1 阶段错误、Task 6 有限静态提取与 POST=0／重复源码独立分类 |
| L01–L04 | Task 5 次数、预算、取消、发送事实与强核验；Task 1 脱敏诊断 |
| L05 | E-LQ 真实详情／列表／官网对照；未证实时保留阻断 |
| P01–P03、B01 | Task 2 四路径、坏归属、旧响应与异步观察保存 |
| A01–A03 | Task 3 逐站刷新、Task 4 等待者／取消／强校验分离 |
| R01–R02 | Task 4/7 自动边界与负责人三类重开实测，分别记录 |
| F01 | Task 7 五站组合，Task 8 最终 Q/N/B/L 矩阵 |

本轮计划自审已逐项对照设计，核对新增接口与当前调用位置，确认五个 Review Focus 均有具名断言；纠正了 CF 采证入口及蓝桥映射文件归属，并将正式预检提前至每次验证之前。合成 fixture 与现场证据分栏，旧测试保护不得靠放宽断言绕过。任务以可独立验证产出划分，共用文件按顺序单写；计划编写时由主代理自审，未派实施代理，当时尚未执行产品测试与现场采证；当前实施进度另记如下。

本计划完成自审后交负责人审阅。建议选择 **Native**：本批多个任务共享 panel、client、bridge 接点，顺序连续实施便于守住上下文与失效边界，结束时再作一次新的只读审查。负责人随后审阅通过并选择 Native，实施已获授权。

## Native 实施进度（2026-12-02）

Task 1 安全诊断已落地，现场采证仍待证；Task 2–4 与 Task 5 的既有 GET 恢复已实现并经逐项 RED／GREEN。Task 7 的五站回归、离线渲染、当前说明和验收表已完成，表中真实产品三类重开均待负责人实测。补充覆盖布局等待前接管快照、迟到进度不得改写 attemptId、凭据 revision 交错、诊断异常与新 client 不恢复发送许可。

Task 8 已进行一次新的独立只读审查及主执行者单独审查。四个公共问题完成同一轮 RED／GREEN 修正：终态页显式查询按钮、畸形本人列表立即退场、HTTP 拒绝响应头优先分类、首次并发打开的面板归属。最后 Q4 曾因旧测试要求终态按钮不存在而失败；按已批准的显式查询行为纠正预期后完整离线渲染通过，且真实按钮连接生产 RecordPanel，断言零自动读取、点击只读原 ID 一次、失败保留 AC 与点卡。N6 为 47 项单元加 host，A2 为 160 项，Q2 为 414 项，B1 为 56 项；修后由主执行者验证，不称为独立审查批准了后续修改。

最终 L4a／L4 及 W1／W2／W3 均已 exit 0，W3 成功后按约交付并停止。stage 为 `C:\Users\Bc\Desktop\BeCoder\VSCode-win32-x64\BeCoder.exe`（2.2.1）；交付源码哈希保存在本批证据目录的 `source-snapshot.json`。2026-12-02 负责人确认稳定性显著改善、五站提交体验达到基线，并授权本地 commit 与推送 `origin/BeCoder_Perf`。归档前确认 36 个文件匹配交付快照，Q2 再跑 414 项通过；此后仅补验收文档及 hygiene 要求的一处 `for (; ;)` 空白修正，非空白 token 不变，受影响检查另记台账。

E-CF 缺当次故障表单 AST，Task 6 静态提取修改阻断；本次 CF 体验正常不证明历史根因已解决。E-LQ 缺第一条完整 ID 与官网同期对照，Task 5 Step 7 判词调整阻断；本次蓝桥首次提交仍回执未确认，后续提交顺利。代理真实官网 GET／source／report POST 均为 0。保持既有 CF 静态解析范围、蓝桥状态映射、一次发送、严格记录核验与重启不恢复任务。总体基线验收不替代三类重开的逐项实测，也不代表整个协议专项完成。新的按钮移除、错误引导和登录展示优化另行 brainstorm，尚未改动产品。
