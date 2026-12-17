# OpenCode 输入框状态栏与快捷菜单（`prompt-toolbar`）使用、复现与修改说明

这篇文档对应 OpenCode **2.4.2+**（兼容 V2.4+ TypeScript TUI）。本插件为独立 TUI 插件，整合了早期的 `local.prompt-models`、`local.goal-bar` 以及内置右侧页脚 `opencode.prompt.footer`，在输入框上下提供四项能力：

1. **快捷按钮与上方浮层菜单**：在页脚左侧展示 `[Models] [<当前模型> · <当前档位> ▾]  [Goal / Resume]  [Spell]`（Home 页显示 `[Resume]`，Session 页显示 `[Goal]`）。点击模型按钮在正上方弹出浮层：上半区为左右双栏（左 `Favorites`、右 `Effort`），下半区为 `Presets` 组合方案列表（一键打包绑定 `plan` / `build` 两套模型与档位），可在一个菜单内连续操作，点外部 / 再点按钮 / 按 `Esc` 才关闭；点击 `[Spell]` 在正上方弹出自定义快捷语单栏菜单，选中后将常用语插入输入框当前光标处而不自动提交。`Presets` 与 `[Spell]` 默认均显示（未配置时给出空态提示），并各提供独立开关按需隐藏。
2. **静默等待状态与实时计时**：仅在会话运行中且对话区尚无可见输出的空窗期，于原生滚动条与 `esc interrupt` 右侧紧贴显示简短状态与实时秒数；一旦出现正文、思考标题、工具调用、重试或压缩提示即自动隐身。
3. **右侧状态区接管（上下文细线进度条 + `[Commands]` + `[SideBar]`）**：禁用内置 `opencode.prompt.footer` 后，在页脚右侧单行展示后台任务计数、5 字符宽低饱和三色细线进度条 + 上下文用量、会话费用 `$cost`、可点击的 `[Commands]` 按钮，以及最右端的 `[SideBar]` 侧边栏开关按钮。
4. **顶部自动 Goal 状态栏（子模块 `goal.tsx`）**：当前会话存在原生 `/goal` 时，在**输入框正上方**自动显示一行灰底 Goal 状态与 `[pause]` / `[resume]` / `[clear]` 快捷控制栏，支持点击展开/收起多行详情；无 Goal 时自动隐藏不占空间。

---

## 一、定位配置目录与登记方式

不同安装方式与系统下配置目录不同，先在目标终端执行：

```sh
opencode debug paths
opencode --version
```

- 以 `debug paths` 输出的 **`config` 目录**为根目录（本机为 `~/.config/opencode`），下文相对路径均以此为准。配置目录优先级：`OPENCODE_CONFIG_DIR` → `$XDG_CONFIG_HOME/opencode` → 家目录 `.config/opencode`（Windows 取 `USERPROFILE`，不用 `%APPDATA%`）。
- 确认版本为 V2.4+（读取插件目录中的 `tui.tsx`，不读 `plugin.toml` / Luau；`opencode upgrade` 只换可执行文件，不会覆盖配置目录）。

需要落盘的两处文件：

1. **插件源码**：`<config>/tui-plugins/prompt-toolbar/tui.tsx`（主入口）与 `<config>/tui-plugins/prompt-toolbar/goal.tsx`（顶部 Goal 状态栏子模块）
   - 无需执行 `npm install`，宿主自动提供 `@opencode/plugin/tui`、`@opencode/plugin/rpc`、`@opentui/core`、`solid-js`。
   - 不要放进 `<config>/plugins/`（服务端会扫描该目录，缺少服务端入口会报错）。
2. **终端配置**：`<config>/cli.json`
   - 严格 JSON，不能写注释；保留已有字段。
   - 在最外层 `plugins` 数组中登记插件（如原已登记 `"./tui-plugins/prompt-models"`，替换为本插件，避免页脚出现重复按钮）。如需配置 `Presets` 组合方案、`[Spell]` 快捷语或显隐开关，改用对象形式传入 `options`：

