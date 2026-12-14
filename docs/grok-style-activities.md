# `grok-style-activities` 规格说明

本插件为 OpenCode V2 独立 TUI 插件，用于在消息流原位（紧贴每轮活动折叠区）以 **Grok Build 风格三层信息漏斗** 展示工具调用与活动记录，解决默认折叠视图下“必须展开整轮细节才能查看关键调用、且原生展开视图杂乱”的问题。

---

## 一、目标、原则与生效前提

```mermaid
flowchart LR
    Stream["会话消息流<br/>实时工具与活动"] --> Group["轮次分组<br/>边界与权限去重"]
    Group --> Map["映射与清洗<br/>内置 / 规则 / 外部"]
    Map --> Funnel["三层信息漏斗<br/>Level 0 / 1 / 2"]
    Funnel --> Render["原位渲染<br/>替代或共存挂载"]
```

- **零额外 token**：纯前端从会话消息流实时派生展示内容，不占用模型上下文。
- **零服务端侵入**：不修改任何服务端插件，不新增 RPC。
- **原位紧贴调用点**：直接嵌入对应轮次的聊天消息流，随历史记录自然滚动，不占用输入框上方空间。
- **显性降级**：所有对宿主内部结构的适配集中收口；一旦发生版本不兼容或运行期异常，立即恢复原生视图并在输入框上方展示可点击的报错占位条，绝不安静失败。
- **生效前提**：仅在 OpenCode 低详尽度折叠视图（`session.verbosity === "low"`）生效；用户切换高详尽度视图时插件不介入。

---

## 二、活动分组与生命周期

### 1. 轮次分组与断组规则
插件将同一轮连续发生的模型活动合并为一个活动组，并与消息流中对应的原生折叠锚点一一绑定：

- **过滤与排序**：排除排队待发送的用户消息与已回退（revert）之后的消息；正在运行的压缩消息与输入消息后置处理。
- **并入同组的内容**：非空推理片段（`reasoning`）、除 `question` 外的工具调用、以及带文件路径的 `synthetic instruction` 消息。
- **断组边界（开启新组）**：遇到非空助手正文文本、`question` 工具、一轮正常结束或报错/重试、带上下文用量或新错误的 `idle` 边界，以及其他非助手消息（无路径的 `synthetic` 除外）。
- **权限审批去重**：当前正在等待用户权限审批的工具调用，只从插件清单中隐藏展示，让原生权限审批卡片单独呈现；但**不改变**该活动组的锚点归属与分组边界，审批完成后自动回到清单中。

### 2. 单条四阶段生命周期
每条活动记录按状态原地增量更新，同一轮条数从 `0 → 1 → N` 动态增长时跟随贴底滚动：

- **`streaming`**：参数流式传输中，展示轻量占位（如 `准备中…`），不解析半截入参；
- **`running`**：入参就绪，立即渲染标题并允许展开查看正文；
- **`completed`**：回执到达，补齐结果统计、Diff、会话跳转目标或重复提示（`duplicate`）；
- **`error`**：切为错误色并展示简短错误原因。

---

## 三、三层交互与视觉规范

### 1. 三层结构

- **Level 0（汇总头与透明透出）**：
  - **`replace` 模式**：默认展开至 Level 1（`defaultGroupExpand: "list"`，可改为 `"collapsed"`）。聚合头采用**诚实计数**，仅统计当前仍归属普通步骤的条目，不重复计入已透出条目；按桶汇总数量与状态——运行中显示进行时态并带尾缀 `…`（如 `Reading 2 files, Running 1 command…`），完成后显示过去时态并在编辑桶后补齐绿红 `+A -D` 行数统计。当本轮存在工作区快照补录（如 Shell 写入文件）时，编辑桶的文件数与 `+A -D` 按路径与内置编辑去重合并，并以整轮净变化量为准。
  - **单条与全透出特例**：普通步骤仅 1 条且处于**收起态**时，头行直接展示该条单行摘要，点击直达 Level 2（处于**默认展开态**时仍安静停留在 Level 1，不自动跳 Level 2）；普通步骤为 0 条（全透出组）时，根行仅保留右侧 `[Native]` 入口，不显示聚合摘要与折叠箭头。
  - **收起态透明透出（`replace` 模式）**：以下三类条目在 Level 0 收起态下依然直接显示在头行下方：
    1. 重点条目（`session-spawn`、`session-qa`、`cli.json` 规则及外部注册器，默认 `spotlight: true`）；
    2. 失败调用（`pinErrors: true` 默认开启）：`status === "error"` 的普通工具及全部条目失败的 MCP 批量调用自动透出；`shell` 正常结束但返回非零退出码（`status === "completed"`）保持常规状态，不触发 `pinErrors` 强透出；
    3. 写/执行类可选透出（`pinMutating: false` 默认关闭）：开启后 `shell` / `edit` / `write` / `patch` 透出为单行摘要。
  - **`append` 模式**：仅渲染已注册的重点条目；本轮匹配 `≥ 2` 条时聚合为 1 行（如 `◇ Activities: 1 spawn, 2 qa`），仅 1 条时跳过 Level 0 直接展示。

