import { record, string, type ToolPart } from "./types"

const graphemes = new Intl.Segmenter()
const controls = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

export function scrubSingleLine(raw: string): string {
  return raw.replace(controls, "").replace(/\s+/g, " ").trim()
}

export function stripProtocolFrame(text: string): string {
  const start = text.match(/^\[(spawn) from=ses_[A-Za-z0-9]+\][\t ]*\r?\n|^\[(ask|send|answer) id=\d{8}_\d{6}_\d{3} from=ses_[A-Za-z0-9]+ to=ses_[A-Za-z0-9]+\][\t ]*\r?\n/)
  if (!start) return text
  const body = text.slice(start[0].length)
  const kind = start[2]
  return kind ? body.replace(new RegExp(`\\r?\\n\\[/${kind}\\][\\t ]*(?:\\r?\\n)?$`), "") : body
}

export function extractLeadLine(text: string): string {
  let lead = ""
  for (const line of stripProtocolFrame(text).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^(?:[-=]{3,}|`{3,}.*|~{3,}.*)$/.test(trimmed)) continue
    const clean = scrubSingleLine(trimmed.replace(/^(?:(?:#{1,6}|[-+*>]|\d+[.)])\s+)+/, "").replace(/\*\*|__|`/g, ""))
    if (!clean) continue
    if (lead) return `${lead}：${clean}`
    if ([...clean].length > 12) return clean
    lead = clean
  }
  return lead
}

export function shortSessionID(id: string): string {
  return `…${id.slice(-8)}`
}

export function truncateWidth(text: string, maxCols: number): string {
  if (maxCols < 1) return ""
  if (Bun.stringWidth(text) <= maxCols) return text
  let prefix = ""
  let width = Bun.stringWidth("…")
  if (width > maxCols) return ""
  for (const { segment } of graphemes.segment(text)) {
    width += Bun.stringWidth(segment)
    if (width > maxCols) break
    prefix += segment
  }
  return `${prefix}…`
}

export function displayBody(body: string): string {
  return body.replace(controls, "").replace(/\r\n?/g, "\n").replaceAll("\t", "    ")
}

export function receipt(part: ToolPart): Record<string, unknown> | undefined {
  if (part.state.status !== "completed") return
  const text = part.state.content?.map(record).find((block) => block?.type === "text")?.text
  if (typeof text !== "string") return
  try { return record(JSON.parse(text)) } catch { return undefined }
}

export function errorText(part: ToolPart): string | undefined {
  if (part.state.status !== "error") return
  return string(part.state.error) ?? string(record(part.state.error)?.message) ?? "Tool execution failed"
}

export function sessionID(value: unknown): string | undefined {
  const id = string(value)?.trim()
  return id && /^ses_[A-Za-z0-9]+$/.test(id) ? id : undefined
}