```json
{
  "package": "./tui-plugins/prompt-toolbar",
  "options": {
    "showPresets": true,
    "showSpells": true,
    "spellLabel": "Spell",
    "presets": [
      {
        "id": "plan",
        "label": "规划：Gemini 2.5 Pro",
        "plan": { "providerID": "google", "modelID": "gemini-2.5-pro" },
        "build": { "providerID": "google", "modelID": "gemini-2.5-pro" }
      },
      {
        "id": "exec",
        "label": "执行：GPT-5",
        "plan": { "providerID": "openai", "modelID": "gpt-5", "variant": "medium" },
        "build": { "providerID": "openai", "modelID": "gpt-5", "variant": "low" }
      },
      {
        "id": "general",
        "label": "通用：Gemini + GPT-5",
        "plan": { "providerID": "google", "modelID": "gemini-2.5-pro" },
        "build": { "providerID": "openai", "modelID": "gpt-5", "variant": "low" }
      }
    ],
    "spells": [
      "常用提示词示例",
      {
        "label": "简短标题",
        "text": "写入输入框的完整提示词"
      }
    ]
  }
}
```

   - `presets` 中每个 agent 项既支持对象 `{ "providerID", "modelID", "variant" }`，也支持简写字符串 `"providerID/modelID#variant"`。
   - `spells` 中每项既支持简写字符串（显示文案与插入文本相同），也支持对象 `{ "label": "菜单显示名", "text": "写入输入框的文本" }`（省略 `label` 时回退为 `text`）。
   - `showPresets`（默认 `true`）与 `showSpells`（默认 `true`）分别控制 `Presets` 区域和 `[Spell]` 按钮的显隐：默认开启，未配置条目时在菜单内显示空态提示以便新用户发现功能；不需要时设为 `false` 即可隐藏。
   - `spellLabel`（默认 `"Spell"`）可自定义 `[Spell]` 按钮显示的短文案。
   - 路径相对 `<config>` 目录，**不要写 `~`**，也不要登记到 `opencode.json(c)`。
   - 由于本插件接管了页脚右侧区域，需在同一 `plugins` 数组中追加 **`"-opencode.prompt.footer"`** 禁用内置右侧页脚，避免出现重复的 `ctrl+p commands` 与 token 用量（如需回退内置右侧页脚，移除 `"-opencode.prompt.footer"` 即可）。

保存后，已打开的终端约 1~2 秒自动热重载，**不要为了重载插件去停共享的 `opencode serve`**。若未生效，依次排查：
1. 在 OpenCode 中执行 `/plugins`，找到 `prompt-toolbar`（失败行按空格查看错误详情）；
2. 执行 `/reload`；
3. 关闭并重新打开终端窗口。

**迁移到其他机器**：在目标机器执行 `opencode debug paths` 找到配置目录，按相同相对路径拷贝 `tui-plugins/prompt-toolbar/` 下的 `tui.tsx` 与 `goal.tsx`，在目标 `cli.json` 登记插件并加 `"-opencode.prompt.footer"`（不拷贝可执行文件和含密钥的 `opencode.json`）。

---

## 二、界面结构与交互行为

### 1. 插槽整体布局

```mermaid
flowchart TB
  subgraph top ["session.composer.top（仅会话，输入框正上方通栏）"]
    G["append: session.composer.top<br/>[pause/resume] [clear] | ◎ goal : 目标 | 详情<br/>(goal.tsx，无 Goal 时隐藏)"]
  end
  subgraph footer ["prompt.footer（输入框下方一行，gap=2）"]
    direction LR
    B["before: prompt.footer<br/>[Models] [&lt;当前模型&gt; · &lt;当前档位&gt; ▾]  [Goal / Resume]  [Spell]<br/>(flexShrink=0)"]
    N["原生 prompt.footer.status<br/>[spinner] esc interrupt / 闲时路径<br/>(flexGrow=1)"]
    W["append: prompt.footer.status<br/>静默等待文案 + 秒数<br/>(flexGrow=1000, 仅静默期渲染)"]
    F["prompt.footer.file<br/>编辑器文件名"]
    R["append: prompt.footer<br/>后台计数 · 5字符进度条 + 上下文用量 · $cost  [Commands]<br/>(替代内置 opencode.prompt.footer)"]
    S["after: prompt.footer<br/>[SideBar]<br/>(最右端，仅主会话 normal 显示)"]
  end
  subgraph overlay ["app（主列根部绝对定位层）"]
    M["append: app<br/>全屏透明遮罩 + 浮层菜单<br/>(模型菜单：Favorites / Effort / Presets；快捷语菜单：Spells，zIndex=100)"]
  end
  B --> N --> W --> F --> R --> S
  B -.点击模型按钮或 Spell 同步锚点与开关.-> M
```

### 2. 页脚快捷按钮与上方双栏浮层菜单

