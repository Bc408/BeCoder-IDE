# 发行与安装维护

[文档目录](README.md) · [开发指南](development.md) · [使用指南](getting-started.md)

本文维护当前安装与载荷约束，取代已完成的安装器、gch 和包体积专项执行记录。具体实现以 [Inno Setup 脚本](../build/win32/becoder.iss)、[工具链组装](../build/lib/becoderToolchain.ts)及直接验证器为依据；本文不是一次新构建、安装或运行验收的证明。

## 源码版本与正式发行

当前开发版本为 BeCoder `2.5.4`，基于 Code - OSS `1.150.0`，使用 Electron `43.10.1`。产品版本和运行时取自 [package.json](../package.json)，扩展 API 兼容号取自 [product.json](../product.json)。开发所需的 Node.js 和 pnpm 见[开发指南](development.md)，使用 Setup 无需另装这些工具。

**版本号不是发布记录。** 推送开发分支、生成本地 Stage 或构建同版本 Setup 均不会发布正式版。已公开的安装包以 [GitHub Releases](https://github.com/Bc408/BeCoder-IDE/releases) 为准；各次构建和发布对应的提交见[维护记录](maintenance-history.md)。

正式发行使用已验收并获授权的 `main` 提交，标签为 `vX.Y.Z`，安装资产为 `BeCoderSetup-x64-X.Y.Z.exe`。发布前核对版本、完整提交 SHA 和面向用户的更新说明。两种路径的授权范围不同：

- **本地验证后发布**：获准发布到 `main` 并创建 Release，但未获准云端重建时，使用该提交在本地完成下方包与 Setup 验证后的安装包。不要触发云端发布工作流。
- **云端重建后发布**：另获干净 Windows 环境重建和验证授权后，手动运行 [Release BeCoder Setup](../.github/workflows/release.yml)，传入版本号（不含 `v`）和已验收的完整 `main` 提交 SHA。工作流从 `.github/releases/X.Y.Z.md` 读取发行说明，通过检查后才创建标签和 Release，并下载资产比对 SHA-256。

[独立 Windows 构建测试](../.github/workflows/build-windows.yml)是单独的手动检查，不上传安装包、不创建标签或 Release。若要求先通过独立测试再发布，两步必须使用同一提交；提交变化后重新验证。两条发布路径都要核对远端标签、Release 和安装资产，具体授权规则见 [develop-becoder](../.agents/skills/develop-becoder/SKILL.md)。

### 离线词典的分发限制

负责人于 2026-12-27 批准[本地词库 D9.2-r3](../extensions/becoder.beacon/dictionary-src/review.json)同步至 main 并随 BeCoder 2.5.0 安装包分发。2026-12-28，负责人另行批准同一快照随 BeCoder 2.5.1 安装包分发。2026-12-29，负责人单独批准该快照随 BeCoder 2.5.2 安装包分发。2026-12-31，负责人单独批准该快照随 BeCoder 2.5.3 安装包分发。2026-12-31，负责人另行批准同一快照随 BeCoder 2.5.4 安装包分发。五次均不发布独立词库。批准只针对记录中的内容和许可摘要，不延伸至新批次、其他产品版本或 [UApiPro 在线响应](beacon/review/2026-12-27-uapipro-dictionary-authorization.md)。

- 云端正式发布工作流设置 `RELEASE_VERSION`。[Beacon 构建入口](../extensions/becoder.beacon/build.mjs)会拒绝仅限开发的批次及批准的产品版本与发行版本不一致的快照；[包验证器](../build/azure-pipelines/win32/verify-becoder-package.ps1)也会核对分发状态和批次批准日期。仅入库的批次不能写入分发批准日期；按批次分发时必须有[独立的批准记录](beacon/offline-dictionary.md)。不得通过清空变量、修改生成文件或只改批准字段绕过限制。
- 本地构建不一定有该变量。走本地发布路径时，同样要在制作发布候选前核对[第三方条件](beacon/review/offline-dictionary-attribution.md)、对应版本与摘要的分发批准，确认没有待核实的来源。未满足时停止发布，不沿用开发产物。
- 获准后，在同一提交上重新编制并按下文验证最终包和 Setup。核对 `resources/app/extensions/becoder.beacon/` 下的 `resources/dictionary/manifest.json` 与 `dist/ThirdPartyNotices.txt`，确保版本、来源、许可全文和实际载荷一致。根声明和安装器中的索引不能替代扩展声明。

## 安装模式与数据所有权

交互式 Setup 在许可页先展示 BeCoder 使用及第三方服务条款，说明安装者确认已满 14 周岁、遵守适用条款，以及 UApiPro 查询内容和额度。此声明不核验实际使用者年龄，也不代表已取得第三方内容授权。静默安装和直接启动 Stage 不展示交互许可页。

同页独立展示本次 Stage 中的 `resources/app/LICENSE` 完整英文原文，接受后再进入模式、目录及桌面快捷方式页面。主产品采用 GPL-3.0-or-later；独立组件保留各自许可。安装器内的只读第三方声明窗口离线读取同次载荷的 `ThirdPartyNotices.txt`；关闭或后退保留本次向导选择，不持久化许可接受状态。该声明只是入口，不包含全部许可全文；安装后另见 `resources/app/licenses/README.md` 及索引列出的组件本地文本。主许可和根声明为必需编译输入，缺失即失败。静默流程不新增许可参数。

同一 Windows x64 Setup 提供两种模式，均在启动时申请管理员权限：

| 模式 | 系统集成 | 多份安装 |
| --- | --- | --- |
| 原生应用版（默认） | 固定 AppId、机器级卸载登记、Inno 管理的公共开始菜单 `BeCoder.lnk` 及卸载器 | 每台电脑一份；更换目录前先卸载，原登记目录可明确同意后完整覆盖 |
| 完全 Portable 版 | 不登记卸载器或公共开始菜单，不写入安装状态注册表 | 可有多份独立副本；不能覆盖已登记的原生安装目录 |

两种模式均保留默认勾选、可取消的当前用户桌面快捷方式任务。开始菜单由 Inno 的 `[Icons]` 直接维护，不使用独立快捷方式 helper 或延迟提权。没有旧安装快照、旧快捷方式或用户级登记的自动迁移。

Portable 版需要移动时，请关闭应用并保留整个目录，包括 `data` 和 `coding`。原生应用版需要更换目录时，请备份后卸载并重新安装；手动移动不会更新 Windows 卸载登记。两种模式均不修改 PATH，不注册文件关联、协议、服务或开机任务。

两种模式均在安装完成时将 Setup 最终选择的语言写入本安装的 `data/argv.json`，供首次启动使用；后续语言切换沿用应用内设置。GPL 原文只在显示副本中调整段落换行，随包 `LICENSE` 保持原字节。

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
2. 对该次 Stage 应用运行 [verify-becoder-package.ps1](../build/azure-pipelines/win32/verify-becoder-package.ps1)，参数包含 `-PackagePath` 和 `-IncludeCompiler $true`。
3. `pnpm run gulp vscode-win32-x64-becoder-setup` 构建 `.build/win32-x64/becoder-setup/BeCoderSetup-x64-<版本>.exe`。
4. 对该次 Setup 运行 [verify-becoder-setup.ps1](../build/azure-pipelines/win32/verify-becoder-setup.ps1)，明确传入 `-SetupPath` 与 `-StagedPackagePath`。

仅请求构建时不自动扩展到以上全部步骤。直接验证器会检查各自范围，成功不代表 GUI、真实模型、账号或项目负责人验收；最终 Setup 交由负责人接受，未授权不启动日常安装。涉及安装、删除、替换或路径规则的改动，按[文件系统安全审查](../.agents/skills/develop-becoder/references/filesystem-safety-review.md)核对所有权及越界保护。

载荷裁剪的验证需比较实际路径与内容，只允许批准项变化；7zip 应由打包 Electron 使用包内 loader 和 helper 完成压缩/解压回环，不能借系统工具或开发依赖补齐。安装器改动需覆盖新建、明确同意覆盖、外来目录、路径/重解析点保护、两种模式、快捷方式、登记及卸载的数据边界。无界面检查不替代目标机或 ARM64 x64 仿真的实际运行证据。

独立构建和发布工作流都按 [package.json](../package.json) 的 `packageManager` 安装 pnpm，通过 `pnpm ci` 冻结安装两个工作区。原生依赖使用 `nativeBuild.target` 指定的 Electron（当前为 `43.10.1`）；工作流运行真实原生模块与 ConPTY 探针，执行 Beacon 与 OJ Connect 单元测试，检查 Stage 应用的提交号，校验应用包后使用包内 GCC 和输入助手运行 Runner 测试，最后构建并验证安装程序。独立构建不使用依赖缓存。云端构建只证明其实际检出的精确提交，不证明后续分支修改，也不替代运行验收。

Setup 验证保留完整、脱敏的系统集成差异。受监测系统集成注册表根的前后快照本身不能确定写入进程；验证器结合这些快照中的产品名称、值名与安装路径判断关联，阻断产品相关键和环境变量变化，仅在原生安装阶段允许准确的机器级卸载键。Portable 安装日志与安装脚本的注册表／外部执行限制另行检查。未关联到产品的宿主变化保留为诊断，不作为 Setup 写入证据；这不等于证明整个 Windows 注册表未发生变化。
