# OJ Connect 提交会话与异步收尾 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 负责人已批准本计划并选择 Native；由主代理连续实施，最后安排新的只读独立审查。

**Goal:** 五站共享最小提交会话，可靠处理取消和释放，并让 OJ 观察保存与提交／查询 UI 收尾分离，保持一次发送和正式回执权威。

**Architecture:** 新建扩展内 `adapters/submissionSession.ts`，集中准备取消衔接、一次发送门禁和 cancel／dispose 的 Promise 幂等。站点保留具体 prepare、send 和特殊进度；控制器保留请求协调，浏览器宿主保留真实资源权威。观察发布者同步登记并接管独立快照，沿原 collection 流程异步保存；三条 UI 路径不等待持久化完成。

**Tech Stack:** TypeScript、现有 AbortSignal／Promise、node:test、OJ 既有 tsc6／esbuild 构建、Electron 拦截 Session fixtures、Gulp Windows staged build。

**Spec:** [已批准设计](../specs/2026-12-01-oj-submission-lifecycle-design.md)。Native 实施、最终源码与 native fixture 矩阵及复核已完成，W1／W2／W3 均退出 0；负责人已验收通过，并于 2026-12-01 授权本地提交及推送 `BeCoder_Perf`。

验收更新（2026-12-01）：本段在负责人验收及 Git 授权后补记；下文复选框与执行快照保留构建前状态，实际检查以 `validation.jsonl` 为准。整体验收不代表五站所有异常均已逐项实交验证。负责人新反馈的蓝桥偶发回执未确认另作后续专项，本批不宣称已修复该问题；原阶段 Git 限制由最新明确授权取代。

## Global Constraints

- 使用 `BeCoder_Perf` 当前工作区，跟踪 `origin/BeCoder_Perf`，基线 `87fc77e2e548df670c4f0d408bdd8625c6cf5ef7`；保留前两批已验收、未提交改动及台账，不提交、推送、创建 PR 或归档。
- 保留 `SubmissionSession` 的现有接口与 `SubmissionOutcome` 分类。一次提交最多发送一次源码；发送后的取消不承诺撤回；已确认的正式回执继续有效；受理不明时只继续查询。
- 不引入适配器基类、通用请求池、后台重发队列或第二套租约、账号和会话身份系统。不跨扩展或跨 core 进行运行时源码导入。
- 提交控制器拥有快照、语言／草稿确认、提交占用、请求身份和展示；浏览器宿主拥有真实 Session、网站请求、页面／句柄、受理核对、账号身份、记录资源及已有 native 期限。
- `cancel()`、`dispose()` 各自只发起一次具体操作，并各自返回同一缓存 Promise；同步抛错也进入同一可等待结果。清理失败不覆盖原始结果／错误，不自动重试；其他必要清理继续。
- 准备取消后，迟到资源仍需释放，禁止发送。旧 progress、旧 query、旧 cleanup 和旧保存完成不能清除新 active、覆盖新面板或复活已经关闭的预览。
- 不增加通用超时，把真实资源仍未释放伪装为收尾成功。保存异步不替代 native cancel／release 的真实等待和原有屏障。
- 同步发起 `beginCollection` 登记，并交付记录、scope 和来源身份的独立快照；保留同一观察内串行处理、去重、通知及最终 `endCollection`。所有异步拒绝有接收者，不新增后台持久队列。
- Beacon 消费者、collection scope 含义、工作区采集资格、模式权限、容量、记录格式和存储合同不变。本批只调整 OJ 发布者的快照交付及等待关系；题面保存不在本次范围内。
- AtCoder 保留草稿确认、页面／语言／回执 URL 校验及旧记录取消／释放屏障；蓝桥保留 `hasDraft: false`、本站语言 token、250ms 本地投影、source／report 各最多一次及受理不明之后只 GET。
- 洛谷保留推送与验证码规则；CF 保留公开比赛赛后练习限制、唯一源码核对及重复源码拒绝分类；牛客保留真实账号身份变化判断，普通 cookie 轮换不误判为退出。
- 保留各站现有约 120 秒一轮的记录跟踪边界与各自读取节奏。关闭／超时保留记录 ID 和最后真实结果，继续查询同一 ID，不重新提交。
- 不扩入题面获取、翻译、导入、Runner、CPH、Notebook、网站认证与 DOM 流程、题型支持、Setup 或发行体积。不增加主要功能，不调整网站调用频率、自动重试或用户已有确认步骤；不改版本、依赖、许可证或来源声明。
- 遵循仓库 preflight、冻结命令清单与验证台账。最终 client／OI／Windows stage 的外部时限分别为 120／120／300 秒；stage 成功即停止自动操作，交负责人验收，不自动运行 package verifier、Setup 或安装产品 GUI。

