# User Compiler Flags and Native Source Template Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 开放共享编译参数，让“获取题目”和“导入 CPH”通过同一接口复用源码或新建 cpp，并仅为新文件应用 BeCoder 个人设置中的原生 snippet 模板。

**Architecture:** Runner 继续拥有实际编译参数生成；`becoder.setup` 导出共同源码定位、独占创建及原生模板接口，不反向依赖 OJ Connect 或 CPH。业务扩展保留命名资料、请求与占用、题面和样例管理；共同接口在返回前完成模板处理，后续操作只消费返回的源码。

**Tech Stack:** TypeScript、Node.js fs、VS Code extension API／SnippetString／TextEditor.insertSnippet、现有 Windows named pipe lease、node:test、Electron 组件测试及现有 GCC／gch 回归。

**Spec:** [已批准的补充设计](../specs/2026-12-03-user-compiler-flags-and-native-source-template-design.md)。本文取代首批计划中与本轮需求冲突的未来实现安排，保留首批实施和验证记录。

## Global Constraints

- 当前为 `BeCoder_Perf@25485e5d0928272a57c24f8bfdb62eb3d7e7d89a`、产品 `2.3.0`；工作区保留 A 专项首批未提交变更。实施计划已获批准，Native 源码实施及独立只读审阅完成；最终验证和候选构建见执行记录。
- BeCoder 面向 Windows OI／ICPC 的 C/C++ 工作流。本轮只补齐设置与已有入口；IDE 持有编译／模板设置，Runner 持有执行，OJ 持有五站命名与题面，CPH 持有样例／元数据，Notebook 消费共享编译服务。
- C、C++ flags 默认均为 `["-O2", "-Wall", "-DDEBUG"]`；保留用户顺序、重复项和显式 `[]`，不强制补回。标准默认仍为 `c17`／`c++20`，由原标准设置管理。
- 两入口新建一律 `.cpp`，删除默认新建语言和语言选择；既有 `.c/.cpp/.cc/.cxx` 仍复用，保留现有 C 执行及官网语言选择。五站仍用站点／比赛规则，其他 CPH 题源仍用题名规则。
- 个人模板仅 `becoder.templateEnabled: false` 和 `becoder.template: { body }`，scope 为 `application`；body 接受 string／string[]，空内容有效。仅用户值／注册默认值生效，不读工作区、文件夹或语言覆盖；不迁移、不改写用户 JSON。
- 复用源码或关闭模板时不读取模板 body；开启且结构无效时在源码创建前中止。原生插入仅针对本请求独占创建的文件；不自写 snippet parser，不保留旧变量、模板路径或光标协议。
- 首次取得的同一文档／版本资格跨等待不刷新；不主动保存。创建完成关闭句柄后保留源码，后续失败不删、不重插。提交原生调用后等其结束再释放占用；取消后不继续题面／样例，不承诺撤销原生插入。
- 同一请求贯穿根 lease、浏览器预约和必要的 CPH 子目录 lease，不重复取得非重入 lease；并发立即拒绝，无等待队列、延时重试或重放。保留 Windows 身份、重定向、硬链接、创建竞争与元数据归属保护。
- 中文统一“获取题目”“导入 CPH”，英文 Get Problem／Import to CPH；Runner 仍只有默认 false 的“省略成功状态提示”；站点目录及 CPH 时限仍个人用户级。
- 不改变五站 DOM、登录／会话、交题协议、题面翻译、Beacon 权限、Notebook 资产边界或无关旧版迁移。不编辑生成目录，不清理依赖／产物／用户设置，不 commit／push，不做包验证、Setup、安装、发布或截图专项。
- 首批源码检查及旧候选不证明本轮实现。依次报告源码验证、真实 snippet 组件回归、staged 构建及负责人运行验收；实施前的规划检查只证明文档。

## Review Focus

1. 显式空 flags、覆盖 DEBUG 与 gch：用户修改必须到达所有编译／探测命令，不能被默认值或旧缓存策略改回（任务 1）。
2. 同题元数据指向旧 `.c`、缺失源码、多个同 stem 文件及 EEXIST：只能安全复用或明确报错，不能换绑、截断或初始化现有文件（任务 2、4）。
3. 文档曾被编辑后保存、关闭重开或布局等待期间变化：不得重新取得版本来恢复模板资格；布局变化不能插入另一编辑器（任务 3、4）。
4. CLIPBOARD 异步期间取消／改动／API false：尊重原生不可取消的提交边界，保留源码，等调用结束才释放，且不启动后续题面／样例（任务 3、4）。
5. 浏览器已持有根预约、目标为子目录、另一窗口并发及迟到 finally：不自锁、不越权、不清除新请求占用，失败后可以立即再试（任务 4）。

---

## 文件职责与固定接口

下列均为仓库相对路径。实施前按 AGENTS 再检查当前 diff；新增文件须先读所属区域至少两个相邻文件。本表中的删除在消费者接线完成后执行，不提前破坏首批工作区。

