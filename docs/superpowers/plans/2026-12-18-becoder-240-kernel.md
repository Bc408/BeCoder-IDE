# BeCoder 2.4.0 · Code - OSS 1.150.0 内核升级 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 BeCoder 2.3.1 保留的 Code - OSS 能力升级至 1.150.0，交付可独立核验的 2.4.0 Windows 候选。

**Architecture:** 先隔离运行时，再按依赖迁移，逐项保留产品改动。扩展能力验证、正式兼容号切换、分发与体验验收分开进行。

**Tech Stack:** Windows x64、Electron 43 迁移线、Node 24.22.3、npm 11、Gulp、TypeScript、Mocha、Playwright。

**Spec:** [已批准设计](../specs/2026-12-18-becoder-240-design.md) · [产品边界](../../../VISION.md) · [路径表 · G](2026-12-18-becoder-240-paths.csv)

## Global Constraints

- 基线 `BeCoder_Perf@e17aacd8`，精确提交和两份官方源码在设计第 6 节。以 `1.140.0` 作内容参照，不推断共享祖先。
- 保留品牌、用户目录、GCC、clangd、One Monokai、内置 PDF、Open VSX 和本地 VSIX。保留 npm 锁与 Gulp。
- 排除上游 Copilot、Chat、Agents/Sessions、通用 MCP、Git/SCM 界面、Debug/GDB、远程开发、`pdf-preview` 和 `@vscode/editor-view`。
- 保护源码、未保存修改、样例、历史、附件及登录数据。交题只由用户发起；冲突立即拒绝，不排队、不重放。
- 计划待审。实施、归档、推送、安装包、真实站点操作按负责人授权区分。

## Review Focus

1. G0：既有 Stage 与迁移检出共用父目录会被构建清理，必须使用独立父目录。
2. G1：仅改兼容号会让未实现接口的扩展通过安装；要求两宿主真实调用。
3. G1：候选 Electron 发生变化时，旧 ABI、包与执行结果均不能复用为证明。
4. G2：自动合并或新增依赖可能带回裁剪功能；逐项记录行为与测试。
5. G3：相同脚本仅在新配置通过，无法证明旧数据、缩放和输入正常。

---

## 执行图与工作量

设计于 2026-12-18 确认。以下为未执行的计划。先做 G0 → A → B → C → D → E → F → G1 → G2 → G3。D 在隔离候选中验证 API，E 在同一候选验证中文资源；G1 才正式落定版本。C 的几何接口供 F 使用。按任务切片，保持每个检查点可编译；允许并行读审，写同一文件须串行。

| 主责与计划 | 上游单改 | 冲突文件 | 冲突块 | 可文本合并 | 上游删除 | 同名新增 | 另选候选 | 总路径 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [A · 运行时与 npm 构建](2026-12-18-becoder-240-runtime.md) | 79 | 42 | 134 | 15 | 19 | 0 | 1 | 156 |
| [B · 基础平台、终端与编辑器](2026-12-18-becoder-240-core.md) | 581 | 52 | 101 | 69 | 3 | 0 | 4 | 709 |
| [C · 工作台、布局与 Webview](2026-12-18-becoder-240-workbench.md) | 472 | 104 | 329 | 88 | 7 | 0 | 19 | 690 |
| [D · 扩展宿主、保护与时间线](2026-12-18-becoder-240-extensions-api.md) | 101 | 43 | 112 | 46 | 1 | 0 | 5 | 196 |
| [E · 通用扩展、Markdown 与本地化](2026-12-18-becoder-240-bundled.md) | 125 | 17 | 31 | 23 | 17 | 0 | 48 | 230 |
| [F · 浏览器、链接与 OJ Connect](2026-12-18-becoder-240-browser.md) | 8 | 23 | 141 | 2 | 0 | 2 | 23 | 58 |
| G · 集成与发行验证 | 62 | 80 | 229 | 24 | 29 | 0 | 0 | 195 |
| 总计 | 1428 | 361 | 1077 | 267 | 76 | 2 | 100 | 2234 |

原始三树 25,903 条路径。表中 2,134 条覆盖全部单改（本地等于旧上游）、双改、上游移除但本地仍有、同名独立新增；另列 100 条按本方案筛选的上游新增或本地缺失候选。表是评审入口，非整树同步、删除或完成清单。其余路径包括产品独有、已裁剪、未变化和其他上游候选；只按保留能力的调用链补入。未做重命名及文件模式推断，须另查引用、移动与资源大小写。

### G0：建立可回退基线

**文件与输入：** [仓库要求](../../../AGENTS.md)、路径表、`build/gulpfile.vscode.ts` 的输出清理逻辑、`resources/oi-defaults/toolchains/`。**产出：** 隔离检出、基线记录、每项路径的处置及验证台账。