## Review Focus

- AtCoder `openTask` 已完成、`inspectTask` 挂起时取消：取消到达已取得页面的 owner，迟到检查不能继续发送；Task 1 的分步准备回归覆盖。
- 初始 progress 同步取消、抛错或重入 send：取消阻止尚未发生的源码发送，显示异常不丢回执，重入不二次发送；Task 1 的五站实际适配器回归覆盖。
- cancel 拒绝后 send 返回正式回执，或准备／send 主错误与 release 拒绝并存：原结果／错误保留，其他清理继续且只执行一次；Task 1 的真实控制器 → AtCoderAdapter 回归覆盖。
- 旧 cleanup／保存未结束时新请求或新查询开始，旧 finally 又到达：只退役本轮状态，不清除新 active、不复活关闭预览；Tasks 1、2 的交错闸门回归覆盖。
- 已登记 collection 的记录／scope 随后被修改，且重复快照排队后首条保存失败：保存原始独立事实，全部已取得 handle 最终释放，通知保持每次观察至多一次；Task 2 的真实扩展发布路径回归覆盖。

---

## 理解证明与实施边界

BeCoder 提供本地 C／C++ OI／ICPC 工作流。OJ Connect 控制本次提交与展示，网站决定受理和评测；Beacon 只观察事实。五站 adapter 目前重复准备 abort、一次发送和 boolean dispose；控制器已有迟到会话释放、正式回执释放后展示及请求身份保护。观察采集已经同步登记 collection，但直接提交、继续查询和 RecordPanel 跟踪结束仍存在等待保存的路径。

本批只收敛上述扩展生命周期与等待边界。静态候选须先通过真实调用路径的失败回归确认；测试未复现时不得记录为已修复。现有各站规则是保护合同，不能被通用包装重新解释。当前分支和前两批 dirty worktree 已核对；前批源码、测试和运行验收不是本批证据。

本轮已获准实施本计划。已按工作树技能确认复用当前工作区；不得为了隔离丢失或搬移前批未提交改动，也不得另起干净基线忽略它们。Git 写操作仍需单独授权。

## 文件责任与顺序

下文 `O` 仅表示 `extensions/becoder.oj-connect`，所有验证命令从仓库根运行；命令中的路径写全，不在 shell 中定义该缩写。

| 文件 | 责任 |
| --- | --- |
| 新 `O/src/adapters/submissionSession.ts` | 共享会话与准备衔接，固定诊断阶段，幂等取消／释放 |
| 新 `O/test/submissionSession.test.ts` | 共享门禁、Promise 身份、同步异常和 abort 监听的最小合同回归 |
| `O/src/adapters/{luogu,nowcoder,codeforces,atcoder,lanqiao}/adapter.ts` | 使用共享 helper，保留站点参数／校验／特殊流程 |
| `O/test/{luoguAdapter,nowcoderAdapter,atcoderAdapter,lanqiaoAdapter,codeforces}.test.ts` | 五站实际 prepare／send 路径回归 |
| `O/src/workflowController.ts`；`O/test/submissionController.test.ts`、`workflowController.test.ts` | 请求协调、辅助回调隔离、原结果保留，直接提交观察不阻塞 |
| `O/src/extension.ts`；`O/test/pendingQuery.test.ts` | 独立快照、同步登记、原队列及通知，继续查询与保存分离 |
| `O/src/views/recordPanel.ts`；`O/test/views.test.ts` | 本轮跟踪收口与观察结束分离，保留关闭／重查归属 |
| `O/README.md` | 实现完成后追加简短中英行为说明：观察保存不阻塞回执与本轮查询收尾，必要资源释放仍等待 |
| 本计划与设计状态；`tmp/oj-submission-lifecycle-20261201/` | 当前批次状态和验证证据；tmp 仅本地使用，不进入产品或前批台账 |

不预先修改 `src/vs`、共享声明、tsconfig、package.json 或 eslint.config.js：现有 include／版权 glob 已覆盖两个新增文件。若真实回归证明必须修改 native owner，先将准确文件、根因、最小测试和附加验证补入计划；跨出已批准边界则报告负责人，不能用扩展绕过资源问题。

Task 1 → Task 2 → Task 3。调查可并行，同一文件只由一个实现者写入。计划自审由主代理完成；实施后的独立代码审查另行安排。

## Task 1: 最小会话、五站迁移与请求收尾保护

**Files:** Create `O/src/adapters/submissionSession.ts`、`O/test/submissionSession.test.ts`；Modify 五站 adapter、`O/src/workflowController.ts` 及上表对应 adapter／controller tests。

**Interfaces:**

