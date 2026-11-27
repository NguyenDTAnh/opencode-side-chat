import { Rpc } from "@opencode/plugin/rpc"

const id = { type: "string", minLength: 1 } as const

const cardKind = { type: "string", enum: ["attention", "decision", "bug"] } as const

const cardLink = {
  type: "object",
  properties: {
    cardID: id,
    kind: cardKind,
    title: { type: "string", minLength: 1 },
    context: { type: "string" },
    sourceAgent: { type: "string" },
  },
  required: ["cardID", "kind", "title"],
  additionalProperties: false,
} as const

const chat = {
  type: "object",
  properties: { sessionID: id, title: { type: "string" }, created: { type: "number" }, card: cardLink },
  required: ["sessionID", "title", "created"],
  additionalProperties: false,
} as const

const state = {
  type: "object",
  properties: { parentID: id, chats: { type: "array", items: chat } },
  required: ["parentID", "chats"],
  additionalProperties: false,
} as const

function input<P extends Record<string, unknown>>(properties: P, optional: readonly (keyof P & string)[] = []) {
  const opt = new Set<string>(optional)
  return {
    type: "object",
    properties: { parentID: id, ...properties },
    required: ["parentID", ...Object.keys(properties).filter((k) => !opt.has(k))],
    additionalProperties: false,
  } as const
}

export type CardKind = "attention" | "decision" | "bug"

/** Optional link back to a Steer (decision-cards) item when this side chat was opened from a card. */
export interface CardLink {
  readonly cardID: string
  readonly kind: CardKind
  readonly title: string
  readonly context?: string
  readonly sourceAgent?: string
}

const CARD_KINDS: Record<CardKind, true> = { attention: true, decision: true, bug: true }

const isCardKind = (value: unknown): value is CardKind =>
  typeof value === "string" && Object.hasOwn(CARD_KINDS, value)

function cardText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined
}

/**
 * A card link with only the fields it actually holds: an optional field left out rather than set to `undefined`, since
 * RPC output and stored chat lists both pass the schema, which rejects an `undefined` value. Undefined for a value
 * without a usable ID, kind, or title.
 */
export function cleanCard(value: unknown): CardLink | undefined {
  if (!value || typeof value !== "object") return undefined
  const raw = value as Record<string, unknown>
  const cardID = cardText(raw.cardID)
  const title = cardText(raw.title)
  const kind = raw.kind
  if (!cardID || !title || !isCardKind(kind)) return undefined
  const context = cardText(raw.context)
  const sourceAgent = cardText(raw.sourceAgent)
  return { cardID, kind, title, ...(context ? { context } : {}), ...(sourceAgent ? { sourceAgent } : {}) }
}

/** One side chat: a fork of the parent chat. An empty `title` means the user has not asked anything yet. */
export interface Chat {
  readonly sessionID: string
  readonly title: string
  readonly created: number
  readonly card?: CardLink
}

/** Every side chat of one parent chat, oldest first. */
export interface State {
  readonly parentID: string
  readonly chats: readonly Chat[]
}

const inspected = {
  type: "object",
  properties: {
    path: { type: "string" },
    name: { type: "string" },
    kind: { type: "string", enum: ["image", "file", "folder"] },
    mime: { type: "string" },
    dataUrl: { type: "string" },
  },
  required: ["path", "name", "kind", "mime"],
  additionalProperties: false,
} as const

/** One local path inspected on the server so the GUI knows folders from files and can inline copied images. */
export interface InspectedPath {
  readonly path: string
  readonly name: string
  readonly kind: "image" | "file" | "folder"
  readonly mime: string
  readonly dataUrl?: string
}

export const SideChat = Rpc.define({
  id: "sidechat",
  methods: {
    list: { input: input({}), output: state },
    // Registers a fork of the parent as its side chat. The server checks the fork, hides it from Home and primes it.
    link: {
      input: input(
        {
          sessionID: id,
          card: cardLink,
          cardSeedText: { type: "string" },
        },
        ["card", "cardSeedText"],
      ),
      output: state,
    },
    rename: { input: input({ sessionID: id, title: { type: "string" } }), output: state },
    // Deletes the side chat's session.
    remove: { input: input({ sessionID: id }), output: state },
    // Resolves pasted/dropped local paths into folders, files, or inline image data URLs.
    inspect: {
      input: {
        type: "object",
        properties: { paths: { type: "array", items: { type: "string", minLength: 1 } } },
        required: ["paths"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { items: { type: "array", items: inspected } },
        required: ["items"],
        additionalProperties: false,
      },
    },
  },
  events: {
    updated: { schema: state },
  },
})
