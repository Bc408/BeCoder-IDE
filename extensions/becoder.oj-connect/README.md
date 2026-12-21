# OJ Connect

源码与阅读内容统一并排：默认源码在左，结构化题面、官网浏览器或评测页在右。侧栏“题面显示在左侧”（`becoder.ojConnect.statementOnLeft`）可翻转左右，默认关闭，作为个人应用设置跨项目和重启保留；修改后下次主动打开时生效，不立即移动当前页面。Get Problem 打开结构化题面并保留原官网标签，浏览器 Import to CPH 保留当前官网网页；看题快捷键按支持范围选择题面或浏览器。重复打开会复用并调整对应页面，其他标签与未保存源码保留；完成后键盘焦点回到关联源码，后台内容和评测更新不切换焦点。

Source and reading content share a horizontal pair: source on the left by default, with the structured statement, integrated browser or verdict on the right. **Show Statement on the Left** (`becoder.ojConnect.statementOnLeft`) reverses this pair, defaults off, and persists across workspaces and restarts. Changes apply on the next explicit action. Get Problem opens the structured statement and retains the original website tab; browser Import to CPH retains the current website. Reopened panels reuse the selected reading side, other tabs and unsaved source remain, and keyboard focus finishes on the associated source. Background updates do not change focus.

“按比赛创建子文件夹”（`becoder.ojConnect.groupByContest`）默认开启，位于登录侧栏 ACM 模式下方，并与原生设置双向同步；已有显式关闭保持不变。浏览器 Get Problem 与 Import to CPH 按本次触发时的设置使用唯一目标：开启时为站点下的比赛目录，关闭时为站点平铺目录。其他路径的同名源码不参与认领，不移动、复制或迁移旧文件；普通题库题保持平铺。设置在导入途中改变只影响下一次。

Get Problem 仅支持打开单个已信任的本地文件夹。没有文件夹时提示先打开，未信任时提示先信任，多根工作区提示改用单文件夹窗口；本次操作结束，由用户准备好后重新点击。Get 使用当前网页的实际会话，包括临时会话；公开题面无需额外登录，蓝桥保留登录后读题的原条件。切换标签或编辑器不取消 Get，原网页导航、刷新、关闭或文件夹／会话变化则取消。题面读取失败不创建源码或调整布局。

Get Problem requires a single trusted local folder. Missing folders, restricted mode and multi-root workspaces end the current action with guidance; retry explicitly after preparing the folder. Get reads through the originating page's actual session, including temporary sessions. Public statements remain available without sign-in where the site allows it; Lanqiao retains its login requirement. Switching tabs or editors does not cancel Get. Navigation, reload, closure or folder/session changes cancel it. Failed statement reads create no source and leave the layout unchanged.

新建题目文件统一小写，例如 `p1001.cpp`、`abc086_a.cpp`、`2121_h.cpp`、`5657_a.cpp`；纯数字题号保持纯数字，洛谷比赛保留 `p1001@123.cpp`。Get、题面提交与题面导入 CPH 共用源码查找：按当前文件夹及站点／比赛目录规则，在唯一应有目录中查找同名 `.c`／`.cpp`／`.cc`／`.cxx`。唯一匹配直接复用并保留未保存稿；多个匹配提示冲突并结束；没有匹配时 Get 新建 `.cpp`，题面提交提示失配，题面导入 CPH 创建源码后导入样例。关闭源码标签不影响匹配，不追踪移动或重命名的文件，也不跨其他目录找替代稿。切换目录设置后，下次动作按当前规则重新查找。

Get, statement submission and statement-to-CPH import share the same lookup: determine this problem's directory from the current folder and site/contest settings, then match its filename with `.c`, `.cpp`, `.cc` or `.cxx`. Reuse a unique match and its unsaved editor contents. Multiple matches stop with a conflict. Without a match, Get creates `.cpp`, submission stops with a source-missing notice, and CPH import creates a source before importing samples. Closing an editor does not break lookup. Moved or renamed files are not tracked, and other directories are not searched. Subsequent actions use the current directory settings.

浏览器 Import to CPH 对已接入站点也复用唯一同名 `.c`／`.cpp`／`.cc`／`.cxx`，没有匹配时按共享模板新建 `.cpp`。已有源码无对应 CPH 数据时直接导入，有对应数据时询问是否替换样例；不改写源码或未保存稿。多个源码匹配时提示冲突并结束。

For supported sites, browser Import to CPH also reuses a unique `.c`, `.cpp`, `.cc` or `.cxx` match. With no match, it creates `.cpp` using the shared source template. An existing source without CPH data imports directly; existing CPH data requires sample replacement confirmation. Source contents and unsaved edits are preserved. Multiple source matches stop with a conflict.

在 **BeCoder IDE 功能**设置页启用源码模板（`becoder.templateEnabled`），默认关闭；通过“在 settings.json 中编辑”修改 `becoder.template` 的 `body`（字符串或字符串数组）。仅采用个人用户值，不读取工作区、文件夹或语言覆盖；获取题目、浏览器及题面的导入 CPH、普通 CPH 导入共用同一源码准备服务。新建统一 `.cpp`；五站使用站点／比赛命名，其他题源使用题名。只有本次实际新建且仍为空、未编辑的源码应用原生 snippet，支持 `$0`、占位符、变量、转换和 Tab 跳转；C、C++ 共用模板，由用户保证内容适用。已有源码、未保存稿及创建竞争中的外来文件均不初始化。应用不主动保存；自动保存遵循编辑器设置。取消后的已创建文件保留，不重插模板，也不继续题面或样例操作。

