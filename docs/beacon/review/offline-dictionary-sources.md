# BeCoder Dictionary · 词卡来源与分发核对

2026-12-27 · [实施计划 D1、D9](../../superpowers/plans/2026-12-26-beacon-offline-dictionary.md) · [20 个查询样本](offline-dictionary-samples.md) · [数据署名与许可核对](offline-dictionary-attribution.md) · 负责人已验收 D1.1 样本与来源方案，并审阅、验收 D1.2 内容，**入库与分发分别记录，当前快照的分发决定见第 11 节**。

## 先看结论

- **当前批次 `D9.2-r3`。** 521 个词头中有 518 个含竞赛义。首批 D1 的取材与审阅记录见第 1 至 6 节，扩库增量和来源缺项见第 8、9 节，逐页核对和两组音标的移除见第 10、11 节。

- **通用义以 Open English Wordnet 为主，中文由 BeCoder 编写。** 首批 22 个候选词头均找到英文义项，但不是每个义项都能由这一来源单独支持。尤其是 `chosen` 的形容词、`constraint` 的一般限制和 `path` 的文件路径，须单列补充依据。英文原义、中文释义与竞赛讲解不是同一份作品。
- **D1.3 直接依据英文 Wiktionary 指定修订，Kaikki 只作对照。** [独立词典许可路线](offline-dictionary-attribution.md)已获确认。下文第 1 至 4 节保留已验收的 D1.2 取材记录，D1.3 的实际依据和版本差异见第 5、6 节。首批 19 张卡有两地明确标注的读音，其中 `path` 保留方括号音值；3 张不显示音标。
- **OI Wiki 和比赛官网只用于核实术语、条件和真实语境。** 例子、数字、辨析和双语句子由 BeCoder 自编，不复用题面、插图、源代码或词典例句。无可靠专业用法的卡只显示通用义。
- **分发需另行批准。** 当前台账按实际保留字段核对，核对结论、署名、共享范围和证据限制见[许可说明](offline-dictionary-attribution.md)。本地词库不包含 UApiPro 在线查询结果。

## 1. 来源、版本及适用范围

下表是 D1.2 的 `sourceId` 定义。`E`、`K`、`O`、`A`、`B` 是本版内的简写，不跨版本复用。点开第 2、3 节的对应行即可回到原词条或参考资料。日期为本次核查日或页面注明的版本日期，不把访问日期当作出版日期。

### 通用义、词形与音标

