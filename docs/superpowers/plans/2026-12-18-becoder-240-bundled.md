# BeCoder 2.4.0 · E 通用扩展、Markdown 与本地化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 使保留的通用扩展、Markdown 编辑器和中英文资源适配新内核。

**Architecture:** 按扩展 ID 比较消费者；普通 Markdown、Notebook、题面、对话和 PDF 使用自己的文档与渲染入口。中文包按最终纳入产品的模块与键融合，先在 D4 的隔离候选验证。

**Tech Stack:** npm 11、Markdown Webview、EditContext、KaTeX、Mermaid、VSIX、NLS。

**Spec:** [已批准设计](../specs/2026-12-18-becoder-240-design.md) · [总计划与验证约定](2026-12-18-becoder-240-kernel.md) · [路径表 · E](2026-12-18-becoder-240-paths.csv)

## Global Constraints

- 依赖 D。`.md` 默认源码，遵循用户关联，超过 65,536 字节仅阻止自动进入可视化编辑器。
- `mathematic.vscode-pdf` 唯一内置 PDF 阅读器。中文默认、英文偏好与题面目标语言独立。
- 适用总计划的基线、排除项、回退和验证约定；本文的提交标题仅供获授权后使用。

## Review Focus

1. E1：Mermaid 或 Markdown 引入 Chat、SCM、Agent 注册会破坏裁剪。
2. E2：恰好 65,536 字节和超出 1 字节要分开。
3. E2：只读空文档、未保存编辑和不支持 EditContext 的窗口应可安全阅读。
4. E3：同名译键可能改变品牌或占位符。
5. E3：旧缓存及英文偏好不能导致升级后语言错乱。

---

### E1：迁移通用扩展，隔离专用阅读器

**文件：** 核 `extensions/cpp/package.json`、`extensions/json-language-features/package.json`、`extensions/markdown-math/src/extension.ts`、`extensions/mermaid-markdown-features/src/extension.ts`、`extensions/ipynb/package.json`、`extensions/notebook-renderers/package.json`、`extensions/mathematic.vscode-pdf/package.json`，改 `build/lib/test/oiExtensionBoundary.test.ts`。

**接口：** 按 `publisher.name` 核对产品基线的 31 个源树扩展，19 个上游共有 ID 分别处理；文件关联按编辑器 ID 检查。

- [ ] 在所列测试中固定 `E1 迁移通用扩展，隔离专用阅读器`：断言 PDF 提供者只含 `mathematic.vscode-pdf`，C++ 只有一条既定语法来源，`.bcnb` 的媒体和 input 往返不变；无 Chat/SCM 注册。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 按 E 表同步 cpp、diff、dotenv、latex、log、markdown-basics、shellscript、theme-defaults、JSON 语言服务；只在确有消费者变化时处理 Seti、JSON 基础、Make、Python、YAML。
- [ ] 手工迁移数学、Mermaid、ipynb、Notebook 渲染及其锁，保留本地公式、附件和 input 执行。先按 `.vscode-test.js` 检查测试发现配置，编译实际测试入口；缺失时先修复测试接线。
- [ ] 重建后逐条执行：`node --test build/lib/test/oiExtensionBoundary.test.ts`、`W(src/vs/workbench/contrib/notebook/test/browser/notebookEditor.test.ts)`、`npm --prefix extensions/becoder.notebook run typecheck`、`npm --prefix extensions/becoder.notebook run build`、`npm --prefix extensions/becoder.notebook run test`、`npm --prefix extensions/ipynb run compile`、`npm run test-extension -- -l ipynb`、`npm --prefix extensions/notebook-renderers run compile`、`npm run test-extension -- -l notebook-renderers`。预期：各目标 ID 正确，离线渲染、附件、撤销与输入单元格可用。
- [ ] 复核本任务路径、差异和检查点：`feat(extensions): update retained language and notebook integrations`。

### E2：按需启用 Markdown 可视化编辑

**文件：** 改 `extensions/markdown-language-features/package.json` 和所属锁、`extensions/markdown-language-features/src/preview/markdownEditorProvider.ts`、`extensions/markdown-language-features/src/test/markdownEditorProvider.test.ts`；按路径表引入图片、重命名、导航与 RPC 文件。核心改 `src/vs/workbench/services/editor/browser/editorResolverService.ts`。

