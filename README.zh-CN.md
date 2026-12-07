# OpenCode UE Pack

[English](README.md)

三个 OpenCode V2 终端插件：**prompt-toolbar** 提供模型预设和输入状态，**grok-style-activities** 将工具调用整理成紧凑活动卡片，**lovely-mermaid** 在终端渲染 Mermaid 图表。

```sh
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/lovely-mermaid'
```

替换插件子目录即可安装其他插件。**纯 TUI 插件只在 `cli.json` 注册，切勿写入 `opencode.json`。** 本地克隆可运行 `./install.sh --all` 或选装插件，再按[示例](examples/cli-snippet.json)合并配置。若 `plugin add` 未注册 TUI 条目，可将同一 Git spec 写入 `cli.json` 的 `plugins` 数组。运行 `./install.sh --uninstall` 可卸载本仓库创建的软链。

工具栏与活动流针对 OpenCode **v2.4.x**，依赖 Solid Owner Context 和 OpenTUI 布局内部实现；不兼容时可使用原生功能。渲染器依赖独立的 [lovely-mermaid](https://github.com/xl0/lovely-mermaid)（Apache-2.0）。详细中文文档见 `docs/`。
