import {
  BoxRenderable,
  CodeRenderable,
  DiffRenderable,
  RGBA,
  RenderableEvents,
  StyledText,
  SyntaxStyle,
  TextAttributes,
  TextBuffer,
  TextBufferView,
  TextRenderable,
  Yoga,
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  type ClipboardService,
  type Renderable,
} from "@opentui/core"
import { Plugin } from "@opencode/plugin/tui"
import { dirname, isAbsolute, resolve, sep } from "node:path"
import { createEffect, createMemo, createSignal, getOwner, onCleanup, Show } from "solid-js"
import { toolTruncated } from "./adapters/builtin"
import { activityGroups } from "./grouping"
import { createExtractor, parseOptions, sharedRegistry } from "./registry"
import { displayBody, scrubSingleLine, truncateWidth } from "./sanitize"
import type { CardItem, PluginOptions } from "./types"
import { needsWorkspaceDiff, supplementWorkspace, workspaceTurns, type Snapshot, type WorkspaceResult, type WorkspaceTurn } from "./workspace"

type Context = Plugin.Context
type DiffWrap = "word" | "char" | "none"
type FileDiff = NonNullable<CardItem["diffs"]>[number]
type GroupTarget = { type: "group"; groupID: string }
type Host = {
  readonly sessionID: string
  config: { session?: { verbosity?: string }; debug?: { turn_tokens?: unknown }; diffs?: { wrap?: DiffWrap } }
  anchors: {
    get(target: GroupTarget): { node: BoxRenderable } | undefined
    list(): readonly { target: GroupTarget | { type: "part" } }[]
  }
  groupExpanded(id: string, kind: "activity"): boolean
  setGroupExpanded(id: string, expanded: boolean, anchor?: Renderable): void
}

type Interaction = {
  groupOpen: Map<string, boolean>
  itemOverride: Map<string, boolean>
  itemShowAll: Set<string>
}
type DetailView = {
  box: BoxRenderable
  header: BoxRenderable
  meta: TextRenderable
  error: TextRenderable
  text: TextRenderable
  jump: TextRenderable
  more: TextRenderable
}
type CardView = {
  box: BoxRenderable
  row: BoxRenderable
  wave: TextRenderable
  prefix: TextRenderable
  target: TextRenderable
  suffix: TextRenderable
  copy: TextRenderable
  detail?: DetailView
  item: CardItem
  hovered: boolean
  targetHovered: boolean
  copyHovered: boolean
  expanded: boolean
}
type GroupView = {
  anchor: BoxRenderable
  box: BoxRenderable
  header: TextRenderable
  headerRow?: BoxRenderable
  nativeHeader?: Renderable
  native?: TextRenderable
  list: BoxRenderable
  cards: Map<string, CardView>
  cleanup(): void
  revision?: number
  width?: number
  theme?: Context["theme"]
  wrapMode?: DiffWrap
  directory?: string
}

function resolveHost(sessionID: string): Host {
  const seen = new Set<object>()
  const missing = new Set<string>()
  for (let owner = getOwner(); owner; owner = owner.owner) {
    for (let value = owner.context; value && !seen.has(value); value = Object.getPrototypeOf(value)) {
      seen.add(value)
      for (const key of Object.getOwnPropertySymbols(value)) {
        const candidate = Reflect.get(value, key) as Partial<Host> | undefined
        if (candidate?.sessionID !== sessionID) continue
        const fields = [
          !candidate.config && "config", typeof candidate.anchors?.get !== "function" && "anchors.get",
          typeof candidate.anchors?.list !== "function" && "anchors.list",
          typeof candidate.groupExpanded !== "function" && "groupExpanded",
          typeof candidate.setGroupExpanded !== "function" && "setGroupExpanded",
        ].filter(Boolean)
        if (!fields.length) return candidate as Host
        missing.add(fields.join(", "))
      }
    }
  }
  throw new Error(missing.size ? `grok-style-activities host missing: ${[...missing].join("; ")}` : "No matching grok-style-activities session context in the Solid Owner chain")
}

function bindClick(context: Context, node: TextRenderable, click: () => void, hover?: (active: boolean) => void, enabled?: () => boolean) {
  const selected = () => Boolean(context.renderer.getSelection()?.getSelectedText())
  let pressed = false
  node.onMouseDown = (event) => { pressed = event.button === 0 }
  node.onMouseOver = () => hover?.(true)
  node.onMouseOut = () => { pressed = false; hover?.(false) }
  node.onMouseDrag = node.onMouseDragEnd = () => { pressed = false }
  node.onMouseUp = (event) => {
    const clicked = pressed && event.button === 0 && !selected()
    pressed = false
    if (!clicked || enabled?.() === false) return
    event.stopPropagation()
    click()
  }
}

function jumpToSession(context: Context, sessionID: string | undefined) {
  if (!sessionID) return
  if (context.ui.tabs.enabled()) context.ui.tabs.focus(sessionID)
  else context.ui.router.navigate({ type: "session", sessionID })
}

function action(context: Context, label: string, run: () => void, selectable = false): TextRenderable {
  const node = new TextRenderable(context.renderer, { content: label, wrapMode: "none", height: 1, flexShrink: 0, selectable })
  node.fg = context.theme.text.muted
  bindClick(context, node, run, (hovered) => { node.fg = hovered ? context.theme.text.base : context.theme.text.muted })
  return node
}

async function copyBody(context: Context, clipboard: ClipboardService, node: TextRenderable, body: string) {
  let feedback: { message: string; variant: "error" | "info" | "success" } = { message: "Copy failed", variant: "error" }
  try {
    const result = await clipboard.writeText(body.replaceAll("\0", ""), { destination: "best-available", selection: "clipboard" })
    if (result.host.status === "written") feedback = { message: "Copied to clipboard", variant: "success" }
    else if (result.terminal.status === "attempted") feedback = { message: "Copy request sent to terminal (not confirmed)", variant: "info" }
  } catch {
    // The terminal and host paths can both be unavailable.
  }
  if (!node.isDestroyed) context.ui.toast.show(feedback)
}

const graphemes = new Intl.Segmenter()

function preview(body: string, width: number, maxLines: number) {
  const lines: string[] = []
  for (const source of displayBody(body).split("\n")) {
    let line = ""
    let columns = 0
    for (const { segment } of graphemes.segment(source)) {
      const size = Bun.stringWidth(segment)
      if (columns + size > width && line) {
        lines.push(line)
        if (lines.length >= maxLines) return { text: lines.join("\n"), clipped: true }
        line = ""
        columns = 0
      }
      line += size > width ? truncateWidth(segment, width) : segment
      columns += Math.min(size, width)
    }
    if (lines.length >= maxLines) return { text: lines.join("\n"), clipped: true }
    lines.push(line)
  }
  return { text: lines.join("\n"), clipped: false }
}

