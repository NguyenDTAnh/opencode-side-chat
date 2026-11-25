import { Rpc } from "@opencode/plugin/rpc"

const id = { type: "string", minLength: 1 } as const

const chat = {
  type: "object",
  properties: { sessionID: id, title: { type: "string" }, created: { type: "number" } },
  required: ["sessionID", "title", "created"],
  additionalProperties: false,
} as const

const state = {
  type: "object",
  properties: { parentID: id, chats: { type: "array", items: chat } },
  required: ["parentID", "chats"],
  additionalProperties: false,
} as const

function input<P extends Record<string, unknown>>(properties: P) {
  return {
    type: "object",
    properties: { parentID: id, ...properties },
    required: ["parentID", ...Object.keys(properties)],
    additionalProperties: false,
  } as const
}

/** One side chat: a fork of the parent chat. An empty `title` means the user has not asked anything yet. */
export interface Chat {
  readonly sessionID: string
  readonly title: string
  readonly created: number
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
    link: { input: input({ sessionID: id }), output: state },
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