Enable the source template under **BeCoder IDE Features** (`becoder.templateEnabled`, off by default). Use **Edit in settings.json** to change `becoder.template.body`, a string or string array. Only personal user values apply; workspace, folder and language overrides are ignored. Get Problem and every CPH import entry share the same source preparation service. New files use `.cpp`: site/contest names for the five connected sites, problem titles for other sources. Native snippets run only for files created by the current request that remain empty and unedited, supporting tab stops, placeholders, variables and transforms. C and C++ share the template; users choose suitable contents. Existing sources, unsaved drafts and files created by another operation are preserved. The application does not save the edit; editor Auto Save settings still apply. Cancellation retains the created file without reinserting the snippet or continuing to statement/sample actions.

五站目录和文件名由 OJ Connect 决定，新建源码仍为 `.cpp`。站点目录名称也是个人用户级，不采用工作区或语言覆盖。普通 CPH 导入也统一新建 `.cpp`，不再提供默认语言设置或语言选择弹窗；文件名固定按 Unicode 字母和数字分词，题名按原默认规则移除首个 ` - ` 前缀。旧短名、正则和题号命名设置不再读取，不自动重命名已有文件。CPH 的“运行时限（毫秒）”也为个人用户级，默认 `3000`。

OJ Connect owns the five sites' directories and filenames; new sources remain `.cpp`. Site directory names also use personal settings and ignore workspace and language overrides. Ordinary CPH imports also create `.cpp`, with no default-language setting or language picker. Filenames use fixed Unicode letter and number tokens, and titles drop the first ` - ` prefix using the original default rule. Former short-name, regex and problem-index settings are no longer read; existing files are not renamed. CPH's **Time Limit (ms)** also uses personal settings and defaults to `3000`.

比赛目录使用简短确定性名称：CF 普通 `cf1060_d2`／`cf1060_d12`、Educational `cfedu186_d2`、Global `cfglobal30`，其他回退 `cf_官网比赛ID`；AtCoder 使用官网比赛标识，如 `abc386`／`arc234`／`agc079`／`ahc075`；洛谷官方 LGR 如 `lgr311_d2`。牛客和洛谷自建赛清理完整日期、非法字符及多余分隔符后保留名称与 ID，例如 `河北科技师范学院acm集训_144885`；独立年度、学校、轮次和组别不删除。洛谷必须有明确比赛上下文并核对返回 ID。官网题面标题保持正式原文。

首次成功确定的比赛目录保存到该站点目录下 `.oj-connect/contests.json`，只记录比赛身份与目录名，不保存源码绑定、账户或正文；之后补全名称、比赛改名或重启都保持首次目录。首次缺名称时按本站 ID 回退并固定，不追认旧日期目录。记录损坏、链接或不同比赛短名碰撞时明确停止，不静默另建路径。

Get 不导入 CPH，也不受 CPH 正在测试或有未保存样例影响。CPH 测试 A 时 Get B，A 继续，结束后仍显示 A 的结果；Get 的源码聚焦不触发 CPH 切题、保存或延迟切题。用户主动导入 CPH 时，测试中提示先停止，未保存样例时提示先保存，本次结束，不自动续接。已有样例仍询问是否替换，取消保留原样例和源码。

Get 在读取题面前核对单文件夹与信任条件，实际文件发布阶段才使用存储模块的写入保护。同窗口重复获取提示忙，不排队或自动重放。浏览器 Import to CPH 保留自身的导入前置与样例保护。

聚焦 C/C++ 源码按 **Ctrl+Alt+P**，同时核对目录／文件名和 CPH 保存的官网链接；五站身份明确冲突时提示并结束，只有一方可识别时沿用合法结果，无明确结果则询问题号或官网链接。五站优先打开独立题面，明确不支持时在设置的阅读侧打开内置浏览器；仅支持 CPH 的其他题源直接打开已保存的官网链接。网络、登录等临时读取失败会说明原因并提供“在内置浏览器打开”，不自动跳转。该读取独立于 Beacon；本地自建样例不作为官网链接。

**Ctrl+Alt+S** 使用当前源码，按相同规则核对 CPH 题目关联；冲突、无效或暂不支持交题时明确停止。仅打开站点／比赛文件夹且目录名对应多个站点、无法确认归属时，快捷键要求输入官网链接。题面提交按本题应有目录查找源码，不使用当前聚焦的另一题。提交固定使用本次触发时的编辑稿（含未保存修改），不自动保存；使用 OJ Connect 当前会话，不绑定拿题时账号。

**Create Subfolders for Contests** (`becoder.ojConnect.groupByContest`) defaults on, preserves explicit off preferences, and appears below ACM Mode. Browser imports snapshot the setting for the current action. Files at other paths remain independent. Compact CF, AtCoder and LGR names and cleaned custom contest names are fixed on first import in the site's `.oj-connect/contests.json`; missing names use the site's ID fallback. Existing source and unsaved edits at the exact target remain. Statement actions look up the problem's source using current settings; source-editor shortcuts continue operating on the triggering source.

**Ctrl+Alt+P** checks the source's site/contest directory and filename against its saved CPH URL. Conflicting supported problem identities stop the action. A single usable identity is retained, and unresolved cases request an official URL or problem number. Other CPH-supported sites retain their browser fallback. Temporary read failures offer a manual browser action. This lookup is independent of Beacon.

**Ctrl+Alt+S** uses the triggering source and stops on conflicting, invalid or unsupported associations. Statement submission locates the source for its own problem, regardless of which other file is active. The submitted draft is fixed when the action captures the source, including unsaved edits, and does not save the file. Submission uses the current OJ Connect session rather than an account attached to the earlier Get.

