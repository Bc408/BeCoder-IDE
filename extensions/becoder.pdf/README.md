# BeCoder PDF 阅读器

`becoder.pdf` 是受保护的内置扩展。打开本地 `.pdf` 文件时，BeCoder 默认使用 `pdf.view` 在编辑器中离线阅读。旋转和缩放只改变当前视图，不会修改原文件。

## 阅读和导航

- 在编辑器标题栏切换侧栏、缩放或顺时针旋转页面。标题栏按钮使用工作台原生提示，侧栏跟随 BeCoder 主题。
- 在侧栏切换**页面缩略图**、**文档目录**和**全文搜索**。目录取自 PDF 自带的书签；打开目录时会展开当前章节的上级目录。拖动侧栏边缘调整宽度，按 `Esc` 收起。
- 编辑器顶部的面包屑显示当前章节路径，侧栏收起时也会跟随翻页。点击章节打开树形目录，展开子章节后点击或按 `Enter` 跳转，按 `Esc` 取消。没有可跳转的书签时只显示文件路径。
- `Ctrl+G` 跳转到页面，`Ctrl+Shift+O` 选择章节。`Ctrl+F` 打开搜索，`F3` / `Shift+F3` 切换到下一个 / 上一个匹配项。也可以直接点击搜索结果定位原文。
- 在设置中搜索 `pdf.defaultZoomValue` 调整初始缩放。`pdf.sidebarViewOnLoad` 的 `0`、`1`、`2` 分别表示启动时收起侧栏、显示页面缩略图或显示目录。搜索是阅读时切换的视图，不是第四个启动选项。

**侧栏目录、章节选择和面包屑使用同一棵章节树。** 只有能定位到有效页面的书签才会显示。如果一个分组本身无法跳转，它的可用子章节会移到最近的有效上级或顶层，原有顺序不变。

阅读器可显示已有注释，不提供注释编辑，也不运行 PDF 内嵌脚本。文档内可以跳转；本地文件之间的跳转仅支持同目录的普通 PDF 文件，不从文档链接打开外部网站。

## 与 Beacon 配合

选中已加载文字层的正文后，右键选择“询问 Beacon”可将文字加入主聊天草稿，发送前可以查看或移除。选择“划词翻译”则在辅助窗口处理选中文字，不附带整页内容。侧栏和页面图像不作为正文选区。

Beacon 可以列出本窗口打开的 PDF，并在文档加载完成后按从 1 开始的**物理页码**读取文字。印刷页码和物理页码可能不同。选区与页面读取复用已加载的文档，不另读磁盘，也不授予文件夹访问权。重载或关闭文档后，旧请求失效。扫描图片不做 OCR，公式和复杂排版可能无法完整还原。详见 [Beacon 实现状态](../../docs/beacon/implementation-status.md)。

## 开发与来源

在仓库根目录运行 `pnpm run compile-oi-extensions`。本扩展的 `build.mjs` 生成宿主 `out/extension.js` 和 `preview-out/` 下的预览脚本、样式、图片及 PDF.js 离线资源。不要手改生成文件。

预览基于 [Code - OSS 1.150.0 的 pdf-preview](https://github.com/microsoft/vscode/tree/1.150.0/extensions/pdf-preview)（MIT），使用 [pdfjs-dist 6.4.299](https://www.npmjs.com/package/pdfjs-dist/v/6.4.299)（Apache-2.0）。BeCoder 侧栏、选区和页面文本桥接代码采用 Apache-2.0。详见[第三方声明](ThirdPartyNotices.txt)、[许可索引](../../licenses/README.md)和[组件清单](../../resources/oi-defaults/BUNDLED-COMPONENTS.json)。
