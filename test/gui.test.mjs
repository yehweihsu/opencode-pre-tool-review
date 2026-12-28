// Run the desktop window module with a small host double. No desktop process or real account.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function desktop(lang, wrapped, status = {}) {
  const source = readFileSync(new URL("../gui/init.ts", import.meta.url), "utf8")
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } })
  const handlers = {}
  const ui = new Proxy({}, { get(_, kind) {
    if (kind === "__esModule") return false
    return (props, children) => ({ kind, props, children })
  } })
  const bindings = { "@opencode/plugin": { defineWindow: setup => setup }, "@opencode/ui": ui }
  const jobs = []
  const exports = {}
  runInNewContext(outputText, { exports, require: id => bindings[id], task: { spawn: fn => jobs.push(fn()) } })
  const session = { id: "s1", directory: "project", serverId: "local" }
  const calls = []
  let visible = false
  const events = {}
  const signal = id => ({ Connect(fn) { events[id] = fn } })
  const services = {
    I18n: { Locale: () => ({ tag: lang }), Changed: signal("locale") },
    Toast: { Info() {}, Success() {}, Error() { assert.fail("Unexpected desktop error") } },
    Dialog: { Open() { visible = true }, Close() { visible = false }, IsOpen() { return visible } },
    Sessions: { Routed: () => session, RoutedChanged: signal("route") },
    Server: {
      OnEvent: type => signal(type), Connected: signal("connected"),
      async RpcAsync(id, method, input, options) {
        assert.equal(id, "pre-tool-review")
        assert.equal(options.directory, session.directory)
        assert.equal(options.server, "local")
        calls.push({ method, ...input })
        const data = method === "status" ? {
          profile: "strict", sessionID: session.id, editable: true, custom: false, minAllowConfidence: 0.65,
          primary: "demo/guard", fallback: "", recent: [{ at: 100, action: "edit", result: "allow", effect: "ask",
            model: "demo/guard", confidence: 0.91 }], ...status,
        } : method === "models" ? [{ id: "demo/guard", type: "decision" }, { id: "demo/chat", type: "chat" }] : { ok: true }
        return { ok: true, json: wrapped ? { output: data } : data }
      },
    },
  }
  exports.default({
    GetService: key => services[key], CreateSignal: () => ({ Fire() {} }),
    AddCommand: x => { handlers.command = x }, AddSetting: x => { handlers.setting = x },
    AddComposerPill: x => { handlers.pill = x }, AddDialog: x => { handlers.dialog = x },
  })
  function controls() {
    const found = {}
    function walk(item) {
      if (!item) return
      if (item.props?.key) found[item.props.key] = item.props
      if (item.kind === "tabs") found.tabs = item.props
      if (Array.isArray(item.children)) item.children.forEach(walk)
    }
    walk(handlers.dialog.render())
    return found
  }
  return { handlers, calls, events, controls, visible: () => visible,
    async drain() { while (jobs.length) await Promise.all(jobs.splice(0)) } }
}

test("Desktop surfaces invalid settings and distinguishes them from recoverable warnings", async () => {
  for (const status of [{ error: "Invalid profile", editable: false }, { warnings: ["Invalid reviewTimeoutMs"] }]) {
    const app = desktop("zh-CN", true, status)
    await app.drain()
    const { command, pill, dialog } = app.handlers
    const button = pill.show({ sessionId: "s1" })
    assert.equal(button.tone, "warning")
    assert.match(button.label, status.error ? /配置错误/ : /警告/)
    command.run()
    await app.drain()
    assert.match(JSON.stringify(dialog.render()), status.error ? /Invalid profile/ : /reviewTimeoutMs/)
    assert.equal(Boolean(app.controls().profile), !status.error)
  }
})

for (const lang of ["zh-CN", "en-US"]) test("Desktop settings, reviewer list and history · " + lang, async () => {
  const app = desktop(lang, lang === "zh-CN")
  await app.drain()
  const { command, pill, dialog, setting } = app.handlers
  assert.equal(command.slash.name, "pre-tool-review")
  const button = pill.show({ sessionId: "s1" })
  assert.ok(button.label.includes(lang === "zh-CN" ? "严格" : "Strict"))
  button.rows[0].run()
  await app.drain()
  assert.equal(app.visible(), true)
  const settings = app.controls()
  assert.equal(settings.profile.options.length, 4)
  assert.equal(settings.primary.options.length, 2)
  assert.equal(settings.fallback.options.length, 3)
  assert.equal(settings.minAllowConfidence.value, "0.65")
  settings.tabs.onChange({ value: "history" })
  assert.match(JSON.stringify(dialog.render()), /91%/)
  command.run()
  await app.drain()
  app.controls().profile.onChange({ value: "native" })
  assert.equal(app.visible(), false)
  await app.drain()
  assert.deepEqual(app.calls.find(x => x.method === "change"),
    { method: "change", sessionID: "s1", key: "profile", value: "native" })
  setting.render().props.onPress()
  await app.drain()
  app.controls().minAllowConfidence.onChange({ value: "0.8" })
  await app.drain()
  assert.equal(app.calls.filter(x => x.method === "change").at(-1).value, "0.8")
  app.events.route()
  await app.drain()
  assert.equal(app.visible(), false)
})
