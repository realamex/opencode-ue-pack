import { Plugin } from "@opencode/plugin/tui"
import type { Context } from "@opencode/plugin/tui/context"
import {
  BoxRenderable,
  RGBA,
  RenderableEvents,
  StyledText,
  TextAttributes,
  TextRenderable,
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  parseColor,
  type ClipboardService,
  type MarkdownCodeBlockRenderer,
  type RenderContext,
} from "@opentui/core"
import { contrastOn, diagramKind, render, resolveClassStyle, type MermaidArt, type Role } from "lovely-mermaid"

interface PreparedDiagram {
  text: StyledText
  height: number
}

type SpanStyle = Pick<ConstructorParameters<typeof StyledText>[0][number], "fg" | "bg" | "attributes">

function resolvePalette(theme: Context["theme"], mode: Context["themeMode"]): Record<Role, SpanStyle> {
  const text = theme.text?.base ?? theme.text?.muted ?? parseColor(mode === "dark" ? "#ffffff" : "#000000")
  const muted = theme.text?.muted ?? text
  const accent = theme.categorical?.[3] ?? theme.categorical?.[0]
  return {
    border: {
      fg: RGBA.fromValues(
        text.r * 0.3 + muted.r * 0.7,
        text.g * 0.3 + muted.g * 0.7,
        text.b * 0.3 + muted.b * 0.7,
        text.a * 0.3 + muted.a * 0.7,
      ),
    },
    text: { fg: text },
    edge: { fg: muted },
    edgeLabel: { fg: text, bg: RGBA.fromValues(text.r, text.g, text.b, 0.08) },
    title: { fg: accent?.[mode === "dark" ? 300 : 700] ?? text },
    none: {},
  }
}

function artToStyledText(art: MermaidArt, palette: Record<Role, SpanStyle>): StyledText {
  const chunks: ConstructorParameters<typeof StyledText>[0] = []
  for (const [index, row] of art.styled.entries()) {
    if (index > 0) chunks.push({ __isChunk: true, text: "\n" })
    for (const span of row) {
      const style = { ...palette[span.role] }
      const custom = resolveClassStyle(span.classes, art.classDefs)
      if (custom) {
        const fg = span.role === "border" ? custom.stroke : custom.color
        if (custom.fill) {
          style.bg = parseColor(custom.fill)
          if (!fg && span.role !== "none") style.fg = parseColor(contrastOn(custom.fill))
        }
        if (fg) style.fg = parseColor(fg)
        if (custom.bold) style.attributes = TextAttributes.BOLD
      }
      chunks.push({ __isChunk: true, text: span.text, ...style })
    }
  }
  return new StyledText(chunks)
}

class StaticDiagramRenderable extends TextRenderable {
  constructor(ctx: RenderContext, prepared: PreparedDiagram) {
    super(ctx, {
      content: prepared.text,
      width: "100%",
      height: prepared.height,
      wrapMode: "none",
      selectable: false,
    })

    let dragX: number | undefined
    this.onMouseDown = (event) => {
      if (event.button !== 0) return
      dragX = event.x
      ctx.clearSelection()
      event.preventDefault()
      event.stopPropagation()
    }
    this.onMouseDrag = (event) => {
      if (dragX === undefined) return
      this.scrollX -= event.x - dragX
      dragX = event.x
      event.preventDefault()
      event.stopPropagation()
    }
    this.onMouseDragEnd = () => { dragX = undefined }
    this.onMouseUp = () => { dragX = undefined }
    this.onMouseScroll = (event) => {
      const direction = event.scroll?.direction
      if (direction !== "left" && direction !== "right") return
      event.preventDefault()
      event.stopPropagation()
    }
  }
}

async function copyText(clipboard: ClipboardService, text: string) {
  try {
    const result = await clipboard.writeText(text.replaceAll("\0", ""), {
      destination: "best-available",
      selection: "clipboard",
    })
    if (result.host.status === "written") return "written"
    if (result.terminal.status === "attempted") return "attempted"
  } catch {
    // Rejected writes use the same failure feedback as unsuccessful results.
  }
  return "failed"
}

