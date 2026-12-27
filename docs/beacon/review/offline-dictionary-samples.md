# BeCoder Dictionary · 20 个真实查询样本

2026-12-26 · [专项设计 §2、§6](../../superpowers/specs/2026-12-26-beacon-offline-dictionary-design.md) · [来源、版本及分发条件](offline-dictionary-sources.md) · [实施计划 D1](../../superpowers/plans/2026-12-26-beacon-offline-dictionary.md)

**此页保留 D1.2 验收稿，不代表当前程序中的逐字内容。** BeCoder 2.5.0 的本地词库采用 [D9.2-r3](offline-dictionary-sources.md)，共 521 张词卡，其中 518 张有竞赛义；以下 K 标记仍表示旧稿的取材路径。20 个选区对应 22 张词卡。前 18 项各一张；第 19、20 项各两张，先列默认项，再列可切换项。只读词卡时可略过末尾的「核对」行。

- 保留选区原样。小标题的规范拼写就是本批 `headwordId`。候选切换后，音标、解释和例句一律属于当前词头，不能附给另一候选。单候选不需要切换器。
- 每卡专业义、通用义分别按出现顺序编号 `c1`、`c2` 和 `g1`、`g2` 等；完整 `senseId` 为词头加编号，例如 `statement.c2`。编号和核对行是审阅标记，不是给学生显示的字段。
- **出处**：`E` = Open English Wordnet；`K` = 经 Kaikki 查阅的英文 Wiktionary；`O` = OI Wiki；`A` = AtCoder。每卡按词头对应[逐词记录](offline-dictionary-sources.md)，`E` 后为 synset，`K` 后为义项编号或字段。`B` = BeCoder 根据所列依据编写的中文和专业讲解；全篇搭配、辨析、算例、双语例句均为本批自编，不是外部原例。除另注外，词形据本词头 K `forms`，原选词的特殊关系另见来源表的反查记录。
- **审校状态**：2026-12-26，负责人已审阅并验收 `D1.2` 内容，包括六处精修。审阅批次 `D1.2-r1` 对应[本次内容摘要](offline-dictionary-sources.md)。本稿由 AI 辅助起草。后续收到 6 张卡的逐项记录：20 义及 6 组附项通过，`relax.c1` 需修改。此页保留原文；[D1.3-r2](offline-dictionary-sources.md)已按意见修改并按批次入库，不要求补签。缺少可靠地域标注的 IPA 直接省略，原因不放在学生词卡中。

## 01 · `graph`

### graph · 默认，精确命中

英 /ɡɹɑːf/　美 /ɡɹæf/

**算法竞赛释义**

1. **图**：用顶点表示对象，用边表示对象之间的关系。边有方向时，能从甲到乙不代表能从乙到甲。只给出顶点和边的列表，也可以描述一张图，不必画出图形。

`directed graph` 有向图 · `undirected graph` 无向图 · `weighted graph` 带权图

**通用释义**

1. **名词**　图表。把数据或它们之间的关系画出来，让人看出变化趋势或差异。例如折线图可以表示气温如何随时间变化。
2. **动词**　把数据或函数画成图；也可指按坐标把某些点标在图上。

**词形**　复数、动词三单 graphs；过去式、过去分词 graphed；现在分词 graphing。

**例句**

- Each station is a vertex in the graph. — 每座车站在图中都用一个顶点表示。
- We graphed the temperature over a week. — 我们把一周内的气温变化画成了图。

**核对**　c1：O.graph；g1：E 07012462-n、07012937-n；g2：E 01758945-v、01759135-v；IPA：E。

## 02 · `edge`

### edge · 默认，精确命中

英 /ɛd͡ʒ/　美 /ɛd͡ʒ/

**算法竞赛释义**

1. **边**：图中表示两个端点之间关系的对象。有向边要分起点和终点；边权可以表示路程、费用等。两个端点之间是否允许多条边，要读题目对图的限定。

`add an edge` 加一条边 · `edge weight` 边权 · `outgoing edge` 出边

**通用释义**

1. **名词**　边缘，物体表面到此为止的地方；指刀具时，也可指用来切割的刃。
2. **名词**　略占上风的优势。`have an edge over` 表示比某人或某物稍胜一筹。
3. **动词**　缓慢地、一点一点地移动，常与 `toward`、`away` 等方向词连用。

**词形**　复数、动词三单 edges；过去式、过去分词 edged；现在分词 edging。

