import { localeFor, messages, type Locale } from "../gui/i18n/index.ts"
import type { Catalog } from "./decision.ts"
import type { Ctx } from "./index.ts"
import type { State } from "./options.ts"
import { cancellable, CONFIGURE_ACTION, type Confirmations } from "./confirmation.ts"
import { profiles, ReviewRpc } from "./rpc.ts"
import type { Change, ChangeResult, Entry, Settings, Status } from "./rpc.ts"

const MAX_OVERRIDES = 256

// Session overrides are deliberately temporary. No edits to opencode.json or the main agent's model.
export function controls(ctx: Ctx, base: State, resolve: (next: Settings) => State, catalog: Catalog, approvals: Confirmations) {
  const overrides = new Map<string, State>()
  const history = new Map<string, Entry[]>()
  const changing = new Map<string, AbortController>()
  const current = (id: string) => overrides.get(id) ?? base
  let emit: ((sessionID: string) => Promise<void>) | undefined

  // RPC has no authenticated caller session. Check the host's target and instance scope,
  // never infer caller identity or permission from the supplied session ID.
  async function inScope(sessionID: string) {
    const session = await ctx.session.get({ sessionID })
    const project = ctx.location?.project?.id
    return session.id === sessionID && (!project || session.projectID === project) &&
      (!ctx.location?.directory || session.location?.directory === ctx.location.directory)
  }

  async function status(input: { sessionID: string; locale?: Locale }, signal?: AbortSignal): Promise<Status> {
    const { sessionID } = input
    const locale = localeFor(base.language, input.locale)
    const t = messages(locale)
    if (sessionID) {
      const accessible = signal ? cancellable(signal, () => inScope(sessionID)) : inScope(sessionID)
      if (!await accessible.catch(() => false)) {
        return {
          sessionID, locale, unavailable: true, profile: "strict", primary: "", fallback: "", minAllowConfidence: 0,
          editable: false, custom: false, recent: [], warnings: [t.change.invalidSession],
        }
      }
    }
    const state = sessionID ? current(sessionID) : base
    return {
      ...state.settings, sessionID, locale, custom: !!sessionID && overrides.has(sessionID),
      ...(state.error ? { error: state.error(t) } : {}), warnings: state.warnings.map(w => w(t)),
      editable: Boolean(!state.error && approvals.available() && sessionID),
      recent: sessionID ? history.get(sessionID)?.slice() ?? [] : [],
    }
  }

  async function change(input: Change, request: AbortSignal): Promise<ChangeResult> {
    const { sessionID, key, value } = input
    const t = messages(base.language, input.locale)
    const fail = (message: string) => ({ ok: false, message })
    if (request.aborted) return fail(t.change.cancelled)
    if (base.error) return fail(base.error(t))
    if (!sessionID || !approvals.available()) return fail(t.change.unavailable)
    if (changing.has(sessionID)) return fail(t.change.busy)
    // Never evict another session's stricter choices to make room for an override.
    const full = () => key !== "reset" && !overrides.has(sessionID) && overrides.size >= MAX_OVERRIDES
    if (full()) return fail(t.change.capacity)
    const token = new AbortController()
    const signal = AbortSignal.any([request, token.signal])
    changing.set(sessionID, token)
    try {
      if (!await cancellable(signal, () => inScope(sessionID))) return fail(t.change.invalidSession)
      const old = current(sessionID).settings
      const settings = { ...old }
      if (key === "profile") {
        if (!profiles.some(profile => profile === value)) return fail(t.change.mode)
        settings.profile = value as Settings["profile"]
      } else if (key === "minAllowConfidence") {
        if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value)) return fail(t.change.confidence)
        settings.minAllowConfidence = Number(value)
      } else if (key === "primary" || key === "fallback") {
        if (value || key === "primary") {
          const items = await cancellable(signal, () => catalog.list(true, signal))
          if (!items.some(m => m.id === value)) return fail(t.change.model)
        }
        settings[key] = value
      } else if (key !== "reset") return fail(t.change.invalid)
      if (key !== "reset" && settings.profile !== "native" && !settings.primary) return fail(t.change.missing)
      const next = key === "reset" ? base : resolve(settings)
      if (next.error) return fail(next.error(t))
      const target = next.settings
      const description = (target.profile === "native" ? t.change.native : t.profile[target.profile]) +
        " · " + (target.primary || t.ui.noReviewer) + (target.fallback ? " · " + t.change.fallback + " " + target.fallback : "") +
        " · " + t.change.threshold + " " + target.minAllowConfidence
      if (signal.aborted || changing.get(sessionID) !== token) return fail(t.change.cancelled)
      // UI confirmation alone cannot protect this RPC. Require a fresh, unsaved host decision.
      const approved = await approvals.confirm(CONFIGURE_ACTION, { sessionID, action: "settings", resources: [description] },
        t.change.confirm + " " + description, signal)
      if (signal.aborted || changing.get(sessionID) !== token) return fail(t.change.cancelled)
      if (!approved) return fail(t.change.rejected)
      if (full()) return fail(t.change.capacity)
      if (key === "reset") overrides.delete(sessionID)
      else overrides.set(sessionID, next)
      void emit?.(sessionID).catch(() => {})
      return { ok: true, message: t.ui.updated }
    } catch {
      return fail(signal.aborted ? t.change.cancelled : t.ui.changeFailed)
    } finally {
      if (changing.get(sessionID) === token) changing.delete(sessionID)
    }
  }

  return {
    current,
    async register() {
      if (!ctx.rpc?.register) return
      const registration = await ctx.rpc.register(ReviewRpc, {
        status: async (input, context) => status(input as { sessionID: string; locale?: Locale }, context?.signal),
        models: async (_input, { signal }) => catalog.list(true, signal),
        change: async (input, { signal }) => change(input as Change, signal),
      })
      emit = sessionID => registration.events.emit("updated", { sessionID })
    },
    deleted(sessionID: string) {
      changing.get(sessionID)?.abort()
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