- Consumes: `SubmissionSession`、`SubmissionProgress`、`LanguageOption` 与原有五站 host 方法；不改现有对外方法签名和结果联合。
- Produces: 下列扩展内类型与函数，供五站 prepare 使用；不输出跨扩展 API。

```ts
type SubmissionInput = Parameters<SubmissionSession['send']>[0];
interface SubmissionSessionDefinition {
	readonly languages: readonly LanguageOption[];
	readonly hasDraft: boolean;
	readonly sendingProgress: (input: SubmissionInput) => SubmissionProgress;
	readonly send: SubmissionSession['send'];
}
interface SubmissionSessionOptions extends SubmissionSessionDefinition {
	readonly cancel: () => Promise<void>;
	readonly release: () => Promise<void>;
}
interface SubmissionPreparation<T extends object> {
	readonly acquire: () => Promise<T>;
	readonly cancelPreparation?: () => Promise<void>;
	readonly inspect: (resource: T) => Promise<SubmissionSessionDefinition>;
	readonly cancel: (resource: T) => Promise<void>;
	readonly release: (resource: T) => Promise<void>;
}
function createSubmissionSession(options: SubmissionSessionOptions): SubmissionSession;
function prepareSubmissionSession<T extends object>(signal: AbortSignal, options: SubmissionPreparation<T>): Promise<SubmissionSession>;
```

`sendingProgress` 只生成初始进度值；由共享会话安全调用外部 progress，再检查取消并调用站点 send。站点 send 得到已隔离异常的 progress，用于后续本站进度。蓝桥的本地 timer 继续由蓝桥 send 与其 cancel／release 闭包管理。

- [x] 阅读 `adapters/adapter.ts`、`adapters/atcoder/adapter.ts` 以及 `test/atcoderAdapter.test.ts`、`test/lanqiaoAdapter.test.ts`，按邻近 BeCoder 2026 GPL 头部、tabs、单引号和 node:test 约定新建文件；不添加依赖或全局测试工具层。
- [x] 按文末规则预检并冻结 P1、P2、A0—A2、Q1 的命令、配置与真实输入，建立本批台账；A0 只在新增测试文件编译生成后执行。测试输入变化后更新清单，禁止先运行再补预检。
- [x] 先在现有真实 adapter／controller fixtures 增加下表回归；闸门使用局部 Promise resolve／reject，所有闸门均在测试 finally 释放，禁止用固定长 sleep 掩盖时序。此时不导入尚不存在的新 helper。

| 测试名与落点 | 关键断言 |
| --- | --- |
| `repeated cancellation and disposal share the pending promise`，五站 adapter tests | `assert.strictEqual(cancel1, cancel2)`、`assert.strictEqual(dispose1, dispose2)`；相应闸门未开时两次均未 settled；开闸后完成，真实 `cancels === 1`、`releases === 1`；同步 throw 与异步拒绝后重复调用仍同一 Promise、不重试 |
| `initial progress cancellation prevents native dispatch`，五站 adapter tests | progress 内分别 `abort()`、`session.cancel()`、`session.dispose()`；`assert.strictEqual(sends, 0)`，发送 Promise 拒绝；dispose 完成后 `assert.strictEqual(releases, 1)`，回调发起的收尾 Promise 均被接收 |
| `progress errors and reentrant send cannot lose or duplicate delivery`，五站 adapter tests | 初始 progress 抛错时正式结果保留、发送为 1；progress 重入同一 session.send 时第二次拒绝、发送仍为 1；发送后的进度取消不被断言为零发送 |
| `cancellation during AtCoder inspection releases the acquired page`，`atcoderAdapter.test.ts` | openTask 完成、inspectTask 挂起时 abort；取消到达取得的 page；放开 inspect 后 prepare 拒绝、release 为 1、send 为 0；不把 cancelPreparation 当 page 取消 |
| `preparation cleanup waits for resource cancellation and survives its rejection`，`atcoderAdapter.test.ts` | 页面检查期间取消，检查返回后保持资源 cancel 挂起；`assert.strictEqual(releases, 0)` 且 prepare 未 settled；cancel 拒绝后仍 release 一次，prepare 保留 signal.reason，监听已解绑；没有资源的 acquire 拒绝不调用 release |
| `late preparation and inspection failure retain their cleanup boundary`，五站 adapter tests | 预先 abort 时 `assert.strictEqual(acquires, 0)`；prepare 延迟后取消、再返回资源，最终 `assert.strictEqual(releases, 1)`、`assert.strictEqual(sends, 0)`；AtCoder inspect 拒绝与 release 拒绝并存时 `assert.strictEqual(error, inspectionError)` |
| `cleanup failure preserves a receipt or the primary send error`，`submissionController.test.ts` | 真实 AtCoderAdapter：send 中 cancel 拒绝后仍返回 record，`assert.strictEqual(result.kind, 'record')`、展示正确 ID、`assert.strictEqual(releases, 1)`；release 拒绝不覆盖回执；另在未取消的 send 主错误与 release 拒绝并存场景，断言原 error／OperationError 的类别与 message，不改成 cleanup 错误 |
| `old request cleanup cannot clear a newer submission`，`submissionController.test.ts` | 旧请求首次必要 cleanup 未完成时占用仍在；完成并退役后新请求开始，旧 finally 再进入只复用旧 cleanup，不能清新 active；第三次提交仍被新请求占用拒绝 |