- **Level 1（单行语义清单）**：
  - 左侧竖线归组、条目间零空行，每条严格占 **1 行**（入参和输出双折叠，按终端剩余列宽安全截断），支持拖选复制。
  - 统一四段格式：`[状态符] [短动词] [@目标会话 / 清洗后语义] [(轻量元信息)]`；同一条助手消息并发发出 `≥ 2` 个工具调用时，在状态符左侧附带固定 1 列纯 ASCII 并发波次标记（弱化色 `|`，不使用东亚歧义宽字符 `∥`）以区分同轮并发与跨轮串行并避免跨终端列宽错位。
  - **`replace` 展开排序**：严格按原始执行时间序混合排布（不拆分区），收起与展开切换时保持已展开子项状态不丢失、无闪烁。
  - **视觉高亮**：`+N -M` 变更统计带绿红染色，`meta` 中的非零 `exit N` 徽标带局部错误色提示（不整行染红）；悬停或展开时整行浅色高亮。

- **Level 2（单条结构化详情）**：
  - 点击条目后仅在**该行正下方**再缩进一层左竖线展开，其余条目保持 1 行不变。
  - `[Copy]` 显示在**已展开标题行右端**（收起态或无正文条目隐藏）；详情区仅在存在元信息（如 `to` / `id` / `workdir`）或 `[Jump]` 时展示顶行，否则直接展示正文；`[Native]` 仅保留在根节点聚合头。
  - 正文预览默认限高 12 行（`defaultMaxLines: 12`），超长时提供 `[Show full text]` / `[Hide full text]`；设为 `0` 时不截断。
  - **内联 Diff 渲染（`Edit` / `Patch` / `Changed`）**：非 `streaming` 且单文件 `patch ≤ 64 KB` 时，展开 Level 2 直接内联展示单栏 `unified` 视图的原生风格 Diff（含行号、绿红行底色与语法高亮，普通变量与属性名保持默认前景色避免与删除行红底冲突；多文件逐文件附带短路径标题与绿红 `+A -D`）；超限或无 `patch` 时回落纯文本预览。
  - **代码与 Markdown 语法染色**：
    - 覆盖范围：代码文件预览（`Read` / `Write` 按文件扩展名识别语言，`Code` 展示源码时按 TypeScript）、`.md`/`.mdx` 文件，以及天然为 Markdown 的正文（`Thought`、`Spawn`、`Ask`/`Send`/`Answer`、`WebFetch`）；
    - 呈现规则：采用保留源码符号的轻量语法染色（不隐藏 `#` / `**` / `` ` `` 等标记符），按主题配色区分标题、加粗、斜体、行内代码、链接、引用、列表以及 Markdown 内嵌围栏代码块，并显式设置主文本前景色以兼容深浅主题；
    - `Read` 去壳：对带文件头与 `<line>: ` 行号前缀的 `Read` 输出，仅在预览渲染前剥离行号外壳（目录列表或无行号输出回落纯文本，`[Copy]` 保留原始正文），不额外嵌套行号栏；
    - 限高与回落：仅在内容静态就绪（非 `streaming`，且 `Thought` 仅在完成后）且正文 `≤ 64 KB` 时启用语法染色，超限、流式输出中或未识别语言回落纯文本；在保留完整语法解析的前提下通过可视高度上限实现 `defaultMaxLines` 截断（不截断代码块围栏，切换 `[Show full text]` / `[Hide full text]` 无需重算高亮）；隐藏或收起条目时释放高亮视图，上层聚合组收起后仍透出可见的条目保持原位。

```text
▾ Read 2 files, Edited 1 file +18 -4, 1 thought                 [Native]
│ · Read tui-plugins/grok-style-activities/tui.tsx
│ ◆ Spawn @专题分析：跨会话工具展示 · 深入排查替代模式 (plan · exec · …7f2a)
│ ▾ Ask → @prompt-toolbar 规划与维护 · 确认二级展开形态 (24 lines)  [Copy]
│ │ to: ses_dd5632…  id: 20261130_213538_102  [Jump]
│ │ （此处展示剥离协议帧后的干净正文，支持自动换行与复制）
│ · Edit tui-plugins/grok-style-activities/tui.tsx (+18 -4)
│ |· Batch Read grok-style-activities/tui.tsx, adapters/builtin.ts (2 items)
│ |· Shell $ bun test tui.tsx (12 lines · exit 1 · 1.8s)
```

### 2. 状态符与亮度层级对照表

| 场景 / 状态 | 状态符 | 动词前景色层级 | 说明 |
| --- | --- | --- | --- |
| 展开态（Level 2 已开） | `▾` | 沿用条目层级 | 优先级最高，覆盖悬停与状态符 |
| 鼠标悬停 | `>` | 沿用条目层级 | 整行浅色背景高亮 |
| 执行报错（`error`） | `!` | 错误主题色 | 简短报错原因附加在摘要后 |
| 流式传输（`streaming`） | `◌` | 沿用条目层级 | 摘要固定占位 `准备中…` |
| 执行中（`running`） | `○` | 沿用条目层级 | 允许提前点击展开看入参正文 |
| 完成·重点条目（`spotlight`） | `◆` | 主文本色（高亮） | 次级摘要用弱化文本色 |
| 完成·普通条目（`replace`） | `·` | 主文本与弱化色柔和混色 | 动词略亮于后续摘要，便于扫视 |
| 聚合头收起 / 展开 | `▸` / `▾`（`append` 用 `◇` / `▾`） | 弱化文本色 | `replace` 含绿红 `+A -D` 染色 |

### 3. 展开状态机与防误触
- **按规则直达 Level 2**：适配器或规则配置 `defaultDetail: "expanded"` 时，只要该组不在 Level 0 收起态，即直接以 Level 2 呈现。
- **人工覆盖优先**：用户手动点击切换条目后按调用 ID 记住状态，流式刷新或同轮追加新调用不重置人工状态。
- **上层收起联动 Diff**：用户主动收起上层 Level 0 聚合组时，组内已展开的内联 Diff 条目自动收起，下次再打开清单时保持紧凑。
- **防误触**：所有点击交互均校验鼠标左键且当前无文本选区，拖选复制正文不触发折叠。

---

## 四、内容映射与清洗规范

### 1. 内置活动与工具映射总表（`replace` 模式）

| 来源 / 工具 | 动词 | 聚合桶（进行 / 完成） | 摘要格式 | 元信息 | 详情与特殊行为 |
| --- | --- | --- | --- | --- | --- |
| `reasoning` | `Thinking` / `Thought` | `thought`（`Thinking` / `N thoughts`） | 正文首句 | 耗时如 `1.2s` | 剥离 `[REDACTED]`；无正文且已结束时不展示；完成后正文启用 Markdown 染色 |
| `instruction` | `Rules` | `instruction`（`Loading` / `N instructions`） | 逗号分隔短路径 | `N files` | 每条路径绑定父目录超链接；正文列完整路径 |
| `read` | `Read` | `read`（`Reading` / `Read N files`） | `短路径 [:start-end]` | — | 路径绑定父目录超链接；剥离行号外壳后按扩展名启用代码/Markdown 染色 |
| `glob` / `grep` | `Glob` / `Grep` | `tool`（`Running` / `Ran N tools`） | `"pattern" in 短路径` | `N matches` | 路径直接绑定**目标目录**超链接（不误链 pattern） |
| `webfetch` / `websearch` | `Fetch` / `Search` | `tool` | `url` / `query` | `provider` | 正文展示返回文本（`webfetch` 默认按 Markdown 染色） |
| `subagent` | `Subagent` | `tool` | `@任务描述`（可跳转会话链接） | `agent` | 回执含目标会话 ID 时激活点击跳转与 `[Jump]` |
| `shell` | `Shell` | `command`（`Running` / `Ran N commands`） | 始终保留真实 `$ command`（剥离空行、`#` 注释、`set -*` / `shopt`、`export` / 裸 `VAR=...`、纯 `cd` 等无信息前导后，将剩余多行/串联命令以 `; ` 展平为单行自然截断以保留串联痕迹；`heredoc` 仅保留首行命令不压平脚本正文） | `bg` 或 `N lines`；非零退出追加单个局部着色的 `exit N` | `workdir` 放详情顶行；后台运行提示用 `[Native]`；保持 `status` 忠实于原始 `part.state.status`，不把 `completed` + 非零 `exit` 强升为错误态或触发 `pinErrors`，亦不在展示层维护命令白名单；工作区变更由下方快照补录按轮归总 |
| `skill` | `Skill` | `tool` | `input.id`（回退 `metadata.name`） | — | 正文展示加载的技能内容 |
| MCP 批量工具（`*_batch_read` / `*_batch_fetch` / `*_batch_grep` / `*_batch_glob` / `*_batch_git`） | `Batch Read` / `Batch Fetch` / `Batch Grep` / `Batch Glob` / `Batch Git` | `batch_read` 归入 `read`（按 `items.length` 计入 `Read N files`；合法 `{ path, chunk }` 单项入参计 `Read 1 file`）；其余归入 `tool` | 从 `input.items`（或 `{ path, chunk }`）按路径去重后提取前 2–3 个短路径 / URL / pattern / 操作名（超额补 `+N`） | `N items`（`{ path, chunk }` 显 `1 item · chunk K`；存在 `ok: false` / `summary.failed > 0` 追加 `M failed`） | 完成态按 `part.state` 做 `WeakMap` 缓存解析结果（严禁渲染热路径重复 `JSON.parse`）；`truncated` 同步探测顶层与 `items[].truncated`；全条目失败升级为错误态；`batch_read` / `batch_grep` / `batch_glob` 仅为展示的去重路径绑定目录超链接；正文展示返回文本 |
| `edit` / `patch` | `Edit` | `edit`（`Editing` / `Edited N files`） | 逗号分隔短路径 | `+A -D`（绿红） | Level 2 内联单栏 Diff（`≤ 64 KB`）；多文件标题带父目录超链接 |
| `write` | `Write` | `edit` | 短路径 | `+A -D`（若有） | 不强制走 Diff，优先以写入源码按扩展名启用代码/Markdown 染色预览 |
| 工作区快照补录（`snapshot` / `session.diff`） | `Changed` | `edit`（按路径去重并入 `Edited N files +A -D`） | 逗号分隔短路径 | `+A -D`（绿红）· `workspace` | 存在未归因 `snapshot.files` 时归总在本轮最后一个活动组末尾展示 1 条；Level 2 内联多文件单栏 Diff（`≤ 64 KB`），标题带父目录超链接 |
| `execute`（Code Mode） | `Code` | 展开嵌套 `toolCalls` 归入 `read`/`tool` | 工具名列表或代码首行 | `N calls`（无嵌套调用且有输出时显示 `N lines`） | 正文列嵌套调用摘要；无嵌套调用展示源码时按 TypeScript 染色 |
| 含图片输出的工具 | 沿用原动词 | 沿用原桶 | 沿用原摘要 | 追加 `[N img]` | 正文末尾提示使用 `[Native]` 查看图片 |
| 其他未匹配工具 | 原工具名 | `tool` | 通用字段提取或前 3 个标量入参 | — | 正文展示输出文本 |