- [ ] 用 `git status -sb`、`git rev-parse HEAD`、`git worktree list --porcelain`、`git lfs ls-files` 核对分支与资产。对两个官方检出分别执行 `git rev-parse HEAD`，比对设计第 6 节。若产品已前进，先比对 `git diff --name-status e17aacd8 HEAD`，将新差异加入台账，保留负责人修改。
- [ ] 实施获准后使用单独父目录、单独工作树及 `codex/becoder-240-kernel` 迁移分支。确认父级 `VSCode-win32-x64` 解析后仅对应该迁移检出，不是链接、既有发行包、安装或用户目录。冲突即停，不能清理别处来腾位置。源树外的设计材料按需带入，不以未提交文件存在为前提。
- [ ] 保存干净及模拟旧配置各一份，固定中文路径 C++、长文件、带公式历史对话和网页。记录同机 2.3.1 参考结果及不可用项，不使用日常资料或个人账户，未取得可比样本时不宣称提速。

## 每批执行约定

1. 以 CSV 的路径为键，在隔离检出的 `tmp/oss-150-execution/` 记录批次、任务、三方 blob、处置（适配、保留、排除、移除）、理由、涉及的入口、验证结果及回退点。用 `git ls-tree -r HEAD` 在三个检出重新取证；双改按本地、旧上游、新上游顺序逐块比较。仅上游改动也查导入、注册、IPC、配置、样式、测试和打包。上游移除项先查替代和所有使用者，锁文件继续保留。补入清单外依赖也要记来源和归属。不得用整树覆盖、无条件选择一侧或批量删文件处理。
2. 每个任务先在所列测试中加对应具名断言，运行该任务列出的命令。新增行为先确认断言因原行为失败；基线保护项先确认通过。编译缺口、测试未发现、旧产物或运行器故障不算行为失败。改完后重建相关输入、重跑同一命令，要求执行到目标用例、退出码 0 且无意外跳过。新文件按所在目录两份邻例处理。最后核对差异、回退与依赖；各任务标题只在获准提交时用于独立检查点。
3. 运行前读[验证约定](../../../.agents/skills/develop-becoder/references/validation-protocol.md)，涉及路径和安装前后读[文件安全约定](../../../.agents/skills/develop-becoder/references/filesystem-safety-review.md)。预检根目录、工具、依赖、配置、实际输入和副作用，冻结命令。台账逐条写：命令、输入版本、时间/超时、退出码、失败类别、阻断项和重跑结果。非零或超时即失败，修复后从最小受影响检查恢复。
4. 下文 `N(路径)`、`W(路径)`、`X(路径)` 是命令缩写，不是脚本。优先用本次检出的 watch；无 watch 时先运行 `npm run typecheck-client`，再 `npm run transpile-client` 生成当次 `out`，确认目标 JS 存在。N = `npm run test-node -- --run 路径`；W = `npm run test-browser-no-install -- --run 路径`；X = `.\scripts\test.bat --run 路径`。路径用完整 `src/vs/…test.ts`，每个路径单独执行。W 预检已装浏览器，X 预检对应 Electron，主进程另用 F 的专用测试驱动。扩展命令从根目录运行，先检查对应构建产物。禁止用 `npm run compile` 代替类型检查。
5. `package.json` 与锁由 A 维护，`product.json` 和公共注册由 D 统筹；C、E、F 各自提供所需改动，G 汇总最终发行元数据。每批变更以可回退的整体交付，保留上一批检查点。失败时隔离该批和依赖它的后续批次，恢复上次成功的**同一套**源码、锁、运行时和资源后复测；禁止覆盖用户文件、强制重置主检出或回滚用户历史。需要新功能、额外数据迁移或主版本跳跃时停在相应边界。

### G1：锁定最终候选，再切换版本

**文件：** `package.json`、`package-lock.json`、`product.json`、`resources/oi-defaults/BUNDLED-COMPONENTS.json`、`ThirdPartyNotices.txt`、`cgmanifest.json`、`cglicenses.json`、`build/azure-pipelines/win32/verify-becoder-package.ps1`。**依赖：** A–F 测试结果、两宿主探针和中文包校验报告。

- [ ] 在发行锁定当天重新核实 Electron 官方稳定维护版、支持日程、Windows x64 摘要和头文件。43 不再受支持时暂停发行，另议主版本；版本变化时重做 A 的洁净安装、原生加载和全部相关回归，尤其 F 的网页弹窗。禁止复用旧 ZIP 或替换版本字符串应付验证器。
- [ ] 在隔离候选上重做 D 的双宿主与安装矩阵和 E 的离线语言包检查。任一失败不提升正式兼容号，不在旧宿主强装高版本语言包。全部通过后以一组变更落定 `extensionApiVersion=1.150.0`、候选语言包、应用版本 `2.4.0` 和根锁两处根版本，再用正式配置复测同一矩阵。关于窗口、Beacon 产品事实读 2.4.0，扩展读 1.150.0。
- [ ] 逐组件记录实际来源、许可、归档摘要及对应源码；只更新实际采用的版本，保留本地适配与例外说明。核对 `README.md`、`README.en.md`、`docs/development.md`、`docs/distribution.md` 和相关扩展使用说明，仅更新已验证事实。建议检查点 `chore(release): align BeCoder 2.4.0 with the verified OSS 1.150 kernel`。