题面显示译文时，语言栏右侧提供“重新翻译”图标按钮，使用当前翻译服务从原题重新生成；完成并保存后替换旧译文，失败或取消保留旧译文。原题自带语种不显示该按钮，翻译期间按钮不可重复触发。

When a translated statement is displayed, **Retranslate** beside the language picker regenerates it from the original using the current translation service. The previous translation remains until the complete replacement is saved. The button is hidden for official statement languages and disabled while translating.

翻译服务在 Beacon 设置 → 题面翻译独立选择，新配置默认免密钥的微软翻译，已有模型选择保留。微软使用 Edge 网页翻译接口，不发送聊天历史或模型密钥，失败保留原题、不自动换服务或重试。大模型翻译默认优先关闭已支持服务的思考，聊天配置不变；需要思考的模型可选择“沿用模型设置”，自定义服务仍按服务默认。长题最多两批并发，页面区分等待响应、翻译、校验和保存；完整成功后才切换。响应超时、断流、限流、鉴权和余额问题分别提示。输出中的“OJ Connect 题面翻译”和“Beacon Connections”仅记录随机任务标识、阶段耗时及数量，不记录题面或密钥。

Translation prefers thinking off without changing chat settings; models that require reasoning can Keep model settings, while custom services retain their defaults. Long statements use at most two concurrent batches. Waiting, generation, validation and saving are shown separately; only the complete published result becomes visible. Timeouts, interrupted streams, rate limits, credentials and balance errors remain distinct, with no automatic retry. Output diagnostics contain only random task IDs, timings and counts.

可恢复的首次失败会显示“重试失败片段”，用户点击后才补发未完成片段，同一任务最多一次；通过校验的片段只在当前任务中暂存，不会显示或保存半篇译文。等待选择计入180秒任务期限，可随时取消。重试前模型或设置已变化时丢弃暂存并提示重新开始。截断、空响应、格式、正文遗漏及保护／结构问题分别解释，诊断记录片段数量、结束原因及用量，不记录题面内容。完整JSON围栏与普通软换行会作确定性处理，公式、代码、数字、样例及原文结构保护继续保留。

A recoverable first failure offers **Retry failed parts** once per task. Requests resume only after that click; verified parts stay in memory within the active task and partial translations are never published. The 180-second deadline includes the user decision, and cancellation remains available. Changed model settings discard retained parts before recovery. Truncated, empty, malformed, missing-prose and protected-content failures remain distinct. Complete JSON fences and ordinary soft line wrapping are handled before full validation.

公式／代码可在原容器内随译文语序整体换位，内容与ID精确保留；段落、列表项、原换行与链接／强调归属仍受保护。片段内容校验失败时收集本轮其他有效结果，显式重试附具体纠错信息；取消和致命连接故障仍立即停止。内容校验不能保证所有译意正确。

Whole formulas/code may follow translated word order within their source container, retaining exact content and IDs. Paragraphs, list items, source line breaks and link/emphasis ownership remain protected. Content-validation failures retain other valid batch results before the explicit correction; cancellation and fatal connection errors still stop promptly. Validation cannot guarantee semantic accuracy.

题面语言栏常驻 `zh-CN`／`en`。各语言按原文、译文和未翻译状态固定使用 `zh-CN`、`zh-CN(译文)`、`zh-CN(未翻译)`、`en`、`en(translated)`、`en(not translated yet)`，不随正文或应用语言改写，也不是同时显示全部六项。用户选择缺失语种后使用“Beacon 设置 → 题面翻译”独立配置的服务翻译，可取消；完整校验并写入应用缓存后才切换，失败／取消保留原题面，公式、代码和样例保持原样。缓存默认30题，同题双语合并，跨工作区及无Beacon根可用；获取题目仍重新读取站点，原文变化使旧译文失效。单纯 `fetchProblem` 读缓存或联网均不更新该缓存。

翻译状态直接显示在语言选项内，语种框下不再单独显示来源标记。进度分层显示目标语种、阶段和批次，窄屏取消按钮单独一行。AtCoder首次翻译成功会保存题面语种偏好；偏好保存失败单独提示，已完成译文保留，编译器设置刷新不会重置当前语种。

Translation status appears inside the language picker. Labels are fixed by the option's own language and source status: `zh-CN`, `zh-CN(译文)`, `zh-CN(未翻译)`, `en`, `en(translated)` or `en(not translated yet)`. They do not change with the visible body or application language; only the applicable label for each option is shown. Progress separates the target language, stage and batch count, with the cancel action on its own row in narrow views. A successful first AtCoder translation saves the preferred statement language. A preference-write failure is reported separately and retains the completed result; compiler-setting refreshes keep the current statement language.

BeCoder 内置刷题扩展，接入洛谷、AtCoder、Codeforces、牛客 ACM 和蓝桥公开普通 C/C++ 练习。五站均已获得负责人核心闭环确认，2026-11-20 的 2.1.0 Setup 整体验收也已通过；具体站点范围、语言例外与验证边界见下文及[交付记录](../../docs/oj-connect/release-2.1.0-regression.md)。扩展依赖 BeCoder 的浏览器宿主；标准 VS Code 不提供这些私有业务接口。

题面和评测页的标题、所属题目及正文 HTTPS 链接统一在内置浏览器打开，页内锚点仍在当前题面跳转。扩展不自动打开外部默认浏览器；需要外部打开时，用户可在内置浏览器选择明确标注的外部浏览器动作。查看记录源码在本地文本编辑器打开快照，保留记录页滚动位置。