> - 短路径统一取最后两级路径片段（如 `grok-style-activities/tui.tsx`）。
> - **通用元信息追加**：任意工具完成耗时 `≥ 1.0s`（严格判空 `part.time?.created` 与 `part.time?.completed` 且 `completed >= created`）时在元信息尾部追加耗时（如 `4.8s`）；曾进入 `pendingToolIDs` 权限审批队列的调用默认隐藏耗时（避免将人工审批等待混入工具耗时）；命中 `metadata.truncated === true`（或批量工具缓存解析出的 `truncated` 标记）时追加 `truncated` 徽标。

### 2. 确定性文本清洗规则（零模型调用）
1. **结构化字段优先**：
   - `spawn_session`：主标题取 `input.title`，元信息取 `agent`、`profile` 与目标会话 ID 尾部；
   - `ask` / `send` / `answer`：优先反查目标会话标题，未命中时截取会话 ID **末尾 8 位**（`…<tail>`），避免前缀时间戳雷同；
   - 通用规则工具：按 `subjectFields` 优先级（默认 `["title", "description", "summary", "command", "url", "path", "query", "text"]`）取首个非空字符串。
2. **正文首句提纯**：剥离协议包装帧（`[spawn ...]`、`[ask ...]`、`[/ask]` 等），跳过空行、分隔线与代码块围栏，剥离行首 Markdown 符号与行内强调符；遇到极短小标题时自动拼接下一有效句。
3. **单行防破坏清洗**：过滤控制字符与换行，连续空白折叠为单空格，按终端剩余列宽做字符簇（grapheme）级安全截断。

