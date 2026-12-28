import type { Messages } from "../gui/i18n/index.ts"
import type { Ctx, PermissionEvent } from "./index.ts"

export const RELEASE_ACTION = "pre_tool_review_release"
export const CONFIGURE_ACTION = "pre_tool_review_configure"
type Action = typeof RELEASE_ACTION | typeof CONFIGURE_ACTION
type Challenge = {
  action: Action
  sessionID: string
  message: string
  evaluated: boolean
  requestID?: string
  finish: (approved: boolean) => void
}

// Some host APIs (including permission.assert) do not take a signal. Stop waiting locally,
// keeping rejection handlers on the host promise even if it settles after cancellation.
export async function cancellable<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let abort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
  })
  try {
    return await Promise.race([cancelled, start()])
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

// An assertion can also resolve when the host auto-allows it. Require a matching prompt
// and a one-time reply, in addition to the successful assertion for this suspended call.
export function confirmations(ctx: Ctx, t: Messages) {
  const challenges = new Map<string, Challenge>()
  const requests = new Map<string, Challenge>()
  const controller = new AbortController()
  let listening = false

  async function watch(deleted: (id: string) => void, moved: (id: string) => void) {
    if (!ctx.event?.subscribe) return
    const signal = controller.signal
    try {
      const events = ctx.event.subscribe({
        types: ["permission.asked", "permission.replied", "session.deleted", "session.moved"], signal,
      })
      listening = !!ctx.permission.assert
      for await (const event of events) {
        if (signal.aborted) return
        if (event.type === "session.moved") {
          moved(event.data.sessionID)
        } else if (event.type === "session.deleted") {
          const id = event.data.sessionID
          deleted(id)
          for (const pending of challenges.values()) if (pending.sessionID === id) pending.finish(false)
        } else if (event.type === "permission.asked") {
          const data = event.data
          const id = data.metadata?.reviewID
          const pending = typeof id === "string" ? challenges.get(id) : undefined
          if (!pending?.evaluated || pending.sessionID !== data.sessionID || pending.action !== data.action) continue
          if (pending.requestID || data.metadata?.required !== true || data.save?.length) {
            pending.finish(false)
            continue
          }
          pending.requestID = data.id
          requests.set(data.id, pending)
        } else if (event.type === "permission.replied") {
          const pending = requests.get(event.data.requestID)
          if (pending && pending.sessionID === event.data.sessionID) pending.finish(event.data.reply === "once")
        }
      }
    } catch {
      // A lost event stream must never turn an unseen reply into approval.
    } finally {
      listening = false
      for (const pending of challenges.values()) pending.finish(false)
      if (!signal.aborted) console.warn("[pre-tool-review]", t.config.events)
    }
  }

  return {
    start(deleted: (id: string) => void, moved: (id: string) => void) {
      void watch(deleted, moved)
      return () => controller.abort()
    },
    available: () => listening && !controller.signal.aborted,
    evaluate(event: PermissionEvent, reviewing: boolean) {
      if (event.action !== RELEASE_ACTION && event.action !== CONFIGURE_ACTION) return false
      const id = event.metadata?.reviewID
      const pending = typeof id === "string" ? challenges.get(id) : undefined
      // Native mode has no opinion on unrelated permission events, including plugin-like names.
      if (!pending && !reviewing) return false
      if (!pending || pending.evaluated || pending.action !== event.action ||
          pending.sessionID !== event.sessionID || event.metadata?.required !== true) {
        event.effect = "deny"
      } else {
        pending.evaluated = true
        event.effect = "ask"
        event.message = pending.message
      }
      return true
    },
    async confirm(action: Action, event: Pick<PermissionEvent, "sessionID" | "action" | "resources" | "source" | "agent">,
      message: string, cancellation?: AbortSignal) {
      if (!ctx.permission.assert || !listening || controller.signal.aborted || cancellation?.aborted) return false
      const stop = new AbortController()
      const signal = AbortSignal.any([controller.signal, stop.signal, ...(cancellation ? [cancellation] : [])])
      const reviewID = crypto.randomUUID()
      let finish!: Challenge["finish"]
      const replied = new Promise<boolean>(resolve => { finish = resolve })
      const pending: Challenge = {
        sessionID: event.sessionID, action, message, evaluated: false,
        finish(approved) {
          if (!approved) stop.abort()
          finish(approved)
        },
      }
      challenges.set(reviewID, pending)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await cancellable(signal, () => ctx.permission.assert!({
          action,
          ...(event.agent !== undefined ? { agent: event.agent } : {}),
          sessionID: event.sessionID,
          ...(event.source !== undefined ? { source: event.source } : {}),
          resources: event.resources.map(resource => event.action + ":" + resource),
          metadata: { required: true, reviewID },
        }))
        if (!pending.evaluated || !listening || signal.aborted) return false
        // Only bound late event delivery after the host finishes waiting for the user.
        timer = setTimeout(() => pending.finish(false), 1500)
        return await cancellable(signal, () => replied) && !signal.aborted
      } catch {
        return false
      } finally {
        clearTimeout(timer)
        challenges.delete(reviewID)
        if (pending.requestID) requests.delete(pending.requestID)
      }
    },
  }
}

export type Confirmations = ReturnType<typeof confirmations>