**例句**

- Add an edge from vertex 2 to vertex 5. — 从顶点 2 向顶点 5 加一条有向边。
- She moved the cup away from the edge of the desk. — 她把杯子从桌沿往里挪了挪。

**核对**　c1：O.graph；g1：E 03269453-n、03269047-n；g2：E 05166240-n；g3：E 02076429-v；IPA：K。

## 03 · `heap`

### heap · 默认，精确命中

**算法竞赛释义**

1. **堆**：一种便于取出极值的数据结构。常见的二叉堆是一棵完全二叉树。小根堆中每个父节点的值都不大于其孩子的值，所以根最小；大根堆则相反。兄弟节点之间不要求有序。

`min-heap` 小根堆 · `max-heap` 大根堆 · `binary heap` 二叉堆

**辨析**　`heap memory` 指动态分配内存所用的堆区，不是这里维护极值的堆。

**通用释义**

1. **名词**　一堆，许多东西堆叠在一起形成的整体，常指没有整齐码放的一堆东西。
2. **名词**　大量，很多。口语里 `heaps of` 可以形容有很多事物，未必真的堆在一起。
3. **动词**　把东西堆起或往某处堆放，常用 `heap ... on ...`。

**词形**　复数、动词三单 heaps；过去式、过去分词 heaped；现在分词 heaping。

**例句**

- The smallest key is at the root of the min-heap. — 小根堆中最小的键在根节点上。
- A heap of wet clothes lay on the floor. — 地板上有一堆湿衣服。

**核对**　c1：O.heap；堆内存辨析：K `en-heap-en-noun-JIGJtNPf`；g1：E 07978094-n；g2：E 13796604-n；g3：E 01506036-v。

## 04 · `permutation`

### permutation · 默认，精确命中

英 /ˌpɜː.mjʊˈteɪ.ʃən/　美 /ˌpɝ.mjʊˈteɪ.ʃ(ə)n/

**算法竞赛释义**

1. **排列**：把给定元素按某种顺序排成一列。A、B、C 的全排列中，ABC 和 BAC 是两种不同的排列。重排数组时，每个值的出现次数不变，例如 `[1, 1, 2]` 可以排成 `[1, 2, 1]`。若题目指定数组是 1 到 n 的排列，则数组长度为 n，且 1 到 n 中的每个整数都恰好出现一次。
2. **置换**：把集合中的每个元素一一对应到这个集合本身。若约定第 i 项是 i 的去向，`[2, 3, 1]` 就表示 1 → 2、2 → 3、3 → 1。

`a permutation of the array` 原数组的一种重排 · `apply a permutation` 施加一次置换

**通用释义**

1. **名词**　排列方式，指同一批事物可能排出的某一种次序；也可以指把它们重新排列的过程。

**词形**　复数 permutations。

**例句**

- Is CAB a permutation of ABC? — CAB 是 ABC 的一种排列吗？
- We tried several permutations of the seating order. — 我们试了几种不同的座次排法。

**核对**　c1：O.count，重排与重复值示例由 B 自编；c2：O.perm；g1：E 00340472-n、00871990-n，K `en-permutation-en-noun-xhLS8PY4`；IPA：K。

## 05 · `constraint`

### constraint · 默认，精确命中

英 /kənˈstɹeɪnt/　美 /kənˈstɹeɪnt/

**算法竞赛释义**

1. **约束条件**：题面 `Constraints` 一节常给出输入限制，如 `1 ≤ n ≤ 1000`。若题目保证元素两两不同，就可以直接利用这一点。若题目要你判断元素是否两两不同，就不能先假定它成立。若要求构造一个元素两两不同的数组，这个条件约束的是你的答案。

`input constraints` 输入限制 · `satisfy a constraint` 满足一项约束 · `time constraint` 时间限制

**通用释义**

1. **名词**　限制，制约可选范围或行动自由的条件。常用 `a constraint on ...` 指某件事受到的限制。
2. **名词**　约束力，迫使人不能随意行动的力量；也可指限制身体或物体活动的装置。

**词形**　复数 constraints。

**例句**

- The constraints allow two tasks to start at the same time. — 按照这些限制，两个任务可以同时开始。
- Cost was the main constraint on our plans. — 费用是我们制订计划时面临的主要限制。