### 3. 会话链接与文件路径超链接
- **目标会话链接**：涉及 `spawn_session`、`ask`/`send`/`answer`、`subagent` 时，以 `@<标题>` + 链接主题色呈现；回执就绪可跳转时带下划线，左键单击直接切换目标会话 Tab（不触发展开）；本地未缓存标题时静默拉取一次。
- **OSC 8 目录超链接**：
  - 文件类工具（`Read` / `Edit` / `Write` / `Changed` / `Rules` 及多文件 Diff 标题）链接至**父目录** `file://<parentDir>/`；目录类工具（`Glob` / `Grep`）直接链接至**目标目录** `file://<dir>/`；
  - 相对路径基于当前会话工作目录解析，末尾始终带 `/`；
  - 平时无下划线，按住 `Cmd` 悬停显示终端原生下划线，`Cmd+点击` 直接用系统文件管理器打开目录且不误触 TUI 展开；
  - 从摘要末尾倒序匹配短路径片段，避免误链 `Glob`/`Grep` 的匹配模式；已被宽度截断的残缺路径或超长 URL（超过 OpenTUI 512 UTF-8 字节上限）跳过不挂链接。

### 4. 工作区快照补录与去重规则（Shell / 外部写入）
为可靠记录代理通过 `shell`（如 `/usr/bin/patch`、重定向 `>`、脚本生成器等）写入的文件变更，插件不解析命令关键词，也不另起文件系统监听或服务端 Hook，而是直接复用 OpenCode V2 宿主自带的独立影子 Git 快照：