- [x] 执行 P1、P2，再执行 A1、A2。记录与目标断言相连的 RED，尤其同 Promise、progress 取消及 inspect 取消；命令失败或 mock 未进入实际调用路径不算 RED。原有已通过保护测试不改成预期失败。
- [x] 编写 `submissionSession.test.ts`：对新工厂固定断言“取消／释放请求立即阻止后续 send”“同 Promise 的同步 throw 归一化”“abort 监听在 send settle 或请求 dispose 时移除”“辅助 progress 抛错仍发送一次”“进度回调内 abort／cancel／dispose 不发送”。先编译确认缺少新模块／导出的预期 RED，再实现 helper；该编译 RED 不能替代上表候选的行为失败证据。
- [x] 实现 `createSubmissionSession`：同步置 consumed／cancelRequested／disposeRequested 门禁；cancel／dispose 使用非 async 方法直接返回各自缓存 Promise，先建立缓存再执行用户提供操作，避免同步抛错或重入绕过幂等。安装 abort 监听后报告初始进度，再检查 signal 及 cancel／dispose 门禁，然后调用本站 send；send finally 或请求 dispose 时解绑监听，不等待挂起 release 才解绑。辅助 progress 独立 catch，并抑制取消／释放及 send 已结束后的迟到进度；不吞网站 send 错误或改写 `SubmissionOutcome`。
- [x] 实现 `prepareSubmissionSession`：acquire 前检查并安装准备取消监听；acquire 返回后，在继续 inspect 前同步切换到资源级取消，并再次检查 signal；inspect 期间和成功交会话前均保持取消衔接。准备中已经取消而资源迟到取得时，按原合同 release，不补发第二类 cancel；资源已取得后的 abort 才转给资源 cancel。资源级 cancel 只启动一次，拒绝有接收者；结束失败准备时，等待已发起的资源 cancel，并在 finally 中 await 一次 release，保留原准备／检查／取消错误。acquire 自身拒绝且未交资源时不伪造 release；cancelPreparation 的迟到完成不控制资源交接，也不作为资源释放屏障。所有退出路径解绑准备监听，不增加新超时。阶段日志仅记录固定操作阶段／失败类别，不复制源码、cookie、令牌、请求正文或原始复杂异常对象。
- [x] 迁移洛谷／牛客／CF：acquire 包装原 prepare，inspect 生成既有 languages／hasDraft 和初始 progress；send payload 仍只有原 source、fileName、languageId。迁移 AtCoder：acquire=openTask，inspect=inspectTask及既有语言 family解释，resource cancel=host.cancel(page)，sendAndConfirm 保留 replaceDraft。迁移蓝桥：保留语言校验、hasDraft=false、validateOutcome；初始 evaluation 交 sendingProgress，250ms timer 与后续本地 readProgress 留在本站，send finally／cancel／release 均退役 timer，迟到 readProgress 不再报告。
- [x] 保留控制器 `Request.cancellation`／`cleanup` 的请求级等待与错误隔离、`active === request` 保护和释放后再展示顺序；去掉各站重复 consumed／disposed 和 abort 框架。将控制器进度回调中的 `progress(value)` 单独隔离，避免 UI progress 抛错跳过已有 evaluation 观察与预览保护。session 已统一记录 cleanup 失败，控制器继续保留原结果，不重复通知或建议重交。
- [x] 执行 P1、P2、A0—A2 和 Q1。新增行为回归及原有迟到 prepare、发送后 record／unconfirmed、停用、慢 openRecord 和 AtCoder 旧记录屏障全部通过；每个失败组合核对真实 host 次数、监听／timer 退役与原结果。Task 1 通过后才迁移观察等待边界。

## Task 2: 三条观察发布路径的同步接管与异步保存

**Files:** Modify `O/src/workflowController.ts`、`O/src/extension.ts`、`O/src/views/recordPanel.ts`；Test `O/test/workflowController.test.ts`、`submissionController.test.ts`、`pendingQuery.test.ts`、`views.test.ts`。保留 `beaconRecords.ts`、`recordController.ts` 及 Beacon 消费者合同。

**Interfaces:**