**核对**　c1：A.154C（待判断性质；输入限制数值、假设和构造情境由 B 自编）、K `en-constraint-en-noun-puByoYhc`；g1：K `en-constraint-en-noun-LhdEDIjm`；g2：E 01152116-n、04088956-n；IPA：K。

## 06 · `algorithm`

### algorithm · 默认，精确命中

英 /ˈælɡəɹɪðəm/　美 /ˈælɡəˌɹɪðəm/

**算法竞赛释义**

1. **算法**：解决一类问题的明确步骤。读题时不仅要看这些步骤能否得出正确答案，还要看在最大输入规模下能否按时完成。同一种算法可以分别用 C++ 和 Python 实现。

`design an algorithm` 设计算法 · `sorting algorithm` 排序算法 · `time complexity of an algorithm` 算法的时间复杂度

**通用释义**

1. **名词**　一套可以照着执行、用来完成计算或解决问题的规则。比如竖式除法规定了每一步怎样算，不必写成计算机程序才叫算法。

**词形**　复数 algorithms。

**例句**

- Both programs use the same algorithm to sort the names. — 两个程序用同一种算法给姓名排序。

**核对**　c1：O.time、E 05855965-n；g1：E 05855965-n；IPA：E。

## 07 · `array`

### array · 默认，精确命中

英 /əˈɹeɪ/　美 /əˈɹeɪ/

**算法竞赛释义**

1. **数组**：按位置保存的一组元素，可以用下标访问。`a[i]` 是下标为 i 的元素，不是下标本身。题面可能从 1 编号，C++ 原生数组的第一个下标则是 0。

`array element` 数组元素 · `array length` 数组长度 · `two-dimensional array` 二维数组

**通用释义**

1. **名词**　一系列或一大批摆在眼前的事物。`an array of ...` 常强调种类丰富、可供选择。
2. **名词**　按一定次序或位置排布的一组东西，强调排列方式，如成排布置的设备。
3. **动词**　把人或物按一定方式布置、排列；常以 `be arrayed` 描述摆放的状态。

**词形**　复数、动词三单 arrays；过去式、过去分词 arrayed；现在分词 arraying。

**例句**

- Store the scores in an array. — 把分数存入一个数组。
- The tools were arrayed along the wall. — 工具沿着墙整齐地排开。

**核对**　c1：O.array；g1：E 06901224-n；g2：E 07955622-n；g3：E 01476839-v；IPA：K。

## 08 · `queue`

### queue · 默认，精确命中

英 /kjuː/　美 /kju/

**算法竞赛释义**

1. **队列**：普通队列从队尾加入元素，从队首取出元素，先进入的先离开。按 7、2、5 的顺序入队，先出队的是 7，而不是最小的 2。优先队列按优先级取出，规则不同。

`front of the queue` 队首 · `back of the queue` 队尾 · `empty queue` 空队列

**通用释义**

1. **名词**　排着等候的人或车辆组成的队伍，通常按到达先后接受服务。
2. **名词**　等待处理的一系列任务，例如还没有打印的文件组成的打印队列。
3. **动词**　排队等候。`queue up for ...` 表示为取得某物或接受服务而排队。

**词形**　复数、动词三单 queues；过去式、过去分词 queued；现在分词 queuing 或 queueing。

**例句**

- Remove the first element from the queue. — 从队首取出第一个元素。
- We queued for tickets before the doors opened. — 开门前我们就排队等着买票了。

**核对**　c1：O.queue；g1：E 08449355-n；g2：E 06506807-n；g3：E 02040600-v；IPA：E。

## 09 · `path`

### path · 默认，精确命中

英 [pʰɑːθ]　美 [pʰæθ]

**算法竞赛释义**

1. **路径**：按顺序列出经过的顶点，每相邻两个顶点都有边相连。有向图中要遵守边的方向。`simple path` 通常不重复顶点；有的资料直接把 `path` 定义为简单路径。能否重复经过某个点，要先看题目约定。

`shortest path` 最短路径 · `simple path` 简单路径 · `path length` 路径长度

**通用释义**

1. **名词**　小路，供人步行或经常走出来的路。
2. **名词**　经过的路线或运动轨迹；也比喻为达成某种目标而选择的发展道路。
3. **名词**　文件路径。用一串目录名和文件名等指出文件系统中的位置，可以从根目录或某个给定目录算起。

**词形**　复数 paths。

**例句**

- There is no path from B back to A. — 从 B 没有能回到 A 的路径。
- Enter the path to the input file. — 请输入输入文件的路径。