function makeColumn(context: Context, indent = false) {
  return new BoxRenderable(context.renderer, {
    flexDirection: "column", flexShrink: 0, width: "100%", minWidth: 0,
    ...(indent ? { border: ["left"] as const, borderColor: context.theme.border.base, paddingLeft: 1 } : {}),
  })
}

function makeDetail(context: Context, card: CardView, toggleFull: () => void): DetailView {
  const { renderer, theme } = context
  const box = makeColumn(context, true)
  const header = new BoxRenderable(renderer, { flexDirection: "row", flexWrap: "wrap", flexShrink: 0, columnGap: 1 })
  const meta = new TextRenderable(renderer, { height: 1, wrapMode: "none", minWidth: 0, flexShrink: 1, fg: theme.text.muted })
  const error = new TextRenderable(renderer, { wrapMode: "word", flexShrink: 0, fg: theme.text.feedback.error.base })
  const text = new TextRenderable(renderer, { wrapMode: "none", flexShrink: 0, fg: theme.text.base, selectable: true })
  const jump = action(context, "[Jump]", () => jumpToSession(context, card.item.jumpTo))
  const more = action(context, "[Show full text]", toggleFull)
  header.add(meta)
  header.add(jump)
  box.add(header)
  box.add(error)
  box.add(text)
  box.add(more)
  card.box.add(box)
  return { box, header, meta, error, text, jump, more }
}

function updateDetail(context: Context, detail: DetailView, item: CardItem, width: number, showAll: boolean, inlineDiff: boolean,
  views: ReturnType<typeof createDetailViews>, wrapMode: DiffWrap,
) {
  const { theme } = context
  const meta = scrubSingleLine(item.details ?? "")
  const actionWidth = item.jumpTo ? 7 : 0
  const metaWidth = width > actionWidth + 1 ? width - actionWidth : width
  detail.box.borderColor = theme.border.base
  detail.header.visible = Boolean(meta || item.jumpTo)
  detail.meta.visible = Boolean(meta)
  detail.meta.content = truncateWidth(meta, metaWidth)
  detail.meta.fg = theme.text.muted
  detail.jump.visible = Boolean(item.jumpTo)
  detail.jump.fg = detail.more.fg = theme.text.muted
  detail.error.visible = Boolean(item.error)
  detail.error.content = displayBody(item.error ?? "")
  detail.error.fg = theme.text.feedback.error.base
  const maxLines = showAll || item.maxLines === 0 ? Infinity : item.maxLines
  const code = inlineDiff ? undefined : views.showCode(detail, item, width, wrapMode, maxLines)
  if (inlineDiff) views.hideCode(detail)
  const plain = inlineDiff ? item.diffFallback : item.body
  const body = !code && plain ? preview(plain, width, maxLines) : undefined
  detail.text.visible = Boolean(body)
  detail.text.content = body?.text ?? ""
  detail.text.fg = theme.text.base
  detail.more.visible = Boolean((code ?? body)?.clipped || ((code ?? body) && showAll))
  detail.more.content = showAll ? "[Hide full text]" : "[Show full text]"
}

type TextDecoration = { start: number; end: number; fg?: RGBA; link?: { url: string } }

function exitDecoration(text: string, meta: string, metaStart: number, exitCode: number | undefined, theme: Context["theme"]): TextDecoration[] {
  if (exitCode === undefined) return []
  const label = `exit ${exitCode}`
  let start = metaStart + 1
  for (const field of meta.trim().slice(1, -1).split(" · ")) {
    if (field === label && text.startsWith(label, start)) {
      return [{ start, end: start + label.length, fg: theme.text.feedback.error.base }]
    }
    start += field.length + 3
  }
  return []
}

function colorDiff(text: string, theme: Context["theme"], start: number, links: TextDecoration[] = []): string | StyledText {
  const decorations = [...links]
  const stats = /\+\d+ -\d+(?![\d…])/g
  stats.lastIndex = start
  for (let match = stats.exec(text); match; match = stats.exec(text)) {
    const [added, removed] = match[0].split(" ")
    const minus = match.index + added.length + 1
    decorations.push(
      { start: match.index, end: minus - 1, fg: theme.diff?.highlight?.added ?? theme.text.feedback.success.base },
      { start: minus, end: minus + removed.length, fg: theme.diff?.highlight?.removed ?? theme.text.feedback.error.base },
    )
  }
  if (!decorations.length) return text
  const chunks: ConstructorParameters<typeof StyledText>[0] = []
  let cursor = 0
  for (const { start, end, fg, link } of decorations.sort((a, b) => a.start - b.start)) {
    if (start > cursor) chunks.push({ __isChunk: true, text: text.slice(cursor, start) })
    chunks.push({ __isChunk: true, text: text.slice(start, end), fg, link })
    cursor = end
  }
  if (cursor < text.length) chunks.push({ __isChunk: true, text: text.slice(cursor) })
  return new StyledText(chunks)
}

function directoryLink(path: string, directory: string | undefined, isDirectory?: boolean) {
  if (!path || path.includes("\0")) return
  const absolute = isAbsolute(path) ? resolve(path) : directory && isAbsolute(directory) ? resolve(directory, path) : undefined
  if (!absolute) return
  const target = isDirectory ? absolute : dirname(absolute)
  const url = Bun.pathToFileURL(target.endsWith(sep) ? target : `${target}${sep}`).href
  if (Buffer.byteLength(url) <= 512) return { url }
}

function subjectLinks(item: CardItem, visible: string, offset: number, directory?: string): TextDecoration[] {
  if (!item.links?.length) return []
  const subject = scrubSingleLine(item.subject)
  const spans: TextDecoration[] = []
  let end = subject.length
  // Find the paths in order from the end, so a Glob/Grep pattern containing the same text is not linked.
  for (const entry of [...item.links].reverse()) {
    const label = scrubSingleLine(entry.label)
    if (!label || end < label.length) continue
    const start = entry.start ?? subject.lastIndexOf(label, end - label.length)
    if (start < 0 || !subject.startsWith(label, start)) continue
    end = start
    if (!visible.startsWith(label, start)) continue
    const link = directoryLink(entry.path, directory, entry.directory)
    if (link) spans.push({ start: offset + start, end: offset + start + label.length, link })
  }
  return spans
}

