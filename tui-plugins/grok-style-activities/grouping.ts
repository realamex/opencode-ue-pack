import type { ActivityEntry, TranscriptMessage } from "./types"

type Pending = { id: string; type: string; delivery?: string }
type Activity = { entries: ActivityEntry[]; id: string; userID?: string }

interface Projection {
  messages: readonly TranscriptMessage[]
  pending: readonly Pending[]
  inputIDs: readonly string[]
  revertID?: string
  verbosity?: string
  turnUsage: boolean
  pendingToolIDs?: ReadonlySet<string>
  turnByMessage?: ReadonlyMap<string, string>
}

function instructionPaths(message: TranscriptMessage): string[] {
  const metadata = message.metadata as { instruction?: { paths?: unknown } } | undefined
  const paths = metadata?.instruction?.paths
  return Array.isArray(paths) ? paths.filter((path): path is string => typeof path === "string") : []
}

// Project only the entries that affect top-level activity boundaries and nE's first anchor.
export function activityGroups({ messages, pending, inputIDs, revertID, verbosity = "low", turnUsage, pendingToolIDs, turnByMessage }: Projection): Activity[] {
  if (verbosity !== "low") return []
  const queued = new Set(pending.filter((item) => item.type === "user" && item.delivery === "queue").map((item) => item.id))
  const visible = messages.filter((message) => !queued.has(message.id) && (!revertID || message.id < revertID))
  const inputs = new Set(inputIDs)
  const compactions = visible.filter((message) => message.type === "compaction" && message.status === "running")
  const deferred = new Set([...inputs, ...compactions.map((message) => message.id)])
  const ordered = [...visible.filter((message) => !deferred.has(message.id)), ...compactions, ...visible.filter((message) => inputs.has(message.id))]
  const legacyTurns = !visible.some((message) => message.type === "idle")
  const groups: Activity[] = []
  let current: Activity | undefined
  let previousError: TranscriptMessage["error"]
  let hasTurnUsage = false
  const begin = (messageID: string, partID: string) => {
    if (!current) {
      current = { id: JSON.stringify([messageID, partID, "activity", 0]), entries: [], userID: turnByMessage?.get(messageID) }
      groups.push(current)
    }
    return current
  }

  for (const message of ordered) {
    if (message.type === "idle") {
      const error = message.error
      if (hasTurnUsage || (error && (error.type !== previousError?.type || error.message !== previousError?.message))) current = undefined
      hasTurnUsage = false
      previousError = undefined
      continue
    }
    if (message.type !== "assistant") {
      if (message.type === "synthetic" && !message.description?.trim()) continue
      if (message.type === "compaction" && message.status !== "running") previousError = message.status === "failed" ? message.error : undefined
      const paths = message.type === "synthetic" ? instructionPaths(message) : []
      if (paths.length) begin(message.id, "message").entries.push({ type: "instruction", id: message.id, paths })
      else current = undefined
      continue
    }

    previousError = message.error
    const tokens = message.tokens
    if (turnUsage && tokens && tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write > 0) hasTurnUsage = true
    let reasoningOrdinal = 0
    const concurrent = (message.content ?? []).filter((part) => part.type === "tool").length >= 2
    for (const part of message.content ?? []) {
      if (part.type === "reasoning") {
        const partID = `reasoning:${reasoningOrdinal++}`
        if (part.text.trim()) begin(message.id, partID).entries.push({ type: "reasoning", id: `${message.id}:${partID}`, part, completed: message.time?.completed })
      } else if (part.type === "tool" && part.name.toLowerCase() !== "question") {
        const group = begin(message.id, part.id)
        if (!pendingToolIDs?.has(part.id)) group.entries.push({ type: "tool", part, concurrent })
      } else if (part.type === "tool" || part.text.trim()) {
        current = undefined
      }
    }
    const finished = Boolean((message.finish && message.finish !== "tool-calls" && message.finish !== "unknown") || message.error)
    if (finished || message.retry) current = undefined
    if (finished && legacyTurns) hasTurnUsage = false
  }
  return groups.filter((group) => group.entries.length > 0)
}
