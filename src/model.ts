import { createKeyed, type Context, type SessionRef } from "@opencode/plugin/gui"
import { onCleanup } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { SideChatCardSeed } from "./bridge"
import type { Transcript } from "./live"
import { SideChat, cleanCard, type Chat, type InspectedPath, type State } from "./rpc"
import {
  lastAnswer,
  ownMessages,
  promptOf,
  titleFrom,
  type ComposerAttachment,
  type Quote,
} from "./transcript"

export const LIST = "list"
/** The "New side chat" tab: a composer with no fork behind it yet. */
export const DRAFT = "new"
/** The drafts key of a chat's "New side chat" composer. */
export const draftOf = (parentID: string) => `${DRAFT}:${parentID}`

/**
 * A cancelable DOM event a plugin's "Quote" action dispatches on the selected text, with `detail: { text }`. A side
 * chat cancels it and takes the quote into its own composer; otherwise the quote goes to the main chat.
 */
export const QUOTE_EVENT = "opencode:quote"
const CHAT = "chat-"

type ModelRef = { readonly id: string; readonly providerID: string; readonly variant?: string }

export const sameModel = (a: ModelRef, b: ModelRef | undefined) =>
  !!b && a.id === b.id && a.providerID === b.providerID && (a.variant ?? "") === (b.variant ?? "")

/** The panel tab id of a side chat, and back. */
export const tabOf = (sessionID: string) => `${CHAT}${sessionID}`
export const chatOf = (tab: string) => (tab.startsWith(CHAT) ? tab.slice(CHAT.length) : undefined)

// Selections inside fields, inside a side chat, or inside our own context menu are not main conversation text.
export const MAIN_SELECTION_IGNORE =
  "input, textarea, select, [contenteditable=''], [contenteditable='true'], .sidechat, .sidechat-context-menu"

/** The selected text outside fields, or "" when there is none worth using. */
export function selectedText(within?: string): string {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return ""
  const node = selection.anchorNode
  const element = node instanceof Element ? node : node?.parentElement
  if (within ? !element?.closest(within) : element?.closest(MAIN_SELECTION_IGNORE)) return ""
  return selection.toString().trim()
}

/** A quote waiting in a composer. `key` tells the cards apart; it never leaves the window. */
export type Attached = Quote & { readonly key: string }

/** An image, file, or folder waiting in a composer. `key` tells the items apart; it never leaves the window. */
export type AttachedFile = ComposerAttachment & { readonly key: string }

/** Where a quote was selected: this side chat, or the main chat. */
export type QuoteFrom = "side" | "main"

const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

function getPathForFile(file: File): string {
  try {
    const api = (window as { electron?: { getPathForFile?: (target: File) => string } }).electron
    const value = api?.getPathForFile?.(file)
    return typeof value === "string" ? value.trim() : ""
  } catch {
    return ""
  }
}

function fileNameOf(target: string): string {
  const clean = target.replace(/[\\/]+$/, "")
  return clean.split(/[\\/]/).filter(Boolean).at(-1) ?? target
}

function decodeFileUri(raw: string): string | undefined {
  const line = raw.trim()
  if (!line || line.startsWith("#")) return undefined
  if (line.startsWith("file://")) {
    try {
      const url = new URL(line)
      if (url.protocol !== "file:") return undefined
      let pathname = decodeURIComponent(url.pathname)
      if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1)
      return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname
    } catch {
      return undefined
    }
  }
  if (line.startsWith("file:/") || line.startsWith("file:")) {
    const rest = line.slice("file:".length)
    if (!rest) return undefined
    try {
      return decodeURIComponent(rest).replace(/\/+$/, "") || "/"
    } catch {
      return rest.replace(/\/+$/, "") || "/"
    }
  }
  return undefined
}

function parseFileUris(raw: string): string[] {
  if (!raw) return []
  const result: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed === "copy" || trimmed === "cut" || trimmed.startsWith("#")) continue
    const decoded = decodeFileUri(trimmed)
    if (decoded) result.push(decoded)
  }
  return result
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Invalid image data")))
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"))
    reader.readAsDataURL(file)
  })
}