- **按钮排布**：`[Models]` 与合并后的模型/档位快捷按钮间隔 1 格，与 `[Goal]`/`[Resume]`、以及 `[Spell]` 之间间隔 2 格。在 shell 输入模式或窄屏打断提示（`!input.showDetails`）时自动整体隐藏。
  - `[Models]`：分发原生 `model.list`。
  - **动作按钮（按页面自动区分）**：
    - **Home 页（`!input.sessionID`）**：显示 `[Resume]`，分发原生 `session.list` 打开历史会话列表。
    - **Session 页（`!!input.sessionID`）**：显示 `[Goal]`，向当前会话输入栏预填 `/goal complete and ready for review` 而不自动回车提交。输入栏为空时直接写入并将光标留在末尾；已有内容时在首行前插入 `/goal complete and ready for review\n`（保留既有文本及 `@file` / `[Pasted ...]` 等 extmarks 附件），光标停在首行末尾；若输入栏已以 `/goal` 开头则仅聚焦输入框不重复插入。
  - **自定义快捷语按钮（`[Spell]`，文案支持 `options.spellLabel` 覆盖）**：
    - 在 Home 页与 Session 页均显示，位于 `[Goal]`/`[Resume]` 右侧；通过 `options.showSpells: false` 可隐藏（隐藏后不占宽度预算）。
    - 点击在按钮正上方弹出单栏 `Spells` 菜单（视觉风格与 `Effort` / `Presets` 保持一致）。未配置 `options.spells` 时默认不隐藏按钮，菜单内显示空态提示（`No spells configured`）。
    - 鼠标左键点击或键盘 `↑`/`↓` + `Enter` 选中某项后：**立即关闭浮层并将对应文本写入输入框而不自动发送**，随后恢复输入框焦点。输入框为空时直接写入；已有草稿时插入到**当前光标位置**（若光标前紧邻非空白字符则自动补一个空格，保留既有文本及 `@file` / `[Pasted ...]` 等 `extmarks`）。
  - **模型与档位合并按钮（`[<当前模型> · <当前档位> ▾]`）**：点击弹出左右双栏浮层（左 `Favorites`、右 `Effort`）。
    - 按钮文案实时显示**当前选中模型名**（与该模型是否已加入收藏无关；目录缺名时回退模型 ID，无当前模型时回退 `Fav`）及**当前生效档位**（如 `low` / `Default`）；当前模型无可用档位时省略档位部分，显示 `[<当前模型> ▾]`；窄屏下优先截断模型名，保留档位与 ` ▾` 箭头。
    - 若因版本升级导致宿主 `local.model` 反射失败或调用异常，左侧替换为红色 `[!Ver Err!]`（点击弹出 `alert` 显示 OpenCode 版本、通道、错误栈与 `[Models]` 替代提示，不静默失败）；此时若当前模型支持档位，旁边保留独立的 `[<当前档位> ▾]` 按钮（仅弹出 `Effort` 单栏），保证 Effort 切换不受影响。
- **浮层内容与交互**：
  - **上左栏（`Favorites`）**：仅列出当前 location 可用的收藏模型，按**当前 location 公开模型目录顺序固定排序**（缺失项按模型 key 兜底排序）；点选直接切换模型，**不写入 `recent`、不插入对话 `model-switched` 消息**，并自动恢复该模型上次记忆的 Effort 档位；Speed 变体模型通过 `experimental.speed.base` 归一化到基础模型后匹配高亮；未收藏任何模型时仅显示 `No favorites configured`。
  - **上右栏（`Effort`）**：首项为 `Default`（对应 `undefined`），其余为当前模型的 variant 列表；当前模型无可用档位时显示暗色 `No variants available`。
  - **下方区域（`Presets` 组合方案，默认在非子会话时显示，可通过 `options.showPresets: false` 关闭）**：
    - 展示预设的 `plan` + `build` 组合方案；未配置 `options.presets` 时保留该区块并显示空态提示（`No presets configured`），避免初始化用户难以发现该能力；当前生效的方案以亮黄色 + `●` 标出，若所有方案均无 `●`，表示当前会话处于**自定义状态**。
    - 点击或 `Enter` 选中某方案后：**立即应用当前 agent 对应的模型与思考档位，且保持菜单打开**（方便二次确认或改选）；同时更新 `lastPresetId` 供后续新会话继承，并将该方案绑定到当前会话。
    - **切换 agent 自动对齐**：在绑定了方案的会话（或 Home 页）中按 `Shift+Tab` 切换 `plan` ↔ `build` 时，自动切到该方案为目标 agent 配置的模型与思考档位，不受 `model.json` 的 `recent` 或全局 `variant` 干扰。
    - **自动退回自定义**：在会话或 Home 页手动修改模型或档位，只要与当前方案不匹配即自动取消方案选中（移除 `●`），后续切模式不再强行拉回；此操作**不清空 `lastPresetId`**。
    - **新会话继承与会话隔离**：通过 `context.storage.store("presets")` 持久化 `lastPresetId` 与 `bySession`（最多保留 200 条并在 `session.deleted` 时自动清理）。进入 Home 页时继承 `lastPresetId`，发出首条消息创建新会话后将当时的方案固化到 `bySession[newSessionID]`；直接 Resume 打开未记录的历史老会话一律视为自定义状态，不会误改其模型。
    - **兼容 `session-comm` 派生会话**：当未记录会话存在 `session.metadata["session-comm"]` 时，首次初始化优先按其 `profile`（命中已配置 `presets` 或显式 `null`）写入 `bySession[sid]`，不受 5 秒新建窗口与 `lastPresetId` / `homeVisitPreset` 覆盖影响。

