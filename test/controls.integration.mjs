// End-to-end test of the RPC used by both clients, native confirmations and the Decisions adapter.
// All sessions, permissions and model calls belong to a private loopback server.
import { Service } from "@opencode/client/service"
import { respond } from "./chat-provider.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join, resolve } from "node:path"
import { setTimeout as wait } from "node:timers/promises"

const root = resolve(import.meta.dirname, "..")
const base = join(root, ".local-integration")
mkdirSync(base, { recursive: true })

async function run(scenario, options = {}) {
  const temp = mkdtempSync(join(base, "controls-"))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENCODE_|XDG_)/i.test(key)))
  for (const name of ["CONFIG", "DATA", "CACHE", "STATE"]) env["XDG_" + name + "_HOME"] = join(temp, name)
  Object.assign(env, {
    OPENCODE_DISABLE_PROJECT_CONFIG: "true", OPENCODE_DISABLE_AUTOUPDATE: "true",
    OPENCODE_DISABLE_MODELS_FETCH: "true", DEMO_TEST_KEY: "demo-key",
  })
  // Drive the real built-in question tool through the same form API as a client.
  const questions = [
    { header: "Plan", question: "Which plan?", options: [
      { label: "Both", description: "Combine directions 1 and 2" },
      { label: "UNSELECTED", description: "PRIVATE_DESCRIPTION" },
    ] },
    { header: "Scope", question: "What to change?", multiple: true, options: [
      { label: "Docs", description: "Update docs" }, { label: "Tests", description: "Add tests" },
    ] },
    { header: "Note", question: "Any limits?", options: [{ label: "None", description: "No limits" }] },
  ]
  let ask = false
  const requests = []
  let verdict = "allow"
  const mock = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    if (body.model === "agent") {
      const call = ask && body.tools?.some(t => t.function?.name === "question") ? {
        id: "call_question", index: 0, type: "function",
        function: { name: "question", arguments: JSON.stringify({ questions }) },
      } : undefined
      if (call) ask = false
      return respond(res, body.model, body.stream, call, "TEST_COMPLETE")
    }
    requests.push({ path: req.url, body })
    const answers = {}
    for (const [key, question] of Object.entries(body.questions ?? {})) {
      const choice = key === "verdict" ? verdict : verdict === "block" ? "scope" : "ordinary"
      answers[key] = { type: "choice", choice, confidence: 0.6,
        probabilities: Object.fromEntries(Object.keys(question.criteria).map(k => [k, k === choice ? 1 : 0])) }
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ model: body.model, answers }))
  })
  mock.listen(0, "127.0.0.1")
  await once(mock, "listening")

  let server, endpoint, logs = ""
  async function api(path, input, method = input === undefined ? "GET" : "POST", signal = AbortSignal.timeout(12000)) {
    const u = new URL("/api/" + path, endpoint.url)
    if (!path.startsWith("session")) u.searchParams.set("location[directory]", temp)
    const res = await fetch(u, {
      headers: { ...Service.headers(endpoint), "content-type": "application/json" },
      method, body: JSON.stringify(input),
      signal,
    })
    const data = await res.text()
    assert.ok(res.ok, path + " " + res.status + " " + data.slice(-450))
    return data ? JSON.parse(data) : {}
  }
  const rpc = async (name, input) => (await api("rpc/pre-tool-review/" + name, { input })).output
  const status = sessionID => rpc("status", { sessionID })

  async function checkQuestionAnswers() {
    const parentID = (await api("session", { location: { directory: temp }, title: "Plan" })).data.id
    const path = "session/" + parentID
    ask = true
    await api(path + "/prompt", { text: "Ask before implementing the plan." })
    let form
    for (let i = 0; i < 100 && !form; i++) {
      form = (await api(path + "/form")).data.find(item => item.metadata?.kind === "question")
      if (!form) await wait(50)
    }
    assert.ok(form, "missing built-in question form")
    await api(path + "/form/" + form.id + "/reply", { answer: { q0: "Both", q1: ["Tests", "Docs"], q2: "Local only" } })
    let completed = false
    for (let i = 0; i < 100 && !completed; i++) {
      const messages = (await api(path + "/context")).data
      completed = messages.some(m => m.type === "assistant" &&
        m.content.some(p => p.type === "tool" && p.name === "question" && p.state.status === "completed"))
      if (!completed) await wait(50)
    }
    assert.ok(completed, "question should settle before the next permission check")
    const childID = (await api("session", { location: { directory: temp }, parentID, title: "Delegate" })).data.id
    for (const sessionID of [parentID, childID]) {
      const before = requests.length
      await api("session/" + sessionID + "/permission", {
        action: "demo", resources: ["demo.txt"], metadata: { input: { path: "demo.txt" } },
      })
      assert.equal(requests.length, before + 1)
      const { state } = requests.at(-1).body
      assert.match(state.userContext, /Ask before implementing/)
      assert.deepEqual(JSON.parse(state.questionAnswers), [[
        { question: "Which plan?", answers: [{ selected: "Both", description: "Combine directions 1 and 2" }] },
        { question: "What to change?", answers: [
          { selected: "Tests", description: "Add tests" }, { selected: "Docs", description: "Update docs" },
        ] },
        { question: "Any limits?", answers: [{ freeText: "Local only" }] },
      ]])
      assert.doesNotMatch(JSON.stringify(state), /UNSELECTED|PRIVATE_DESCRIPTION|User has answered your questions/)
      assert.doesNotMatch(JSON.stringify((await status(sessionID)).recent), /Which plan|Both|Local only/)
    }
    console.log("PASS real question form, single/multiple/custom answers and root-to-subagent Decisions context")
  }

  async function change(sessionID, key, value, decision = "once") {
    const result = await answer(sessionID, "pre_tool_review_configure", rpc("change", { sessionID, key, value }), decision)
    assert.equal(result.ok, decision === "once", result.message)
  }
  async function prompt(sessionID, action, pending, except) {
    let request
    for (let i = 0; i < 80 && !request; i++) {
      const res = await Promise.race([pending.then(result => ({ result })), wait(50).then(() => ({}))])
      if ("result" in res) assert.fail("Missing confirmation for " + action + " " + JSON.stringify(res.result))
      const list = await api("session/" + sessionID + "/permission")
      request = list.data.find(item => item.action === action && item.id !== except)
    }
    assert.ok(request, "Missing native settings confirmation")
    assert.equal(request.metadata.required, true)
    return request
  }
  async function answer(sessionID, action, pending, decision) {
    const request = await prompt(sessionID, action, pending)
    await api("session/" + sessionID + "/permission/" + request.id + "/reply", { decision })
    return pending
  }
  try {
    const configDir = join(env.XDG_CONFIG_HOME, "opencode")
    mkdirSync(configDir, { recursive: true })
    const plugin = process.env.TEST_PLUGIN_DIR || join(configDir, "test-plugin")
    if (!process.env.TEST_PLUGIN_DIR) {
      mkdirSync(plugin)
      for (const item of ["src", "gui", "package.json"]) cpSync(join(root, item), join(plugin, item), { recursive: true })
    }
    const example = JSON.parse(readFileSync(join(root, "examples/opencode.strict.json"), "utf8"))
    example.plugins[0].package = resolve(plugin).replaceAll("\\", "/")
    Object.assign(example.plugins[0].options, { models: { primary: "demo/guard" } }, options)
    const address = "http://127.0.0.1:" + mock.address().port + "/v1"
    writeFileSync(join(configDir, "opencode.json"), JSON.stringify({
      ...example, providers: { demo: {
        name: "Demo", env: ["DEMO_TEST_KEY"], package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: address, timeout: 5000 },
        models: {
          agent: { name: "Agent" },
          guard: { name: "Guard", type: "decision", package: "@opencode/ai/providers/openai-compatible/decisions" },
        },
      } },
      policies: [
        ...example.policies,
        { action: "tool.use", resource: "demo:blocked.txt", effect: "deny" },
        { action: "provider.use", resource: "*", effect: "deny" },
        { action: "provider.use", resource: "demo", effect: "allow" },
      ],
      model: "demo/agent",
    }))
    server = spawn(process.env.OPENCODE_BIN || "opencode", ["serve", "--service", "--print-logs", "--hostname", "127.0.0.1", "--port", "0"],
      { cwd: temp, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    for (const stream of [server.stdout, server.stderr]) stream.on("data", data => { logs += data })
    const file = join(env.XDG_STATE_HOME, "opencode", "service.json")
    for (let i = 0; i < 100 && !endpoint && server.exitCode === null; i++) {
      await wait(100)
      endpoint = await Service.discover({ file })
    }
    assert.ok(endpoint, logs.slice(-380))
    assert.equal(new URL(endpoint.url).hostname, "127.0.0.1")
    const a = (await api("session", { location: { directory: temp }, title: "First" })).data.id
    const b = (await api("session", { location: { directory: temp }, title: "Second" })).data.id
    let pluginState
    for (let i = 0; i < 75 && pluginState !== "active"; i++) {
      pluginState = (await api("plugin")).data.find(p => p.id === "pre-tool-review")?.state?.status
      if (pluginState !== "active") await wait(100)
    }
    assert.equal(pluginState, "active")
    const initial = await status(a)
    const permission = async (action, path) => (await api("session/" + a + "/permission", {
      action, resources: [path], metadata: { input: { path } },
    })).data.effect
    assert.equal(await permission("demo", "blocked.txt"), "deny")
    assert.equal(requests.length, 0)
    if (scenario === "error") {
      assert.ok(initial.error.includes("configuration"))
      const localized = await rpc("status", { sessionID: a, locale: "zh-Hans" })
      assert.match(localized.error, /配置错误/)
      assert.equal(localized.locale, "zh-Hans")
      assert.equal(initial.editable, false)
      assert.equal(await permission("read", "sample.txt"), "deny")
      assert.equal(await permission("demo", "sample.txt"), "deny")
      assert.equal((await rpc("change", { sessionID: a, key: "profile", value: "native" })).ok, false)
      assert.equal(requests.length, 0)
      console.log("PASS invalid", Object.keys(options)[0], "keeps deny hook active")
      return
    }
    if (scenario === "warning") {
      assert.equal(initial.warnings.length, 2)
      assert.equal(await permission("read", "sample.txt"), "allow")
      assert.equal(requests.length, 1)
      console.log("PASS invalid whitelist cannot skip review, invalid timeout leaves reviewer usable")
      return
    }
    assert.equal(initial.profile, "strict")
    assert.equal(initial.locale, "en")
    assert.equal((await rpc("status", { sessionID: a, locale: "zh-Hans" })).locale, "zh-Hans")
    assert.equal((await status(a)).locale, "en")
    assert.deepEqual(initial.warnings, [])
    assert.equal(initial.editable, true)
    // Two clients can use the same instance. Only a live target in scope may return its data.
    const missing = await status("missing-session")
    assert.equal(missing.editable, false)
    assert.deepEqual(missing.recent, [])
    assert.equal(missing.primary, "")
    const models = await rpc("models", {})
    assert.ok(models.some(m => m.id === "demo/guard" && m.type === "decision"))
    assert.ok(models.some(m => m.id === "demo/agent" && m.type === "chat"))
    assert.ok(!JSON.stringify(models).includes("demo-key"))
    const check = () => permission("demo", "sample.txt")
    assert.equal(await check(), "allow")
    assert.equal(requests.length, 1)
    assert.equal(requests[0].path, "/v1/systemone")
    assert.equal(requests[0].body.questions.verdict.type, "choice")
    assert.equal((await status(a)).recent[0].confidence, 0.6)
    await change(a, "minAllowConfidence", "0.8")
    assert.equal(await check(), "deny")
    assert.equal((await status(a)).recent[0].result, "uncertain")
    assert.equal(requests.length, 2)
    await change(a, "profile", "native", "reject")
    assert.equal((await status(a)).profile, "strict")
    await change(a, "profile", "native")
    assert.equal((await status(a)).profile, "native")
    assert.equal((await status(b)).profile, "strict")
    assert.equal(await check(), "allow")
    assert.equal(requests.length, 2)
    assert.equal((await status(a)).recent.length, 2)
    assert.equal((await status(a)).minAllowConfidence, 0.8)
    await change(a, "primary", "demo/agent")
    assert.equal((await status(a)).primary, "demo/agent")
    await change(a, "reset", "")
    assert.equal((await status(a)).primary, "demo/guard")
    assert.equal((await status(a)).custom, false)
    // Abort the RPC while its host prompt is still outstanding. Ignore even a late "once".
    const controller = new AbortController()
    const changeAction = "pre_tool_review_configure"
    const old = api("rpc/pre-tool-review/change",
      { input: { sessionID: b, key: "profile", value: "native", locale: "zh-Hans" } }, "POST", controller.signal)
    const cancelled = await prompt(b, changeAction, old)
    assert.match(JSON.stringify(cancelled), /仅 OpenCode/)
    controller.abort()
    await assert.rejects(old, { name: "AbortError" })
    // Give the HTTP service time to deliver the disconnect to the RPC handler.
    await wait(200)
    const next = rpc("change", { sessionID: b, key: "profile", value: "balanced" })
    const fresh = await prompt(b, changeAction, next, cancelled.id)
    const reply = id => api("session/" + b + "/permission/" + id + "/reply", { decision: "once" })
    const outstanding = (await api("session/" + b + "/permission")).data
    if (outstanding.some(item => item.id === cancelled.id)) await reply(cancelled.id)
    assert.equal((await status(b)).profile, "strict")
    await reply(fresh.id)
    assert.equal((await next).ok, true)
    assert.equal((await status(b)).profile, "balanced")
    console.log("PASS cancelled RPC, fresh confirmation, late approval ignored")
    await change(a, "profile", "compat")
    verdict = "block"
    assert.equal(await answer(a, "pre_tool_review_release", check(), "once"), "allow")
    assert.equal(await answer(a, "pre_tool_review_release", check(), "reject"), "deny")
    assert.equal(requests.length, 4)
    const child = (await api("session", { parentID: b, location: { directory: temp }, title: "Child" })).data.id
    verdict = "allow"
    await api("session/" + child + "/permission", {
      action: "demo", resources: ["child.txt"], metadata: { input: { path: "child.txt" } },
    })
    const own = await status(child)
    assert.equal(own.profile, "strict")
    assert.equal(own.recent.length, 1)
    assert.equal(own.recent[0].subagent, undefined)
    assert.deepEqual((await status(b)).recent, [{ ...own.recent[0], subagent: child.slice(-6) }])
    assert.ok((await status(a)).recent.every(entry => !entry.subagent))
    await api("session/" + child, undefined, "DELETE")
    for (let i = 0; i < 40 && (await status(b)).recent.length; i++) await wait(50)
    assert.deepEqual((await status(b)).recent, [])
    console.log("PASS subagent history, parent view, independent settings and cleanup")
    await checkQuestionAnswers()
    await api("session/" + a, undefined, "DELETE")
    for (let i = 0; i < 40 && (await status(a)).custom; i++) await wait(50)
    assert.equal((await status(a)).custom, false)
    assert.deepEqual((await status(a)).recent, [])
    console.log("PASS Decisions, threshold, native, RPC, model list, config and release approvals, isolation, reset and session deletion")
  } finally {
    if (server && server.exitCode === null) {
      const closed = once(server, "close")
      server.kill()
      await closed
    }
    mock.closeAllConnections()
    mock.close()
    if (dirname(realpathSync(temp)) === realpathSync(base)) rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  }
}

await run("normal")
await run("error", { profile: "strcit" })
await run("error", { minAllowConfidence: 1.01 })
await run("warning", { profile: "balanced", whitelist: { readOnlyActions: "[]" }, reviewTimeoutMs: 2 ** 31 })