const filetypes = new Map(Object.entries({
  ts: "typescript", tsx: "typescriptreact", js: "javascript", jsx: "typescriptreact", mts: "typescript", cts: "typescript",
  cjs: "javascript", mjs: "javascript", json: "json", jsonc: "json", rs: "rust", py: "python", go: "go",
  md: "markdown", mdx: "markdown", sh: "bash", zsh: "bash", bash: "bash", cs: "csharp", c: "c", h: "c",
  cpp: "cpp", hpp: "cpp", yaml: "yaml", yml: "yaml", toml: "toml", html: "html", css: "css", java: "java",
  rb: "ruby", lua: "lua", xml: "xml", diff: "diff", patch: "diff", swift: "swift", kt: "kotlin", kts: "kotlin",
  vue: "vue", php: "php", zig: "zig",
}))

function filetypeFor(path: string) {
  const extension = path.match(/\.([^./\\]+)$/)?.[1].toLowerCase()
  return extension ? filetypes.get(extension) : undefined
}

function readSource(body: string) {
  const lines = body.split("\n")
  if (/^Read directory\b/i.test(lines[0])) return undefined
  if (!/^Read file\b/i.test(lines[0])) return body
  const start = lines.findIndex((line, index) => index > 0 && line.trim() !== "")
  if (start < 0 || !/^\d+: /.test(lines[start])) return body
  let end = start
  while (end < lines.length && /^\d+: /.test(lines[end])) end++
  return [...lines.slice(start, end).map((line) => line.replace(/^\d+: /, "")), ...lines.slice(end)].join("\n")
}

function lineNumberDigits(patch: string) {
  let max = 1
  for (const [, oldStart, oldCount, newStart, newCount] of patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    max = Math.max(max, Number(oldStart) + Number(oldCount ?? 1) - 1, Number(newStart) + Number(newCount ?? 1) - 1)
  }
  return String(max).length
}

function sameDiffs(left: readonly FileDiff[], right: readonly FileDiff[]) {
  return left === right || left.length === right.length && left.every((file, index) => {
    const next = right[index]
    return file.path === next.path && file.linkPath === next.linkPath && file.patch === next.patch && file.added === next.added && file.removed === next.removed
  })
}

function createDetailViews(context: Context) {
  type DiffView = { box: BoxRenderable; files: readonly FileDiff[]; titles: TextRenderable[]; wrapMode: DiffWrap }
  type CodeView = { node: CodeRenderable; width?: number; lineCount?: number; maxLines?: number }
  const views = new Map<DetailView, DiffView>()
  const codes = new Map<DetailView, CodeView>()
  let theme: Context["theme"] | undefined
  let syntaxStyle: SyntaxStyle | undefined
  let measure: { buffer: TextBuffer; view: TextBufferView } | undefined
  const resetTheme = () => {
    for (const { box } of views.values()) box.destroyRecursively()
    for (const { node } of codes.values()) node.destroyRecursively()
    syntaxStyle?.destroy()
    syntaxStyle = undefined
  }
  const syncTheme = () => {
    if (theme === context.theme) return
    resetTheme()
    theme = context.theme
  }
  const getSyntax = () => {
    if (!syntaxStyle) {
      const { renderer, theme } = context
      const { syntax, markdown } = theme
      const rules = [
        [["default", "variable", "variable.parameter", "variable.member", "property", "field", "parameter"], { fg: theme.text.base }],
        [["keyword", "keyword.return", "keyword.conditional", "keyword.repeat", "keyword.coroutine", "keyword.import",
          "keyword.export", "keyword.directive", "keyword.modifier", "keyword.exception", "keyword.function", "keyword.type",
          "variable.builtin", "variable.super"], { fg: syntax.keyword }],
        [["string", "string.escape", "string.regexp", "string.special", "character", "symbol"], { fg: syntax.string }],
        [["number", "float", "boolean", "constant", "constant.builtin"], { fg: syntax.number }],
        [["function", "function.method", "function.call", "function.method.call", "function.builtin", "constructor"], { fg: syntax.function }],
        [["type", "type.definition", "type.builtin", "class", "module", "namespace"], { fg: syntax.type }],
        [["comment", "comment.documentation"], { fg: syntax.comment, italic: true }],
        [["operator", "keyword.operator", "punctuation.special"], { fg: syntax.operator }],
        [["punctuation", "punctuation.bracket", "punctuation.delimiter"], { fg: syntax.punctuation }],
        [["markup.heading", ...Array.from({ length: 6 }, (_, index) => `markup.heading.${index + 1}`)], { fg: markdown.heading, bold: true }],
        [["markup.strong", "markup.bold"], { fg: markdown.strong, bold: true }],
        [["markup.italic"], { fg: markdown.emphasis, italic: true }],
        [["markup.raw", "markup.raw.inline", "markup.raw.block"], { fg: markdown.code }],
        [["markup.link", "markup.link.url", "markup.link.bracket.close"], { fg: markdown.link, underline: true }],
        [["markup.link.label", "label"], { fg: markdown.linkText, underline: true }],
        [["markup.list"], { fg: markdown.listItem }],
        [["markup.list.checked"], { fg: theme.text.feedback.success.base }],
        [["markup.list.unchecked"], { fg: theme.text.muted }],
        [["markup.quote"], { fg: markdown.blockQuote, italic: true }],
        [["markup.strikethrough"], { fg: theme.text.muted, strikethrough: true }],
      ] as const
      const styles = Object.fromEntries(rules.flatMap(([scopes, style]) => scopes.map((scope) => [scope, style] as const)))
      syntaxStyle = SyntaxStyle.fromStyles(styles, renderer.nativeScene)
    }
    return syntaxStyle
  }
  const show = (detail: DetailView, item: CardItem, width: number, wrapMode: DiffWrap, directory?: string) => {
    const files = item.diffs
    let view = views.get(detail)
    if (item.status === "streaming" || !files?.length || files.some(({ patch }) => Buffer.byteLength(patch) > 65536)) {
      view?.box.destroyRecursively()
      return false
    }
    const showTitles = files.length > 1 || Boolean(item.diffFallback)
    if (!view || view.wrapMode !== wrapMode || Boolean(view.titles.length) !== showTitles || !sameDiffs(view.files, files)) {
      view?.box.destroyRecursively()
      const { renderer, theme } = context
      const syntaxStyle = getSyntax()
      const box = makeColumn(context)
      const titles: TextRenderable[] = []
      const { background, highlight, lineNumber } = theme.diff
      box.once(RenderableEvents.DESTROYED, () => views.delete(detail))
      view = { box, files, titles, wrapMode }
      views.set(detail, view)
      try {
        for (const file of files) {
          if (showTitles) {
            const title = new TextRenderable(renderer, { fg: theme.text.muted, height: 1, wrapMode: "none", selectable: true })
            titles.push(title)
            box.add(title)
          }
          box.add(new DiffRenderable(renderer, {
            diff: file.patch, view: "unified", width: "100%", flexShrink: 0, wrapMode, showLineNumbers: true,
            gutter: { paddingLeft: 1, minDigits: lineNumberDigits(file.patch) },
            filetype: filetypeFor(file.path), syntaxStyle, fg: theme.text.base,
            addedBg: background.added, removedBg: background.removed, contextBg: background.context,
            addedSignColor: highlight.added, removedSignColor: highlight.removed,
            lineNumberFg: lineNumber.text, lineNumberBg: background.context,
            addedLineNumberBg: lineNumber.background.added, removedLineNumberBg: lineNumber.background.removed,
          }))
        }
        detail.box.add(box)
      } catch (error) {
        box.destroyRecursively()
        throw error
      }
    }
    for (const [index, title] of view.titles.entries()) {
      const { path, linkPath, added, removed } = files[index]
      const short = scrubSingleLine(path.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || path)
      const stats = added !== undefined || removed !== undefined ? `+${added ?? 0} -${removed ?? 0}` : ""
      const budget = width - Bun.stringWidth(stats) - 1
      const showStats = Boolean(stats && budget >= 1)
      const prefix = truncateWidth(short, showStats ? budget : width)
      const text = showStats ? `${prefix} ${stats}` : prefix
      const link = prefix === short && prefix ? directoryLink(linkPath ?? path, directory) : undefined
      title.content = colorDiff(text, context.theme, prefix.length + 1, link ? [{ start: 0, end: prefix.length, link }] : [])
    }
    return true
  }
  const hideCode = (detail: DetailView) => codes.get(detail)?.node.destroyRecursively()
  const showCode = (detail: DetailView, item: CardItem, width: number, hostWrap: DiffWrap, maxLines: number) => {
    const spec = item.syntaxPreview
    const filetype = spec && ("path" in spec ? filetypeFor(spec.path) : spec.filetype)
    const raw = spec && "path" in spec ? spec.source ?? item.body : item.body
    const source = raw && item.status !== "streaming" && filetype && Buffer.byteLength(raw) <= 65536 ? displayBody(raw) : undefined
    const content = source && spec && "path" in spec && spec.read ? readSource(source) : source
    if (!content || !filetype) {
      hideCode(detail)
      return
    }
    const wrapMode = filetype === "markdown" ? "char" : hostWrap
    const { renderer, theme } = context
    let code = codes.get(detail)
    if (!code || code.node.filetype !== filetype) {
      hideCode(detail)
      const node = new CodeRenderable(renderer, {
        content, filetype, syntaxStyle: getSyntax(), fg: theme.text.base, width: "100%", minWidth: 0,
        flexShrink: 0, wrapMode, conceal: false, streaming: false, drawUnstyledText: true, selectable: true,
      })
      node.once(RenderableEvents.DESTROYED, () => codes.delete(detail))
      detail.box.add(node, detail.box.getChildren().indexOf(detail.more))
      code = { node }
      codes.set(detail, code)
    }
    const { node } = code
    const textChanged = node.content !== content
    const wrapChanged = node.wrapMode !== wrapMode
    if (textChanged) node.content = content
    if (wrapChanged) node.wrapMode = wrapMode
    if (textChanged || wrapChanged || code.width !== width) {
      code.width = width
      code.lineCount = undefined
    }
    if (code.maxLines !== maxLines) {
      code.maxLines = maxLines
      node.maxHeight = Number.isFinite(maxLines) ? maxLines : undefined
    }
    if (!Number.isFinite(maxLines)) return { clipped: false }
    if (code.lineCount === undefined) {
      if (!measure) {
        const buffer = TextBuffer.create(renderer.widthMethod, renderer.nativeScene, true)
        measure = { buffer, view: TextBufferView.create(buffer) }
      }
      measure.buffer.setText(content)
      measure.view.setWrapMode(wrapMode)
      measure.view.setWrapWidth(width)
      code.lineCount = measure.view.getVirtualLineCount()
    }
    return { clipped: code.lineCount > maxLines }
  }
  const dispose = () => {
    resetTheme()
    measure?.view.destroy()
    measure?.buffer.destroy()
    measure = undefined
  }
  return { show, showCode, hideCode, syncTheme, dispose }
}

