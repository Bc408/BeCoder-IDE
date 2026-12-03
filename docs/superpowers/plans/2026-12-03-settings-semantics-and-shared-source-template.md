# A 专项首批：设置归属、共享源码模板与导入命名 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 使个人设置的页面与实际作用域一致，为两类导入复用源码模板，固定 CPH 默认命名，并允许 Runner 省略三种成功提示。

**Architecture:** setup 注册共享设置，Runner 保有编译 API；CPH 提供唯一模板实现，通过既有扩展 API 供 OJ Connect 使用。OJ Connect 保有五站目录和文件名权威；两个存储模块各自守住独占创建和路径身份，不抽象新文件系统框架。按任务 1→2→3→4→5 推进，每项先作有意义的回归，再实现和定向验证。

**Tech Stack:** 现有 TypeScript、VS Code extension API、Node fs／node:test、Mocha／Electron、esbuild／Gulp、双语 package NLS；不增加依赖。

**Spec:** [已批准设计](../specs/2026-12-03-settings-semantics-and-shared-source-template-design.md)。日期：2026-12-03。状态：Native 实施已完成，验证结果按执行台账记录；后续补充已实施，负责人已确认验收通过。

## Global Constraints

- 起点 `BeCoder_Perf@25485e5d0928272a57c24f8bfdb62eb3d7e7d89a`，产品 `2.3.0`；计划编写时只有本批设计文档未跟踪。实施前重查状态，保护现有改动，不自动备份提交。
- 本批只实现设计 §3–6；其余旧配置迁移、弃用编译参数清理、全面 review、稳定性专项、中英文截图与 README 扩充另行推进。
- 四个 `becoder.runner.*` 编译键和两个 `becoder.cph.general.*` 模板键保留；不新增旧键别名、启动迁移或用户配置改写。删除的五个命名键停止注册和读取。
- 共享编译、共享模板、OJ 站点目录、CPH 运行时限与 Runner 提示开关均为 `application`；运行读取只取用户值／默认值，不取工作区、文件夹或语言覆盖。
- 默认 C／C++ 标准 `c17`／`c++20`，额外参数 `[]`；固定 `-O2`、`-Wall`、`-DDEBUG` 仍由编译策略加入。Runner、CPH、Notebook 共用现有编译 API；不改 clangd／GCC diagnostics／官网交题语言。
- Get Problem 与五站 Import to CPH 仍新建 `.cpp`；普通 CPH 保留 `none/c/cpp`，`none` 只询问语言。Get 不初始化 CPH 样例；精确补样例命令不读模板。
- 相对模板路径以选中的工作区根目录解析；未配置为空，文件缺失提示后为空；非文件、超过 `8 * 1024 * 1024` 字节或读取失败则失败，不统一降级为空。
- 模板只初始化本次实际创建的源码；已有文件、未保存编辑、创建竞争的另一方不被覆写或删除。首次变量替换、日期时间和首次光标标记保留；未提供的变量不伪造。
- 五站命名由 OJ Connect 决定；其他 CPH 题源固定 Unicode 分词 `[\p{L}]+|[0-9]+`，题名按旧 `includeProblemIndex=false` 的 `sections.slice(1).join()` 行为处理。已有源码和元数据不批量改写。
- 保留信任、选根、路径身份、关联校验、占用、导航取消、资源释放和执行事实；不增加队列、重放或自动重试，不改变 Notebook／Beacon 权限或预置写入 API。
- 保留 CPH 来源与 GPL 声明；移入 setup 的仅为设置注册及新写文案。英文和简体中文同步；不修改生成文件、依赖、外部环境或随包工具链。
- 源码检查、stage 构建与负责人运行验收分开记录。此计划不授权 Git、Setup、包验证、发布或代理运行产品。

## Review Focus

1. 工作区／语言覆盖及运行中修改设置：用户值保持权威，Runner 本次请求保持同一快照；任务 1、4 的配置与请求回归负责。
2. 已有脏文档、Windows 大小写复用与 `EEXIST`：模板读取次数为零，不新建副本、不改字节／身份；任务 2、3 的存储与编辑器回归负责。
3. 模板缺失与真正读取错误：仅缺失回退为空；失败不发布 CPH 元数据，不删除被替换的文件；任务 2、3 的错误与身份回归负责。
4. 模板路径在比赛子目录、字段缺省及含多个 ` - ` 的题名：根路径正确，未知变量原样，题名只规范化一次；任务 2、3 的渲染与命名回归负责。
5. 在打开／布局／编辑等待期间导航或取消，以及 Runner 失败后重跑：旧操作不继续编辑或抢焦点，清理和再次运行正常；任务 2–4 的生命周期回归负责。

---

## 文件和接口边界

