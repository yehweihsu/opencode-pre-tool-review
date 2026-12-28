import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type Mode = "strict" | "balanced" | "compat" | "native"
type Model = { id: string; name: string; type: "decision" | "chat" }
type Status = {
  profile: Mode
  primary: string
  fallback: string
  minAllowConfidence: number
  sessionID: string
  custom: boolean
  editable: boolean
  error?: string
  warnings?: string[]
  recent: { action: string; result: string; effect: string; model: string; confidence?: number; at: number }[]
}
const title = "Pre-Tool Review"
const percent = (n: number) => Number((n * 100).toFixed(2)) + "%"

export default plugin.defineWindow(ctx => {
  const sessions = ctx.GetService("Sessions")
  const server = ctx.GetService("Server")
  const dialog = ctx.GetService("Dialog")
  const toast = ctx.GetService("Toast")
  const locale = ctx.GetService("I18n")
  const tr = (en: string, zh: string) => locale.Locale().tag.startsWith("zh") ? zh : en
  const labels = () => ({
    strict: tr("Strict", "严格"), balanced: tr("Balanced", "均衡"),
    compat: tr("Compatibility", "兼容"), native: tr("OpenCode only", "仅 OpenCode"),
  })
  const hint = (profile: Mode) => ({
    strict: tr("Review reads and searches. Deny uncertainty or failure.", "默认审查读取和搜索。不确定或失败时拒绝。"),
    balanced: tr("Skip ordinary reads. Ask on uncertainty and deny failures.", "普通读取默认免审。不确定时询问，失败时拒绝。"),
    compat: tr("Skip ordinary reads and simple searches. Prompts can be auto-approved.", "普通读取和简单搜索默认免审。自动批准可能接受询问。"),
    native: tr("Plugin review is off. OpenCode and your policies still apply.", "不执行插件审查，保留 OpenCode 和你的全部权限策略。"),
  })[profile]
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
        const result = await call<Status>(session, "status", { sessionID })
        if (request !== revision) return
        if (result.sessionID !== sessionID) throw new Error("Wrong review session")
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
        toast.Error(title, tr("Could not load reviewers.", "无法读取审查模型列表。"))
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
        const result = await call<{ ok: boolean; message: string }>(session, "change", { sessionID: session.id, key, value })
        if (result.ok) toast.Success(title, tr("Updated for this session.", "已更新当前会话。"))
        else toast.Info(title, result.message)
      } catch {
        toast.Error(title, tr("Unable to change this session.", "无法修改当前会话。"))
      } finally {
        pending = false
        refresh()
      }
    })
  }

  function settings(s: Status) {
    if (s.error) return ui.col({ gap: 8 }, [
      ui.text(tr("Configuration error. Tool requests are blocked.", "配置错误，工具请求已拦截。"), { weight: "semibold", wrap: true }),
      ui.text(s.error, { wrap: true }),
    ])
    const modes = labels()
    const thresholds = [0, 0.5, 0.7, 0.8, 0.9, 0.95, 0.99, 1]
    if (!thresholds.includes(s.minAllowConfidence)) thresholds.push(s.minAllowConfidence)
    const picker = (key: string, label: string, value: string, options: UiSelectOption[]) =>
      ui.col({ gap: 5 }, [
        ui.text(label, { color: "text-weak", size: 12 }),
        ui.select({ key, w: "full", value, options, disabled: !s.editable || pending,
          onChange: ev => { if (ev.value !== undefined) apply(key, ev.value) } }),
      ])
    const reviewers = (key: "primary" | "fallback") => {
      const items = models.map(m => ({ value: m.id, label: (m.type === "decision" ? "Decision  ·  " : "") + m.id }))
      if (s[key] && !items.some(m => m.value === s[key])) items.unshift({ value: s[key], label: s[key] })
      if (key === "fallback") items.unshift({ value: "", label: tr("None", "不使用备用模型") })
      return picker(key, key === "primary" ? tr("Primary reviewer", "主审查模型") : tr("Fallback reviewer", "备用审查模型"), s[key], items)
    }
    return ui.col({ gap: 12 }, [
      ...(s.warnings?.length ? [ui.text(tr("Configuration warnings", "配置警告") + "\n" + s.warnings.join("\n"), { wrap: true })] : []),
      picker("profile", tr("Review mode", "审查模式"), s.profile,
        Object.entries(modes).map(([value, label]) => ({ value, label }))),
      ui.text(hint(s.profile), { wrap: true, color: "text-weak" }),
      reviewers("primary"), reviewers("fallback"),
      picker("minAllowConfidence", tr("Decisions · Minimum confidence to allow", "决策模型 · 允许操作的最低置信度"),
        String(s.minAllowConfidence), thresholds.sort((a,b) => a-b).map(n => ({
          value: String(n), label: n === 0 ? tr("Off", "关闭") : percent(n),
        }))),
      ui.text(s.editable
        ? tr("Changes require approval and last until the review plugin reloads.", "每次修改需确认，仅对本会话生效，插件重载后恢复配置。")
        : s.sessionID ? tr("Live permission events unavailable.", "无法接收权限确认事件。")
          : tr("Open a session to change its settings.", "进入会话后可修改设置。"), { color: "text-weak", wrap: true, size: 12 }),
      ui.button({ text: tr("Reset to configured defaults", "恢复配置文件中的设置"), variant: "outline",
        disabled: pending || !s.custom || !s.editable, onPress: () => apply("reset", "") }),
    ])
  }

  function history(s: Status) {
    if (!s.recent.length) return ui.text(tr("No recent reviews in this session.", "本会话暂无审查记录。"), { color: "text-weak" })
    const rows = s.recent.slice(page * 5, page * 5 + 5)
    return ui.col({ gap: 10 }, [
      ...rows.map(row => ui.col({ gap: 4 }, [
        ui.row({ gap: 8 }, [
          ui.text(row.action, { weight: "semibold", grow: 1, truncate: true }),
          ui.text(row.result + " → " + row.effect, { color: "text-strong" }),
        ]),
        ui.text(new Date(row.at).toTimeString().slice(0, 8) +
          (row.confidence === undefined ? "" : "  ·  " + tr("confidence ", "置信度 ") + percent(row.confidence)) +
          (row.model ? "  ·  " + row.model : ""), { size: 12, color: "text-weak", truncate: true }),
        ui.divider(),
      ])),
      ui.row({ gap: 8 }, [
        ui.button({ text: tr("Newer", "较新"), disabled: !page, onPress: () => { page--; changed.Fire() } }),
        ui.button({ text: tr("Older", "较早"), disabled: page * 5 + 5 >= s.recent.length, onPress: () => { page++; changed.Fire() } }),
      ]),
    ])
  }

  ctx.AddDialog({
    id: "review", title, size: "normal",
    render: () => ui.col({ gap: 8 }, [
      ui.dialogHeader({ title, badge: tr("This session", "当前会话") }),
      ui.col({ px: 16, pb: 16, gap: 14 }, [
        ui.tabs({ variant: "underline", value: tab,
          items: [{ id: "settings", label: tr("Settings", "设置") }, { id: "history", label: tr("Recent reviews", "审查记录") }],
          onChange: ev => { tab = ev.value ?? "settings"; changed.Fire() } }),
        failed ? ui.button({ text: tr("Review service unavailable · Retry", "审查服务不可用 · 重试"), onPress: () => open(tab) })
          : !state ? ui.text(tr("Loading…", "读取中…")) : tab === "history" ? history(state) : settings(state),
      ]),
    ]),
  })
  ctx.AddComposerPill({
    id: "mode",
    show: props => {
      const s = state?.sessionID === props.sessionId ? state : undefined
      const label = pending ? tr("Confirm change", "等待确认") : failed ? tr("Unavailable", "不可用")
        : s?.error ? tr("Configuration error", "配置错误")
        : s ? labels()[s.profile] + (s.warnings?.length ? tr(" · Warning", " · 警告") : "") : "…"
      return {
        label: tr("Review · ", "审查 · ") + label, title,
        tone: s?.profile === "native" || failed || s?.error || s?.warnings?.length ? "warning" : "accent",
        rows: [
          { id: "settings", label: tr("Review settings", "审查设置"), detail: label, run: () => open() },
          { id: "history", label: tr("Recent reviews", "审查记录"), run: () => open("history") },
        ],
      }
    },
  })
  ctx.AddSetting({
    id: "review", title, description: tr("Configure the active session.", "配置当前会话的审查方式。"),
    render: () => ui.button({ text: tr("Review settings", "审查设置"), onPress: () => open() }),
  })
  ctx.AddCommand({ id: "settings", title: title + tr(" · Settings and history", " · 设置与记录"),
    slash: { name: "pre-tool-review" }, run: () => open() })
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
  locale.Changed.Connect(() => changed.Fire())
  refresh()
})
