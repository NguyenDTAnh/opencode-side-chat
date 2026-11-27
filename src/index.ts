import { readFile, stat } from "node:fs/promises"
import { basename, extname } from "node:path"
import { Plugin } from "@opencode/plugin"
import { createRegistry } from "./registry"
import { SideChat, cleanCard, type CardLink, type InspectedPath, type State } from "./rpc"
import { ownMessages, PRIMER, primer, toMarkdown, UNUSED_AFTER, unused } from "./transcript"

const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024
const IMAGE_MIMES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
}

/** The card as session metadata, which only takes JSON: an optional field it lacks is left out, never set to undefined. */
function cardMetadata(card: CardLink): Record<string, string> {
  const link: Record<string, string> = { cardID: card.cardID, kind: card.kind, title: card.title }
  if (card.context) link.context = card.context
  if (card.sourceAgent) link.sourceAgent = card.sourceAgent
  return link
}

async function inspectPath(target: string): Promise<InspectedPath | undefined> {
  const info = await stat(target).catch(() => undefined)
  if (!info) return undefined
  const name = basename(target) || target
  if (info.isDirectory()) {
    return { path: target, name, kind: "folder", mime: "application/x-directory" }
  }
  const mime = IMAGE_MIMES[extname(target).toLowerCase()]
  if (mime && info.isFile() && info.size > 0 && info.size <= MAX_INLINE_IMAGE_BYTES) {
    const bytes = await readFile(target).catch(() => undefined)
    if (bytes) {
      return { path: target, name, kind: "image", mime, dataUrl: `data:${mime};base64,${bytes.toString("base64")}` }
    }
  }
  return { path: target, name, kind: "file", mime: mime ?? "application/octet-stream" }
}

export default Plugin.define({
  id: "sidechat",
  async setup(ctx) {
    const registry = createRegistry(ctx.storage)
    let emit: (state: State) => void = () => {}

    const state = async (parentID: string, chats?: State["chats"]): Promise<State> => ({
      parentID,
      chats: chats ?? (await registry.list(parentID)),
    })

    const publish = (next: State) => {
      emit(next)
      return next
    }

    // Deletes side chats nobody asked anything in, then answers with what is left.
    async function prune(parentID: string): Promise<State> {
      let chats = await registry.list(parentID)
      const now = Date.now()
      for (const chat of chats) {
        if (chat.title || now - chat.created < UNUSED_AFTER) continue
        const messages = await ctx.session.context({ sessionID: chat.sessionID }).catch(() => undefined)
        if (messages && !unused(chat, messages, now)) continue
        await ctx.session.remove({ sessionID: chat.sessionID }).catch(() => undefined)
        chats = await registry.remove(parentID, chat.sessionID)
      }
      return state(parentID, chats)
    }

    const rpc = await ctx.rpc.register(SideChat, {
      list: async (input) => prune((input as { parentID: string }).parentID),

      link: async (input) => {
        const {
          parentID,
          sessionID,
          card: raw,
          cardSeedText,
        } = input as { parentID: string; sessionID: string; card?: unknown; cardSeedText?: unknown }
        const info = await ctx.session.get({ sessionID })
        if (info.fork?.sessionID !== parentID) throw new Error(`${sessionID} is not a fork of ${parentID}`)
        const card = cleanCard(raw)
        const seed = typeof cardSeedText === "string" ? cardSeedText.trim() : ""
        // The plugin API's update ignores `archived`, so the GUI archives the fork over HTTP.
        await ctx.session.update({
          sessionID,
          metadata: {
            ...info.metadata,
            sidechat: card ? { parentID, card: cardMetadata(card) } : { parentID },
          },
        })
        // A synthetic message after the inherited history keeps the parent's prompt cache usable.
        await ctx.session.synthetic({
          sessionID,
          text: seed ? `${primer}\n\n${seed}` : primer,
          description: "Side chat",
          metadata: { [PRIMER]: true },
          resume: false,
        })
        // A side chat opened from a card is named after it, so its tab is readable and it is never pruned as unused.
        const title = card?.title.slice(0, 80) ?? ""
        if (title) {
          await ctx.session.update({ sessionID, title: `Side chat: ${title}` }).catch(() => undefined)
        }
        const chats = await registry.add(parentID, {
          sessionID,
          title,
          created: info.time.created,
          ...(card ? { card } : {}),
        })
        return publish(await state(parentID, chats))
      },

      rename: async (input) => {
        const { parentID, sessionID, title } = input as { parentID: string; sessionID: string; title: string }
        const chats = await registry.rename(parentID, sessionID, title)
        if (title) await ctx.session.update({ sessionID, title: `Side chat: ${title}` }).catch(() => undefined)
        return publish(await state(parentID, chats))
      },

      remove: async (input) => {
        const { parentID, sessionID } = input as { parentID: string; sessionID: string }
        await ctx.session.remove({ sessionID }).catch(() => undefined)
        return publish(await state(parentID, await registry.remove(parentID, sessionID)))
      },

      inspect: async (input) => {
        const { paths } = input as { paths: string[] }
        const found = await Promise.all(paths.slice(0, 24).map(inspectPath))
        return { items: found.filter((item): item is InspectedPath => !!item) }
      },
    })
    emit = (next) => void rpc.events.emit("updated", { ...next, chats: [...next.chats] }).catch(() => undefined)

    // Called from inside a side chat, the tools answer for its parent chat.
    async function owner(sessionID: string) {
      return (await registry.parentOf(sessionID)) ?? sessionID
    }

    function label(index: number, title: string) {
      return title || `Side chat ${index + 1}`
    }

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "sidechat",
        description:
          "Side chats: follow-up conversations the user branched off this chat in the OpenCode Desktop side panel. " +
          'When the user refers to "the side chat" or what they found there, list and read them.',
      })
      editor.add({
        name: "list",
        description: "List this chat's side chats: their number, title and when each started.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { namespace: "sidechat", codemode: true },
        async execute(_input, context) {
          const chats = await registry.list(await owner(context.sessionID))
          if (chats.length === 0) return { content: "This chat has no side chats." }
          const rows = chats.map(
            (chat, i) => `${i + 1}. ${label(i, chat.title)} (started ${new Date(chat.created).toISOString()})`,
          )
          return { content: `Side chats of this chat:\n${rows.join("\n")}` }
        },
      })
      editor.add({
        name: "read",
        description:
          "Read one side chat's own conversation, without the history it inherited from this chat. Pass its `number` " +
          "from sidechat.list; omit it for the latest side chat.",
        input: {
          type: "object",
          properties: { number: { type: "integer", minimum: 1 } },
          additionalProperties: false,
        },
        options: { namespace: "sidechat", codemode: true },
        async execute(input, context) {
          const { number } = input as { number?: number }
          const chats = await registry.list(await owner(context.sessionID))
          const index = number === undefined ? chats.length - 1 : number - 1
          const chat = chats[index]
          if (!chat) return { content: chats.length ? `No side chat ${number}. There are ${chats.length}.` : "This chat has no side chats." }
          const messages = ownMessages(await ctx.session.context({ sessionID: chat.sessionID }), chat.created)
          const body = toMarkdown(messages) || "(nothing asked yet)"
          return { content: `# ${label(index, chat.title)}\n\n${body}` }
        },
      })
    })

    return async () => {
      await rpc.dispose()
    }
  },
})