| 任务 | 文件及职责 |
| --- | --- |
| 1 编译参数 | 修改 `extensions/danielpinto8zz6.c-cpp-compile-run/src/{compiler,compilation}.ts`、`test/{compilerApi,runnerProcess,compilationSnapshot,notebookProcess}.test.ts`、`extensions/becoder.setup/package.json`；复用 `extensions/becoder.setup/test/pchCache.test.ts` 及 `src/gchGeneration.ts` 现有计划接口 |
| 2 共同文件服务 | 新增 `src/typings/becoder-source.d.ts`、`extensions/becoder.setup/src/{sourcePaths,sourceLocator,sourceStore,sourcePreparation}.ts` 和 `test/{sourceLocator,sourceStore,sourcePreparation}.test.ts`；修改 setup `src/extension.ts`、两份 tsconfig；移动并改造 OJ 的 locator/store，保留 GPL 来源 |
| 3 原生模板 | 新增 setup `src/sourceTemplate.ts`、`test/sourceTemplate.test.ts`；修改 setup `package.json`、`package.nls.json`、`package.nls.zh-cn.json`；在 `src/vs/workbench/api/test/browser/mainThreadEditors.test.ts` 增加真实原生插入回归，复用现有 snippet controller 测试 |
| 4 两入口接线 | 修改 OJ `src/{extension,importController,importTarget,cphHost}.ts`、`src/views/problemPanel.ts`、相关 tsconfig 和 import／panel／views／pendingQuery／命名测试；修改 CPH `src/{extension,importController,importPreferences,problemStore,browserImport}.ts`、相关 tsconfig、package／双语登记与 import／store／browser／sourceFollowing 测试；修改 `src/typings/becoder-oj-connect.d.ts` 的 lease 继承；删除旧 OJ `src/{sourceLocator,sourceStore}.ts` 及迁走的两份测试、CPH `src/sourceTemplate.ts`／`test/sourceTemplate.test.ts`、`src/typings/becoder-source-template.d.ts` |
| 4 设置模型与布局 | 修改 `build/lib/test/settingsLocalization.test.ts`、`src/vs/workbench/contrib/becoder/test/electron-browser/beCoderSettingsLocalization.test.ts`；在 `src/vs/workbench/contrib/browserView/electron-browser/features/browserProblemLayout.ts` 及其 `test/electron-browser/browserProblemLayout.test.ts` 增加内部只读布局查询，复跑 browserProblemFeature；不扩展网站协议 |
| 2／5 许可与说明 | 新增 `extensions/becoder.setup/NOTICE`，修改 setup manifest、`resources/oi-defaults/BUNDLED-COMPONENTS.json`、`licenses/README.md`、`build/lib/test/oiExtensionBoundary.test.ts`；按实际内容修改 OJ `README.md`、Runner `docs/COMPILER_SETUP.md` 及根中英文 README／`docs/getting-started.md` 中因此失实的说明 |

共同模块声明为 `becoder-source`。下列是跨任务唯一的权威接口；URI 均为本地 file URI，root 为本窗口已授权的本地根，网页不能提供任意绝对目标。

```ts
export interface SourceTarget {
	readonly directories: readonly string[]; // []、[site] 或 [site, contest]；每项只是一段名称
	readonly stem: string;                  // 不含后缀；CPH 先按既有规则生成安全题名
}
export interface PreparedSource {
	readonly sourceUri: string;
	readonly sourceCreated: boolean;
}
export interface SourceImportLease {
	readonly root: string;
	assertCurrent(): void;
	release(): Promise<void>;
}
export interface SourceLookupRequest {
	readonly root: string;
	readonly target: SourceTarget;
	readonly signal: AbortSignal;
	readonly associatedSourceUri?: string; // CPH 当前作用目录的同题记录；存在时不能回退别的文件
	assertCurrent(): void;                // 当前请求、选根、预约／元数据快照仍有效
	assertAssociation(sourceUri: string): Promise<void>; // 只读业务校验，不创建、换绑或取 lease
}
export type SourcePresentation =
	| { readonly kind: 'beside' }
	| { readonly kind: 'problem'; readonly readingGroupId?: number;
		readonly statementOnLeft?: boolean; readonly browserGetRequestId?: string };
export interface SourcePreparationRequest extends SourceLookupRequest {
	readonly presentation: SourcePresentation;
}
export interface SourcePreparationApi {
	locateSource(request: SourceLookupRequest): Promise<string | undefined>;
	prepareSource(request: SourcePreparationRequest): Promise<PreparedSource>;
}
export interface BeCoderIdeApi { readonly sources: SourcePreparationApi }
```

`locateSource` 只查找和验证，不建目录／源码、不读模板、不打开编辑器；无候选返回 undefined，坏同题关联不当作无候选。`prepareSource` 不接受语言、文件内容或模板回调；调用者必须在整个请求中持有根 lease，服务不自行取锁。`assertAssociation` 是唯一的业务关联校验接点，setup 不解释 `.cph`、站点或题目模型。输入数组和展示资料在入口冻结，所有异步点前后均检查请求与文件身份。prepareSource 为新建或复用的同一文档准备输入指定的源码位置；只有实际新建文件才可能应用模板。

内部文件层接口为 `locateSourceFile(request: SourceLookupRequest): { sourcePath?: string; assertCurrent(): void }`、`SourceStore.openOrCreate(root: string, target: SourceTarget, signal: AbortSignal, assertCurrent: () => void): Promise<{ sourcePath: string; created: boolean; assertCurrent(): void }>`。前者同步做路径／身份定位，不调用异步关联断言；异步关联由 sourcePreparation 调用并在其后重验。store 只创建空文件，无模板参数；其返回的身份检查用于跨编辑器等待保护。

## Task 1：让共享编译参数真正由用户控制

**Interfaces:** 保持 `RunnerSettings`、`buildCompilerArguments`、`buildPrecompiledHeaderArguments`、`buildPrecompiledHeaderProbeArguments` 和 `_becoder.runner.gchGenerationPlan` 的现有签名。`runnerSettings()` 使用用户值／注册默认值／默认三项回退，数组为空不是缺值。