仅新增三个有明确所有者的源码／测试文件：CPH 的 `src/sourceTemplate.ts`、CPH 的 `test/sourceTemplate.test.ts`、内部声明 `src/typings/becoder-source-template.d.ts`。其余复用现有模块和测试。新增前读取同目录至少两份文件，保持许可证、导入、命名和测试习惯。

内部声明定义 `declare module 'becoder-source-template'`，仅作为扩展宿主内的类型，不注册命令或公共 VS Code API：

```ts
export interface TemplateProblem {
	readonly name: string;
	readonly group?: string;
	readonly url?: string;
	readonly timeLimit?: number;
	readonly memoryLimit?: number;
	readonly interactive?: boolean;
	readonly tests?: readonly { readonly input: string; readonly output: string }[];
	readonly batch?: { readonly id: string; readonly size: number };
	readonly input?: { readonly type: 'stdin' };
	readonly output?: { readonly type: 'stdout' };
	readonly testType?: 'single';
	readonly local?: boolean;
}
export interface SourceTemplate {
	render(problem: TemplateProblem & { readonly srcPath: string }): string;
}
export interface SourceTemplateApi {
	create(root: string): SourceTemplate;
	positionCursor(editor: import('vscode').TextEditor, sourceCreated: boolean, assertCurrent: () => void): Promise<void>;
}
```

`create(root)` 固定一次用户模板设置，但不打开模板文件；同步 `render` 才读取模板，接收最终绝对 `srcPath` 和原始题名，在内部应用一次固定题名规则。CPH 传入最终 stored 字段并将 `name` 恢复为原始输入名，保留已有样例 ID 等替换字段；OJ 从已取得的题面资料映射，不调用带默认限额的 `sampleProblem` 来填充模板。

## Task 1：设置注册、用户作用域和实际读取一致

**Files:** 修改 `extensions/{becoder.setup,becoder.cph,becoder.oj-connect,danielpinto8zz6.c-cpp-compile-run}/package.json` 及各自 `package.nls.json`／`package.nls.zh-cn.json`；修改 Runner `src/compiler.ts`、CPH `src/judgeView.ts`、OJ `src/extension.ts`，以及核心 `src/vs/workbench/contrib/browserView/electron-browser/features/browserProblemFeature.ts` 中的站点目录快照。测试复用 `build/lib/test/settingsLocalization.test.ts`、`src/vs/workbench/contrib/becoder/test/electron-browser/beCoderSettingsLocalization.test.ts`、`src/vs/workbench/contrib/browserView/test/electron-browser/browserProblemFeature.test.ts`、Runner `test/compilerApi.test.ts`、CPH `test/extension.test.ts`、OJ `test/settings.test.ts`。

**Interfaces:** 四个编译键、两个模板键及现有编译 API 签名不变。扩展读取采用 `configuration.inspect<T>(key)?.globalValue ?? ...defaultValue ?? fallback`；核心采用 `configurationService.inspect<T>(key).userValue ?? ...defaultValue`。CPH 的其他 resource 设置仍用原配置对象读取。

- [x] **1.1 先补边界回归。** 在实际清单测试断言：setup 独占四编译键＋两模板键；Runner 分类为 `Runner` 且仅有 `becoder.runner.omitSuccessStatus`，`type=boolean/default=false/scope=application`；目录、超时、六项共享设置为 application；五命名键全无；setup 不再覆盖 cFlags/cppFlags 默认值。配置 mock 分别提供冲突的 global／workspace／folder／language 值，断言编译参数及 CPH 超时取 global，无 global 时取默认，禁止偷偷改动其他 resource 设置。

  核心 fixture 在现有 `captures import settings before the first asynchronous preparation` 回归中分开 `inspect.userValue` 与 `getValue` 的目录，并覆盖 Get／CPH；新增断言示例为 `assert.strictEqual(captured.directories.atcoder, 'personal-atcoder')`，同时断言首次异步准备后修改 user 值不改已捕获快照。Runner 清单断言为 `assert.deepStrictEqual(Object.keys(runnerProperties), ['becoder.runner.omitSuccessStatus'])`。
- [x] **1.2 按真实清单校准本地化断言。** 当前 13 扩展共 **119** 项（核心模型回归仍写 118，为既存漂移）。本批删除五项、增加一项后共 **115**：CPH `10`、setup `10`、Runner `1`、OJ `15`，其余不变。先运行 V01，记录新边界的预期失败；不得把原有 118 漂移记作本批产品回归。
- [x] **1.3 移动注册和文案。** setup 接收六设置及对应 title／description／enum labels，移除重复 flags 默认值；Runner 分类只改设置页标题，加入新开关。模板说明明确两入口、选根相对路径与仅初始化新源码；额外编译参数说明固定编译策略。移除 CPH 五命名项与无消费者 NLS。英文开关标题 `Omit Success Status Messages`，中文 `省略成功状态提示`；关闭为默认。
- [x] **1.4 对齐实际读取。** 编译设置在所有支持分支均遵守用户读取；CPH 超时用个人值且默认 `3000`，其余偏好保留资源语义；OJ 扩展和 browser bridge 两处目录快照均排除工作区／语言覆盖。沿现有快照／验证路径传递，不增第二份目录设置来源。必要的 mock 增补 `inspect`，不以 mock 的 `get` 合并掩盖覆盖问题。
- [x] **1.5 验证。** 运行 V01；运行 V02、V03、V04 的编译后，执行各模块对应定向用例。核心显示模型和实际目录快照断言在 V09→V10a／V10b 验证中英文分类、115 项标题、scope 和用户值，不用静态 JSON 断言代替配置读取测试。模板和 Runner 新行为分别留给任务 2、4 完成。