function paintRow(context: Context, card: CardView, width: number, replace: boolean, directory?: string) {
  const { item, hovered, expanded } = card
  card.wave.visible = Boolean(item.concurrent)
  card.wave.fg = context.theme.text.muted
  card.copy.visible = expanded && Boolean(item.body)
  const titleWidth = Math.max(0, width - (card.copy.visible ? 7 : 0) - (card.wave.visible ? 1 : 0))
  const status = item.status === "error" ? "!" : item.status === "streaming" ? "◌" : item.status === "running" ? "○" : replace && !item.spotlight ? "·" : "◆"
  const marker = expanded ? "▾" : hovered ? ">" : status
  const target = scrubSingleLine(item.targetLabel ?? "")
  const summary = [item.subject, item.error].map((text) => scrubSingleLine(text ?? "")).filter(Boolean).join(" · ")
  const meta = scrubSingleLine(item.meta ?? "")
  const prefix = truncateWidth(scrubSingleLine(`${marker} ${item.verb}${target && (item.bucket === "qa" || item.bucket === "bus") ? " →" : ""}`), titleWidth)
  const available = Math.max(0, titleWidth - Bun.stringWidth(prefix) - 1)
  const targetBudget = summary ? Math.min(available, Math.max(1, Math.floor(available / 2))) : available
  const label = target ? truncateWidth(`@${target}`, targetBudget) : ""
  const suffixBudget = available - Bun.stringWidth(label)
  const suffixLead = summary && label ? " · " : ""
  const metaLabel = meta ? `${summary || label ? " " : ""}(${meta})` : ""
  const metaWidth = Bun.stringWidth(metaLabel)
  const summaryBudget = suffixBudget - Bun.stringWidth(suffixLead)
  const keepMeta = metaLabel && (summary ? summaryBudget - metaWidth >= Math.min(12, Bun.stringWidth(summary)) : metaWidth <= suffixBudget)
  const summaryText = summaryBudget > 0 ? truncateWidth(summary, summaryBudget - (keepMeta ? metaWidth : 0)) : ""
  const suffix = summaryBudget > 0 ? suffixLead + summaryText + (keepMeta ? metaLabel : "") : ""
  card.prefix.content = label || suffix ? `${prefix} ` : prefix
  card.target.content = label
  card.target.visible = Boolean(label)
  const { theme } = context
  const diffStart = replace && item.diffStats && keepMeta && suffix.endsWith(metaLabel) ? suffix.length - metaLabel.length : suffix.length
  const linkText = summaryText !== summary && summaryText.endsWith("…") ? summaryText.slice(0, -1) : summaryText
  const decorations = replace ? subjectLinks(item, linkText, suffixLead.length, directory) : []
  if (keepMeta && suffix.endsWith(metaLabel)) {
    decorations.push(...exitDecoration(suffix, `(${meta})`, suffix.length - meta.length - 2, item.exitCode, theme))
  }
  card.suffix.content = colorDiff(suffix, theme, diffStart, decorations)
  const { base, muted } = theme.text
  card.copy.fg = card.copyHovered ? base : muted
  const mix = (base: number, muted: number) => 0.55 * base + 0.45 * muted
  card.prefix.fg = item.status === "error" ? theme.text.feedback.error.base : replace && !item.spotlight
    ? RGBA.fromValues(mix(base.r, muted.r), mix(base.g, muted.g), mix(base.b, muted.b), mix(base.a, muted.a))
    : base
  card.suffix.fg = item.status === "error" ? theme.text.feedback.error.base : theme.text.muted
  card.target.fg = item.jumpTo && card.targetHovered ? theme.text.base : theme.markdown?.link ?? theme.text.feedback.info.base
  card.target.attributes = item.jumpTo ? TextAttributes.UNDERLINE : 0
  card.row.backgroundColor = hovered || expanded ? theme.background.raised.base : "transparent"
}