侧栏蓝桥下方的 **ACM 模式** 默认关闭，选择写入个人设置，跨项目和重启保留。开启后，五站题面隐藏难度与标签，评测页隐藏难度颜色、分数、测试点及数量／编号进度、编译详情（CE 仅显示 Compile Error）；保留整体评测状态、语言、提交时间、代码长度、总用时／内存、源码入口及查询失败后的恢复操作。已打开页面即时同步；关闭后恢复完整展示。模式仅调整显示，不改变交题、结果查询或 CPH 行为，官网正文及内置浏览器网页仍按原站展示。

再次看题仍重新读取官网内容；已有同源码、同题目面板同步替换标题、正文、样例及元数据，提交和 CPH 操作使用同一份当前文档。AtCoder 采用保存的中／英偏好，缺失语言仅对本题回退且不自动翻译；其他站保留仍有效的当前题面语言。评测读取失败会停止等待显示，保留最后真实结果。蓝桥可打开官网原记录，其他站点可继续查询原记录；首次尚无结果时明确显示“暂未读取到评测结果”。

聚焦 C/C++ 源码，**Ctrl+Alt+P** 查看题面，**Ctrl+Alt+S** 主动提交当前编辑稿（含未保存内容），并查看本次评测。五站准备与用户确认通过后，显示共同评测页；正式 ID 确认后同页接管记录，明确未发送时关闭临时页。五站题面显示 C／C++ 编译器，按绑定源码语言族筛选，快捷键沿用相同选择。AtCoder、CF 未登录时也可从已采证目录预选；来源在悬停说明中标明，登录后自动刷新，提交前以当前官方目录为准。洛谷使用内置浏览器同一持久会话直接请求，常规操作无需保留网页；验证码按上游图片面板输入，留空刷新。AtCoder 在用户主动提交时建立本次后台官网提交页，正常验证后将源码直接放入完整表单请求发送一次，共用持久登录，不覆盖用户已有网页草稿；取得正式回执即释放任务页，结果查询独立进行；快捷键提交、受理核对和结果跟踪全程不自动显示网页。未登录时提示从侧栏主动登录；准备阶段未发送的请求可在登录后重新发起；等待网站验证时，评测页会单独显示这一阶段。验证就绪后继续本次任务，超时且确认未发送时则提示手动提交。

牛客仅接入公开 ACM 标准输入输出题及已结束、公开、个人可提交的比赛题。常规题面、编译器、单次发送和结果使用同一原生 Session，不创建网页；验证码拒绝提示主动到内置浏览器手动提交。题霸函数模板题、PAT、进行中／私有／团队／付费比赛及未核准题型不支持，不切换到另一判题通道。缺少正式分数、代码长度或测试点时省略，不将通过率当分数；“本次提交源码”指本地实际发送的快照，不表示已回读官网源码。牛客评测状态和悬停说明沿用洛谷风格英文术语。

CF 仅支持 `codeforces.com` 普通公开比赛题的赛后练习。宿主核对当次官方表单的 Finished／Practice 与题型信息，拒绝 output-only；Gym、进行中比赛、虚拟参赛、group、私有／团队及镜像入口不在范围内，也不静默转换。准备、一次原生 POST、回执核对与结果读取共用当前窗口及存储范围的持久 Session，不创建或导航提交页，不预热。只有新记录的账号、题目、编译器及官网回读源码唯一匹配才确认正式 ID；受理不明只核对，不自动重交。题面复用 CPH 解析和共同内容管线；评测保留 `Running on test 18` 等原站进度，显示实际返回的测试点，并为明确报告的当前测试点显示洛谷样式蓝色卡片与白色转圈，不推测总数或补造先前结果。测试点悬停仅显示英文结果说明及实际退出码，不包含输入、输出、答案或 checker 内容。总用时取同一记录、同一终态的官方列表值；总内存优先采用该列表的非零值，缺失或为零时使用已返回测试点的最大内存兜底，不推定测试点已全部公开。测试点内存保留精确字节到显示格式化时再换算。若详情先结束且资源仍缺失，最多补读一次列表；仍不可得的字段分别省略，保留真实零值。缺少分数或代码长度时省略，CF 不显示用户字段。

CF 官网完整表单明确报告重复源码时，提示该题已提交过完全相同代码、本次未生成新记录，并结束本次尝试；不再提供该尝试的“继续查询”，也不使用旧 AC 作为新回执。未知响应仍保留受理不明和只读核对。

AtCoder 题面首次默认英文，主动选择的中／英偏好跨题、跨重启保留，缺失时仅对本题回退。五站分别按 C／C++ 保存本站编译器标识，互不覆盖；同一站点的题面和快捷键使用同一选择。无偏好时，洛谷、AtCoder、CF 和牛客统一从当前目录选择默认项：以 C++20／C17 为基准，优先 GNU/GCC、O2 和 msys2，组合偏好不能满足时向更高标准查找；同等条件选择较近的标准及较新的编译器版本。蓝桥保留本站 C++17／唯一 C 选项例外。除该例外外，明确低于基准的选项不自动选择；未标明标准的官网选项仅作最后候选，保持原名，不根据编译器版本猜测标准。已有有效偏好优先，失效或格式错误的偏好保持未选择，要求明确更换。看题时的默认选择不写入设置，用户选择或实际提交时才保存；实时目录不固定版本或语言 ID；内置采证目录用于未登录预选，不承诺当前仍可提交。输入格式保留数学排版；样例输入／输出采用双栏，对应说明置于该组下方。

