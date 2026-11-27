import { usePlugin, type SessionRef } from "@opencode/plugin/gui"
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { MAIN_SELECTION_IGNORE, type Model } from "./model"

const VIEWPORT_GAP = 8
const SELECTION_HIT_PAD = 12

type MenuState = {
  readonly x: number
  readonly y: number
  readonly text: string
  readonly session: SessionRef
}

function elementOf(node: Node | EventTarget | null): Element | null {
  if (node instanceof Element) return node
  return node instanceof Node ? node.parentElement : null
}

function withinRect(rect: DOMRect, x: number, y: number, pad: number): boolean {
  return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad
}

/**
 * Right-click context menu for text selected in the main conversation.
 * Lets the user open a new side chat draft seeded with the selection, or copy it.
 * Shift+Right-click bypasses this menu so the native Electron context menu stays accessible.
 */
export function MainSelectionContextMenu(props: { readonly model: Model }) {
  const ctx = usePlugin()
  const [menu, setMenu] = createSignal<MenuState | undefined>()
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  let menuEl: HTMLDivElement | undefined

  const close = () => setMenu(undefined)

  onMount(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.shiftKey || event.defaultPrevented) return

      const session = ctx.sessions.current()
      if (!session || !session.id || session.pending) return

      const target = elementOf(event.target)
      if (!target || target.closest(MAIN_SELECTION_IGNORE)) return

      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return

      const text = selection.toString().trim()
      if (!text) return

      const anchor = elementOf(selection.anchorNode)
      const focus = elementOf(selection.focusNode)
      if (!anchor || !focus || anchor.closest(MAIN_SELECTION_IGNORE) || focus.closest(MAIN_SELECTION_IGNORE)) return

      const range = selection.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      if ((!rect.width && !rect.height) || !withinRect(rect, event.clientX, event.clientY, SELECTION_HIT_PAD)) return

      event.preventDefault()
      event.stopPropagation()
      setMenu({ x: event.clientX, y: event.clientY, text, session })
    }

    const onPointerDown = (event: PointerEvent) => {
      if (!menu()) return
      if (menuEl?.contains(event.target as Node)) return
      close()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (!menu()) return
      if (event.key === "Escape") {
        event.preventDefault()
        close()
        return
      }
      if (event.key === "Tab") {
        close()
        return
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
      const items = menuEl ? Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')) : []
      if (items.length === 0) return
      event.preventDefault()
      const current = items.indexOf(document.activeElement as HTMLButtonElement)
      const delta = event.key === "ArrowDown" ? 1 : -1
      const next = current === -1 ? (delta > 0 ? 0 : items.length - 1) : (current + delta + items.length) % items.length
      items[next]?.focus()
    }

    const onDismiss = () => {
      if (menu()) close()
    }

    document.addEventListener("contextmenu", onContextMenu, true)
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown, true)
    document.addEventListener("scroll", onDismiss, { capture: true, passive: true })
    window.addEventListener("resize", onDismiss)
    window.addEventListener("blur", onDismiss)

    onCleanup(() => {
      document.removeEventListener("contextmenu", onContextMenu, true)
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown, true)
      document.removeEventListener("scroll", onDismiss, { capture: true })
      window.removeEventListener("resize", onDismiss)
      window.removeEventListener("blur", onDismiss)
    })
  })

  const position = () => {
    const current = menu()
    if (!current) return undefined
    const { width, height } = size()
    const left = Math.min(Math.max(current.x, VIEWPORT_GAP), Math.max(VIEWPORT_GAP, window.innerWidth - width - VIEWPORT_GAP))
    const top = Math.min(Math.max(current.y, VIEWPORT_GAP), Math.max(VIEWPORT_GAP, window.innerHeight - height - VIEWPORT_GAP))
    return { left, top, text: current.text, session: current.session }
  }

  const openSideChat = (session: SessionRef, text: string) => {
    close()
    window.getSelection()?.removeAllRanges()
    props.model.start(session, undefined, text)
  }

  const copySelection = (text: string) => {
    close()
    void ctx.system.copy(text).catch((error) => props.model.fail(error))
  }

  return (
    <Show when={position()}>
      {(pos) => (
        <Portal>
          <div
            ref={(el) => {
              menuEl = el
              const observer = new ResizeObserver(() => setSize({ width: el.offsetWidth, height: el.offsetHeight }))
              observer.observe(el)
              setSize({ width: el.offsetWidth, height: el.offsetHeight })
              onCleanup(() => {
                observer.disconnect()
                menuEl = undefined
                setSize({ width: 0, height: 0 })
              })
            }}
            class="sidechat-context-menu"
            data-floating-overlay=""
            data-prevent-autofocus=""
            role="menu"
            aria-label={ctx.t("context.label")}
            style={{
              left: `${pos().left}px`,
              top: `${pos().top}px`,
              visibility: size().height === 0 ? "hidden" : undefined,
            }}
            onMouseDown={(event) => event.preventDefault()}
            onContextMenu={(event) => event.preventDefault()}
          >
            <button
              type="button"
              class="sidechat-context-menu-item"
              role="menuitem"
              onClick={() => openSideChat(pos().session, pos().text)}
            >
              <ctx.ui.Icon name="speech-bubble" size="small" />
              <span class="sidechat-context-menu-label">{ctx.t("context.new")}</span>
              <span class="sidechat-context-menu-keys">
                <ctx.ui.Keybind keys={ctx.keybinds.keybind(`${ctx.id}.new`)} />
              </span>
            </button>
            <button
              type="button"
              class="sidechat-context-menu-item"
              role="menuitem"
              onClick={() => copySelection(pos().text)}
            >
              <ctx.ui.Icon name="outline-copy" size="small" />
              <span class="sidechat-context-menu-label">{ctx.t("context.copy")}</span>
            </button>
          </div>
        </Portal>
      )}
    </Show>
  )
}
