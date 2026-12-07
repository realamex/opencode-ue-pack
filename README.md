# OpenCode UE Pack

[简体中文](README.zh-CN.md)

Three OpenCode V2 TUI plugins: **prompt-toolbar** for model presets and prompt status, **grok-style-activities** for compact tool activity cards, and **lovely-mermaid** for terminal Mermaid diagrams.

```sh
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/lovely-mermaid'
```

Substitute one of the other plugin directories to install it. **Register these TUI-only plugins in `cli.json`, never in `opencode.json`.** For a local clone, run `./install.sh --all` or select individual plugins, then merge the relevant entries from [the CLI example](examples/cli-snippet.json). If `plugin add` does not register a TUI entry, place the same Git spec in `cli.json` under `plugins`. Run `./install.sh --uninstall` to remove links owned by the clone.

The toolbar and activity view target OpenCode **v2.4.x** and inspect private Solid owner and OpenTUI layout state. If that integration fails, use the native controls or activity view. The renderer uses the external [lovely-mermaid](https://github.com/xl0/lovely-mermaid) package (Apache-2.0).

Detailed notes in `docs/` are maintained in Chinese only. We cannot maintain translations; feel free to use AI to translate them.