function extractTransfer(dt: DataTransfer, isDrop: boolean) {
  const inlineFiles: Array<{ file: File; path?: string }> = []
  const localPaths: string[] = []
  const seenPaths = new Set<string>()
  const folderHints = new Set<string>()
  const probeFiles = new Map<string, File>()

  const addPath = (target: string, isFolder = false) => {
    if (!target) return
    if (isFolder) folderHints.add(target)
    if (seenPaths.has(target)) return
    seenPaths.add(target)
    localPaths.push(target)
  }

  const items = dt.items ? Array.from(dt.items) : []
  let sawFileItem = false
  for (const item of items) {
    if (item.kind !== "file") continue
    sawFileItem = true
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }).webkitGetAsEntry?.()
    const file = item.getAsFile()
    if (!file) continue
    const path = getPathForFile(file)
    if (entry?.isDirectory) {
      if (path) addPath(path, true)
      continue
    }
    if (IMAGE_MIMES.has(file.type) && file.size > 0 && file.size <= MAX_INLINE_IMAGE_BYTES) {
      inlineFiles.push({ file, path: path || undefined })
      if (path) seenPaths.add(path)
      continue
    }
    if (path) {
      addPath(path)
      probeFiles.set(path, file)
    }
  }

  if (!sawFileItem && dt.files?.length) {
    for (const file of Array.from(dt.files)) {
      const path = getPathForFile(file)
      if (IMAGE_MIMES.has(file.type) && file.size > 0 && file.size <= MAX_INLINE_IMAGE_BYTES) {
        inlineFiles.push({ file, path: path || undefined })
        if (path) seenPaths.add(path)
        continue
      }
      if (path) {
        addPath(path)
        probeFiles.set(path, file)
      }
    }
  }

  for (const target of parseFileUris(dt.getData("x-special/gnome-copied-files"))) addPath(target)
  for (const target of parseFileUris(dt.getData("text/uri-list"))) addPath(target)

  const plain = dt.getData("text/plain")
  if (plain) {
    const lines = plain
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (
      lines.length > 0 &&
      lines.every((line) => (isDrop ? line.startsWith("file:") : line.startsWith("file://")))
    ) {
      for (const line of lines) {
        const decoded = decodeFileUri(line)
        if (decoded) addPath(decoded)
      }
    }
  }

  return {
    inlineFiles,
    localPaths,
    folderHints,
    probeFiles,
    handled: inlineFiles.length > 0 || localPaths.length > 0,
  }
}

async function fallbackInspect(
  paths: readonly string[],
  folderHints: ReadonlySet<string>,
  probeFiles: ReadonlyMap<string, File>,
): Promise<InspectedPath[]> {
  return Promise.all(
    paths.map(async (target): Promise<InspectedPath> => {
      const name = fileNameOf(target)
      if (folderHints.has(target)) {
        return { path: target, name, kind: "folder", mime: "application/x-directory" }
      }
      const file = probeFiles.get(target)
      if (file && !file.type) {
        const readable = await file
          .slice(0, 1)
          .arrayBuffer()
          .then(() => true)
          .catch(() => false)
        if (!readable) return { path: target, name, kind: "folder", mime: "application/x-directory" }
      }
      const hasExt = /\.[a-z0-9]{1,10}$/i.test(name)
      if (!file && !hasExt) {
        return { path: target, name, kind: "folder", mime: "application/x-directory" }
      }
      return { path: target, name, kind: "file", mime: file?.type || "application/octet-stream" }
    }),
  )
}

/**
 * What a side chat opened from a Steer card learns about it in its hidden primer: the flag, title, context, decision
 * and options, so the model can answer questions about the card without the user repeating them.
 */
export function formatCardSeedText(card: SideChatCardSeed): string {
  const lines = [
    "This side chat was opened from a Steer card, so its answers can become the card's reply.",
    `Kind: ${card.kind}`,
    `Title: ${card.title}`,
  ]
  if (card.context) lines.push(`Context: ${card.context}`)
  if (card.decision) lines.push(`Decision: ${card.decision}`)
  if (card.options && card.options.length > 0) {
    lines.push("Options:", ...card.options.map((option, index) => `${index + 1}. ${option}`))
  }
  if (card.sourceAgent) lines.push(`Source agent: ${card.sourceAgent}`)
  return lines.join("\n")
}