- [x] **1.1 编写参数行为回归。** compilerApi 新增 `personal compiler defaults preserve explicit empty arrays`：断言 C／C++ 无用户值时均为 `['-O2', '-Wall', '-DDEBUG']`、`globalValue: []` 得到 `[]`，工作区／语言覆盖不参与。在 runnerProcess 将固定参数测试改为 `compiler argv preserves editable flags and managed paths`：`['-O0','-UDEBUG','-DDEBUG=2','-Wno-all','-O3','-O3']` 顺序及重复项原样到达 argv，`[]` 不含 O／Wall／DEBUG；源码、输出、标准、编码和内部 include 仍由应用管理。继续拒绝 `@args`、`-o`、`-std=...`、`-I...`、`-include`、`-Wl,...`、插件及 shell 拼接。
- [x] **1.R 观察红测试。** 按 V02a 编译，V02b 暂仅运行 compilerApi／runnerProcess 两个文件；预期新增默认值、空数组或覆盖参数断言失败，编排失败不算红测试。
- [x] **1.2 实现最小策略调整。** setup manifest 两份 flags 默认改三项；compiler 回退一致。`validatedCompilerFlags(requestedFlags: readonly string[]): readonly string[]` 仅逐项 `validateCompilerFlag`，不插入或去重；删除“禁止覆盖必选参数”的前置限制，保留现有 allowlist 类别和逐项 argv。同步两种语言设置说明，不扩大可用参数类别。
- [x] **1.3 校验共享消费者和真实编译。** runnerProcess 断言正常编译、gch 生成及 probe 使用相同有效 C++ flags；compilerApi 断言 Runner／CPH／Notebook API 不各自补参。在 compilationSnapshot 的真实 GCC fixture 显式配置其需要的 DEBUG，不把所有空数组改默认来掩盖新语义；增加“有／无 DEBUG”和 O0／空 flags 的实际条件编译断言。保留 C 相对 include 和 Notebook C／C++ 实际子进程回归。gch 参数改变后必须走现有失效／生成／实际命中检测，复跑现有 pchCache，不另建第二套选项解释。
- [x] **1.4 验证独立成果。** 运行 V02、V03 中 pchCache，并直接核对 setup manifest 的两份默认数组与双语说明；V01 全部设置断言留到任务 4 完成登记收敛后运行。断言失败先修拥有者并重跑。成果为用户参数可编辑、可清空且执行入口一致；尚不声明模板或全产品通过。

## Task 2：建立单一的安全源码定位和创建服务

**Interfaces:** 产出前述 `becoder-source` 声明及 setup `activate(context: vscode.ExtensionContext): Promise<BeCoderIdeApi>` 的 `sources`。此任务完成可调用的空源码服务；任务 3 在服务内部接模板，不改变公共签名。旧业务实现保留到任务 4 完成接线才删除。

- [x] **2.1 先迁移有效回归并增加差异用例。** setup 新增 sourceLocator／sourceStore／sourcePreparation 测试，迁入 OJ 原有身份／安全用例。新增 `shared source targets retain Unicode and all existing suffixes`、`associated source never falls back after disappearance`、`ambiguous and redirected sources are rejected`，分别断言 `directories: []` 的普通 CPH 和站点／比赛两级路径均可工作；`中文_题目` stem、Windows 大小写及已有四类后缀保持；已有源码 `sourceCreated === false`、内容字节不变；同 stem 两个后缀报歧义；关联候选缺失／不安全直接失败；`../`、绝对段、保留名、硬链接和重定向拒绝。脏文档保护由任务 3 的编辑器回归验证。
- [x] **2.R 观察红测试。** V03a 编译并按 V03b 定向运行新 locator／store／preparation 文件；预期新共同接口缺失或行为断言失败，修好测试编排后才记录有效红测试。
- [x] **2.2 抽取路径安全与 locator。** 在 sourcePaths 收敛段校验、规范化比较、普通文件和根／祖先身份检查。sourceLocator 从 OJ 实现搬移，解除站点模型依赖，最多两级相对目录；已有同题 URI 必须位于本次目标目录并是支持的普通源码。CPH 的题名加工保留原有 Unicode／长度行为，不用 OJ 的 ASCII 文件名限制截断中文；服务仍独立验证最终 stem（追加 `.cpp` 后不超过 200 字符）。只读查找路径不存在时不创建任何状态。
- [x] **2.3 实现空文件独占创建。** 在 sourceStore 搬移现有 `wx`、descriptor／canonical／祖先检查，移除 initializer 写文本。成功核验并关闭句柄后提交创建事实；EEXIST 时重新运行共同 locator，service 对返回的既有源码再次作异步关联校验，只有仍是一份有效源码才复用。新增 `creation race reuses one validated source without initialization`、`replacement and close failure preserve foreign assets`，测试竞争插入 `.cpp`／另一支持后缀、根／祖先／源码替换、硬链接及句柄关闭失败；只清理提交前仍可证明属于本请求的未完成文件，先关 Windows 句柄，身份变化则保留，不按路径猜测所有者。若竞争仅新增另一后缀而当前请求仍成功新建 cpp，重查发现多个候选时中止并保留已提交源码，不任意选择。
- [x] **2.4 导出共同服务。** sourcePreparation 实现冻结输入→只读定位→关联断言→必要时创建→重验→返回；保留任务 3 在返回前接入同一源码展示及模板的位置，复用文件不读模板。由 setup activate 返回 API，tsconfig 加新声明；不新增设置命令、扩展或反向激活。OJ manifest 显式依赖 `becoder.becoder-setup`，保留其余已有依赖；CPH 保留已有 setup 依赖；setup 不增加业务扩展依赖。
- [x] **2.5 保留来源并验证。** 移动的 GPL 源码和测试保留原头；新共享声明继承相应 GPL 来源。setup 的 MIT 文件／LICENSE 原文保持，新增 NOTICE 说明 GPL 移动文件、来源和根 GPL 全文；manifest 与组件 SPDX 改为 `MIT AND GPL-3.0-or-later`，组件登记 NOTICE、对应源码仓库及 `extensions/becoder.setup` 路径，许可索引同步。边界测试断言上述来源字段及文件存在；运行 V03、V07。成果为单一可测的路径／文件服务，不以旧业务入口暂未迁走判作冗余清理完成。

## Task 3：在共同服务中应用用户原生 snippet 模板

**Interfaces:** setup `sourceTemplate.ts` 提供 `readSourceTemplate(): string | undefined` 和 `initializeSourceTemplate(document: vscode.TextDocument, initialVersion: number | undefined, editor: vscode.TextEditor, body: string, request: SourcePreparationRequest, assertSourceCurrent: () => void): Promise<void>`。undefined body 仅表示关闭；字符串含空串表示开启且有效；initialVersion undefined 表示首次文档不具资格，后续不能补取。`sourcePreparation` 仅在无现有候选时读设置，并在创建前完成结构验证；仅 `created === true` 且开启时才调用 initializer。

