# 发行与安装维护

[文档目录](README.md) · [开发指南](development.md) · [使用指南](getting-started.md)

本文维护当前安装与载荷约束，取代已完成的安装器、gch 和包体积专项执行记录。具体实现以 [Inno Setup 脚本](../build/win32/becoder.iss)、[工具链组装](../build/lib/becoderToolchain.ts)及直接验证器为依据；本文不是一次新构建、安装或运行验收的证明。

## BeCoder 2.4.0

BeCoder `2.4.0` 基于 Code - OSS `1.150.0`，扩展 API 兼容号为 `1.150.0`，桌面运行时为 Electron `43.10.1`。开发环境使用 Node.js `24.22.3` 与 pnpm `12.16.0`，见[开发指南](development.md)。用户安装 Setup 无需另装这些开发工具。

[更新说明](../.github/releases/2.4.0.md)列出相对 `v2.3.0` 的变化。正式发布以同一提交为准：

1. 将发行提交同步到 `BeCoder_Perf` 和 `main`，对该提交运行[独立 Windows 构建测试](https://github.com/Bc408/BeCoder-IDE/actions/workflows/build-windows.yml)。测试不发布安装包。
2. 独立测试全部通过后，从 `main` 手动运行 [Release BeCoder Setup](https://github.com/Bc408/BeCoder-IDE/actions/workflows/release.yml)，传入版本 `2.4.0` 和已测试的完整提交 SHA。若提交改变，重新验证，不复用旧结果。
3. 发布工作流重新构建并验证，再创建 `v2.4.0` 标签和正式 Release。唯一上传的安装资产为 `BeCoderSetup-x64-2.4.0.exe`，工作流回读标签、资产状态并下载比对 SHA-256。

发布状态以工作流结果和 [GitHub Releases](https://github.com/Bc408/BeCoder-IDE/releases) 为准。历史交付及阶段性验证见[维护记录](maintenance-history.md)。

## 安装模式与数据所有权

交互式 Setup 先展示同次发行 stage 的 `resources/app/LICENSE` 完整英文原文，接受后再进入模式、目录及桌面快捷方式页面。主产品采用 GPL-3.0-or-later；独立组件保留各自许可。安装器内的只读第三方声明窗口离线读取同次载荷的 `ThirdPartyNotices.txt`；关闭或后退保留本次向导选择，不持久化许可接受状态。该声明只是入口，不包含全部许可全文；安装后另见 `resources/app/licenses/README.md` 及索引列出的组件本地文本。主许可和根声明为必需编译输入，缺失即失败。静默流程不新增许可参数。

同一 Windows x64 Setup 提供两种模式，均在启动时申请管理员权限：

| 模式 | 系统集成 | 多份安装 |
| --- | --- | --- |
| 原生应用版（默认） | 固定 AppId、机器级卸载登记、Inno 管理的公共开始菜单 `BeCoder.lnk` 及卸载器 | 每台电脑一份；更换目录前先卸载，原登记目录可明确同意后完整覆盖 |
| 完全 Portable 版 | 不登记卸载器或公共开始菜单，不写入安装状态注册表 | 可有多份独立副本；不能覆盖已登记的原生安装目录 |

两种模式均保留默认勾选、可取消的当前用户桌面快捷方式任务。开始菜单由 Inno 的 `[Icons]` 直接维护，不使用独立快捷方式 helper 或延迟提权。没有旧安装快照、旧快捷方式或用户级登记的自动迁移。

程序、设置、扩展、缓存和工具链位于安装目录及其 `data` 内；应整体移动。原生安装手动移动后，Windows 卸载登记不会自动更新。两种模式均不修改 PATH，不注册文件关联、协议、服务或开机任务。

两种模式均在安装完成时将 Setup 最终选择的语言写入本安装的 `data/argv.json`，供首次启动使用；后续语言切换沿用应用内设置。协议页只调整显示副本的段落换行，随包 `LICENSE` 保持原字节。

安装路径须为专用目录，规范化后的路径仅含 ASCII，长度最多 70 字符，不能直接使用磁盘根或经重解析点重定向的路径。非空目录必须具有有效的 BeCoder 所有权标记，不能仅凭目录名认定为可覆盖安装。

覆盖安装先要求明确的数据丢失同意，交互式确认默认拒绝，再删除整个旧安装目录，包括 `data`、`coding`、设置、扩展、历史记录及用户自行放入的源码和学习资料；继续前应备份整个目录，配置导出不能代替完整备份。只有安装目录外的工作区不受此次替换影响。静默覆盖必须显式传入 `/BECODERALLOWDATALOSS=1`，阻断提示同样说明完整删除与备份；静默 Portable 选择为 `/BECODERPORTABLE=1`。这是数据破坏授权参数，不作为日常重装建议。删除不完整时停止，不继续混装。

原生卸载删除 Setup 安装的文件、整个 `data`、所有权标记、卸载登记和所创建的快捷方式；用户自行加入且位于 `data` 外的文件可能保留。Portable 无卸载器，关闭应用后由用户删除整目录，桌面快捷方式需另行处理。安装目录外的工作区、`.beaconWork` 和 `.notebook` 不属于安装清理范围。

## 载荷约束

- GCC、clangd、必要头文件、运行库、功能资源与许可证支持离线使用。源码中的工具链归档是 Git LFS 发行资产，不能用本机解压目录替换。
- gch 属于用户可主动生成的缓存，不随包携带或在构建时生成，不参与安装健康必需项；保留原始万能头及 debugger.h。配置、生成生命周期及验证要求统一见 [共享编译设置与 gch](../extensions/danielpinto8zz6.c-cpp-compile-run/docs/COMPILER_SETUP.md)。
- Windows x64 只过滤已审查的 `7zip-bin` 非目标平台文件，不卸载整个包、不按构建宿主猜目标、不扩大为通用平台清理。未知文件和其他 target 保守保留；版本或清单变化需重新审查。
- 精确清单由 [sevenZip.ts](../build/lib/sevenZip.ts) 维护。保留 `index.js`、`package.json`、`LICENSE.txt`、`7x.sh`、`win/x64/7za.exe` 的原字节和 ASAR packed 布局，并校验目标可执行文件为 AMD64。
- node-pty 原生符号及共享 TypeScript 仍保留，不以当前未发现静态消费者作为删除许可。进一步裁剪共享 TypeScript 前，应在隔离环境建立 manifest/lock/实际依赖一致的基线，并验证 JSON、工作台和实际扩展入口；旧包探针不能代表新输入。
- Setup 使用 `lzma2/ultra64` 与 solid compression。不承诺固定下载体积或加速倍数；压缩调优须在同载荷下独立比较，不能与删文件收益混算。

## 构建与验证入口

完整发行任务使用以下真实入口，执行前按 [AGENTS.md](../AGENTS.md) 核对范围、依赖、输入及命令：

1. `pnpm run typecheck-client`、`pnpm run compile-oi-extensions`，再执行 `pnpm run gulp vscode-win32-x64-min`。
2. 对该次 staged 应用运行 [verify-becoder-package.ps1](../build/azure-pipelines/win32/verify-becoder-package.ps1)，参数包含 `-PackagePath` 和 `-IncludeCompiler $true`。
3. `pnpm run gulp vscode-win32-x64-becoder-setup` 构建 `.build/win32-x64/becoder-setup/BeCoderSetup-x64-<版本>.exe`。
4. 对该次 Setup 运行 [verify-becoder-setup.ps1](../build/azure-pipelines/win32/verify-becoder-setup.ps1)，明确传入 `-SetupPath` 与 `-StagedPackagePath`。

仅请求构建时不自动扩展到以上全部步骤。直接验证器会检查各自范围，成功不代表 GUI、真实模型、账号或项目负责人验收；最终 Setup 交由负责人接受，未授权不启动日常安装。涉及安装、删除、替换或路径规则的改动，按[文件系统安全审查](../.agents/skills/develop-becoder/references/filesystem-safety-review.md)核对所有权及越界保护。

载荷裁剪的验证需比较实际路径与内容，只允许批准项变化；7zip 应由打包 Electron 使用包内 loader 和 helper 完成压缩/解压回环，不能借系统工具或开发依赖补齐。安装器改动需覆盖新建、明确同意覆盖、外来目录、路径/重解析点保护、两种模式、快捷方式、登记及卸载的数据边界。无界面检查不替代目标机或 ARM64 x64 仿真的实际运行证据。

发布工作流 [release.yml](../.github/workflows/release.yml)仅手动触发；构建工作流 [build-windows.yml](../.github/workflows/build-windows.yml)也是手动入口。发布条件、负责人授权及稳定版本标签规则统一由 [develop-becoder](../.agents/skills/develop-becoder/SKILL.md)维护，更新 main 或创建标签不会自动授权云端重建。

两个工作流都按 [package.json](../package.json) 的 `packageManager` 安装 pnpm，通过 `pnpm ci` 冻结安装两个工作区。原生依赖使用 `nativeBuild.target` 指定的 Electron（当前为 `43.10.1`）；工作流运行真实原生模块与 ConPTY 探针，检查 staged 应用的提交号，校验应用包后使用包内 GCC 和输入助手运行 Runner 测试，最后构建并验证安装程序。独立构建不使用依赖缓存，不上传安装包，不创建标签或 Release。云端构建只证明其实际检出的精确提交，不证明后续分支修改，也不替代运行验收。

Setup 验证保留完整、脱敏的系统集成差异。受监测系统集成注册表根的前后快照本身不能确定写入进程；验证器结合这些快照中的产品名称、值名与安装路径判断关联，阻断产品相关键和环境变量变化，仅在原生安装阶段允许准确的机器级卸载键。Portable 安装日志与安装脚本的注册表／外部执行限制另行检查。未关联到产品的宿主变化保留为诊断，不作为 Setup 写入证据；这不等于证明整个 Windows 注册表未发生变化。
