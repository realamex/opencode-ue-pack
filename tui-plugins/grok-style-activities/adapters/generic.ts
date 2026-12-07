import { errorText, extractLeadLine, scrubSingleLine, stripProtocolFrame } from "../sanitize"
import { record, string, type Extractor, type SpotlightRule } from "../types"

export const defaultSubjectFields = ["title", "description", "summary", "command", "url", "path", "query", "text"]

export function genericRule(rule: SpotlightRule): Extractor {
  const pattern = new RegExp(`^${rule.match.split("*").map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`)
  return (part) => {
    if (!pattern.test(part.name)) return
    const { status } = part.state
    const input = status === "streaming" ? undefined : record(part.state.input)
    const field = rule.subjectFields.find((key) => string(input?.[key]) !== undefined)
    const summary = field && string(input?.[field])
    const rawBody = rule.bodyField ? string(input?.[rule.bodyField]) : summary
    const subject = summary && (field === "text" || field === rule.bodyField ? extractLeadLine(summary) : scrubSingleLine(summary))
    return {
      callID: part.id, status, bucket: rule.verb, verb: rule.verb,
      subject: status === "streaming" ? "Preparing…" : subject || (rawBody && extractLeadLine(rawBody)) || part.name,
      defaultDetail: rule.defaultDetail, maxLines: rule.maxLines,
      spotlight: rule.spotlight,
      body: rawBody && stripProtocolFrame(rawBody), error: errorText(part),
    }
  }
}