### G2：集成与 Windows Stage

**文件：** `.github/workflows/build-windows.yml`、`.github/workflows/release.yml`、`build/lib/test/oiExtensionBoundary.test.ts`、`build/lib/test/settingsLocalization.test.ts`、`build/lib/test/becoderPackage.test.ts`、`build/gulpfile.vscode.ts`。保留本地 Windows 流水线；路径表 G 中其他平台、仓库维护和上游发布基础设施以保留本地为起点。

- [ ] 将处置台账与 CSV 按路径比对，检查重复、漏项、未解释删除和新增依赖。断言 `[冲突文件, 区块, 可文本合并, 移除候选, 同名新增] = [361, 1077, 267, 76, 2]`，逐条确认 1,428 个上游单改和候选去向。复查命令、设置、菜单、API、依赖、语言资源及安装包均未恢复排除项。
- [ ] 在最终运行时运行各批目标套件；执行 `npm run vscode-dts-compile-check`、`npm run monaco-compile-check`、`npm run valid-layers-check`、`npm run eslint`、`npm run stylelint`、`npm run test-build-scripts`。另执行 `node --test build/lib/test/codeSnapClipboard.test.ts build/lib/test/hygieneJavascript.test.ts build/lib/test/oiExtensionBoundary.test.ts build/lib/test/settingsLocalization.test.ts build/lib/test/becoderCompilerPackage.test.ts build/lib/test/becoderPackage.test.ts build/lib/test/becoderRunnerPackage.test.ts build/lib/test/becoderSetupSnapshots.test.ts`。记录实际执行数和任何既有失败。检查 `git diff --check` 以及未跟踪文件。
- [ ] 在已授权的 Stage 范围中依次运行 `npm run typecheck-client`（120 秒）、`npm run compile-oi-extensions`（120 秒）、`npm run gulp vscode-win32-x64-min`（300 秒）。任一步失败均阻断后续；确认输出为迁移检出的同级 `VSCode-win32-x64`。只请求 Stage 时到此交付。

### G3：包、Setup 和负责人验收（分别按授权执行）

**文件：** `build/azure-pipelines/win32/verify-becoder-package.ps1`、`build/azure-pipelines/win32/verify-becoder-setup.ps1`、`build/win32/becoder.iss`。**输入：** 与 G2 完全一致的检出、运行时和 Stage；摘要、升级状态、真实运行结果分别归档。

- [ ] 明确要求验证包时，在根目录 PowerShell 运行 `.\build\azure-pipelines\win32\verify-becoder-package.ps1 -PackagePath ..\VSCode-win32-x64 -IncludeCompiler $true`。确认工具链、原生库、离线 WASM、中文资源和 13 项保护扩展实物与来源一致。
- [ ] 另获 Setup 请求时，运行 `npm run gulp -- vscode-win32-x64-becoder-setup`，随后 `.\build\azure-pipelines\win32\verify-becoder-setup.ps1 -SetupPath .\.build\win32-x64\becoder-setup\BeCoderSetup-x64-2.4.0.exe -StagedPackagePath ..\VSCode-win32-x64`。记录实际 SHA-256 和验证结果，交付即停；不由此推定运行验收、提交、推送或 Release。
- [ ] 负责人在隔离新配置和 2.3.1 副本核对：首次和二次启动、旧主题/密度、离线中英切换、中文输入、C++ 补全与诊断、BC 与交互输入、CPH 自定义样例、NoteBook 附件及 input、PDF、时间线恢复副本、Open VSX/VSIX、Beacon 长对话与返回底部。五站取题、主动交题及反馈按 F 的人工矩阵记录，不能用模拟站点代替。
- [ ] 对照 G0 的同机、同语料、相同电源/缩放/窗口尺寸，冷热启动分开，至少各三次，记录中位数与最差样本。采集启动至能编辑、长 C++ 首次着色及滚动、旧对话首次可读和公式稳定、拖动分隔条的帧耗时及长帧、静置后内存。记录设备、配置、样本和异常轨迹；出现可重复退化、错位、输入丢失、跨身份或重复发送即阻断，回到归属批次修正。未实测项目单列，不能以外部跑分或旧验收代替。