function restoreHeader(group: GroupView) {
  if (group.nativeHeader && !group.nativeHeader.isDestroyed) group.nativeHeader.visible = true
}

function syncNativeHeader(group: GroupView, expanded: boolean) {
  const head = group.anchor.getChildren()[0]
  if (head !== group.nativeHeader) {
    // V2.4.3 Qv has three columns of explicit left padding; never hide an Sl card in its place.
    const padding = head?.getPadding?.(Yoga.Edge.Left)
    if (!head || head === group.box || head.isDestroyed || padding?.unit !== Yoga.Unit.Point || padding.value !== 3) {
      throw new Error("grok-style-activities anchor is missing its native Qv header")
    }
    restoreHeader(group)
    group.nativeHeader = head
  }
  if (!head || head.isDestroyed) throw new Error("grok-style-activities native Qv header was destroyed")
  head.visible = expanded
  group.box.visible = !expanded
}

function mountGroup(context: Context, anchor: BoxRenderable, toggle: () => void, onDestroy: () => void, openNative?: () => void): GroupView | undefined {
  const parent = openNative ? anchor : anchor.parent
  if (!parent || parent.isDestroyed) return
  if (typeof parent.getChildren !== "function" || typeof parent.add !== "function") throw new Error("grok-style-activities anchor missing getChildren or add")
  const index = openNative ? parent.getChildren().length : parent.getChildren().indexOf(anchor) + 1
  if (!openNative && index === 0) return
  const box = makeColumn(context)
  box.paddingLeft = 3
  const header: TextRenderable = action(context, "", () => { if (header.visible) toggle() }, Boolean(openNative))
  const list = makeColumn(context, true)
  const native = openNative && action(context, "[Native]", openNative)
  const headerRow = native && new BoxRenderable(context.renderer, { flexDirection: "row", justifyContent: "flex-end", height: 1, columnGap: 1 })
  if (headerRow && native) {
    header.flexGrow = 1
    header.flexShrink = 1
    header.minWidth = 0
    headerRow.add(header)
    headerRow.add(native)
  }
  box.add(headerRow || header)
  box.add(list)
  const group: GroupView = {
    anchor, box, header, headerRow, native, list, cards: new Map(),
    cleanup() {
      restoreHeader(group)
      try { anchor.off(RenderableEvents.DESTROYED, onDestroy) }
      finally { if (!box.isDestroyed) box.destroyRecursively() }
    },
  }
  try {
    parent.add(box, index)
    anchor.once(RenderableEvents.DESTROYED, onDestroy)
    return group
  } catch (error) {
    group.cleanup()
    throw error
  }
}

function pinned(item: CardItem, options: PluginOptions) {
  return item.spotlight || (options.pinErrors && item.status === "error") || (options.pinMutating && item.mutating)
}

const countLabels: Record<string, [string, string, string]> = {
  read: ["Reading", "Read", "file"], command: ["Running", "Ran", "command"], edit: ["Editing", "Edited", "file"],
  thought: ["Thinking", "", "thought"], instruction: ["Loading", "", "instruction"], tool: ["Running", "Ran", "tool"],
}

type EditSummaries = ReturnType<typeof supplementWorkspace>

function aggregate(items: readonly CardItem[], edits: EditSummaries) {
  const buckets = new Map<string, { count: number; active: boolean; added: number; removed: number; hasDiff: boolean }>()
  for (const item of items) {
    for (const { bucket, count, active } of item.counts ?? [{ bucket: item.bucket, count: 1, active: item.status === "running" || item.status === "streaming" }]) {
      const edit = bucket === "edit" ? edits.get(item) : undefined
      if (edit?.count === 0) continue
      const value = buckets.get(bucket) ?? { count: 0, active: false, added: 0, removed: 0, hasDiff: false }
      value.count += edit?.count ?? count
      value.active ||= edit?.active ?? active
      const stats = edit ? (edit.hasDiff ? edit : undefined) : item.diffStats
      if (bucket === "edit" && stats) {
        value.hasDiff = true
        value.added += stats.added
        value.removed += stats.removed
      }
      buckets.set(bucket, value)
    }
  }
  const summary = [...buckets].map(([bucket, value]) => {
    const [ongoing, done, unit] = countLabels[bucket] ?? countLabels.tool
    const verb = value.active ? ongoing : done
    const diff = value.hasDiff && !value.active ? ` +${value.added} -${value.removed}` : ""
    return `${verb ? `${verb} ` : ""}${value.count} ${unit}${value.count === 1 ? "" : "s"}${diff}`
  }).join(", ")
  return [...buckets.values()].some((value) => value.active) ? `${summary}…` : summary
}

