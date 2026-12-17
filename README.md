# OpenCode UE Pack

[简体中文](README.zh-CN.md)

A TUI user-experience pack for OpenCode V2 combining three frontend plugins: **`prompt-toolbar`**, **`grok-style-activities`**, and **`lovely-mermaid`**.

![Active session view with compact activity cards, Goal bar, and prompt toolbar](docs/assets/session-view.png)

## Highlights & Intended Usage

### Model Preset Menu (`[Model · Effort ▾]`)

![Model, Effort, and Preset popup menu](docs/assets/preset-menu.png)

Click the model button in the prompt footer to open a three-section popup (**Favorites**, **Effort**, and **Presets**):

- Define per-agent model combos in `cli.json` under `options.presets` (for example, a deeper reasoning model for `plan` and a faster coding model for `build`). The `Presets` section is shown by default with an empty-state hint if unconfigured, and can be hidden via `options.showPresets: false`.
- Selecting a preset binds it to the current session: **toggling between `plan` and `build` automatically switches the model and reasoning effort** without manual re-selection.
- New sessions inherit your last preset; manually changing the model or effort cleanly exits preset mode back to custom. When used with [opencode-session-comm](https://github.com/realamex/opencode-session-comm), `spawn_session(profile=...)` binds the matching preset automatically.

### New-Tab `[Resume]` Shortcut

![New tab footer showing the Resume shortcut](docs/assets/new-tab-bar.png)

On a blank new tab (before starting a session), the `[Goal]` button automatically switches to **`[Resume]`**, opening the session picker (`session.list`) in one click so you can jump back into a recent session immediately. Inside an active session, it switches back to `[Goal]`, which pre-fills `/goal complete and ready for review` on the first line of the prompt without submitting (preserving any existing draft text and attachments).

### Terminal Mermaid Diagrams (`lovely-mermaid`)

![Terminal Mermaid diagram rendered by lovely-mermaid](docs/assets/mermaid-preview.png)

## Included Plugins & Features

- **`prompt-toolbar`**: Prompt footer toolbar with `[Models]`, Favorites / Effort / Presets popup, `[Resume]` / `[Goal]`, `[Spell]` custom quick-prompt popup (inserts configured phrases at the cursor without submitting; `Presets` and `[Spell]` are visible by default with empty hints and individual `showPresets` / `showSpells` switches), `[Commands]`, `[SideBar]`, live waiting timer, context-window progress bar, session cost, and top Goal bar (`pause` / `resume` / `clear`).
- **`grok-style-activities`**: Grok-style compact tool activity cards replacing or appending to native groups, with inline syntax-highlighted code previews, unified file diffs, turn-level workspace snapshot diff tracking for shell/external edits, MCP batch tool & `skill` summaries, shell non-zero exit / truncation / duration badges, parallel tool-wave markers, clickable file links, session jump links, and built-in adapters for `opencode-session-comm` (`spawn_session` / `ask` / `send` / `answer`).
- **`lovely-mermaid`**: Terminal ASCII/Unicode Mermaid diagram renderer with horizontal drag-scrolling and `[Copy Diagram]` / `[Copy Source]` buttons, powered by the external [lovely-mermaid](https://github.com/xl0/lovely-mermaid) package (Apache-2.0).

## Installation

```sh
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/prompt-toolbar'
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/grok-style-activities'
opencode plugin add 'github:realamex/opencode-ue-pack#main::path:tui-plugins/lovely-mermaid'
```

**Register these TUI-only plugins in `cli.json`, never in `opencode.json`.** For a local clone, run `./install.sh --all` (or pick individual flags), then merge the relevant entries from [examples/cli-snippet.json](examples/cli-snippet.json). If `plugin add` does not register a TUI entry, place the same Git spec in `cli.json` under `plugins`. Run `./install.sh --uninstall` to remove links owned by the clone.

## Compatibility & Docs

`prompt-toolbar` and `grok-style-activities` target OpenCode **v2.4.x** and inspect internal Solid owner and OpenTUI layout state; if a future host update breaks that integration, they fall back gracefully to native controls and activity views.

Sorry—due to limited time and energy, I do not maintain multi-language translations for the other docs. All detailed documentation in [`docs/`](docs/) is written in Chinese; please use an AI tool to translate it as needed.
