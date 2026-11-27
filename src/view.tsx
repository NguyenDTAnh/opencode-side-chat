import { createKeyed, usePlugin, type IconName, type Live, type MountedSession } from "@opencode/plugin/gui"
import type {
  PromptFileAttachment,
  SessionMessageAssistant,
  SessionMessageAssistantReasoning,
  SessionMessageAssistantTool,
  SessionMessageInfo,
} from "@opencode/client"
import {
  children,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
  type Accessor,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import type { DecisionCardsBridge } from "./bridge"
import { FormCard } from "./form"
import { questionsOf, type Answer } from "./forms"
import { createTranscript } from "./live"
import { chatOf, draftOf, QUOTE_EVENT, selectedText, type Model } from "./model"
import { QuestionDock } from "./question"
import {
  answeredQuestions,
  attachmentsOf,
  dismissedQuestion,
  ownMessages,
  shownOf,
  toolSummary,
  type PathReference,
  type Quote,
} from "./transcript"

const OUTPUT_LIMIT = 6000
// Scrolling within this many pixels of the top loads older messages.
const OLDER_AT = 400

function clip(text: string) {
  return text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n…` : text
}

const QUOTE_PREVIEW = 200

/** A quote as the main chat draws one: the app's `attachment-card` markup, so its styles apply. */
function QuoteCard(props: {
  readonly quote: Quote
  readonly active?: boolean
  readonly wide?: boolean
  readonly onClick?: () => void
}) {
  const ctx = usePlugin()
  const text = () => props.quote.text.slice(0, QUOTE_PREVIEW)
  return (
    <div
      data-component="attachment-card"
      data-surface="base"
      data-active={props.active ? "true" : undefined}
      data-clickable={props.onClick ? "true" : undefined}
      data-wide={props.wide ? "true" : undefined}
      title={props.quote.comment ? `${props.quote.comment}\n\n${text()}` : text()}
      onClick={() => props.onClick?.()}
    >
      <span data-slot="attachment-card-title">{props.quote.comment || text()}</span>
      <span data-slot="attachment-card-subtitle">
        <span data-slot="comment-card-quote">
          <span data-slot="attachment-card-icon">
            <ctx.ui.Icon name={(props.quote.source?.icon ?? "outline-quote") as "outline-quote"} size="small" />
          </span>
          <span data-slot="attachment-card-label" dir="auto">
            {props.quote.comment ? text() : (props.quote.source?.label ?? ctx.t("quote.label"))}
          </span>
        </span>
        <Show when={props.onClick}>
          <span data-slot="comment-card-action" data-commented={props.quote.comment ? "" : undefined}>
            <span data-slot="attachment-card-icon">
              <ctx.ui.Icon name="comment" size="small" />
            </span>
            <span data-slot="attachment-card-label">
              {props.quote.comment ? ctx.t("quote.editComment") : ctx.t("quote.addComment")}
            </span>
          </span>
        </Show>
      </span>
    </div>
  )
}

const GAP = 8
const EDITOR_WIDTH = 380

/**
 * The comment box of a composer quote, as the main chat draws it: the app's `line-comment-v2` editor, floating
 * above the card in a portal. A click outside closes it while the comment is unchanged.
 */
function QuoteEditor(props: {
  readonly anchor: HTMLElement
  readonly quote: Quote
  readonly onSubmit: (comment: string) => void
  readonly onClose: () => void
}) {
  const ctx = usePlugin()
  const [draft, setDraft] = createSignal(props.quote.comment ?? "")
  const [rect, setRect] = createSignal(props.anchor.getBoundingClientRect())
  const [viewport, setViewport] = createSignal(window.innerWidth)
  const [height, setHeight] = createSignal(0)
  let element: HTMLDivElement | undefined
  let field: HTMLTextAreaElement | undefined

  const measure = () => {
    setRect(props.anchor.getBoundingClientRect())
    setViewport(window.innerWidth)
  }
  const outside = (event: PointerEvent) => {
    const target = event.target
    if (target instanceof Node && (element?.contains(target) || props.anchor.contains(target))) return
    if (draft().trim() === (props.quote.comment ?? "").trim()) props.onClose()
  }

  onMount(() => {
    window.addEventListener("resize", measure)
    document.addEventListener("scroll", measure, { capture: true, passive: true })
    document.addEventListener("pointerdown", outside)
    const observer = new ResizeObserver(() => {
      if (element) setHeight(element.offsetHeight)
      measure()
    })
    if (element) observer.observe(element)
    observer.observe(props.anchor)
    requestAnimationFrame(() => field?.focus())
    onCleanup(() => {
      window.removeEventListener("resize", measure)
      document.removeEventListener("scroll", measure, { capture: true })
      document.removeEventListener("pointerdown", outside)
      observer.disconnect()
    })
  })

  const width = () => Math.min(EDITOR_WIDTH, viewport() - GAP * 2)
  const left = () => Math.min(Math.max(rect().left, GAP), viewport() - width() - GAP)
  const top = () => {
    const above = rect().top - height() - GAP
    return above >= GAP ? above : rect().bottom + GAP
  }
  const submit = () => props.onSubmit(draft().trim())

  return (
    <Portal>
      <div
        ref={element}
        class="sidechat-quote-editor"
        data-prevent-autofocus
        style={{
          top: `${top()}px`,
          left: `${left()}px`,
          width: `${width()}px`,
          // Transparent rather than hidden while unmeasured, so the comment field can take focus as it mounts.
          opacity: height() === 0 ? 0 : undefined,
        }}
      >
        <div data-component="line-comment-v2" data-variant="editor">
          <div data-slot="line-comment-v2-shell">
            <div data-slot="line-comment-v2-field">
              <textarea
                ref={field}
                data-slot="line-comment-v2-textarea"
                aria-label={ctx.t("quote.comment")}
                dir="auto"
                rows={4}
                placeholder={ctx.t("quote.commentPlaceholder")}
                value={draft()}
                onInput={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.isComposing || event.keyCode === 229) return
                  if (event.key === "Escape") {
                    event.preventDefault()
                    event.currentTarget.blur()
                    props.onClose()
                    return
                  }
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault()
                    submit()
                  }
                }}
              />
            </div>
            <div data-slot="line-comment-v2-footer">
              <div data-slot="line-comment-v2-footer-meta">
                <span class="sidechat-quote-editor-source" dir="auto">
                  <ctx.ui.Icon name={(props.quote.source?.icon ?? "outline-quote") as "outline-quote"} size="small" />
                  <span>{props.quote.text.slice(0, QUOTE_PREVIEW)}</span>
                </span>
              </div>
              <div data-slot="line-comment-v2-footer-actions">
                <ctx.ui.Button size="small" variant="ghost" onClick={() => props.onClose()}>
                  {ctx.t("quote.cancel")}
                </ctx.ui.Button>
                <ctx.ui.Button size="small" variant="contrast" onClick={submit}>
                  {ctx.t("quote.comment")}
                </ctx.ui.Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Portal>
  )
}

/** Floating "Quote" toolbar above selected text in the side chat, matching OpenCode Desktop's `timeline-quote`. */
function SelectionQuoteToolbar(props: {
  readonly container: () => HTMLElement | undefined
  readonly scroller: () => HTMLElement | undefined
  readonly onQuote: (text: string, comment: boolean) => void
}) {
  const ctx = usePlugin()
  const [picked, setPicked] = createSignal<{ text: string; top: number; bottom: number; centerX: number } | undefined>()
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  let dragging = false
  let toolbarEl: HTMLDivElement | undefined

  const read = () => {
    if (dragging) return
    const host = props.container()
    const scroll = props.scroller()
    if (!host || !scroll) {
      setPicked(undefined)
      return
    }
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setPicked(undefined)
      return
    }
    const text = sel.toString().trim()
    if (!text) {
      setPicked(undefined)
      return
    }
    const range = sel.getRangeAt(0)
    const anchor = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement
    const focus = sel.focusNode instanceof Element ? sel.focusNode : sel.focusNode?.parentElement
    if (!anchor || !focus || !host.contains(anchor) || !host.contains(focus)) {
      setPicked(undefined)
      return
    }
    if (anchor.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']")) {
      setPicked(undefined)
      return
    }
    const rect = range.getBoundingClientRect()
    const bounds = scroll.getBoundingClientRect()
    if ((!rect.width && !rect.height) || rect.bottom <= bounds.top || rect.top >= bounds.bottom) {
      setPicked(undefined)
      return
    }
    const top = Math.max(rect.top, bounds.top)
    const bottom = Math.min(rect.bottom, bounds.bottom)
    const left = Math.max(rect.left, bounds.left)
    const right = Math.min(rect.right, bounds.right)
    setPicked({ text, top, bottom, centerX: (left + right) / 2 })
  }

  onMount(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (toolbarEl?.contains(event.target as Node)) return
      dragging = true
      setPicked(undefined)
    }
    const onPointerUp = () => {
      if (!dragging) return
      dragging = false
      requestAnimationFrame(read)
    }
    const onSelectionChange = () => {
      if (!dragging) read()
    }
    const onScrollOrResize = () => {
      if (picked()) read()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPicked(undefined)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("pointerup", onPointerUp, true)
    document.addEventListener("selectionchange", onSelectionChange)
    document.addEventListener("scroll", onScrollOrResize, { capture: true, passive: true })
    window.addEventListener("resize", onScrollOrResize)
    document.addEventListener("keydown", onKeyDown)
    onCleanup(() => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("pointerup", onPointerUp, true)
      document.removeEventListener("selectionchange", onSelectionChange)
      document.removeEventListener("scroll", onScrollOrResize, { capture: true })
      window.removeEventListener("resize", onScrollOrResize)
      document.removeEventListener("keydown", onKeyDown)
    })
  })

  const position = () => {
    const current = picked()
    if (!current) return undefined
    const w = size().width
    const h = size().height
    const left = Math.min(Math.max(current.centerX - w / 2, GAP), window.innerWidth - w - GAP)
    const above = current.top - h - GAP
    const top = above >= GAP ? above : Math.min(current.bottom + GAP, window.innerHeight - h - GAP)
    return { top, left, text: current.text }
  }

  return (
    <Show when={position()}>
      {(pos) => (
        <Portal>
          <div
            ref={(el) => {
              toolbarEl = el
              const observer = new ResizeObserver(() => setSize({ width: el.offsetWidth, height: el.offsetHeight }))
              observer.observe(el)
              setSize({ width: el.offsetWidth, height: el.offsetHeight })
              onCleanup(() => {
                observer.disconnect()
                toolbarEl = undefined
              })
            }}
            data-component="timeline-quote"
            data-floating-overlay=""
            data-prevent-autofocus=""
            role="toolbar"
            aria-label={ctx.t("quote.label")}
            class="sidechat-quote-toolbar"
            style={{
              top: `${pos().top}px`,
              left: `${pos().left}px`,
              visibility: size().height === 0 ? "hidden" : undefined,
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <ctx.ui.Button
              size="small"
              variant="ghost"
              icon="outline-quote"
              onClick={(event) => {
                const text = pos().text
                window.getSelection()?.removeAllRanges()
                setPicked(undefined)
                props.onQuote(text, !event.altKey)
              }}
            >
              {ctx.t("quote.label")}
            </ctx.ui.Button>
          </div>
        </Portal>
      )}
    </Show>
  )
}

function typeLabelOf(item: { name: string; mime: string }, folderLabel: string, fileLabel: string): string {
  if (item.mime === "application/x-directory") return folderLabel
  const dot = item.name.lastIndexOf(".")
  if (dot > 0 && dot < item.name.length - 1) return item.name.slice(dot + 1).toUpperCase()
  return fileLabel
}

/** A file or folder card drawn with the main chat's `attachment-card` markup. */
function PathCard(props: { readonly item: PathReference }) {
  const ctx = usePlugin()
  const isFolder = () => props.item.mime === "application/x-directory"
  return (
    <div data-component="attachment-card" data-surface="base" title={props.item.path}>
      <span data-slot="attachment-card-title">{props.item.name}</span>
      <span data-slot="attachment-card-subtitle">
        <span data-slot="attachment-card-icon">
          <ctx.ui.Icon name={isFolder() ? "folder" : "file-document"} size="small" />
        </span>
        <span data-slot="attachment-card-label">
          {typeLabelOf(props.item, ctx.t("attachment.folder"), ctx.t("attachment.file"))}
        </span>
      </span>
    </div>
  )
}

/** Fullscreen preview modal for an attached image. */
function ImageLightbox(props: { readonly src: string; readonly alt: string; readonly onClose: () => void }) {
  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      props.onClose()
    }
    document.addEventListener("keydown", onKeyDown, true)
    onCleanup(() => document.removeEventListener("keydown", onKeyDown, true))
  })
  return (
    <Portal>
      <div class="sidechat-lightbox" role="dialog" aria-modal="true" aria-label={props.alt} onClick={() => props.onClose()}>
        <img src={props.src} alt={props.alt} onClick={(event) => event.stopPropagation()} />
      </div>
    </Portal>
  )
}

/** Attached images, files, and folders waiting in a composer. */
function AttachmentStrip(props: { readonly model: Model; readonly composer: string }) {
  const ctx = usePlugin()
  const [preview, setPreview] = createSignal<{ src: string; alt: string } | undefined>()
  const items = () => props.model.attachments(props.composer)
  return (
    <Show when={items().length > 0}>
      <div class="sidechat-quotes sidechat-attachments">
        <For each={items()}>
          {(item) => (
            <div class="sidechat-quote">
              <Show
                when={item.kind === "image" ? item : undefined}
                fallback={
                  <PathCard
                    item={{
                      name: item.name,
                      mime: item.mime,
                      path: item.path ?? item.name,
                    }}
                  />
                }
              >
                {(image) => (
                  <button
                    type="button"
                    class="sidechat-thumb"
                    title={image().path ?? image().name}
                    aria-label={ctx.t("attachment.preview")}
                    onClick={() => setPreview({ src: image().dataUrl, alt: image().name })}
                  >
                    <img src={image().dataUrl} alt={image().name} />
                  </button>
                )}
              </Show>
              <button
                type="button"
                class="sidechat-quote-remove"
                aria-label={ctx.t("attachment.remove")}
                onClick={() => props.model.removeAttachment(props.composer, item.key)}
              >
                <ctx.ui.Icon name="outline-xmark" size="small" />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={preview()}>
        {(current) => <ImageLightbox src={current().src} alt={current().alt} onClose={() => setPreview(undefined)} />}
      </Show>
    </Show>
  )
}

/** A composer's quote cards. Click one to comment on it; the × removes it. */
function QuoteCards(props: { readonly model: Model; readonly composer: string; readonly onDone?: () => void }) {
  const ctx = usePlugin()
  // A quote added with its editor open renders its card in the same update, so the anchors are reactive.
  const [anchors, setAnchors] = createStore<Record<string, HTMLElement | undefined>>({})
  const editing = () => props.model.quotes(props.composer).find((item) => item.key === props.model.editing(props.composer))
  const close = () => {
    props.model.editQuote(props.composer)
    props.onDone?.()
  }

  return (
    <Show when={props.model.quotes(props.composer).length > 0}>
      <div class="sidechat-quotes">
        <For each={props.model.quotes(props.composer)}>
          {(item) => (
            <div
              class="sidechat-quote"
              ref={(element) => {
                setAnchors(item.key, element)
                onCleanup(() => setAnchors(item.key, undefined))
              }}
            >
              <QuoteCard
                quote={item}
                active={props.model.editing(props.composer) === item.key}
                onClick={() =>
                  props.model.editQuote(
                    props.composer,
                    props.model.editing(props.composer) === item.key ? undefined : item.key,
                  )
                }
              />
              <button
                type="button"
                class="sidechat-quote-remove"
                aria-label={ctx.t("quote.remove")}
                onClick={() => props.model.removeQuote(props.composer, item.key)}
              >
                <ctx.ui.Icon name="outline-xmark" size="small" />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={editing()} keyed>
        {(current) => (
          <Show when={anchors[current.key]}>
            {(anchor) => (
              <QuoteEditor
                anchor={anchor()}
                quote={current}
                onSubmit={(comment) => {
                  props.model.commentQuote(props.composer, current.key, comment)
                  close()
                }}
                onClose={close}
              />
            )}
          </Show>
        )}
      </Show>
    </Show>
  )
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  if (total < 1) return ""
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

const TOOL_ICONS: Record<string, IconName> = {
  read: "file-document",
  edit: "edit",
  write: "edit",
  patch: "edit",
  shell: "terminal",
  glob: "magnifying-glass",
  grep: "magnifying-glass",
  list: "magnifying-glass",
  webfetch: "globe",
  websearch: "globe",
  subagent: "branch",
  todowrite: "checklist",
  question: "bubble-5",
}

function toolIcon(name: string): IconName {
  return TOOL_ICONS[name] ?? "code"
}

/** OpenCode Desktop's native 5x5 dot-matrix Soft Radar AI spinner (`[data-slot="spinner-dots"]`). */
function AiSpinner() {
  return <span data-component="spinner" data-slot="spinner-dots" class="sidechat-ai-spinner" aria-hidden="true" />
}

/** Uses OpenCode Desktop's exact `text-shimmer` DOM structure so the host stylesheet's sweep beam animates cleanly. */
function TextShimmer(props: { readonly text: string; readonly active: boolean }) {
  return (
    <span
      data-component="text-shimmer"
      data-active={props.active ? "true" : "false"}
      aria-label={props.text}
      style={{ "--text-shimmer-swap": "220ms", "--text-shimmer-index": "0" }}
    >
      <span data-slot="text-shimmer-char">
        <span data-slot="text-shimmer-char-base" aria-hidden="true">
          {props.text}
        </span>
        <span data-slot="text-shimmer-char-shimmer" data-run={props.active ? "true" : "false"} aria-hidden="true">
          {props.text}
          <span data-slot="text-shimmer-sweep">
            <span data-slot="text-shimmer-sweep-text">{props.text}</span>
          </span>
        </span>
      </span>
    </span>
  )
}

function CopyButton(props: { readonly text: string }) {
  const ctx = usePlugin()
  const [copied, setCopied] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (timer) clearTimeout(timer)
  })
  const copy = () => {
    if (!props.text) return
    void navigator.clipboard
      ?.writeText(props.text)
      .then(() => {
        setCopied(true)
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => undefined)
  }
  const label = () => (copied() ? ctx.t("message.copied") : ctx.t("message.copy"))
  return (
    <ctx.ui.Tooltip value={label()}>
      <ctx.ui.IconButton
        icon={copied() ? "check" : "outline-copy"}
        label={label()}
        size="small"
        onClick={copy}
      />
    </ctx.ui.Tooltip>
  )
}

// The app styles these data attributes in every theme, so a bubble here looks like one in the main chat.
function UserBubble(props: {
  readonly message: {
    text: string
    metadata?: Record<string, unknown>
    files?: readonly PromptFileAttachment[]
  }
  readonly pending?: boolean
  readonly runTop?: boolean
  readonly runBottom?: boolean
}) {
  const ctx = usePlugin()
  const [preview, setPreview] = createSignal<{ src: string; alt: string } | undefined>()
  const shown = () => shownOf(props.message)
  const references = () => attachmentsOf(props.message)
  const images = () =>
    (props.message.files ?? []).flatMap((file) => {
      if (!file.mime.startsWith("image/") || !file.data) return []
      const src = file.data.startsWith("data:") ? file.data : `data:${file.mime};base64,${file.data}`
      return [{ src, name: file.name ?? "image" }]
    })
  const hasAttachments = () => images().length > 0 || references().length > 0
  const copyText = () => shown().text.trim() || props.message.text.trim()
  return (
    <div
      class="sidechat-user sidechat-enter"
      data-component="user-message"
      data-pending={props.pending ? "" : undefined}
      data-run-bottom={props.runBottom ? "" : undefined}
      style={{
        "--user-run-top": props.runTop ? "1" : "0",
        "--user-run-bottom": props.runBottom ? "1" : "0",
      }}
    >
      <Show when={hasAttachments()}>
        <div data-slot="user-message-attachments">
          <For each={images()}>
            {(image) => (
              <div
                data-slot="user-message-attachment"
                data-type="image"
                data-clickable=""
                title={image.name}
                onClick={() => setPreview({ src: image.src, alt: image.name })}
              >
                <img data-slot="user-message-attachment-image" src={image.src} alt={image.name} />
              </div>
            )}
          </For>
          <For each={references()}>{(item) => <PathCard item={item} />}</For>
        </div>
      </Show>
      <Show
        when={shown().text.trim()}
        fallback={
          <>
            <Show when={shown().quotes.length > 0}>
              <div data-slot="user-message-comments">
                <For each={shown().quotes}>{(item) => <QuoteCard quote={item} wide />}</For>
              </div>
            </Show>
            <Show when={props.pending}>
              <div data-slot="user-message-copy-wrapper" class="sidechat-msg-actions">
                <span class="sidechat-pending-label">{ctx.t("message.pending")}</span>
              </div>
            </Show>
          </>
        }
      >
        <div data-slot="user-message-body">
          <div data-slot="user-message-text" dir="auto" data-comments={shown().quotes.length ? "true" : undefined}>
            {shown().text}
            <Show when={shown().quotes.length > 0}>
              <div data-slot="user-message-comments" data-bounded="true">
                <For each={shown().quotes}>{(item) => <QuoteCard quote={item} wide />}</For>
              </div>
            </Show>
          </div>
          <div data-slot="user-message-copy-wrapper" class="sidechat-msg-actions">
            <Show when={props.pending}>
              <span class="sidechat-pending-label">{ctx.t("message.pending")}</span>
            </Show>
            <Show when={copyText()}>
              <CopyButton text={copyText()} />
            </Show>
          </div>
        </div>
      </Show>
      <Show when={preview()}>
        {(current) => <ImageLightbox src={current().src} alt={current().alt} onClose={() => setPreview(undefined)} />}
      </Show>
    </div>
  )
}

function Row(props: {
  readonly icon: IconName
  readonly title: string
  readonly subtitle?: string
  readonly meta?: string
  readonly running?: boolean
  readonly failed?: boolean
  readonly reasoning?: boolean
  readonly livePreview?: boolean
  readonly detail?: () => string
  readonly markdown?: boolean
  /** Shown when the row is open, instead of `detail`. */
  readonly children?: JSX.Element
  readonly defaultOpen?: boolean
}) {
  const ctx = usePlugin()
  const [manualOpen, setManualOpen] = createSignal<boolean | undefined>(props.defaultOpen ? true : undefined)
  const open = () => {
    const manual = manualOpen()
    if (manual !== undefined) return manual
    return Boolean(props.livePreview && props.running)
  }
  const [mounted, setMounted] = createSignal(Boolean(props.defaultOpen || (props.livePreview && props.running)))
  const body = () => props.detail?.().trim() ?? ""
  const content = children(() => props.children)
  const openable = () => !!content() || !!body()

  let liveBox: HTMLDivElement | undefined

  createEffect(() => {
    if (open() && !mounted()) setMounted(true)
  })

  // Keep live streaming thoughts scrolled to the latest line.
  createEffect(() => {
    body()
    if (props.livePreview && props.running && open() && liveBox) {
      liveBox.scrollTop = liveBox.scrollHeight
    }
  })

  const toggle = () => {
    if (!openable()) return
    const next = !open()
    if (next && !mounted()) {
      setMounted(true)
      requestAnimationFrame(() => setManualOpen(true))
    } else {
      setManualOpen(next)
    }
  }

  return (
    <div
      class="sidechat-row tool-collapsible"
      data-component="collapsible"
      data-compact=""
      data-open={open() ? "" : undefined}
      data-running={props.running ? "" : undefined}
      data-failed={props.failed ? "" : undefined}
      data-reasoning={props.reasoning ? "" : undefined}
      data-live={props.livePreview && props.running ? "" : undefined}
    >
      <div data-slot="collapsible-trigger">
        <button
          type="button"
          data-component="tool-trigger"
          data-clickable={openable() ? "true" : "false"}
          aria-expanded={open()}
          disabled={!openable()}
          onClick={toggle}
        >
          <div data-slot="basic-tool-tool-trigger-content">
            <span data-slot="basic-tool-tool-indicator">
              <Show when={props.running} fallback={<ctx.ui.Icon name={props.icon} size="small" />}>
                <AiSpinner />
              </Show>
            </span>
            <div data-slot="basic-tool-tool-info">
              <div data-slot="basic-tool-tool-info-structured">
                <div data-slot="basic-tool-tool-info-main">
                  <span data-slot="basic-tool-tool-title">
                    <TextShimmer text={props.title} active={!!props.running} />
                  </span>
                  <Show when={props.subtitle}>
                    <span data-slot="basic-tool-tool-subtitle">{props.subtitle}</span>
                  </Show>
                  <Show when={props.meta}>
                    <span class="sidechat-row-meta">{props.meta}</span>
                  </Show>
                </div>
              </div>
            </div>
          </div>
          <Show when={openable()}>
            <span data-slot="collapsible-arrow" class="sidechat-row-arrow" aria-hidden="true">
              <ctx.ui.Icon name="outline-chevron-down" size="small" />
            </span>
          </Show>
        </button>
      </div>
      <Show when={mounted() && openable()}>
        <div
          class="sidechat-collapse"
          data-slot="collapsible-content"
          data-open={open() ? "" : undefined}
          data-expanded={open() ? "" : undefined}
          aria-hidden={!open()}
        >
          <div class="sidechat-collapse-inner">
            <Show
              when={content()}
              fallback={
                <Show
                  when={props.markdown}
                  fallback={
                    <div class="sidechat-rail" data-component="tool-output" data-scrollable="">
                      <pre class="sidechat-output">{clip(body())}</pre>
                    </div>
                  }
                >
                  <div
                    ref={liveBox}
                    class="sidechat-rail sidechat-reasoning"
                    data-component={props.reasoning ? "reasoning-part" : undefined}
                    data-streaming={props.livePreview && props.running ? "" : undefined}
                  >
                    <ctx.ui.Markdown text={body()} />
                  </div>
                </Show>
              }
            >
              {content()}
            </Show>
          </div>
        </div>
      </Show>
    </div>
  )
}

/**
 * A `question` tool call as the main timeline draws it. While it waits, the dock shows the form instead. Once answered
 * it lists each question with its answers; once dismissed it says so.
 */
function QuestionTool(props: { readonly part: SessionMessageAssistantTool }) {
  const ctx = usePlugin()
  const state = () => props.part.state
  const items = () => {
    const current = state()
    return answeredQuestions(current.input, "metadata" in current ? current.metadata : undefined)
  }
  const dismissed = () => {
    const current = state()
    return current.status === "error" && dismissedQuestion(current.error.message)
  }
  return (
    <Switch fallback={<Tool part={props.part} />}>
      <Match when={state().status === "streaming" || state().status === "running"}>{null}</Match>
      <Match when={dismissed()}>
        <div class="sidechat-question-dismissed">{ctx.t("questions.dismissed")}</div>
      </Match>
      <Match when={state().status === "completed"}>
        <Row
          icon="bubble-5"
          title={ctx.t("questions.title")}
          subtitle={items().length ? ctx.t("questions.answered", { count: items().length }) : undefined}
          defaultOpen
        >
          <div class="sidechat-rail sidechat-question-answers" data-component="question-answers">
            <For each={items()}>
              {(item) => (
                <div data-slot="question-answer-item">
                  <div data-slot="question-text">{item.question}</div>
                  <div data-slot="answer-text">{item.answer.join(", ") || ctx.t("questions.none")}</div>
                </div>
              )}
            </For>
          </div>
        </Row>
      </Match>
    </Switch>
  )
}

function Tool(props: { readonly part: SessionMessageAssistantTool }) {
  const summary = () => toolSummary(props.part.name, props.part.state.input)
  const failed = () => props.part.state.status === "error"
  const detail = () => {
    const state = props.part.state
    if (state.status === "error") return state.error.message
    if (state.status !== "completed") return typeof state.input === "string" ? state.input : JSON.stringify(state.input, null, 2)
    return state.content.map((item) => (item.type === "text" ? item.text : `[${item.name ?? item.mime}]`)).join("\n")
  }
  return (
    <Row
      icon={failed() ? "warning" : toolIcon(props.part.name)}
      title={summary().title}
      subtitle={summary().subtitle}
      running={props.part.state.status === "running" || props.part.state.status === "streaming"}
      failed={failed()}
      detail={detail}
    />
  )
}

function Reasoning(props: { readonly part: SessionMessageAssistantReasoning; readonly streaming: boolean }) {
  const ctx = usePlugin()
  const [now, setNow] = createSignal(Date.now())
  const [localStart, setLocalStart] = createSignal<number | undefined>(props.streaming ? Date.now() : undefined)
  const [localEnd, setLocalEnd] = createSignal<number | undefined>(undefined)

  createEffect(() => {
    if (props.streaming) {
      if (localStart() === undefined) setLocalStart(Date.now())
      setLocalEnd(undefined)
      setNow(Date.now())
      const timer = setInterval(() => setNow(Date.now()), 1000)
      onCleanup(() => clearInterval(timer))
    } else if (localStart() !== undefined && localEnd() === undefined) {
      setLocalEnd(Date.now())
    }
  })

  const elapsed = createMemo(() => {
    const start = props.part.time?.created ?? localStart()
    if (start === undefined) return ""
    const end = props.streaming ? now() : (props.part.time?.completed ?? localEnd())
    if (end === undefined) return ""
    return formatElapsed(end - start)
  })

  return (
    <Row
      icon="outline-brain"
      title={props.streaming ? ctx.t("thinking") : ctx.t("thought")}
      meta={elapsed() || undefined}
      running={props.streaming}
      reasoning
      livePreview
      detail={() => props.part.text}
      markdown
    />
  )
}

/** What a side chat opened from a Steer card can do with one of its answers. */
interface CardReply {
  /** Sends the answer to the card, and says so once Steer confirms it. */
  send(text: string): void
  /** Saves the answer into the card's draft, ready for a batch dispatch. */
  draft(text: string): void
}

function Assistant(props: {
  readonly message: SessionMessageAssistant
  readonly onToMain?: (text: string) => void
  readonly cardReply?: CardReply
}) {
  const ctx = usePlugin()
  const streaming = () => props.message.time.completed === undefined
  return (
    <div class="sidechat-assistant sidechat-enter" data-component="assistant-message">
      <For each={props.message.content}>
        {(part, i) => (
          <Switch>
            <Match when={part.type === "text" && part.text.trim() ? part : undefined}>
              {(text) => {
                const isLastStreaming = () => streaming() && i() === props.message.content.length - 1
                return (
                  <div class="sidechat-text-part" data-component="text-part" data-streaming={isLastStreaming() ? "" : undefined}>
                    <div data-slot="text-part-body">
                      <ctx.ui.Markdown text={text().text} />
                    </div>
                    <Show when={!isLastStreaming()}>
                      <div data-slot="text-part-copy-wrapper" class="sidechat-msg-actions">
                        <CopyButton text={text().text.trim()} />
                        <Show when={props.cardReply}>
                          {(reply) => (
                            <ctx.ui.Menu
                              trigger="button"
                              label={ctx.t("card.useAsReply")}
                              icon="arrow-left"
                              placement="bottom-start"
                              items={[
                                {
                                  label: ctx.t("card.sendToCard"),
                                  onSelect: () => reply().send(text().text.trim()),
                                },
                                {
                                  label: ctx.t("card.saveDraft"),
                                  onSelect: () => reply().draft(text().text.trim()),
                                },
                              ]}
                            />
                          )}
                        </Show>
                        <Show when={props.onToMain}>
                          {(sendToMain) => (
                            <ctx.ui.Tooltip value={ctx.t("message.toMain")}>
                              <ctx.ui.IconButton
                                icon="arrow-left"
                                label={ctx.t("message.toMain")}
                                size="small"
                                onClick={() => sendToMain()(text().text.trim())}
                              />
                            </ctx.ui.Tooltip>
                          )}
                        </Show>
                      </div>
                    </Show>
                  </div>
                )
              }}
            </Match>
            <Match when={part.type === "reasoning" && part.text.trim() ? part : undefined}>
              {(reasoning) => (
                <Reasoning
                  part={reasoning()}
                  streaming={streaming() && i() === props.message.content.length - 1}
                />
              )}
            </Match>
            <Match when={part.type === "tool" && part.name === "question" && part}>
              {(tool) => <QuestionTool part={tool()} />}
            </Match>
            <Match when={part.type === "tool" && part}>{(tool) => <Tool part={tool()} />}</Match>
          </Switch>
        )}
      </For>
      <Show when={props.message.error}>
        {(error) => (
          <div class="sidechat-error" role="alert">
            <ctx.ui.Icon name="warning" size="small" />
            <span>{error().message}</span>
          </div>
        )}
      </Show>
    </div>
  )
}

function Message(props: {
  readonly message: SessionMessageInfo
  readonly pending: boolean
  readonly runTop?: boolean
  readonly runBottom?: boolean
  readonly onToMain?: (text: string) => void
  readonly cardReply?: CardReply
}) {
  const ctx = usePlugin()
  return (
    <Switch>
      <Match when={props.message.type === "user" && props.message}>
        {(user) => (
          <UserBubble
            message={user()}
            pending={props.pending}
            runTop={props.runTop}
            runBottom={props.runBottom}
          />
        )}
      </Match>
      <Match when={props.message.type === "assistant" && props.message}>
        {(assistant) => <Assistant message={assistant()} onToMain={props.onToMain} cardReply={props.cardReply} />}
      </Match>
      <Match when={props.message.type === "shell" && props.message}>
        {(shell) => (
          <Row
            icon="terminal"
            title={ctx.t("shell")}
            subtitle={shell().command}
            running={shell().status === "running"}
            detail={() => shell().output?.output ?? ""}
          />
        )}
      </Match>
      <Match when={props.message.type === "compaction"}>
        <div class="sidechat-divider">{ctx.t("compacted")}</div>
      </Match>
    </Switch>
  )
}

export function ChatView(props: {
  readonly model: Model
  readonly session: MountedSession
  readonly tab: string
  readonly decisionCards?: Accessor<Live<DecisionCardsBridge>>
}) {
  const ctx = usePlugin()
  const model = props.model
  const sessionID = () => chatOf(props.tab) ?? ""
  const chat = () => model.find(props.session.id, sessionID())
  const data = () => props.session.server.data

  // Steer, once it is loaded: this side chat can then show its card and send answers back to it.
  const cards = () => {
    const live = props.decisionCards?.()
    return live?.status === "active" ? live.value : undefined
  }

  /** What this side chat's card offers for one of its answers, or undefined when it was not opened from a card. */
  const cardReply = (): CardReply | undefined => {
    const card = chat()?.card
    const bridge = cards()
    if (!card || !bridge) return undefined
    return {
      send(text) {
        void bridge.sendCardReply(props.session, card.cardID, text).then((sent) => {
          if (sent) ctx.toast.show({ title: ctx.t("card.replySent") })
        }, model.fail)
      },
      draft(text) {
        bridge.saveCardDraft(props.session, card.cardID, text)
        ctx.toast.show({ title: ctx.t("card.draftSaved") })
      },
    }
  }

  const transcript = createTranscript(props.session.server, sessionID(), () => chat()?.created)

  const messages = createMemo(() => {
    const current = chat()
    return current ? ownMessages(transcript.messages(), current.created) : []
  })
  // Questions the server has not handed to the model yet.
  const pending = createMemo(() => new Set(transcript.pending().map((item) => item.id)))
  const running = () => !!sessionID() && data().session.status(sessionID()) === "running"
  // Shows "Thinking" until the newest answer has something to show.
  const waiting = () => {
    if (!running()) return false
    const last = messages().at(-1)
    return !last || last.type !== "assistant" || last.content.length === 0
  }
  const permissions = () => (sessionID() && data().session.permission.list(sessionID())) || []
  const forms = () => (sessionID() && data().session.form.list(sessionID())) || []
  const asking = () => forms().some((form) => questionsOf(form))
  const tailActive = () => {
    const last = messages().at(-1)
    if (!last || last.type !== "assistant" || last.time.completed !== undefined) return false
    const part = last.content.at(-1)
    if (!part) return false
    if (part.type === "reasoning" && part.text.trim()) return true
    if (part.type === "tool" && (part.state.status === "running" || part.state.status === "streaming")) return true
    return false
  }
  const statusLabel = () => {
    if (permissions().length > 0) return ctx.t("status.approval")
    if (forms().length > 0) return ctx.t("status.answer")
    if (messages().some((item) => item.type === "shell" && item.status === "running")) return ctx.t("status.shell")
    if (!running()) return ""
    if (waiting()) return ctx.t("thinking")
    if (tailActive()) return ""
    return ctx.t("status.working")
  }

  createKeyed(sessionID, (id) => {
    // The side chat's own info tells `send` which model it is on.
    void Promise.all([
      data().session.sync(id),
      data().session.permission.sync(id),
      data().session.form.sync(id),
    ]).catch(() => undefined)
  })

  let root: HTMLDivElement | undefined
  let scroller: HTMLDivElement | undefined
  let content: HTMLDivElement | undefined
  let input: HTMLTextAreaElement | undefined
  // Follows new output only while the reader is at the bottom.
  const [pinned, setPinned] = createSignal(true)
  const [showJump, setShowJump] = createSignal(false)
  const syncScrollState = () => {
    if (!scroller) return
    const dist = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
    const nearBottom = dist < 24
    setPinned(nearBottom)
    setShowJump(!nearBottom && scroller.scrollHeight > scroller.clientHeight + 48)
  }
  const toBottom = () => {
    if (pinned() && scroller) scroller.scrollTop = scroller.scrollHeight
    else syncScrollState()
  }
  const jumpToLatest = () => {
    setPinned(true)
    setShowJump(false)
    scroller?.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" })
  }

  // Like the main chat, the side chat opens on its latest messages and loads older ones as you scroll up.
  const loadOlder = () => {
    let fromBottom: number | undefined
    void transcript
      .older(() => {
        if (scroller) fromBottom = scroller.scrollHeight - scroller.scrollTop
      })
      ?.then(() => {
        if (scroller && fromBottom !== undefined && !pinned()) scroller.scrollTop = scroller.scrollHeight - fromBottom
      })
  }
  // A page too short to scroll can't be scrolled up, so it loads the next one itself.
  createEffect(() => {
    transcript.messages().length
    if (transcript.hasOlder() && scroller && scroller.scrollHeight <= scroller.clientHeight) queueMicrotask(loadOlder)
  })

  const send = () => {
    setPinned(true)
    setShowJump(false)
    model.send(props.session, transcript, sessionID())
  }
  const sendable = () =>
    !!model.draft(sessionID()).trim() || model.quotes(sessionID()).length > 0 || model.attachments(sessionID()).length > 0

  const [dragging, setDragging] = createSignal(false)
  let dragDepth = 0
  const onDragEnter = (event: DragEvent) => {
    if (!event.dataTransfer?.types.length) return
    dragDepth += 1
    setDragging(true)
  }
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer?.types.length) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }
  const onDragLeave = () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) setDragging(false)
  }
  const onDrop = (event: DragEvent) => {
    dragDepth = 0
    setDragging(false)
    if (model.attachTransfer(props.session, sessionID(), event.dataTransfer, true)) {
      event.preventDefault()
      event.stopPropagation()
      focusEnd()
    }
  }
  const onPaste = (event: ClipboardEvent) => {
    if (model.attachTransfer(props.session, sessionID(), event.clipboardData, false)) {
      event.preventDefault()
    }
  }

  const focusEnd = () => {
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }

  // As in the main chat, a quote opens its comment box at once; Alt+click quotes without opening the comment box.
  const quoteHere = (text: string, comment = true) => model.addQuote(sessionID(), text, "side", comment)

  // A "Quote" on text selected in this side chat lands in this side chat's composer, not the main chat's.
  const onQuote = (event: Event) => {
    const text = (event as CustomEvent<{ text?: unknown }>).detail?.text
    if (typeof text !== "string" || !text.trim()) return
    event.preventDefault()
    window.getSelection()?.removeAllRanges()
    quoteHere(text)
  }

  onMount(() => {
    root?.addEventListener(QUOTE_EVENT, onQuote)
    onCleanup(() => root?.removeEventListener(QUOTE_EVENT, onQuote))
    if (content) {
      const observer = new ResizeObserver(toBottom)
      observer.observe(content)
      onCleanup(() => observer.disconnect())
    }
    toBottom()
    if (model.takeAutosend(sessionID())) send()
    else focusEnd()
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    send()
  }

  // Reads the selection inside this side chat's transcript, or explains why there is none.
  const selection = () => {
    const text = selectedText(".sidechat-log")
    if (!text) ctx.toast.show({ title: ctx.t("quote.select") })
    return text
  }

  const selectionToMain = () => {
    const text = selection()
    if (text) model.toMain(props.session, sessionID(), text)
  }

  return (
    <div
      class="sidechat"
      ref={root}
      data-dragging={dragging() ? "" : undefined}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <Show when={chat()?.card}>
        {(card) => (
          <div class="sidechat-card-banner">
            <ctx.ui.Tooltip value={ctx.t("card.openInSteer")}>
              <button
                type="button"
                class="sidechat-card-banner-open"
                onClick={() => cards()?.focusCard(props.session, card().cardID)}
              >
                <span class="sidechat-flag-dot" data-kind={card().kind} aria-hidden="true" />
                <span class="sidechat-card-banner-title">{card().title}</span>
              </button>
            </ctx.ui.Tooltip>
          </div>
        )}
      </Show>
      <div class="sidechat-stage">
        <div
          class="sidechat-scroll"
          ref={scroller}
          onScroll={(event) => {
            syncScrollState()
            if (event.currentTarget.scrollTop < OLDER_AT) loadOlder()
          }}
        >
          <div class="sidechat-log" ref={content} data-timeline="next">
            <Show when={chat()?.card}>
              {(card) => (
                <div class="sidechat-card-seed">
                  <div class="sidechat-card-seed-head">
                    <ctx.ui.Tooltip value={ctx.t(`card.kind.${card().kind}`)}>
                      <span
                        class="sidechat-flag-dot"
                        data-kind={card().kind}
                        role="img"
                        aria-label={ctx.t(`card.kind.${card().kind}`)}
                      />
                    </ctx.ui.Tooltip>
                    <Show when={card().sourceAgent}>
                      {(agent) => <span class="sidechat-card-seed-source">{agent()}</span>}
                    </Show>
                  </div>
                  <div class="sidechat-card-seed-title">{card().title}</div>
                  <Show when={card().context}>
                    {(context) => <div class="sidechat-card-seed-context">{context()}</div>}
                  </Show>
                </div>
              )}
            </Show>
            <Show when={messages().length === 0}>
              <Show
                when={chat()?.card}
                fallback={
                  <div class="sidechat-hint sidechat-empty">
                    <span class="sidechat-empty-icon" aria-hidden="true">
                      <ctx.ui.Icon name="speech-bubble" size="normal" />
                    </span>
                    <p>{ctx.t("empty.chat")}</p>
                  </div>
                }
              >
                <p class="sidechat-card-empty">{ctx.t("card.emptyHint")}</p>
              </Show>
            </Show>
            <For each={messages()}>
              {(message, index) => (
                <Message
                  message={message}
                  pending={pending().has(message.id)}
                  runTop={message.type === "user" && messages()[index() - 1]?.type === "user"}
                  runBottom={message.type === "user" && messages()[index() + 1]?.type === "user"}
                  onToMain={(text) => model.toMain(props.session, sessionID(), text)}
                  cardReply={cardReply()}
                />
              )}
            </For>
            <Show when={statusLabel()}>
              {(label) => (
                <div
                  class="sidechat-status sidechat-enter"
                  data-timeline="next"
                  data-component="timeline-status-lane"
                  role="status"
                >
                  <AiSpinner />
                  <span data-slot="timeline-status-label">
                    <TextShimmer text={label()} active />
                  </span>
                </div>
              )}
            </Show>
          </div>
        </div>
        <button
          type="button"
          class="sidechat-jump"
          data-visible={showJump() ? "true" : "false"}
          aria-label={ctx.t("scroll.latest")}
          tabIndex={showJump() ? 0 : -1}
          onClick={jumpToLatest}
        >
          <ctx.ui.Icon name="arrow-down-to-line" size="small" />
        </button>
        <SelectionQuoteToolbar
          container={() => content}
          scroller={() => scroller}
          onQuote={(text, comment) => quoteHere(text, comment)}
        />
      </div>

      <div class="sidechat-dock">
        <For each={permissions()}>
          {(request) => (
            <div class="sidechat-ask" role="group">
              <div class="sidechat-ask-title">{ctx.t("permission.title", { action: request.action })}</div>
              <div class="sidechat-ask-detail">{request.resources.join(", ")}</div>
              <div class="sidechat-ask-actions">
                <For each={["once", "always", "reject"] as const}>
                  {(decision) => (
                    <ctx.ui.Button
                      size="small"
                      variant={decision === "once" ? "contrast" : decision === "reject" ? "ghost-muted" : "neutral"}
                      onClick={() =>
                        void data()
                          .session.permission.reply({ sessionID: sessionID(), requestID: request.id, decision })
                          .catch(model.fail)
                      }
                    >
                      {ctx.t(`permission.${decision}`)}
                    </ctx.ui.Button>
                  )}
                </For>
              </div>
            </div>
          )}
        </For>
        <For each={forms()}>
          {(form) => {
            const reply = (answer: Answer) =>
              data().session.form.reply({ sessionID: sessionID(), formID: form.id, answer }).catch(model.fail)
            const cancel = () => data().session.form.cancel({ sessionID: sessionID(), formID: form.id }).catch(model.fail)
            return (
              <Show when={questionsOf(form)} fallback={<FormCard form={form} onReply={reply} onSkip={cancel} />}>
                {(questions) => <QuestionDock form={form} questions={questions()} onReply={reply} onDismiss={cancel} />}
              </Show>
            )
          }}
        </For>

        {/* A question takes the composer's place until it is answered or dismissed, as in the main chat. */}
        <div class="sidechat-composer" hidden={asking()} onPaste={onPaste}>
          <AttachmentStrip model={model} composer={sessionID()} />
          <QuoteCards model={model} composer={sessionID()} onDone={focusEnd} />
          <textarea
            ref={input}
            rows={1}
            value={model.draft(sessionID())}
            placeholder={ctx.t("composer.placeholder")}
            aria-label={ctx.t("composer.placeholder")}
            onInput={(event) => model.setDraft(sessionID(), event.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
          <div class="sidechat-composer-bar" onMouseDown={(event) => {
            // Keeps a transcript selection alive while a toolbar button takes the press.
            if (event.target instanceof Element && event.target.closest("button")) event.preventDefault()
          }}>
            <ctx.ui.Menu
              label={ctx.t("menu")}
              placement="top-start"
              items={[
                {
                  label: ctx.t("selection.main"),
                  icon: "outline-quote",
                  onSelect: selectionToMain,
                },
                {
                  label: ctx.t("answer.action"),
                  icon: "arrow-left",
                  onSelect: () => model.answerToMain(props.session, transcript, sessionID()),
                },
                {
                  label: ctx.t("list.show"),
                  icon: "bullet-list",
                  onSelect: () => model.showList(props.session),
                },
                { type: "separator" },
                {
                  label: ctx.t("delete.action"),
                  icon: "outline-trash",
                  onSelect: () => void model.remove(props.session, sessionID()),
                },
              ]}
            />
            <span class="sidechat-spacer" />
            <Show
              when={running() && !sendable()}
              fallback={
                <button
                  type="button"
                  data-component="icon-button-v2"
                  data-variant="submit"
                  data-size="large"
                  aria-label={ctx.t("composer.send")}
                  title={ctx.t("composer.send")}
                  disabled={!sendable()}
                  onClick={send}
                >
                  <ctx.ui.Icon name="arrow-up" size="normal" />
                </button>
              }
            >
              <button
                type="button"
                data-component="icon-button-v2"
                data-variant="submit"
                data-size="large"
                aria-label={ctx.t("composer.stop")}
                title={ctx.t("composer.stop")}
                onClick={() => model.stop(props.session, sessionID())}
              >
                <ctx.ui.Icon name="stop" size="normal" />
              </button>
            </Show>
          </div>
        </div>
      </div>
    </div>
  )
}

/** The "New side chat" tab. Nothing is forked until its first message goes out. */
export function DraftView(props: { readonly model: Model; readonly session: MountedSession }) {
  const ctx = usePlugin()
  const model = props.model
  const id = () => draftOf(props.session.id)
  const busy = () => model.starting(props.session)
  let input: HTMLTextAreaElement | undefined

  const sendable = () =>
    !!model.draft(id()).trim() || model.quotes(id()).length > 0 || model.attachments(id()).length > 0
  const send = () => {
    if (sendable() && !busy()) void model.fork(props.session)
  }
  const focusEnd = () => {
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }
  const [dragging, setDragging] = createSignal(false)
  let dragDepth = 0
  const onDragEnter = (event: DragEvent) => {
    if (!event.dataTransfer?.types.length) return
    dragDepth += 1
    setDragging(true)
  }
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer?.types.length) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }
  const onDragLeave = () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (dragDepth === 0) setDragging(false)
  }
  const onDrop = (event: DragEvent) => {
    dragDepth = 0
    setDragging(false)
    if (model.attachTransfer(props.session, id(), event.dataTransfer, true)) {
      event.preventDefault()
      event.stopPropagation()
      focusEnd()
    }
  }
  const onPaste = (event: ClipboardEvent) => {
    if (model.attachTransfer(props.session, id(), event.clipboardData, false)) {
      event.preventDefault()
    }
  }

  onMount(focusEnd)

  return (
    <div
      class="sidechat sidechat-draft"
      data-dragging={dragging() ? "" : undefined}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div class="sidechat-stage">
        <div class="sidechat-scroll">
          <div class="sidechat-log">
            <div class="sidechat-hint sidechat-empty">
              <span class="sidechat-empty-icon" aria-hidden="true">
                <ctx.ui.Icon name="speech-bubble" size="normal" />
              </span>
              <p>{ctx.t("empty.chat")}</p>
            </div>
          </div>
        </div>
      </div>
      <div class="sidechat-dock">
        <div class="sidechat-composer" onPaste={onPaste}>
          <AttachmentStrip model={model} composer={id()} />
          <QuoteCards model={model} composer={id()} onDone={focusEnd} />
          <textarea
            ref={input}
            rows={1}
            value={model.draft(id())}
            placeholder={ctx.t("composer.placeholder")}
            aria-label={ctx.t("composer.placeholder")}
            onInput={(event) => model.setDraft(id(), event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return
              event.preventDefault()
              send()
            }}
          />
          <div class="sidechat-composer-bar">
            <span class="sidechat-spacer" />
            <Show
              when={!busy()}
              fallback={<AiSpinner />}
            >
              <button
                type="button"
                data-component="icon-button-v2"
                data-variant="submit"
                data-size="large"
                aria-label={ctx.t("composer.send")}
                title={ctx.t("composer.send")}
                disabled={!sendable()}
                onClick={send}
              >
                <ctx.ui.Icon name="arrow-up" size="normal" />
              </button>
            </Show>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ListView(props: { readonly model: Model; readonly session: MountedSession }) {
  const ctx = usePlugin()
  const model = props.model
  const chats = () => [...(model.list(props.session.id) ?? [])].reverse()
  const data = () => props.session.server.data
  const when = (time: number) => {
    const minutes = Math.round((time - Date.now()) / 60000)
    const format = new Intl.RelativeTimeFormat(ctx.locale.locale(), { numeric: "auto" })
    if (Math.abs(minutes) < 60) return format.format(minutes, "minute")
    const hours = Math.round(minutes / 60)
    if (Math.abs(hours) < 24) return format.format(hours, "hour")
    return format.format(Math.round(hours / 24), "day")
  }

  return (
    <div class="sidechat-list">
      <div class="sidechat-list-head">
        <ctx.ui.Button size="small" icon="plus" onClick={() => void model.start(props.session)}>
          {ctx.t("command.new")}
        </ctx.ui.Button>
      </div>
      <Show
        when={model.list(props.session.id)}
        fallback={
          <div class="sidechat-hint">
            <ctx.ui.Loader size="small" />
          </div>
        }
      >
        <Show when={chats().length > 0} fallback={<p class="sidechat-hint">{ctx.t("list.empty")}</p>}>
          <ul>
            <For each={chats()}>
              {(chat) => (
                <li class="sidechat-item">
                  <button type="button" class="sidechat-item-main" onClick={() => model.open(props.session, chat.sessionID)}>
                    <ctx.ui.Icon name="speech-bubble" size="small" />
                    <span class="sidechat-item-title">{model.title(props.session.id, chat.sessionID)}</span>
                    <span class="sidechat-item-meta">
                      <Show
                        when={data().session.status(chat.sessionID) === "running"}
                        fallback={when(chat.created)}
                      >
                        <span class="sidechat-item-running">
                          <AiSpinner />
                          <span>{ctx.t("running")}</span>
                        </span>
                      </Show>
                    </span>
                  </button>
                  <ctx.ui.IconButton
                    icon="outline-trash"
                    label={ctx.t("delete.action")}
                    size="small"
                    class="sidechat-item-remove"
                    onClick={() => void model.remove(props.session, chat.sessionID)}
                  />
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </div>
  )
}