五站题面中的样例、限制、复制和编译器提示跟随当前实际显示的正文语言。翻译进度区（包括阶段、重试和取消）从开始翻译时就使用目标语言，完成前正文保持原语言。评测详情、侧栏及软件通知继续跟随软件语言。题面统一使用“时间限制”“内存限制”“题目难度”“题目标签”及其对应英文，限制值沿用洛谷的简洁单位格式（如 `2.00s`、`256.00MiB`），有语言区别时仅采用 C/C++；无法确认的值省略。难度和标签按正文语言使用本地竞赛术语表显示，保留站点等级、配色与未收录的原始名称，缺失不显示。CPH 和提交按钮仅显示图标，悬停和无障碍名称保留动作说明。

Samples, limits, copy controls and compiler hints follow the displayed statement language. Difficulty and tags use a local bilingual glossary, preserving site levels, colors and unrecognized names. Progress, retry and cancel use the target language as soon as translation starts. The original text stays visible until the translation is ready. Submission details, the sidebar and application notifications continue to follow the application language.

内置浏览器缩窄时优先保留 OJ Connect 分体按钮。主按钮固定执行**获取题目**（英文界面为 **Get Problem**）：按当前题页在工作区的站点子目录创建／打开 `.cpp`，同时打开共同题面，不自动初始化 CPH。右侧菜单保留**获取题目**和**导入 CPH**（英文界面为 **Import to CPH**）两项；主按钮不支持当前页面时置灰，箭头仍可展开。Import to CPH 继续使用 Competitive Companion 解析页面；已接入站点支持题目采用相同站点目录和 adapter 文件名，其他题源保留 CPH 默认行为。

题面上的 CPH 图标将结构化样例导入本次按规则找到的源码，缺失源码则使用与 Get Problem 相同的共享模板创建规范 `.cpp` 后导入。已有源码和未保存稿保留。替换已有样例仍需确认。缺失限制会在 CPH 明示使用本地默认限制，不伪造网站数据。

Beacon协作将用户Get Problem／支持的CPH导入／提交事实与模型只读取材分开：正常所选Beacon根内三档持续采集，Blackout仅禁Beacon消费。problem队列只保存五站oj／problemId、关联代码路径与查看时间，不保存题面正文；模型通过fetchProblem按题号与语种优先读取独立应用缓存，缺失时联网取得题面，与聊天搜索开关互不影响。OJ真实评测完整终态进入verdict队列，同站同题可靠提交代码严格相同则替换旧项；采集不额外查询或重交。Beacon不读取打开题面／判题页作备用证据，模型取题复用现有解析器及adapter只读接口，不获得登录、提交、建源码或导入副作用。见[实现状态](../../docs/beacon/implementation-status.md)，本扩展原有用户流程保留。

五站提交会话各只发送一次，重复取消或释放等待同一次清理。发送前停止会阻止源码发送；发送后的正式回执仍有效，受理不明时只继续查询。评测观察同步登记并接管记录与工作区范围的独立快照，随后异步保存；保存耗时或失败不延迟回执展示、本轮查询结束和下一次提交，必要的浏览器资源取消与释放仍等待完成。关闭评测页只停止本地跟踪。

Each submission session sends once and shares one pending result for repeated cancellation or release. Stopping before dispatch prevents sending; a confirmed receipt remains valid after dispatch, and an unconfirmed attempt can only be queried. Verdict observation registers synchronously and takes independent snapshots of the record and workspace scope, then saves asynchronously. Slow or failed storage does not delay receipt presentation, query completion or the next submission. Required browser resource cancellation and release are still awaited. Closing the verdict panel stops local tracking.

五站使用相同的登录状态显示规则。Codeforces 后台核对无结果时，刷新会重新读取同一窗口、同一持久浏览器会话中最近打开的官网页面，仅在页头账号区的个人主页链接指向同一账号时显示该账号。个人主页地址、页面标题及正文中的用户名不代表当前登录账号。没有可靠结果时，请打开 Codeforces 官网，等待页头显示账号后刷新。此信息不用于授权交题。

登录状态逐站独立核对。自动检查保留上次确认的身份文字；手动刷新以侧栏轻量进度反馈。本次检查失败时，仅保留上次确认的已登录账号并标示“暂未确认”，悬停可查看完整说明。此前未登录或没有确认过账号时，显示“暂时无法确认”，不沿用旧的“未登录”。失败标记在成功核对后才解除。首次打开、手动刷新和重新展开侧栏检查五站；登录、退出、换号及明确会话变化只核对对应站，普通网页导航不触发全站检查。重复请求按站合并，慢站不阻塞其他站后续核对；切换存储范围清除旧身份并使旧响应失效。摘要只作展示，提交仍核对网站真实会话。五站准备、语言选择和草稿确认通过后，在开始提交时展示本次进度页，焦点保留源码；明确未发送时关闭临时页，正式记录同页接管，回执不明保留本次尝试。评测页不显示“继续查询”，通知按站点和本次提交状态提供相应操作。关闭题面或评测页后，本次迟到响应不重新开页；之后主动打开仍可正常使用。蓝桥真实点卡、已确认首份评测快照及有限 GET 恢复规则保留；源码不会自动重交。CF 准备时优先传递本次请求中明确的未登录证据，普通网络或未知结构错误不等同于未登录。2026-12-02 负责人已确认蓝桥首次提交修复通过，五站 OJ Connect 新基线达成；最终体验统一已于 2026-12-02 由负责人验收通过，见[专项 5 结项记录](../../docs/special-5-closeout-2026-12-02.md)。此前协议采证过程见[记录](../../docs/oj-connect/session-submission-reliability-evidence-2026-12-01.md)。