- Consumes: Task 1 不变的 `SubmissionSession`；现有 `beginCollection`、`completeCollection`、`reportCollectionFailure`、`toBeaconVerdictRecord`、`RecordCapture`。
- Produces: `SubmissionHost.onRecord?(record, sourceUri, scope, attemptId): void | PromiseLike<void>`、`onEvaluationEnd?(attemptId): void | PromiseLike<void>`；参数类型沿原声明保留。
- 扩展内部 `publishObservedRecord(record: RecordSnapshot, sourceUri: string, scope: IBeaconCollectionScope | undefined, attemptId: string): void`，同步 accept 后独立结束观察；`createOjCapture(...).accept(...): void`、`finish(): Promise<void>` 保持。
- RecordPanel 的 `RecordCapture.accept(snapshot): void`、`finish(): Promise<void>` 不改；其调用者隔离 finish 的同步异常／拒绝，不将其 Promise 纳入本轮 UI 收尾。

- [x] 扩展现有 fixture 的可控 `publication` 闸门及 host `onRecord/onEvaluationEnd` 闸门，建立下表真实路径回归。挂起用两个显式状态检查点证明 UI 已完成或资源仍正确等待；断言后放开闸门并等观察释放，不遗留未处理拒绝。

| 测试名与落点 | 关键断言 |
| --- | --- |
| `pending observation cannot delay receipt cleanup or a new submission`，controller tests | onRecord Promise 未完成时预览已 finish、必要 dispose 已调用并完成、正式回执已展示，下一次 submit 可开始；旧保存完成不能清除新请求；onEvaluationEnd 挂起亦不延后取消／释放 |
| `observation callbacks may throw or reject without controlling delivery`，`workflowController.test.ts` | onRecord／onEvaluationEnd 分别同步 throw、异步 reject；正式 record／unconfirmed 与原 send 错误规则不变，无未处理拒绝；取消和 release 仍执行 |
| `continued receipt query adopts the record before publication settles`，`pendingQuery.test.ts` | reconcile 只调用一次，源码发送不增加；publication 挂起时 record 已被原预览采用或按原关闭语义展示，query 状态已收口；collection 仍活跃，开闸后才释放 |
| `record tracking ends independently of its capture finish`，`views.test.ts` | finish 挂起时 `tracking === false`，保存最后真实 snapshot；允许新查询，旧 finish 后新查询的 tracking 不被清除；关闭后旧完成不复活面板；finish 拒绝不形成未处理拒绝 |
| `accepted verdict and scope are independent snapshots`，`pendingQuery.test.ts` | 首条保存阻塞；capture 创建后、第二条 accept 前修改原 scope.root／rootSelectionEpoch，accept 后再修改第二条原 `rawStatus`、嵌套 groups/ref；用 `assert.deepStrictEqual` 核对 beginCollection 和保存仍是该 capture 创建时的 scope 和 accept 时的 record；再次交付 accept 时记录副本仍去重，变更后的记录按原规则形成新证据；新观察采用新的 scope 快照 |
| `registered duplicates release even when an earlier save fails`，`pendingQuery.test.ts` | 两次 accept 同步产生两次 begin；首条发布拒绝、后续重复跳过，所有取得的 handle 都恰好一次 end；同一观察 warning 为 1；容量／不确定保存分类不变 |
| `snapshot failure releases its registered collection without escaping accept`，`pendingQuery.test.ts` | fixture 在合格 record 上附加不可克隆值；`assert.doesNotThrow(accept)`，begin 已同步发生；finish 后该 handle 恰好一次 end、`assert.strictEqual(warnings.length, 1)`、没有 captureVerdict，正式记录采用不受影响 |