function updateGroup(
  context: Context, clipboard: ClipboardService, group: GroupView, items: readonly CardItem[], width: number,
  interaction: Interaction, groupOpen: boolean, change: () => void, options: PluginOptions,
  detailViews: ReturnType<typeof createDetailViews>, wrapMode: DiffWrap,
  edits: EditSummaries,
) {
  const replace = options.mode === "replace"
  const ordinary = replace ? items.filter((item) => !pinned(item, options)) : []
  const single = ordinary.length === 1 ? ordinary[0] : undefined
  const multiple = items.length > 1
  group.header.visible = replace ? ordinary.length > 0 : multiple
  group.header.fg = context.theme.text.muted
  if (group.headerRow) {
    const singleSummary = groupOpen ? undefined : single
    const meta = singleSummary?.meta ? scrubSingleLine(`(${singleSummary.meta})`) : ""
    const summary = singleSummary
      ? [singleSummary.verb, singleSummary.targetLabel && `@${singleSummary.targetLabel}`, singleSummary.subject, singleSummary.error, meta].filter(Boolean).join(" ")
      : aggregate(ordinary, edits) || "Activities"
    const text = `${groupOpen ? "▾" : "▸"} ${scrubSingleLine(summary)}`
    const clipped = truncateWidth(text, Math.max(1, width - 10))
    group.header.content = singleSummary
      ? colorDiff(clipped, context.theme, singleSummary.diffStats && meta ? text.length - meta.length : clipped.length,
        exitDecoration(clipped, meta, text.length - meta.length, singleSummary.exitCode, context.theme))
      : colorDiff(clipped, context.theme, 0)
  } else if (multiple) {
    const counts = new Map<string, number>()
    for (const item of items) counts.set(item.bucket, (counts.get(item.bucket) ?? 0) + 1)
    const summary = [...counts].map(([bucket, count]) => `${count} ${bucket}`).join(", ")
    group.header.content = truncateWidth(`${groupOpen ? "▾" : "◇"} Activities: ${scrubSingleLine(summary)}`, Math.max(1, width - 3))
  }
  group.list.visible = replace || !multiple || groupOpen
  group.list.borderColor = context.theme.border.base

  const ids = new Set(items.map((item) => item.callID))
  for (const [id, card] of group.cards) {
    if (ids.has(id)) continue
    card.box.destroyRecursively()
    group.cards.delete(id)
  }
  const rowWidth = Math.max(1, width - 5)
  for (const [index, item] of items.entries()) {
    const id = item.callID
    let card = group.cards.get(id)
    if (!card) {
      const box = makeColumn(context)
      const row = new BoxRenderable(context.renderer, { flexDirection: "row", width: "100%", height: 1, flexShrink: 0, overflow: "hidden" })
      const segment = (flexGrow = 0) => new TextRenderable(context.renderer, {
        content: "", height: 1, flexGrow, flexShrink: 0, wrapMode: "none", selectable: true,
      })
      const wave = new TextRenderable(context.renderer, { content: "|", width: 1, height: 1, flexShrink: 0, wrapMode: "none", selectable: true })
      const prefix = segment()
      const target = segment()
      const suffix = segment(1)
      const copy = new TextRenderable(context.renderer, { content: " [Copy]", height: 1, flexShrink: 0, wrapMode: "none", selectable: false })
      const created: CardView = { box, row, wave, prefix, target, suffix, copy, item, hovered: false, targetHovered: false, copyHovered: false, expanded: false }
      const repaint = () => paintRow(context, created, Math.max(1, (group.width ?? width) - 5), replace, group.directory)
      const toggle = () => {
        if (!replace && created.item.status === "streaming") return
        interaction.itemOverride.set(id, !created.expanded)
        change()
      }
      const hover = (hovered: boolean) => {
        created.hovered = hovered
        repaint()
      }
      bindClick(context, wave, toggle, hover)
      bindClick(context, prefix, toggle, hover)
      bindClick(context, suffix, toggle, hover)
      bindClick(context, target, () => jumpToSession(context, created.item.jumpTo), (hovered) => {
        created.targetHovered = hovered
        hover(hovered)
      }, () => Boolean(created.item.jumpTo))
      bindClick(context, copy, () => {
        if (created.item.body) void copyBody(context, clipboard, copy, created.item.body)
      }, (hovered) => {
        created.copyHovered = hovered
        hover(hovered)
      })
      row.add(wave)
      row.add(prefix)
      row.add(target)
      row.add(suffix)
      row.add(copy)
      box.add(row)
      group.cards.set(id, created)
      card = created
    }
    if (group.list.getChildren()[index] !== card.box) group.list.add(card.box, index)
    card.item = item
    card.box.visible = !replace || groupOpen || Boolean(pinned(item, options))
    card.expanded = (replace || item.status !== "streaming") && (interaction.itemOverride.get(id) ?? item.defaultDetail === "expanded")
    paintRow(context, card, rowWidth, replace, group.directory)
    if (!group.list.visible || !card.box.visible || !card.expanded) {
      if (card.detail) {
        card.detail.box.visible = false
        detailViews.hideCode(card.detail)
      }
      continue
    }
    card.detail ??= makeDetail(context, card, () => {
      if (!interaction.itemShowAll.delete(id)) interaction.itemShowAll.add(id)
      change()
    })
    card.detail.box.visible = true
    const detailWidth = Math.max(1, rowWidth - 2)
    const inlineDiff = replace && detailViews.show(card.detail, item, detailWidth, wrapMode, group.directory)
    updateDetail(context, card.detail, item, detailWidth, interaction.itemShowAll.has(id), inlineDiff, detailViews, wrapMode)
  }
}

type WorkspaceCache = {
  revision: () => number
  snapshots: ReadonlyMap<string, Map<string, Snapshot>>
  results: ReadonlyMap<string, Map<string, WorkspaceResult | undefined>>
  load(sessionID: string, turn: WorkspaceTurn): void
}