- [x] **3.1 写设置和模板生命周期失败回归。** 新增 `disabled and reused sources never inspect template body`、`invalid enabled body aborts before creation`、`first document eligibility cannot be refreshed`、`cancelled native insertion retains occupancy until settlement`，断言默认关闭、禁用时不读 body、复用时连开关也不读、非法开启模板创建数为零。body 仅允许唯一字段 body、string 或全 string 数组（空串／空数组有效），拒绝缺字段／额外字段／混合数组，不回退默认。用户值使用 `inspect(...).globalValue ?? defaultValue`；明确 [] 有效、对象不合并工作区值。用受控 Promise 覆盖初次脏、编辑后保存、关闭重开、布局等待编辑、取消前／后提交、insertSnippet false／throw。
- [x] **3.R 观察红测试。** V03a 编译后运行 V03b 的 sourceTemplate／sourcePreparation；预期新设置／initializer 缺失或新生命周期断言失败。
- [x] **3.2 实现设置和唯一模板执行。** 两旧模板键换成 `becoder.templateEnabled`／`becoder.template`，设置对象 schema 只含 body、required body、additionalProperties false；默认 body 精确复制批准设计。只通过既有 JSON 编辑入口修改，不新建模板编辑器。数组以 `\n` 连接，传 `new vscode.SnippetString(body)`；原生 `editor.insertSnippet` 在 `(0,0)` 插入并保留默认 undo stops，不用普通 edit 写展开文本，不登记为补全 snippet，不处理旧变量。空 body 不制造编辑，也不额外聚焦。
- [x] **3.3 固定文档与提交边界。** sourcePreparation 对创建或复用的源码 openTextDocument；新建时保存第一次文档实例、版本、空／未脏资格，在任何布局等待前固定，不因保存／重开刷新。problem 展示使用输入资料调用现有 core `_becoder.ojConnect.prepareLayout`，beside 使用现有 ViewColumn.Beside；展示同一 document，找到同一文档及目标列的 editor 后再验资格和请求／文件身份。编辑或关闭导致资格失效则跳过模板，根／文件替换或取消则终止。await 原生插入，finally 不提前退租；完成后重验。用户改动导致的 false 保留内容、跳过；其余 false／throw 报初始化失败并停止后续，保留文件，下次不补套模板。不得调用 save、删除或重试；展示源码和模板插入分开，空 body 不造成额外编辑或聚焦。
- [x] **3.4 增加真实引擎回归。** 在现有 mainThreadEditors 测试 fixture 注册真实 `SnippetController2`，经 `MainThreadTextEditor.insertSnippet` 提交实际模板，不 mock 其返回值。新增 `BeCoder native source template` 用例：默认 body 不残留 `$0`、光标在 main 内；`${1:name} = $1; ${2|one,two|} $0` 输入后关联联动、next 顺序和 choice 可用；文件名变量及 `${TM_FILENAME_BASE/(.*)/${1:/upcase}/}` 转换、转义 `$`、原生撤销成立。可控 clipboard service 延迟返回时改变模型／位置／关闭 editor，断言原生拒绝且用户文本不变；无模型变化但扩展请求已取消时允许已提交调用结束，与扩展测试“等待后不续办”组合验证。生产 snippet 引擎不改行为。
- [x] **3.5 验证独立成果。** 运行 V03 与 V09a，必要时复用 V09b 原生 controller／变量测试。组件宿主证明原生语法／模型行为，扩展单测证明调用与取消策略；不把两者描述成完整 extension-host 端到端或负责人 GUI 验收。成果为公共接口返回前执行原生模板，且无外部模板文件或 parser。

## Task 4：两入口改用共同接口，CPH 只处理样例元数据

**Interfaces:** `BrowserImportLease extends SourceImportLease` 并保留 signal；CPH `acquireImportLease(folder: string): Promise<SourceImportLease>` 由现有 named pipe lease 包装当前根与请求检查，底层 `acquireWorkspaceLease` 的即时占用语义不变。`ProblemStore.readImportSource(problem: ImportedProblem): { readonly sourceUri: string; assertCurrent(): void } | undefined` 只读当前作用目录同题记录。

CPH `ProblemStore.importProblem(input: ImportedProblem, confirmReplacement: (existing: StoredProblem) => Promise<boolean>, signal: AbortSignal | undefined, target: { readonly source: string; readonly defaults?: readonly ('time' | 'memory')[] }, lease?: SourceImportLease, assertCurrent?: () => void): Promise<ImportResult>` 必须收到已存在源码，删除 sourcePreferences／create；lease 只能覆盖与 store 相同的 canonical root，外层请求 guard 独立传递并在获取占用、确认及发布前重验。CPH 对 OJ 导出 `importSamplesForSource(sourceUri: string, problem: CphSampleProblem, signal: AbortSignal, lease?: SourceImportLease): Promise<ImportResult>`，内部复用同一元数据实现；原内部 command 保留无 lease 适配供既有消费者，不能让网页提交 lease。

OJ `ImportController.withPreparedSource<T>(document: ProblemDocument, settings: ProblemImportSettings, presentation: SourcePresentation, signal: AbortSignal, assertCurrent: () => void, use: (source: PreparedSource, lease: SourceImportLease) => Promise<T>): Promise<T>` 在同一根占用中执行共同 prepareSource 与后续 use，finally 才释放；`import()` 用它打开题面，题面“导入 CPH”用它关联样例。use 是请求衔接，不接收或执行模板。公共源码 API 始终按上文，结果严格两字段。