function createCopyButton(
  context: Context,
  clipboard: ClipboardService,
  label: string,
  text: () => string,
): TextRenderable {
  const { renderer, theme } = context
  const button = new TextRenderable(renderer, {
    content: label,
    width: label.length,
    height: 1,
    flexShrink: 0,
    wrapMode: "none",
    selectable: false,
    fg: theme.text.muted,
  })
  let pressed = false
  let copying = false
  let timer: ReturnType<typeof setTimeout> | undefined

  button.onMouseOver = () => { button.fg = theme.text.base }
  button.onMouseOut = () => {
    button.fg = theme.text.muted
    pressed = false
  }
  button.onMouseDown = (event) => {
    if (event.button !== 0) return
    pressed = true
    event.preventDefault()
    event.stopPropagation()
  }
  button.onMouseDrag = () => { pressed = false }
  button.onMouseDragEnd = () => { pressed = false }
  button.onMouseUp = async (event) => {
    if (event.button !== 0 || !pressed) return
    pressed = false
    event.preventDefault()
    event.stopPropagation()
    if (copying || renderer.getSelection()?.getSelectedText()) return

    copying = true
    const result = await copyText(clipboard, text())
    copying = false
    if (button.isDestroyed) return

    clearTimeout(timer)
    button.content = result === "failed" ? "[Copy failed]" : "[Copied!]"
    timer = setTimeout(() => { button.content = label }, 1500)
    const feedback = {
      written: { message: "Copied to clipboard", variant: "success" },
      attempted: { message: "Copy request sent to terminal (not confirmed)", variant: "info" },
      failed: { message: "Copy failed", variant: "error" },
    } as const
    context.ui.toast.show(feedback[result])
  }
  button.once(RenderableEvents.DESTROYED, () => clearTimeout(timer))
  return button
}

class DiagramBlockRenderable extends BoxRenderable {
  constructor(context: Context, clipboard: ClipboardService, prepared: PreparedDiagram, source: string, art: MermaidArt) {
    const { renderer, theme } = context
    super(renderer, {
      flexDirection: "column",
      flexShrink: 0,
      width: "100%",
      height: prepared.height + 1,
      marginTop: 1,
    })
    const footer = new BoxRenderable(renderer, {
      flexDirection: "row",
      flexShrink: 0,
      width: "100%",
      height: 1,
      gap: 2,
      overflow: "hidden",
    })
    footer.add(new TextRenderable(renderer, {
      content: "◇ mermaid",
      height: 1,
      flexShrink: 0,
      wrapMode: "none",
      selectable: false,
      fg: theme.text.muted,
    }))
    footer.add(createCopyButton(context, clipboard, "[Copy Diagram]", () => {
      const diagram = art.plain.join("\n")
      let fenceLength = 3
      for (const [backticks] of diagram.matchAll(/`+/g)) {
        fenceLength = Math.max(fenceLength, backticks.length + 1)
      }
      const fence = "`".repeat(fenceLength)
      return `${fence}\n${diagram}\n${fence}`
    }))
    footer.add(createCopyButton(context, clipboard, "[Copy Source]", () => source))
    this.add(new StaticDiagramRenderable(renderer, prepared))
    this.add(footer)
  }
}

function createLovelyMermaidRenderer(context: Context, clipboard: ClipboardService): MarkdownCodeBlockRenderer {
  const lastGood = new Map<string, { art: MermaidArt; kind: NonNullable<ReturnType<typeof diagramKind>> }>()
  const memo = new Map<string, { art: MermaidArt; prepared: PreparedDiagram } | null>()
  let memoTheme: Context["theme"] | undefined

  return (token, blockContext) => {
    const kind = diagramKind(token.text)
    if (!kind) return undefined

    const theme = context.theme
    const mode = context.themeMode
    if (theme !== memoTheme) {
      memo.clear()
      memoTheme = theme
    }
    const memoKey = `${mode}\0${token.text}`
    let entry = memo.get(memoKey)
    if (entry === undefined) {
      let art: MermaidArt | null = null
      try {
        art = render(token.text)
      } catch {
        // An incomplete diagram can still use the previous streaming frame.
      }
      entry = art ? { art, prepared: prepare(art, theme, mode) } : null
      memo.set(memoKey, entry)
      if (memo.size > 64) memo.delete(memo.keys().next().value!)
    }

    const key = blockContext.defaultRender()?.id
    const previous = key ? lastGood.get(key) : undefined
    const art = entry?.art ?? (previous?.kind === kind ? previous.art : undefined)
    if (!art) return undefined

    const prepared = entry?.prepared ?? prepare(art, theme, mode)
    const diagram = new DiagramBlockRenderable(context, clipboard, prepared, token.text, art)
    if (key) {
      const claim = { art, kind }
      lastGood.set(key, claim)
      diagram.once(RenderableEvents.DESTROYED, () => {
        // A replacement can claim the same fence before this microtask runs.
        queueMicrotask(() => {
          if (lastGood.get(key) === claim) lastGood.delete(key)
        })
      })
    }
    return diagram
  }
}

function prepare(art: MermaidArt, theme: Context["theme"], mode: Context["themeMode"]): PreparedDiagram {
  return { text: artToStyledText(art, resolvePalette(theme, mode)), height: Math.max(1, art.plain.length) }
}

export default Plugin.define({
  id: "lovely-mermaid",
  setup(context) {
    const clipboard = createClipboard({
      host: createHostClipboard(),
      terminal: createRendererClipboardAdapter(context.renderer),
    })
    const unregister = context.markdown.registerCodeBlockRenderer("mermaid", createLovelyMermaidRenderer(context, clipboard))
    return async () => {
      unregister()
      await clipboard.dispose()
    }
  },
})