Account checks run independently per site. Automatic checks retain the last confirmed identity text; manual refresh uses lightweight sidebar progress. A failed check retains the previous identity with a separate Unconfirmed badge and a full tooltip; without a previous result it shows Temporarily unable to confirm. Failure markers clear only after a successful check. Initial opening, manual refresh and reopening the sidebar check all five sites. Login, logout, account switches and verified session changes check only the affected site; ordinary page navigation does not refresh every account. Requests coalesce per site, so a slow site cannot block later checks of another. Storage-scope changes clear old identities and invalidate old responses. Summaries are display-only; submissions recheck the real website session. After preparation, language selection and draft confirmation, all five sites show progress when submission starts while keeping source focus. A confirmed unsent outcome closes the temporary page; a formal receipt upgrades the same page, and an unconfirmed attempt remains visible. Result pages have no Continue Querying button. Notification actions depend on the site and the state of the current attempt. They never resend code. Closing a statement or result prevents late responses from reopening it; a later explicit request may open it normally. Real Lanqiao point cards, the first verified snapshot and bounded GET recovery remain available. CF preparation prioritizes explicit signed-out evidence from its current requests without treating transport errors or unknown pages as authentication failures. On 2026-12-02 the owner accepted the first-submission Lanqiao fix and the new five-site OJ Connect baseline. The owner accepted the final experience changes on 2026-12-02; see the [Special 5 closeout](../../docs/special-5-closeout-2026-12-02.md).

`becoder.ojConnect.directories` 默认 `luogu`、`codeforces`、`atcoder`、`lanqiao`、`nowcoder`，设置修改不会移动已有文件。无 CPH 关联时，先识别站点目录（包括其下一层比赛目录），再解析文件名；失配提示输入，不建新的持久绑定库。例：`luogu/p1001.cpp`、`codeforces/4_a.cpp`、`atcoder/abc086_a.cpp`、`lanqiao/254.cpp`、`nowcoder/18204.cpp`、`nowcoder/5657_a.cpp`；牛客保留公开题库／比赛身份，无站点目录时不从纯数字或通用比赛文件名猜测牛客，目录外纯数字文件名也不认领蓝桥；显式上下文例 `p1001@123.cpp`、`tenka1-2019-beginner@tenka1_2019_a.cpp`。CF 身份 `4/A` 对应 `codeforces/4_a.cpp`，真实题号后缀保留为 `4_a1.cpp`；站点内支持 `4/A`、`4_a` 和普通官网 contest／problemset URL，通用下划线文件名不在目录外自动猜成 CF。无目录的 `AT_abc086_a.cpp` 有歧义时提示，不静默选站，旧大写文件名继续兼容。

设置页搜索 `OJ Connect` 可调整以下设置。编译器与题面语言是跨项目的个人设置，页面选择写入对应设置，不另存隐藏偏好：

| 设置（前缀 `becoder.ojConnect.`） | 用途 |
| --- | --- |
| `acmMode` | 五站统一的 ACM 精简展示；侧栏勾选后跨项目及重启保留，默认关闭 |
| `groupByContest` | 按比赛创建子文件夹；侧栏与设置同步，默认开启，浏览器导入严格使用本次模式的目标路径 |
| `luogu.cCompiler`、`luogu.cppCompiler` | 分别保存洛谷 C／C++ 的语言 ID，含本站支持的 `:o2` 后缀 |
| `atcoder.cCompiler`、`atcoder.cppCompiler` | 分别保存 AtCoder C／C++ 的数字语言 ID |
| `codeforces.cCompiler`、`codeforces.cppCompiler` | 分别保存 CF C／C++ 的数字语言 ID，从当次官方表单选择 |
| `nowcoder.cCompiler`、`nowcoder.cppCompiler` | 分别保存牛客 ACM 的数字语言 ID，题面与快捷键使用实际目录 |
| `lanqiao.cCompiler`、`lanqiao.cppCompiler` | 分别保存蓝桥本站 `c`／`cpp` token；首次使用官网唯一 C／C++17 选项 |
| `atcoder.statementLanguage` | 默认英文 `en`，可选中文 `zh-CN`；缺失时不自动翻译 |
| `statementOnLeft` | 默认关闭，源码在左；开启后题面、浏览器与评测页在左，下次主动打开时按新方向排列，完成后聚焦源码 |

AtCoder、CF 题面先显示，编译器目录后台只读各自官方提交页，不建立提交事务或读取本人提交列表；关闭或重开面板会取消旧目录请求。未登录或目录暂不可读时仍显示已采证选项，登录后自动读取当前目录。CF 的采证选项来自此前官方表单，AtCoder C++23 来自实交采证，C23 名称来自官方规则页；尚未核实的 C23 数字 ID 不猜测，预选在登录后按名称及语言族唯一匹配真实 ID，匹配失败必须明确重新选择，内部预选标识绝不发送。牛客看题只读题页引用的实际语言资源，目录失败仍保留题面。重新打开题面、准备提交取得新目录时也同步刷新同题面板，提交前仍重新校验。建议从实际目录选择版本；清空编译器设置后恢复当前默认选择。编译器与题面语言偏好只使用当前个人设置。