- [x] 先对 A3 及本任务变化的输入补充 preflight 和台账，再执行 P1、P2、A3，保存目标 RED。保留已有同步 beginCollection、慢保存 collection 存活、失败通知、scope 不合格、源码 mismatch、同 attempt 合并及关闭前后查询语义测试，不能删除以适应新时序。
- [x] 在 `createOjCapture` 创建时复制 scope 的 `slot`、`root`、`workspaceIdentity`、`rootSelectionEpoch` 四个标量字段；sourceUri／attemptId 保持捕获的字符串值。accept 合格最终记录时同步 beginCollection，并用 `structuredClone` 接管本次 RecordSnapshot。异步转换及 hash 使用接管的 scope／record，hash 继续基于 `[scope, record]`，不得改成带 observedAt 的派生结果。保持现有 toBeaconVerdictRecord 映射、同观察 tail／publishedRecords／failed 语义；快照失败也进入现有通知和 completeCollection 收尾，accept 不向 UI 抛错。所有已登记分支通过既有 finally endCollection，不另建队列。
- [x] 将 `publishObservedRecord` 改为上述 void 返回：同步 create／accept，再调用 finish 并捕获同步异常和异步拒绝，沿现有 reportCollectionFailure。`onEvaluationEnd` 同步 get／delete 本次 capture 后独立 finish，保持“先移除，再等待”的原正确顺序；不得由旧 finish 删除 map 当前值。现有 capture 内已经报告的发布拒绝不再重复通知。
- [x] 控制器调用 onRecord／onEvaluationEnd 时同步执行回调，并通过本地小函数接收返回的 PromiseLike 拒绝；不 await 保存。原正式记录校验、preview.finish、session release、active 身份、openRecord 错误类别保留。`continueQuery` 同步调用 publishObservedRecord 后继续原采用／展示与 resolved 收口；value.query 合并和 pending 身份保护保留。
- [x] RecordPanel 在 finally 按 `active === controller` 收口 tracking，然后独立调用本轮 evidence.finish，捕获同步异常／拒绝；实际发布失败仍由原 capture 通知，非预期 callback 错误仅走固定扩展诊断。保持 close→stop→release、RecordController 的 120000ms deadline、洛谷推送间隔和 AtCoder pollAfterMs，不把 native release 或查询取消屏障异步遗弃。
- [x] 执行 P1、P2、A2、A3、Q1，目标和已有保护回归全部通过。补查旧 capture／query／cleanup 的交错测试，确认同步登记仍在 UI 返回前，保存拒绝之后 collection 最终释放；不得只以直接提交的一条回归代表三条路径。

## Task 3: 整体验证、当前说明与负责人验收交接

**Files:** Modify `O/README.md`、本计划和本设计状态；证据存入本批 tmp 目录，不改前批台账、历史设计或产品生成文件。

**Interfaces:**

- Consumes: Tasks 1—2 最终工作树、失败复现与修正记录、下列冻结后的验证清单。
- Produces: 本批最终源码验证证据、独立审查裁决、成功 Windows stage 路径及负责人待执行的真实网站验收说明；不声明网站运行验收已通过。