```mermaid
flowchart TD
  H["进入 Home 页"] --> HI["读取 lastPresetId<br/>应用当前 agent 对应模型与档位"]
  HI --> HS{"在 Home 页操作"}
  HS -->|"点选方案 P"| HP["更新 homePreset = P 与 lastPresetId = P"]
  HS -->|"手动改模型或档位"| HC["homePreset 退回自定义<br/>不清空 lastPresetId"]
  HP --> SEND["发送首条消息创建新会话"]
  HC --> SEND
  HI --> SEND
  SEND --> BIND["固化写入 bySession[newSessionID]<br/>后续与其他会话隔离"]
  BIND --> SW["会话内切换 plan / build"]
  SW --> CHK{"bySession[sid] 是否绑定方案"}
  CHK -->|"已绑定方案 P"| APPLY["自动对齐 P 对应目标 agent 的模型与档位"]
  CHK -->|"自定义 / 历史老会话"| KEEP["保持原生行为，不干预"]
```

  - **尺寸稳定与防跳动**：
    - 上半区两栏选项均从上往下排列，整体高度以选项较多的一栏为准（最多 10 行，上方空间不足时按 `Presets` 区高度动态扣减，避免顶出屏幕）。
    - 打开菜单时根据当前模型、所有收藏模型以及 `Presets` 目标模型的可用档位**一次性预计算最大行数与栏宽并锁定**（同时以“只扩不缩”兜底），确保本次打开期间切换任意模型或方案时菜单宽高完全静止、鼠标悬停行不跳动。
    - 终端极窄（放不下双栏）时自动降级或压缩栏宽，保证不溢出主列。
  - **外框与配色**：选项区外上方带有一行与菜单等宽、与边框同色的顶部横线，以及各区水平居中的标题（`Favorites` / `Effort` / `Presets`）；底板覆盖标题区，最底边框紧贴按钮上方。配色与原生 `dialog` 主题一致：底板 `theme.surface("dialog").background.base`、边框与分隔/横线 `theme.surface("dialog").border.base`、标题 `theme.surface("dialog").text.muted`、当前激活区焦点行底色 `background.action.primary.focused`（仅激活区显示焦点底色，避免多光标）；各区当前生效项统一以亮黄色（`theme.text.feedback.warning.base`）加 `●` 前缀标出。
  - **不自动关闭的连续操作体验**：
    - 鼠标点击或键盘 `Enter` 选中模型、档位或组合方案后**立即生效且保持菜单打开**；切换模型或方案后右栏 `Effort` 实时刷新为当前模型的档位并高亮当前生效档位。
    - 键盘支持 `↑`/`↓` 在当前区移动、`←`/`→` 切换 `Favorites` / `Effort`、`Tab` 在 `Favorites → Effort → Presets` 间循环（自动跳过空区）、`Enter` 应用当前项、`Esc` 关闭菜单。
    - 点击弹窗外部区域、再次点击触发按钮、按 `Esc` 或切换路由时关闭菜单，并按 `routeKey` 守卫恢复原焦点（跨路由或打开原生弹窗时不抢焦点）；任一浮层打开时直接点 `[Models]` / `[<当前模型> · <当前档位> ▾]` / `[Goal]` / `[Resume]` / `[Spell]` 会自动关闭当前浮层并一步触发目标动作或切换浮层。

### 3. 静默等待状态与实时计时

仅当会话处于 `running`、处于 `normal` 输入模式且 `showDetails` 为真，同时对话区尚无明确视觉反馈时，在 `esc interrupt` 右侧紧贴显示（文字使用 `theme.text.base`，格式如 `等待响应 4s`）：

| 状态文案 | 触发条件 | 计时起点 |
| --- | --- | --- |
| `思考中` | 活跃 `assistant` 尚无可见输出，且最后一个 part 为未完成且去除 `[REDACTED]` 后为空的 `reasoning` | `part.time?.created ?? active.time.created` |
| `等待下一轮` | 活跃 `assistant` 尚无可见输出（或尚未创建），且同轮上一条已结算 `assistant` 为 `finish === "tool-calls"` 并含工具调用 | `previous.time.completed ?? active?.time.created ?? enteredAt` |
| `等待响应` | 已创建未完成空 `assistant`（无前置工具轮） | `active.time.created` |
| `准备中` | 会话刚进入 `running`，尚未投影出新的未完成 `assistant` 且无同轮工具轮或终态回复 | 进入 `running` 的本地时间戳 |

以下情况对话区已有明确反馈，插件自动返回 `null` 隐藏：
- 存在运行中的 `compaction` 或 `!shell`；
- 活跃 `assistant` 存在 `retry` 倒计时，或已包含任意 `tool` part、非空 `text`、非空 `reasoning`；
- 同轮上一条已结算 `assistant` 已有可见终态输出或错误（运行标志尚未清除的瞬时窗口）。

### 4. 右侧状态区（后台任务计数、上下文细线进度条、`[Commands]` 与 `[SideBar]`）

禁用内置 `opencode.prompt.footer` 后，页脚右侧由本插件统一接管，全程保持严格 **1 行高度**：