- **路径发现（Step 级）**：读取每条助手消息落定后的 `snapshot.files`（`SessionMessageAssistant.snapshot?: { start?, end?, files? }`），与同轮内置 `edit` / `write` / `patch` 已记录的 `metadata.files` 按规范化相对路径比对，识别未经过内置编辑工具的工作区变动。
- **净 Diff 拉取与缓存（User Turn 级）**：仅当本轮（User Turn）结束且检测到存在未归因 `snapshot.files`（或同轮同时存在 `shell` 调用与内置编辑叠加）时，自动调用一次 `context.client.session.diff({ sessionID, from: userMsgID, to: userMsgID })` 并按轮次缓存；纯只读轮次不发起请求。
- **Level 1 归总与 Level 0 去重**：
  - 所有未由内置编辑工具覆盖的变更文件，统一归总在本轮最后一个活动组末尾生成 **1 条** `Changed` 补录条目，展示短路径列表、整轮净 `+A -D` 与 `workspace` 标识；Level 2 按单文件 UTF-8 字节数（`≤ 64 KB`）支持内联多文件单栏 Diff 与超限文件纯文本混合回退；
  - Level 0 聚合头的 `Edited N files +A -D` 将内置编辑与补录结果按路径去重合并：同一轮跨多个活动组时，每条规范化路径的净变化量仅计入该路径最后一张普通编辑卡所在的组（未归因路径随最后一组的 `Changed`，排除透出卡），卡片明细保持原组与原统计；路径在整轮净 Diff 中抵消消失且有快照证据时不计净条数；若某组编辑路径均已归属后续组且无剩余桶，聚合头回落中性文案 `Activities`（单条收起态沿用直达 Level 2 特例，全透出组仅保留 `[Native]`）。
