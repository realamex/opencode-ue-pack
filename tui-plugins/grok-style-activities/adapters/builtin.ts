import { errorText, extractLeadLine, scrubSingleLine, sessionID } from "../sanitize"
import { record, string, type ActivityEntry, type CardItem, type EditFile, type ToolPart } from "../types"
import { defaultSubjectFields } from "./generic"

const mutatingTools = new Set(["shell", "edit", "write", "patch"])
const editTools = new Set(["edit", "write", "patch"])
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const shortPath = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || path
const join = (parts: (string | undefined)[]) => parts.filter(Boolean).join("\n\n") || undefined

export function editFiles(part: ToolPart): EditFile[] {
  if (part.state.status === "streaming") return []
  const files = list(record(part.state.metadata)?.files).flatMap((value) => {
    const file = record(value)
    const path = string(file?.filePath ?? file?.file ?? file?.relativePath)
    return path ? [{ path, added: number(file?.additions), removed: number(file?.deletions) }] : []
  })
  if (files.length || part.name.toLowerCase() !== "write" || part.state.status !== "completed") return files
  const path = string(record(part.state.input)?.path)
  return path ? [{ path }] : []
}

export function builtinActivity(entry: Exclude<ActivityEntry, { type: "tool" }>, maxLines: number): CardItem | undefined {
  if (entry.type === "instruction") return {
    callID: entry.id, status: "completed", bucket: "instruction", verb: "Rules",
    subject: entry.paths.map(shortPath).join(", "), body: entry.paths.join("\n"),
    links: entry.paths.map((path) => ({ label: shortPath(path), path })),
    meta: `${entry.paths.length} files`, defaultDetail: "collapsed", maxLines,
  }
  const body = entry.part.text.replace("[REDACTED]", "").trim()
  const end = entry.part.time?.completed ?? entry.completed
  const start = entry.part.time?.created
  if (!body && end !== undefined) return
  return {
    callID: entry.id, status: end === undefined ? "running" : "completed", bucket: "thought",
    verb: end === undefined ? "Thinking" : "Thought", subject: extractLeadLine(body), body,
    syntaxPreview: end === undefined ? undefined : { filetype: "markdown" },
    meta: start !== undefined && end !== undefined && end >= start ? `${((end - start) / 1000).toFixed(1)}s` : undefined,
    defaultDetail: "collapsed", maxLines,
  }
}

