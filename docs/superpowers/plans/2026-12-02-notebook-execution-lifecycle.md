# Notebook 执行生命周期收敛 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 负责人已批准本计划并选择 Native，由主代理连续实施，完成后安排一次独立只读审阅。

**Goal:** 让 Notebook 准备阶段 Stop 可靠接入本次批次，并同批验证输出收尾、关闭重开及再次运行；只修改证据证实的问题。

**Architecture:** 提前创建本次请求所属的原生 cell execution 并连接现有 `AbortController`，实际 `start()` 和输出初始化仍在所属程序阶段进行。原生执行登记由本地集合持有并统一结束；Runner 的进程与临时资源责任不变，输出队列沿用现有实现。

**Tech Stack:** TypeScript、VS Code NotebookController／NotebookCellExecution、AbortController、现有 Runner API、node:test、esbuild、原生 Notebook API 浏览器单测、Windows Gulp staged build。

**Spec:** [已批准设计](../specs/2026-12-02-notebook-execution-lifecycle-design.md)。本计划已获负责人批准，进入 Native 实施；下列步骤与实际验证结果分别记录。

## Global Constraints

- 继续 `BeCoder_Perf@98e97cf4d12c901fc08511591af3f8a3ebc0118d` 当前工作树，保留未提交的本批设计与计划；不自动创建 worktree、提交、推送、PR 或 Release。
- “本次批次”指一次执行请求所涵盖的 input。保持现有取消范围，不把一个请求的 Stop 扩大到同一笔记中其他独立执行。
- 优先复用已有取消信号、运行占用和 `finally`；不预设新状态机、任务框架、等待队列、额外排空层或兜底超时。不使用控制器级 `interruptHandler`。
- 首次等待前冻结程序、input 和原单元身份；运行不保存整本笔记、不改写原始源码。删除单元格不改写冻结计划或被解释为用户 Stop。
- 每个程序块在本次请求中只编译一次，各 input 独立执行；编译失败跳过本块 input 并继续其他程序块，普通运行错误／TLE／OLE 继续后续 input，显式 Stop 结束本批次。
- 保留 2 秒程序运行上限、256 KiB 输出保留上限、已有工作目录／工作区信任／Runner 依赖和执行事实契约；不新增判题或跨次编译缓存。
- 必要清理完成后释放运行占用，不等待 Beacon 记录保存；保留采集资格、模式权限、运行占用与保存占用区分，以及 Notebook 预置写入 API。
- 输出表现正常时零产品代码改动；不新增依赖，不改变许可证、安装协议、扩展清单、文件格式或发布流程。可见文案若受实际修复影响，同步现有中英文本地化。
- 遵循 AGENTS.md 的预检、失败分类、验证台账及外部时限；最终 client／OI／stage 依次为 120／120／300 秒。构建后交负责人验收，不自动启动产品、验证包或构建 Setup。

## Review Focus

- 准备等待结束时才交回资源句柄：取消后不进入 Runner，刚取得的句柄仍释放，随后可重跑；Task 1 的两个准备窗口回归。
- 同一笔记存在两个不相交请求：取消一个不终止另一个；Task 1 的请求范围回归。
- 后续程序的 input 已处于 Pending，或目的地已删除：未启动的执行也结束一次，删除不取消冻结输入；Task 1 的多程序和删除保护回归。
- 用户清输出后立刻 Stop，再手动运行：不混入旧输出且无遗留占用；Task 2 的输出序列回归。
- 关闭后按相同 URI 重开，或普通错误后再次运行：旧文档回调不写新文档，新执行可用；Task 2 的文档身份和重跑回归。

---

## 文件责任与实施决定

BeCoder 的本地执行独立于 Beacon。Notebook 扩展拥有原生执行、输出归属和批次占用；Runner 继续拥有编译、进程和实际临时产物。设计时已有正常输出排空与关闭取消，准备阶段的原生取消接线是待证实疑点；本次修复与验证见执行记录。本批只修该范围，不重开专项 5 或其他入口。