```text
1 subagent · ━━━╸━ 340.2K (61%) · $7.23  [Commands]  [SideBar]
```

- **运行中后台任务计数（`live`，有运行项时显示）**：
  - 复刻原生 `opencode.prompt.footer` 行为：存在运行中的 `script` / `subagent` / `shell` 时，在上下文用量左侧显示可点击计数（如 `1 subagent ·`），悬停高亮为正文色，点击分发 `session.child.first` 并切到首个活跃后台 tab。
- **上下文用量与细线进度条（仅 Session 页且存在 token 统计时显示）**：
  - 进度条直接放在上下文用量文本**左侧**（间隔 1 格），右侧显示 `<tokens> (<percent>%)`（格式与原生一致，如 `340.2K (61%)`），后接 `· $<cost>`（费用大于 0 时显示）。
  - 进度条固定 **5 字符宽 = 10 半格**（每半格代表 10%）：
    - 字符采用 **`━`（U+2501，满格 = 2 半格 = 20%）** + **`╸`（U+2578，左半格 = 1 半格 = 10%）**，未填充底槽使用暗灰 `━`（`theme.border.base`）。
    - **格子数向上取整**：`steps = percent <= 0 ? 0 : Math.min(10, Math.ceil(percent / 10))`（如 0% 画 0 格，41%–50% 画 5 半格 `━━╸━━`）。
    - **颜色按原始未取整 `percent` 判定（低饱和红/黄/绿）**：
      - `< 50%`：低饱和绿（例如 `45%` 向上取整画 5 半格，颜色仍保持绿色）
      - `50% <= percent < 80%`：低饱和黄
      - `>= 80%`：低饱和红
  - Home 首页或尚无对话 token 的新会话不显示进度条与用量。
- **`[Commands]` 按钮**：
  - 替代原有的 `ctrl+p commands` 静态文案，复用 `Button` 样式（平时 `muted`、仅悬停高亮），点击触发原生 `command.palette.show` 打开命令面板；原有 `Ctrl+P` 快捷键继续生效。
  - 在 `shell` 模式下隐藏 `[Commands]` 与用量，改回显示 `esc exit shell mode`（窄屏显示 `esc shell`），与原生行为一致。
- **`[SideBar]` 按钮（状态栏最右端，`after: "prompt.footer"`）**：
  - 复用 `Button` 样式（平时 `muted`、仅悬停高亮，不额外高亮区分侧边栏展开态），点击触发原生 `session.sidebar.toggle` 切换侧边栏（宽屏右侧分栏，宽度 ≤ 120 列浮层弹出）。
  - 在 **Home 首页（`!input.sessionID`）**、**子 Agent 会话（`session?.parentID` 非空）**、`shell` 模式或 `!input.showDetails` 时自动隐藏。
- **窄屏 / 打开侧边栏时的逐级降级**：
  - 优先保住 `[SideBar]`，其次保住上下文比例；当主列可用宽度不足（例如展开 42 列侧边栏或缩窄终端）时，按以下顺序逐级裁剪：
    1. 隐藏 `$cost`
    2. 隐藏后台任务计数 `live`
    3. 隐藏 `[Commands]`
    4. 上下文用量从 `━━━╸━ 340.2K (61%)` 精简为 `━━━╸━ 61%`（仅保留比例与左侧进度条）
    5. 隐藏进度条，仅保留 `61%`
    6. 极限窄屏仅保留 `[SideBar]`（直到原生 `!input.showDetails` 时整体隐藏）
- **防误触与浮层联动**：
  - 点击 `[Commands]` / `[SideBar]` / `live` 计数松手前检查 `context.renderer.getSelection()?.getSelectedText()`，有拖选文本时不误触；
  - 浮层菜单展开期间直接点 `[Commands]` / `[SideBar]` 会自动关闭浮层并一步触发对应命令。

### 5. 顶部自动 Goal 状态栏（`goal.tsx`，`session.composer.top`）

```text
[操作按钮...] | ◎ 状态 : 目标内容 | 详情文本
```

- **默认态（单行）**：目标内容与详情文本折叠空白为单行，超出宽度截断（`wrapMode="none" truncate`）；没有 `reason` 时省略末尾的 `| 详情文本`；当前会话无 Goal 时自动隐藏不占空间。
- **点击目标/详情文本区**：在**单行截断**与**多行展开（`wrapMode="word"`）**之间切换（带 `getSelectedText()` 防误触）；切换会话或 Goal 被清空时自动收起。
- **点击操作按钮**：悬停高亮为正文色，左键松开调用 `context.client.session.command({ sessionID, name: "goal", text: "pause" | "resume" | "clear" })`；执行期间防连点，失败时弹 `error` toast。