export function builtinTool(part: ToolPart, maxLines: number): CardItem {
  const name = part.name.toLowerCase()
  const { status, content } = part.state
  const input = status === "streaming" ? undefined : record(part.state.input)
  const metadata = status === "streaming" ? undefined : record(part.state.metadata)
  const output = content?.map(record).flatMap((block) => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n") || undefined
  const images = content?.map(record).filter((block) => block?.type === "file" && string(block.mime)?.startsWith("image/")).length ?? 0
  const active = status === "streaming" || status === "running"
  const path = string(input?.path)
  const pattern = string(input?.pattern)
  const edit = editTools.has(name)
  const card: CardItem = {
    callID: part.id, status, bucket: edit ? "edit" : name === "shell" ? "command" : name === "read" ? "read" : "tool",
    verb: part.name, subject: defaultSubjectFields.map((field) => string(input?.[field])).find(Boolean) ?? "",
    body: output, error: errorText(part), mutating: mutatingTools.has(name), defaultDetail: "collapsed", maxLines,
  }

  switch (name) {
    case "read": {
      const offset = number(input?.offset)
      const limit = number(input?.limit)
      const start = offset ?? 1
      card.verb = "Read"
      card.subject = `${path ? shortPath(path) : ""}${offset !== undefined || limit !== undefined ? ` :${start}${limit ? `-${start + limit - 1}` : ""}` : ""}`
      if (path) card.links = [{ label: shortPath(path), path }]
      if (path) card.syntaxPreview = { path, read: true }
      const loaded = list(metadata?.loaded).filter((value): value is string => typeof value === "string")
      card.body = join([output, loaded.length ? loaded.join("\n") : undefined])
      break
    }
    case "glob":
    case "grep": {
      card.verb = name === "glob" ? "Glob" : "Grep"
      card.subject = [pattern && `"${pattern}"`, path && `in ${shortPath(path)}`].filter(Boolean).join(" ")
      if (path) card.links = [{ label: shortPath(path), path, directory: true }]
      const count = number(metadata?.count ?? metadata?.matches)
      if (count !== undefined) card.meta = `${count} matches`
      break
    }
    case "webfetch":
    case "websearch":
      card.verb = name === "webfetch" ? "Fetch" : "Search"
      card.subject = string(name === "webfetch" ? input?.url : input?.query) ?? ""
      card.meta = string(metadata?.provider)
      if (name === "webfetch") card.syntaxPreview = { filetype: "markdown" }
      break
    case "subagent": {
      const target = sessionID(metadata?.sessionID ?? metadata?.sessionId) ?? (status !== "error" ? sessionID(input?.sessionID) : undefined)
      card.verb = "Subagent"
      card.subject = ""
      card.targetLabel = string(input?.description) ?? target
      card.jumpTo = target
      card.meta = string(input?.agent)
      break
    }
    case "shell": {
      const command = string(input?.command)
      const background = Boolean(string(metadata?.shellID)) && (active || metadata?.status === "running")
      card.verb = "Shell"
      card.subject = command ? `$ ${command}` : ""
      card.details = string(input?.workdir)
      card.meta = background ? "bg" : output ? `${output.split(/\r?\n/).length} lines` : undefined
      card.body = join([command, background ? "The background command is still running. Use [Native] for live output." : output, string(metadata?.notice)])
      break
    }
    case "execute": {
      const calls = list(metadata?.toolCalls).map(record).flatMap((call) => {
        const tool = string(call?.tool)
        return tool ? [{ tool, status: string(call?.status), input: record(call?.input) }] : []
      })
      const counted = calls.filter((call) => call.status !== "running")
      card.counts = counted.length ? counted.map(({ tool }) => ({ bucket: tool.toLowerCase() === "read" ? "read" : "tool", active: false, count: 1 })) : undefined
      const code = string(input?.code)
      card.verb = "Code"
      card.subject = calls.length ? calls.map(({ tool }) => tool).join(", ") : code ? extractLeadLine(code) : ""
      card.meta = calls.length ? `${calls.length} calls` : undefined
      if (code && !calls.length) card.syntaxPreview = { filetype: "typescript" }
      card.body = join([calls.length ? calls.map((call) => {
        const summary = defaultSubjectFields.map((field) => string(call.input?.[field])).find(Boolean)
        return scrubSingleLine([call.status, call.tool, summary].filter(Boolean).join(" "))
      }).join("\n") : code, output])
      break
    }
    default:
      if (!edit && !card.subject && input) {
        card.subject = Object.entries(input).filter(([, value]) => typeof value === "number" || typeof value === "boolean")
          .slice(0, 3).map(([key, value]) => `${key}=${value}`).join(", ")
      }
  }

  if (edit) {
    const files = list(metadata?.files).map(record)
    const suppliedPatch = string(input?.patchText)
    const filePaths = files.flatMap((file) => {
      const labelPath = string(file?.relativePath ?? file?.file ?? file?.filePath)
      return labelPath ? [{ label: shortPath(labelPath), path: string(file?.filePath) ?? labelPath }] : []
    })
    const paths = filePaths.map(({ label }) => label)
    if (!paths.length) {
      paths.push(...list(metadata?.applied).flatMap((file) => string(record(file)?.resource) ?? []))
      if (!paths.length && suppliedPatch) {
        paths.push(...Array.from(suppliedPatch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm), (match) => match[1].trim()))
      }
    }
    const added = files.reduce((sum, file) => sum + (number(file?.additions) ?? 0), 0)
    const removed = files.reduce((sum, file) => sum + (number(file?.deletions) ?? 0), 0)
    const patches = files.flatMap((file) => string(file?.patch) ?? [])
    if (name !== "write" && status !== "streaming") {
      const diffs = files.flatMap((file) => {
        const patch = string(file?.patch)
        const path = string(file?.relativePath ?? file?.file ?? file?.filePath)
        return path && patch ? [{ path, linkPath: string(file?.filePath), patch, added: number(file?.additions), removed: number(file?.deletions) }] : []
      })
      if (diffs.length) card.diffs = diffs
    }
    card.verb = name === "write" ? "Write" : "Edit"
    card.links = filePaths.length ? filePaths : (paths.length ? paths : path ? [path] : []).map((path) => ({ label: shortPath(path), path }))
    card.subject = card.links.map(({ label }) => label).join(", ")
    if (files.some((file) => number(file?.additions) !== undefined || number(file?.deletions) !== undefined)) {
      card.diffStats = { added, removed }
      card.meta = `+${added} -${removed}`
    }
    card.counts = [{ bucket: "edit", count: Math.max(1, paths.length), active }]
    card.body = join([patches.length ? patches.join("\n") : suppliedPatch ?? string(input?.content), output])
    const writePath = path ?? filePaths[0]?.path
    const written = string(input?.content)
    if (name === "write" && writePath && (written || !patches.length)) {
      card.syntaxPreview = { path: writePath, source: written && join([written, output]) }
    }
  }
  if (images) {
    card.meta = [card.meta, `[${images} img]`].filter(Boolean).join(" · ")
    card.body = join([card.body, "Use [Native] to view images."])
  }
  if (status === "streaming") card.subject = "Preparing…"
  return card
}

export function changedActivity(id: string, files: readonly { path: string; linkPath: string; patch: string; added: number; removed: number }[], maxLines: number): CardItem {
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  const links = files.map(({ path, linkPath }) => ({ label: shortPath(path), path: linkPath }))
  const diffs = files.filter(({ patch }) => patch && Buffer.byteLength(patch) <= 65536)
  const text = ({ path, patch, added, removed }: typeof files[number]) => `${path} (+${added} -${removed})${patch ? `\n${patch}` : ""}`
  const fallback = files.filter((file) => !diffs.includes(file))
  return {
    callID: `workspace:${id}`, status: "completed", bucket: "edit", verb: "Changed", maxLines, defaultDetail: "collapsed",
    subject: links.map(({ label }) => label).join(", "), links, meta: `+${added} -${removed} · workspace`,
    diffStats: { added, removed }, diffs,
    body: files.map(text).join("\n\n"), diffFallback: fallback.length ? fallback.map(text).join("\n\n") : undefined,
  }
}
