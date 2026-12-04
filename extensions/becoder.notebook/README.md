# BeCoder NoteBook

独立的 `.bcnb` 学习笔记扩展，复用 Code - OSS 原生 Notebook 编辑器。本文说明当前实现。

## 创建与编辑

无需打开文件夹，即可从首页、“新建文件…”列表或“创建：新建 BeCoder Notebook”命令新建未保存笔记，直接编辑，保存时选择文件名与位置。资源管理器中新建的空 `.bcnb` 可直接打开为空白笔记；已有 `.bcnb` 与 `.bcnb-backup` 可独立打开。文件使用 version 2 单文件格式，不迁移开发期旧格式。

单元格支持 C、C++、Markdown 和独立 input（`becoder-input`）。Markdown 复用随包 KaTeX、字体与 Mermaid；图片在 Markdown 编辑态粘贴为附件，短 `attachment:` 引用和图片数据随同一次原生编辑进入撤销与保存。顶部“…”中的“设置”打开“.bcnb 支持”，可关闭图片附件粘贴；布局复用原生 Notebook 设置。其他语言可用 Markdown 围栏展示，普通编辑器及 ipynb 的语言支持不受此限制。

Markdown 单元格保留编辑、完成和预览，不显示运行按钮；实际程序运行由 input 单元格发起。普通 ipynb 和其他 Notebook 的 Markdown 分节运行入口保留。

C/C++ 当前程序块复用随包 clangd 的补全、悬浮、签名、语义着色、符号、导航与格式化；各程序块独立，不共享相邻单元声明。语义符号仅覆盖当前程序块，Notebook 的结构、Markdown 标题和单元条目保留。引用、重命名和适用代码操作仅作用于当前真实单元，支持原生撤销；需要修改头文件或兄弟单元的完整操作会被拒绝。GCC 是唯一可见编译错误来源，编辑检查不执行程序或写入运行输出。

已保存笔记从所在目录解析相对头文件；未保存笔记已有运行基目录时复用该目录，否则先提供单元内和标准库能力，不因输入代码弹出目录选择。保存／另存为后刷新目录与解析；未打开的笔记不参与语言服务。

编辑态单元默认显示原生左侧行号，各单元重新计数。明确的单元开关优先于 `notebook.lineNumbers` 设置，其次才是 BeCoder 类型默认；相对行号等样式沿用编辑器设置。整本与单元菜单继续可用，Markdown 预览和输出不增加行号，其他 Notebook 类型保持原默认值。

C/C++ 编辑器右上角提供关联笔记入口，按打开根的 `.notebook/<源码相对路径及完整文件名>.bcnb` 定位。首次创建复制当前代码，之后双方内容独立；源码改名、移动或删除不带动笔记或备份。

## 用户运行 input

在程序块下添加 input，点击 input 的运行按钮，捕获其上方最近 C/C++ 程序块与 input 的最新内容，包含未保存修改。程序块之间不共享状态，不拼接；运行不保存整本笔记，不改写原始 C/C++ 文件。每份 input 各自保留最近一次尝试的真实结果、编译时间与运行时间，重跑时替换本份旧结果。

准备和运行期间均可点击 Stop，停止本次请求，后续 input 不再启动；同一笔记中其他独立请求不受影响。必要清理完成后可以再次运行，清理期间的重复点击不会排队。清输出不停止程序，后续新输出仍可显示；关闭笔记文档会取消其运行，重开后可在旧运行收尾完成后再次执行。

编译复用 [Runner API 与配置](../danielpinto8zz6.c-cpp-compile-run/docs/COMPILER_SETUP.md)，每次使用独立临时目录和短相对源码名“笔记名-code序号.c/cpp”；序号只计算程序块。程序工作目录为已保存笔记所在目录，未保存笔记在运行时确定所用的打开文件夹。读取和编辑不要求 Runner，用户运行需要可用的 Runner 和工作区信任。

stdout/stderr 合并成普通连续输出，保留 ANSI 颜色，不按流染色。状态标题保持英文，控制文案跟随界面语言；程序运行上限为 2 秒、保留输出上限为 256 KiB，触限停止并如实显示结果。

## Beacon 协作

Notebook可独立使用，不依赖Beacon、模型或`.beaconWork`。代码／笔记选区通过“询问 Beacon”进入可查看、可移除的草稿，由用户发送；当前Beacon模型工具只读，不能创建、改写或执行笔记。用户明确请求下的学习资产写入及其备份语义属于后续需求，尚未交付；独立编辑、保存、完整备份和用户运行继续可用。

已保存笔记在正常所选Beacon根内时，用户input运行持续产生独立近期凭证，Blackout不停止软件采集，但Beacon禁读这些持久记录。Notebook输出／备份与近期凭证各守生命周期；模型自动取材只获得正文内容投影，不从功能页、资产工具或文件JSON中的outputs／attempt／executionSummary旁读执行事实。宿主完整备份、用户编辑和真实输出保存继续保留。见[完整能力](../../docs/beacon/prd.md)的NB／NBA条目与[实施状态](../../docs/beacon/implementation-status.md)。

## 开发与许可

在本扩展目录执行 `npm run typecheck`、`npm run build`、`npm test`，复用仓库工具；测试需先构建 `dist-test`，不单独安装扩展依赖。项目验证流程见[开发指南](../../docs/development.md)。

扩展按 GPL-3.0-or-later 分发。Markdown 附件复用 MIT ipynb 渲染器，输出适配器复用 Microsoft MIT ANSI 解析和主题映射；原始版权头保留，打包包含 `dist/THIRD_PARTY_NOTICES.txt` 与 `dist/renderer.js.LEGAL.txt`，源码和测试输出不进入扩展包。