**核对**　c1：O.graph、O.shortest；g1：E 03905025-n；g2：E 08633886-n、09410115-n、00416689-n；g3：K `en-path-en-noun-en:computing`；IPA：K，保留原方括号。

## 10 · `Statement`

### statement · 默认，规范大小写后精确命中

英 /ˈsteɪtm(ə)nt/　美 /ˈsteɪtmənt/

**算法竞赛释义**

1. **题面、题目描述**：`problem statement` 指描述问题的正文，说明已知什么、需要求什么。`Problem Statement` 也常用作这部分的标题。
2. **语句**：程序语法中表示某项操作或控制流程的单位。例如 `if` 语句可以横跨多行，一行也可能写下多条语句。

`problem statement` 题目描述 · `if statement` 条件语句 · `execute a statement` 执行一条语句

**通用释义**

1. **名词**　陈述、声明。用口头或书面形式把事实、看法或立场说清楚，可以是正式公开的声明。
2. **名词**　说法、论断，可以讨论它是否成立。`a true statement` 是符合事实或逻辑的陈述。
3. **名词**　对账单，列出一段时间内的收支等账目，常见于 `bank statement`。

**词形**　复数 statements。

**例句**

- The problem statement does not say that the numbers are sorted. — 题面并没有说这些数已经排好序。
- This `if` statement spans three lines. — 这条 `if` 语句跨了三行。

**核对**　c1：A.154C；c2：O.branch、E 06597067-n；g1：E 06735202-n；g2：E 06661469-n；g3：E 06528586-n；IPA：K。

## 11 · `distinct`

### distinct · 默认，精确命中

英 /dɪˈstɪŋkt/　美 /dɪˈstɪŋkt/

**算法竞赛释义**

1. **不同的、互不相同的**：数不同取值时，相等的值只算一次。`[1, 2, 2, 3]` 有 4 个元素、3 个不同的值。若要求元素两两不同，这个数组就不合格，因为 2 出现了两次。

`distinct values` 不同的取值 · `pairwise distinct` 两两不同 · `distinct indices` 互不相同的下标

**辨析**　两个下标不同，不代表这两个位置上的值也不同。

**通用释义**

1. **形容词**　不同的，有区别的。`A is distinct from B` 强调 A 和 B 在性质或身份上可以区分。
2. **形容词**　各自独立的。说一个过程有几个 `distinct stages`，是说各阶段可以分开来看。
3. **形容词**　清楚可辨的，指声音、轮廓等容易听清或看清。

**词形**　比较级 more distinct；最高级 most distinct。表示「更清晰」时可比较，判断两个数相不相等时不分程度。

**例句**

- Count the distinct values in the list. — 统计列表中不同取值的个数。
- I heard two distinct knocks. — 我听到两声明显的敲门声。

**核对**　c1：A.154C、O.array；g1：E 02074467-s，K `en-distinct-en-adj-op-1PwBV`；g2：E 02118058-s；g3：E 00782933-a；IPA：K。

## 12 · `consecutive`

### consecutive · 默认，精确命中

英 /kənˈsɛkjʊtɪv/　美 /kənˈsɛkjʊtɪv/

**算法竞赛释义**

1. **位置连续的**：在原序列中挨在一起，中间不能跳过元素。`[4, 9, 2]` 的前两项 4 和 9 位置相邻，虽然它们的值相差 5。
2. **数值连续的**：指一组不重复的整数，从最小到最大一个也不缺。例如 6、8、7 的取值是连续的。但按原顺序看，6 后面是 8，不是 7，所以它们并不连续递增。

`consecutive elements` 连续的元素 · `consecutive integers` 连续整数 · `three consecutive turns` 连续三个回合

**通用释义**

1. **形容词**　接连的，紧接着发生的。修饰日期、场次等时，强调按所说的顺序一个紧跟一个，中间没有跳过任何一天或一场。

**例句**

- Find two consecutive elements with the same value. — 找出两个值相等的相邻元素。
- It rained for five consecutive days. — 雨一连下了五天。

**核对**　c1：A.175A、A.179B 的连续情境、E 00128433-s；c2：E 01671982-s 与 B 整数短例；g1：E 00128433-s、00599155-s、01671982-s；IPA：K。K 形容词未列比较级和最高级，本批不展示词形。

## 13 · `relax`

### relax · 默认，精确命中

**算法竞赛释义**