**接口：** `vscode.markdown.editor` 保持可选，`markdown.editor.initialMode` 取 read/edit，遵循显式选择和已记模式。文件大小按字节判断，不用 JS 字符串长度。

- [ ] 在所列测试中固定 `E2 按需启用 Markdown 可视化编辑`：在有自动关联时 `assert.deepStrictEqual([auto(65535), auto(65536), auto(65537)], [true, true, false])`；另测手动重开、中文多字节、只读/空白、未保存、无 EditContext、`.txt` 与预览。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 对齐 `@vscode/markdown-editor@0.0.2-193`、`@vscode/web-editors@0.0.2-150`。在实际拥有该安装树的 npm 根将其子依赖 `@vscode/hubrpc` 限定为 `0.0.2-54`，只作用于此版本父包。验证锁和 `npm --prefix extensions/markdown-language-features ls @vscode/hubrpc --all` 的实际树，不让 `next` 漂移；核对来源与声明。
- [ ] 不覆盖默认源码或用户关联。支持时已保存非空文档首次阅读，新建/空白可写文档编辑，只读优先；功能缺失时保留源码与独立预览。
- [ ] 核对图片粘贴、链接重命名、标题导航、复制代码、表格、折叠详情、中文输入和撤销/重做原子性。新写入不得覆盖期间修改的文档或丢弃未保存内容。
- [ ] 重建后逐条执行：`npm --prefix extensions/markdown-language-features run check-markdown-editor-package-json`、`npm --prefix extensions/markdown-language-features run test-markdown-editor-package-json`、`npm --prefix extensions/markdown-language-features run typecheck-web`、`npm --prefix extensions/markdown-language-features run compile`、`npm run test-extension -- -l markdown-language-features`、`W(src/vs/workbench/services/editor/test/browser/editorResolverService.test.ts)`。预期：清单一致，手动和自动路径有各自断言，公式及 Mermaid 离线可读。
- [ ] 复核本任务路径、差异和检查点：`feat(markdown): update optional visual editing without taking file defaults`。

### E3：融合简中资源并持续检查

**文件：** 改 `extensions/MS-CEINTL.vscode-language-pack-zh-hans/package.json`、其 `translations/main.i18n.json` 和 `translations/extensions/vscode.markdown-language-features.i18n.json`；改 `build/lib/test/settingsLocalization.test.ts`、`build/azure-pipelines/win32/verify-becoder-language-pack.ts`，接入两份 Windows 工作流。

**接口：** 候选 `1.148.2026121217` 要求 `^1.148.0`。按模块与键关联核心 NLS、扩展 ID 与清单键、业务运行时与 Webview 各自的资源，检查占位符多重集合。

- [ ] 在所列测试中固定 `E3 融合简中资源并持续检查`：构造缺键、错序但等价占位符、缺失编号、错误更新源及已裁剪模块；分别断言拒绝、允许、拒绝、拒绝、拒绝。基线 19 个共有扩展 266 个清单键仅作对照。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 核对设计第 6 节 SHA-256、ID、许可和声明；只在 D4 的候选宿主加载，保持实际版本。以 1.150 英文源、原有本地翻译及候选翻译合并，检查当前实际消费者后裁剪。
- [ ] 补 `markdown.editor.zoomIn`、`markdown.editor.zoomOut`、`markdown.editor.resetZoom`、`configuration.markdown.editor.zoom`、`editorResolver.largeFileFallback` 和实际差集。核对毛玻璃、时间线、首页、更新服务、Get Problem、CPH、输入单元格及 F 新增提示。
- [ ] 构建检查以最终注册和打包资源重算，不硬编码 266 或“缺 4 个”。分别验证全新中文、旧英文配置、离线切换、缓存重建和题面语言独立；E 完成后 F 出现新文案必须重跑。
- [ ] 重建后逐条执行：`node --test build/lib/test/settingsLocalization.test.ts build/lib/test/oiExtensionBoundary.test.ts`、`node build/azure-pipelines/win32/verify-becoder-language-pack.ts extensions/MS-CEINTL.vscode-language-pack-zh-hans/translations/main.i18n.json`、`npm --prefix extensions/becoder.setup run compile`、`npm --prefix extensions/becoder.setup run test`。预期：错误样例被准确指出，完整包及默认/旧配置矩阵通过，无意外英文回退或裁剪文案。
- [ ] 复核本任务路径、差异和检查点：`feat(i18n): refresh Chinese resources and validate shipped keys`。
