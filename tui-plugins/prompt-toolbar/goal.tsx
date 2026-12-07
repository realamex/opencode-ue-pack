/** @jsxImportSource @opentui/solid */
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import type { Plugin } from "@opencode/plugin/tui"
import { Rpc } from "@opencode/plugin/rpc"

type GoalStatus = "active" | "paused" | "complete"

type GoalState = {
  id?: string
  objective: string
  status: GoalStatus
  reason?: string
}

const GoalRpc = Rpc.define({
  id: "opencode.goal",
  methods: {
    get: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {},
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          goal: {},
        },
        required: ["sessionID"],
      },
    },
  },
})

function normalizeGoal(raw: unknown): GoalState | null {
  if (!raw || typeof raw !== "object") return null
  const record = raw as Record<string, unknown>
  const status = record.status
  const objective = record.objective
  if (
    (status !== "active" && status !== "paused" && status !== "complete") ||
    typeof objective !== "string" ||
    objective.trim().length === 0
  ) {
    return null
  }
  const reason = typeof record.reason === "string" && record.reason.trim().length > 0 ? record.reason.trim() : undefined
  return {
    id: typeof record.id === "string" ? record.id : undefined,
    objective: objective.trim(),
    status,
    reason,
  }
}

function GoalActionButton(props: {
  context: Plugin.Context
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  const [hovered, setHovered] = createSignal(false)
  return (
    <text
      selectable={false}
      wrapMode="none"
      flexShrink={0}
      fg={hovered() && !props.disabled ? props.context.theme.text.base : props.context.theme.text.muted}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        if (event.button !== 0 || props.disabled || props.context.renderer.getSelection()?.getSelectedText()) return
        event.stopPropagation()
        props.onClick()
      }}
    >
      [{props.label}]
    </text>
  )
}

export function GoalBar(props: { context: Plugin.Context; sessionID: string }) {
  const goalRpc = props.context.client.rpc(GoalRpc)
  const theme = () => props.context.theme

  const [goal, setGoal] = createSignal<GoalState | null>(null)
  const [expanded, setExpanded] = createSignal(false)
  const [busy, setBusy] = createSignal(false)

  createEffect(() => {
    const sid = props.sessionID
    let cancelled = false
    setExpanded(false)

    void goalRpc
      .get({ sessionID: sid })
      .then((res) => {
        if (!cancelled) setGoal(normalizeGoal(res))
      })
      .catch(() => {
        if (!cancelled) setGoal(null)
      })

    const unsubscribe = goalRpc.events.on("changed", (event) => {
      const data = event.data as { sessionID?: string; goal?: unknown } | undefined
      if (!data || data.sessionID !== sid) return
      const next = normalizeGoal(data.goal)
      setGoal(next)
      if (!next) setExpanded(false)
    })

    onCleanup(() => {
      cancelled = true
      unsubscribe()
    })
  })

  const runAction = async (action: "pause" | "resume" | "clear") => {
    if (busy()) return
    setBusy(true)
    try {
      await props.context.client.session.command({
        sessionID: props.sessionID,
        name: "goal",
        text: action,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      props.context.ui.toast.show({
        variant: "error",
        message: `Goal ${action} failed: ${message}`,
      })
    } finally {
      setBusy(false)
    }
  }

  const toggleExpand = (event: { button?: number; stopPropagation(): void }) => {
    if (event.button !== 0 || props.context.renderer.getSelection()?.getSelectedText()) return
    event.stopPropagation()
    setExpanded((value) => !value)
  }

  const statusLabel = (status: GoalStatus) => {
    if (status === "paused") return "◎ goal paused"
    if (status === "complete") return "◎ goal met"
    return "◎ goal"
  }

  const statusColor = (status: GoalStatus) => {
    if (status === "paused") return theme().text.feedback.warning.base
    if (status === "complete") return theme().text.feedback.success.base
    return theme().text.muted
  }

  const singleLine = (text: string) => text.replace(/\s+/g, " ").trim()

  return (
    <Show when={goal()}>
      {(current) => (
        <box
          width="100%"
          flexDirection={expanded() ? "column" : "row"}
          gap={expanded() ? 0 : 1}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={theme().background.raised.base}
          flexShrink={0}
        >
          <box flexDirection="row" gap={1} flexShrink={0}>
            <Show when={current().status === "active"}>
              <GoalActionButton
                context={props.context}
                label="pause"
                disabled={busy()}
                onClick={() => void runAction("pause")}
              />
            </Show>
            <Show when={current().status === "paused"}>
              <GoalActionButton
                context={props.context}
                label="resume"
                disabled={busy()}
                onClick={() => void runAction("resume")}
              />
            </Show>
            <GoalActionButton
              context={props.context}
              label="clear"
              disabled={busy()}
              onClick={() => void runAction("clear")}
            />
            <text selectable={false} wrapMode="none" flexShrink={0} fg={theme().text.muted}>
              |
            </text>
            <text selectable={false} wrapMode="none" flexShrink={0} fg={statusColor(current().status)}>
              {statusLabel(current().status)}
            </text>
            <text selectable={false} wrapMode="none" flexShrink={0} fg={theme().text.muted}>
              :
            </text>
          </box>

          <Show
            when={expanded()}
            fallback={
              <box flexGrow={1} flexShrink={1} minWidth={0} onMouseUp={toggleExpand}>
                <text selectable={false} wrapMode="none" truncate fg={theme().text.base}>
                  {singleLine(current().objective)}
                  <Show when={current().reason}>
                    {(reason) => (
                      <span style={{ fg: theme().text.muted }}>{` | ${singleLine(reason())}`}</span>
                    )}
                  </Show>
                </text>
              </box>
            }
          >
            <box width="100%" flexDirection="column" paddingLeft={2} onMouseUp={toggleExpand}>
              <text selectable={false} wrapMode="word" fg={theme().text.base}>
                {current().objective}
              </text>
              <Show when={current().reason}>
                {(reason) => (
                  <text selectable={false} wrapMode="word" fg={theme().text.muted}>
                    {reason()}
                  </text>
                )}
              </Show>
            </box>
          </Show>
        </box>
      )}
    </Show>
  )
}