## Task 2：CPH 固定命名、共享模板与安全的新源码初始化

**Files:** 新增上述内部声明、`extensions/becoder.cph/src/sourceTemplate.ts`、`test/sourceTemplate.test.ts`；修改 CPH `src/{importPreferences,importController,problemStore,extension}.ts`、`tsconfig.json`、`tsconfig.test.json`；测试 `test/{importPreferences,importController,problemStore,extension}.test.ts`，按实际新增运行提示同步 `l10n/bundle.l10n.zh-cn.json`。

**Interfaces:** `SourcePreferences.stem` 改为可选；`problemDisplayName(problem: Pick<TemplateProblem, 'name'>): string` 和 `problemFileStem(problem: Pick<TemplateProblem, 'name'>): string` 不再接收配置。`ImportHost.sourcePreferences(problem: ImportedProblem, folder: string, options?: { language?: 'cpp'; explicitTarget?: boolean }): Promise<SourcePreferences | undefined>` 通过 `explicitTarget` 跳过 stem 计算。`fillTemplate(contents: string, problem: TemplateProblem & { srcPath?: string }, now?: Date): string` 保留既有替换编码与首次匹配，只跳过缺省 `undefined` 字段。`createSourceTemplateApi(): SourceTemplateApi` 在新模块实现，CPH activate 返回对象新增 `sourceTemplates: SourceTemplateApi`，已有 API 保留。

- [x] **2.1 命名回归先行。** `importPreferences.test.ts` 断言 `A - Theatre Square → Theatre Square/Theatre_Square`，`A - B - C → B,C/B_C`，中文和数字正常分词；短站点开关和自定义正则不再参与。`importController.test.ts` 断言显式 OJ target 使用 `2121_h.cpp`／`abc311_a.cpp`／`p1001.cpp` 且不计算 CPH stem；普通导入仍使用 c/cpp 后缀，`none` 取消不创建文件。
- [x] **2.2 模板回归先行。** 新测试断言绝对／根相对路径、恰好 8 MiB 可读而超过限制失败、未配置为空、缺失只提示一次并为空、目录及读取异常失败；首次 `$name$`／`$srcPath$`／日期时间替换，第二次及未知变量不变；缺省字段不报错也不伪造。`create` 不读模板；`none` 选择 C 后仍可渲染。按 V02 编译并定向运行，观察这些新增行为的预期失败。

  `first substitutions preserve unknown and repeated variables` 的关键断言：`assert.strictEqual(fillTemplate('$name$ $name$ $date$ $unknown$', { name: 'Theatre Square' }, new Date(2026, 11, 3)), 'Theatre Square $name$ 2026-12-03 $unknown$')`；题名规范化在 renderer 层另测，不能将该纯替换断言当作其证明。
- [x] **2.3 实现固定规则及唯一模板入口。** 移除 URL 短名与动态正则分支，保留安全文件名处理。新模块负责用户设置快照、现有 UTF-8／8 MiB 规则、缺失提示、一次题名规范化和变量替换；相对路径只认 `create(root)` 的 root。CPH sourcePreferences 选择语言、确定固定显示名，并返回调用共享 renderer 的惰性 initialize；显式目标不产生 stem，ProblemStore 也只在没有 target 时计算 stem。更新两份 tsconfig 的声明输入。
- [x] **2.4 在存储回归中钉住独占创建。** 现有文件、同名创建竞争和精确补样例时，`initialize` 调用数必须为 `0`；新文件为 `1`，收到最终路径与样例 ID。渲染异常不发布元数据；若文件身份／祖先被测试 hook 替换，原文件和替换文件都不得被盲删。先观察失败，再调整 `ProblemStore.importProblem` 的新建分支：成功 `wx` 后才调用同步 initializer，经路径和 descriptor 身份核对后写入；仅失败于本次新建、仍可证明归属的文件允许回收，身份有变则报错并保留。现有替换元数据及 lease 流程不重写。
- [x] **2.5 提取共享光标处理并测试。** `positionCursor` 仅在 sourceCreated、同一仍打开的干净文档、current 有效时移除第一个 `$CURSOR_PLACEHOLDER`；独立于变量开关。入口首次取得文档时固定是否允许初始化及 version，跨布局等待后仍须相同文档且版本未变；期间编辑后保存、初始脏稿仅保存均不得重新获得资格。保留编辑后的 dirty 状态，不额外保存；`editor.edit` 返回 false 时不移动光标。通过现有 beforeOpen／beforeReveal／beforeEdit／beforeLayout hooks 覆盖取消、文档变脏／关闭和编辑失败，检查不继续定位或改变布局。CPH showProblem 保持原 viewColumn／preserveFocus，改调共享函数。
- [x] **2.6 验证。** V02 编译及 CPH 定向测试通过；重新检查旧命名键只在明确断言“不注册／不读取”的测试或历史文档中出现，生产代码无残留消费者。API 不导入 setup 实现，不改来源许可证。此任务完成后 CPH 可独立使用共享能力，OJ 尚未接线。

