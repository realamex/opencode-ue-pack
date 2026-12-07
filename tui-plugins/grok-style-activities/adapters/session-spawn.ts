import { errorText, extractLeadLine, receipt, scrubSingleLine, sessionID, shortSessionID, stripProtocolFrame } from "../sanitize"
import { record, string, type Detail, type Extractor } from "../types"

export function sessionSpawn(defaultDetail: Detail, maxLines: number): Extractor {
  return (part) => {
    if (part.name !== "spawn_session") return
    const { status } = part.state
    const input = status === "streaming" ? undefined : record(part.state.input)
    const result = receipt(part)
    const jumpTo = sessionID(result?.session_id)
    const agent = string(result?.agent) ?? string(input?.agent) ?? "plan"
    const profile = result ? string(result.profile) : (!input?.model ? string(input?.profile) : undefined)
    const model = record(result?.model)
    const modelID = string(model?.id)
    const providerID = string(model?.providerID)
    const variant = string(model?.variant)
    const modelLabel = modelID && providerID ? `${providerID}/${modelID}${variant ? `#${variant}` : ""}` : string(input?.model)
    const prompt = string(input?.prompt)
    const title = string(result?.title) ?? string(input?.title)
    const directory = string(result?.directory) ?? string(input?.directory)
    const error = errorText(part)
    return {
      callID: part.id, status, bucket: "spawn", verb: "Spawn", defaultDetail, maxLines, jumpTo, error,
      targetLabel: title && scrubSingleLine(title),
      subject: status === "streaming" ? "Preparing…" : (prompt && extractLeadLine(prompt)) ?? "",
      meta: status === "streaming" ? undefined : [agent, profile, jumpTo && shortSessionID(jumpTo)].filter(Boolean).join(" · "),
      details: [jumpTo && `session: ${jumpTo}`, modelLabel && `model: ${modelLabel}`, directory && `directory: ${directory}`].filter(Boolean).join(" · "),
      body: prompt && stripProtocolFrame(prompt),
      syntaxPreview: { filetype: "markdown" },
    }
  }
}