- [x] **4.1 先写跨入口回归。** 修改 CPH importController／problemStore 和 OJ importController／views 测试，新增 `get and CPH import consume the same prepared source URI`、`existing C association survives reimport and keeps checker`。mock 同一个 `BeCoderIdeApi.sources` 观察两个入口的请求和返回 URI；`new.cpp` 的样例只关联返回的 `new.cpp`，不得重新算题名；创建结果 false 时不初始化。普通 CPH 的 `safeSourceName(problemFileStem(problem))` 和 `problemDisplayName` 多个 ` - ` 的原 `.join()` 行为不变。覆盖五站与比赛目录、已有 `.c`、同题关联缺失／不安全、异题冲突及替换样例保留 checker。
- [x] **4.R 观察红测试。** V04a／V05a 编译后定向运行 V04b／V05b 中的 importController、problemStore、views；预期旧源码创建路径或新共享 API 接线断言失败。
- [x] **4.2 拆出 CPH 的源码创建。** readImportSource 用原 find／原始字节快照／目录身份组成只读关联候选，缺失或变更必须报错，不 fallback。普通导入在共同服务前取得根 lease；目标子目录在根占用下沿既有 child 机制取得元数据 store，子目录元数据另外取自身 lease，根目录则传已持有 lease 避免重入。importProblem 只接收精确现有 source，保留 .prob 格式、替换确认、限额、customCheckerPath、样例 ID 及临时发布保护；发布前再校验关联／源码身份。ImportResult 删除无人再消费的 sourceCreated，创建事实只来自共同服务。
- [x] **4.3 接好两种命名资料。** OJ `problemImportTarget`／contestDirectoryStore 保留命名及比赛身份管理，向 SourceTarget 转换 directory／subdirectory 和 adapter 文件 stem；`resolveImportTarget(url: string, json: string, root: string, settings: ProblemImportSettings, signal: AbortSignal, assertCurrent: () => void): SourceTarget | undefined` 只返回命名目标，不再定位源码或返回 create 分支。浏览器原 destination DTO 在入口继续验证；CPH `resolveDestination(folder: string, problem: ImportedProblem, destination: ImportDestination, signal: AbortSignal, assertCurrent: () => void): Promise<SourceTarget>` 将它解析为共同目标，后续不再按旧 DTO 二次选文件。ordinary CPH 继续在所选根以固定题名生成 target，名字与样例显示名仍由 CPH 加工。服务统一定位与追加 `.cpp`；只读交题定位传 `readOnly: true` 解析比赛目录并调用 sources.locateSource，不得触发 prepareSource。
- [x] **4.4 接好请求、预约与后续操作。** OJ withPreparedSource 以同一次根 lease 包住源码准备及题面／样例；浏览器 CPH 直接使用 claim 返回的根预约，不能再次获取。CPH 补样例 API 收到同根 lease 时借用，目标子目录则取得自己的元数据 lease，并校验祖先根仍有效。所有模板聚焦在现有 `withoutSourceFollowing` 范围；普通 CPH 用现有 controller.isBusy 抑制跟随。将 ProblemActions 的只读 `resolveSource(document, assertCurrent): Promise<vscode.TextDocument>` 用于提交；“导入 CPH”改为 `importCph(document, assertCurrent): Promise<SourceLayout | void>`，由该操作一次性准备源码并关联样例，避免拆成两次占用。把 panel revision／浏览器取消／选根检查接进共同请求 guard。
- [x] **4.5 保留布局和异步编辑资格。** 从原入口移除 positionSourceCursor／旧模板回调；共同接口完成初始化后，题面或样例在原阅读列展示，继续使用同一 document／editor。core browserProblemLayout 新增内部只读 `_becoder.ojConnect.readLayout(request: IOjProblemLayoutRequest): { sourceColumn: number; readingColumn: number }`：依据原 readingGroupId／左右规则和精确 sourceUri 查询现有组、同一 source input 及相邻阅读组，不创建、移动、重开或聚焦；目标缺失／变化则报布局失效。ProblemPanel.open 移除旧 onSourceReady，preparePresentation 接此只读命令；浏览器 CPH 收尾也读此命令，普通 CPH 复用服务已展示的编辑器，仅开样例面板。新增 `reading prepared layout never opens or moves editors`，断言 open／move／focus 调用数均零，并覆盖两种左右排列、组销毁与 auxiliary part。入口回归保留 Tab 会话、原生调用聚焦后最终焦点、用户导航后不恢复旧焦点、布局等待时关闭／改动，以及 Get 不自动生成 CPH 记录。autoSave 两态作为负责人运行验收项目；单测断言应用 save 调用数为零，不宣称组件 mock 已证明真实自动落盘。
- [x] **4.6 删除旧能力并对齐设置。** 删 CPH 默认语言登记／读取／QuickPick／新建 c；删 sourcePreferences 类型中的语言／contents／initialize、fillTemplate、旧 cursor 标记及模板 DTO；保留命名函数和既有 C 执行。所有消费者改新声明后删除文件表列出的旧实现／测试及无消费者双语词条，旧设置不兼容读取。设置模型预期总数由 115 改 114：CPH 9、setup 10、Runner 1、OJ 15；IDE 四项编译加两项模板，真实 model 中 body 对象走 JSON 编辑而非额外入口。运行 en→zh-cn→en 断言新标题、scope、默认 body／开关和旧键不存在；中文可见名称为“获取题目”“导入 CPH”。
- [x] **4.7 完成并发与失败回归。** 新增 `browser root lease and child metadata lease do not reenter`、`pending native insertion rejects new requests without replay`、`late finalizer cannot release a new request`。受控 pending insert 时，取消后另一次请求立即 busy，原生结束才释放；结束后新请求可立即启动，迟到回调不能清除新占用。覆盖浏览器根预约＋站点／比赛子目录、不重复 lease、跨窗口拒绝、根／祖先／源码替换、metadata 发布失败、用户拒绝替换及 finally 出错。断言成功创建的源码均保留、临时 metadata 仅回收自身产物、释放次数正确且没有队列。运行 V01、V03–V05、V08、V09、V10 的所属范围。