## Task 3：OJ Connect 两处创建路径接入模板并传播创建事实

**Files:** 修改 `extensions/becoder.oj-connect/src/{sourceStore,importController,cphHost,extension}.ts`、`src/views/problemPanel.ts`、`tsconfig.json`、`tsconfig.test.json`；测试复用 `test/{sourceStore,sourceLocator,importController,contestNaming,problemPanelLifecycle,views}.test.ts`。共享契约使用任务 2 的声明。

**Interfaces:**

```ts
// sourceStore.ts：保持前五参数和返回字段，最后增加同步惰性初始化。
openOrCreate(root: string, directory: string, fileName: string, signal: AbortSignal,
	subdirectory?: string, initialize?: (sourcePath: string) => string): Promise<{ sourcePath: string; created: boolean }>;
// importController.ts
export interface PreparedSource { readonly sourceUri: string; readonly sourceCreated: boolean }
// prepareSource 保留前五参数含义，返回 Promise<PreparedSource>。
// ImportHost 新增可选 createSourceTemplate(root: string): Promise<SourceTemplate>；
// open 的第五参数新增 sourceCreated: boolean，原四参数含义不变。
// cphHost.ts
templateProblem(document: ProblemDocument): TemplateProblem;
```

`ProblemPanel.open` 在末尾增加可选 `onSourceReady(layout: SourceLayout | undefined, isCurrent: () => boolean): Promise<void>` 参数，现有调用不变；回调在布局完成、current 有效时调用，之后再次核验，再 reveal 题面。`ProblemActions.resolveSource` 返回 `{ document: vscode.TextDocument; sourceCreated: boolean }`；`importCph` 直接接收此 TextDocument，并增加 `sourceCreated: boolean, isCurrent: () => boolean` 参数，避免重新打开文档刷新初始化基线。题面操作以显式 open 的 revision 判断有效性；正常语言列表和译文更新不取消同一题面的操作。submit 仍以 `create=false` 取已有 document，不新增源码。

- [x] **3.1 创建与复用回归先行。** `sourceStore.test.ts` 断言仅 wx 成功的新文件调用 initializer，回调收到最终路径；既存 C/C++、Windows 大小写命中、beforeCreate 注入的竞争文件不读模板、不截断、身份和字节不变。模板抛错时检查失败且没有本次拥有的空源码；若父目录或源码被替换，替换文件不删除。V03 编译后定向运行，先记录预期失败。

  `racing source skips template initialization` 沿用 beforeCreate hook 写入 `racing user file`，然后断言 `assert.strictEqual(result.created, false)`、`assert.strictEqual(templateReads, 0)` 和 `assert.strictEqual(fs.readFileSync(result.sourcePath, 'utf8'), 'racing user file')`；不能只断言返回 created。
