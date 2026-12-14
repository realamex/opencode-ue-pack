import { defaultSubjectFields, genericRule } from "./adapters/generic"
import { builtinActivity, builtinTool } from "./adapters/builtin"
import { sessionQA } from "./adapters/session-qa"
import { sessionSpawn } from "./adapters/session-spawn"
import { errorText, scrubSingleLine } from "./sanitize"
import { record, string, type ActivityEntry, type Detail, type Extractor, type PluginOptions } from "./types"

type SharedRegistry = {
  extractors: Set<Extractor>
  listeners: Set<() => void>
  register(extractor: Extractor): () => void
}

const registryKey = Symbol.for("opencode.tui.grok-style-activities")

export function sharedRegistry(): SharedRegistry {
  const shared = globalThis as typeof globalThis & { [registryKey]?: SharedRegistry }
  return shared[registryKey] ??= {
    extractors: new Set(),
    listeners: new Set(),
    register(extractor) {
      if (this.extractors.has(extractor)) return () => {}
      this.extractors.add(extractor)
      for (const listener of this.listeners) listener()
      let registered = true
      return () => {
        if (!registered) return
        registered = false
        if (this.extractors.delete(extractor)) for (const listener of this.listeners) listener()
      }
    },
  }
}

const detail = (value: unknown): Detail => value === "expanded" ? "expanded" : "collapsed"
const lineLimit = (value: unknown, fallback: number) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback

export function parseOptions(value: unknown): PluginOptions | undefined {
  const options = record(value)
  if (options?.mode !== undefined && options.mode !== "append" && options.mode !== "replace") return
  const adapters = record(options?.adapters)
  const adapter = (key: string) => {
    const value = record(adapters?.[key]) ?? record(adapters?.["session-comm"])
    return { enabled: value?.enabled !== false, defaultDetail: detail(value?.defaultDetail) }
  }
  const defaultMaxLines = lineLimit(options?.defaultMaxLines, 12)
  const rules = Array.isArray(options?.rules) ? options.rules.flatMap((value: unknown) => {
    const rule = record(value)
    const match = string(rule?.match)?.trim()
    const verb = scrubSingleLine(string(rule?.verb) ?? "")
    if (!match || !verb) return []
    const fields = rule?.subjectFields
    return [{
      match, verb, spotlight: rule?.spotlight !== false, subjectFields: Array.isArray(fields) ? fields.filter((field): field is string => typeof field === "string" && field.trim() !== "") : defaultSubjectFields,
      bodyField: string(rule?.bodyField), defaultDetail: detail(rule?.defaultDetail), maxLines: lineLimit(rule?.maxLines, defaultMaxLines),
    }]
  }) : []
  return {
    mode: options?.mode === "replace" ? "replace" : "append", pinErrors: options?.pinErrors !== false, pinMutating: options?.pinMutating === true,
    defaultGroupExpand: options?.defaultGroupExpand === "collapsed" ? "collapsed" : "list", defaultMaxLines,
    adapters: { "session-spawn": adapter("session-spawn"), "session-qa": adapter("session-qa") }, rules,
  }
}

export function createExtractor(options: PluginOptions, shared: SharedRegistry) {
  const spawn = options.adapters["session-spawn"]
  const qa = options.adapters["session-qa"]
  const extractors = [
    ...(spawn.enabled ? [sessionSpawn(spawn.defaultDetail, options.defaultMaxLines)] : []),
    ...(qa.enabled ? [sessionQA(qa.defaultDetail, options.defaultMaxLines)] : []),
    ...options.rules.map(genericRule),
  ]
  const registered: Extractor = (part, context) => {
    for (const extractor of extractors) {
      const card = extractor(part, context)
      if (card) return card
    }
    for (const extractor of shared.extractors) {
      try {
        const card = extractor(part, context)
        if (card) return { ...card, callID: part.id, status: card.status === "error" ? "error" : part.state.status }
      } catch {
        // External adapters must not interrupt the transcript or other extractors.
      }
    }
  }
  return (entry: ActivityEntry, context: Parameters<Extractor>[1], directory?: string) => {
    if (entry.type !== "tool") return options.mode === "replace" ? builtinActivity(entry, options.defaultMaxLines) : undefined
    const card = registered(entry.part, context)
    if (options.mode === "append") return card
    const base = builtinTool(entry.part, options.defaultMaxLines, directory)
    if (!card) return base
    const displayError = base.error !== errorText(entry.part) ? base.error : undefined
    const exitLabel = base.exitCode === undefined ? undefined : `exit ${base.exitCode}`
    return {
      ...card,
      status: base.status === "error" ? "error" : card.status,
      error: displayError && card.error && !displayError.includes(card.error) ? `${displayError}: ${card.error}` : displayError ?? card.error,
      exitCode: base.exitCode,
      meta: exitLabel && !card.meta?.split(" · ").includes(exitLabel) ? [card.meta, exitLabel].filter(Boolean).join(" · ") : card.meta,
      spotlight: card.spotlight ?? true,
      mutating: base.mutating,
      diffStats: base.diffStats,
      diffs: base.diffs,
      links: base.links,
      counts: base.counts,
    }
  }
}
