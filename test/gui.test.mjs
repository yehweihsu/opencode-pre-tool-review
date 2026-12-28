// Run the desktop window module with a small host double. No desktop process or real account.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import * as i18n from "../gui/i18n/index.ts"

function desktop(lang, wrapped, status = {}, options = {}) {
  const source = readFileSync(new URL("../gui/init.ts", import.meta.url), "utf8")
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } })
  const handlers = {}
  const ui = new Proxy({}, { get(_, kind) {
    if (kind === "__esModule") return false
    return (props, children) => ({ kind, props, children })
  } })
  const bindings = { "./i18n/index.ts": i18n, "@opencode/plugin": { defineWindow: setup => setup }, "@opencode/ui": ui }
  const jobs = []
  const exports = {}
  runInNewContext(outputText, { exports, require: id => bindings[id], task: { spawn: fn => jobs.push(fn()) } })
  const session = { id: "s1", directory: "project", serverId: "local" }
  const child = { ...session, id: "child-970331", parentId: "s1" }
  const calls = []
  let visible = false
  const events = {}
  const signal = id => ({ Connect(fn) { events[id] = fn } })
  const services = {
    I18n: { Locale: () => ({ tag: lang }), Changed: signal("locale") },
    Toast: { Info() {}, Success() {}, Error() { assert.fail("Unexpected desktop error") } },
    Dialog: { Open() { visible = true }, Close() { visible = false }, IsOpen() { return visible } },
    Sessions: { Routed: () => session,
      Get: (id, server) => [session, child].find(s => s.id === id && s.serverId === server),
      RoutedChanged: signal("route") },
    Server: {
      OnEvent: type => signal(type), Connected: signal("connected"),
      async RpcAsync(id, method, input, options) {
        assert.equal(id, "pre-tool-review")
        assert.equal(options.directory, session.directory)
        assert.equal(options.server, "local")
        calls.push({ method, ...input })
        const data = method === "status" ? {
          profile: "strict", sessionID: input.sessionID, editable: true, custom: false, minAllowConfidence: 0.65,
          primary: "demo/guard", fallback: "", recent: [{ at: 100,
            ...(input.sessionID === session.id ? { subagent: "970331" } : {}), action: "edit", result: "allow", effect: "ask",
            model: "demo/guard", confidence: 0.91 }], ...status,
        } : method === "models" ? [{ id: "demo/guard", type: "decision" }, { id: "demo/chat", type: "chat" }] : { ok: true }
        return { ok: true, json: wrapped ? { output: data } : data }
      },
    },
  }
  exports.default({
    options,
    GetService: key => services[key], CreateSignal: () => ({ Fire() {} }),
    AddCommand: x => { handlers.command = x; return { Withdraw() { delete handlers.command } } },
    AddSetting: x => { handlers.setting = x; return { Withdraw() { delete handlers.setting } } },
    AddSlot: x => { handlers.slot = x },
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
    language(next) { lang = next; events.locale() },
    async drain() { while (jobs.length) await Promise.all(jobs.splice(0)) } }
}