- [x] **3.2 最小修改 SourceStore 新建事务。** wx 成功后固定 descriptor 身份，在现有祖先／canonical／普通文件检查内调用同步 initializer 并用该 descriptor 写入；回调后、写入前后继续核对。错误路径遵守任务 2 的归属回收规则，先关闭 Windows descriptor，再核验并仅删除仍属本次的文件；无法证明归属则保留并报告失败。EEXIST 分支只复用，不调用 initializer。不新增临时文件发布框架，不改变站点／比赛建目录策略。
- [x] **3.3 传递模板与创建事实。** 两份 tsconfig 加入共享声明，扩展的 `CphApi` 增加 `sourceTemplates`。`ImportHost.createSourceTemplate` 只取当前 CPH API 的 `create(root)`；prepareSource 仅在 locator 未找到源码时获取 renderer，并把 `render` 作为 SourceStore initializer，不在获取时读文件。返回 `{ sourceUri, sourceCreated }`，更新全部调用者，不把“文件存在”当“本次创建”。保持短 lease 的获取与释放位置、association 校验和取消检查。
- [x] **3.4 只映射已知模板字段。** `templateProblem` 复用 cphSamples 已有题名／URL／样例／限额解析，输出兼容模板字段；缺失 time／memory／batch 等字段不调用默认值补全。`cphSamples` 的精确补样例默认限额及接口不变。CPH renderer 统一处理原始题名，断言多个分隔符不重复裁切；不额外读网站或创建 `.cph` 元数据。
- [x] **3.5 接入两个 UI 路径并补回归。** Get import 将 sourceCreated 传给 open，在 `ProblemPanel.open` 的源编辑器就绪回调中按规范化 URI 和 layout.sourceColumn 找到对应 visibleTextEditor，调用共享 positionCursor；不再次 showTextDocument，不移动阅读区焦点。题面 Import to CPH 的 resolveSource(create=true) 返回同一创建事实，补样例和既有 prepareLayout 后同样处理光标；create=false 的 submit 只传回已有文档。共享回调需核验 signal／workspace／panel current，找不到原编辑器即不编辑，禁止操作 activeTextEditor 充当替代。
- [x] **3.6 完整入口回归。** `importController.test.ts` 覆盖有效模板、无模板、缺失回退和真实错误；Get 只创建源码、不自动导样例；定位到现有脏文档时 renderer 读取数为零。`problemPanelLifecycle.test.ts`／`views.test.ts` 覆盖新建 Get 和按钮补建、光标首次标记、变量开关关闭、编辑失败、布局等待时关闭题面／取消、不改左右排列与焦点；断言旧面板不被重新创建。复跑 V03 的选定套件与 V02，验证跨入口租约、五站命名、比赛目录、复用与取消既有回归。

## Task 4：Runner 按请求省略三种成功提示

**Files:** 修改 `extensions/danielpinto8zz6.c-cpp-compile-run/src/compile-run-manager.ts`；若需复用用户设置读取，仅在现有 `src/compiler.ts` 导出 `runnerOmitSuccessStatus(): boolean`。测试复用 `test/{compileRunManager,bcTerminal,runnerPresentation,runnerLifecycle}.test.ts`；注册和双语说明由任务 1 提供。

**Interfaces:** `ActiveRequest` 增加 `readonly omitSuccessStatus: boolean`，`beginRequest` 成功受理时读取一次。RunnerSettings 与共享编译／CPH／Notebook API 不增加该显示字段；不在 compilation result 或执行事实里编码显示偏好。

- [x] **4.1 输出与快照回归先行。** Run、Run With Input 分别参数化测试：默认 false 仍写三种 success；true 三种均不写；编译前、运行中或清理前更改设置不影响当前请求，下一次才生效；workspace／语言覆盖不能开启。测试程序自身输出与状态文字相同的字符串，断言内容仍完整，证明不依赖文本过滤。V04 编译及定向运行先观察新增断言失败。

  `omit success status preserves program output` 在现有状态／进程输出两个 mock 通道分别断言 `assert.deepStrictEqual(successStatuses, [])`、`assert.strictEqual(programOutput, '===== Run Complete =====\r\n')`；默认关闭时状态数组按原流程包含三条，错误通道内容不随开关变化。
- [x] **4.2 限制改动在实际输出点。** `beforeProgramStart`、`run-complete`、`finishRequest` 中 `Executable Program Removed` 的 writeStatus 用 request 快照控制。仍执行最终化、清理、trace／evidence、输入模式、行边界和提示符；终端名称、profile／command ID 不变。
- [x] **4.3 失败与重跑回归。** 开关 true 时编译诊断、运行错误、清理失败、stdout／stderr 继续展示；Run With Input 交互和提示符保持正确。成功、编译失败、运行错误、取消后各再启动一次，检查 lifecycle／runtime permit／evidence 正常释放且无队列或重放。复用现有 mocks，不为本批启动真实用户终端。
- [x] **4.4 验证。** V04 全部定向测试通过；V02 的 CPH 执行边界及 Runner compilerApi／notebookProcess 回归保持通过，确认显示开关没有成为共享执行语义。

## Task 5：说明、最终验证、审阅和候选交付

**Files:** 按实际变化更新 `extensions/becoder.oj-connect/README.md` 的两种语言、`extensions/danielpinto8zz6.c-cpp-compile-run/docs/COMPILER_SETUP.md`；只有根 README 已有句子因此失实时，才等义修正 `README.md`／`README.en.md`。更新本计划执行记录及设计状态，保留未验收事实。

**Interfaces:** 不新增产品接口。交付物为最终源码检查台账和本次 staged Windows 候选；stage 位置以 Gulp 实际输出为准，不以旧目录存在证明本次构建完成。