## Task 5：说明、最终审阅和 staged 候选交付

**Interfaces:** 不新增产品接口。交付更新后的说明、最终验证台账、一次新 staged Windows 候选及负责人待验收清单；旧首批记录只追加后续指针，不改写历史结果。

- [x] **5.1 对齐当前文档和来源。** 更新实际说明中的默认 flags／可清空、两个模板键、默认关闭、新建 cpp／复用四种后缀、命名归属、原生 snippet 与保存行为；删旧路径／变量／语言选择指导。根中英文 README 和 getting-started 仅修改因此失实内容，不扩展为截图专项。核对 setup NOTICE、SPDX、组件清单和许可索引，旧 MIT 及 GPL 授权正文不重写。
- [x] **5.2 预检并冻结最终命令。** 重新检查 scripts、shim、tsconfig、生成测试与改变的普通文件，读取活跃 watch 状态；没有 watch 则先 owning 编译。保存 `.superpowers/sdd/2026-12-03-user-compiler-flags-and-native-source-template/commands.json` 和 `validation-results.jsonl`，按下表明确每条命令、inputs、时限、工作树、exit、失败类别及失效／重跑。预期 TDD 红测试与最终源码失败分别记录，不让旧 out-test 或首批产物充当通过。
- [x] **5.3 执行最终源码矩阵。** V01–V12 对应最终工作树通过，真实 GCC fixture 不可因编译器缺失而 skip 后算完成；缺依赖记 orchestration／external 并在授权范围内恢复。无 CSS 改动不新增 stylelint；不改核心生产依赖层则不无故扩大 layers 检查。新共享声明遵守仓库 typings lint 排除，以各扩展和 client 编译验证，不改 GPL 头以迎合 Microsoft 头规则。
- [x] **5.4 Native 最终只读审阅。** 主代理先按批准设计作完整只读检查，再由一名新 reviewer 独立检查累计工作树的需求完整性、路径／文件归属、文档资格、lease、错误／取消、双语、许可、测试可信度与实际运行证据。reviewer 不编辑。修复明确问题后重跑受影响门、复核；未决阻断项不得带入候选构建。不重复派实现代理，不将首批审阅当本轮放行。
- [ ] **5.5 构建一次 staged 应用并交付。** 前置门通过后运行 V13，失败按既定协议在范围内诊断、修复及重跑受影响源码门，再重试。成功后报告实际产物位置、精确结果和负责人验收边界并停止，不顺带跑包验证／Setup／日常 GUI／Git 操作。
- [x] **5.6 提供负责人运行验收表。** 用户手动检查 C／C++ 参数默认与清空、Runner／CPH／Notebook 一致；模板关闭创建空 cpp、开启后两个入口同一 snippet、占位符／Tab／撤销、既有 C 和未保存稿保留、样例关联同一 URI；两种语言设置及左右布局／焦点；失败／取消后无重放且可立即再试。清单已交付，负责人已于 2026-12-03 确认验收通过。

## 验证命令、预检及台账

从仓库根运行。规划时已核实 npm scripts、`tsc6.cmd`／`eslint.cmd`、四份 tsconfig、`.build/electron/BeCoder.exe`、Electron unit runner 和文档结构脚本存在。新文件／新生成测试在实施后再预检；迁走或删除的测试不能继续出现在命令输入中。这里列出未来命令，不代表已运行。