- **明确边界与平滑降级**：
  - 归因粒度为 Step / Turn 级，不强行将改动挂到具体某一条 `shell` 命令；同轮期间用户或外部编辑器的并发保存会一并进入整轮快照；
  - 仅覆盖会话当前 `Location` 所属 Git 工作树；非 Git 仓库（含非 Git 会话通过 `workdir` 跨入 Git 子目录，`snapshot === undefined`）、`.gitignore` 忽略文件、`> 2 MiB` 未追踪文件、工作区外路径、嵌套 `.git` 子模块内容以及回合结束后才落盘的后台 Shell 进程均属于宿主快照盲区，缺失时平滑降级为仅展示内置工具统计，不报错。

---

## 五、运行模式与扩展体系

### 1. 运行模式对比

| 模式 | 原生视图关系 | 展示范围 |
| --- | --- | --- |
| **`replace`（全量替代）** | 隐藏原生折叠摘要行，在活动组原位挂载插件容器并保持原滚动锚点稳定；保留并去重原生权限审批区；根行右端提供 `[Native]` 一键切回原生展开视图，收起原生视图后自动恢复 | 覆盖全部内置活动 + 已注册重点条目 |
| **`append`（共存，默认）** | 原生折叠行保持不动，插件容器紧贴其正下方；用户点开原生折叠组时自动隐藏插件容器，收起后恢复 | 仅展示已注册的重点条目，无匹配时不渲染任何内容 |

### 2. 提取优先级链路
每条工具调用按以下顺序匹配提取器，首个命中生效：
1. **内置专属适配器**：`session-spawn`、`session-qa`（可在 `cli.json` 独立开关或覆写 `defaultDetail`）；
2. **`cli.json` 声明式规则（`rules`）**：`match` 支持精确名与 `*` 通配符（整串匹配）；
3. **运行期外部注册口**：第三方 TUI 插件动态注册的提取器（执行异常会被静默隔离，不中断消息流或其他提取器）；
4. **内置兜底（仅 `replace` 模式）**：按第四章映射总表兜底渲染；若前三层已命中，在 `replace` 模式下仍自动继承底层工具的写操作标记、Diff 数据、路径链接与聚合桶计数。

### 3. 运行期外部注册协议
通过全局符号 `globalThis[Symbol.for("opencode.tui.grok-style-activities")]` 暴露注册口，无插件加载顺序依赖：

```text
registry.register(extractor) -> unsubscribe()

extractor(toolPart, { sessionTitle(sessionID) }) -> CardItem | undefined
  CardItem 核心字段：
    callID, status, bucket, verb, subject
    可选: targetLabel, meta, details, body, error, jumpTo,
          defaultDetail, maxLines, spotlight, mutating, concurrent, exitCode,
          diffStats, diffs[], diffFallback, links[], syntaxPreview, counts[]
```

---

## 六、`cli.json` 配置说明

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `mode` | `"append" \| "replace"` | `"append"` | 运行模式；推荐使用 `"replace"` |
| `defaultGroupExpand` | `"list" \| "collapsed"` | `"list"` | 活动组默认展开态；`"list"` 默认展开至 Level 1 |
| `pinErrors` | `boolean` | `true` | `replace` 收起态下自动透出失败调用 |
| `pinMutating` | `boolean` | `false` | `replace` 收起态下自动透出 `shell`/`edit`/`write`/`patch` |
| `defaultMaxLines` | `number`（`≥ 0`） | `12` | Level 2 正文默认最大预览行数；`0` 表示不截断 |
| `adapters` | `Record<"session-spawn" \| "session-qa", { enabled, defaultDetail }>` | 均启用、`"collapsed"` | 内置跨会话适配器的开关与默认展开态 |
| `rules` | `Array<{ match, verb, spotlight?, subjectFields?, bodyField?, defaultDetail?, maxLines? }>` | `[]` | 声明式通用工具匹配规则（`match` 支持 `*` 通配符） |

本地配置示例：

```json
{
  "package": "./tui-plugins/grok-style-activities",
  "options": {
    "mode": "replace",
    "pinErrors": true,
    "pinMutating": false,
    "defaultGroupExpand": "list",
    "defaultMaxLines": 12,
    "adapters": {
      "session-spawn": { "enabled": true, "defaultDetail": "collapsed" },
      "session-qa": { "enabled": true, "defaultDetail": "collapsed" }
    },
    "rules": []
  }
}
```