1. **松弛**：求最短路时，尝试用一条边改进距离估计。设边从 u 指向 v，权为 w，`d` 记录从起点出发的当前距离估计。若 `d[u]` 已有有限值，就比较 `d[u] + w` 和 `d[v]`，把较小的值记为 `d[v]`。

`d[v] ← min(d[v], d[u] + w)`

例如 `d[u] = 4`、`w = 3`、`d[v] = 9`，这次松弛把 9 改为 7。若原来是 6，就仍为 6。若 `d[u]` 仍为无穷大，说明还没找到从起点到 u 的路径，此时跳过这条边，不用表示无穷大的整数参与加法。

`relax an edge` 松弛一条边 · `relax all edges` 对所有边各尝试一次松弛

**通用释义**

1. **动词**　休息、放松，让身体或精神不再紧张。
2. **动词**　使绷紧的东西松弛下来，例如放松肌肉或松开握紧的手。
3. **动词**　放宽条件或规定，使原先的要求不那么严格。`relax a constraint` 是放宽约束，不一定与图论有关。

**词形**　动词三单 relaxes；过去式、过去分词 relaxed；现在分词 relaxing。

**例句**

- Relax each outgoing edge of u. — 对从 u 出发的每条边尝试松弛。
- The school relaxed the rules on borrowing books. — 学校放宽了借书规定。

**核对**　c1：O.shortest（含公式），代入值由 B 自编；g1：E 00026378-v；g2：E 00420638-v；g3：E 02607993-v。

## 14 · `umbrella`

### umbrella · 默认，精确命中

英 /ʌmˈbɹɛl.ə/　美 /ʌmˈbɹɛl.ə/

**通用释义**

1. **名词**　伞，撑开后用来挡雨或遮阳，通常有一根可握住的伞柄。
2. **名词**　把多个相关组织或活动联系在一起的共同框架。`under the umbrella of ...` 常表示在某一组织统筹之下。
3. **形容词**　统括性的，总括的。放在名词前，如 `umbrella term` 指能涵盖几个相关概念的总称。

**词形**　复数 umbrellas。

**例句**

- We shared an umbrella on the way home. — 回家路上，我们合撑了一把伞。
- “Fruit” is an umbrella term that includes apples and pears. — 「水果」是一个包括苹果和梨在内的总称。

**核对**　g1：E 04514450-n；g2：E 00383879-n；g3：E 00531080-s；IPA：K。

## 15 · `vertices`

### vertex · 默认，vertices 是名词复数

英 /ˈvɜː.tɛks/　美 /ˈvɝˌtɛks/

**算法竞赛释义**

1. **顶点**：图中代表一个对象的点。若用图描述路网，路口可以作为顶点，连接路口的道路作为边。一个顶点即使没有与任何边相连，也仍算一个顶点。

`starting vertex` 起点 · `adjacent vertices` 相邻顶点 · `isolated vertex` 孤立点

**通用释义**

1. **名词**　几何中的顶点，如角的两边相交的点或多边形两条相邻边的交点，不一定在图形的最上方。
2. **名词**　顶端，某个物体或形状的最高点。

**词形**　复数 vertices，也作 vertexes。

**例句**

- Two of the six vertices are isolated. — 六个顶点中有两个是孤立点。
- Mark each vertex of the triangle. — 标出三角形的每个顶点。

**核对**　c1：O.graph；g1：E 05875905-n；g2：E 08695539-n；IPA：E；`vertices` 见 E、K，`vertexes` 见 K。

## 16 · `indices`

### index · 默认，indices 是名词复数

英 /ˈɪndɛks/　美 /ˈɪndɛks/

**算法竞赛释义**

1. **下标、索引**：用来定位序列中某个元素的编号。`a[i]` 中 i 是下标，`a[i]` 才是该位置的值。若题面从 1 编号，而程序从 0 存放，第 k 个元素就写成 `a[k - 1]`。

`zero-based index` 从 0 开始的下标 · `valid index` 有效下标 · `out of bounds` 超出下标范围

**通用释义**

1. **名词**　索引，按词条列出相关内容所在位置的检索表，比如书末的主题索引。
2. **名词**　指数，用一组数值反映某种水平或变化趋势，例如价格指数。
3. **名词**　数学中的指数，写在底数右上方表示幂次的数，例如 2³ 中的 3。
4. **动词**　给书籍或资料编制索引，使人能按条目找到内容。