独立 OJ Connect 活动栏入口提供五站登录摘要，与内置浏览器共用登录；已登录时显示可核对的官网用户名，牛客显示昵称，数字 ID 仅作为内部身份。CF 摘要读取当前持久 Session 的官方账号；蓝桥读取主站 basic，名称动作固定打开已采证 Passport 登录入口，不猜个人主页。暂时无法核对时仅保留上次确认的已登录账号并标示“暂未确认”，没有可保留的账号时显示“暂时无法确认”；退出登录在官网页面完成。没有题库、比赛、社交或专栏入口。

Signed-in summaries show the website username; Nowcoder displays the verified nickname while retaining its numeric ID internally. Summaries share the integrated browser session and preserve the last confirmed identity with a separate Unconfirmed status when checks fail. Sign out on the website.

AtCoder／CF 快捷键看题使用当前存储范围的真实 Session，对固定官方题页作一次只读 GET；在断网、无账户的本地沙箱中解析原始 HTML，不创建或导航官网题页。浏览器 Get 保留该网页自己的 Session，包括临时会话；普通网页和 Import to CPH 保持原行为。取消、窗口关闭或存储范围改变后不交付迟到题面。用户Get成功将正文合并至应用级30题缓存，纯工具读取不写缓存或自动重试；用户Get成功可在Beacon读题队列记录身份、文件与时间，不保存正文，模型只读取题不写该队列。CF同题重开仍重新读取官网文档。性能对照与限制见[本轮结果](../../docs/oj-connect/statement-optimization-2026-11-19.md)。

牛客普通 Cookie 补设／轮换只触发账号校验，确认真实 userId 改变或退出后才使旧提交／记录失效，避免首次请求取消自身。

主动登录只复用当前存储范围的同一登录地址，保留其他官网页与草稿。共享同一持久 Session 的窗口同步 AtCoder／CF 账号变化；切换浏览器存储范围时先清除旧账号摘要，再读取当前范围。普通会话 Cookie 轮换不视为退出。

每窗口一项提交；洛谷明确验证码拒绝后人工输入可继续，同一次提交中已输入答案连续被拒绝三次即停止，并在右下角说明洛谷需要人工验证，提供内置浏览器入口。首次挑战、留空刷新和取消不计入次数，不实现新的认证形式。受理不明只查询，不能自动重交。发送后不提供取消提交；关闭记录只停止本地跟踪，线上评测继续。五站正式记录的每轮本地自动跟踪约 120 秒，到期或查询失败保留正式记录和最后状态，按下方提示核对同一记录；洛谷推送、AtCoder 官网 Interval、牛客与 CF 2 秒查询分别保留。五站的整体评测状态及测试点悬停统一使用洛谷风格的英文术语；保留官网英文 checker 描述、Score、Received signal 和 Exit with code，缺少详情时仅显示英文状态，不编造分数或退出码。未知状态与官网诊断保留原文，CE 显示实际可读的编译诊断；评测页标题、按钮和应用通知跟随软件语言；题面内固定文案跟随当前正文语言，语言栏状态标签按选项自身语种固定。AtCoder 返回评测进度总数时，沿用洛谷蓝色测试点卡片与白色转圈；尚无数量时只显示整体等待，不虚构点数。扩展重启不恢复任务或最近记录；五站的各自编译器偏好与 AtCoder 题面语言通过用户设置保留。

**提交遇到问题时**，先看右下角通知中本次提交的状态：

- **蓝桥还没有确认回执**：点击“打开官网提交页”，在原题的官网练习页先核对提交历史，再决定是否手动交题。未确认回执不代表提交失败。
- **蓝桥已有正式记录，但暂时读不到最新结果**：点击“查看官网记录”直接打开这一条记录。已显示的评测结果会保留。蓝桥这两类通知均不再显示“继续查询”。
- **AtCoder 等待网站验证超时且代码未发送**：点击“打开官网提交页”进入本次比赛对应题目的提交页，自行完成验证和提交。已经发出但回执未确认时，仍只查询原尝试。
- **其他站点回执不明或查询失败**：通知中的“继续查询”只核对原尝试或原记录。明确未登录时，按“登录”进入对应网站；普通网络失败不代表已退出登录。

上述蓝桥和 AtCoder 官网操作由用户点击后在新标签打开，保留已有网页和草稿，不自动填入代码、改动剪贴板或重新交题。

**网页一直转圈时**，选择内置浏览器的 **… → 重新建立浏览器网络连接**，确认影响范围后点击“重新连接”。此操作会中断同一浏览器会话中的网络请求，可能影响其他标签或窗口。登录状态、站点数据、标签和草稿都会保留，页面不会自动刷新或重新提交。共享该会话的 OJ Connect 正在交题时无法重连；重连期间也无法发起交题，两者都不会排队。完成后请按需自行刷新或重新打开页面。

**If a submission stalls:** For an unconfirmed Lanqiao submission, choose **Open Official Submission Page** to check your submission history before submitting manually. If a confirmed record stops updating, choose **View Official Record**. If AtCoder verification times out before any code is sent, choose **Open Official Submission Page** to verify and submit the selected task yourself. These actions open a new tab without filling in code or replacing drafts.

**If a page keeps loading**, choose **… → Reconnect Browser Network** in the integrated browser and confirm with **Reconnect**. This interrupts network requests in all tabs and windows sharing that session. Site storage, tabs and drafts are retained. No page is reloaded and no submission is repeated automatically. Reconnection and OJ Connect submission block each other in the same session; neither is queued.