| `status` | 显示按钮 | 状态文案 | 状态配色（Theme Token） |
| --- | --- | --- | --- |
| `active` | `[pause]` `[clear]` | `◎ goal` | `theme.text.muted` |
| `paused` | `[resume]` `[clear]` | `◎ goal paused` | `theme.text.feedback.warning.base` |
| `complete` | `[clear]` | `◎ goal met` | `theme.text.feedback.success.base` |

- 目标内容：`theme.text.base`；详情文本、分隔符、按钮默认态：`theme.text.muted`；整体背景：`theme.background.raised.base`。
- **数据来源（`opencode.goal` RPC）**：通过 `Rpc.define({ id: "opencode.goal" })` 声明 `get({ sessionID })` 与 `changed` 事件，随 `sessionID` 变化拉取并订阅实时更新，在 `onCleanup` 中退订与取消过期回调。

---

## 三、工作原理与核心契约

1. **零副作用直切收藏模型与 agent 联动（SolidJS Owner 树反射）**
   - OpenCode V2.4.2 公开的 `context.ui.model` 仅暴露 `current()` 和 `variant.*`，尚未提供收藏列表、指定模型切换与当前 agent 读取接口。
   - 插件在 `<Toolbar>` 渲染期调用 `getOwner()`，沿 `owner.owner` 与 `owner.context` 原型链遍历 Symbol 属性，按鸭子类型匹配宿主 `LocalProvider` 上同一个 context 对象的 `local.model`（校验 `favorite`、`available`、`set`）与 `local.agent`（可选校验 `current()`）。
   - 切换模型时调用 `localModel.set({ providerID, modelID })`（不传 `recent: true`），与原生模型选择走同一条路径且不修改 `model.json` 的 `recent`。
   - 方案绑定状态通过官方 `context.storage.store("presets")` 持久化，并通过 `session.created` / `session.deleted` 事件精确区分新建会话与历史老会话、自动清理已删会话记录。
   - 一旦 OpenCode 上游在 `context.ui.model` / `agent` 补齐公开接口，只需替换 `resolveLocal()` 即可无缝切换为官方 API。
2. **不抖动紧贴左侧状态末尾的布局**
   - 原生 `prompt.footer.status` 容器带 `flexGrow={1}`（`flexBasis="auto"`）。
   - 插件在 `append: "prompt.footer.status"` 挂载 `flexGrow={1000} flexShrink={10} minWidth={0}` 的容器：剩余空间按 `1:1000` 分配，常规宽度下原生容器刚好贴合 `[spinner] esc interrupt`，等待文案紧跟其右侧 2 格；文案长度变化或消失时滚动条位置完全不动，窄屏时优先截断等待文案；非静默期返回 `null`，闲时路径显示零影响。
3. **跨垂直标签栏的浮层坐标与路由守卫**
   - `<Slot path="app" />` 位于主列容器内部（开启垂直标签栏时主列 `x > 0`），浮层通过 `anchor.x - shield.x` / `anchor.y - shield.y` 做相对坐标换算，并监听 `renderer.on("frame", ...)` 与 `onSizeChange` 跟随重排。
   - `context.ui.router.current()` 返回的是复用的 SolidJS Store proxy，插件通过 `routeKey()` 提取纯字符串快照（`home` / `[session, sessionID]` / `[plugin, id, name]`）追踪路由变化与守护焦点恢复。
4. **右侧后台计数、上下文用量、低饱和配色与原生命令分发**
   - 后台任务计数全部走公开 `context.data` API：通过 `context.data.job.list(sessionID)`、`context.data.session.family(sessionID)` + `context.data.session.status(id)`、`context.data.shell.list(context.location)` 统计运行中的 `scripts` / `subagents` / `shells`，点击分发 `session.child.first`。
   - 上下文用量全部走公开 `context.data` API：从 `context.data.session.message.list(sessionID)` 找到最新一条带 token 统计（且未在 `revert.messageID` 之后）的 assistant 消息，汇总 `input + output + reasoning + cache.read + cache.write`，除以 `context.data.location.model.list(...)` 中对应模型的 `limit.context` 计算精确 `percent`；费用直接读取 `context.data.session.cost(sessionID)`。
   - 低饱和红/黄/绿通过将主题语义色（`theme.text.feedback.success.base` / `warning.base` / `error.base`）与 `theme.text.muted` 按比例混色得到（如 70% 语义色 + 30% `muted`），深浅主题自动适配。
   - `[Commands]` 与 `[SideBar]` 分别通过 `context.keymap.dispatch("command.palette.show")` 和 `context.keymap.dispatch("session.sidebar.toggle")` 调用原生命令，零私有状态依赖。
5. **原生命令与插槽定位速查（复刻必备）**
   - 按钮均通过 `context.keymap.dispatch(id)` 分发原生命令（分发前检查 `context.keymap.commands()` 中存在且未禁用）：

