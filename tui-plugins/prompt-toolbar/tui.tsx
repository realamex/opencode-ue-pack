/** @jsxImportSource @opentui/solid */
import { InputRenderable, isEditBufferRenderable, RGBA, TextAttributes, type Renderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createSignal, getOwner, Index, onCleanup, Show } from "solid-js"
import { GoalBar } from "./goal"

type Context = Plugin.Context
type FooterInput = { readonly sessionID?: string; readonly mode: "normal" | "shell"; readonly showDetails: boolean }
type Model = { providerID: string; modelID: string }
type PresetTarget = { providerID: string; modelID: string; variant?: string }
type Preset = {
  id: string
  label: string
  agents: Record<string, PresetTarget>
}
type PresetStore = {
  lastPresetId: string | null
  bySession: Record<string, string | null>
  order: string[]
}
type LocalModel = {
  favorite(): Model[]
  available(model: Model): boolean
  set(model: Model): void
}
type LocalAgent = {
  current(): { id: string } | undefined
}
type LocalContext = {
  model: LocalModel
  agent?: LocalAgent
}
type TriggerKind = "favorite" | "effort" | "spell"
type MenuKind = TriggerKind | "preset"
type Spell = { label: string; text: string }
type MenuItem = { label: string; current: boolean; choose(): void }
type MenuSource = {
  anchor(kind: TriggerKind): Renderable | undefined
  items(kind: MenuKind): MenuItem[]
  showPresets(): boolean
  availableEfforts(): readonly (readonly string[])[]
  dispatchAt(x: number, y: number): void
}
type OpenMenu = {
  kind: TriggerKind
  source: MenuSource
  routeKey: string
  focus: Renderable | null
  popMode(): void
}
type Waiting = { label: string; startedAt: number }

const MENU_MODE = "prompt-toolbar-menu"
const MAX_TRACKED_SESSIONS = 200
const toolbarKey = Symbol.for("opencode.tui.prompt-toolbar")
const graphemes = new Intl.Segmenter()
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
const sidebarLabel = "[SideBar]"
const commandsLabel = "[Commands]"
const footerGap = 2
const sameModel = (a: Model | undefined, b: Model) => a?.providerID === b.providerID && a.modelID === b.modelID
const modelKey = (model: Model) => JSON.stringify([model.providerID, model.modelID])
const normalizeVariant = (variant: string | undefined) => (!variant || variant === "default" ? undefined : variant)

function parsePresetTarget(raw: unknown): PresetTarget | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    const slash = trimmed.indexOf("/")
    if (slash <= 0) return
    const hash = trimmed.indexOf("#", slash + 1)
    const providerID = trimmed.slice(0, slash)
    const modelID = hash === -1 ? trimmed.slice(slash + 1) : trimmed.slice(slash + 1, hash)
    const variant = hash === -1 ? undefined : normalizeVariant(trimmed.slice(hash + 1))
    if (!providerID || !modelID) return
    return { providerID, modelID, variant }
  }
  if (!raw || typeof raw !== "object") return
  const record = raw as Record<string, unknown>
  const providerID = typeof record.providerID === "string" ? record.providerID : undefined
  const modelID = typeof record.modelID === "string" ? record.modelID : typeof record.model === "string" ? record.model : undefined
  const variant = typeof record.variant === "string" ? normalizeVariant(record.variant) : undefined
  if (!providerID || !modelID) return
  return { providerID, modelID, variant }
}

function parsePresets(raw: unknown): Preset[] {
  if (!Array.isArray(raw)) return []
  const result: Preset[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== "object") continue
    const record = item as Record<string, unknown>
    const id = typeof record.id === "string" ? record.id.trim() : ""
    const label = typeof record.label === "string" ? record.label.trim() : ""
    if (!id || !label || seen.has(id)) continue
    const agents: Record<string, PresetTarget> = {}
    for (const [key, value] of Object.entries(record)) {
      if (key === "id" || key === "label") continue
      const target = parsePresetTarget(value)
      if (target) agents[key] = target
    }
    if (!Object.keys(agents).length) continue
    seen.add(id)
    result.push({ id, label, agents })
  }
  return result
}

function parseSpells(raw: unknown): Spell[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item: unknown) => {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : undefined
    const text = typeof item === "string" ? item : record?.text
    if (typeof text !== "string" || !text.trim()) return []
    const label = typeof record?.label === "string" ? record.label.trim() : ""
    return [{ label: (label || text).replace(/[\r\n]+/g, " "), text }]
  })
}

function dropdownLabel(name: string, maxWidth: number, effort = "") {
  if (Bun.stringWidth(name) <= maxWidth) return `[${name}${effort} ▾]`

  let prefix = ""
  let width = Bun.stringWidth("…")
  for (const { segment } of graphemes.segment(name)) {
    width += Bun.stringWidth(segment)
    if (width > maxWidth) break
    prefix += segment
  }
  return `[${prefix}…${effort} ▾]`
}

function contains(node: Renderable | undefined, x: number, y: number) {
  return node && !node.isDestroyed && y === node.y && x >= node.x && x < node.x + node.width
}

function findPromptEditor(anchor: Renderable | undefined) {
  for (let node = anchor; node?.parent; node = node.parent) {
    let editor: ReturnType<typeof findEditBuffer>
    const pending = [node]
    while (pending.length) {
      const candidate = pending.pop()!
      if (candidate.isDestroyed || !candidate.visible) continue
      const match = findEditBuffer(candidate)
      if (match) {
        if (editor) return
        editor = match
      }
      pending.push(...candidate.getChildren())
    }
    if (editor) return editor
  }
}

function findEditBuffer(node: Renderable) {
  if (!isEditBufferRenderable(node) || node instanceof InputRenderable || !("extmarks" in node)) return
  const marks = node.extmarks
  if (marks && typeof marks === "object") return node
}