**词形**　名词复数 indices 或 indexes；动词三单 indexes；过去式、过去分词 indexed；现在分词 indexing。

**例句**

- Print the indices, not the values. — 输出下标，不要输出对应的值。
- Look up the author's name in the index. — 在索引里查一下作者的名字。

**核对**　c1：O.array、A.225C；g1：E 06503777-n；g2：E 06652323-n；g3：E 06825275-n；g4：E 02359108-v；IPA：K；`indices` 见 E、K，`indexes` 的复数和动词三单均见 K。

## 17 · `queries`

### query · 默认，queries 既是名词复数，又是动词第三人称单数

英 /ˈkwɪə.ɹi/　美 /ˈkwɪ.ɹi/

**算法竞赛释义**

1. **询问、查询操作**：要求根据当前数据求某个结果，如求一段区间内的最大值。若题面把所有操作都称为 `queries`，其中也可能有修改操作；要按操作类型判断哪几种需要输出。

`range query` 区间查询 · `answer a query` 回答一次询问 · `process queries` 处理询问

**通用释义**

1. **名词**　疑问、询问，指为了得到解释或信息而提出的问题。
2. **动词**　询问，向某人或某个系统索取信息。以数据库为宾语时，常译作「查询」。
3. **动词**　对某事提出疑问，表示不确定某种说法或做法是否正确。

**词形**　复数、动词三单 queries；过去式、过去分词 queried；现在分词 querying。

**例句**

- Answer the queries in the order given. — 按给出的顺序回答这些询问。
- The program queries the database once a day. — 程序每天查询一次数据库。

**核对**　c1：O.seg、A.283B；g1：E 07208256-n；g2：E 00786670-v、K `en-query-en-verb-QYOi85Iv`；g3：K `en-query-en-verb-YIVy14L3`；IPA：E；两个词形关系见 K `queries` 反查。

## 18 · `matrices`

### matrix · 默认，matrices 是名词复数

英 /ˈmeɪ.tɹɪks/　美 /ˈmeɪ.tɹɪks/

**算法竞赛释义**

1. **矩阵**：先看行数，再看列数。一个 `2 × 3` 矩阵有 2 行、3 列、共 6 个元素。按通常的矩阵乘法，左矩阵的列数要等于右矩阵的行数；`2 × 3` 乘 `3 × 4` 的结果是 `2 × 4`。

`matrix multiplication` 矩阵乘法 · `square matrix` 方阵 · `row of a matrix` 矩阵的一行

**通用释义**

1. **名词**　矩阵，把数、符号等排成长方形的数学对象。指出一个元素的位置时，要同时给出它所在的行和列。
2. **名词**　基质，包围、支撑细胞等结构的物质，常见于生物学语境。
3. **名词**　孕育某种事物的环境或基础，强调一种事物在其中逐渐形成。

**词形**　复数 matrices，也作 matrixes。

**例句**

- The two matrices have the same number of rows. — 这两个矩阵的行数相同。
- The cells are surrounded by a soft matrix. — 这些细胞被柔软的基质包围着。

**核对**　c1：O.matrix、A.225C；g1：E 08284561-n；g2：E 05589955-n；g3：E 09371952-n；IPA：K；`matrices` 见 E、K，`matrixes` 见 K。

## 19 · `chosen`

候选：**chosen**（默认，精确词头） · **choose**（过去分词的原形）。两张卡的原选词都保留为 `chosen`。

### chosen · 默认，独立形容词或名词

英 /ˈt͡ʃəʊ.zən/　美 /ˈt͡ʃoʊ.zən/

**通用释义**

1. **形容词**　选定的，从若干可能的对象中挑出来的。`the chosen number` 指已经选中的那个数，重点在选择的结果。
2. **形容词**　经选举产生的，当选的，指经过投票等方式选出来的人。
3. **名词**　被选中的人；`the chosen` 也可以合指经特别挑选的一群人。

**例句**

- Mark the chosen cells in blue. — 把选中的格子标成蓝色。
- Only the chosen few knew the plan. — 只有少数获选的人知道这个计划。

**核对**　g1：K `en-chosen-en-adj-tCSIGeRf`；g2：K `en-chosen-en-adj-7RHLF8xC`；g3：E 09940492-n、08403584-n；IPA：K。本批不取 K 形容词的比较形式；E 名词未核实独立复数形式，不列词形。动词变化见下一卡。

### choose · 可切换，chosen 是过去分词