| 按钮 / 入口 | 命令 id | 备注 |
| --- | --- | --- |
| `[Models]` | `model.list` | 打开原生模型列表 |
| `[Resume]` | `session.list` | 仅 Home 页显示 |
| `[Goal]` | 渲染树定位写入 | 仅 Session 页显示；从 `pageButton.parent` 沿父链向上（不到 root）定位唯一的可见多行 `EditBufferRenderable`（需带 `extmarks`，不盲目回退 `currentFocusedRenderable`），通过 `setCursor(0, 0)` + `insertText` 预填 `/goal complete and ready for review` 而不提交（禁用 `replaceText`，避免清空 extmarks/附件） |
| `[Spell]` | 浮层菜单 + 渲染树定位写入 | Home 页与 Session 页均显示（可用 `options.showSpells: false` 隐藏、`options.spellLabel` 自定义文案）；选中条目后复用 `findPromptEditor` 在当前光标处 `insertText` 写入预设短语而不提交，并关闭浮层聚焦输入框 |
| 后台任务计数（`live`） | `session.child.first` | 传入首个活跃 tab 名（`scripts` / `subagents` / `shell`） |
| `[Commands]` | `command.palette.show` | 打开命令面板，原 `Ctrl+P` 快捷键继续生效 |
| `[SideBar]` | `session.sidebar.toggle` | 切换侧边栏，仅主会话 `normal` 模式显示 |

   - 插槽定位规则：一次 `context.ui.slot(...)` 只能声明 `before` / `prepend` / `append` / `after` / `replace` 之一；页脚行本身为两端对齐且自带 `gap={2}`，`before: "prompt.footer"` 在最左，`append: "prompt.footer"` 在右侧，`after: "prompt.footer"` 在整行最右端；同一组紧邻按钮必须包在同一次 `render` 的 `<box>` 中，避免被父级 `gap={2}` 拉散；切勿对 `prompt.footer` 使用 `replace`。

---

## 四、避坑与常见修改指引

### 避坑清单
- **界面只读 `tui.tsx`，不读 `plugin.toml` / Luau**：目录若缺少 `tui.tsx` 会被静默标记为 `unsupported` 且不弹错，按钮直接消失。
- **不要放进 `<config>/plugins/`，且 `cli.json` 路径不能写 `~`**：`plugins/` 会被服务端扫描并报 `Plugin entrypoint not found`；`cli.json` 相对路径从配置目录解析，`~` 不会展开。
- **按钮必须设 `selectable={false} wrapMode="none" flexShrink={0}`**：否则点击可能变成选中文本，窄终端下会被折行或压扁；悬停高亮需用每个按钮独立的 `createSignal` + `onMouseOver` / `onMouseOut` 改 `fg`（TypeScript 宿主不支持原生 `hover_fg`）。
- **点击无反应或按钮消失的常见排查**：点击无反应先查 `cli.json` 是否误设 `"mouse": false`；处于 `shell` 模式或窄屏打断提示（`< 80` 列）时 `showDetails` 为假会自动隐藏按钮，属于正常行为。
- **不要直接比较 `context.ui.router.current()` 对象引用**：宿主路由是原地 `reconcile` 的 Solid store，必须按 `route.type` / `sessionID` 等字段比较。
- **打开原生弹窗前先关浮层**：调用 `dialog.alert` 或 `keymap.dispatch("model.list")` 前必须先弹出自定义 `keymap.mode`（`prompt-toolbar-menu`），避免和原生 `modal` 模式交错。
- **非静默期必须返回 `null`**：不要渲染空 `<box>`，否则会抢走 `flexGrow` 导致闲时路径被挤没。
- **Goal 状态栏避坑**：
  - 不要读 `session.metadata`（2.4+ 原生 `/goal` 已迁至 `opencode.goal` RPC）；
  - 不要用 `session.prompt` 发 `/goal ...`（只会当普通消息发出，必须走 `session.command`）；
  - 不要用 `theme.decrease(theme.background.raised.base, 2)` 做更暗背景（暗色主题下会把背景拉亮，直接用 `theme.background.raised.base`）。

### 常见修改指引
- **增删或修改组合方案 / 快捷语及开关**：直接编辑 `~/.config/opencode/cli.json` 中 `prompt-toolbar` 的 `options.presets`、`options.spells`、`options.showPresets`、`options.showSpells` 与 `options.spellLabel`，保存后自动热重载，无需改代码。
- **修改等待状态配色**：在 `WaitingStatus` 中调整 `<text fg={context.theme.text.base}>`（改回暗色可用 `context.theme.text.muted`）。
- **调整浮层最大显示行数 / 最小栏宽**：在 `Overlay` 的 `layout()` 中修改 `10`（上半区最大可见行数）、`6`（`Presets` 区最大可见行数），或在初始化处修改 `favoriteWidth`（默认 `19`）与 `effortWidth`（默认 `14`）。
- **调整当前生效项颜色**：在 `Overlay` 的 `foreground()` 中修改 `context.theme.text.feedback.warning.base`。
- **调整 Goal 状态栏背景/默认展开**：在 `goal.tsx` 中修改外层 `<box>` 的 `backgroundColor`（`theme.background.raised.base` / `theme.background.raised.high` / 删除即透明），或将 `expanded` 初始值改为 `true`。

