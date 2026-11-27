import { Contract, type MountedSession, type SessionRef } from "@opencode/plugin/gui"
import type { CardKind } from "./rpc"

export interface SideChatCardSeed {
  readonly cardID: string
  readonly kind: CardKind
  readonly title: string
  readonly context?: string
  readonly decision?: string
  readonly options?: readonly string[]
  readonly sourceAgent?: string
}

/** In-process contract provided by `opencode-side-chat` (`ctx.id === "sidechat"`). */
export interface SideChatBridge {
  /** Opens an existing side chat linked to this card, or starts a new forked one seeded with its context. */
  openForCard(session: SessionRef, card: SideChatCardSeed): Promise<string | undefined>
  /** Reactive count of user/assistant messages in the side chat linked to `cardID` (0 if none). */
  messageCountForCard(session: SessionRef, cardID: string): number
  /** Reactive sessionID of the side chat linked to `cardID`, if any. */
  sessionForCard(parentID: string, cardID: string): string | undefined
}

/** In-process contract provided by `opencode-decision-cards` (`ctx.id === "decision-cards"`). */
export interface DecisionCardsBridge {
  /** Opens the Steer panel and expands + focuses `cardID`. */
  focusCard(session: MountedSession, cardID: string): void
  /** Sends `text` directly as a reply to `cardID` without switching tabs. */
  sendCardReply(session: MountedSession, cardID: string, text: string): Promise<boolean>
  /** Saves `text` into `cardID`'s draft and opens Steer focused on that card for batch dispatch. */
  saveCardDraft(session: MountedSession, cardID: string, text: string): void
}

export const SideChatContract = Contract.define<SideChatBridge, "sidechat">("sidechat")
export const DecisionCardsContract = Contract.define<DecisionCardsBridge, "decision-cards">("decision-cards")