---

## 七、显性降级、回归清单与适配注记

### 1. 显性降级契约
- 当宿主会话上下文、活动组锚点或原生折叠摘要行缺失/结构不符，或运行期渲染抛出异常时，插件必须立即：
  1. 停止接管并恢复所有已隐藏的原生折叠摘要行；
  2. 在输入框上方（`session.composer.top`）展示可点击的错误提示条：`[!Activities Ver Err!] Host compatibility error (native view restored; click for details)` 及 `[×]` 关闭按钮；
  3. 点击提示条弹出包含当前 OpenCode 版本、渠道与错误详情的告警弹窗，不影响正常对话。

### 2. 回归核对清单
1. **挂载与权限去重**：`replace` 模式下原生摘要行被平稳替代、滚动位置稳定；等待权限审批的卡片正常显示且不与清单重复；点击 `[Native]` 无视口跳动，收起原生视图后切回插件视图。
2. **默认展开与聚合头**：`defaultGroupExpand: "list"` 下默认展开至 Level 1，单条普通步骤不误跳 Level 2；收起态下聚合头仅统计折叠中的普通步骤（含进行时态与绿红 `+A -D`），单条普通步骤点击头行直达 Level 2，全透出组仅保留 `[Native]`；`pinErrors` 与 `pinMutating` 透出正常。
3. **动态更新与状态保持**：同轮调用从 `0 → 1 → N` 增量更新，四阶段状态过渡自然，不重置人工展开态；展开/收起 Level 0 按严格时间序排布且不丢失子项展开态。
4. **交互与链接**：拖选复制正文不误触折叠；`@<标题>` 会话链接就绪后带下划线且左键直跳目标 Tab；文件路径按住 `Cmd` 悬停显示原生下划线、`Cmd+点击` 打开对应目录（文件进父目录，`Glob`/`Grep` 进目标目录）；展开态标题行右端 `[Copy]` 复制净正文并弹提示，Level 2 `[Jump]` 正常跳转。
5. **内联 Diff、语法染色与联动**：`Edit` / `Patch`（`patch ≤ 64 KB`）在 Level 2 渲染单栏 Diff（多文件带路径头与绿红 `+A -D`），收起上层 Level 0 时组内已展开的 Diff 自动收起；`Read`（去行号壳）/ `Write` / `Code` 与 Markdown 正文（`.md`、`Thought` 完成后、`Spawn`、`Ask`/`Send`/`Answer`、`WebFetch`）在 `≤ 64 KB` 时按源码语法染色（含 Markdown 内嵌代码块），超限或流式生成中回落纯文本，深浅主题均可读；`maxLines: 0` 可真全展开不截断。
6. **兼容与降级**：`append` 模式下原生折叠组展开时插件容器自动隐藏、收起恢复；`cli.json` 新增规则无需改代码即可生效；模拟宿主适配异常时自动恢复原生视图并显示可点击的 `[!Activities Ver Err!]`。
7. **工作区快照补录与去重**：通过 Python 生成 diff + `/usr/bin/patch`、Shell 重定向或脚本生成器写入文件时，本轮结束自动拉取一次 `session.diff`，在最后一个活动组末尾展示 1 条 `Changed` 补录条目（支持 Level 2 内联 Diff）并计入聚合头 `Edited N files +A -D`；同轮内 `edit` 与 `shell` 连续修改同一文件时不重复计数；脏工作区（含未提交与已暂存改动）不受污染；后台 Shell 或用户并发编辑不误归因到单条命令；非 Git 目录、`.gitignore` 文件、`> 2 MiB` 未追踪文件及纯只读轮次下零报错且平滑降级。
8. **批量工具、`skill`、非零退出、截断、耗时与并发波次**：`*_batch_read` 按 `items.length` 归入 `read` 桶、路径去重后渲染摘要与目录链接（且 OSC 8 URL `≤ 512 B`），`*_batch_fetch`/`batch_grep`/`batch_glob`/`batch_git` 展示条目摘要与计数，部分失败显示 `M failed`、全失败触发错误态与 `pinErrors`（解析结果按 `part.state` `WeakMap` 缓存）；`skill` 展示技能名；`shell` 保持原始 `status`（`completed` + 非零退出仅在 `meta` 展示单个局部着色的 `exit N`，不整行标红、不重复显示、不触发 `pinErrors`），多行/串联脚本剥离无信息前导后以 `; ` 展平保留串联痕迹且不压平 `heredoc`；`metadata.truncated` 显示 `truncated` 徽标；未经审批且耗时 `≥ 1.0s` 的工具展示时长（经 `pendingToolIDs` 审批的隐藏耗时）；同消息并发 `≥ 2` 个工具展示纯 ASCII `|` 并发波次标记且无行尾错位。