---

## 五、验收清单

1. `/plugins` 中 `prompt-toolbar` 状态为 `active` 且无报错。
2. Home 页左下角显示 `[Models] [<当前模型> · <当前档位> ▾]  [Resume]  [Spell]`，点击 `[Resume]` 打开历史会话列表；Session 页显示 `[Models] [<当前模型> · <当前档位> ▾]  [Goal]  [Spell]`，点击 `[Goal]` 向输入栏预填 `/goal complete and ready for review` 且不自动提交（空输入直接写入、已有文本/附件时加在首行并保留 extmarks 与撤销栈、已以 `/goal` 开头时不重复插入）；无 variant 的模型自动省略按钮中的档位段，窄屏优先截断模型名并保留档位与 `▾`。
3. 点击 `[Spell]` 在正上方弹出 `Spells` 单栏菜单：未配置 `options.spells` 时默认显示按钮并在菜单中展示空态提示；配置条目后支持鼠标点击与 `↑`/`↓` + `Enter` 选中，立即关闭浮层并将文本插入输入框当前光标处且不自动提交（已有非空白前文时自动补空格，保留既有文本与 extmarks）；将 `options.showSpells` 设为 `false` 后按钮隐藏且不占宽度，设置 `options.spellLabel` 可替换按钮文案。
4. 点击合并按钮，浮层紧贴按钮正上方弹出（上：左 `Favorites` / 右 `Effort`；下：`Presets` 组合方案列表，未配置时默认显示空态提示，设为 `options.showPresets: false` 后隐藏），顶部有等宽横线与各区居中标题，各区当前生效项以亮黄色 + `●` 标出，仅激活区显示焦点高亮；任一浮层打开时点击另一个浮层触发按钮可一步切换。
5. 在浮层内用鼠标点击或 `Enter` 选择收藏模型、档位或组合方案后：**菜单不关闭**、宽高不跳动、右栏 `Effort` 实时刷新；点击外部区域、再点触发按钮、按 `Esc` 或切换路由才关闭并恢复焦点。
6. 选中某套 `Presets` 方案后：当前 agent 立刻切到对应模型与档位，按 `Shift+Tab` 切换 `plan` ↔ `build` 时自动对齐另一模式的模型与档位；手动改单边模型或档位后，`Presets` 区 `●` 消失（退回自定义状态）且不再强行拉回。
7. 在任意会话选中某套方案后，新开会话（进入 Home 页）自动继承该方案并应用；发首条消息变成正式会话后与其他会话相互隔离；直接 Resume 历史老会话不覆写原模型。
8. 通过左栏切换模型后：收藏顺序不变、`~/.local/state/opencode/model.json` 的 `recent` 不变、对话区不插入 `model-switched`；切到无档位模型时菜单不关闭，右栏显示 `No variants available` 且键盘焦点留在左栏。
9. 清空收藏后左栏仅显示 `No favorites configured`；反射失败时显示红色 `[!Ver Err!]`（点击弹版本与报错 `alert`），且当前模型支持档位时旁边保留独立的 `[<当前档位> ▾]` 单栏入口。
10. 发送消息首轮等待与工具调用完成后，在 `esc interrupt` 右侧紧贴显示对应等待文案与实时秒数，滚动条位置不抖动；对话区出现正文、Thinking、工具、重试、压缩或 `!shell` 时等待文案立即隐身，空闲时恢复原生路径显示。
11. 在 `~/.config/opencode/cli.json` 加入 `"-opencode.prompt.footer"` 后，页脚右下角不再出现重复的 `ctrl+p commands`；Session 页有 token 统计时单行显示 `━━━╸━ <tokens> (<percent>%) · $<cost>  [Commands]  [SideBar]`，全程保持 1 行高度不跳动。
12. 验证进度条取整与变色边界：0% 为 0 格，45% 向上取整画 5 半格但颜色保持低饱和绿，50%–79% 为低饱和黄，≥ 80% 为低饱和红；有后台子代理/shell 运行时显示可点击计数并能跳转；点击 `[Commands]` 打开命令面板且 `Ctrl+P` 仍有效；点击 `[SideBar]` 正常开关侧边栏（Home 页与子 Agent 会话中自动隐藏）；缩窄窗口或展开侧边栏时按约定优先级逐级裁剪，始终保住 `[SideBar]` 与上下文比例。
13. 验证顶部自动 Goal 状态栏：无 Goal 的会话输入框上方不出现多余灰条；存在 `/goal` 时输入框正上方出现灰底状态栏，默认单行截断、点击目标/详情可展开与收起，点击 `[pause]` / `[resume]` / `[clear]` 实时更新状态。