| 标识与署名 | 原文、版本及本次使用 | 许可核对与处理 |
| --- | --- | --- |
| `E` = `oewn.api.20261226` · Open English Wordnet team、Princeton WordNet | [官方数据](https://en-word.net/downloads)；本次读取逐词接口，以 **词头 + 第 2 节响应摘要 + 词卡所列 synset ID** 定位英文义项。中文按学生阅读需要转述、归并和补充用法，不冒充原站中文。另取 5 组明确标为 GB、US 的读音。 | [上游许可原文](https://github.com/globalwordnet/english-wordnet/blob/2026-edition/LICENSE.md)同时说明 Princeton 基础数据及新增内容的 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en)。**允许有条件改编与再分发**：保留两方署名、版权、上游许可和免责声明，列原始出处、许可及修改说明，不暗示背书。本批引用已核对固定源码，见下文。 |
| `E-release` = `oewn.2026-edition` · 同上 | [2026 Edition](https://github.com/globalwordnet/english-wordnet/releases/tag/2026-edition)，2026-12-11，提交 `31eff7383c1e4e23e795047ee6ffa5299cc21155`；[项目说明](https://github.com/globalwordnet/english-wordnet/blob/2026-edition/README.md)。拟用于锁定发行版，**不是本批逐词接口的版本证明**。 | 本次直接比对该提交的词头与义项 YAML、两份许可文件。若改用发行压缩包，须另行验包。 |
| `W` = `enwiktionary.20261001` · 各条目 Wiktionary contributors | 英文 Wiktionary，按 `K` 标注的转储日期选择对照修订；如 [chosen](https://en.wiktionary.org/wiki/chosen#English) 及[贡献历史](https://en.wiktionary.org/w/index.php?title=chosen&action=history)。原条目以各词的 English 分节为准，当前网页不等于转储时的修订。 | [版权说明，修订 87545419](https://en.wiktionary.org/w/index.php?title=Wiktionary:Copyrights&oldid=87545419)及[使用条款第 7 节](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use#7._Licensing_of_Content)。前者自述部分内容过时，仅作线索；另核对使用条款、每页许可及导入例外。按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en) 路径核对：保留原词条、作者历史、许可与修改说明，适用的改编内容按相同方式共享；外部引文、音频等不在本次采用范围。 |
| `K` = `kaikki.en.20261030` · Tatu Ylönen / Kaikki.org，原作者见 `W` | [英语词条](https://kaikki.org/dictionary/English/)标注 2026-10-01 转储、2026-10-30 提取，Wiktextract `19f9a30`、wikitextprocessor `6f96ddf`。取页面内的 `forms`、`sounds`、个别 `senses`，不复制例句。 | [提取说明](https://kaikki.org/dictionary/)与[原始数据说明](https://kaikki.org/dictionary/rawdata.html)：展示数据含后处理及来源合并。提取器的 [MIT 许可及例外](https://github.com/tatuylonen/wiktextract/blob/19f9a3006a405fb7bfb40193dca41c7117a009a5/LICENSE) **不授予词典数据 MIT 许可**。原页对照版本见下表。提取中的第三方混入及共享范围未核清前，相关字段只作候选。 |
| `B` = `becoder.d1.2` · BeCoder 编写草稿 | 释义以卡末标出的英文义项为依据；按汉语习惯重写并区分词性。专业讲解、搭配选择、辨析、短例、算式代入与双语例句均为本批自编，AI 辅助起草。 | 本版人工记录见第 6 节；自编不消除所依据材料的许可要求。不把外部词条整体视为 BeCoder 原创，也不沿用扩展源码许可替代数据许可。 |

### 专业资料与暂不采用的资料

| 标识与署名 | 核查位置与用途 | 边界 |
| --- | --- | --- |
| `O` = `oiwiki.web.20261226` · OI Wiki 各页贡献者 | 第 3 节逐页记录。对照图、树、堆、数组及数学概念。网页有各自更新时间；[仓库定位](https://github.com/OI-wiki/OI-wiki/tree/491e4efd85c8169f376afe351257de132caf5ffd)仅作版本线索，未逐页比对该提交。 | [版权声明](https://github.com/OI-wiki/OI-wiki#版权声明)涉及 CC BY-SA 4.0 和 [SATA](https://github.com/zTrix/sata-license)，不能只按 CC 或源码许可处理。本批只核对概念，不直接采用正文、图或代码。 |
| `A` = `atcoder.en.20261226` · AtCoder 及相应权利人 | 第 3 节用比赛题号、英文版和具体语义位置定位，以查看日期记录，不假定页面有固定修订号。 | [服务条款](https://atcoder.jp/tos?lang=en)中的知识产权条款不是题面再分发授权。只作语境参考，不复制或翻译题面、题解和原样例入库。 |
| `P` = `pwn.3.0` · Princeton University，2006 | [许可与商业使用](https://wordnet.princeton.edu/license-and-commercial-use)、[3.0 许可](https://wordnet.princeton.edu/documentation/wnlicens7wn)、[引用说明](https://wordnet.princeton.edu/citing-wordnet)。仅作许可链比对。 | 允许有条件使用、修改和分发，保留版权、许可及免责，不以校名宣传。本批没有把 Princeton 3.0 当作 `E` 的数据版本或直接释义来源。 |
| `F` = `freedict.eng-zho.20261207` · Wiktionary contributors（2002–2026）、Karl Bartel / WikDict（2014–2026） | [FreeDict 文档](https://freedict.org/documentation/)、[英汉 TEI 文件](https://download.freedict.org/generated/eng-zho/eng-zho.tei)仅核对文件头。来源链为 Wiktionary → DBnary → WikDict → FreeDict。 | 该版头部标 CC BY-SA 4.0，[COPYING](https://download.freedict.org/generated/eng-zho/COPYING)有旧版措辞，须复核适用文本。未采用任何条目；译名对照不能替代中文详释。 |
| `N` = `nist.dads.credit.20250207` · NIST DADS 各条作者 | [版权及作者说明](https://xlinux.nist.gov/dads/Other/creditNotice.html)，2025-02-07。备选专业资料。 | 存在 CRC Press 等例外，不能依据多数定义属公有领域就整站采用。须逐条核实作者、日期及权利，本批未采用正文。 |

## 2. 逐词记录

`E` 链接指向实查的逐词响应，`K` 链接指向英文展示页。十六进制数为所读响应的 SHA-256 前缀（`E` 16 位、`K` 12 位），用于发现页面变化，不是发行校验值。对应词卡的 `g1` 等编号与 `E` 的 synset 或 `K` 的 sense 对应。`E` 后缀 `n` 为名词、`v` 为动词、`a` 和 `s` 均按形容词展示。

| 卡 / 词头 | E · 英文语义 | K · 词形及补充依据 | 词头 IPA 依据 |
| --- | --- | --- | --- |
| 01 graph | [7c8c065186941d7f](https://en-word.net/api/lemma/graph) | [ef0e58f73515](https://kaikki.org/dictionary/English/meaning/g/gr/graph.html) | E GB、US |
| 02 edge | [7e0f143d9b24823c](https://en-word.net/api/lemma/edge) | [b28b054331c9](https://kaikki.org/dictionary/English/meaning/e/ed/edge.html) | K 两地共同标注 |
| 03 heap | [ca263d95934f2c66](https://en-word.net/api/lemma/heap) | [8a106e11c65e](https://kaikki.org/dictionary/English/meaning/h/he/heap.html) | 不列：通用读音未分区；旧爱尔兰变体不替代英美音 |
| 04 permutation | [c1948ed724e49262](https://en-word.net/api/lemma/permutation) | [0014a5ce7665](https://kaikki.org/dictionary/English/meaning/p/pe/permutation.html) | K 分别标注 |
| 05 constraint | [a96d622f37fd6127](https://en-word.net/api/lemma/constraint) | [cc345e8bbeaa](https://kaikki.org/dictionary/English/meaning/c/co/constraint.html) | K 两地共同标注 |
| 06 algorithm | [d756dfa04246e6cb](https://en-word.net/api/lemma/algorithm) | [19c9555796d2](https://kaikki.org/dictionary/English/meaning/a/al/algorithm.html) | E GB、US |
| 07 array | [b1cad905f138875e](https://en-word.net/api/lemma/array) | [18c2cd121e7c](https://kaikki.org/dictionary/English/meaning/a/ar/array.html) | K 两地共同标注 |
| 08 queue | [44f8564fea2d3ba7](https://en-word.net/api/lemma/queue) | [3ef27d357ff7](https://kaikki.org/dictionary/English/meaning/q/qu/queue.html) | E GB、US |
| 09 path | [2bdda1f845898356](https://en-word.net/api/lemma/path) | [21a867aefd96](https://kaikki.org/dictionary/English/meaning/p/pa/path.html) | K `[pʰɑːθ]` 标 RP、`[pʰæθ]` 标 Canada / US；对应斜线音位无地域标签，不据此换成斜线 |
| 10 statement | [1de69f72c714202c](https://en-word.net/api/lemma/statement) | [45a4112ac7c8](https://kaikki.org/dictionary/English/meaning/s/st/statement.html) | K 分别标注 |
| 11 distinct | [0f3370c8c9541d92](https://en-word.net/api/lemma/distinct) | [75c21dce55f4](https://kaikki.org/dictionary/English/meaning/d/di/distinct.html) | K 两地共同标注 |
| 12 consecutive | [8f190e69ff65d04a](https://en-word.net/api/lemma/consecutive) | [874bcca47f95](https://kaikki.org/dictionary/English/meaning/c/co/consecutive.html) | K 两地共同标注 |
| 13 relax | [da1cfb7edd11f7f0](https://en-word.net/api/lemma/relax) | [c317fcb27821](https://kaikki.org/dictionary/English/meaning/r/re/relax.html) | 不列：只有无地域标签的 IPA |
| 14 umbrella | [4cac5917c9e6fc92](https://en-word.net/api/lemma/umbrella) | [89361d4b91ed](https://kaikki.org/dictionary/English/meaning/u/um/umbrella.html) | K 两地共同标注 |
| 15 vertex | [a16dad28e7d51e2d](https://en-word.net/api/lemma/vertex) | [d124b964140b](https://kaikki.org/dictionary/English/meaning/v/ve/vertex.html) | E GB、US |
| 16 index | [fdaad92adbfbbd9a](https://en-word.net/api/lemma/index) | [d6d8ad8162e0](https://kaikki.org/dictionary/English/meaning/i/in/index.html) | K 两地共同标注 |
| 17 query | [226405632caf0a74](https://en-word.net/api/lemma/query) | [4de2af4ae916](https://kaikki.org/dictionary/English/meaning/q/qu/query.html) | E GB、US |
| 18 matrix | [a79418c276009f7f](https://en-word.net/api/lemma/matrix) | [688a20c90ff3](https://kaikki.org/dictionary/English/meaning/m/ma/matrix.html) | K 两地共同标注，选其中一组，不排斥其他变体 |
| 19a chosen | [213f4cd309986352](https://en-word.net/api/lemma/chosen) | [428f0e6ea40a](https://kaikki.org/dictionary/English/meaning/c/ch/chosen.html) | K 分别标注 |
| 19b choose | [b914d82832caf63e](https://en-word.net/api/lemma/choose) | [9c6c696db7b4](https://kaikki.org/dictionary/English/meaning/c/ch/choose.html) | K 分别标注 |
| 20a leaf | [42a3992677db82d2](https://en-word.net/api/lemma/leaf) | [d83290b009e9](https://kaikki.org/dictionary/English/meaning/l/le/leaf.html) | K 分别标注 |
| 20b leave | [7d6fdad4f475edde](https://en-word.net/api/lemma/leave) | [f4ea090ebf50](https://kaikki.org/dictionary/English/meaning/l/le/leave.html) | 不列：音频有地域标签，文本 IPA 没有；不听写或移用标签 |

`K` 用 `sounds[].ipa` 和**同一条记录**的 `tags` 对照。英式取 Received Pronunciation（RP）或明确英国标签，美式取 General American（GA）或明确美国标签。同一读音同时标注两地才可以按同一记录填写两栏。只选代表读音，不代表当地唯一读法。词形取同词头的 `forms[].form + tags`，按卡片列出的词性与关系追溯，不将过时、非标准拼写或所有机械比较级一并纳入。

### 反查时容易漏掉的关系

| 选区 | 实查与定位 | 本批处理 |
| --- | --- | --- |
| `vertices`、`indices`、`matrices` | 分别见表内 `vertex`、`index`、`matrix` 的 E 变形及 K 名词 `plural`。 | 上述三个形式均见 E、K。`vertexes`、`indexes`（包括三单）、`matrixes` 只引 K；E 的 `form` 未列出这些规则形式。 |
| `queries` | [E 反查](https://en-word.net/api/lemma/queries)本次无结果；[K 反查 c6e9751f62d0](https://kaikki.org/dictionary/English/meaning/q/qu/queries.html)中 `en-queries-en-noun-FRL2pYtF`、`en-queries-en-verb-x8jv~DYZ`。 | 名词复数、动词第三人称单数都归 `query`，只出一张卡。 |
| `chosen` | E 精确词条为名词；K 的 `en-chosen-en-adj-tCSIGeRf`、`en-chosen-en-adj-7RHLF8xC` 支持形容词，`en-chosen-en-verb-6vb6oFsy` 指向 `choose`。 | 精确词头在前，动词原形仍可选。`en-chosen-en-verb-XnwljvhR` 所指 `chuse` 在 `choose` 的形式表中标为古拼写，本批不另立现代词头。 |
| `leaves` | [E 反查 95737bcce32cebd5](https://en-word.net/api/lemma/leaves)只返回 `leaf` 和 `leave` 的名词变形，无 `leaves` 独立词头；[K 反查 3ec92e69924f](https://kaikki.org/dictionary/English/meaning/l/le/leaves.html)：`en-leaves-en-noun-Gvup9yqN` → `leaf`；`en-leaves-en-verb-j7Qp7m7S`、`en-leaves-en-noun-G74ZLXws`、`en-leaves-en-noun-PWGzuNjg` → `leave`。 | `leaf` 有竞赛义，排在 `leave` 之前。后者合并动词三单与名词复数，休假义可数性见下。 |

**`leaves` 的义项证据。** E 反查中 `leaf` 的 03657552-n、06266806-n、13173519-n 与 `leave` 的 00053917-n、06702859-n、15164090-n 均有 `form: leaves`。其中 15164090-n 直接支持休假义的复数；K 的 `leave` 名词 `en-leave-en-noun-en:holiday` 同时标注 `countable` 和 `uncountable`，且该名词的形式表列出 `leaves`。K 反查的两个名词记录只给 `sense 1`、`sense 2`，不把这些序号直接套到本卡的 g4、g5，也不据此推断哪种用法更常见。

## 3. 专业参考定位

`O` 记录页面显示的更新时间，`A` 记录所查英文题号。卡中的算法解释、用法对比和数字演算属于 `B`；这里仅指明核对依据，不把自编内容归给参考作者。

| 标识 | 页面 | 核对的概念或位置 |
| --- | --- | --- |
| `O.graph` | [图论相关概念](https://oi-wiki.org/graph/concept/) · 2026-12-06 | 点、边、有向与无向、简单图；该页的 path 约定不能强加给所有题目。 |
| `O.tree` | [树基础](https://oi-wiki.org/graph/tree-basic/) · 2026-12-19 | 有根树的孩子与无根树的度，尤其是单点树。 |
| `O.heap` | [二叉堆](https://oi-wiki.org/ds/binary-heap/) · 2026-12-19 | 完全二叉树、堆序和根的极值，不推广到所有堆。 |
| `O.count` | [排列组合](https://oi-wiki.org/math/combinatorics/combination/) · 2026-12-06 | 选取是否计顺序。 |
| `O.perm` | [置换和排列](https://oi-wiki.org/math/permutation/) · 2026-12-19 | 集合到自身的双射，与序列表达的对应。 |
| `O.array` | [数组](https://oi-wiki.org/lang/array/) · 2026-12-06 | 元素访问、C++ 数组下标。 |
| `O.queue` | [队列](https://oi-wiki.org/ds/queue/) · 2026-12-19 | 普通队列、队首队尾与先进先出。 |
| `O.branch` | [分支](https://oi-wiki.org/lang/branch/) · 2026-12-06 | 条件分支、`if` 语句。 |
| `O.shortest` | [最短路](https://oi-wiki.org/graph/shortest-path/) · 2026-12-19 | Bellman–Ford 的边松弛与可达条件。 |
| `O.matrix` | [矩阵](https://oi-wiki.org/math/linear-algebra/matrix/) · 2026-12-19 | 行、列与乘法维数。 |
| `O.seg` | [线段树基础](https://oi-wiki.org/ds/seg/) · 2026-12-19 | 区间查询、修改及区别。 |
| `O.time` | [复杂度简介](https://oi-wiki.org/basic/complexity/) · 2026-12-19 | 输入规模与时间复杂度。 |
| `A.154C` | [AtCoder ABC154 C](https://atcoder.jp/contests/abc154/tasks/abc154_c?lang=en) | 题面标题、限制条件；两两不同是需要判断的性质，不是输入保证。 |
| `A.159A` | [AtCoder ABC159 A](https://atcoder.jp/contests/abc159/tasks/abc159_a?lang=en) | 选两个球，题目明确不计顺序。下标及重复选择的说明为自编，不作为原题条件。 |
| `A.175A` | [AtCoder ABC175 A](https://atcoder.jp/contests/abc175/tasks/abc175_a?lang=en) | `consecutive` 修饰日期，记录中相邻的天数，不可跳过中间的一天。 |
| `A.179B` | [AtCoder ABC179 B](https://atcoder.jp/contests/abc179/tasks/abc179_b?lang=en) | 连续三次的语境；原题用的是 `in a row`，不是 `consecutive` 的直接词例。 |
| `A.225C` | [AtCoder ABC225 C](https://atcoder.jp/contests/abc225/tasks/abc225_c?lang=en) | 矩阵维数、行列编号及元素位置。 |
| `A.283B` | [AtCoder ABC283 B](https://atcoder.jp/contests/abc283/tasks/abc283_b?lang=en) | 题目把修改和读取都称为 `queries`，输出要求只针对其中一类。 |

## 4. 固定版本核对与批次摘要

**审阅对象。** [通用词卡](../../../extensions/becoder.beacon/test/fixtures/dictionary/general.json)、[竞赛义](../../../extensions/becoder.beacon/test/fixtures/dictionary/contest.json)、[来源](../../../extensions/becoder.beacon/test/fixtures/dictionary/sources.json) 按此顺序解析，再对 `JSON.stringify([general, contest, sources])` 的 UTF-8 字节取 SHA-256。摘要标识内容快照，不是发行批准。全部 138 条来源仍为「待复核」。

- **D1.2 内容验收通过（2026-12-26）**：`840428a31b405aeffcf0f5cb378ceab16a9fd901c40f65bde669c57727785e21`。相对上一版只改五个竞赛义、一个通用义、其中一条松弛说明和 B 的标题、版本号。外部来源 ID、版本及对应关系未变。见[六项复核提示](offline-dictionary-samples.md)。
- **D1.1 来源校订 1（历史）**：`0d156bf56d47921def0145341d19df64fa22550bebccd34c84583f9a45aac15d`。当时只修正三处词形归属、四处 OI Wiki 页面标题并补录对照修订号，未改词卡正文。D1.1 的验收和审阅记录不转入 D1.2。

隔离测试沿用编制器和验包器共同拒绝的 `D1.1-test` 标记。该标记不是内容版本；审校以 B 的版本和本节完整摘要为准。

### Open English Wordnet

- [固定提交](https://github.com/globalwordnet/english-wordnet/tree/31eff7383c1e4e23e795047ee6ffa5299cc21155/src/yaml)与 `2026-edition` 标签一致。按 Git 树中的文件标识核对了本批所需的 40 份 YAML，查 `entries-*.yaml` 的词头、词性、义项链接、词形和口音，再从对应词类文件核对定义。23 个逐词响应的摘要前缀与第 2 节记录一致。68 个被引用的 synset 均找到对应词头、词性和相同英文定义。5 组 GB/US 音标逐项相符。对照范围不含整库、二进制发行档或所有可能变形。
- [LICENSE.md](https://github.com/globalwordnet/english-wordnet/blob/31eff7383c1e4e23e795047ee6ffa5299cc21155/LICENSE.md) 的 SHA-256 为 `672cc8b5663e8dc74c4b07a9dcf477193853575b119908fd3dc0aeeb60a9dbbb`；[WNDB_License.txt](https://github.com/globalwordnet/english-wordnet/blob/31eff7383c1e4e23e795047ee6ffa5299cc21155/WNDB_License.txt) 为 `88104f5168235f4d74eda694e9970a30554fa517acfc2b223cc213436c0375c7`。后者明确写的是 **WordNet 3.1，Princeton University，2011**，不能用 3.0 的声明代替。分发候选需保留两方署名、原许可、免责、修改说明及出处，不用 Princeton 名称作推广。

### 英文 Wiktionary 与 Kaikki

用 Wikimedia 版本历史中 **2026-10-01 00:00 UTC 之前最后一版**的 English 节作独立对照，不宣称它就是 Kaikki 转储所用的版次。24 份 Kaikki 响应的摘要前缀均匹配；按词性和关系查到 49 个词形记录的 67 项关系、19 个单独标识的义项或反查记录、14 组同条带地域标注的英美音标。原页正文与形态模板能定位相关字段，但没有重建转储时的模板展开和后处理。`matrix` 的两个地区标签在音标上一级。`path` 保留方括号。无可靠地区标注的 `heap`、`relax`、`leave` 不补音标。

| 词头或反查 | 原页修订（UTC 日期） | 署名入口 | 讨论页核查 |
| --- | --- | --- | --- |
| `graph` | [92927032](https://en.wiktionary.org/w/index.php?title=graph&oldid=92927032#English) · 2026-09-25 | [贡献历史](https://en.wiktionary.org/w/index.php?title=graph&action=history) | [讨论 82757486](https://en.wiktionary.org/w/index.php?title=Talk:graph&oldid=82757486) |
| `edge` | [92954487](https://en.wiktionary.org/w/index.php?title=edge&oldid=92954487#English) · 2026-09-27 | [贡献历史](https://en.wiktionary.org/w/index.php?title=edge&action=history) | [讨论 91582207](https://en.wiktionary.org/w/index.php?title=Talk:edge&oldid=91582207) |
| `heap` | [92984320](https://en.wiktionary.org/w/index.php?title=heap&oldid=92984320#English) · 2026-09-29 | [贡献历史](https://en.wiktionary.org/w/index.php?title=heap&action=history) | 未建页 |
| `permutation` | [90383872](https://en.wiktionary.org/w/index.php?title=permutation&oldid=90383872#English) · 2026-05-01 | [贡献历史](https://en.wiktionary.org/w/index.php?title=permutation&action=history) | [讨论 33281308](https://en.wiktionary.org/w/index.php?title=Talk:permutation&oldid=33281308) |
| `constraint` | [90939209](https://en.wiktionary.org/w/index.php?title=constraint&oldid=90939209#English) · 2026-05-25 | [贡献历史](https://en.wiktionary.org/w/index.php?title=constraint&action=history) | [讨论 95418114](https://en.wiktionary.org/w/index.php?title=Talk:constraint&oldid=95418114) |
| `algorithm` | [92747869](https://en.wiktionary.org/w/index.php?title=algorithm&oldid=92747869#English) · 2026-09-21 | [贡献历史](https://en.wiktionary.org/w/index.php?title=algorithm&action=history) | [讨论 67180768](https://en.wiktionary.org/w/index.php?title=Talk:algorithm&oldid=67180768) |
| `array` | [92747803](https://en.wiktionary.org/w/index.php?title=array&oldid=92747803#English) · 2026-09-21 | [贡献历史](https://en.wiktionary.org/w/index.php?title=array&action=history) | [讨论 17323855](https://en.wiktionary.org/w/index.php?title=Talk:array&oldid=17323855) |
| `queue` | [92307828](https://en.wiktionary.org/w/index.php?title=queue&oldid=92307828#English) · 2026-08-25 | [贡献历史](https://en.wiktionary.org/w/index.php?title=queue&action=history) | [讨论 85706292](https://en.wiktionary.org/w/index.php?title=Talk:queue&oldid=85706292) |
| `path` | [92749606](https://en.wiktionary.org/w/index.php?title=path&oldid=92749606#English) · 2026-09-21 | [贡献历史](https://en.wiktionary.org/w/index.php?title=path&action=history) | [讨论 50092291](https://en.wiktionary.org/w/index.php?title=Talk:path&oldid=50092291) |
| `statement` | [91311261](https://en.wiktionary.org/w/index.php?title=statement&oldid=91311261#English) · 2026-06-17 | [贡献历史](https://en.wiktionary.org/w/index.php?title=statement&action=history) | [讨论 93441224](https://en.wiktionary.org/w/index.php?title=Talk:statement&oldid=93441224) |
| `distinct` | [93131353](https://en.wiktionary.org/w/index.php?title=distinct&oldid=93131353#English) · 2026-09-30 | [贡献历史](https://en.wiktionary.org/w/index.php?title=distinct&action=history) | [讨论 63480217](https://en.wiktionary.org/w/index.php?title=Talk:distinct&oldid=63480217) |
| `consecutive` | [92306846](https://en.wiktionary.org/w/index.php?title=consecutive&oldid=92306846#English) · 2026-08-25 | [贡献历史](https://en.wiktionary.org/w/index.php?title=consecutive&action=history) | 未建页 |
| `relax` | [92958583](https://en.wiktionary.org/w/index.php?title=relax&oldid=92958583#English) · 2026-09-27 | [贡献历史](https://en.wiktionary.org/w/index.php?title=relax&action=history) | [讨论 90018784](https://en.wiktionary.org/w/index.php?title=Talk:relax&oldid=90018784) |
| `umbrella` | [92554758](https://en.wiktionary.org/w/index.php?title=umbrella&oldid=92554758#English) · 2026-09-12 | [贡献历史](https://en.wiktionary.org/w/index.php?title=umbrella&action=history) | [讨论 71313056](https://en.wiktionary.org/w/index.php?title=Talk:umbrella&oldid=71313056) |
| `vertex` | [93132431](https://en.wiktionary.org/w/index.php?title=vertex&oldid=93132431#English) · 2026-09-30 | [贡献历史](https://en.wiktionary.org/w/index.php?title=vertex&action=history) | [讨论 2397875](https://en.wiktionary.org/w/index.php?title=Talk:vertex&oldid=2397875) |
| `index` | [93137481](https://en.wiktionary.org/w/index.php?title=index&oldid=93137481#English) · 2026-09-30 | [贡献历史](https://en.wiktionary.org/w/index.php?title=index&action=history) | [讨论 93530100](https://en.wiktionary.org/w/index.php?title=Talk:index&oldid=93530100) |
| `query` | [92548609](https://en.wiktionary.org/w/index.php?title=query&oldid=92548609#English) · 2026-09-11 | [贡献历史](https://en.wiktionary.org/w/index.php?title=query&action=history) | [讨论 58123704](https://en.wiktionary.org/w/index.php?title=Talk:query&oldid=58123704) |
| `matrix` | [93020297](https://en.wiktionary.org/w/index.php?title=matrix&oldid=93020297#English) · 2026-09-29 | [贡献历史](https://en.wiktionary.org/w/index.php?title=matrix&action=history) | [讨论 36175684](https://en.wiktionary.org/w/index.php?title=Talk:matrix&oldid=36175684) |
| `chosen` | [91779887](https://en.wiktionary.org/w/index.php?title=chosen&oldid=91779887#English) · 2026-08-02 | [贡献历史](https://en.wiktionary.org/w/index.php?title=chosen&action=history) | 未建页 |
| `choose` | [92752261](https://en.wiktionary.org/w/index.php?title=choose&oldid=92752261#English) · 2026-09-21 | [贡献历史](https://en.wiktionary.org/w/index.php?title=choose&action=history) | [讨论 85506882](https://en.wiktionary.org/w/index.php?title=Talk:choose&oldid=85506882) |
| `leaf` | [92941772](https://en.wiktionary.org/w/index.php?title=leaf&oldid=92941772#English) · 2026-09-26 | [贡献历史](https://en.wiktionary.org/w/index.php?title=leaf&action=history) | [讨论 80911883](https://en.wiktionary.org/w/index.php?title=Talk:leaf&oldid=80911883) |
| `leave` | [92955413](https://en.wiktionary.org/w/index.php?title=leave&oldid=92955413#English) · 2026-09-27 | [贡献历史](https://en.wiktionary.org/w/index.php?title=leave&action=history) | [讨论 85506607](https://en.wiktionary.org/w/index.php?title=Talk:leave&oldid=85506607) |
| `leaves` | [92810453](https://en.wiktionary.org/w/index.php?title=leaves&oldid=92810453#English) · 2026-09-24 | [贡献历史](https://en.wiktionary.org/w/index.php?title=leaves&action=history) | 未建页 |
| `queries` | [75300648](https://en.wiktionary.org/w/index.php?title=queries&oldid=75300648#English) · 2023-07-20 | [贡献历史](https://en.wiktionary.org/w/index.php?title=queries&action=history) | 未建页 |

- 转储日期当天另有 `index` 93296348（派生词列表）、`matrix` 93350173 和 93350186（拉丁语词源）三笔修订；与所选版本比对，未涉及本批使用的字段。核查范围是各页近期历史、选定版源文、API 许可栏及上表讨论页，非逐版权属调查。`permutation` 讨论中的旧版权争议指向音乐义；本批不用该义或其例句。`statement`、`distinct`、`umbrella`、`index`、`choose`、`leaf`、`leave` 另列旧词典参考，不能由此推定整页无条件可用。
- 59 个通用义中，49 个只引 E，5 个兼引 E、K，另 5 个只引 K：`constraint.g1`、`path.g3`、`query.g3`、`chosen.g1`、`chosen.g2`。此处不计 B 的中文改写。这些字段在 D1.3 另按固定修订定位，历史 K 记录不改动。

### D1.2 验收后的原页复核（2026-12-26）

按上表的 22 个词头修订号，读取 Wikimedia 返回的对应版本 HTML（如 [queue](https://api.wikimedia.org/core/v1/wiktionary/en/revision/92307828/with_html)）。只检查 English 节，核实词头、修订号和许可栏，再比对词形标签与音标所在条目的地域标签。另两页 `leaves`、`queries` 是反查依据，不计入本次 22 页。

- **词形**：20 张有词形的卡共 49 条记录、67 项语法关系，均能在对应词头的渲染结果中找到。逐关系检查，未将 `indexes` 的复数和动词三单合并成一次命中；`queuing`、`queueing` 两种拼写均有依据。
- **音标**：本批引用 K 的 14 组英美音标共 28 个字段，均找到相同音标和相应地域标签。`matrix` 采用上级列表的共同地域标注，`path` 核对标明口音的方括号音值。另 5 组据 E，未纳入本次计数。
- **范围**：这是指定修订的本次渲染结果，不是 2026-10-01 转储或当时所有模板版本的重建。它支持直接按原页重新编制的可行性，不改变已验收快照的 K 归属，不证明相关中文改写、外部导入内容或整库可直接分发。

## 5. D1.3 来源重编候选（2026-12-26）

`D1.3-r1` 内容 SHA-256：`f0e1fc05fafe84797bdafc6cf4efa4de61521f59f34351ecdea490e63e44f3ac`，计算方法同第 4 节。它是独立的本地审阅候选，不在发行目录，也不替换已验收的 `D1.2-r1`。**许可路线已确认。已收到本版 38 项通过记录，未获分发批准。** 采用[独立词典方案](offline-dictionary-attribution.md)：BeCoder 有权授权的词典自编和改编内容采用 CC BY-SA 4.0；不改变上游或软件源码许可。

- **E（78 条）**：依据第 1 节固定提交的 68 条 synset 及 10 条词头记录，不以可变的在线接口作为版本。`leaves` 的两种名词复数分别据 `leaf`、`leave` 的词头字段核对，不再用一个反查接口合并记录。5 组地域音标按 GB、US 读出。词头的 `form` 用于核对拼写，不替代语法关系。
- **W（52 条）**：12 处语义依据、20 份词头变化、14 份音标和 6 项反查。直接查看第 4 节 24 个修订的英文源文，结合其中 22 页已按样本筛选的渲染证据，按语法和地域标签选取 67 项词形关系、28 个地域音标字段。反查 `queries` 的两种关系、`chosen` 作为 `choose` 的过去分词、`leaves` 的两种复数来源和动词三单。不重建历史模板，不将 Kaikki 提取结果作为本批字段来源。
- **B、O、A（1、12、6 条）**：保留 BeCoder 编写的中文、搭配、辨析、算例及双语例句；OI Wiki 与 AtCoder 只作概念和语境参考。来源及修改说明与正文分开核对。

`D1.3-r1` 候选包的 `references.tsv` 对应 149 个来源 ID；`changes.tsv` 对比 219 组字段引用，其中 75 组的 ID 列表有变。相同 ID 的版本、署名或许可说明也可能已更新。`fields.tsv` 逐项对应 67 个词形关系和 38 个音标字段；`wiki-pages.json` 记录贡献历史、讨论页、修订与摘要。`meanings.tsv` 中的 12 处语义依据如下。行号按对应修订的原始 wikitext 计算，截去 `==English==` 后该行的剩余部分为第 1 行。

| 字段 | English 分节定位 | 采用范围 |
| --- | --- | --- |
| `constraint.g1`、`constraint.c1` | 90939209 · L18、L27 | 一般限制与数学中的解约束分开；判断任务与构造要求的对比为自编 |
| `heap.c1` 辨析 | 92984320 · L29 | 动态分配的内存；不是二叉堆的顺序定义 |
| `permutation.g1` | 90383872 · L21 | 排列的结果；过程义另据 E |
| `path.g3` | 92749606 · L40 | 文件系统定位；绝对、相对路径的说明为自编 |
| `distinct.g1` | 93131353 · L20 | 差异义及 `from` 的用法 |
| `query.g2`、`query.g3` | 92548609 · L139、L145；L143 | 询问与数据库查询归入前者，质疑单列 |
| `chosen.g1`、`chosen.g2` | 91779887 · L23、L26 | 两个独立形容词义；过去分词另查 L17 |
| `leave.g4`、`leave.g5` | 92955413 · L503、L505；L508 | 休假和相应名词用法；许可义保留旧式或法律用语限制 |

## 6. 逐项记录与措辞复核（2026-12-26）

按 `BeCoder-editorial/1` 的批次、内容摘要和项目 ID 核对导出文件。下表是历史记录摘要，原始文件单独保存在本地，不随候选或产品分发。未记录的项目不推定通过。

| 快照 | 有记录的词卡 | 义项 | 整卡附项 |
| --- | --- | --- | --- |
| `D1.2-r1` | `permutation`、`constraint`、`consecutive`、`relax`、`choose`、`leave` | 20 通过，`relax.c1` 需修改 | 6 通过 |
| `D1.3-r1` | `heap`、`permutation`、`constraint`、`path`、`distinct`、`query`、`chosen`、`leave` | 30 通过，包含第 5 节全部 12 处原页语义依据所在义项 | 8 通过 |

D1.3-r1 的第一次导出为空，另一次导出有 38 项。两版非空记录在 `permutation`、`constraint`、`leave` 上重叠 14 项。按 ID 去重仅说明 11 张卡的 51 项有历史记录，另 11 张卡的 52 项无记录；不能把不同快照的结论合并成批准清单。

**`D1.3-r2` 入库版本。** 内容 SHA-256：`eb526a6575204d7f50ba3fe6c26ea029b77446f51af0ab9bd4a93bea658b6326`。按 D1.2 的意见将 `relax.c1` 末句中的「把较小的值记为 d[v]」改为「把较小的值赋值给 d[v]」。有限值条件、无穷大时跳过、9 变 7 和 6 不变的算例以及公式均保留。除该处正文和 B 的版本号外，三份内容文件与 D1.3-r1 一致。`changes.tsv` 本次以 D1.3-r1 为基准，219 组来源 ID 列表均未变。旧结论仅供对照，本版由负责人按批次授权，没有将旧记录转为新稿的逐项结论。

**来源初筛。** `source-check.tsv` 逐页列出 24 个固定修订、52 条 W 记录选用的 70 个不同源文行及例外线索。选中行未检出所查的外链、引文、媒体或参考模板标记。例如 `relax` 只取 L15 的词形，不取 L30 的引文。每页核对了近期 20 条历史中的修订位置，取证时有 19 个讨论页，另 5 个未建页。这些检查不覆盖全部导入历史或模板展开，不能代替第三方条件复核。

## 7. 入库与对外分发

负责人明确无需人工逐项审阅，允许直接入库并继续开发。首批 22 个词头（其中 19 个有竞赛义）已进入[正式数据目录](../../../extensions/becoder.beacon/dictionary-src/)。[批次记录](../../../extensions/becoder.beacon/dictionary-src/review.json)以 `project-owner` 标明授权方式，绑定内容与许可摘要，范围为 `development-only`。不补写审校人或旧稿缺失的结论。后续变更仍须更新对应证据、摘要和回归用例。

对外分发前仍须按[许可核对](offline-dictionary-attribution.md)核对导入例外、声明及共享范围，单独记录分发决定，并验证最终产物。开发构建不是桌面或发行验收。

## 8. D9.1-r1 · 题面阅读（2026-12-26）

内容 SHA-256：`16c0dbcc52f57909901bbaf8642a53c2a9008299cc536f6a4b97f4982a5e4a0a`，计算方法同第 4 节。保留 D1.3-r2 全部词卡和外部来源，更新 B 的批次信息。新增 53 个词头，均有通用义、竞赛义和双语例句。按负责人授权直接入库，不将旧版审阅记录计作本版的逐项审阅。

| 主题 | 新增词头 |
| --- | --- |
| 读写与整数 | `input`、`output`、`print`、`read`、`integer`、`positive`、`negative`、`zero`、`even`、`odd` |
| 运算与极值 | `multiple`、`divisor`、`remainder`、`sum`、`product`、`difference`、`maximum`、`minimum` |
| 计数与范围 | `sequence`、`element`、`length`、`adjacent`、`pair`、`count`、`equal`、`exactly`、`least`、`most`、`range`、`inclusive`、`interval` |
| 字符与次序 | `string`、`character`、`digit`、`prefix`、`suffix`、`substring`、`subsequence`、`contiguous`、`strictly`、`increasing`、`decreasing` |
| 操作与判断 | `swap`、`operation`、`replace`、`remove`、`insert`、`reverse`、`determine`、`possible`、`satisfy`、`increase`、`decrease` |

[通用词条](../../../extensions/becoder.beacon/dictionary-src/general.json)共 194 个义项、144 组例句、155 条词形和 218 项语法关系。[竞赛词条](../../../extensions/becoder.beacon/dictionary-src/contest.json)共 75 个义项、161 个搭配和 9 个公式。211 个单词索引键包含同形合并和变形，不含 `more positive` 等多词形式。`least`、`most` 的词卡讲解 `at least`、`at most`，不将这些短语计为词头。

[来源表](../../../extensions/becoder.beacon/dictionary-src/sources.json)共 398 条。新增 249 条来源 ID，按实际用途记录：

- **E 新增 163 条。** 仍用第 1 节固定的 OEWN 版本。新增 135 个通用义按词头、词性和具体 synset 定位，另按 GB、US 标签取音标。例如 `increase` 区分两个动词义 `00156409-v`、`00153083-v` 和名词增量 `05116247-n`。
- **W 新增 65 条。** 检查 53 个词头的英文分节，实际采用其中 49 个指定修订的词形或地域音标；每条记录给出 `oldid`、修订日期和贡献历史入口。`read` 保留原形、过去式、过去分词及读音区别。新增 32 张卡有两地音标，`integer` 仅有美音，另 20 张本次未采用音标。全库为 51 张双地区、1 张单地区、23 张不显示。当时的逐行初筛仅针对原 24 页。后续全量核对见第 10 节。
- **O 新增 5 条、A 新增 16 条。** OI Wiki 用于核对数论、前缀和、字符串、单调子序列和反转操作，AtCoder 用于核对英文题面语境。记录页面地址和核对批次，不将网页日期当作固定源码修订。新增搭配、例句和公式均为 BeCoder 自编。

## 9. D9.2-r1 · 跨主题扩库（2026-12-27）

内容 SHA-256：`c4076a0c4cee120f59a6b68865bd036bddf185a9aa8e23a2c9e2f677b74834dd`，计算方法同第 4 节。保留 D9.1 的 75 张词卡和 397 条外部来源，更新 B 的版本信息。新增 446 个词头，每个都有通用义、竞赛义、搭配和原创双语例句。负责人授权直接入库，按来源记录核对、分组复查并修订；不把自动检查记作逐条人工签名或发行批准。[批次记录](../../../extensions/becoder.beacon/dictionary-src/review.json)仍限 `development-only`。

| 编写分组 | 数量 | 新增词头 |
| --- | ---: | --- |
| 数学、集合与概率 | 58 | `number`、`natural`、`rational`、`real`、`decimal`、`fraction`、`numerator`、`denominator`、`quotient`、`prime`、`factor`、`composite`、`divide`、`divisible`、`division`、`multiply`、`multiplication`、`addition`、`subtract`、`subtraction`、`arithmetic`、`power`、`exponent`、`square`、`cube`、`absolute`、`value`、`modulus`、`equation`、`equality`、`inequality`、`expression`、`formula`、`variable`、`constant`、`linear`、`polynomial`、`solution`、`round`、`ratio`、`average`、`mean`、`median`、`probability`、`random`、`event`、`expectation`、`independent`、`factorial`、`combination`、`subset`、`union`、`intersection`、`set`、`finite`、`infinite`、`infinity`、`parity` |
| 几何、坐标与网格 | 58 | `point`、`line`、`segment`、`ray`、`angle`、`axis`、`coordinate`、`plane`、`horizontal`、`vertical`、`parallel`、`perpendicular`、`distance`、`direction`、`clockwise`、`rotation`、`rotate`、`reflect`、`symmetry`、`symmetric`、`center`、`circle`、`radius`、`diameter`、`tangent`、`arc`、`triangle`、`rectangle`、`polygon`、`convex`、`hull`、`boundary`、`inside`、`outside`、`area`、`perimeter`、`volume`、`side`、`diagonal`、`slope`、`cross`、`dot`、`vector`、`collinear`、`lattice`、`dimension`、`row`、`column`、`grid`、`cell`、`board`、`step`、`move`、`turn`、`obstacle`、`wall`、`overlap`、`intersect` |
| 图与网络 | 56 | `tree`、`node`、`root`、`branch`、`parent`、`child`、`ancestor`、`descendant`、`sibling`、`depth`、`height`、`level`、`forest`、`weight`、`weighted`、`directed`、`connect`、`connected`、`component`、`isolated`、`bridge`、`cycle`、`circuit`、`loop`、`chain`、`walk`、`trail`、`route`、`reach`、`reachable`、`visit`、`traversal`、`traverse`、`source`、`sink`、`flow`、`capacity`、`cost`、`network`、`matching`、`match`、`complete`、`simple`、`dense`、`sparse`、`cut`、`color`、`bipartite`、`planar`、`neighbor`、`breadth`、`order`、`enter`、`exit`、`assign`、`destination` |
| 数据结构与操作 | 54 | `stack`、`list`、`table`、`container`、`map`、`key`、`dictionary`、`collection`、`priority`、`front`、`back`、`push`、`pop`、`empty`、`full`、`size`、`position`、`sorted`、`sort`、`search`、`binary`、`balance`、`balanced`、`split`、`merge`、`join`、`combine`、`unite`、`group`、`partition`、`block`、`bucket`、`hash`、`collision`、`update`、`add`、`delete`、`reset`、`build`、`initialize`、`store`、`access`、`return`、`find`、`version`、`dynamic`、`static`、`frequency`、`occurrence`、`repeat`、`copy`、`unique`、`compress`、`compression` |
| 算法、证明与复杂度 | 56 | `complexity`、`time`、`space`、`memory`、`efficient`、`optimal`、`optimize`、`optimization`、`maximize`、`minimize`、`greedy`、`recursive`、`recursion`、`iteration`、`iterate`、`enumerate`、`enumeration`、`simulate`、`simulation`、`construct`、`construction`、`strategy`、`decision`、`state`、`transition`、`initial`、`final`、`target`、`base`、`case`、`result`、`answer`、`candidate`、`feasible`、`impossible`、`necessary`、`sufficient`、`condition`、`bound`、`limit`、`proof`、`prove`、`induction`、`invariant`、`contradiction`、`equivalence`、`equivalent`、`monotone`、`monotonic`、`logarithmic`、`exponential`、`exhaustive`、`evaluate`、`calculate`、`compute`、`compare` |
| 编程语言与字符串 | 56 | `program`、`code`、`language`、`function`、`argument`、`parameter`、`call`、`declaration`、`declare`、`define`、`definition`、`local`、`global`、`scope`、`class`、`object`、`member`、`method`、`type`、`operator`、`operand`、`assignment`、`execute`、`execution`、`compile`、`compiler`、`error`、`exception`、`overflow`、`precision`、`accuracy`、`double`、`bit`、`byte`、`shift`、`mask`、`carry`、`text`、`symbol`、`alphabet`、`letter`、`lowercase`、`uppercase`、`blank`、`separator`、`format`、`file`、`standard`、`stream`、`end`、`token`、`pattern`、`concatenate`、`palindrome`、`bracket`、`parenthesis` |
| 题面阅读与指令 | 53 | `problem`、`task`、`test`、`sample`、`example`、`data`、`consist`、`include`、`exclude`、`given`、`give`、`guarantee`、`ensure`、`allow`、`require`、`required`、`ask`、`decide`、`report`、`represent`、`denote`、`describe`、`specify`、`follow`、`first`、`last`、`next`、`previous`、`current`、`original`、`total`、`different`、`same`、`arbitrary`、`particular`、`respectively`、`otherwise`、`exist`、`existence`、`single`、`twice`、`once`、`perform`、`apply`、`obtain`、`form`、`make`、`produce`、`select`、`pick`、`provide`、`receive`、`arrange` |
| 竞赛、交互与评测 | 55 | `contest`、`competition`、`judge`、`submission`、`submit`、`score`、`penalty`、`participant`、`team`、`player`、`game`、`win`、`lose`、`draw`、`tie`、`winner`、`opponent`、`rule`、`second`、`minute`、`hour`、`day`、`status`、`accepted`、`wrong`、`correct`、`partial`、`executable`、`checker`、`interactive`、`interaction`、`flush`、`request`、`response`、`hidden`、`communicate`、`evaluation`、`exceed`、`fail`、`pass`、`attempt`、`success`、`successful`、`contestant`、`challenge`、`difficulty`、`rating`、`reward`、`performance`、`resource`、`system`、`implementation`、`practice`、`training`、`tournament` |

[通用词条](../../../extensions/becoder.beacon/dictionary-src/general.json)有 **521 个不同词头**，共 1335 个通用义、590 组双语例句、939 条词形、1316 项语法关系。[竞赛词条](../../../extensions/becoder.beacon/dictionary-src/contest.json)有 **518 个不同词头**，共 521 个竞赛义、1053 个搭配、24 个公式。`umbrella`、`chosen`、`leave` 只有通用义，不计入 518。去重后可查 1429 个单词拼写，原有 211 个拼写对应的词头及语法关系未变。新增的多候选拼写为 `weighted`、`connected`、`matching`、`sorted`、`balanced`、`given`、`required`；例如 `given` 先显示独立词头，也能切换到 `give` 的过去分词。

当时的来源表有 2350 条记录，其中本批新增 1952 条。记录按来源 ID 计，不等于独立页面数。

- **E 新增 1306 条。** 对照第 1 节固定的 OEWN 源码，按词头、词性和 synset 核对新增 1141 个通用义。英文义项用来限定词义，中文由 BeCoder 编写。竞赛义引用 E 时，E 只支持对应词义，具体读题方法与算例为自编内容。
- **O 新增 103 条，A 未增加。** 依据 [OI Wiki 固定源码](https://github.com/OI-wiki/OI-wiki/tree/491e4efd85c8169f376afe351257de132caf5ffd/docs)核对 292 个竞赛义所用的术语与条件。每条来源列出文档和对应义项标识；不收录文章正文、图或代码。新搭配、例句和公式均为自编。
- **W 新增 543 条。** 核对 446 个英文词头所在的指定修订，采用其中 404 页的词形或音标。其余 42 页未采用字段，不列为来源。使用的每条记录包含 `oldid`、日期和贡献历史。词形依词性及原页语法标签选取，不以机械增删后缀补齐。音标仅采用 OEWN 的 GB、US 或英文 Wiktionary 中明确的地区标签；无法区分词性读音时宁缺不补。全库 329 张卡有两地音标，27 张仅一地，165 张不显示。第 6 节初筛不覆盖新增页。后续核对如下。

## 10. D9.2-r2 · 逐页许可核对（2026-12-27）

只修改来源说明、许可状态和批次记录，不改 `general.json`、`contest.json`、四份许可原文或软件版本。内容 SHA-256：`f5b8e284fc374e912b798300b81e939118d31ac46b2be86052179862c3d935ea`；许可映射 SHA-256：`67b5a8cac905f8566f7ccff3c16af7b6a9f46e03eb305efb42b779484fd0953d`。上节摘要对应旧批次，不能用旧 Stage 证明新声明已随包交付。

本次核对覆盖前述 24 + 49 + 404 个指定修订。660 条记录中 657 条按所选字段保留原署名，1 条追加英文 Wikipedia 贡献者，2 条音标保留分发阻断。没有用挂名来源替换实取来源。方法、例外和不可见范围见[署名与许可核对](offline-dictionary-attribution.md)。

## 11. D9.2-r3 · 删除两组无充分依据的音标（2026-12-27）

按负责人决定，移除 `consecutive` 和 `transition` 的英美音标及其来源 `W.consecutive.ipa`、`W.transition.ipa`。前者不再引用英文 Wiktionary，后者保留 `W.transition.forms`。不替换依据、不改中文释义、竞赛义、例句或词形。327 张词卡有两地音标，27 张仅一地，167 张不显示音标。

[正式来源表](../../../extensions/becoder.beacon/dictionary-src/sources.json)保留 2348 条来源。现行[逐修订台账](offline-dictionary-revisions.json)覆盖 476 个修订、658 条 W 来源、1163 处引用，保留对英文 Wikipedia 贡献者的追加署名。四份许可原文未变，B 的修改说明补明选编与数据库权利范围。内容 SHA-256：`bb6daad1881269580162cee9d250ebe5bca0c7ae4f8e7276225beba3cf53b8b1`；许可映射 SHA-256：`67b5a8cac905f8566f7ccff3c16af7b6a9f46e03eb305efb42b779484fd0953d`。本批最初仅批准入库。2026-12-27 负责人另行批准此快照同步至 main 并随 BeCoder 2.5.0 分发。2026-12-28 负责人单独批准相同摘要的快照随 BeCoder 2.5.1 分发。2026-12-29 负责人另行批准同一快照随 BeCoder 2.5.2 安装包分发。2026-12-31 负责人另行批准同一快照随 BeCoder 2.5.3 安装包分发。2026-12-31 负责人另行批准同一快照随 BeCoder 2.5.4 安装包分发。五次均不单独发布词库。见[批次记录](../../../extensions/becoder.beacon/dictionary-src/review.json)。