- [x] 在扩展 README 当前提交／Beacon 说明附近追加简短中文和英文说明，准确区分后台保存、必要清理、正式回执和本轮跟踪；不改各站支持范围，不写性能百分比或未经验证的“永不泄漏”。更新设计／计划至实际实施状态，保持未运行检查及负责人验收未完成。
- [x] 完成下节 preflight，冻结 Q1—Q3、N0—N6、L1—L2、W1—W3 的实际命令／输入与时限。对新增文件另外做空白检查；`git diff --check` 不包含 untracked 文件，不能独自证明新增内容。所有验证先有台账，后启动目标。
- [x] 对最终源码运行 Q1—Q3、N0—N6、L1—L2；全部通过后，由新的只读审查者审查 Tasks 1—2 的本批 diff、测试与真实结果；主代理另作完整性、逻辑、边界、质量和证据审查。审查不能只读新 helper，必须追踪五站适配、三条保存路径和真实资源 owner。
- [x] 修复具体发现并重跑受影响最小检查；修正改变最终源码时，重新运行本批完整 Q／N／L 矩阵。只把已证实并验证的事项标为修复，保留失败尝试及未验证外部行为，不因审查通过预勾构建。独立审查未确认 Critical／Important／Minor 问题，无需源码修正；不把未裁定的既有 native 行为写为已修复。
- [x] 在 stage 前完成当前说明与交接草稿：五站登录／正常提交、发送前停止、发送后保持回执、受理不明仅查询、关闭／重开同记录、慢保存不拖住回执。由负责人使用真实账号和网站验收；自动 Electron fixture 使用拦截 Session，不使用真实账号，不等于网站验收。
- [ ] 依次执行 W1→W2→W3，分别落实 120／120／300 秒外部超时。任一失败先诊断并重跑最小受影响检查，再恢复顺序；W3 成功后立即停止自动操作，最终回复交付 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64` 及实际结果和待验收项，不继续 package verifier、Setup、安装产品 GUI、清理或 Git 操作。

## 验证入口、预检与台账

2026-12-01 验证修正：N5／N6 的 unit 部分通过后，Electron fixture 在 `oj-connect-problem-route` 失败。核对 HEAD 与工作树后确认，`readOjProblem` 已只服务洛谷／牛客；CF／AtCoder／蓝桥的 Browser Get 使用 `readBrowserOjProblem`，两个 fixture 仍调用旧入口，属于既有夹具与 API 漂移。本批仅将 `scripts/test-codeforces-host.cts`、`scripts/test-lanqiao-session.cts` 接到当前入口：补齐真实页面／会话守卫所需的测试事件与 requestId，修正 CF `readStatementDocument` mock 为当前四参签名，成功读取后显式 release，并断言请求与监听退役。保留跨窗口／页面改变、临时 Session、不取提交权与源码次数等断言；不修改 native 产品代码或网站规则。新增两个 fixture 的 `node --check`，再重跑完整 N5／N6，不以 unit-only 绕过失败。

下表是从 AGENTS、现有 npm scripts、fixtures 与真实 shim 发现的候选命令。**结果以本批 validation.jsonl 为准；最终 Windows 构建与负责人验收仍待完成。** 实施时先逐一确认普通输入文件、配置、模块和 exe 存在；生成测试必须由当前源码重建，不使用既有 out／tmp 当新结果。

证据目录为 `tmp/oj-submission-lifecycle-20261201/`。本地执行器以结构化 exe／args／cwd／env 启动命令，外部 timeout 包住完整 npm／Node 进程；Windows npm／shim 启动方式须先解析预检，避免 spawn 的 .cmd 与 shell 引号错误。每项记录 exact command／args、cwd、输入、timeout、预期 RED／GREEN、exit code、stdout／stderr、failureClass、影响的后续检查及必需重跑。只读定位或入口存在不是验证通过。

| ID | 精确命令或输入 | 时限／结果 |
| --- | --- | --- |
| P1 | `npm.cmd --prefix extensions/becoder.oj-connect run compile-site-scripts` | 120 秒，退出 0；重建测试所需站点脚本 |
| P2 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.oj-connect/tsconfig.test.json` | 120 秒；正常退出 0，TDD 阶段仅预期目标类型 RED |
| A0 | `node --test extensions/becoder.oj-connect/out-test/test/submissionSession.test.js` | 120 秒，shared 合同通过；新文件生成后使用 |
| A1 | `node --test extensions/becoder.oj-connect/out-test/test/luoguAdapter.test.js extensions/becoder.oj-connect/out-test/test/nowcoderAdapter.test.js extensions/becoder.oj-connect/out-test/test/codeforces.test.js extensions/becoder.oj-connect/out-test/test/atcoderAdapter.test.js extensions/becoder.oj-connect/out-test/test/lanqiaoAdapter.test.js` | 120 秒，五站实际适配器回归通过 |
| A2 | `node --test extensions/becoder.oj-connect/out-test/test/submissionController.test.js extensions/becoder.oj-connect/out-test/test/workflowController.test.js` | 120 秒，控制器回归通过 |
| A3 | `node --test extensions/becoder.oj-connect/out-test/test/pendingQuery.test.js extensions/becoder.oj-connect/out-test/test/views.test.js` | 120 秒，发布／重查／面板回归通过 |
| Q1 | `npm.cmd --prefix extensions/becoder.oj-connect run typecheck` | 120 秒，生产／site-scripts／webview／content 四份配置退出 0 |
| Q2 | `npm.cmd --prefix extensions/becoder.oj-connect test` | 120 秒，重建站点脚本及全部 TS tests，再运行 content-parser，全部通过 |
| Q3 | `npm.cmd --prefix extensions/becoder.oj-connect run vscode:prepublish` | 120 秒，当前生产 out、站点脚本和 webview 构建成功；必须先于 N1 |
| N0 | `node scripts/build-oj-connect-fixtures.mts` | 120 秒，生成当前 AtCoder／洛谷 native bundles |
| N1 | `node tmp/oj-submission-lifecycle-20261201/run-electron.mjs scripts/test-atcoder-shortcut.cjs` | 120 秒，真实 extension→adapter→bridge→拦截 Session 回归通过；依赖 Q3、N0 |
| N2 | `node tmp/oj-submission-lifecycle-20261201/run-electron.mjs scripts/test-luogu-session.cts` | 120 秒，洛谷 Session fixture 通过；依赖 N0 |
| N3 | `node tmp/oj-submission-lifecycle-20261201/run-electron.mjs scripts/test-luogu-session-host.cjs` | 120 秒，洛谷宿主 fixture 通过；依赖 N0 |
| N4 | `node scripts/test-nowcoder.mts` | 120 秒，protocol／bridge／client 与 Electron Session 回归通过 |
| N5 | `node scripts/test-codeforces.mts` | 120 秒，完整 protocol／transport／bridge／client／宿主回归通过；不加 `--unit-only` |
| N6 | `npm.cmd run test-lanqiao-session` | 120 秒，蓝桥拥有者与拦截 Session 回归通过 |
| L1 | `node_modules/.bin/eslint.cmd --max-warnings 0` 后接下列明确文件清单 | 120 秒，退出 0、零 warning；删除项不作内容输入 |
| L2 | `node --test build/lib/test/oiExtensionBoundary.test.ts`；`git diff --check` 分别登记 | 各 120 秒，边界回归通过、tracked diff 无空白错误；新增文件另读查 |
| W1 | `npm.cmd run typecheck-client` | 120 秒内退出 0 |
| W2 | `npm.cmd run compile-oi-extensions` | 120 秒内退出 0 |
| W3 | `npm.cmd run gulp vscode-win32-x64-min` | 300 秒内退出 0，Windows stage 生成成功 |