| 文件 | 计划责任 |
| --- | --- |
| `extensions/becoder.notebook/src/extension.ts` | 前移原生取消接线，复用执行，结束所有预创建执行；保留现有输出与进程 API |
| `extensions/becoder.notebook/test/executionMock.ts` | 最小补足原生执行登记、结束和输出观察，结束后注销取消监听；不添加生产测试开关 |
| `extensions/becoder.notebook/test/execution.test.ts` | 准备 Stop、清理、请求范围、输出／重跑与文档身份回归 |
| `src/vs/workbench/api/test/browser/extHostNotebookKernel.test.ts` | 一项真实 `$cancelCells` 的未 start 执行取消与重建验证；不改原生产品核心 |
| `extensions/becoder.notebook/src/outputQueue.ts`、`test/model.test.ts` | 默认保留；只有 Task 2 证实原队列存在问题时才作对应最小修复与回归 |
| `extensions/becoder.notebook/README.md`、本批设计和计划 | 实施完成后只同步实际行为、证据和验收状态；不提前标记已修复或已验收 |

源码只读核查确认：`extHostNotebookKernels.ts` 的 create 立即登记 `_activeExecutions`，默认 `$cancelCells` 无需 `start()` 即可取消 token；`end(undefined)` 允许结束未 start 的执行并触发原生注销。Stop 支持 Pending。故选择提前 create／监听，不采用文档级中断。该结论是接线依据，不是准备 Stop 已运行复现的证据。

## Task 1: 准备阶段取消及预创建执行的完整收尾

**Files:** 修改 `extensions/becoder.notebook/src/extension.ts`、`test/executionMock.ts`、`test/execution.test.ts`；在上表原生 API 测试文件增加一项机制验证。

**Interfaces:** 保留 `controller.executeHandler(cells, document)`、`runner.runNotebookProgramGroup(request, abort.signal, callbacks)` 与全部公开 API。仅在 `executeHandler` 内增加按 cell URI 持有 `{ execution: vscode.NotebookCellExecution; cancellation?: vscode.Disposable }` 的本地集合，以及局部 `finishExecution(key: string, success: boolean | undefined, endTime?: number): void`；不导出新运行框架。

- [x] **Step 1: 固定原生接线依据。** 在现有 `NotebookKernel` suite 增加 `pending execution can be cancelled before start and recreated`：创建执行、不调用 `start()`，订阅 token，经真实 `$cancelCells(0, notebook.uri, [cellHandle])` 断言 token 已取消；`end(undefined)` 后同一 cell 可重新 create 并正常 end。该机制测试预期基线已通过，不人为制造 RED。
- [x] **Step 2: 建立扩展失败回归。** 新测试统一以 `Notebook lifecycle` 开头。在真实 `executeHandler` 的 `captureCollectionScope`、`beginRun` 两个可控等待点分别暂停，经已登记 cell execution 的取消回调发出 Stop，再释放等待。断言所有选中 input 的监听在首次等待前存在、Runner 调用次数为 0、已取得资源恰好释放一次、每个 execution 恰好 end 一次且未 start，随后同一 input 可重跑。现有基线预期因缺少早期执行登记而失败；必须记录实际结果和根因，不能把 mock 回调测试称为产品 GUI 验收。
- [x] **Step 3: 运行 RED。** 先按下方 N1／N2 检查并生成当前测试，再运行 N3。只有测试已到达目标取消路径并报告行为断言失败，才算复现；构建或测试夹具错误先修正，不据此改产品。若疑点未成立，保留正常实现、记录证据，不强行制造改动。
- [x] **Step 4: 最小修复。** 在现有外层 `try` 内、首次 await 前，为冻结计划所属的原始 input 创建执行；create 成功立即登记所有权，再订阅 token，全部监听只调用本请求的 `abort.abort()`。保留占用在首次等待前登记的顺序。程序阶段从集合取回执行，对仍存在的目的地才调用原有 `start()` 和输出初始化；在准备等待返回后、开始下一阶段前沿现有信号检查取消。保留不可取消等待完成后的清理，不引入超时竞速。
- [x] **Step 5: 配对收尾。** 程序级收尾与外层兜底均通过 `finishExecution` 取出并移除集合条目、释放监听并调用 end，避免重复结束；原有队列清理仍归其程序。外层 `finally` 覆盖剩余 Pending、删除的目的地和后续程序；未 start 的用 `end(undefined)`，不填写虚构时间或失败结果。同步登记失败也在同一保护内，不能让后一个 create／订阅失败遗留先前执行或跳过既有句柄、运行占用释放。
- [x] **Step 6: 补齐同一修复的保护断言。** 两个程序的请求取消后不启动下一程序；同文档两个不相交请求只取消目标请求；删除后续 input 不取消冻结计划、删除目的地不 start／写输出且最终 end；后一个 create 失败时已有执行和监听释放，下一次运行没有 duplicate execution。复用现有删除／Stop 测试，不另建组合矩阵。
- [x] **Step 7: 验证 GREEN。** N1 → N2 → N3 → N4，另跑 C1／C2 验证原生 API 机制。扩展测试证明接线与清理，原生单测证明取消路由，实际界面体验另交负责人验收；三者分别记证。

