import { posix, win32 } from "node:path"
import { changedActivity, editFiles } from "./adapters/builtin"
import { record, type CardItem, type EditFile, type TranscriptMessage } from "./types"

export type Snapshot = NonNullable<TranscriptMessage["snapshot"]>
export type WorkspaceDiff = { file: string; patch: string; additions: number; deletions: number }
export type WorkspaceResult = { root: string; files: readonly WorkspaceDiff[] }
export type WorkspaceTurn = {
  userID: string
  directory: string
  snapshot: boolean
  paths: Set<string>
  edits: Map<string, readonly EditFile[]>
  shell: boolean
  closed: boolean
  moved: boolean
}

const pathRules = (directory: string) => win32.isAbsolute(directory) && !posix.isAbsolute(directory) ? win32 : posix

function localPath(directory: string, path: string) {
  if (path.startsWith("local:")) path = path.slice(6)
  else if (/^[^/\\:]+:/.test(path) && !/^[a-z]:[/\\]/i.test(path)) return
  return pathRules(directory).resolve(directory, path)
}

function relativePath(root: string, absolute: string) {
  const rules = pathRules(root)
  const path = rules.relative(root, absolute)
  if (!path || path === ".." || path.startsWith(`..${rules.sep}`) || rules.isAbsolute(path)) return
  return rules === win32 ? path.replaceAll("\\", "/") : path
}

export function workspaceTurns(messages: readonly TranscriptMessage[], excluded: ReadonlySet<string>, directory: string,
  liveSnapshots: ReadonlyMap<string, Snapshot>, live: boolean, revertID: string | undefined, more: boolean,
) {
  const byMessage = new Map<string, string>()
  const turns = new Map<string, WorkspaceTurn>()
  const modern = liveSnapshots.size > 0 || messages.some((message) => message.type === "idle")
  const firstMove = messages.find((message) => message.type === "location-switched")
  const previousDirectory = record(record(firstMove?.previous)?.location)?.directory
  if (typeof previousDirectory === "string") directory = previousDirectory
  let cwd: string | undefined = directory
  let turn: WorkspaceTurn | undefined
  // A paged-in fragment may begin at a steering prompt rather than at the turn opener.
  let haveBoundary = !more || !modern
  for (const message of messages) {
    if (excluded.has(message.id) || (revertID && message.id >= revertID)) continue
    if (message.type === "idle") {
      if (turn) turn.closed = true
      turn = undefined
      haveBoundary = true
      continue
    }
    if (message.type === "location-switched" && message.location) {
      directory = message.location.directory
      cwd = directory
      if (turn) turn.moved = true
    }
    if (message.type === "user" && haveBoundary && (!turn || (!modern && !live))) {
      if (turn) turn.closed = true
      turn = { userID: message.id, directory, snapshot: false, paths: new Set(), edits: new Map(), shell: false, closed: false, moved: false }
      turns.set(turn.userID, turn)
    }
    if (turn) byMessage.set(message.id, turn.userID)
    if (message.type !== "assistant") continue
    const event = liveSnapshots.get(message.id)
    const snapshot = message.snapshot
    if (turn && (snapshot || event)) {
      turn.snapshot = true
      for (const path of snapshot?.files ?? event?.files ?? []) turn.paths.add(path)
    }
    let nextCwd: string | undefined = cwd
    for (const part of message.content ?? []) {
      if (part.type !== "tool") continue
      const name = part.name.toLowerCase()
      if (name === "cd" && part.state.status === "completed") {
        const path = record(part.state.input)?.path
        if (path === null) nextCwd = directory
        else if (typeof path === "string") nextCwd = localPath(cwd ?? directory, path.trim())
      }
      if (!turn) continue
      if (name === "shell") turn.shell = true
      if (part.state.status !== "completed" || !["edit", "write", "patch"].includes(name)) continue
      const files = editFiles(part).flatMap((file) => {
        const base = cwd ?? directory
        if (!cwd && !pathRules(base).isAbsolute(file.path)) return []
        const path = localPath(base, file.path)
        return path ? [{ ...file, path }] : []
      })
      if (files.length) turn.edits.set(part.id, files)
    }
    cwd = nextCwd
  }
  return { turns, byMessage }
}

function attributedPaths(turn: WorkspaceTurn, root: string) {
  return new Set([...turn.edits.values()].flatMap((files) => files.flatMap(({ path }) => relativePath(root, path) ?? [])))
}

export function needsWorkspaceDiff(turn: WorkspaceTurn, root: string) {
  if (turn.shell && turn.edits.size) return true
  const attributed = attributedPaths(turn, root)
  return [...turn.paths].some((path) => !attributed.has(path))
}

type EditSummary = { count: number; added: number; removed: number; hasDiff: boolean; active: boolean }

export function supplementWorkspace(turn: WorkspaceTurn, result: WorkspaceResult, groups: readonly CardItem[][],
  pinned: (item: CardItem) => boolean, maxLines: number,
) {
  const diffByPath = new Map(result.files.map((file) => [file.file, file]))
  const attributed = attributedPaths(turn, result.root)
  const changed = [...diffByPath.values()].filter(({ file }) => !attributed.has(file)).map((file) => ({
    path: file.file, linkPath: pathRules(result.root).resolve(result.root, file.file), patch: file.patch,
    added: file.additions, removed: file.deletions,
  }))
  const last = groups.at(-1)
  const changedCard = last && changed.length ? changedActivity(turn.userID, changed, maxLines) : undefined
  if (changedCard) last?.push(changedCard)

  const owners = new Map<string, CardItem>()
  for (const items of groups) {
    for (const item of items) {
      if (pinned(item)) continue
      for (const file of turn.edits.get(item.callID) ?? []) owners.set(file.path, item)
    }
  }
  const summaries = new Map<CardItem, EditSummary>()
  for (const item of owners.values()) summaries.set(item, { count: 0, added: 0, removed: 0, hasDiff: false, active: false })
  for (const [absolute, item] of owners) {
    const path = relativePath(result.root, absolute)
    const net = path ? diffByPath.get(path) : undefined
    if (!net && path && turn.paths.has(path)) continue
    const original = turn.edits.get(item.callID)?.find((file) => file.path === absolute)
    const summary = summaries.get(item)!
    summary.count++
    summary.added += net?.additions ?? original?.added ?? 0
    summary.removed += net?.deletions ?? original?.removed ?? 0
    summary.hasDiff ||= Boolean(net || original?.added !== undefined || original?.removed !== undefined)
  }
  // Non-owning ordinary cards must not contribute their original totals to Level 0.
  for (const items of groups) {
    for (const item of items) {
      if (!pinned(item) && turn.edits.has(item.callID) && !summaries.has(item)) {
        summaries.set(item, { count: 0, added: 0, removed: 0, hasDiff: false, active: false })
      }
    }
  }
  if (changedCard) summaries.set(changedCard, { count: changed.length, ...changedCard.diffStats!, hasDiff: true, active: false })
  return summaries
}