英 /t͡ʃuːz/　美 /t͡ʃuz/

**算法竞赛释义**

1. **选取**：`choose two indices` 通常指选两个下标。`distinct` 明确要求下标不同。读题时要看是否允许重复选同一下标，还要看交换顺序后是否另算一种。若规定 `i < j`，两个下标就不同，且每对只按较小的下标在前的顺序表示。

`choose an element` 选一个元素 · `choose a subset` 选一个子集 · `chosen at random` 随机选出的

**通用释义**

1. **动词**　选择，从若干人或事物中挑出想要的对象。`choose A over B` 表示在两者中更愿意选 A。
2. **动词**　决定做某事。`choose to do ...` 强调出于自己的选择，而不是被迫做。

**词形**　动词三单 chooses；过去式 chose；过去分词 chosen；现在分词 choosing。

**例句**

- Two different indices have been chosen. — 已经选出了两个不同的下标。
- We chose to walk home. — 我们决定步行回家。

**核对**　c1：A.159A（选两个球，不计顺序）、O.count；下标举例由 B 自编；g1：E 00676526-v、00681308-v；g2：E 00681856-v；IPA：K；分词：E、K `en-chosen-en-verb-6vb6oFsy`。

## 20 · `leaves`

候选：**leaf**（默认，名词复数） · **leave**（动词第三人称单数或名词复数）。两张卡的原选词都保留为 `leaves`。

### leaf · 默认，leaves 是名词复数

英 /liːf/　美 /lif/

**算法竞赛释义**

1. **叶子节点**：在有根树里，没有孩子的节点就是叶子。比如根只有一个孩子时，根本身不是叶子。无根树通常按度数判断：在至少有两个点的树里，度为 1 的点是叶子；只有一个点时，注意题目是按度为 1 还是度不超过 1 来定义。

`leaf node` 叶子节点 · `number of leaves` 叶子数 · `root-to-leaf path` 从根到叶子的路径

**通用释义**

1. **名词**　叶子，植物上通常呈片状、从枝或茎上长出的部分。
2. **名词**　书里的一张纸，正反两面通常各是一页，因此一张 `leaf` 不一定只对应一页 `page`。
3. **动词**　翻阅。`leaf through ...` 表示一页页快速翻看，不一定细读。

**词形**　名词复数 leaves；动词三单 leafs；过去式、过去分词 leafed；现在分词 leafing。

**例句**

- Count the leaves in the rooted tree. — 统计这棵有根树的叶子数。
- She leafed through the book before buying it. — 她买下这本书之前，先随手翻了翻。

**核对**　c1：O.tree；g1：E 13173519-n；g2：E 06266806-n；g3：E 02094104-v、02157453-v；IPA：K；名词复数：E、K。注意动词三单不是 `leaves`。

### leave · 可切换，leaves 是动词第三人称单数，也可作名词复数

**通用释义**

1. **动词**　离开、出发，指人或交通工具从某处动身。`leave for ...` 后接目的地。
2. **动词**　使某人或某物保持某种状态，或产生某种结果。`leave something unchanged` 表示让某物保持原样。
3. **动词**　把东西留下、忘在某处。`leave my keys at home` 指出门时把钥匙落在家里。
4. **名词**　获准离岗的一段时间，即休假。`on leave` 表示正在休假。`leave` 在这里可以作不可数名词，也有可数用法。
5. **名词**　许可，准许（旧式或法律用语）。`without leave` 表示「未经许可」。

**词形**　动词三单 leaves；过去式、过去分词 left；现在分词 leaving；名词复数 leaves（限可数用法）。

**例句**

- This operation leaves the first element unchanged. — 这个操作使第一个元素保持不变。
- The last train leaves at ten. — 末班车十点发车。

**核对**　g1：E 02013448-v；g2：E 00136799-v、02641740-v；g3：E 00614532-v；g4：E 15164090-n、K `en-leave-en-noun-en:holiday`；g5：E 06702859-n、K `en-leave-en-noun-en:permission`；名词复数见 E 15164090-n 的 `form`，可数性见 K `en-leave-en-noun-en:holiday`；三单见 K `leaves` 反查。

## 逐义复核提示

D1.2 只改下列六个义项及其中的松弛算例说明。其余 75 个义项、词形、音标、搭配、公式和双语例句未改。审阅依据见[批次摘要](offline-dictionary-sources.md)与[署名候选稿](offline-dictionary-attribution.md)。