2026-12-18，负责人已通过蓝桥、AtCoder 提交提示及浏览器重连的 Stage 使用验收。反馈问题时可提供站点、发生时间和当时显示的阶段；本地诊断范围见[技术架构](../../docs/oj-connect/architecture.md#内置浏览器重连与诊断)。

洛谷推送失败后停止本地跟踪，保留最后结果，并在通知中提供“继续查询”；点击后重新读取同一正式记录，按需重建推送，不自动重连。隐藏或未知状态显示原始信息与说明，停止自动查询及转圈，提示查看官网记录；正常排队和评测状态仍自动更新。

蓝桥仅支持公开普通标准输入输出练习，拒绝课程 lab、云挑战、进行中比赛／考试、交互和 output-only。`lanqiao/254.cpp` 或显式官方题目 URL 可识题；浏览器 Get 保留页面原 Session（含临时会话），快捷键与提交使用当前持久 Session。默认 C++ 为 `C++（g++17）/cpp`，C 为 `C（gcc8.3.0）/c`；四站的 C++20／C17 向上偏好不变。当前目录静态发现失败时看题可保留已采证预选，提交前必须重新核对当前官网项，未知标签明确停止。样例只从有明确配对标签的输入输出围栏提取，保留教程代码、说明及空白。

蓝桥 source/report 各最多发送一次；执行标识经同题本人列表、当前账号、语言及官网回读源码（仅 CRLF→LF）核对后才成为正式记录。取消、超时或受理不明后只 GET，不能通过继续查询补发 report。准备与用户确认通过后，在进入发送时打开共同评测页，随后展示发送、Judging 和核验正式记录；确认后同页升级，保留已有报告点卡、语言和本次提交代码大小，正式快照字段优先，回读源码可计算实际 UTF-8 字节数。正常核验仅在状态行提示，失败或受理不明时保留解释，通知引导用户到官网核对。阶段查询仅读本次活跃事务的本地投影，不增加官网请求，也不提前授予正式记录权限。逐点报告仅保留当前进程内投影，不保存或展示隐藏输入、输出、答案及原始 result；没有真实测试点或汇总时不显示测试点区，仅保留上方实际阶段反馈，不补造等待卡或模拟逐点完成。信息与标题按实际内容自然撑开，保留已显示报告。题目右上复用共同限制、难度徽标及标签交互，保留蓝桥自己的等级与颜色；缺失或未知可选元数据省略，限制格式统一显示。资源零值保留，官网 kb／MB 不擅自改为 KiB／MiB。浏览器存储范围／信任变化使旧权限与迟到响应失效；重启不恢复任务。2.1.0 Setup 当时的体验细化已获负责人验收；未逐项采证的异常和语言组合见交付记录。

蓝桥正文中可识别的主分节（含“问题描述”“评测用例规模与约定”）沿用洛谷二级标题样式，保留章节ID；实际子标题保留原层级和锚点。重复题名只处理开头与页头完全相同的独立文本块，紧邻主分节的同文纯标签至多省略一次；链接、代码及正文解释保持。标题归一化在原Markdown完整安全解析后进行，不拆断跨节引用，不改变原题文档或CPH样例。蓝桥纯Markdown中已采证的纯数字百分比双反斜杠写法仅在数学片段中兼容为单次转义，防止误生公式换行及丢失百分号；代码、混合HTML及复杂公式保持原样，普通站点与蓝桥分别缓存解析树。蓝桥评测页保留真实点卡，省略重复的“通过测试点”汇总；没有真实点卡时不显示空的测试点区。未知结构保持原样。

题面与评测前端按 vscode-luogu 4.20.0 对齐，直接复用其核心 React 组件、CSS 与宿主 Markdown 渲染链，移除题解、比赛及其他外围能力；原组件及必要适配对照见 UPSTREAM.md。

开发命令：`npm run typecheck`、`npm run build`、`npm test`、`npm run test-render`。构建包含站点脚本、Webview JS/CSS、KaTeX 字体；运行时无外部 npm 依赖。许可与来源见 UPSTREAM.md、ThirdPartyNotices.txt。设计、当前检查和真实验收分别见 [开发入口](../../docs/oj-connect/README.md)。CF 的[已批准设计](../../docs/superpowers/specs/2026-11-18-codeforces-practice-design.md)、[实施计划](../../docs/superpowers/plans/2026-11-18-codeforces-practice.md)与[协议证据](../../docs/oj-connect/codeforces-protocol-evidence.md)分别记录范围、实现安排和隔离实交；历史协议探针只证明当轮采证范围；本次 2.1.0 产品验收另见交付记录。

侧栏只在 OJ 名称上提供入口：未登录或没有可核对个人页时打开官网登录页；已登录且个人页有效时打开个人页，蓝桥始终打开固定 Passport 入口。状态文字不可点击。站点图标始终保留清晰原色，登录状态由文字表示。退出登录请在内置浏览器的官网页面完成。

同一会话自动核对时保留上次确认的身份文字，手动刷新通过侧栏轻量进度反馈；暂时读取失败时保留账号并单独标示“暂未确认”，完整说明放在悬停提示中。没有已确认的登录账号时，核对失败只显示检查状态，不猜测是否已退出。确认退出、换号或切换浏览器存储范围后清除或替换旧身份；侧栏摘要不作为提交授权依据。

检测到记录源码与本次提交稿不匹配时，结果页显示“源码不匹配（Source mismatch）”，右下角通知一次；该次观测不进入 Beacon 的最终测评队列，也不替换旧记录。原站结果仍保留供用户核对，不自动重新提交。尚未核验或无法取得源码的正常最终结果仍可记录；工程核验字段由 OJ Connect 处理，不交给 Beacon 判断可信度。
