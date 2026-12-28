import type { Plugin } from "@opencode/plugin/tui"
import { createEffect, createSignal } from "solid-js"
import { ReviewRpc, profiles } from "./rpc.ts"
import type { Change, ChangeResult, ModelOption, Profile, Status } from "./rpc.ts"

const labels: Record<Profile, string> = {
  strict: "Strict", balanced: "Balanced", compat: "Compatibility", native: "OpenCode only",
}
const hints: Record<Profile, string> = {
  strict: "Review reads and searches. Deny uncertainty and errors",
  balanced: "Skip ordinary reads. Ask when uncertain, deny failures",
  compat: "Skip ordinary reads and simple searches. Ask on uncertainty or failure",
  native: "No plugin review. Keep OpenCode permissions unchanged",
}
const title = "Pre-Tool Review"
const percent = (n: number) => Number((100 * n).toFixed(2)) + "%"

export default {
  id: "pre-tool-review",
  setup(ctx) {
    const rpc = ctx.client.rpc(ReviewRpc)
    const location = () => ({ location: ctx.location })
    const session = () => {
      const route = ctx.ui.router.current()
      return route.type === "session" ? route.sessionID : ""
    }
    const [current, setCurrent] = createSignal<Status>()
    const [offline, setOffline] = createSignal(false)
    let sequence = 0
    async function refresh(id: string) {
      const seq = ++sequence
      const state = await rpc.status({ sessionID: id }, location()) as Status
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
      if (session() !== id) return
      if (state.error) {
        await ctx.ui.dialog.alert({ title: title + " · Configuration error", message: state.error })
        return
      }
      if (!state.editable) {
        await ctx.ui.dialog.alert({ title, message: labels[state.profile] + " · " + (state.primary || "No reviewer") +
          (id ? "\nLive permission events unavailable." : "\nOpen a session to change its review settings.") +
          (state.warnings?.length ? "\n" + state.warnings.join("\n") : "") })
        return
      }
      const pick = await ctx.ui.dialog.select<Change["key"] | "history" | "warnings">({
        title: title + " · This session", placeholder: "Review settings",
        options: [
          ...(state.warnings?.length ? [{ title: "Configuration warnings", value: "warnings" as const, footer: String(state.warnings.length) }] : []),
          { title: "Review mode", value: "profile", footer: labels[state.profile] },
          { title: "Primary reviewer", value: "primary", footer: state.primary || "None" },
          { title: "Fallback reviewer", value: "fallback", footer: state.fallback || "None" },
          { title: "Decisions · minimum allow confidence", value: "minAllowConfidence",
            footer: state.minAllowConfidence ? percent(state.minAllowConfidence) : "Off" },
          { title: "Recent reviews", value: "history", footer: String(state.recent.length) },
          { title: "Reset to configured defaults", value: "reset", disabled: !state.custom },
        ],
      })
      if (!pick || session() !== id) return
      if (pick === "warnings") {
        await ctx.ui.dialog.alert({ title: title + " · Configuration warnings", message: state.warnings.join("\n") })
        return
      }
      if (pick === "history") {
        const lines = state.recent.map(row => [
          new Date(row.at).toTimeString().slice(0, 8), row.action, row.result + " → " + row.effect,
          row.confidence === undefined ? "" : "confidence " + percent(row.confidence), row.model,
        ].filter(Boolean).join("  "))
        await ctx.ui.dialog.alert({ title: title + " · Recent reviews", message: lines.join("\n") || "No reviews this session." })
        return
      }
      let value: string | undefined = ""
      if (pick === "profile") {
        value = await ctx.ui.dialog.select({
          title: title + " · Mode", current: state.profile,
          options: profiles.map(profile => ({ value: profile, title: labels[profile], description: hints[profile] })),
        })
      } else if (pick === "minAllowConfidence") {
        value = await ctx.ui.dialog.select({
          title: "Decisions · Lower confidence counts as uncertain", current: String(state.minAllowConfidence),
          options: [...new Set([0, 0.5, 0.7, 0.8, 0.9, 0.95, 0.99, 1, state.minAllowConfidence])].sort((a,b) => a-b)
            .map(n => ({ title: n ? percent(n) : "Off", value: String(n) })),
        })
      } else if (pick !== "reset") {
        const models = await rpc.models({}, location()) as ModelOption[]
        if (session() !== id) return
        value = await ctx.ui.dialog.select({
          title: title + (pick === "primary" ? " · Primary" : " · Fallback"),
          placeholder: "Search reviewers", current: state[pick],
          options: [
            ...(pick === "fallback" ? [{ title: "No fallback", value: "" }] : []),
            ...models.map(row => ({ title: row.name, description: row.id, category: row.type, value: row.id })),
          ],
        })
      }
      if (value === undefined || session() !== id || (pick !== "reset" && String(state[pick]) === value)) return
      const result = await rpc.change({ sessionID: id, key: pick, value }, location()) as ChangeResult
      ctx.ui.toast.show({ title, message: result.message, variant: result.ok ? "success" : "warning" })
      sync()
    }
    const open = () => menu().catch(() => {
      ctx.ui.toast.show({ title, message: "Review service unavailable.", variant: "error" })
    })
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "pre-tool-review.settings", title: title + " · Settings and history",
        group: title, palette: true, slash: { name: "pre-tool-review" }, run: open,
      }],
    }))
    const caption = () => {
      const state = current()
      if (offline()) return "Review unavailable"
      if (!state || state.sessionID !== session()) return "Review …"
      if (state.error) return "Review · Configuration error"
      const last = state.recent[0]
      return "Review · " + labels[state.profile] +
        (state.warnings?.length ? " · Configuration warning" : "") +
        (state.profile !== "native" && last ? " · " + last.result : "")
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