| ID | 固定入口与输入 | 通过标准／依赖 |
| --- | --- | --- |
| V01 | `node --test build/lib/test/settingsLocalization.test.ts` | 114 项清单、分类、个人作用域、两键模板及默认参数／双语断言通过；任务 4 前允许按阶段记录预期差异 |
| V02a | `.\node_modules\.bin\tsc6.cmd -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.test.json` | exit 0，120 秒 |
| V02b | `node --test extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/compilerApi.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerProcess.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/compilationSnapshot.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/notebookProcess.test.js` | V02a 后，exit 0；真实 GCC 用例实际运行，120 秒 |
| V03a | `.\node_modules\.bin\tsc6.cmd -p extensions/becoder.setup/tsconfig.test.json` | exit 0，120 秒 |
| V03b | `node --test extensions/becoder.setup/out-test/test/sourceLocator.test.js extensions/becoder.setup/out-test/test/sourceStore.test.js extensions/becoder.setup/out-test/test/sourcePreparation.test.js extensions/becoder.setup/out-test/test/sourceTemplate.test.js extensions/becoder.setup/out-test/test/pchCache.test.js` | V03a 后，exit 0，120 秒；分任务只选已存在的相应套件并在台账列明 |
| V04a | `.\node_modules\.bin\tsc6.cmd -p extensions/becoder.cph/tsconfig.test.json` | exit 0，120 秒 |
| V04b | `node --test extensions/becoder.cph/out-test/test/importPreferences.test.js extensions/becoder.cph/out-test/test/problemStore.test.js extensions/becoder.cph/out-test/test/importController.test.js extensions/becoder.cph/out-test/test/extension.test.js extensions/becoder.cph/out-test/test/browserImport.test.js extensions/becoder.cph/out-test/test/workspaceLease.test.js extensions/becoder.cph/out-test/test/sourceFollowing.test.js extensions/becoder.cph/out-test/test/executionBoundaries.test.js extensions/becoder.cph/out-test/test/ojWorkflow.test.js` | V04a 后，exit 0，120 秒；旧 sourceTemplate 不在列表 |
| V05a | `.\node_modules\.bin\tsc6.cmd -p extensions/becoder.oj-connect/tsconfig.test.json` | exit 0，120 秒 |
| V05b | `node --test extensions/becoder.oj-connect/out-test/test/settings.test.js extensions/becoder.oj-connect/out-test/test/importController.test.js extensions/becoder.oj-connect/out-test/test/contestNaming.test.js extensions/becoder.oj-connect/out-test/test/contestDirectoryStore.test.js extensions/becoder.oj-connect/out-test/test/problemPanelLifecycle.test.js extensions/becoder.oj-connect/out-test/test/views.test.js extensions/becoder.oj-connect/out-test/test/pendingQuery.test.js extensions/becoder.oj-connect/out-test/test/sourceNaming.test.js` | V05a 后，exit 0，120 秒；原 locator／store 回归由 V03 接管 |
| V06 | `npm run typecheck-client` | exit 0，120 秒；不用 `npm run compile` |
| V07a | `node --test --test-name-pattern="bundles protected Simplified Chinese and keeps BeCoder UI bilingual\|pins bundled component licenses and toolchain provenance" build/lib/test/oiExtensionBoundary.test.ts` | exit 0，120 秒；必须实际匹配两项，包含新增 setup 许可断言，不启动 package verifier；表内反斜杠仅用于 Markdown 转义竖线 |
| V07b | `node --test --test-name-pattern="build and provenance are registered without external Companion reception" extensions/becoder.cph/out-test/test/package.test.js` | V04a 后，exit 0，且实际匹配；不运行 VSCE inventory |
| V08 | `npm run compile-oi-extensions` | exit 0，120 秒；所有实际生产消费者，含 CPH／Notebook |
| V09pre | `npm run gulp transpile-client-esbuild` | V06 后，exit 0，120 秒，更新 Electron 测试源码 |
| V09a | `.\scripts\test.bat --run src/vs/workbench/api/test/browser/mainThreadEditors.test.ts` | V09pre 后，exit 0，120 秒；真实 MainThreadTextEditor＋SnippetController2 |
| V09b | `.\scripts\test.bat --run src/vs/editor/contrib/snippet/test/browser/snippetController2.test.ts` 及 `.\scripts\test.bat --run src/vs/editor/contrib/snippet/test/browser/snippetVariables.test.ts` | 各单独记账，exit 0，120 秒；真实引擎既有语法／变量行为 |
| V10a | `.\scripts\test.bat --run src/vs/workbench/contrib/becoder/test/electron-browser/beCoderSettingsLocalization.test.ts` | exit 0，120 秒；真实设置显示模型及 JSON 编辑入口 |
| V10b | `.\scripts\test.bat --run src/vs/workbench/contrib/browserView/test/electron-browser/browserProblemFeature.test.ts` 及 `.\scripts\test.bat --run src/vs/workbench/contrib/browserView/test/electron-browser/browserProblemLayout.test.ts` | 各单独记账，exit 0，120 秒；浏览器预约、导航／取消与原布局回归 |
| V11 | `.\node_modules\.bin\eslint.cmd --max-warnings 0` 加冻结的现存普通 TS 文件参数；`git diff --check` 另记 | 两项分别 exit 0；包含新文件内容检查，排除删除路径、目录和仓库排除的 typings；未跟踪文件不能只靠 git diff |
| V12 | `powershell -NoProfile -ExecutionPolicy Bypass -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1 -RepositoryRoot C:/Users/Bc/Desktop/BeCoder/BeCoder_maintenance` | exit 0；另查本轮 Markdown 链接、空白和设计／实现／验证状态，结构脚本不证明语义 |
| V13 | `npm run gulp vscode-win32-x64-min` | 所有必需门及审阅通过后，exit 0，300 秒；staged 候选交付即停止 |

执行工具单次等待不超过 60 秒，120／300 秒为命令总时限；短轮询保持沟通。任何非零或超时保留原日志，按 orchestration／source／external 分类（授权运行测试另区分 runtime），标明未执行门及重跑影响。命令或输入有误先记编排失败、修订预检和冻结清单，再重跑，不能静默换入口。既有 out-test 删除文件可能仍在磁盘，不用通配符收进已失效测试，也不为避免它们而清理整个产物目录。

| 阶段 | 命令／输入／工作树 | 时限／退出码 | 失败类别／影响门 | 修复／必需重跑／证据 |
| --- | --- | --- | --- | --- |
| 规划交付 | P01 文档结构、P02 三份文档链接／空白与五项任务结构、P03 `git diff --check`；精确命令见本地 `planning-commands.json` | 三项 exit 0 | 无检查失败；P03 输出既有 CRLF 提示，不是零警告结论 | 三份文档九个本地链接有效；产品 V01–V13 尚未运行 |
| Native 实施 | 已冻结 commands.json；具体结果见下方执行记录及 validation-results.jsonl | 源码门已取得通过证据；文档门与构建另记 | 所有失败保留原日志并补充分层审计；超时或缺夹具不算通过 | 三项独立审阅发现和一项主代理自审发现已修复并复核 |

## 自审与执行交接

覆盖映射：设计第 1–3 节→任务 1／3／4；第 4 节→任务 2／4；第 5 节→任务 3／4；第 6 节→任务 2／4；第 7 节→任务 2／4／5。Review Focus 的五类均有对应回归。公共类型、store 的精确已有源码输入、lease 作用目录和两个入口返回 URI 在各任务一致；共同服务不反向依赖业务扩展。

已按批准的 Native 选择使用 executing-plans 顺序实施；保存阶段检查点无需自动提交。若发现批准设计与实际原生 API／路径保护不能同时满足，应报告具体冲突，不自行弱化约束或扩大成跨进程取消协议。

计划已获负责人批准并授权 Native 实施。源码已完成，独立审阅已放行；最终 staged 构建作为最后一道交付门，成功后立即停止，结果由本地验证台账及交付消息记录。负责人运行验收尚未执行。

规划核验记录（2026-12-03）：命令预检和 Node 检查脚本语法检查通过，命令随后冻结；文档结构、链接／空白和 diff 检查均 exit 0，计划按批准设计完成语义自审。精确命令和输出保存于本地 `.superpowers/sdd/2026-12-03-user-compiler-flags-and-native-source-template/planning-commands.json`、`planning-validation-results.jsonl`；未来产品实施使用不同的 commands.json／validation-results.jsonl，不覆盖本次规划证据。此前只读调查中对不存在的旧测试文件／路径进行搜索的失败属于调查路径发现，不记为已开始的产品验证。

