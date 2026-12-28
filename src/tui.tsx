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

    function history(state: Status, summary = "") {
      const t = messages(state.locale ?? locale)
      const lines = state.recent.map(row => [
        new Date(row.at).toTimeString().slice(0, 8),
        row.subagent ? t.ui.subagent + " " + row.subagent : "", row.action,
        t.verdict[row.result] + " → " + t.effect[row.effect],
        row.confidence === undefined ? "" : t.ui.confidence + " " + percent(row.confidence), row.model,
      ].filter(Boolean).join("  "))
      return ctx.ui.dialog.alert({
        title: title + " · " + t.ui.history, message: summary + (lines.join("\n") || t.ui.empty),
      })
    }

    async function menu(historyOnly = false) {
      const id = session()
      const state = await refresh(id)
      const t = messages(state.locale ?? locale)
      const ui = t.ui
      if (session() !== id) return
      if (historyOnly) return history(state)
      if (state.error) {
        await ctx.ui.dialog.alert({ title: title + " · " + ui.configError, message: state.error })
        return
      }
      if (!state.editable) {
        const summary = t.profile[state.profile] + " · " + (state.primary || ui.noReviewer) +
          "\n" + (id ? ui.missingEvents : ui.openSession) +
          (state.warnings?.length ? "\n" + state.warnings.join("\n") : "")
        if (state.recent.length) return history(state, summary + "\n\n")
        return ctx.ui.dialog.alert({ title, message: summary })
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
      if (pick === "history") return history(state)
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
    const open = (historyOnly = false) => menu(historyOnly).catch(() => {
      ctx.ui.toast.show({ title, message: copy().ui.offline, variant: "error" })
    })
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "pre-tool-review.settings", title: title + " · " + copy().ui.command,
        group: title, palette: true, slash: { name: "pre-tool-review" }, run: () => open(),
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
        (state.profile !== "native" && last ? " · " +
          (last.subagent ? ui.subagent + " " + last.subagent + " · " : "") + t.verdict[last.result] : "")
    }
    const unmount = ctx.ui.slot({
      append: "prompt.footer.status",
      render: () => <text onMouseDown={() => { void open() }}> {caption()} </text>,
    })
    // Subagent views can omit the prompt, so also make history reachable from the sidebar.
    const sidebar = ctx.ui.slot({
      append: "sidebar.footer",
      render: ({ sessionID }) => ctx.data.session.get(sessionID)?.parentID
        ? <text onMouseDown={() => { if (sessionID === session()) void open(true) }}> {title} · {copy().ui.history} </text>
        : null,
    })
    const home = ctx.ui.slot({
      append: "home.footer.status",
      render: () => <text onMouseDown={() => { void open() }}> /pre-tool-review {current()?.error || current()?.warnings?.length ? caption() : ""}</text>,
    })
    return () => { unsubscribe(); unmount(); sidebar(); home() }
  },
} satisfies Plugin.Definition