- [x] **5.1 对齐当前说明。** 描述 IDE 设置归属、用户作用域、共享模板和根相对路径、新源码保护、缺失回退、普通 CPH 语言规则、Runner 开关默认关闭；不宣称已移除所有旧版兼容，不提前加入截图专项或发布说明。
- [x] **5.2 冻结最终验证清单。** 根据真实改动重新检查下表的 entry／依赖／普通文件输入，包括新文件；存在活动 watch 时读取其状态，否则运行所属编译。填写每条命令的退出码、时限、失败类别与重跑依赖，失败后先处理最小拥有者检查。临时红测试与最终通过分开，不拿修改前结果证明修改后源码。
- [x] **5.3 完成源码矩阵。** 按 V01–V12 的依赖执行：最终用户设置与编译 API、模板／存储／UI、Runner 生命周期、真实设置显示模型、定向清单／许可证边界、client typecheck 与 OI production 编译、改动 TS 的 strict lint 和 diff。不增 CSS 时不跑 stylelint；只有核心依赖关系变化才增加仓库 valid-layers-check，命令入口须先确认。
- [x] **5.4 作最终只读审阅并修复明确问题。** 检查设计逐项覆盖、双语和默认值、GPL 来源、fs 归属／取消／清理、已有功能和测试可信度；独立审阅方式随负责人选择的 Native／Subagent-driven 执行方式确定。修复后重跑受影响检查；最终源码证据必须对应同一工作树。无新改动／失败／未决风险时不无故扩大测试。
- [x] **5.5 运行一次 V13 stage 构建。** 仅在必需源码门通过后运行；失败按协议记录并在范围内修复，重跑受影响源码门再重试。成功后交付候选及精确结果，停止后续构建动作；不自动验证包、造 Setup、启动产品、commit 或 push。
- [x] **5.6 交付负责人运行验收表。** 中英文设置页确认 Runner 只一项、IDE 六项；用户值与工作区冲突时用户值有效；Get／五站 Import／普通 CPH 验证有效／缺失模板、路径、变量与光标、已有脏源码；Run／Run With Input 验证开关两态和错误仍显示；CPH／Notebook 编译参数一致。此项先交付清单，负责人实际确认后才能记录“运行验收通过”；未确认则明确待验收。

## 验证命令、预检与台账

以下命令均从仓库根运行。计划编写时已确认 npm scripts、tsc6／eslint／Gulp shims、四个相关现有 tsconfig、Electron runner 和 `.build/electron/BeCoder.exe` 存在；尚未运行这些产品命令。新增源码／测试及改动后的生成测试必须在实施时再预检。记录命令来源不等于验证通过。