function watchTranscript(
  context: Context, host: Host, sessionID: string, options: PluginOptions, clipboard: ClipboardService,
  interaction: Interaction, registryRevision: () => number, extract: ReturnType<typeof createExtractor>,
  sessionTitle: (id: string) => string | undefined, report: (error: unknown) => void, detailViews: ReturnType<typeof createDetailViews>,
  workspace: WorkspaceCache, permissionWaitedToolIDs: Set<string>,
) {
  const { renderer } = context
  const sessionData = context.data.session as typeof context.data.session & { input?: { list(id: string): readonly string[] } }
  const [interactionRevision, bump] = createSignal(0)
  const change = () => bump((value) => value + 1)
  const replace = options.mode === "replace"
  const projection = createMemo(() => {
    const messages = sessionData.message.list(sessionID)
    const pending = sessionData.pending.list(sessionID)
    const inputIDs = sessionData.input?.list(sessionID) ?? pending.filter((item) => item.type !== "compaction").map((item) => item.id)
    const session = sessionData.get(sessionID)
    const revertID = session?.revert?.messageID
    const verbosity = host.config.session?.verbosity
    const directory = session?.location.directory
    if (!replace || !directory || (verbosity && verbosity !== "low")) {
      return { messages, pending, inputIDs, revertID, verbosity, directory, turns: undefined, byMessage: undefined }
    }
    workspace.revision()
    const excluded = new Set([...inputIDs, ...pending.filter((item) => item.type === "user").map((item) => item.id)])
    const more = (sessionData.message as { more?: (id: string) => boolean }).more?.(sessionID) ?? false
    const turns = workspaceTurns(messages, excluded, directory, workspace.snapshots.get(sessionID) ?? new Map(),
      sessionData.status(sessionID) === "running", revertID, more)
    return { messages, pending, inputIDs, revertID, verbosity, directory, ...turns }
  })
  createEffect(() => {
    for (const turn of projection().turns?.values() ?? []) {
      if (turn.closed && !turn.moved && turn.snapshot && (turn.paths.size || (turn.shell && turn.edits.size))) workspace.load(sessionID, turn)
    }
  })
  const cards = createMemo(() => {
    try {
      registryRevision()
      const data = projection()
      const pendingToolIDs = new Set((sessionData.permission.list(sessionID) ?? [])
        .flatMap(({ source }) => source?.type === "tool" ? [source.id] : []))
      for (const id of pendingToolIDs) permissionWaitedToolIDs.add(id)
      const groups = activityGroups({
        ...data, pendingToolIDs: replace ? pendingToolIDs : undefined, turnByMessage: data.byMessage, turnUsage: Boolean(host.config.debug?.turn_tokens),
      })
      const result = new Map<string, CardItem[]>()
      const groupsByTurn = new Map<string, CardItem[][]>()
      const edits: EditSummaries = new Map()
      for (const group of groups) {
        const items = group.entries.flatMap((entry) => {
          const item = extract(entry, { sessionTitle }, data.directory)
          if (!item) return []
          if (entry.type !== "tool") return [item]
          const { part } = entry
          const { created, completed } = part.time ?? {}
          const elapsed = typeof created === "number" && typeof completed === "number" ? completed - created : undefined
          const duration = !permissionWaitedToolIDs.has(part.id) && elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 1000
            ? `${(elapsed / 1000).toFixed(1)}s` : undefined
          const meta = [item.meta, toolTruncated(part) && "truncated", duration].filter(Boolean).join(" · ") || undefined
          return [{ ...item, concurrent: entry.concurrent, meta }]
        })
        if (items.length) result.set(group.id, items)
        if (items.length && group.userID) {
          const previous = groupsByTurn.get(group.userID)
          if (previous) previous.push(items)
          else groupsByTurn.set(group.userID, [items])
        }
      }
      for (const [userID, items] of groupsByTurn) {
        const turn = data.turns?.get(userID)
        const diff = workspace.results.get(sessionID)?.get(userID)
        if (turn?.closed && !turn.moved && diff) {
          for (const [item, summary] of supplementWorkspace(turn, diff, items, (item) => Boolean(pinned(item, options)), options.defaultMaxLines)) {
            edits.set(item, summary)
          }
        }
      }
      return { groups: result, edits }
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error))
    }
  })
  let revision = 0
  createEffect(() => {
    cards()
    interactionRevision()
    revision++
    renderer.requestRender()
  })

  const mounted = new Map<string, GroupView>()
  const remove = (id: string) => {
    const group = mounted.get(id)
    mounted.delete(id)
    group?.cleanup()
  }
  const isOpen = (id: string) => interaction.groupOpen.get(id) ?? options.defaultGroupExpand === "list"
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    renderer.off("frame", frame)
    for (const id of mounted.keys()) {
      try { remove(id) } catch (error) { report(error) }
    }
  }
  const fail = (error: unknown) => {
    report(error)
    stop()
    renderer.requestRender()
  }
  const reconcile = () => {
    const state = cards()
    if (state instanceof Error) throw state
    const { groups, edits } = state
    detailViews.syncTheme()
    if (!groups.size && !mounted.size) return
    for (const [id, group] of mounted) {
      if (!groups.has(id) || group.box.isDestroyed || (replace && group.box.parent !== group.anchor) ||
          host.anchors.get({ type: "group", groupID: id })?.node !== group.anchor) remove(id)
    }
    for (const { target } of host.anchors.list()) {
      if (target.type !== "group") continue
      const id = target.groupID
      const items = groups.get(id)
      if (!items) continue
      const anchor = host.anchors.get(target)?.node
      if (!anchor || anchor.width < 1) continue
      let group = mounted.get(id)
      const expanded = host.groupExpanded(id, "activity")
      const openNative = replace ? () => {
        const current = mounted.get(id)
        if (!current || stopped) return
        try {
          host.setGroupExpanded(id, true, current.anchor)
          syncNativeHeader(current, true)
          renderer.requestRender()
        } catch (error) { fail(error) }
      } : undefined
      if (!group) {
        if (expanded) continue
        group = mountGroup(context, anchor, () => {
          const opening = !isOpen(id)
          const latest = cards()
          if (replace && !(latest instanceof Error)) {
            const ordinary = latest.groups.get(id)?.filter((item) => !pinned(item, options))
            if (!opening) {
              for (const item of ordinary ?? []) {
                // An explicit false also overrides the single-item shortcut on reopening.
                if (item.diffs?.length) interaction.itemOverride.set(item.callID, false)
              }
            } else if (ordinary?.length === 1 && !interaction.itemOverride.has(ordinary[0].callID)) {
              interaction.itemOverride.set(ordinary[0].callID, true)
            }
          }
          interaction.groupOpen.set(id, opening)
          change()
        }, () => {
          // A row can be destroying both the anchor and its Spotlight sibling.
          const current = mounted.get(id)
          queueMicrotask(() => {
            if (!current || mounted.get(id) !== current) return
            try { remove(id) } catch (error) { fail(error) }
          })
        }, openNative)
        if (!group) continue
        mounted.set(id, group)
      }
      if (!replace) group.box.visible = !expanded
      if (!expanded) {
        const { width } = anchor
        const wrapMode = host.config.diffs?.wrap ?? "word"
        const directory = replace ? sessionData.get(sessionID)?.location.directory : undefined
        if (group.revision !== revision || group.width !== width || group.theme !== context.theme || group.wrapMode !== wrapMode || group.directory !== directory) {
          group.revision = revision
          group.width = width
          group.theme = context.theme
          group.wrapMode = wrapMode
          group.directory = directory
          updateGroup(context, clipboard, group, items, width, interaction, isOpen(id), change, options, detailViews, wrapMode, edits)
        }
      }
      if (replace) syncNativeHeader(group, expanded)
    }
  }
  const frame = () => {
    if (stopped) return
    try { reconcile() } catch (error) { fail(error) }
  }
  onCleanup(stop)
  renderer.on("frame", frame)
}