## Task 2: 同批验证输出收尾、关闭重开与再次运行

**Files:** 主要为 `extensions/becoder.notebook/test/execution.test.ts`，沿用 `test/model.test.ts` 的输出队列测试。产品输出代码默认不改。

**Interfaces:** 消费 Task 1 的既有执行入口、取消信号和局部执行所有权；`CellOutputQueue.append(part)`、`clear()`、`flush(): Promise<void>` 及输出 MIME 保持原接口。

- [x] **Step 1: 验证清输出序列。** 添加 `Notebook lifecycle clear output stop and rerun keeps batches separate`：运行产生旧片段，经现有文档变更入口清输出，再产生新片段并 Stop；控制一个已开始的输出写入完成点，确认必要收尾前重复点击被拦截，收尾后手动重跑可用，第二批结果中没有第一批片段。允许清输出后当前运行继续出现新输出；不追加极小概率交错排列。
- [x] **Step 2: 验证关闭与身份。** 添加 `Notebook lifecycle close reopen and rerun ignores old document output`：旧文档运行中触发真实关闭监听，再用相同 URI 的新文档对象重开；释放旧写入／回调并结束收尾，断言旧回调不写新文档，之后新文档可正常执行。不要把仅切换标签当作文档关闭。
- [x] **Step 3: 验证普通重跑。** 复用同一夹具，以 `completed`、普通执行错误两种结果结束，再运行相同 input，断言运行槽、监听和所属句柄已释放。保留现有多程序一次编译、普通错误继续、显式 Stop 停批的覆盖，不新增逐错误类型矩阵。
- [x] **Step 4: 按证据决定输出改动。** N1／N2 后运行 N3、N4。若序列通过，保留 `outputQueue.ts` 和产品输出收尾原样；若失败，先区分夹具、原生调用与产品缺陷，记录失败断言，再仅修证实的拥有者路径并重跑。发现必须改变 Runner API、原生产品核心或文件格式时，先报告范围变化，不自行扩展实现。

## Task 3: 最终检查、只读审阅与候选交付