function resolveContextUsage(context: Context, sessionID: string) {
  const session = context.data.session.get(sessionID)
  if (!session) return
  const messages = context.data.session.message.list(sessionID)
  const revertID = session.revert?.messageID
  const end = revertID ? messages.findIndex((message) => message.id === revertID) : messages.length
  if (end < 0) return

  for (let index = end - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.type === "compaction" && message.status === "completed") return
    if (message.type !== "assistant" || !message.tokens) continue
    const limit = context.data.location.model.list(session.location)?.find((model) =>
      model.id === message.model.id && model.providerID === message.model.providerID,
    )?.limit.context
    if (!limit || limit <= 0) return
    const { input, output, reasoning, cache } = message.tokens
    const tokens = input + output + reasoning + cache.read + cache.write
    return { tokens, percent: tokens / limit * 100 }
  }
}

function resolveBusyCounts(context: Context, sessionID: string) {
  const { data } = context
  const jobs = data.job.list(sessionID)
  const busySessions = new Set<string>()
  // A subagent job belongs to the child it runs; other jobs belong to their starting session.
  for (const job of jobs) {
    const seen = new Set<string>()
    let id: string | undefined = job.kind === "subagent" ? job.childSessionID : job.sessionID
    while (id && !seen.has(id)) {
      seen.add(id)
      busySessions.add(id)
      id = data.session.get(id)?.parentID ?? (job.kind === "subagent" && id === job.childSessionID ? job.sessionID : undefined)
    }
  }
  return {
    scripts: jobs.filter((job) => job.kind === "codemode" && job.sessionID === sessionID).length,
    subagents: data.session.family(sessionID).filter((id) =>
      id !== sessionID && (data.session.status(id) === "running" || busySessions.has(id)),
    ).length,
    shells: data.shell.list(context.location).filter((shell) =>
      shell.status === "running" && shell.metadata.sessionID === sessionID,
    ).length,
  }
}

