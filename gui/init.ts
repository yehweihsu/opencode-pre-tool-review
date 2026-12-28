import { localeFor, messages, type Locale, type Messages } from "./i18n/index.ts"
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type Mode = "strict" | "balanced" | "compat" | "native"
type Model = { id: string; name: string; type: "decision" | "chat" }
type Status = {
  locale: Locale
  unavailable?: boolean
  profile: Mode
  primary: string
  fallback: string
  minAllowConfidence: number
  sessionID: string
  custom: boolean
  editable: boolean
  error?: string
  warnings?: string[]
  recent: { action: string; result: keyof Messages["verdict"]; effect: keyof Messages["effect"]; model: string; confidence?: number; at: number }[]
}
const title = "Pre-Tool Review"
const percent = (n: number) => Number((n * 100).toFixed(2)) + "%"

export default plugin.defineWindow(ctx => {
  const sessions = ctx.GetService("Sessions")
  const server = ctx.GetService("Server")
  const dialog = ctx.GetService("Dialog")
  const toast = ctx.GetService("Toast")
  const locale = ctx.GetService("I18n")
  const tag = () => localeFor(ctx.options.language, locale.Locale().tag)
  let activeLocale = tag()
  let t = messages(activeLocale)
  const changed = ctx.CreateSignal()
  let state: Status | undefined
  let models: Model[] = []
  let pending = false
  let failed = false
  let revision = 0
  let tab = "settings"
  let page = 0

  // Keep calls tied to the original server and workspace if the user switches tabs.
  async function call<T>(session: Session | null, method: string, input: object): Promise<T> {
    const res = await server.RpcAsync("pre-tool-review", method, input,
      session ? { server: session.serverId, directory: session.directory } : {})
    if (!res.ok || res.json == null) throw new Error("Review service unavailable")
    return (res.json.output ?? res.json) as T
  }
  function refresh() {
    const session = sessions.Routed()
    const sessionID = session?.id ?? ""
    const request = ++revision
    task.spawn(async () => {
      try {
        const result = await call<Status>(session, "status", { sessionID, locale: tag() })
        if (request !== revision) return
        if (result.unavailable || result.sessionID !== sessionID) throw new Error("Wrong review session")
        useLocale(result.locale ?? tag())
        state = result
        failed = false
      } catch {
        if (request !== revision) return
        state = undefined
        failed = true
      }
      changed.Fire()
    })
  }
  function open(view = "settings") {
    const session = sessions.Routed()
    tab = view
    page = 0
    refresh()
    dialog.Open("review")
    if (!session) return
    task.spawn(async () => {
      try {
        const items = await call<Model[]>(session, "models", {})
        if (session.id !== sessions.Routed()?.id || session.serverId !== sessions.Routed()?.serverId) return
        models = items
        changed.Fire()
      } catch {
        toast.Error(title, t.ui.loadFailed)
      }
    })
  }
  function apply(key: string, value: string) {
    const session = sessions.Routed()
    if (!session || session.id !== state?.sessionID || pending || !state.editable) return
    if (key !== "reset" && String(state[key as keyof Status]) === value) return
    // Close our overlay so the live session's required permission prompt remains reachable.
    dialog.Close()
    pending = true
    changed.Fire()
    task.spawn(async () => {
      try {
        const result = await call<{ ok: boolean; message: string }>(session, "change", { sessionID: session.id, key, value, locale: activeLocale })
        if (result.ok) toast.Success(title, t.ui.updated)
        else toast.Info(title, result.message)
      } catch {
        toast.Error(title, t.ui.changeFailed)
      } finally {
        pending = false
        refresh()
      }
    })
  }

  function settings(s: Status) {
    if (s.error) return ui.col({ gap: 8 }, [
      ui.text(t.ui.blocked, { weight: "semibold", wrap: true }),
      ui.text(s.error, { wrap: true }),
    ])
    const modes = t.profile
    const thresholds = [0, 0.5, 0.7, 0.8, 0.9, 0.95, 0.99, 1]
    if (!thresholds.includes(s.minAllowConfidence)) thresholds.push(s.minAllowConfidence)
    const picker = (key: string, label: string, value: string, options: UiSelectOption[]) =>
      ui.col({ gap: 5 }, [
        ui.text(label, { color: "text-weak", size: 12 }),
        ui.select({ key, w: "full", value, options, disabled: !s.editable || pending,
          onChange: ev => { if (ev.value !== undefined) apply(key, ev.value) } }),
      ])
    const reviewers = (key: "primary" | "fallback") => {
      const items = models.map(m => ({ value: m.id, label: (m.type === "decision" ? t.ui.decision + "  ·  " : "") + m.id }))
      if (s[key] && !items.some(m => m.value === s[key])) items.unshift({ value: s[key], label: s[key] })
      if (key === "fallback") items.unshift({ value: "", label: t.ui.noFallback })
      return picker(key, key === "primary" ? t.ui.primary : t.ui.fallback, s[key], items)
    }
    return ui.col({ gap: 12 }, [
      ...(s.warnings?.length ? [ui.text(t.ui.warnings + "\n" + s.warnings.join("\n"), { wrap: true })] : []),
      picker("profile", t.ui.mode, s.profile,
        Object.entries(modes).map(([value, label]) => ({ value, label }))),
      ui.text(t.hint[s.profile], { wrap: true, color: "text-weak" }),
      reviewers("primary"), reviewers("fallback"),
      picker("minAllowConfidence", t.ui.threshold,
        String(s.minAllowConfidence), thresholds.sort((a,b) => a-b).map(n => ({
          value: String(n), label: n === 0 ? t.ui.off : percent(n),
        }))),
      ui.text(s.editable
        ? t.ui.temporary
        : s.sessionID ? t.ui.missingEvents
          : t.ui.openSession, { color: "text-weak", wrap: true, size: 12 }),
      ui.button({ text: t.ui.reset, variant: "outline",
        disabled: pending || !s.custom || !s.editable, onPress: () => apply("reset", "") }),
    ])
  }

  function history(s: Status) {
    if (!s.recent.length) return ui.text(t.ui.empty, { color: "text-weak" })
    const rows = s.recent.slice(page * 5, page * 5 + 5)
    return ui.col({ gap: 10 }, [
      ...rows.map(row => ui.col({ gap: 4 }, [
        ui.row({ gap: 8 }, [
          ui.text(row.action, { weight: "semibold", grow: 1, truncate: true }),
          ui.text(t.verdict[row.result] + " → " + t.effect[row.effect], { color: "text-strong" }),
        ]),
        ui.text(new Date(row.at).toTimeString().slice(0, 8) +
          (row.confidence === undefined ? "" : "  ·  " + t.ui.confidence + " " + percent(row.confidence)) +
          (row.model ? "  ·  " + row.model : ""), { size: 12, color: "text-weak", truncate: true }),
        ui.divider(),
      ])),
      ui.row({ gap: 8 }, [
        ui.button({ text: t.ui.newer, disabled: !page, onPress: () => { page--; changed.Fire() } }),
        ui.button({ text: t.ui.older, disabled: page * 5 + 5 >= s.recent.length, onPress: () => { page++; changed.Fire() } }),
      ]),
    ])
  }

  ctx.AddDialog({
    id: "review", title, size: "normal",
    render: () => ui.col({ gap: 8 }, [
      ui.dialogHeader({ title, badge: t.ui.session }),
      ui.col({ px: 16, pb: 16, gap: 14 }, [
        ui.tabs({ variant: "underline", value: tab,
          items: [{ id: "settings", label: t.ui.settings }, { id: "history", label: t.ui.history }],
          onChange: ev => { tab = ev.value ?? "settings"; changed.Fire() } }),
        failed ? ui.button({ text: t.ui.retry, onPress: () => open(tab) })
          : !state ? ui.text(t.ui.loading) : tab === "history" ? history(state) : settings(state),
      ]),
    ]),
  })
  ctx.AddComposerPill({
    id: "mode",
    show: props => {
      const s = state?.sessionID === props.sessionId ? state : undefined
      const label = pending ? t.ui.pending : failed ? t.ui.unavailable
        : s?.error ? t.ui.configError
        : s ? t.profile[s.profile] + (s.warnings?.length ? " · " + t.ui.warning : "") : "…"
      return {
        label: t.ui.review + " · " + label, title,
        tone: s?.profile === "native" || failed || s?.error || s?.warnings?.length ? "warning" : "accent",
        rows: [
          { id: "settings", label: t.ui.reviewSettings, detail: label, run: () => open() },
          { id: "history", label: t.ui.history, run: () => open("history") },
        ],
      }
    },
  })
  // Command and settings-search labels are captured at registration, unlike rendered UI.
  function registerLabels() {
    const setting = ctx.AddSetting({
      id: "review", title, description: t.ui.configure,
      render: () => ui.button({ text: t.ui.reviewSettings, onPress: () => open() }),
    })
    const command = ctx.AddCommand({ id: "settings", title: title + " · " + t.ui.command,
      slash: { name: "pre-tool-review" }, run: () => open() })
    return () => { setting.Withdraw(); command.Withdraw() }
  }
  let withdraw = registerLabels()
  function useLocale(next: Locale) {
    if (next === activeLocale) return
    activeLocale = next
    t = messages(next)
    withdraw()
    withdraw = registerLabels()
  }
  sessions.RoutedChanged.Connect(() => {
    state = undefined
    models = []
    if (dialog.IsOpen("review")) dialog.Close()
    refresh()
  })
  server.Connected.Connect(refresh)
  server.OnEvent("rpc.pre-tool-review.updated").Connect(event => {
    if (event.data?.sessionID === sessions.Routed()?.id) refresh()
  })
  locale.Changed.Connect(() => {
    useLocale(tag())
    changed.Fire()
    refresh() // Re-render server diagnostics in the new language as well.
  })
  refresh()
})