## Native 实施记录（2026-12-03）

任务 1–4 已完成：IDE 统一个人编译设置与默认关闭的 JSON snippet；两入口共用源码定位、独占创建和原生初始化，仅新建 cpp；CPH 只为返回的源码发布样例。旧模板文件、变量替换、光标标记和默认新建语言均已移除，保留已有 C 源码和执行能力。实际编译保留用户参数顺序、重复项和空数组，gch 继续消费相同配置。

本轮当前源码证据如下。每次精确命令、输入、环境、退出码及原始日志在本地 `.superpowers/sdd/2026-12-03-user-compiler-flags-and-native-source-template/validation-results.jsonl`，失败分类与必需重跑的补充审计在同目录 `validation-audit.md`；不把早期失败、调试时强制退出或首批候选当最终通过。

| 检查 | 实际结果 |
| --- | --- |
| V01 设置登记与双语 | 8/8，通过 114 项设置语义检查 |
| V02a／V02b／V02c 编译与 Runner | TypeScript exit 0；78/78（真实 GCC、gch、Notebook helper，无 skip）；运行管理与省略提示 26/26 |
| V03a／V03b 共同源码 | TypeScript exit 0；27/27，无 skip，含非法 null、创建竞争、身份变化、原生失败保留源码 |
| V04a／V04b CPH | TypeScript exit 0；111/111，无 skip，含迟到取消、根／子目录占用与同 URI 关联 |
| V05a／V05b OJ Connect | TypeScript exit 0；186/186，无 skip，含看题分栏、源码保护与两入口命名 |
| V06／V08 生产编译 | client typecheck、OI 扩展编译均 exit 0 |
| V07a／V07b 来源许可 | 2/2、1/1，setup GPL 来源、NOTICE／SPDX 及 CPH 注册断言通过 |
| V09a／V09b 真实原生引擎 | MainThreadTextEditor 10 passing；snippet controller 42 passing、1 项原有 pending；变量 18 passing |
| V10a／V10b 设置模型与浏览器 | 4 passing；feature 53 passing；layout 37 passing |
| V11／V11-config 静态检查 | 49 个现存普通 TS 文件和 ESLint 配置分别 exit 0，零警告；删除路径和 typings 不作为 lint 输入 |
| V12／V12-content／V11-diff | 文档结构和内容检查 exit 0：80 个现存文件（含未跟踪文件）、17 份 JSON、10 份 Markdown、127 个本地链接；diff 检查发现并修正一处 EOF 空行，最终重跑结果见台账 |
| V13 staged 应用 | 最后执行，成功后立即停止；构建日志自动写入同一台账，交付消息报告结果 |

独立 reviewer 审阅累计 diff 与未跟踪内容，发现三项问题并逐项复核修复：已有源码看题须先准备分栏；浏览器／题面导入样例须保留源码焦点；子目录取得 metadata lease 后须重新检查外层请求。三项均有有效反例与通过回归。主代理额外发现显式 null 模板会静默回退默认 body，已改为仅缺值回退，并经 27/27 回归与同一 reviewer 复核。代码审阅当前无未决阻塞。

验证期间曾遇到测试接口迁移错误、fixture 依赖或参数错误、未处理的测试 barrier、GPL lint 例外和外部超时，均保留日志并按所属层修复、重跑。`V04b-1796280079089.log` 因 setup 测试夹具被生产编译自身的既有 clean 步骤移除而失败，原 runner 的 expected-red 标签不成立，补充归类为 orchestration；恢复所属测试编译后，`V04b-1796280264710.log` 才得到“取消后仍发布 prob”的有效反例，最终 111/111 通过。最终生产编译与测试按依赖顺序执行，未另外清理产物。

真实原生组件测试证明 snippet 语法、占位符、联动、choice、变量转换、Tab 与撤销行为；扩展回归证明新建资格、取消和 await 占用策略。二者不能合称完整 extension-host 端到端或真实 GUI 验收。剪贴板等待中 editor 模型移除时，现有原生引擎抛 TypeError；本轮不修改引擎，扩展保留源码、停止后续且不重插。autoSave 的实际落盘仍须负责人运行确认。

## 负责人运行验收清单（负责人已确认验收通过）

| 操作 | 验收行为 |
| --- | --- |
| C／C++ 默认参数、改为 `[]`、覆盖 DEBUG | Runner／CPH／Notebook 共用参数；空数组不补回，修改后 gch 按相同配置处理 |
| 模板关闭，分别获取题目／导入 CPH | 只新建空 cpp，五站与其他题源沿各自既有命名规则 |
| 模板开启，使用默认 body 与含编号／choice／变量的 body | 两入口同一 snippet，Tab、联动、撤销成立；已有 C 或未保存稿不改写；样例关联共同返回源码 |
| `files.autoSave` 关闭／开启 | 应用不主动 save，实际落盘跟随编辑器配置；模板编辑资格不因保存或关闭重开恢复 |
| 中文／英文设置与左右两种布局 | IDE 管理编译／模板；Runner 只含默认关闭的省略成功提示；获取题目／导入 CPH 中文名称与最终源码焦点正确 |
| snippet 等待中取消、关闭题面、重试 | 已创建源码保留，无迟到样例发布、无重放，原生结束释放后可立即再试；失败重试不再次套模板 |

候选输出目录由现有 Gulp 目标确定为 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64`。本轮不启动产品或执行负责人 GUI 验收，不做包验证、Setup、安装、提交、推送或发布。

归档补记（2026-12-03）：负责人已确认本轮实施及后续 CPH 显示调整验收通过，并明确授权本地提交和推送到 `origin/BeCoder_Perf`。上文的执行边界记录实施交付时点；本次只按新增授权归档，不追加源码修改、构建或发布流程。