### 3. OpenCode V2 宿主适配注记（非规范正文）
- 当前公开 API 尚未提供消息流内 slot；在 OpenCode V2.4.3+ 中，活动组锚点位于会话上下文的 `anchors`（原内部符号 `qL.anchors`），每个锚点容器（`qoBox`）首子节点为原生折叠摘要行（`Qv`，带固定 3 列左内边距），其后为权限审批卡片（`Sl`）。
- `replace` 模式将插件容器挂在锚点容器末尾以保持锚点高度非零（确保滚动定位稳定），仅切换首子节点的可见性来隐藏/恢复原生摘要行。
- 语法高亮适配注记：V2.4.3+ 内置 Tree-sitter 语言名使用 `csharp`（非 `c_sharp`）、`typescriptreact`、`javascript`、`markdown`（支持 `markdown_inline` 与围栏代码块注入）；使用 `CodeRenderable` 时需显式设 `conceal: false`、`streaming: false`、`drawUnstyledText: true` 与 `fg: theme.text.base`，通过完整原文 + `maxHeight` 配合 `TextBufferView` 测量折行实现限行截断，中文 Markdown 走 `wrapMode: "char"` 规避多字节断行问题，且不套用 `LineNumberRenderable`。
- 快照契约适配注记（已核对至 V2.4.5）：
  - V2 `shell` 工具 `metadata` 不含 `files`；每条 `SessionMessageAssistant` 的 `snapshot`（`{ start?, end?, files? }`）为 Step 级独立影子 Git 快照，仅在 Git 仓库下可用且遵循 `.gitignore` 与 2 MiB 未追踪单文件上限；公开 `context.client.session.diff` 硬校验 `from`/`to` 必须为 `user` 消息 ID（User Turn 级），暂无按任意 `SnapshotID` 查询单步 Diff 的公开 RPC（后续可跟踪上游 `anomalyco/opencode#44511` 的 mutation epochs 演进）。
  - Solid 实时缓存缺口：服务端会将 `step.ended`/`step.failed` 的 `files` 写入持久化消息，但客户端实时缓存（`packages/client/src/solid/data.ts`）仅补 `ended` 的 `end`、缺 `files` 且未补 `failed` 的 `end`；插件需在 `setup` 中通过公开 `context.data.on` 订阅 `session.step.ended` / `session.step.failed`，按 `sessionID + assistantMessageID` 缓存并与历史消息 `snapshot` 合并投影，以保持纯只读轮次零额外请求。
  - 轮次边界：`session/diff.ts` 在存在 `idle` marker 的会话中以相邻 `idle` 分轮（忙时送达的 steer `user` 仍属同一轮），应以本轮首个已投递 `user` ID 为 canonical key、到 `idle` 时拉取；无 marker 的旧历史按下一条 `user` 分界，不以 `assistant.finish` 判定轮次结束。
  - 路径归因与坐标归一化：`write` 成功回执仅含 `output`，按成功 `write` 的 `input.path` 归因，`edit`/`patch` 优先取 `metadata.files`；快照路径相对 Git 工作树根，而内置工具路径可能相对有效 `cwd`，须统一到同一基准坐标后再做路径去重与差集比较。

### 4. 参考实现
- [`xai-org/grok-build`](https://github.com/xai-org/grok-build)：`scrollback/state/groups.rs`、`verb_group.rs`、`blocks/tool/sent_message.rs`、`blocks/tool/other.rs`。
- `nt-cubic/opencode-enhanced-sidebar`：OpenCode V2 工具消息字段提取参考。
- `susususutie/opencode-user-message`：OpenCode V2 宿主消息流容器探测参考。