| ID | 固定命令／输入 | 通过标准及顺序 |
| --- | --- | --- |
| V01 | `node --test build/lib/test/settingsLocalization.test.ts` | 115 项实际清单、归属／scope／默认值及双语解析断言通过；确认 Beacon 的现有 esbuild 依赖可解析。任务 1 可先运行有预期失败的新增断言。 |
| V02a | `.\node_modules\.bin\tsc6.cmd -p extensions/becoder.cph/tsconfig.test.json` | exit 0，120 秒；写自身 out-test，不手动清理。 |
| V02b | `node --test extensions/becoder.cph/out-test/test/importPreferences.test.js extensions/becoder.cph/out-test/test/sourceTemplate.test.js extensions/becoder.cph/out-test/test/problemStore.test.js extensions/becoder.cph/out-test/test/importController.test.js extensions/becoder.cph/out-test/test/extension.test.js extensions/becoder.cph/out-test/test/browserImport.test.js extensions/becoder.cph/out-test/test/workspaceLease.test.js extensions/becoder.cph/out-test/test/executionBoundaries.test.js` | V02a 对应当前源码；exit 0，120 秒。新增文件尚未存在前不传给 runner。 |
| V03a | `.\node_modules\.bin\tsc6.cmd -p extensions/becoder.oj-connect/tsconfig.test.json` | exit 0，120 秒。 |
| V03b | `node --test extensions/becoder.oj-connect/out-test/test/settings.test.js extensions/becoder.oj-connect/out-test/test/sourceStore.test.js extensions/becoder.oj-connect/out-test/test/sourceLocator.test.js extensions/becoder.oj-connect/out-test/test/importController.test.js extensions/becoder.oj-connect/out-test/test/contestNaming.test.js extensions/becoder.oj-connect/out-test/test/problemPanelLifecycle.test.js extensions/becoder.oj-connect/out-test/test/views.test.js` | V03a 对应当前源码；exit 0，120 秒；fixture 不访问真站。 |
| V04a | `.\node_modules\.bin\tsc6.cmd -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.test.json` | exit 0，120 秒；rootDir 为仓库根。 |
| V04b | `node --test extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/compilerApi.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/compileRunManager.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/bcTerminal.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerPresentation.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerLifecycle.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/notebookProcess.test.js` | V04a 对应当前源码；exit 0，120 秒；测试宿主／子进程回归不等于真实产品 GUI 验收。 |
| V05 | `npm run typecheck-client` | exit 0，120 秒；核心和内部声明。 |
| V06 | `npm run compile-oi-extensions` | exit 0，120 秒；实际 production 跨扩展编译，含 CPH 和 Notebook 消费者；不替换为根 `npm run compile`。 |
| V07 | `node --test --test-name-pattern="bundles protected Simplified Chinese and keeps BeCoder UI bilingual|pins bundled component licenses and toolchain provenance" build/lib/test/oiExtensionBoundary.test.ts` | exit 0；只读清单／许可证源边界，不调用 package verifier。 |
| V08 | `node --test --test-name-pattern="build and provenance are registered without external Companion reception" extensions/becoder.cph/out-test/test/package.test.js` | V02a 后，exit 0；不运行 VSCE inventory，不宣称 package 验证。 |
| V09 | `npm run gulp transpile-client-esbuild` | V05 通过后，exit 0，120 秒；仓库定义的增量 out 生成入口，保证 Electron 测试源码新鲜。 |
| V10a | `.\scripts\test.bat --run src/vs/workbench/contrib/becoder/test/electron-browser/beCoderSettingsLocalization.test.ts` | V09 后，exit 0，120 秒；en→zh-cn→en 的真实模型标题／分类／scope／默认值断言。仅组件宿主，不启动日常用户实例。 |
| V10b | `.\scripts\test.bat --run src/vs/workbench/contrib/browserView/test/electron-browser/browserProblemFeature.test.ts` | V09 后，exit 0，120 秒；Get／CPH 目录用户值快照、首次异步准备及现有导航／取消回归。 |
| V11 | `.\node_modules\.bin\eslint.cmd --max-warnings 0 <改动且存在的普通 TS 文件逐项参数>`，随后 `git diff --check` | 实施预检时冻结明确文件数组，排除删除路径／目录，不把文件列表交给不接收它的 `npm run eslint`。两项分别记录 exit 0；新增未跟踪文件需另查内容，不能只靠 git diff。 |
| V12 | `& ./.agents/skills/develop-becoder/scripts/validate-project-docs.ps1 -RepositoryRoot 'C:/Users/Bc/Desktop/BeCoder/BeCoder_maintenance'` | exit 0，并单独人工审查链接／事实／状态；脚本只验结构。 |
| V13 | `npm run gulp vscode-win32-x64-min` | V05、V06 和其余必需门对应最终源码且通过后；exit 0，300 秒。只构建 staged Windows 应用；GUI／Setup 未验收。 |

执行工具的单次等待不超过 60 秒；120／300 秒为外部命令总时限，短轮询保持进度沟通。非零退出或外部超时均记失败，区分 orchestration／source／test／build；不得默默换命令。若源码修复，重新运行失效的最小门，最后冻结证据对应的工作树；无需无条件重复已有效的检查。

| 执行阶段 | 精确命令与输入／工作树 | 开始／结束、总时限、退出码 | 失败类别与影响的后续门 | 修复／必需重跑及最终证据 |
| --- | --- | --- | --- | --- |
| 源码矩阵 | 下述 Native 执行记录及 `.superpowers/sdd/2026-12-03-settings-semantics-and-shared-source-template/commands.json` 固定每条命令与输入 | 各轮起止时间、时限、退出码见同目录 `validation-results.jsonl` | 初次筛选参数拆分、声明 lint 规则错误使用属于 orchestration；原日志保留 | 修正后的 V07／V08 确认运行到指定测试，V11 按仓库声明文件排除规则运行；声明另由四个编译门验证 |

## 审阅与执行入口

计划已按批准设计逐项自审：设置／模板／命名／提示／保护范围均有拥有者；五个 Review Focus 对应具体回归；任务间共享类型、创建事实和回调签名保持一致。预计接口耦合集中于任务 2→3，推荐 **Native**：同一代理顺序接线，最后安排一次独立只读审阅。也可选择 **Subagent-driven**：逐任务由新代理实施和复核；不得并行写共享文件。

负责人已批准并选择 Native：在本分支原 checkout 顺序实施，最后独立只读审阅。实现不自动 commit／push；计划批准不等同于运行验收。

## Native 执行记录（2026-12-03）

任务 1–4 已实施：设置页面归属、个人设置读取、固定命名、CPH 唯一模板实现及 OJ 两个入口、创建归属保护和 Runner 请求快照。三个新增源码／测试／声明文件已按相邻文件核对 GPL 来源。用户设置键保留，不新增旧版迁移；Notebook 继续使用原编译 API。

最终命令在预检后冻结，V03b 增加本次修改的 `pendingQuery.test.js`。V11 明确列出 28 个现存普通 TS 文件；新增声明遵守仓库 `.eslint-ignore` 的 typings 排除，以 CPH／OJ／Runner／client 编译和人工契约审查验证。最初强制声明 lint 命中了不适用的上游 Microsoft 头规则，没有为迎合规则改动 GPL。命令包装的初次引号错误已修正，V07／V08 的空匹配或失败不计通过。