/** Side chats by parent chat, the composer drafts, and every action on them. */
export function createModel(ctx: Context) {
  const [chats, setChats] = createStore<Record<string, readonly Chat[]>>({})
  const [drafts, setDrafts] = createStore<Record<string, string>>({})
  // Quotes per composer, keyed like `drafts`: a side chat's ID, or `draftOf(parentID)` for a new one.
  const [quotes, setQuotes] = createStore<Record<string, readonly Attached[]>>({})
  // Images, files, and folders per composer, keyed like `drafts`.
  const [attachments, setAttachments] = createStore<Record<string, readonly AttachedFile[]>>({})
  // The quote whose comment box is open, per composer.
  const [editing, setEditing] = createStore<Record<string, string | undefined>>({})
  const loading = new Set<string>()
  // Chats forking a side chat right now. A store, so the "New side chat" tab can show it.
  const [starting, setStarting] = createStore<Record<string, boolean>>({})
  // Side chats whose draft goes out as soon as their view opens: `/side <question>`.
  const autosend = new Set<string>()

  const rpc = (session: SessionRef) => session.server.client.rpc(SideChat)
  // RPC replies arrive untyped; the server's output schema guarantees a State.
  const put = (value: unknown) => {
    const state = value as State
    setChats(state.parentID, [...state.chats])
  }

  // Archived sessions stay off Home and the session search; the side panel is their only home. The server is the
  // source of truth, so each side chat is archived once per window, which also repairs chats linked before this.
  const archived = new Set<string>()
  function archive(session: SessionRef, chats: readonly Chat[]) {
    for (const chat of chats) {
      if (archived.has(chat.sessionID) || session.server.data.session.get(chat.sessionID)?.time.archived) continue
      archived.add(chat.sessionID)
      session.server.client.session.update({ sessionID: chat.sessionID, archived: true }).catch(() => {
        archived.delete(chat.sessionID)
      })
    }
  }

  function fail(error: unknown) {
    ctx.toast.show({
      title: ctx.t("error", { message: error instanceof Error ? error.message : String(error) }),
      variant: "error",
    })
  }

  // Follows changes other windows and the agent make. Side chats live on the desktop's own server.
  createKeyed(
    () => ctx.servers.get("sidecar")?.client,
    (client) => {
      const api = client.rpc(SideChat)
      for (const parentID of Object.keys(chats)) void api.list({ parentID }).then(put, () => undefined)
      onCleanup(api.events.on("updated", (event) => put(event.data as unknown as State)))
    },
  )

  /** Loads a chat's side chats once; `list` stays undefined until they arrive. */
  function load(session: SessionRef) {
    if (!session.id || session.pending || chats[session.id] || loading.has(session.id)) return
    loading.add(session.id)
    rpc(session)
      .list({ parentID: session.id })
      .then((value) => {
        put(value)
        archive(session, (value as State).chats)
      }, fail)
      .finally(() => loading.delete(session.id))
  }

  const list = (parentID: string): readonly Chat[] | undefined => chats[parentID]
  const find = (parentID: string, sessionID: string) => chats[parentID]?.find((chat) => chat.sessionID === sessionID)
  const number = (parentID: string, sessionID: string) =>
    (chats[parentID]?.findIndex((chat) => chat.sessionID === sessionID) ?? -1) + 1

  /** The side chat opened for one Steer card of this chat, if any. */
  const sessionForCard = (parentID: string, cardID: string) =>
    chats[parentID]?.find((chat) => chat.card?.cardID === cardID)?.sessionID

  /** How many questions and answers the side chat of one card holds, so the card can show progress. */
  function messageCountForCard(session: SessionRef, cardID: string): number {
    const chat = chats[session.id]?.find((item) => item.card?.cardID === cardID)
    if (!chat) return 0
    const list = session.server.data.session.message.list(chat.sessionID)
    return ownMessages(list, chat.created).filter(
      (message) => message.type === "user" || message.type === "assistant",
    ).length
  }

  function title(parentID: string, sessionID: string) {
    const chat = find(parentID, sessionID)
    return chat?.title || ctx.t("chat.untitled", { number: Math.max(1, number(parentID, sessionID)) })
  }

  const key = (tab: string) => `${ctx.id}:${tab}`

  function open(session: SessionRef, sessionID: string) {
    ctx.layout.open(key(tabOf(sessionID)), session, { tab: "select" })
  }

  function showList(session: SessionRef) {
    ctx.layout.open(key(LIST), session, { tab: "select" })
  }

  /** The main chat's model, which every side chat of it uses too. */
  const modelOf = (session: SessionRef) => session.server.data.session.get(session.id)?.model

  /** Moves a side chat onto the main chat's model when the two differ. Undefined when they already match. */
  function follow(session: SessionRef, sessionID: string): Promise<unknown> | undefined {
    const main = modelOf(session)
    const side = session.server.data.session.get(sessionID)?.model
    if (!main || sameModel(main, side)) return undefined
    // A failed switch must not lose the question; it then goes out on the side chat's current model.
    return session.server.client.session.switchModel({ sessionID, model: main }).catch(() => undefined)
  }

  /** Sends the composer's text, quotes, and attachments through the side chat's own transcript, so they show at once. */
  function send(session: SessionRef, transcript: Transcript, sessionID: string) {
    const text = drafts[sessionID] ?? ""
    const attached = quotes[sessionID] ?? []
    const files = attachments[sessionID] ?? []
    if (!text.trim() && attached.length === 0 && files.length === 0) return
    const prompt = promptOf(
      text,
      attached.map(({ key: _, ...quote }) => quote),
      files.map(({ key: _, ...item }) => item),
    )
    setDrafts(sessionID, "")
    setQuotes(sessionID, [])
    setAttachments(sessionID, [])
    setEditing(sessionID, undefined)
    transcript.prompt(prompt.text, prompt.metadata, prompt.files, follow(session, sessionID)).catch((error: unknown) => {
      setDrafts(sessionID, (current) => current || text)
      setQuotes(sessionID, (current = []) => (current.length ? current : attached))
      setAttachments(sessionID, (current = []) => (current.length ? current : files))
      fail(error)
    })
    if (!find(session.id, sessionID)?.title) {
      const seed = text.trim() || attached[0]?.text || files[0]?.name || ""
      void rpc(session)
        .rename({ parentID: session.id, sessionID, title: titleFrom(seed) })
        .then(put, () => undefined)
    }
  }

  function ready(session: SessionRef | undefined): session is SessionRef {
    if (!session) {
      ctx.toast.show({ title: ctx.t("noChat") })
      return false
    }
    if (!session.id || session.pending) return false
    if (session.server.data.session.message.list(session.id).length === 0) {
      ctx.toast.show({ title: ctx.t("empty.parent") })
      return false
    }
    return true
  }

  /**
   * Starts a side chat. With a question it forks right away and asks it. Without one it opens the "New side chat"
   * tab, seeded with `selection` (or the current main selection), which forks only when its first message goes out.
   */
  function start(session: SessionRef | undefined, question?: string, selection?: string) {
    if (question?.trim()) return void fork(session, question.trim())
    if (!ready(session)) return
    const text = (selection ?? selectedText()).trim()
    if (text) {
      const composer = draftOf(session.id)
      const current = quotes[composer] ?? []
      if (current.at(-1)?.text !== text) addQuote(composer, text, "main")
    }
    ctx.layout.open(key(DRAFT), session, { tab: "select" })
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".sidechat-draft textarea")?.focus())
  }

  /**
   * Forks the chat into a side chat whose first message goes out as soon as its tab opens: `question`, or else
   * whatever the "New side chat" tab holds, text and quotes.
   */
  async function fork(session: SessionRef | undefined, question?: string) {
    if (!ready(session) || starting[session.key]) return
    const data = session.server.data
    setStarting(session.key, true)
    const progress = ctx.toast.show({ title: ctx.t("starting"), variant: "loading", persistent: true })
    const client = session.server.client
    let forked: string | undefined
    try {
      const info = await client.session.fork({ sessionID: session.id })
      forked = info.id
      data.session.remember(info)
      const linked = await rpc(session).link({ parentID: session.id, sessionID: info.id })
      put(linked)
      archive(session, (linked as State).chats)
      if (question) setDrafts(info.id, question)
      else {
        // The message leaves the "New side chat" tab; the side chat's own tab takes its place.
        const from = draftOf(session.id)
        setDrafts(info.id, drafts[from] ?? "")
        setQuotes(info.id, quotes[from] ?? [])
        setAttachments(info.id, attachments[from] ?? [])
        setDrafts(from, "")
        setQuotes(from, [])
        setAttachments(from, [])
        setEditing(from, undefined)
        ctx.layout.close(key(DRAFT), session)
      }
      autosend.add(info.id)
      open(session, info.id)
    } catch (error) {
      if (forked && !find(session.id, forked)) void client.session.remove({ sessionID: forked }).catch(() => undefined)
      fail(error)
    } finally {
      setStarting(session.key, false)
      progress.dismiss()
    }
  }

  /**
   * Opens the side chat linked to a Steer card, forking one seeded with the card's context when there is none. The user
   * lands in a clean side chat and asks their own question; nothing is sent to the card on its own.
   */
  async function openForCard(session: SessionRef, card: SideChatCardSeed): Promise<string | undefined> {
    if (!session.id || session.pending) return undefined
    if (!chats[session.id]) {
      const listed = await rpc(session)
        .list({ parentID: session.id })
        .catch((error: unknown) => {
          fail(error)
          return undefined
        })
      if (!listed) return undefined
      put(listed)
      archive(session, (listed as State).chats)
    }

    const clean = cleanCard(card)
    const existing = clean && chats[session.id]?.find((chat) => chat.card?.cardID === clean.cardID)
    if (existing) {
      open(session, existing.sessionID)
      return existing.sessionID
    }
    if (!clean || !ready(session) || starting[session.key]) return undefined

    const data = session.server.data
    const client = session.server.client
    setStarting(session.key, true)
    const progress = ctx.toast.show({ title: ctx.t("starting"), variant: "loading", persistent: true })
    let forked: string | undefined
    try {
      const info = await client.session.fork({ sessionID: session.id })
      forked = info.id
      data.session.remember(info)
      const linked = await rpc(session).link({
        parentID: session.id,
        sessionID: info.id,
        card: clean,
        cardSeedText: formatCardSeedText(card),
      })
      put(linked)
      archive(session, (linked as State).chats)
      open(session, info.id)
      requestAnimationFrame(() =>
        document.querySelector<HTMLTextAreaElement>(".sidechat-composer textarea")?.focus(),
      )
      return info.id
    } catch (error) {
      if (forked && !find(session.id, forked)) void client.session.remove({ sessionID: forked }).catch(() => undefined)
      fail(error)
      return undefined
    } finally {
      setStarting(session.key, false)
      progress.dismiss()
    }
  }

  async function remove(session: SessionRef, sessionID: string) {
    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("delete.title", { title: title(session.id, sessionID) }),
      description: ctx.t("delete.description"),
      confirm: ctx.t("delete.confirm"),
      danger: true,
    })
    if (!confirmed) return
    ctx.layout.close(key(tabOf(sessionID)), session)
    setDrafts(
      produce((draft) => {
        delete draft[sessionID]
      }),
    )
    setQuotes(
      produce((all) => {
        delete all[sessionID]
      }),
    )
    setAttachments(
      produce((all) => {
        delete all[sessionID]
      }),
    )
    setEditing(sessionID, undefined)
    await rpc(session).remove({ parentID: session.id, sessionID }).then(put, fail)
  }

  /** Attaches text to the main chat's next prompt as a quote and opens its comment box. */
  function toMain(session: SessionRef, sessionID: string, text: string) {
    const composer = ctx.screen.current()?.composer
    const value = text.trim()
    if (!value) return
    if (!composer?.quotable()) {
      ctx.toast.show({ title: ctx.t("quote.unavailable") })
      return
    }
    const commentID = crypto.randomUUID()
    composer.attach({
      type: "quote",
      commentID,
      text: value,
      source: { label: title(session.id, sessionID), icon: "speech-bubble", subject: "a side chat of this conversation" },
    })
    composer.focus(commentID)
  }

  /** Adds a quote card to a composer. With `comment`, its comment box opens at once, as the main chat's Quote does. */
  function addQuote(composer: string, text: string, from: QuoteFrom, comment = false) {
    const value = text.trim()
    if (!value) return
    const source =
      from === "side"
        ? { label: ctx.t("quote.side"), icon: "speech-bubble", subject: "earlier in this side chat" }
        : { label: ctx.t("quote.main"), icon: "speech-bubble", subject: "the main conversation" }
    const key = crypto.randomUUID()
    setQuotes(composer, (current = []) => [...current, { key, type: "quote", text: value, source }])
    if (comment) setEditing(composer, key)
  }

  function removeQuote(composer: string, key: string) {
    if (editing[composer] === key) setEditing(composer, undefined)
    setQuotes(composer, (current = []) => current.filter((item) => item.key !== key))
  }

  function commentQuote(composer: string, key: string, comment: string) {
    const value = comment.trim()
    setQuotes(composer, (current = []) =>
      current.map((item) => {
        if (item.key !== key) return item
        const { comment: _, ...rest } = item
        return value ? { ...rest, comment: value } : rest
      }),
    )
  }

  function appendAttachments(composer: string, next: readonly ComposerAttachment[]) {
    if (next.length === 0) return
    setAttachments(composer, (current = []) => {
      const existingPaths = new Set(current.map((item) => item.path).filter((value): value is string => !!value))
      const added: AttachedFile[] = []
      for (const item of next) {
        if (item.path && existingPaths.has(item.path)) continue
        if (item.path) existingPaths.add(item.path)
        added.push({ ...item, key: crypto.randomUUID() })
      }
      return added.length ? [...current, ...added] : current
    })
  }

  function removeAttachment(composer: string, key: string) {
    setAttachments(composer, (current = []) => current.filter((item) => item.key !== key))
  }

  /** Accepts pasted or dropped images, files, and folders into a composer. Returns true when it consumed the transfer. */
  function attachTransfer(session: SessionRef, composer: string, dt: DataTransfer | null, isDrop = false): boolean {
    if (!dt) return false
    const extracted = extractTransfer(dt, isDrop)
    if (!extracted.handled) return false

    void (async () => {
      const resolved: ComposerAttachment[] = []
      for (const { file, path } of extracted.inlineFiles) {
        const dataUrl = await readDataUrl(file).catch(() => undefined)
        if (!dataUrl) continue
        const fallbackName = `pasted-image-${Date.now()}.${file.type.split("/")[1]?.replace("jpeg", "jpg") || "png"}`
        resolved.push({
          kind: "image",
          name: file.name || (path ? fileNameOf(path) : fallbackName),
          mime: file.type,
          dataUrl,
          ...(path ? { path } : {}),
        })
      }

      if (extracted.localPaths.length > 0) {
        const inspected = await rpc(session)
          .inspect({ paths: extracted.localPaths })
          .then((result) => (result as { items: InspectedPath[] }).items)
          .catch(() => fallbackInspect(extracted.localPaths, extracted.folderHints, extracted.probeFiles))

        for (const item of inspected) {
          if (item.kind === "image" && item.dataUrl) {
            resolved.push({
              kind: "image",
              name: item.name,
              mime: item.mime,
              dataUrl: item.dataUrl,
              path: item.path,
            })
          } else {
            resolved.push({
              kind: item.kind === "folder" ? "folder" : "file",
              name: item.name,
              mime: item.mime,
              path: item.path,
            })
          }
        }
      }

      appendAttachments(composer, resolved)
    })().catch(fail)

    return true
  }

  function answerToMain(session: SessionRef, transcript: Transcript, sessionID: string) {
    const chat = find(session.id, sessionID)
    if (!chat) return
    const answer = lastAnswer(ownMessages(transcript.messages(), chat.created))
    if (!answer) {
      ctx.toast.show({ title: ctx.t("answer.none") })
      return
    }
    toMain(session, sessionID, answer)
  }

  return {
    load,
    list,
    find,
    title,
    key,
    open,
    showList,
    start,
    fork,
    openForCard,
    sessionForCard,
    messageCountForCard,
    starting: (session: SessionRef) => !!starting[session.key],
    send,
    remove,
    toMain,
    quotes: (composer: string) => quotes[composer] ?? [],
    addQuote,
    removeQuote,
    attachments: (composer: string) => attachments[composer] ?? [],
    removeAttachment,
    attachTransfer,
    /** The quote whose comment box is open in a composer. */
    editing: (composer: string) => editing[composer],
    /** Opens the comment box of one quote, or closes it with no key. */
    editQuote: (composer: string, key?: string) => setEditing(composer, key),
    commentQuote,
    answerToMain,
    fail,
    /** True once for a side chat started with a question: its view sends the draft on open. */
    takeAutosend: (sessionID: string) => autosend.delete(sessionID),
    draft: (sessionID: string) => drafts[sessionID] ?? "",
    setDraft: (sessionID: string, value: string) => setDrafts(sessionID, value),
    stop(session: SessionRef, sessionID: string) {
      void session.server.client.session.interrupt({ sessionID }).catch(() => undefined)
    },
  }
}

export type Model = ReturnType<typeof createModel>
