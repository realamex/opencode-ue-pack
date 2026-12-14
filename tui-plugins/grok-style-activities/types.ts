export type Detail = "collapsed" | "expanded"
export type Status = "streaming" | "running" | "completed" | "error"

export type ToolPart = {
  type: "tool"
  id: string
  name: string
  time?: { created?: number; completed?: number }
  state: { status: Status; input: unknown; content?: readonly unknown[]; error?: unknown; metadata?: unknown }
}

type ReasoningPart = { type: "reasoning"; text: string; time?: { created: number; completed?: number } }

export type ActivityEntry =
  | { type: "tool"; part: ToolPart; concurrent?: boolean }
  | { type: "reasoning"; id: string; part: ReasoningPart; completed?: number }
  | { type: "instruction"; id: string; paths: string[] }

export type TranscriptMessage = {
  id: string
  type: string
  content?: readonly (ToolPart | ReasoningPart | { type: "text"; text: string })[]
  time?: { created: number; completed?: number }
  description?: string
  metadata?: unknown
  snapshot?: { start?: string; end?: string; files?: readonly string[] }
  location?: { directory: string }
  previous?: unknown
  status?: string
  finish?: string
  error?: { type: string; message: string }
  retry?: unknown
  tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
}

export type CardItem = {
  concurrent?: boolean
  callID: string
  status: Status
  bucket: string
  verb: string
  targetLabel?: string
  subject: string
  meta?: string
  exitCode?: number
  details?: string
  body?: string
  error?: string
  jumpTo?: string
  defaultDetail: Detail
  maxLines: number
  spotlight?: boolean
  mutating?: boolean
  diffStats?: { added: number; removed: number }
  diffs?: readonly { path: string; linkPath?: string; patch: string; added?: number; removed?: number }[]
  diffFallback?: string
  links?: readonly { label: string; path: string; directory?: boolean; start?: number }[]
  syntaxPreview?: { filetype: "markdown" | "typescript" } | { path: string; read?: boolean; source?: string }
  counts?: { bucket: string; active: boolean; count: number }[]
}

export type EditFile = { path: string; added?: number; removed?: number }

export type Extractor = (part: ToolPart, context: { sessionTitle(id: string): string | undefined }) => CardItem | undefined
export type SpotlightRule = {
  spotlight: boolean
  match: string
  verb: string
  subjectFields: readonly string[]
  bodyField?: string
  defaultDetail: Detail
  maxLines: number
}

export type PluginOptions = {
  mode: "append" | "replace"
  pinErrors: boolean
  pinMutating: boolean
  defaultGroupExpand: "collapsed" | "list"
  defaultMaxLines: number
  adapters: Record<"session-spawn" | "session-qa", { enabled: boolean; defaultDetail: Detail }>
  rules: SpotlightRule[]
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}
