import { localeFor, messages } from "../gui/i18n/index.ts"
import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createSignal } from "solid-js"
import { ReviewRpc, profiles } from "./rpc.ts"
import type { Change, ChangeResult, ModelOption, Status } from "./rpc.ts"

const title = "Pre-Tool Review"
const percent = (n: number) => Number((100 * n).toFixed(2)) + "%"

export default {
  id: "pre-tool-review",
  setup(ctx) {
    const locale = localeFor(ctx.options.language)
    const rpc = ctx.client.rpc(ReviewRpc)
    const location = () => ({ location: ctx.location })
    const session = () => {
      const route = ctx.ui.router.current()
      return route.type === "session" ? route.sessionID : ""
    }
    const [current, setCurrent] = createSignal<Status>()
    // OpenCode may load the TUI without the server's configured options.
    const copy = () => messages(current()?.locale ?? locale)
    const [offline, setOffline] = createSignal(false)
    let sequence = 0
    async function refresh(id: string) {
      const seq = ++sequence
      const state = await rpc.status({ sessionID: id, locale }, location()) as Status
      if (state.unavailable) throw new Error("Session unavailable")
      if (seq === sequence && id === session()) {
        setCurrent(state)
        setOffline(false)
      }
      return state
    }
    function sync() {
      const id = session()
      void refresh(id).catch(() => { if (id === session()) setOffline(true) })
    }
    createEffect(sync)
    const unsubscribe = ctx.data.on("rpc.pre-tool-review.updated", e => {
      if (e.data.sessionID === session()) sync()
    })

    async function menu() {
      const id = session()
      const state = await refresh(id)
      const t = messages(state.locale ?? locale)
      const ui = t.ui
      if (session() !== id) return
      if (state.error) {
        await ctx.ui.dialog.alert({ title: title + " · " + ui.configError, message: state.error })
        return
      }
      if (!state.editable) {
        await ctx.ui.dialog.alert({ title, message: t.profile[state.profile] + " · " + (state.primary || ui.noReviewer) +
          "\n" + (id ? ui.missingEvents : ui.openSession) +
          (state.warnings?.length ? "\n" + state.warnings.join("\n") : "") })
        return
      }
      const pick = await ctx.ui.dialog.select<Change["key"] | "history" | "warnings">({
        title: title + " · " + ui.session, placeholder: ui.reviewSettings,
        options: [
          ...(state.warnings?.length ? [{ title: ui.warnings, value: "warnings" as const, footer: String(state.warnings.length) }] : []),
          { title: ui.mode, value: "profile", footer: t.profile[state.profile] },
          { title: ui.primary, value: "primary", footer: state.primary || ui.none },
          { title: ui.fallback, value: "fallback", footer: state.fallback || ui.none },
          { title: ui.threshold, value: "minAllowConfidence",
            footer: state.minAllowConfidence ? percent(state.minAllowConfidence) : ui.off },
          { title: ui.history, value: "history", footer: String(state.recent.length) },
          { title: ui.reset, value: "reset", disabled: !state.custom },
        ],
      })
      if (!pick || session() !== id) return
      if (pick === "warnings") {
        await ctx.ui.dialog.alert({ title: title + " · " + ui.warnings, message: state.warnings.join("\n") })
        return
      }
      if (pick === "history") {
        const lines = state.recent.map(row => [
          new Date(row.at).toTimeString().slice(0, 8), row.action, t.verdict[row.result] + " → " + t.effect[row.effect],
          row.confidence === undefined ? "" : ui.confidence + " " + percent(row.confidence), row.model,
        ].filter(Boolean).join("  "))
        await ctx.ui.dialog.alert({ title: title + " · " + ui.history, message: lines.join("\n") || ui.empty })
        return
      }
      let value: string | undefined = ""
      if (pick === "profile") {
        value = await ctx.ui.dialog.select({
          title: title + " · " + ui.mode, current: state.profile,
          options: profiles.map(profile => ({ value: profile, title: t.profile[profile], description: t.hint[profile] })),
        })
      } else if (pick === "minAllowConfidence") {
        value = await ctx.ui.dialog.select({
          title: ui.thresholdHint, current: String(state.minAllowConfidence),
          options: [...new Set([0, 0.5, 0.7, 0.8, 0.9, 0.95, 0.99, 1, state.minAllowConfidence])].sort((a,b) => a-b)
            .map(n => ({ title: n ? percent(n) : ui.off, value: String(n) })),
        })
      } else if (pick !== "reset") {
        const models = await rpc.models({}, location()) as ModelOption[]
        if (session() !== id) return
        value = await ctx.ui.dialog.select({
          title: title + (pick === "primary" ? " · " + ui.primary : " · " + ui.fallback),
          placeholder: ui.search, current: state[pick],
          options: [
            ...(pick === "fallback" ? [{ title: ui.noFallback, value: "" }] : []),
            ...models.map(row => ({ title: row.name, description: row.id, category: ui[row.type], value: row.id })),
          ],
        })
      }
      if (value === undefined || session() !== id || (pick !== "reset" && String(state[pick]) === value)) return
      const result = await rpc.change({ sessionID: id, key: pick, value, locale: state.locale ?? locale }, location()) as ChangeResult
      ctx.ui.toast.show({ title, message: result.message, variant: result.ok ? "success" : "warning" })
      sync()
    }
    const open = () => menu().catch(() => {
      ctx.ui.toast.show({ title, message: copy().ui.offline, variant: "error" })
    })
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "pre-tool-review.settings", title: title + " · " + copy().ui.command,
        group: title, palette: true, slash: { name: "pre-tool-review" }, run: open,
      }],
    }))
    const caption = () => {
      const state = current()
      const t = copy()
      const ui = t.ui
      if (offline()) return ui.offline
      if (!state || state.sessionID !== session()) return ui.review + " …"
      if (state.error) return ui.review + " · " + ui.configError
      const last = state.recent[0]
      return ui.review + " · " + t.profile[state.profile] +
        (state.warnings?.length ? " · " + ui.warning : "") +
        (state.profile !== "native" && last ? " · " + t.verdict[last.result] : "")
    }
    const unmount = ctx.ui.slot({
      append: "prompt.footer.status",
      render: () => <text onMouseDown={() => { void open() }}> {caption()} </text>,
    })
    const home = ctx.ui.slot({
      append: "home.footer.status",
      render: () => <text onMouseDown={() => { void open() }}> /pre-tool-review {current()?.error || current()?.warnings?.length ? caption() : ""}</text>,
    })
    return () => { unsubscribe(); unmount(); home() }
  },
} satisfies Plugin.Definition