- [x] **Step 1: 更新最少文档。** 仅将已实现且验证的取消／重跑事实同步 Notebook README，记录输出侧究竟保留还是修复。台账放 `tmp/notebook-execution-lifecycle-20261202/`，最终摘要保留在本计划执行记录；不写入源码秘密、用户程序或账户信息。
- [x] **Step 2: 完成最终所属检查。** 对最终工作树依序完成 N1／N2／N4、C1／C2、L1 和 D1；若 Task 2 没有改输出机制，不因没有输出代码改动而追加压力测试。分层／stylelint 仅在实际变更涉及其边界时加入并先预检，默认不做无关全仓扫描。
- [x] **Step 3: 只读复核。** 主代理覆盖设计完整性、请求取消范围、未 start 执行的清理、普通功能回归及证据真实性；独立审阅者另看最终改动。只修具体发现并重跑受影响检查，不把计划审查代替源码审查。
- [x] **Step 4: 最终构建。** 只读确认 stage 未被运行占用并保全其中的用户数据，按 B1 → B2 → B3 构建一次候选。任一失败按真实类别修正并重跑，不继续用旧产物交付。不得手工删除缓存、依赖、LFS 归档或已有候选来“保证干净”。
- [x] **Step 5: 交付并停止。** stage 成功后交付 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64/BeCoder.exe`、真实验证结果、输出侧改动结论和下列验收序列；不自动启动产品、构建 Setup、提交或推送。若最终证据表明完全无需产品改动，交付验证结论并明确未生成新修复产物，不为凑交付强制重构或构建。

## 验证命令与执行预检

命令均从仓库根执行。编写时已只读确认 npm／Node／Git、Notebook scripts／tsconfig／build、`tsc6`、`build/node_modules/esbuild` 的真实解析入口、ESLint shim、原生浏览器测试入口和 Chromium 可执行文件存在；未执行下表命令。实施时再次确认当前输入，N2／C1 后核实新生成测试与源码对应；不使用旧 `dist-test`／`out` 结果代证。120／300 秒是进程的外部期限，工具提前返回 session 不算完成或超时；使用已有可审计记录方式记录实际退出，并保持工作中更新。

| ID | 精确命令 | 输入／作用 | 外部上限 |
| --- | --- | --- | --- |
| N1 | `npm --prefix extensions/becoder.notebook run typecheck` | 所属生产、renderer 和测试类型；不 emit | 120 秒 |
| N2 | `npm --prefix extensions/becoder.notebook run build` | 既有 esbuild 生成 dist／dist-test；不改生成文件 | 120 秒 |
| N3 | `node --test --test-name-pattern="Notebook lifecycle" extensions/becoder.notebook/dist-test/execution.test.cjs` | 本批定向回归；N2 成功后运行 | 120 秒 |
| N4 | `npm --prefix extensions/becoder.notebook test` | 既有 model／execution 全部所属测试 | 120 秒 |
| C1 | `node build/next/index.ts transpile` | 由仓库现有 CLI 生成当前原生 API 测试；已有 build watch 时先用其当前成功输出 | 120 秒 |
| C2 | `npm run test-browser-no-install -- --browser chromium --run src/vs/workbench/api/test/browser/extHostNotebookKernel.test.ts` | 既有真实 kernel 测试和新增 pre-start 取消；不启动 BeCoder 产品 | 120 秒 |
| L1 | `node_modules/.bin/eslint.cmd --max-warnings=0 extensions/becoder.notebook/src/extension.ts extensions/becoder.notebook/test/executionMock.ts extensions/becoder.notebook/test/execution.test.ts src/vs/workbench/api/test/browser/extHostNotebookKernel.test.ts` | 现有普通源码文件；若实际修改队列／model 测试，先在 preflight 中加入准确文件再冻结 | 120 秒 |
| D1 | `git diff --check` | 已跟踪变更的空白／冲突检查；未跟踪设计与计划另作直接内容及链接检查，不能用空 diff 代证 | 10 秒 |
| B1 | `npm run typecheck-client` | 最终 client 类型检查 | 120 秒 |
| B2 | `npm run compile-oi-extensions` | 最终 OI 扩展编译 | 120 秒 |
| B3 | `npm run gulp vscode-win32-x64-min` | 一次最终 Windows stage，B1／B2 成功后执行 | 300 秒 |

台账至少记录 ID、命令与输入、开始／结束、实际退出码、失败类别、失效证据和必要重跑。依赖／路径／夹具／编排错误不能记为产品 RED；外部超时也不能记为通过。N2、C1 和 B1／B2／B3 会写生成目录，不能并行覆盖；依赖它们的检查必须等待成功。此前预检中的缺失搜索路径和根目录 esbuild 未命中仅是入口发现结果；真实 esbuild 由 `build/package.json` 的 createRequire 解析成功，不需要重新安装依赖。

## 负责人验收与停止条件

交付后验收：准备期间可观察到 Stop 时停止并重跑；运行中 Stop 后续 input 不启动；清输出 → Stop → 再运行；输出中关闭文档 → 重开 → 运行；正常／普通错误后重跑。准备窗口过短、未能手工覆盖时如实区分自动证据和人工结果，不宣称逐项人工复现。

行为正常即可结束本批，不以极低概率排列、额外机制或改动数量作为完成标准。验收后是否收敛专项 2 或继续其他候选，另由负责人决定；本计划不扩展到其他模块。

## 执行记录

已获负责人批准，选择 Native 实施。执行台账位于本计划的忽略目录与 `tmp/notebook-execution-lifecycle-20261202/`。

- 准备阶段 Stop 的两项回归先在原实现中失败：首次准备等待时尚未登记原生执行及其取消监听。随后前移 create／监听，在原有请求级 `AbortController` 上取消；实际 start 和输出初始化仍属于原程序阶段。
- 以局部集合持有预创建执行，程序与外层 `finally` 配对结束。未启动、已删除或后续程序的 Pending 执行使用 `end(undefined)`，不记录虚构失败或结束时间；同步登记中途失败也释放已取得的执行。
- 当前最终源码检查：Notebook 类型检查和扩展构建通过，定向回归 12/12、所属测试 62/62，原生 kernel 浏览器测试 9/9（包含未 start 执行的真实 `$cancelCells` 取消与重建），ESLint 和已跟踪差异空白检查通过。
- 清输出 → Stop → 再运行、关闭旧文档 → 同 URI 重开 → 再运行、正常／普通错误后重跑均通过对应自动回归。`outputQueue.ts`、Runner API 和原生产品核心未改动；自动证据不等于 GUI 验收。
- 验证编排曾出现 Python 输出编码、浏览器测试路径和 Windows ESLint shim 解析问题，均已修正并重跑；首次浏览器命令虽返回 0，但实际 404／0 passing，未计作通过。完整失败记录保留在台账。
- 独立只读审阅发现一项具体遗漏：初始化首个 input 的输出时，取消后续 Pending input 会使前者停留 Preparing 并带原生失败状态。定向回归先得到 `preparing`／`not-run` 断言失败，再复用已有状态写入链补齐 `not-run`／`cancelled`；没有程序结果的执行不再标为程序失败。该修正后重新完成所属类型、构建、12/12、62/62、ESLint 和差异检查；原生测试文件与核心未再变更，9/9 证据仍适用。
- 审阅未判断的工作台请求派发前 Stop 时序，沿用原生边界；没有本批缺陷证据，不扩展通用核心。桌面清输出、关闭重开的实际显示交负责人验收，自动检查和构建不代替运行验收。
- B1 `npm run typecheck-client` 退出 0（10.84 秒），B2 `npm run compile-oi-extensions` 退出 0（55.25 秒），B3 `npm run gulp vscode-win32-x64-min` 退出 0（245.51 秒），均在既定外部时限内完成。B3 日志在北京时间 2026-12-02 18:02:09 正常结束；Electron 下载曾有一次 ECONNRESET，由现有脚本重试后继续成功，未形成一次失败退出。构建前未发现 BeCoder 运行占用，未作手工清理；现有 npm 配置／Node 弃用告警保留在日志。
- 交付程序为 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64/BeCoder.exe`。本批实现与构建已完成，输出机制保留原样，审阅无待处理 Minor；代理没有启动产品、验证安装包、构建 Setup、提交或推送。
- 负责人于 2026-12-02 确认“验收通过。可以进入本专项下阶段”。据此本批 Notebook 执行生命周期收敛完成；这项整体验收不补填未提供的逐步骤手工记录，也不等于整个专项 2 已结项。后续进入专项 2 剩余范围的 brainstorm，Git 提交和发布仍按明确授权执行。
- 后续负责人确认 CPH 已稳定，明确要求跳过相关测试与进一步收敛；随后确认“专项 2 转入结项整理”，并准备进入专项 1。专项整体的最新结项范围与验收边界见[专项 2 结项记录](../../special-2-closeout-2026-12-02.md)。上述上一时点的阶段说明保留追溯，Git 提交和发布仍未新增授权。