function formatTokens(tokens: number) {
  if (tokens >= 999950) return `${(tokens / 1e6).toFixed(1)}M`
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`
  return String(tokens)
}

function progressBar(context: Context, percent: number) {
  const steps = percent <= 0 ? 0 : Math.min(10, Math.ceil(percent / 10))
  const filled = "━".repeat(Math.floor(steps / 2)) + (steps % 2 ? "╸" : "")
  const { success, warning, error } = context.theme.text.feedback
  const color = (percent < 50 ? success : percent < 80 ? warning : error).base
  const muted = context.theme.text.muted
  const blend = (base: number, other: number) => base * 0.7 + other * 0.3
  return {
    filled,
    rest: "━".repeat(5 - filled.length),
    color: RGBA.fromValues(blend(color.r, muted.r), blend(color.g, muted.g), blend(color.b, muted.b), blend(color.a, muted.a)),
  }
}

function footerLayout(budget: number, live: string, usage: ReturnType<typeof resolveContextUsage>, cost: string) {
  const ratio = usage ? `${Math.round(usage.percent)}%` : ""
  const fullUsage = usage ? `${formatTokens(usage.tokens)} (${ratio})` : ""
  const layout = { live, usage: fullUsage, cost, commands: true, bar: Boolean(usage) }
  const fits = () => {
    const usageWidth = (layout.bar ? 5 + (layout.usage ? 1 : 0) : 0) + Bun.stringWidth(layout.usage)
    const stats = [Bun.stringWidth(layout.live), usageWidth, Bun.stringWidth(layout.cost)].filter(Boolean)
    const statsWidth = stats.reduce((sum, width) => sum + width, 0) + 3 * Math.max(0, stats.length - 1)
    const width = statsWidth + (layout.commands ? Bun.stringWidth(commandsLabel) + (statsWidth ? footerGap : 0) : 0)
    return width <= budget
  }
  if (!fits()) layout.cost = ""
  if (!fits()) layout.live = ""
  if (!fits()) layout.commands = false
  if (!fits()) layout.usage = ratio
  if (!fits()) layout.bar = false
  if (!fits()) layout.usage = ""
  return layout
}

function resolveLocal(): LocalContext {
  const examined = new Set<object>()
  const incomplete = new Set<string>()
  for (let owner = getOwner(); owner; owner = owner.owner) {
    for (let value = owner.context; value && !examined.has(value); value = Object.getPrototypeOf(value)) {
      examined.add(value)
      for (const symbol of Object.getOwnPropertySymbols(value)) {
        const host = Reflect.get(value, symbol)
        const candidate = host?.model
        if (!candidate) continue
        const missing = ["favorite", "available", "set"].filter((method) => typeof candidate[method] !== "function")
        if (!missing.length) {
          const agent = typeof host?.agent?.current === "function" ? host.agent as LocalAgent : undefined
          return { model: candidate, agent }
        }
        incomplete.add(missing.map((method) => `model.${method}`).join(", "))
      }
    }
  }
  throw new Error(
    incomplete.size
      ? `Solid Owner context contains model candidates with missing methods: ${[...incomplete].join("; ")}`
      : "No local.model was found in the Solid Owner context chain",
  )
}

function Button(props: {
  context: Context
  label: string
  error?: boolean
  anchor?: (value: Renderable | undefined) => void
  click(): void
}) {
  const [hovered, setHovered] = createSignal(false)
  onCleanup(() => props.anchor?.(undefined))
  const tone = () => props.error ? props.context.theme.text.feedback.error.base : props.context.theme.text.muted
  return (
    <text
      ref={(value) => props.anchor?.(value)}
      selectable={false}
      wrapMode="none"
      flexShrink={0}
      alignSelf="flex-start"
      fg={hovered() && !props.error ? props.context.theme.text.base : tone()}
      attributes={props.error && hovered() ? TextAttributes.BOLD : 0}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        if (event.button !== 0 || props.context.renderer.getSelection()?.getSelectedText()) return
        event.stopPropagation()
        props.click()
      }}
    >
      {props.label}
    </text>
  )
}

function WaitingStatus(props: { context: Context; input: FooterInput }) {
  const { context, input } = props
  const running = createMemo(() => {
    const sessionID = input.sessionID
    return sessionID && context.data.session.status(sessionID) === "running" ? sessionID : undefined
  })
  const runningSince = createMemo(() => running() ? Date.now() : undefined)
  const waiting = createMemo<Waiting | undefined>(() => {
    const sessionID = running()
    const enteredAt = runningSince()
    if (!sessionID || enteredAt === undefined || input.mode !== "normal" || !input.showDetails) return
    const messages = context.data.session.message.list(sessionID)
    if (messages.some((message) =>
      (message.type === "compaction" || message.type === "shell") && message.status === "running",
    )) return

    type Assistant = Extract<(typeof messages)[number], { type: "assistant" }>
    let active: Assistant | undefined
    let previous: typeof active
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message.type === "idle") break
      if (message.type === "user" && !context.data.session.pending.list(sessionID).some((item) => item.id === message.id)) break
      if (message.type !== "assistant") continue
      if (message.time.completed === undefined) {
        active ??= message
        continue
      }
      previous = message
      break
    }

    const hasVisibleOutput = (message: Assistant | undefined) => message?.content.some((part) => {
      if (part.type === "tool") return true
      return (part.type === "text" ? part.text : part.text.replaceAll("[REDACTED]", "")).trim() !== ""
    })
    if (active?.retry || hasVisibleOutput(active)) return

    const last = active?.content.at(-1)
    if (active && last?.type === "reasoning" && last.time?.completed === undefined) {
      return { label: "Thinking", startedAt: last.time?.created ?? active.time.created }
    }

    const toolRound = previous?.finish === "tool-calls" && previous.content.some((part) => part.type === "tool")
    if (toolRound) {
      return { label: "Waiting for next turn", startedAt: previous?.time.completed ?? active?.time.created ?? enteredAt }
    }
    if (active) return { label: "Waiting for response", startedAt: active.time.created }
    // A settled terminal reply can be projected just before the running flag clears.
    if (hasVisibleOutput(previous) || previous?.error) return
    return { label: "Preparing", startedAt: enteredAt }
  })
  const [now, setNow] = createSignal(Date.now())
  const visible = createMemo(() => waiting() !== undefined)
  createEffect(() => {
    if (!visible()) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })

  return (
    <Show when={waiting()} fallback={null}>
      {(state) => (
        <box flexGrow={1000} flexShrink={10} minWidth={0} height={1} justifyContent="flex-start">
          <text selectable={false} wrapMode="none" truncate fg={context.theme.text.base}>
            {`${state().label} ${Math.max(0, Math.floor((now() - state().startedAt) / 1000))}s`}
          </text>
        </box>
      )}
    </Show>
  )
}

export default Plugin.define({
  id: "prompt-toolbar",
  setup(context) {
    const presets = parsePresets(context.options?.presets)
    const spells = parseSpells(context.options?.spells)
    const showPresets = context.options?.showPresets !== false
    const showSpells = context.options?.showSpells !== false
    const customSpellLabel = context.options?.spellLabel
    const spellLabel = `[${(typeof customSpellLabel === "string" && customSpellLabel.trim().replace(/[\r\n]+/g, " ")) || "Spell"}]`
    const presetById = new Map(presets.map((preset) => [preset.id, preset]))
    const [presetStore, updatePresetStore] = context.storage.store<PresetStore>("presets", {
      initial: { lastPresetId: null, bySession: {}, order: [] },
    })
    const [homePresetId, setHomePresetId] = createSignal<string | null>(null)
    const createdSessions = new Set<string>()
    let homeInitialized = false
    let homeTouched = false
    let homeVisitPreset: string | null = null

    const setSessionPreset = (sessionID: string, presetId: string | null) => {
      if (presetId !== null && !presetById.has(presetId)) return
      return updatePresetStore((draft) => {
        draft.bySession[sessionID] = presetId
        draft.order = draft.order.filter((id) => id !== sessionID)
        draft.order.push(sessionID)
        while (draft.order.length > MAX_TRACKED_SESSIONS) {
          const evicted = draft.order.shift()
          if (evicted) delete draft.bySession[evicted]
        }
      })
    }

    const removeSessionPreset = (sessionID: string) => {
      void updatePresetStore((draft) => {
        if (!(sessionID in draft.bySession)) return
        delete draft.bySession[sessionID]
        draft.order = draft.order.filter((id) => id !== sessionID)
      })
    }

    const setLastPreset = (presetId: string) => {
      void updatePresetStore((draft) => {
        draft.lastPresetId = presetId
      })
    }

    const stopCreated = context.data.on("session.created", (event) => {
      if (!event.data.parentID) createdSessions.add(event.data.sessionID)
    })
    const stopDeleted = context.data.on("session.deleted", (event) => {
      createdSessions.delete(event.data.sessionID)
      removeSessionPreset(event.data.sessionID)
    })

    const [menu, setMenu] = createSignal<OpenMenu>()
    const [footerWidth, setFooterWidth] = createSignal<number>()
    const [toolbarWidth, setToolbarWidth] = createSignal(0)
    let commandsButton: Renderable | undefined
    let sidebarButton: Renderable | undefined

    const showSidebar = (input: FooterInput) =>
      input.mode === "normal" && input.showDetails && !!input.sessionID &&
      context.data.session.get(input.sessionID)?.parentID === undefined

    const routeKey = () => {
      const route = context.ui.router.current()
      switch (route.type) {
        case "session": return JSON.stringify([route.type, route.sessionID])
        case "plugin": return JSON.stringify([route.type, route.id, route.name])
        default: return route.type
      }
    }

    const close = (restoreFocus = true) => {
      const open = menu()
      if (!open) return
      open.popMode()
      setMenu(undefined)
      if (restoreFocus && open.routeKey === routeKey() && !context.renderer.currentFocusedRenderable &&
          open.focus && !open.focus.isDestroyed && open.focus.focusable) open.focus.focus()
    }

    const toggle = (kind: TriggerKind, source: MenuSource) => {
      const open = menu()
      if (open?.source === source) {
        close()
        return
      }
      close(false)
      const focus = context.renderer.currentFocusedRenderable
      const popMode = context.keymap.mode.push(MENU_MODE)
      focus?.blur()
      setMenu({ kind, source, focus, popMode, routeKey: routeKey() })
    }

    const dispatch = (id: string, label: string, input?: string) => {
      close()
      const command = context.keymap.commands().find((item) => item.id === id)
      const enabled = typeof command?.enabled === "function" ? command.enabled() : command?.enabled
      if (command && enabled !== false) context.keymap.dispatch(id, input)
      else context.ui.toast.show({ variant: "warning", message: `${label} is not available here` })
    }

    function RightFooter(props: { input: FooterInput }) {
      const { input } = props
      const dimensions = useTerminalDimensions()
      const details = () => input.mode === "normal" && input.showDetails
      const sessionID = () => details() ? input.sessionID : undefined
      const usage = createMemo(() => {
        const id = sessionID()
        return id ? resolveContextUsage(context, id) : undefined
      })
      const cost = createMemo(() => {
        const id = sessionID()
        const total = id ? context.data.session.cost(id) : 0
        return total > 0 ? money.format(total) : ""
      })
      const live = createMemo(() => {
        const id = sessionID()
        if (!id) return []
        const { scripts, subagents, shells } = resolveBusyCounts(context, id)
        const groups = [
          { count: scripts, noun: "script", tab: "scripts" },
          { count: subagents, noun: "subagent", tab: "subagents" },
          { count: shells, noun: "shell", tab: "shell" },
        ]
        return groups.filter(({ count }) => count > 0)
      })
      const liveLabel = () => live().map(({ count, noun }) => `${count} ${noun}${count === 1 ? "" : "s"}`).join(" · ")
      const layout = createMemo(() => {
        const id = sessionID()
        const running = id && context.data.session.status(id) === "running"
        const middleReserve = running ? Bun.stringWidth(" [⋯] esc interrupt") : 12
        const left = toolbarWidth()
        const sidebar = showSidebar(input) ? Bun.stringWidth(sidebarLabel) + footerGap : 0
        if (sidebar && !left) return footerLayout(0, "", undefined, "")
        const budget = (footerWidth() ?? 0) - left - (left ? footerGap : 0) - middleReserve - footerGap - sidebar
        return footerLayout(Math.max(0, budget), liveLabel(), usage(), cost())
      })
      const bar = createMemo(() => {
        const current = usage()
        return layout().bar && current ? progressBar(context, current.percent) : undefined
      })
      const stats = () => layout().live || layout().usage || layout().cost

      let probe: Renderable | undefined
      onCleanup(() => {
        probe = undefined
        setFooterWidth(undefined)
      })
      const measure = (node: Renderable) => {
        queueMicrotask(() => {
          if (probe === node && !node.isDestroyed) setFooterWidth(node.width)
        })
      }

      return <>
        <box position="absolute" left={0} right={0} height={0}
          ref={(node) => { probe = node; measure(node) }}
          onSizeChange={function () { measure(this) }} />
        <Show when={input.mode === "shell"}>
          <text flexShrink={0} wrapMode="none" fg={context.theme.text.base}>
            esc <span style={{ fg: context.theme.text.muted }}>{dimensions().width < 44 ? "shell" : "exit shell mode"}</span>
          </text>
        </Show>
        <Show when={details() && (stats() || layout().commands)}>
          <box flexDirection="row" alignItems="flex-start" gap={footerGap} flexShrink={0}>
            <Show when={stats()}>
              <box flexDirection="row" alignItems="flex-start" flexShrink={0}>
                <Show when={layout().live}>
                  <Button context={context} label={layout().live} click={() => {
                    const tab = live()[0]?.tab
                    if (tab) dispatch("session.child.first", "Background tasks", tab)
                  }} />
                </Show>
                <Show when={layout().live && (layout().usage || layout().cost)}>
                  <text fg={context.theme.text.muted}>{" · "}</text>
                </Show>
                <Show when={layout().usage}>
                  <box flexDirection="row" gap={1} flexShrink={0}>
                    <Show when={bar()}>
                      {(line) => <text width={5} wrapMode="none" fg={context.theme.border.base}>
                        <span style={{ fg: line().color }}>{line().filled}</span>{line().rest}
                      </text>}
                    </Show>
                    <text fg={context.theme.text.muted} wrapMode="none">{layout().usage}</text>
                  </box>
                </Show>
                <Show when={layout().cost}>
                  <text fg={context.theme.text.muted} wrapMode="none">
                    {layout().usage ? ` · ${layout().cost}` : layout().cost}
                  </text>
                </Show>
              </box>
            </Show>
            <Show when={layout().commands}>
              <Button context={context} label={commandsLabel} anchor={(node) => { commandsButton = node }}
                click={() => dispatch("command.palette.show", "Commands")} />
            </Show>
          </box>
        </Show>
      </>
    }

    function SidebarButton(props: { input: FooterInput }) {
      return <Show when={showSidebar(props.input)}>
        <Button context={context} label={sidebarLabel} anchor={(node) => { sidebarButton = node }}
          click={() => dispatch("session.sidebar.toggle", "SideBar")} />
      </Show>
    }

    function Toolbar(props: { input: FooterInput }) {
      const { input } = props
      const dimensions = useTerminalDimensions()
      const [failure, setFailure] = createSignal<string>()
      const fail = (error: unknown) => {
        const detail = error instanceof Error ? error.stack ?? error.message : String(error)
        setFailure(detail.split("\n").slice(0, 4).join("\n"))
      }
      const local = (() => {
        try {
          return resolveLocal()
        } catch (error) {
          fail(error)
        }
      })()
      const localModel = local?.model
      const localAgent = local?.agent

      const modelsByKey = createMemo(() => new Map((context.data.location.model.list(context.location) ?? []).map((model, index) => [
        modelKey({ providerID: model.providerID, modelID: model.id }), { model, index },
      ])))
      const variants = () => context.ui.model.variant.list()
      const selected = () => context.ui.model.current()
      const currentAgentId = () => localAgent?.current()?.id
      const isChildSession = () => {
        const sid = input.sessionID
        return sid ? context.data.session.get(sid)?.parentID !== undefined : false
      }
      const activePresetId = createMemo<string | null>(() => {
        if (!presets.length || isChildSession()) return null
        const sid = input.sessionID
        const raw = sid ? (presetStore.bySession[sid] ?? null) : homePresetId()
        return raw && presetById.has(raw) ? raw : null
      })

      let applyingPreset = false
      const matchesTarget = (current: ReturnType<typeof selected>, target: PresetTarget) => {
        if (!current) return false
        const base = modelsByKey().get(modelKey(current))?.model.experimental?.speed?.base
        const normalized = base ? { providerID: current.providerID, modelID: base } : current
        return sameModel(normalized, target) && normalizeVariant(current.variant) === normalizeVariant(target.variant)
      }

      const applyPresetForAgent = (presetId: string | null, agentId: string | undefined) => {
        if (!localModel || !presetId || !agentId) return false
        const preset = presetById.get(presetId)
        const target = preset?.agents[agentId]
        if (!target) return false
        if (!localModel.available({ providerID: target.providerID, modelID: target.modelID })) return false
        if (matchesTarget(selected(), target)) return true
        applyingPreset = true
        try {
          localModel.set({ providerID: target.providerID, modelID: target.modelID })
          const desired = normalizeVariant(target.variant)
          if (desired === undefined) {
            if (context.ui.model.variant.list().length > 0) context.ui.model.variant.set(undefined)
          } else if (context.ui.model.variant.list().includes(desired)) {
            context.ui.model.variant.set(desired)
          }
          return true
        } catch (error) {
          fail(error)
          return false
        } finally {
          applyingPreset = false
        }
      }

      const selectPreset = (preset: Preset) => {
        const sid = input.sessionID
        setLastPreset(preset.id)
        if (sid) {
          if (!isChildSession()) setSessionPreset(sid, preset.id)
        } else {
          homeTouched = true
          homeVisitPreset = preset.id
          setHomePresetId(preset.id)
        }
        const agentId = currentAgentId()
        const target = agentId ? preset.agents[agentId] : undefined
        if (target && localModel && !localModel.available({ providerID: target.providerID, modelID: target.modelID })) {
          context.ui.toast.show({
            variant: "warning",
            message: `Model unavailable: ${target.providerID}/${target.modelID}`,
          })
          return
        }
        applyPresetForAgent(preset.id, agentId)
      }

      // 1) Home visit initialization & Home -> new session handoff.
      createEffect(() => {
        if (!presets.length || !localModel || failure()) return
        const sid = input.sessionID
        const catalogReady = modelsByKey().size > 0
        if (!sid) {
          if (!catalogReady) return
          const inherited = presetStore.lastPresetId && presetById.has(presetStore.lastPresetId)
            ? presetStore.lastPresetId
            : null
          if (!homeInitialized || (!homeTouched && homeVisitPreset === null && inherited !== null)) {
            homeInitialized = true
            homeVisitPreset = inherited
            setHomePresetId(inherited)
            if (inherited) applyPresetForAgent(inherited, currentAgentId())
          }
          return
        }
        const info = context.data.session.get(sid)
        if (!info && createdSessions.has(sid)) return
        const isFresh = createdSessions.delete(sid) || (info !== undefined && Date.now() - info.time.created < 5000)
        const fromHome = homeInitialized
        const carried = homeVisitPreset
        if (fromHome) {
          homeInitialized = false
          homeTouched = false
          homeVisitPreset = null
        }
        if (isChildSession() || sid in presetStore.bySession) return
        const spawn = info?.metadata?.["session-comm"]
        if (spawn && typeof spawn === "object" && !Array.isArray(spawn)) {
          const profile = spawn.profile
          if (profile === null || (typeof profile === "string" && presetById.has(profile))) {
            setSessionPreset(sid, profile)
            return
          }
        }
        if (isFresh) {
          const inherited = presetStore.lastPresetId && presetById.has(presetStore.lastPresetId)
            ? presetStore.lastPresetId
            : null
          setSessionPreset(sid, fromHome ? carried : inherited)
        }
      })

      // 2) Keep active preset aligned on agent switch; exit to custom when user manually overrides model/variant.
      let lastScope: string | undefined
      let lastAgent: string | undefined
      createEffect(() => {
        if (!presets.length || !localModel || failure() || isChildSession()) return
        const scope = input.sessionID ?? "home"
        const agentId = currentAgentId()
        const presetId = activePresetId()
        const current = selected()
        if (!agentId) return

        const scopeChanged = lastScope !== scope
        const agentChanged = !scopeChanged && lastAgent !== undefined && lastAgent !== agentId
        lastScope = scope
        lastAgent = agentId

        if (!presetId) return
        if (agentChanged) {
          applyPresetForAgent(presetId, agentId)
          return
        }
        if (scopeChanged || applyingPreset || !current) return

        const target = presetById.get(presetId)?.agents[agentId]
        if (target && !matchesTarget(current, target)) {
          if (input.sessionID) setSessionPreset(input.sessionID, null)
          else {
            homeTouched = true
            homeVisitPreset = null
            setHomePresetId(null)
          }
        }
      })

      const anchors: Partial<Record<TriggerKind, Renderable>> = {}
      let modelsButton: Renderable | undefined
      let pageButton: Renderable | undefined

      const favorites = createMemo(() => {
        if (!localModel || failure()) return []
        try {
          const models = modelsByKey()
          const current = selected()
          const base = current && models.get(modelKey(current))?.model.experimental?.speed?.base
          const baseModel = current && base ? { providerID: current.providerID, modelID: base } : undefined
          const selectedFavorite = baseModel && models.has(modelKey(baseModel)) ? baseModel : current
          return localModel.favorite()
            .filter((model) => localModel.available(model))
            .map((model) => ({ model, key: modelKey(model), entry: models.get(modelKey(model)) }))
            .sort((a, b) => (a.entry?.index ?? Infinity) - (b.entry?.index ?? Infinity) || a.key.localeCompare(b.key))
            .map(({ model, entry }): MenuItem & { model: Model } => ({
              model,
              label: entry?.model.name ?? model.modelID,
              current: sameModel(selectedFavorite, model),
              choose() {
                try {
                  if (localModel.available(model)) localModel.set({ providerID: model.providerID, modelID: model.modelID })
                } catch (error) {
                  fail(error)
                }
              },
            }))
        } catch (error) {
          fail(error)
          return []
        }
      })

      const presetItems = createMemo<MenuItem[]>(() => {
        if (!presets.length || !localModel || failure() || isChildSession()) return []
        const currentId = activePresetId()
        return presets.map((preset) => ({
          label: preset.label,
          current: currentId === preset.id,
          choose() {
            selectPreset(preset)
          },
        }))
      })

      const source: MenuSource = {
        anchor: (kind) => anchors[kind],
        showPresets: () => showPresets && !isChildSession(),
        items: (kind) => {
          if (kind === "favorite") return favorites()
          if (kind === "preset") return presetItems()
          if (kind === "spell") return spells.map(({ label, text }) => ({
            label,
            current: false,
            choose() {
              const editor = findPromptEditor(anchors.spell)
              close(!editor)
              if (!editor) {
                context.ui.toast.show({ variant: "warning", message: "Could not locate the prompt for Spell" })
                return
              }
              if (editor.hasSelection()) {
                const { row, col } = editor.logicalCursor
                editor.setCursor(row, col)
              }
              const before = editor.getTextRange(0, editor.cursorOffset)
              editor.insertText(/\S$/u.test(before) ? ` ${text}` : text)
              editor.focus()
            },
          }))
          return variants().length ? [undefined, ...variants()].map((variant) => ({
            label: variant ?? "Default",
            current: selected()?.variant === variant,
            choose: () => { context.ui.model.variant.set(variant) },
          })) : []
        },
        availableEfforts() {
          const keys = new Set(favorites().map((item) => modelKey(item.model)))
          for (const preset of presets) {
            for (const target of Object.values(preset.agents)) keys.add(modelKey(target))
          }
          return [variants(), ...Array.from(modelsByKey().values(), ({ model }) => model)
            .filter((model) => keys.has(modelKey({ providerID: model.providerID, modelID: model.experimental?.speed?.base ?? model.id })))
            .map((model) => model.variants.map((variant) => variant.id))]
        },
        dispatchAt(x, y) {
          const trigger = (["favorite", "effort", "spell"] as const).find((kind) => contains(anchors[kind], x, y))
          if (trigger) toggle(trigger, source)
          else if (contains(modelsButton, x, y)) dispatch("model.list", "Models")
          else if (contains(pageButton, x, y)) pageAction()
          else if (contains(commandsButton, x, y)) dispatch("command.palette.show", "Commands")
          else if (contains(sidebarButton, x, y)) dispatch("session.sidebar.toggle", "SideBar")
        },
      }

      const effortName = () => selected()?.variant ?? "Default"
      const pageLabel = () => input.sessionID ? "[Goal]" : "[Resume]"
      const fixedLeftWidth = () => Bun.stringWidth("[Models]") + 1 + footerGap + Bun.stringWidth(pageLabel()) +
        (showSpells ? footerGap + Bun.stringWidth(spellLabel) : 0)
      const leftBudget = () => {
        const width = footerWidth()
        if (width === undefined || !showSidebar(input)) return Infinity
        return width - Bun.stringWidth(sidebarLabel) - 2 * footerGap
      }
      const combinedLabel = () => {
        const current = selected()
        const name = current && (modelsByKey().get(modelKey(current))?.model.name ?? current.modelID)
        const effort = variants().length ? ` · ${effortName()}` : ""
        const maxWidth = Math.max(1, Math.min(18, dimensions().width - 55 - Bun.stringWidth(effort),
          leftBudget() - fixedLeftWidth() - Bun.stringWidth(`[${effort} ▾]`)))
        return dropdownLabel(name ?? "Fav", maxWidth, effort)
      }

      const leftWidth = () => fixedLeftWidth() + (failure()
        ? Bun.stringWidth("[!Ver Err!]") + (variants().length ? 1 + Bun.stringWidth(dropdownLabel(effortName(), 8)) : 0)
        : Bun.stringWidth(combinedLabel()))
      const visible = () => input.mode === "normal" && input.showDetails && leftWidth() <= leftBudget()
      createEffect(() => setToolbarWidth(visible() ? leftWidth() : 0))
      onCleanup(() => setToolbarWidth(0))
      createEffect(() => {
        const open = menu()
        if (open?.source !== source) return
        if (!visible() || (open.kind === "favorite" && failure() !== undefined) ||
            (open.kind === "effort" && !variants().length)) close()
      })
      onCleanup(() => { if (menu()?.source === source) close(false) })

      const pageAction = () => {
        if (!input.sessionID) return dispatch("session.list", "Resume")
        if (input.mode !== "normal") return
        close(false)
        const editor = findPromptEditor(pageButton)
        if (!editor) {
          context.ui.toast.show({ variant: "warning", message: "Could not locate the session prompt for Goal" })
          return
        }

        const existing = editor.plainText
        if (existing.trimStart().startsWith("/goal ") || existing.trim() === "/goal") {
          editor.focus()
          return
        }

        const goal = "/goal complete and ready for review"
        editor.setCursor(0, 0)
        if (existing.trim().length === 0) {
          editor.insertText(goal)
        } else {
          editor.insertText(`${goal}\n`)
          editor.setCursor(0, 0)
          editor.gotoLineEnd()
        }
        editor.focus()
      }

      return (
        <box visible={visible()} flexDirection="row" gap={2} flexShrink={0}>
          <box flexDirection="row" gap={1} flexShrink={0}>
            <Button context={context} label="[Models]" anchor={(value) => { modelsButton = value }}
              click={() => dispatch("model.list", "Models")} />
            <Show when={failure()} fallback={
              <Button context={context} label={combinedLabel()} anchor={(value) => { anchors.favorite = value }}
                click={() => toggle("favorite", source)} />
            }>
              {(error) => <Button context={context} label="[!Ver Err!]" error click={() => {
                close(false)
                void context.ui.dialog.alert({
                  title: "Favorite model controls unavailable",
                  message: `OpenCode ${context.app.version} (${context.app.channel})\n\n${error()}\n\nThe native [Models] menu is still available.`,
                })
              }} />}
            </Show>
            <Show when={failure() && variants().length > 0}>
              <Button context={context} label={dropdownLabel(effortName(), 8)} anchor={(value) => { anchors.effort = value }}
                click={() => toggle("effort", source)} />
            </Show>
          </box>
          <Button context={context} label={pageLabel()}
            anchor={(value) => { pageButton = value }} click={pageAction} />
          <Show when={showSpells}>
            <Button context={context} label={spellLabel} anchor={(value) => { anchors.spell = value }}
              click={() => toggle("spell", source)} />
          </Show>
        </box>
      )
    }

    function Overlay(props: { open: OpenMenu }) {
      const theme = () => context.theme.surface("dialog")
      const source = props.open.source
      const dual = props.open.kind === "favorite"
      const singleKind = props.open.kind === "spell" ? "spell" : "effort"
      const favorites = createMemo(() => dual ? source.items("favorite") : [])
      const singleItems = createMemo(() => source.items(singleKind))
      const showPresetSection = () => dual && source.showPresets()
      const presetList = createMemo(() => showPresetSection() ? source.items("preset") : [])
      const hasPresetItems = () => presetList().length > 0
      const emptyLabels: Record<MenuKind, string> = {
        favorite: " No favorites configured",
        effort: " No variants available",
        preset: " No presets configured",
        spell: " No spells configured",
      }
      const currentIndex = (items: MenuItem[]) => Math.max(0, items.findIndex((item) => item.current))
      const [active, setActive] = createSignal<MenuKind>(dual && (favorites().length || !singleItems().length) ? "favorite" : singleKind)
      const [favoriteCursor, setFavoriteCursor] = createSignal(currentIndex(favorites()))
      const [singleCursor, setSingleCursor] = createSignal(currentIndex(singleItems()))
      const [presetCursor, setPresetCursor] = createSignal(currentIndex(presetList()))
      const [frame, setFrame] = createSignal({
        left: 0,
        top: 0,
        width: 0,
        favoriteWidth: 0,
        effortWidth: 0,
        count: 0,
        presetCount: 0,
      })
      let shield: Renderable | undefined

      const itemWidth = (label: string) => Bun.stringWidth(label) + 4
      const effortGroups = dual ? source.availableEfforts() : []
      let rowLimit = Math.max(1, ...effortGroups.map((group) => group.length + 1))
      let favoriteWidth = 19
      let effortWidth = Math.max(singleKind === "spell" ? Bun.stringWidth(emptyLabels.spell) : 14,
        ...effortGroups.flatMap((group) => group.map(itemWidth)))
      let presetWidth = Math.max(Bun.stringWidth(emptyLabels.preset), ...presetList().map((item) => itemWidth(item.label)))

      const layout = () => {
        const anchor = source.anchor(props.open.kind)
        if (!shield || !anchor || anchor.isDestroyed) return
        const x = anchor.x - shield.x
        const y = anchor.y - shield.y
        const presetRows = showPresetSection() ? Math.min(Math.max(1, presetList().length), 6, Math.max(1, y - 8)) : 0
        const presetSectionHeight = presetRows > 0 ? presetRows + 3 : 0 // Title row + bordered preset rows.
        const chromeHeight = 4 + presetSectionHeight // Top rule, title row, top box borders + preset block.
        const count = Math.min(rowLimit, 10, Math.max(1, y - chromeHeight))
        const chromeWidth = dual ? 3 : 2 // Left/right borders plus the separator in the dual menu.
        if (shield.width < chromeWidth + (dual ? 2 : 1)) return
        const desiredWidth = Math.max(
          effortWidth + (dual ? favoriteWidth : 0) + chromeWidth,
          presetRows > 0 ? presetWidth + 2 : 0,
        )
        const width = Math.min(shield.width, desiredWidth)
        const inner = width - chromeWidth
        const targetFavorite = Math.max(favoriteWidth, inner - effortWidth)
        const leftColumn = dual ? Math.min(targetFavorite, inner - Math.min(effortWidth, Math.ceil(inner / 2))) : 0
        const next = {
          left: Math.max(0, Math.min(x, shield.width - width)),
          top: Math.max(0, y - count - chromeHeight),
          width,
          count,
          presetCount: presetRows,
          favoriteWidth: leftColumn,
          effortWidth: inner - leftColumn,
        }
        setFrame((last) => last.left === next.left && last.top === next.top && last.width === next.width &&
          last.count === next.count && last.presetCount === next.presetCount &&
          last.favoriteWidth === next.favoriteWidth ? last : next)
      }

      createEffect(() => {
        rowLimit = Math.max(rowLimit, favorites().length, singleItems().length)
        favoriteWidth = Math.max(favoriteWidth, ...favorites().map((item) => itemWidth(item.label)))
        effortWidth = Math.max(effortWidth, ...singleItems().map((item) => itemWidth(item.label)))
        presetWidth = Math.max(presetWidth, ...presetList().map((item) => itemWidth(item.label)))
        setFavoriteCursor((index) => Math.min(index, Math.max(0, favorites().length - 1)))
        setPresetCursor((index) => Math.min(index, Math.max(0, presetList().length - 1)))
        layout()
      })
      createEffect(() => {
        const items = singleItems()
        setSingleCursor(currentIndex(items))
        if (dual && !items.length && active() === "effort") setActive("favorite")
      })
      createEffect(() => {
        const items = presetList()
        if (!items.length && active() === "preset") setActive(dual ? "favorite" : singleKind)
      })
      // Recheck when Yoga finishes a layout (resize, sidebar or tabs moving the composer).
      const updateLayout = () => layout()
      context.renderer.on("frame", updateLayout)
      onCleanup(() => context.renderer.off("frame", updateLayout))

      const itemsOf = (kind: MenuKind) => kind === "favorite" ? favorites() : kind === "preset" ? presetList() : singleItems()
      const move = (delta: number) => {
        const kind = active()
        const length = itemsOf(kind).length
        if (!length) return
        const setter = kind === "favorite" ? setFavoriteCursor : kind === "preset" ? setPresetCursor : setSingleCursor
        setter((value) => (value + delta + length) % length)
      }
      const focusColumn = (kind: MenuKind) => {
        if (kind === "favorite") { if (dual) setActive("favorite") }
        else if (kind === "preset") { if (hasPresetItems()) setActive("preset") }
        else if (kind === singleKind && singleItems().length > 0) setActive(singleKind)
      }
      const cycleSection = () => {
        const order: MenuKind[] = []
        if (dual) order.push("favorite")
        if (singleItems().length > 0) order.push(singleKind)
        if (hasPresetItems()) order.push("preset")
        if (order.length <= 1) return
        const index = order.indexOf(active())
        setActive(order[(index + 1) % order.length])
      }
      context.keymap.layer(() => ({
        mode: MENU_MODE,
        priority: 100,
        commands: [
          { bind: "up", run: () => move(-1) },
          { bind: "down", run: () => move(1) },
          { bind: "left", run: () => focusColumn("favorite") },
          { bind: "right", run: () => focusColumn("effort") },
          { bind: "tab", run: () => cycleSection() },
          { bind: "enter", run: () => {
            const kind = active()
            const cursor = kind === "favorite" ? favoriteCursor() : kind === "preset" ? presetCursor() : singleCursor()
            itemsOf(kind)[cursor]?.choose()
          } },
          { bind: "escape", run: () => close() },
        ],
      }))

      function Column(props: { kind: MenuKind; items: MenuItem[]; cursor: number; setCursor(index: number): void; count: number; width: number; rightBorder?: boolean }) {
        const [start, setStart] = createSignal(0)
        createEffect(() => {
          const count = props.count
          const index = props.cursor
          const lastStart = Math.max(0, props.items.length - count)
          setStart((offset) => Math.max(0, Math.min(index, lastStart, Math.max(offset, index - count + 1))))
        })
        return (
          <box flexDirection="column" flexShrink={0}
            width={props.rightBorder ? props.width + 1 : props.width}
            border={props.rightBorder ? ["right"] : false}
            borderColor={props.rightBorder ? theme().border.base : undefined}>
            <Show when={props.items.length > 0} fallback={
              <text selectable={false} wrapMode="none" truncate fg={theme().text.muted}>
                {emptyLabels[props.kind]}
              </text>
            }>
              <Index each={props.items.slice(start(), start() + props.count)}>
                {(item, index) => {
                  const focused = () => active() === props.kind && props.cursor === start() + index
                  const foreground = () => {
                    if (item().current) return context.theme.text.feedback.warning.base
                    return focused() ? theme().text.action.primary.focused : theme().text.base
                  }
                  const focusRow = () => {
                    focusColumn(props.kind)
                    props.setCursor(start() + index)
                  }
                  return <box backgroundColor={focused() ? theme().background.action.primary.focused : undefined}
                    onMouseOver={focusRow} onMouseUp={(event) => {
                      event.stopPropagation()
                      if (event.button !== 0) return
                      focusRow()
                      item().choose()
                    }}>
                    <text selectable={false} wrapMode="none" truncate fg={foreground()}>
                      {`${item().current ? " ● " : "   "}${item().label}`}
                    </text>
                  </box>
                }}
              </Index>
            </Show>
          </box>
        )
      }

      return (
        <box ref={(value) => { shield = value }} position="absolute" top={0} left={0} width="100%" height="100%" zIndex={100}
          onSizeChange={layout}
          onMouseDown={(event) => { event.preventDefault(); event.stopPropagation() }}
          onMouseUp={(event) => {
            if (event.button !== 0 || context.renderer.getSelection()?.getSelectedText()) return
            event.stopPropagation()
            const trigger = contains(source.anchor(props.open.kind), event.x, event.y)
            close()
            if (!trigger) source.dispatchAt(event.x, event.y)
          }}>
          <Show when={frame().width > 0}>
            <box position="absolute" top={frame().top} left={frame().left} width={frame().width} flexDirection="column"
              backgroundColor={theme().background.base}
              onMouseUp={(event) => event.stopPropagation()}>
              <text selectable={false} wrapMode="none" fg={theme().border.base}>
                {"─".repeat(frame().width)}
              </text>
              <box flexDirection="row" paddingLeft={1} paddingRight={1} gap={dual ? 1 : 0}>
                <Show when={dual}>
                  <text width={frame().favoriteWidth} selectable={false} wrapMode="none" truncate textAlign="center" fg={theme().text.muted}>Favorites</text>
                </Show>
                <text width={frame().effortWidth} selectable={false} wrapMode="none" truncate textAlign="center" fg={theme().text.muted}>
                  {singleKind === "spell" ? "Spells" : "Effort"}
                </text>
              </box>
              <box flexDirection="row" height={frame().count + 2} border borderColor={theme().border.base}>
                <Show when={dual}>
                  <Column kind="favorite" items={favorites()} cursor={favoriteCursor()} setCursor={setFavoriteCursor}
                    count={frame().count} width={frame().favoriteWidth} rightBorder />
                </Show>
                <Column kind={singleKind} items={singleItems()} cursor={singleCursor()} setCursor={setSingleCursor}
                  count={frame().count} width={frame().effortWidth} />
              </box>
              <Show when={dual && frame().presetCount > 0}>
                <box paddingLeft={1} paddingRight={1}>
                  <text width={Math.max(1, frame().width - 2)} selectable={false} wrapMode="none" truncate textAlign="center" fg={theme().text.muted}>Presets</text>
                </box>
                <box flexDirection="row" height={frame().presetCount + 2} border borderColor={theme().border.base}>
                  <Column kind="preset" items={presetList()} cursor={presetCursor()} setCursor={setPresetCursor}
                    count={frame().presetCount} width={Math.max(1, frame().width - 2)} />
                </box>
              </Show>
            </box>
          </Show>
        </box>
      )
    }

    context.ui.slot({ append: "session.composer.top", render: (input) => <GoalBar context={context} sessionID={input.sessionID} /> })
    context.ui.slot({ before: "prompt.footer", render: (input) => <Toolbar input={input} /> })
    context.ui.slot({ append: "prompt.footer.status", render: (input) => <WaitingStatus context={context} input={input} /> })
    context.ui.slot({ append: "prompt.footer", render: (input) => <RightFooter input={input} /> })
    context.ui.slot({ after: "prompt.footer", render: (input) => <SidebarButton input={input} /> })
    context.ui.slot({ append: "app", render: () => {
      createEffect(() => {
        const open = menu()
        if (open && open.routeKey !== routeKey()) close(false)
      })
      onCleanup(() => close(false))
      return <Show when={menu()} keyed>{(open) => <Overlay open={open} />}</Show>
    } })
    const shared = globalThis as typeof globalThis & { [toolbarKey]?: { setSessionPreset: typeof setSessionPreset } }
    const toolbar = { setSessionPreset }
    shared[toolbarKey] = toolbar
    return () => {
      if (shared[toolbarKey] === toolbar) delete shared[toolbarKey]
      stopCreated()
      stopDeleted()
      close(false)
    }
  },
})