| 源码检查 | 当前结果 |
| --- | --- |
| V01 实际设置清单与双语 | 8／8，115 项 |
| V02 CPH 编译与定向回归 | 编译 exit 0，116／116 |
| V03 OJ 编译与定向回归 | 编译 exit 0，180／180 |
| V04 Runner 编译与回归 | 编译 exit 0，84／84；含 Notebook 实际 GCC 子进程测试，不代表产品 GUI 验收 |
| V05 client typecheck | exit 0 |
| V06 OI production 编译 | exit 0，包含 CPH／Notebook |
| V07 清单／许可证及 V08 CPH 来源边界 | 2／2 与 1／1，确认实际匹配 |
| V09 增量转译 | exit 0 |
| V10 Electron 组件宿主 | 设置显示模型 4／4；browser bridge 53／53；宿主有缓存诊断但 exit 0，无运行断言失败 |
| V11 strict lint | 28 TS 文件，零错误、零警告；最终 diff 结果见命令台账 |
| V12 文档结构与语义 | 语义人工核对完成；最终结构检查结果见 V12 命令台账 |
| 独立只读审阅 | 两项 Important 修复并复核，未解决 Critical／Important／Minor 均为 0；主代理最终只读审查完成 |
| V13 staged Windows 构建 | `npm run gulp vscode-win32-x64-min` exit 0；2026-12-03 11:00:59–11:03:52（Asia/Shanghai），173 秒内完成，未超出 300 秒时限；日志 `V13-2026-12-03T03-00-59-832Z.log` |

模板缺失／未配置／真实读取错误分别由共享 renderer 回归和 OJ 空／错误集成回归覆盖；两个实际 OJ 入口的创建事实、列位置与复用行为由 extension fixture 回归覆盖，真实编辑行为由 CPH 共享光标回归验证。读取布局等待、关闭／刷新及编辑前变脏等异常已有回归；不把 mock 组件结果描述为负责人视觉接受。

独立审阅提出两处异步边界问题，已分别补回归复现并修正：后台语言列表替换题面对象不得取消当前 Import／Submit；新源码在布局等待期间被编辑后保存，或最初已脏而期间保存，不得继续初始化光标。题面操作现在按显式打开的 revision 失效，三个入口固定首次文档资格／版本，题面按钮直接沿用已定位文档。修复后重跑 CPH 116 项、OJ 180 项及 strict lint 均通过，最新 OI production 编译 exit 0，独立审阅已核对实际代码与对应日志并放行候选构建。接口接线中的一次 TS2345／TS2367 编译失败已修正消费者后复跑 exit 0，未将中间失败输出作为通过依据。

负责人运行验收清单（待负责人执行）：

- 中英文设置页：Runner 仅一项且默认关闭，IDE 展示四项编译及两项模板设置；目录、模板、CPH 超时不受工作区覆盖。
- Get、五站浏览器 Import to CPH、题面补建及普通 CPH：有效／缺失模板、根相对路径、变量开关与首个光标标记；已有源码和未保存稿保留，普通 CPH 仍可选 C／C++。
- Run／Run With Input：开关两态、运行中修改下次生效、程序输出及错误仍显示、取消或失败后可立即重跑。
- Runner／CPH／Notebook：共享 C17／C++20 和额外参数，无独立编译配置漂移。

完整失败和重跑过程保留在本地执行台账，候选构建与负责人验收结果分别记录。本次候选为 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64/BeCoder.exe`，V13 已成功；负责人运行验收仍待执行。本轮未启动产品、Setup 或包验证，未 commit／push。

历史规划交付核验（2026-12-03，实施前）：文档结构脚本 exit 0；两份本批文档的本地 Markdown 链接目标均存在；`git diff --check` exit 0，另已直接读取未跟踪文档，当时工作区变动仅为本设计与计划。当时尚未运行产品验证；当前结果以上述 Native 执行记录及精确命令台账为准。

后续补充（2026-12-03）：负责人已批准并授权 Native 实施[用户编译参数与原生源码模板计划](2026-12-03-user-compiler-flags-and-native-source-template.md)。其中可编辑默认 flags、个人 JSON 原生 snippet、仅新建 cpp 及共同源码准备接口取代本文旧模板文件、默认新建语言和固定 flags 规则；本文首批验证与旧候选只保留历史事实，不能代替补充后的最终验证。

归档补记（2026-12-03）：负责人已确认本轮实施及后续 CPH 显示调整验收通过，并明确授权本地提交和推送到 `origin/BeCoder_Perf`。以上“待验收”和未执行 Git 操作的描述保留各次交付时点的历史事实；当前状态以本补记及补充计划为准。