| 义项 | 本版优先复核的问题 |
| --- | --- |
| `permutation.c1` | [1, 2, 1] 是 [1, 1, 2] 的重排，却不是 1 到 3 的排列。能否看出为什么只检查取值范围不够？ |
| `constraint.c1` | 「两两不同」分别作为输入保证、待判断性质和构造要求时，读法是否清楚？ABC154 C 属于第二种，另外两种是自编假设。 |
| `consecutive.c2` | 同一组数只看取值和按原顺序逐项检查，结论为何不同？原顺序有要求时不能先排序。 |
| `relax.c1` | 图中存在路径，不等于算法已找到路径。请核对有限值条件、无穷大时跳过，以及 9 变 7、6 不变。 |
| `choose.c1` | 能否分清重复选取与交换顺序这两个问题？ABC159 A 明确不计顺序；下标和 i < j 是自编说明。 |
| `leave.g5` | 英文原页把「许可」义标为 dated or legal。请核对这一提示是否只修饰本义，而不影响休假义。 |

每个义项单独记录 `senseId`、审校人、日期、版本和结论；竞赛义连同搭配、辨析、公式一起看。每张卡另查音标、词形、例句和引用范围。允许标注「需修改」或「暂缓」，不得从整卡结论推导各义项通过。来源或措辞修改后，须按新快照复核受影响内容。

## 逐卡审阅表

下表只汇总 2026-12-26 收到的 `D1.2-r1` 逐项记录。「待审」表示该记录未包含此卡，不否定此前的整批内容验收。D1.3 的记录[按各自版本另列](offline-dictionary-sources.md)，不回填本表。

| 卡 | 要判断的问题 | D1.2 人工结论 |
| --- | --- | --- |
| 01 graph | 学生能否辨认图论中的图与数据图表？ | 待审 |
| 02 edge | 边的方向、边权和普通边缘义是否清楚？ | 待审 |
| 03 heap | 是否限定了二叉堆，允许相等的键，区分了堆内存？地域 IPA 暂缺。 | 待审 |
| 04 permutation | 能否区分有序排列与自身双射，不默认取值为 1 到 n？ | 3 义及附项通过 |
| 05 constraint | 能否区分输入保证、判断任务和答案条件？一般限制义须复核 K。 | 3 义及附项通过 |
| 06 algorithm | 是否把求解规则和具体实现分开？ | 待审 |
| 07 array | 能否分清下标与元素，名词与动词？ | 待审 |
| 08 queue | 为什么是 7 而不是 2 先出队？ | 待审 |
| 09 path | 是否尊重题目对重复顶点的规定？文件路径义和方括号 IPA 须复核 K。 | 待审 |
| 10 statement | 是否留住大写选区，并区分题面、语句与普通陈述？ | 待审 |
| 11 distinct | 4 个元素、3 个不同的值与「两两不同」能否分清？ | 待审 |
| 12 consecutive | 是否能辨明位置连续、取值连续与按原顺序连续递增？ | 3 义及附项通过 |
| 13 relax | 9 变 7、6 不变，以及距离估计仍为无穷大时跳过是否都讲清了？地域 IPA 暂缺。 | `c1` 需修改；3 个通用义及附项通过 |
| 14 umbrella | 是否直接呈现通用义，没有强加术语？ | 待审 |
| 15 vertex | 能否从复数回到单数并认出图中孤立点？ | 待审 |
| 16 index | 是否区分位置与值、题面编号与程序下标？ | 待审 |
| 17 query | 两种词形是否归到同一词头？例句是否分别体现名词和动词？ | 待审 |
| 18 matrix | 行、列和相乘后的维数是否正确？ | 待审 |
| 19a chosen | 独立形容词与名词是否成立，是否应精确优先？ | 待审 |
| 19b choose | 能否认出过去分词的原形，并区分重复选取与计入顺序？ | 3 义及附项通过 |
| 20a leaf | 是否区分有根树、无根树及单点情形？ | 待审 |
| 20b leave | 「许可」义的语域和名词复数的使用限制是否清楚？是否混入另一候选的解释？地域 IPA 暂缺。 | 5 义及附项通过 |

**复核版本：** D1.2　**负责人内容验收：** 2026-12-26 通过。逐项审校人、日期和结论以审校记录为准。

历史记录：2026-12-26，负责人验收 D1.1 的 20 个查询、22 张词卡及来源方案。
