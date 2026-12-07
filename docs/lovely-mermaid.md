# OpenCode LovelyMermaid 渲染器（`lovely-mermaid`）设计与使用说明

这篇文档对应 OpenCode **2.4.2+** 终端界面（TUI）。本插件为独立 TUI 插件，用于替换内置的 `opencode.merman` Mermaid 渲染器，底层采用零依赖的 [`lovely-mermaid`](https://github.com/xl0/lovely-mermaid)（源自 Grok Build 的纯终端 Unicode 框线渲染器并做了解析与字素宽度增强），在终端内输出高可读性的 Unicode 框线图，并支持宽图鼠标横向拖拽滚动。

---

## 一、定位配置目录与登记方式

先在目标终端确认配置路径与版本：

```sh
opencode debug paths
opencode --version
```

- 以 `debug paths` 输出的 **`config` 目录**为根目录（本机为 `~/.config/opencode/`），下文相对路径均相对此目录。
- 确认版本为 V2.4+（读取插件目录下的 `tui.tsx`）。

需要落盘的三处文件：

1. **插件源码**：`<config>/tui-plugins/lovely-mermaid/tui.tsx`
   - 宿主运行时自动提供 `@opencode/plugin/tui` 与 `@opentui/core` 单例。
   - 第三方纯逻辑依赖 `lovely-mermaid` 安装在 `<config>/package.json`（不额外安装 `@opentui/core`）。
   - 不要放进 `<config>/plugins/`（该目录会被服务端扫描，缺少服务端入口会报错）。
2. **终端配置**：`<config>/cli.json`
   - 严格 JSON，不能写注释；保留已有字段，不要覆盖。
   - 在最外层 `plugins` 数组中追加 **`"-opencode.merman"`**（禁用内置 Merman 渲染器）与 **`"./tui-plugins/lovely-mermaid"`**。
   - 路径相对 `<config>` 目录，不要写 `~`，也不要登记到 `opencode.json(c)`。
3. **模型行为约束（可选但推荐）**：`<config>/AGENTS.md`
   - 追加 Mermaid 渲染适配规则，引导模型避开不支持的图类型与上游已知边界。

---

## 二、为什么替换默认 `opencode.merman`

OpenCode 内置 `packages/merman` 在复杂 `flowchart LR` + `subgraph` 场景下存在 4 个核心短板：

1. **120 列硬上限强折方向**：宽度超过 120 列时直接抛弃 `LR` 改画 `TD` 竖排，并触发同层折行。
2. **跨 `subgraph` 连线污染节点归属**：`parser.ts` 在子图内解析跨组边时，会把已归属其他子图的节点错误拉入当前子图，导致源子图变空框。
3. **全局平铺 + 外围总线绕线**：含 `subgraph` 时关闭交叉最小化，避障时把连线甩到全图最外侧绕圈穿框。
4. **菱形节点体积过大**：阶梯缺口大菱形占满垂直空间，破坏对齐。

`lovely-mermaid` 采用与 Grok Build 同源的**自底向上递归分治布局**，跨组边在公共祖先层自动聚合，不做强行折向，并通过 `Intl.Segmenter` 实现字素簇级宽度计算，显著改善中文与复杂框线的对齐效果。

---

## 三、工作原理与渲染管线

```mermaid
flowchart LR
  Fence["Markdown mermaid 代码块"] --> Render["lovely-mermaid render()"]
  Render -->|成功| Theme["语义角色 / classDef 映射"]
  Render -->|返回 null| Cache{"lastGood 缓存?"}
  Cache -->|有上一帧| Theme
  Cache -->|无缓存| Fallback["返回 undefined<br/>回退高亮源码块"]
  Theme --> Styled["构造 OpenTUI StyledText"]
  Styled --> Box["DiagramBlock (BoxRenderable)<br/>画布横向拖拽 + 底部复制栏"]
```

### 1. 语义配色与主题适配
`lovely-mermaid` 的 `render()` 输出结构化 `art.styled`（每行若干带 `role` 与可选 `classes` 的 span），插件直接映射到 OpenCode 当前主题的 `RGBA` 颜色（深/浅色自动适配）：

| `span.role` | 视觉含义 | 映射主题色 |
| --- | --- | --- |
| `border` | 节点边框、子图外框、分隔线 | 柔和次级色（`text.base` 与 `text.muted` 混合） |
| `text` | 节点、参与者、类成员正文 | `theme.text.base` |
| `edge` | 连接线与箭头 | `theme.text.muted`（或强调色） |
| `edgeLabel` | 边上的文字标签 | `theme.text.base` + 微弱半透明底色 |
| `title` | 标题行 / 源码框标题 | 主题强调色（`categorical` 随深浅模式取 300/700） |
| `none` | 空白填充 | 默认无色 |

如果源码中声明了 `classDef` 与 `:::class`，插件调用 `lovely-mermaid` 导出的 `resolveClassStyle` 解析 `fill` / `stroke` / `color` / `font-weight`，通过 `parseColor` 转为 `RGBA` 叠加到对应节点上。

### 2. 超宽图交互与底部复制栏
- **画布行为保持不变**：
  - 渲染时不向 `lovely-mermaid` 施加宽度截断，保留完整 `LR` 布局。
  - `StaticDiagramRenderable` 继承 `TextRenderable`，设置 `width: "100%"`、`height: art.plain.length`、`wrapMode: "none"`、`selectable: false`。
  - **鼠标左键横向拖拽**：平滑修改 `this.scrollX` 查看超宽图表右侧内容。
  - **滚轮隔离**：仅拦截 `left` / `right` 横向滚轮事件，不拦截 `up` / `down`，保证会话历史上下滚动正常。
- **底部 1 行极简复制栏**（通过外层 `BoxRenderable` 纵向包裹画布与操作栏，固定占 1 行高度，避免流式结束时跳动）：
  ```text
  ◇ mermaid  [Copy Diagram]  [Copy Source]
  ```
  - **`[Copy Diagram]`**：复制用无语言标记的 Markdown 代码围栏包裹的纯文本 Unicode 框线图（`art.plain.join("\n")`）。围栏至少使用 3 个反引号，且长于图内最长的连续反引号，避免粘贴时裁掉首行缩进或提前闭合代码块。
  - **`[Copy Source]`**：复制原始 Mermaid 源码（`token.text`）。
  - **视觉与防误触**：默认采用柔和次级色（`theme.text.muted`），鼠标悬停高亮为正文色（`theme.text.base`）；点击前检查 `renderer.getSelection()?.getSelectedText()`，避免拖选别处文本松手时误触按钮。
  - **剪贴板策略与诚实反馈**：复用 `@opentui/core` 的 `createClipboard`（`destination: "best-available"`，本地原生剪贴板优先、远程 SSH 回退 OSC 52，写入前剔除 `\0` 字符，插件卸载时调用 `dispose()`）；点击后按钮短暂切换为 `[Copied!]` / `[Copy failed]`（约 1.5 秒恢复），Toast 区分「已复制到剪贴板」「已通过终端发送复制请求（未确认写入）」与「复制失败」。

### 3. 流式输出防闪与容错
- **忽略流式 `warnings`**：AI 流式输出时每帧几乎都有未闭合语法告警，不以 `art.warnings.length > 0` 拦截渲染，只要 `render()` 返回有效 `art` 即直接展示。
- **`lastGood` 兜底缓存**：以 `context.defaultRender()?.id` 为稳定 key 缓存上一帧成功渲染结果；若流式途中某帧短暂返回 `null`，沿用上一帧防止闪回源码。
- **销毁清理**：监听 `RenderableEvents.DESTROYED` 在微任务中释放缓存，避免内存泄漏；并对相同 `(token.text, themeMode)` 缓存计算结果，避免重绘时重复布局。

---

## 四、支持范围与已知边界

### 支持的图表类型（9 种）
- `flowchart` / `graph`（含 `LR`/`RL`/`TD`/`BT`、嵌套 `subgraph`、v2 节点形状、`classDef`）
- `sequenceDiagram`
- `stateDiagram` / `stateDiagram-v2`（含嵌套复合状态）
- `classDiagram`
- `erDiagram`
- `gitGraph`
- `timeline`
- `mindmap`
- `pie`

### 已知边界
1. **不支持 `gantt`**：遇到甘特图时 `render()` 返回 `null`，自动回退为普通语法高亮源码块。
2. **多条带标签边汇入同一节点（上游 Issue #10）**：多条前向边指向同一目标且各自带边标签时，目前仅保留第一条边的标签，其余会被静默丢弃。
3. **极窄子图的长标题截断**：子图标题远宽于内部节点时会被截断为 `...`，属于紧凑布局的刻意取舍。
4. **OSC 8 超链接不生效**：TUI 端通过 `StyledText` 渲染，忽略 `click` 生成的 `span.href`。

---

## 五、配套 `AGENTS.md` 规则（建议）

将以下规则追加到 `<config>/AGENTS.md`，可减少模型触发已知边界：

```markdown
## Mermaid 渲染适配（lovely-mermaid）
- 图表类型限定在 `flowchart`/`graph`、`sequenceDiagram`、`stateDiagram-v2`、`classDiagram`、`erDiagram`、`gitGraph`、`timeline`、`mindmap`、`pie` 内；不要画 `gantt`（不支持，时间排期改用 `timeline`）。
- 多条边汇入同一个目标节点时，不要在多条汇入边上同时写标签（渲染器已知 Bug 会静默丢弃第一条之后的标签）；需要区分语义时把说明放进前驱节点内。
- 节点文案尽量精简（单行建议 ≤ 12 个汉字 / 24 英文字符），`subgraph` 标题尽量简短，避免在窄子图框上被截断为 `...`。
- 节点标签只使用纯文本与 `<br/>` 换行，不要嵌套 `<b>`/`<i>` 等 HTML 格式或 `click` 交互链接（TUI 端无效）。
- 需要强调关键节点或状态差异时，可适度使用 `classDef` + `:::class` 配色，避免给所有节点上色导致视觉杂乱。
- 目标界面默认底色是黑色，高亮时慎用亮色背景（`fill` 优先用低饱和深色，或仅设置 `stroke` 与 `color`）。
```

---

## 六、回退与卸载

如需切回 OpenCode 原生 Mermaid 渲染器：

1. 打开 `<config>/cli.json`，从 `plugins` 数组中移除 `"-opencode.merman"` 与 `"./tui-plugins/lovely-mermaid"`。
2. 重启 OpenCode 终端客户端即可生效（无需删除插件目录或依赖，按需清理即可）。