L1 参数在新增文件均创建且普通文件核对通过后使用：

```powershell
node_modules/.bin/eslint.cmd --max-warnings 0 extensions/becoder.oj-connect/src/adapters/submissionSession.ts extensions/becoder.oj-connect/src/adapters/luogu/adapter.ts extensions/becoder.oj-connect/src/adapters/nowcoder/adapter.ts extensions/becoder.oj-connect/src/adapters/codeforces/adapter.ts extensions/becoder.oj-connect/src/adapters/atcoder/adapter.ts extensions/becoder.oj-connect/src/adapters/lanqiao/adapter.ts extensions/becoder.oj-connect/src/workflowController.ts extensions/becoder.oj-connect/src/extension.ts extensions/becoder.oj-connect/src/views/recordPanel.ts extensions/becoder.oj-connect/test/submissionSession.test.ts extensions/becoder.oj-connect/test/luoguAdapter.test.ts extensions/becoder.oj-connect/test/nowcoderAdapter.test.ts extensions/becoder.oj-connect/test/codeforces.test.ts extensions/becoder.oj-connect/test/atcoderAdapter.test.ts extensions/becoder.oj-connect/test/lanqiaoAdapter.test.ts extensions/becoder.oj-connect/test/submissionController.test.ts extensions/becoder.oj-connect/test/workflowController.test.ts extensions/becoder.oj-connect/test/pendingQuery.test.ts extensions/becoder.oj-connect/test/views.test.ts
```

`run-electron.mjs` 在实施验证准备时创建，仅作为本地调用器：从仓库根解析现有 `electron` 包；接收 fixture 路径参数，确认普通文件存在；复制子进程 env 后删除 `ELECTRON_RUN_AS_NODE`；用结构化 spawn、`windowsHide: true`、`stdio: 'inherit'` 和 60000ms 内层超时启动 Electron，传播 error／signal／非零 status。不得设置用户环境变量或打开可见产品窗口。该调用方式依据现有牛客／CF runner；在正式 N1—N3 前先完成 launcher 语法和路径预检，不静默改换执行方式。

当前未计划修改 core，所以 N1—N6 是本站真实宿主保护，不能宣称全部 core 测试均已运行。若实际新增 native 修正，补齐其拥有者测试：先按 AGENTS 做类型检查，确认当前 watch 输出，必要时 `npm.cmd run transpile-client` 生成当前 out；common bridge 使用真实 `npm.cmd run test-node -- --run <实际拥有者测试>`，workbench OJ owner 使用 Electron 的 `test/unit/electron/index.js --run src/vs/workbench/contrib/browserView/test/electron-browser/browserOjConnectFeature.test.ts`，经同一 launcher 隔离 env。补充命令在目标实际存在后重新 preflight 并冻结，不能把未运行项目列入通过。

OJ `npm test` 没有文件过滤参数，聚焦用 P1／P2 后直接 node --test。根 `test-browser-session` 不覆盖五站提交全链路，不能代替 N1—N6。不使用 `npm run compile` 验证类型；CSS 未改不跑 stylelint，纯扩展 helper 不机械追加全量 core layering 检查。若依赖方向或 core 路径实际改变，增加 `npm.cmd run valid-layers-check` 并冻结其输入。

## 计划自审与交接

主代理逐项将设计 §1—§8 映射到 Tasks 1—3：会话与准备归 Task 1；三条观察发布及独立快照归 Task 2；站点保护由 Task 1 回归及 Task 3 native fixtures 共同证明；最终验证、当前说明和负责人验收归 Task 3。检查 helper 与后续任务的签名一致，五项 Review Focus 均有具名测试，未留 TODO 或占位实现。

实施不包含阶段性提交；技能示例中的频繁 commit 不覆盖本仓库的 Git 授权边界。负责人已批准本计划并选择 Native：主代理顺序实施共享入口，最后由新的只读独立审查者覆盖整体。

Tasks 1—2 的源码与失败回归已完成；Task 3 的 Q1／Q2／Q3、N0—N6、lint、35 项边界回归通过，完整 OJ 测试为 412／412。新的只读独立审查与主代理整体复核均未确认需要修正的问题。AtCoder 检查取消经 taskOwned 隐藏页面释放传到 native onDidClose，未更改 native 产品代码。蓝桥既有 bridge 对取消后 record／unconfirmed 的区分尚无普通触发复现，本批不改写该行为，也不宣称其已修复。真实网站验收仍由负责人执行，不能由自动 fixture 或 staged build 替代。