test("Desktop surfaces invalid settings and distinguishes them from recoverable warnings", async () => {
  for (const status of [{ error: "Invalid profile", editable: false }, { warnings: ["Invalid reviewTimeoutMs"] }]) {
    const app = desktop("zh-Hans", true, status)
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

for (const lang of ["zh-Hans", "en-US"]) test("Desktop settings, reviewer list and history · " + lang, async () => {
  const app = desktop(lang, lang === "zh-Hans")
  await app.drain()
  const { command, pill, dialog, setting } = app.handlers
  assert.equal(command.slash.name, "pre-tool-review")
  const button = pill.show({ sessionId: "s1" })
  assert.ok(button.label.includes(lang === "zh-Hans" ? "严格" : "Strict"))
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
  assert.match(JSON.stringify(dialog.render()), lang === "zh-Hans" ? /子代理 970331/ : /Subagent 970331/)
  assert.match(JSON.stringify(dialog.render()), lang === "zh-Hans" ? /通过 → 询问/ : /allow → ask/)
  command.run()
  await app.drain()
  app.controls().profile.onChange({ value: "native" })
  assert.equal(app.visible(), false)
  await app.drain()
  assert.deepEqual(app.calls.find(x => x.method === "change"),
    { method: "change", sessionID: "s1", key: "profile", value: "native", locale: i18n.localeFor(lang) })
  setting.render().props.onPress()
  await app.drain()
  app.controls().minAllowConfidence.onChange({ value: "0.8" })
  await app.drain()
  assert.equal(app.calls.filter(x => x.method === "change").at(-1).value, "0.8")
  app.events.route()
  await app.drain()
  assert.equal(app.visible(), false)
})

test("a desktop child header opens read-only history for that child while the parent stays routed", async () => {
  const app = desktop("zh-Hans", false)
  await app.drain()
  const { slot, dialog } = app.handlers
  const header = (sessionId, server = "local") => slot.render({}, { sessionId, server })
  assert.equal(slot.at, "session.header")
  assert.equal(header("s1"), null)
  assert.equal(header("child-970331", "other"), null)
  const button = header("child-970331").props
  assert.equal(button.text, "审查记录")
  button.onPress()
  await app.drain()
  assert.equal(app.visible(), true)
  assert.equal(app.controls().tabs, undefined)
  assert.equal(app.controls().profile, undefined)
  assert.deepEqual(app.calls.at(-1), { method: "status", sessionID: "child-970331", locale: "zh-Hans" })
  assert.match(JSON.stringify(dialog.render()), /子代理 970331/)
  assert.match(JSON.stringify(dialog.render()), /通过 → 询问/)
  const notify = sessionID => app.events["rpc.pre-tool-review.updated"]({ data: { sessionID } })
  notify("child-970331")
  notify("s1")
  await app.drain()
  assert.deepEqual(app.calls.slice(-2).map(c => c.sessionID), ["child-970331", "s1"])
  assert.equal(app.controls().tabs, undefined)
  assert.ok(app.calls.every(x => x.method === "status"))
  dialog.onDismiss()
  app.handlers.command.run()
  await app.drain()
  assert.equal(app.controls().profile.value, "strict")
  const count = app.calls.length
  notify("child-970331")
  await app.drain()
  assert.equal(app.calls.length, count)
})

test("only zh-Hans selects Simplified Chinese, and changing the locale refreshes registered labels", async () => {
  const app = desktop("zh-Hans", false)
  await app.drain()
  assert.match(app.handlers.command.title, /设置与记录/)
  for (const other of ["zh", "zh-CN", "zh-Hant", "zh-TW", "zh-Hans-CN", "ja-JP", "en", "unknown"]) {
    app.language(other)
    await app.drain()
    assert.match(app.handlers.command.title, /Settings and history/, other)
    assert.match(app.handlers.pill.show({ sessionId: "s1" }).label, /Strict/, other)
    assert.equal(app.calls.at(-1).locale, "en")
  }
  app.language("zh-Hans")
  await app.drain()
  assert.match(app.handlers.setting.description, /配置当前会话/)
  assert.match(app.handlers.pill.show({ sessionId: "s1" }).label, /严格/)
  assert.equal(app.calls.at(-1).locale, "zh-Hans")
})

test("explicit options and server locale work even when the desktop language differs", async () => {
  const fixed = desktop("zh-Hans", false, {}, { language: "en" })
  await fixed.drain()
  assert.match(fixed.handlers.command.title, /Settings and history/)
  const remote = desktop("en-US", false, { locale: "zh-Hans" })
  await remote.drain()
  assert.match(remote.handlers.command.title, /设置与记录/)
  assert.match(remote.handlers.pill.show({ sessionId: "s1" }).label, /严格/)
})

test("TUI uses the server language for commands, modes and history even without local options", async () => {
  const source = readFileSync(new URL("../src/tui.tsx", import.meta.url), "utf8")
  const { outputText } = ts.transpileModule(source, { fileName: "tui.tsx", compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
  } })
  const exports = {}
  const bindings = {
    "../gui/i18n/index.ts": i18n, "./rpc.ts": await import("../src/rpc.ts"),
    "solid-js": { createSignal(value) { return [() => value, next => { value = next }] }, createEffect: fn => fn() },
  }
  const React = { createElement: (_tag, props) => props }
  runInNewContext(outputText, { exports, React, require: id => bindings[id] })
  const slots = {}
  let commands, dialog
  const state = {
    sessionID: "s", locale: "zh-Hans", profile: "balanced", editable: true, minAllowConfidence: 0,
    recent: [{ at: 0, subagent: "123456", result: "block", effect: "deny", action: "read", model: "demo/a" }],
  }
  const dispose = exports.default.setup({
    options: {}, client: { rpc: () => ({ status: async () => state }) }, data: {
      on: () => () => {}, session: { get: id => id === "s" ? { parentID: "root" } : {} },
    },
    keymap: { layer: fn => { commands = fn } },
    ui: { router: { current: () => ({ type: "session", sessionID: "s" }) }, slot: spec => { slots[spec.append] = spec.render; return () => {} },
      dialog: {
        select(s) {
          assert.match(s.title, /当前会话/)
          assert.equal(s.options[0].footer, "均衡")
          return "history"
        },
        alert(s) { dialog = s },
      },
    },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  const command = commands().commands[0]
  assert.match(command.title, /设置与记录/)
  await command.run()
  assert.match(dialog.title, /审查记录/)
  assert.match(dialog.message, /拦截 → 拒绝/)
  assert.match(dialog.message, /子代理 123456/)
  assert.equal(slots["sidebar.footer"]({ sessionID: "root" }), null)
  state.editable = false
  dialog = undefined
  slots["sidebar.footer"]({ sessionID: "s" }).onMouseDown()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(dialog.title, /审查记录/)
  assert.match(dialog.message, /子代理 123456/)
  await command.run()
  assert.match(dialog.message, /子代理 123456/)
  dispose()
})
