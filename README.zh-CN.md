# OpenCode UE Pack

[English](README.md)

面向 OpenCode V2 的终端体验增强插件包，包含三个纯前端 TUI 插件：**`prompt-toolbar`**、**`grok-style-activities`** 和 **`lovely-mermaid`**。

![会话内整体效果：紧凑活动流卡片、Goal 状态条与底部工具栏](docs/assets/session-view.png)

## 核心用法

### 模型方案菜单（`[Model · Effort ▾]`）

![Favorites、Effort 与 Presets 三区弹窗菜单](docs/assets/preset-menu.png)

点击输入框底部的模型按钮可展开三区菜单（**Favorites** 收藏模型 / **Effort** 思考档位 / **Presets** 模型方案）：

- 在 `cli.json` 的 `options.presets` 中按角色组合模型方案（例如 `plan` 用推理模型、`build` 用高速编码模型）。`Presets` 区默认展示（未配置时显示空态提示），可通过 `options.showPresets: false` 隐藏。
- 选中某个方案即绑定到当前会话：**在会话内切换 `plan` / `build` 时会自动切到对应的模型与思考档位**，无需每次手动重选。
- 新建会话自动继承上次方案；手动调整模型或档位时自动退出方案回到自定义。搭配 [opencode-session-comm](https://github.com/realamex/opencode-session-comm) 使用时，`spawn_session(profile=...)` 会自动绑定对应方案。

### 新分页 `[Resume]` 快捷按钮

![新分页首页底部栏的 Resume 快捷按钮](docs/assets/new-tab-bar.png)

在空白新分页（尚未进入具体会话）时，工具栏中的 `[Goal]` 会自动切换为 **`[Resume]`**，一键呼出会话列表快速恢复历史会话；进入会话后自动切回 `[Goal]`，一键向输入栏首行预填 `/goal complete and ready for review` 且不自动提交（保留已有草稿文本与附件）。

### 终端 Mermaid 渲染（`lovely-mermaid`）

![lovely-mermaid 终端 Mermaid 图表渲染效果](docs/assets/mermaid-preview.png)

## 包含插件与功能一览

- **`prompt-toolbar`**：输入框底部工具栏（`[Models]`、收藏/档位/方案弹窗、`[Resume]`/`[Goal]`、`[Spell]` 自定义快捷语弹窗，选中后写入输入框光标处且不自动发送；`Presets` 与 `[Spell]` 默认均展示空态提示并支持 `showPresets` / `showSpells` 独立开关、`[Commands]`、`[SideBar]`）、等待响应计时、上下文用量进度条、会话费用统计，以及顶部 Goal 状态条（`pause` / `resume` / `clear`）。
- **`grok-style-activities`**：Grok 风格紧凑工具活动流，支持折叠/展开活动组、语法高亮预览、内联统一 Diff、基于宿主工作区快照的 Shell/外部文件变更按轮补录与净去重、MCP 批量工具与 `skill` 摘要、Shell 非零退出/截断/耗时徽标与并发波次标记、目录链接跳转、会话跳转，并内置 `opencode-session-comm`（`spawn_session` / `ask` / `send` / `answer`）卡片适配。
- **`lovely-mermaid`**：终端 Mermaid 图表渲染器，支持横向拖拽滚动与 `[Copy Diagram]` / `[Copy Source]` 一键复制，运行时依赖独立的 [lovely-mermaid](https://github.com/xl0/lovely-mermaid)（Apache-2.0）。

## 安装

```sh
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/prompt-toolbar'
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/grok-style-activities'
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/lovely-mermaid'
```

**纯 TUI 插件只在 `cli.json` 注册，切勿写入 `opencode.json`。** 本地克隆可运行 `./install.sh --all` 或按插件选装，再按 [examples/cli-snippet.json](examples/cli-snippet.json) 合并配置。若 `plugin add` 未注册 TUI 条目，可将同一 Git spec 写入 `cli.json` 的 `plugins` 数组。运行 `./install.sh --uninstall` 可卸载本仓库创建的软链。

## 兼容性与文档

`prompt-toolbar` 与 `grok-style-activities` 针对 OpenCode **v2.4.x**，依赖 Solid Owner Context 与 OpenTUI 内部布局实现；若后续版本不兼容会自动回退到原生控件与活动视图，不影响正常对话。详细中文文档见 `docs/`。