function FailureBar(props: { context: Context; failure: string; dismiss: () => void }) {
  const [hovered, hover] = createSignal(false)
  const show = () => {
    const { app, ui } = props.context
    void ui.dialog.alert({
      title: "grok-style-activities host compatibility error",
      message: `OpenCode ${app.version} (${app.channel})\n\n${props.failure}\n\nReverted to the native collapsed view. You can continue the conversation.`,
    })
  }
  const click = (event: { button: number; stopPropagation(): void }, run: () => void) => {
    if (event.button !== 0 || props.context.renderer.getSelection()?.getSelectedText()) return
    event.stopPropagation()
    run()
  }
  const color = () => props.context.theme.text.feedback.error.base
  return <box flexDirection="row" height={1} flexShrink={0} columnGap={1}>
    <text fg={color()} wrapMode="none" minWidth={0} flexShrink={1} attributes={hovered() ? TextAttributes.BOLD : 0}
      onMouseOver={() => hover(true)} onMouseOut={() => hover(false)} onMouseUp={(event) => click(event, show)}>
      [!Activities Ver Err!] Host compatibility error (native view restored; click for details)
    </text>
    <text fg={color()} flexShrink={0} onMouseUp={(event) => click(event, props.dismiss)}>[×]</text>
  </box>
}

export default Plugin.define({
  id: "grok-style-activities",
  setup(context) {
    const options = parseOptions(context.options)
    if (!options) return
    const shared = sharedRegistry()
    const [registryRevision, increment] = createSignal(0)
    const registered = () => increment((value) => value + 1)
    shared.listeners.add(registered)
    const extract = createExtractor(options, shared)
    const clipboard = createClipboard({ host: createHostClipboard(), terminal: createRendererClipboardAdapter(context.renderer) })
    const detailViews = createDetailViews(context)
    const sessions = new Map<string, Interaction>()
    const sessionData = context.data.session
    const requestedTitles = new Set<string>()
    let active = true
    const snapshots = new Map<string, Map<string, Snapshot>>()
    const results = new Map<string, Map<string, WorkspaceResult | undefined>>()
    const roots = new Map<string, Promise<string>>()
    const [workspaceRevision, bumpWorkspace] = createSignal(0)
    const workspace: WorkspaceCache = {
      revision: workspaceRevision, snapshots, results,
      load(sessionID, turn) {
        let cache = results.get(sessionID)
        if (!cache) results.set(sessionID, cache = new Map())
        if (cache.has(turn.userID)) return
        cache.set(turn.userID, undefined)
        const target = cache
        void Promise.resolve().then(async () => {
          if (!active || results.get(sessionID) !== target) return
          let pending = roots.get(turn.directory)
          if (!pending) roots.set(turn.directory, pending = context.client.location.get({ location: { directory: turn.directory } }).then((info) => info.project.directory))
          const root = await pending
          if (!active || results.get(sessionID) !== target || !needsWorkspaceDiff(turn, root)) return
          const files = await context.client.session.diff({ sessionID, from: turn.userID, to: turn.userID })
          if (active && results.get(sessionID) === target) {
            target.set(turn.userID, { root, files })
            bumpWorkspace((value) => value + 1)
          }
        }).catch(() => {})
      },
    }
    const cacheSnapshot = ({ sessionID, assistantMessageID, files, snapshot: end }: { sessionID: string; assistantMessageID: string; files?: readonly string[]; snapshot?: string }) => {
      if (!(files || end)) return
      let messages = snapshots.get(sessionID)
      if (!messages) snapshots.set(sessionID, messages = new Map())
      messages.set(assistantMessageID, { files, end })
      bumpWorkspace((value) => value + 1)
    }
    const stopSnapshots = options.mode === "replace" ? [
      context.data.on("session.step.ended", ({ data }) => cacheSnapshot(data)),
      context.data.on("session.step.failed", ({ data }) => cacheSnapshot(data)),
    ] : []
    const sessionTitle = (id: string) => {
      const session = sessionData.get(id)
      if (!session && !requestedTitles.has(id)) {
        requestedTitles.add(id)
        // Read the cache reactively, but perform the sync outside the projection.
        void Promise.resolve().then(() => active ? sessionData.sync(id) : undefined).catch(() => {})
      }
      return session?.title
    }
    const approvalHistory = new Map<string, Set<string>>()
    const permissionWaitedTools = (sessionID: string) => {
      let ids = approvalHistory.get(sessionID)
      if (!ids) approvalHistory.set(sessionID, ids = new Set())
      return ids
    }
    const stopPermission = context.data.on("permission.asked", ({ data: { sessionID, source } }) => {
      if (source?.type === "tool") permissionWaitedTools(sessionID).add(source.id)
    })
    const stopDeleted = context.data.on("session.deleted", ({ data: { sessionID } }) => {
      sessions.delete(sessionID)
      snapshots.delete(sessionID)
      results.delete(sessionID)
      approvalHistory.delete(sessionID)
    })
    const unregister = context.ui.slot({
      append: "session.composer.top",
      render: (input) => {
        const [failure, setFailure] = createSignal<string>()
        const [dismissed, setDismissed] = createSignal(false)
        createEffect(() => {
          const sessionID = input.sessionID
          setFailure(undefined)
          setDismissed(false)
          if (!sessionID) return
          const report = (error: unknown) => {
            const detail = error instanceof Error ? error.stack ?? error.message : String(error)
            setFailure((previous) => previous ?? detail.split("\n").slice(0, 4).join("\n"))
          }
          try {
            const host = resolveHost(sessionID)
            let interaction = sessions.get(sessionID)
            if (!interaction) {
              interaction = { groupOpen: new Map(), itemOverride: new Map(), itemShowAll: new Set() }
              sessions.set(sessionID, interaction)
            }
            watchTranscript(context, host, sessionID, options, clipboard, interaction, registryRevision, extract, sessionTitle, report, detailViews, workspace, permissionWaitedTools(sessionID))
          } catch (error) { report(error) }
        })
        return <Show when={!dismissed() && failure()}>{(error) =>
          <FailureBar context={context} failure={error()} dismiss={() => setDismissed(true)} />
        }</Show>
      },
    })
    return async () => {
      active = false
      unregister()
      detailViews.dispose()
      stopDeleted()
      stopPermission()
      approvalHistory.clear()
      stopSnapshots.forEach((stop) => stop())
      snapshots.clear()
      results.clear()
      roots.clear()
      shared.listeners.delete(registered)
      sessions.clear()
      await clipboard.dispose()
    }
  },
})
