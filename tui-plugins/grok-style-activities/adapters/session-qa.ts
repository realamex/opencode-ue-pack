import { errorText, extractLeadLine, receipt, scrubSingleLine, sessionID, shortSessionID, stripProtocolFrame } from "../sanitize"
import { record, string, type Detail, type Extractor } from "../types"

const verbs: ReadonlyMap<string, string> = new Map([["ask", "Ask"], ["send", "Send"], ["answer", "Answer"]])

export function sessionQA(defaultDetail: Detail, maxLines: number): Extractor {
  return (part, context) => {
    const verb = verbs.get(part.name)
    if (!verb) return
    const { status } = part.state
    const input = status === "streaming" ? undefined : record(part.state.input)
    const result = receipt(part)
    const request = string(result?.request_id)
    const jumpTo = result?.accepted === true && request && /^\d{8}_\d{6}_\d{3}$/.test(request) && string(result.message_id)
      ? sessionID(result.to)
      : undefined
    const target = jumpTo ?? sessionID(input?.to)
    const title = target && (scrubSingleLine(context.sessionTitle(target) ?? "") || shortSessionID(target))
    const rawBody = string(input?.text)
    const body = rawBody && stripProtocolFrame(rawBody)
    const lead = rawBody && extractLeadLine(rawBody)
    const duplicate = Boolean(jumpTo && result?.duplicate === true)
    const lines = body && `${body.split(/\r\n?|\n/).length} lines`
    const requestID = jumpTo ? request : string(input?.request_id)
    return {
      callID: part.id, status, bucket: "qa", verb, defaultDetail, maxLines, jumpTo, body,
      syntaxPreview: { filetype: "markdown" },
      targetLabel: title,
      subject: status === "streaming" ? "Preparing…" : lead ?? "",
      meta: [lines, duplicate && "duplicate"].filter(Boolean).join(" · "),
      details: [duplicate && "No duplicate sent", target && `to: ${target}`, requestID && `id: ${requestID}`].filter(Boolean).join(" · "),
      error: errorText(part),
    }
  }
}
