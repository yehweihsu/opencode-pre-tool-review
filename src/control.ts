import type { Catalog } from "./decision.ts"
import type { Ctx } from "./index.ts"
import type { State } from "./options.ts"
import { CONFIGURE_ACTION, type Confirmations } from "./confirmation.ts"
import { profiles, ReviewRpc } from "./rpc.ts"
import type { Change, ChangeResult, Entry, Settings, Status } from "./rpc.ts"

const MAX_OVERRIDES = 256

// Session overrides are deliberately temporary. No edits to opencode.json or the main agent's model.
export function controls(ctx: Ctx, base: State, resolve: (next: Settings) => State, catalog: Catalog, approvals: Confirmations) {
  const overrides = new Map<string, State>()
  const history = new Map<string, Entry[]>()
  const changing = new Map<string, symbol>()
  const current = (id: string) => overrides.get(id) ?? base
  let emit: ((sessionID: string) => Promise<void>) | undefined

  function status(sessionID: string): Status {
    const state = current(sessionID)
    return {
      ...state.settings, sessionID, custom: overrides.has(sessionID),
      ...(state.error ? { error: state.error } : {}), warnings: state.warnings,
      editable: Boolean(!state.error && approvals.available() && sessionID),
      recent: history.get(sessionID)?.slice() ?? [],
    }
  }

  async function change(input: Change, signal: AbortSignal): Promise<ChangeResult> {
    const { sessionID, key, value } = input
    const fail = (message: string) => ({ ok: false, message })
    if (base.error) return fail(base.error)
    if (!sessionID || !approvals.available()) return fail("Open a session with live permission events.")
    if (changing.has(sessionID)) return fail("Another change is awaiting confirmation.")
    // Never evict another session's stricter choices to make room for an override.
    const full = () => key !== "reset" && !overrides.has(sessionID) && overrides.size >= MAX_OVERRIDES
    const capacity = "Session limit reached. Reset an existing session override first."
    if (full()) return fail(capacity)
    const token = Symbol()
    changing.set(sessionID, token)
    try {
      // Resolve an existing session even if the request was made by a non-UI RPC client.
      await ctx.session.get({ sessionID })
      const old = current(sessionID).settings
      const settings = { ...old }
      if (key === "profile") {
        if (!profiles.some(profile => profile === value)) return fail("Unknown review mode.")
        settings.profile = value as Settings["profile"]
      } else if (key === "minAllowConfidence") {
        if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value)) return fail("Confidence must be between 0 and 1.")
        settings.minAllowConfidence = Number(value)
      } else if (key === "primary" || key === "fallback") {
        if (value || key === "primary") {
          if (!(await catalog.list(true, signal)).some(m => m.id === value)) return fail("Select an available reviewer.")
        }
        settings[key] = value
      } else if (key !== "reset") return fail("Invalid setting.")
      if (key !== "reset" && settings.profile !== "native" && !settings.primary) return fail("Choose a primary reviewer first.")
      const next = key === "reset" ? base : resolve(settings)
      if (next.error) return fail(next.error)
      const target = next.settings
      const description = (target.profile === "native" ? "OpenCode only. No plugin review." : target.profile) +
        " · " + (target.primary || "No reviewer") + (target.fallback ? " · fallback " + target.fallback : "") +
        " · minimum confidence " + target.minAllowConfidence
      if (signal.aborted || changing.get(sessionID) !== token) return fail("Change cancelled.")
      // UI confirmation alone cannot protect this RPC. Require a fresh, unsaved host decision.
      const approved = await approvals.confirm(CONFIGURE_ACTION, { sessionID, action: "settings", resources: [description] },
        "Change Pre-Tool Review for this session only? " + description)
      if (!approved || signal.aborted || changing.get(sessionID) !== token) return fail("Change not approved.")
      if (full()) return fail(capacity)
      if (key === "reset") overrides.delete(sessionID)
      else overrides.set(sessionID, next)
      void emit?.(sessionID).catch(() => {})
      return { ok: true, message: "Review settings updated for this session." }
    } catch {
      return fail("Could not change review settings.")
    } finally {
      if (changing.get(sessionID) === token) changing.delete(sessionID)
    }
  }

  return {
    current,
    async register() {
      if (!ctx.rpc?.register) return
      const registration = await ctx.rpc.register(ReviewRpc, {
        status: async input => status((input as { sessionID: string }).sessionID),
        models: async (_input, { signal }) => catalog.list(true, signal),
        change: async (input, { signal }) => change(input as Change, signal),
      })
      emit = sessionID => registration.events.emit("updated", { sessionID })
    },
    deleted(sessionID: string) {
      changing.delete(sessionID)
      overrides.delete(sessionID)
      history.delete(sessionID)
    },
    record(sessionID: string, entry: Entry) {
      if (current(sessionID).settings.profile === "native") return
      // Do not retain prompts, inputs, resources or model text. Bound both dimensions.
      const recent = history.get(sessionID) ?? []
      history.delete(sessionID)
      if (history.size >= 128) history.delete(history.keys().next().value!)
      history.set(sessionID, [entry, ...recent.slice(0, 19)])
      void emit?.(sessionID).catch(() => {})
    },
  }
}
