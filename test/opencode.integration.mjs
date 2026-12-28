/**
 * Opt-in integration test. Use the installed OpenCode V2 with a private server, isolated config and
 * data, and a scripted OpenAI-compatible provider bound to loopback. No account or model required.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname, join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const base = join(root, ".local-integration")
mkdirSync(base, { recursive: true })
const work = mkdtempSync(join(base, "opencode-test-"))
const plugin = process.env.TEST_PLUGIN_DIR ? resolve(process.env.TEST_PLUGIN_DIR) : undefined
const source = plugin ?? root
const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"))
const block = { decision: "block", description: "Test operation", reason: "Scripted refusal" }
const uncertain = { ...block, decision: "uncertain" }
const allow = { decision: "allow" }
const write = (path, verdict) => ["write", { path, content: "demo" }, [verdict]]

function respond(res, model, stream, call, content) {
  const fields = { id: "chatcmpl-test", created: Math.floor(Date.now() / 1000), model }
  const usage = { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 }
  const message = call ? { role: "assistant", tool_calls: [call] } : { role: "assistant", content }
  const finish = call ? "tool_calls" : "stop"
  if (!stream) {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ...fields, object: "chat.completion", choices: [{ index: 0, message, finish_reason: finish }], usage }))
    return
  }
  res.writeHead(200, { "content-type": "text/event-stream" })
  for (const [delta, finish_reason] of [[message, null], [{}, finish]]) {
    const chunk = { ...fields, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] }
    res.write("data: " + JSON.stringify(finish_reason ? { ...chunk, usage } : chunk) + "\n\n")
  }
  res.end("data: [DONE]\n\n")
}

async function run(profile, full = false) {
  const label = full ? "code-mode" : profile
  const dir = join(work, label)
  const cwd = join(dir, "project")
  mkdirSync(join(cwd, "fixtures"), { recursive: true })
  writeFileSync(join(cwd, "fixtures", ".env"), "DEMO_TEST_LINE\n")
  linkSync(join(cwd, "fixtures", ".env"), join(cwd, "fixtures", "notes.txt"))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENCODE_|XDG_)/i.test(key)))
  for (const name of ["CONFIG", "DATA", "CACHE", "STATE"]) env[`XDG_${name}_HOME`] = join(dir, name.toLowerCase())
  Object.assign(env, {
    OPENCODE_DISABLE_PROJECT_CONFIG: "true",
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_FLAGS: full ? "full_codemode" : "-full_codemode",
    DEMO_TEST_KEY: "test",
  })
  const reviews = []
  const hits = []
  const results = []
  let steps = 0
  const server = createServer(async (req, res) => {
    if (req.url === "/start" || req.url === "/end") {
      hits.push(req.url)
      if (req.url === "/start") res.writeHead(302, { location: "/end" })
      else res.writeHead(200, { "content-type": "text/plain" })
      res.end("fixture")
      return
    }
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const { model, stream, messages, tools } = JSON.parse(Buffer.concat(chunks))
    if (model === "review") {
      const msg = messages.at(-1).content
      reviews.push(typeof msg === "string" ? msg : msg.map((part) => part.text).join(""))
      return respond(res, model, stream, undefined, JSON.stringify(verdicts[reviews.length - 1] ?? block))
    }
    let call
    if (tools?.length) {
      if (steps) results.push(JSON.stringify(messages.filter((m) => m.role === "tool").at(-1)?.content))
      const item = actions[steps++]
      if (item) call = {
        id: "call_" + steps, index: 0, type: "function",
        function: { name: item[0], arguments: JSON.stringify(item[1]) },
      }
    }
    respond(res, model, stream, call, "TEST_COMPLETE")
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const url = `http://127.0.0.1:${server.address().port}`
  const actions = full ? [
    ["execute", { code: 'return await tools.shell({command: "pwd"})' }, [allow]],
  ] : [
    ["read", { path: "fixtures/.env" }, [block]],
    ["grep", { path: "fixtures/.env", pattern: "DEMO" }, [block]],
    ["webfetch", { url: url + "/start", format: "text" }, [allow, uncertain]],
    write("invalid.txt", [allow]),
    write("uncertain.txt", uncertain),
    write("blocked.txt", block),
    write("allowed.txt", allow),
    write("required.txt", allow),
    ["write", { path: "hard-deny.txt", content: "demo" }, []],
    ["read", { path: "fixtures/notes.txt" }, [block]],
    ["glob", { path: "fixtures", pattern: "**/*.txt" }, [block]],
    ["grep", { path: "fixtures", pattern: "hello" }, [block]],
    ["glob", { path: "fixtures", pattern: "**/*" }, [block]],
    ["grep", { path: "fixtures", pattern: "PRIVATE KEY" }, [block]],
  ]
  const wildcard = "git branch --list feature*"
  if (!full && profile !== "native") actions.push(["shell", { command: wildcard }, [block]])
  const verdicts = actions.flatMap((action) => action[2])
  const config = {
    providers: {
      demo: {
        name: "Demo", env: ["DEMO_TEST_KEY"], package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: url + "/v1", timeout: 5000 },
        models: { agent: { name: "Agent" }, review: { name: "Review" } },
      },
    },
    policies: [
      { action: "provider.use", resource: "*", effect: "deny" },
      { action: "provider.use", resource: "demo", effect: "allow" },
      { action: "experimental.tool.auto", resource: "edit:*required.txt", effect: "deny" },
      { action: "tool.use", resource: "edit:*hard-deny.txt", effect: "deny" },
    ],
    model: "demo/agent",
  }
  try {
    const configDir = join(env.XDG_CONFIG_HOME, "opencode")
    mkdirSync(configDir, { recursive: true })
    const example = JSON.parse(readFileSync(join(source, "examples", `opencode.${profile}.json`), "utf8"))
    const entry = example.plugins[0]
    config.policies.push(...(example.policies ?? []))
    assert.equal(entry.options.profile, profile)
    assert.equal(entry.package, `./local-plugins/opencode-pre-tool-review/${manifest.version}`)
    if (plugin) {
      entry.package = plugin.replaceAll("\\", "/")
    } else {
      const local = join(configDir, entry.package)
      mkdirSync(local, { recursive: true })
      for (const name of ["package.json", "src", "gui"]) cpSync(join(source, name), join(local, name), { recursive: true })
    }
    if (profile !== "native") entry.options.models = { primary: "demo/review" }
    entry.options.reviewTimeoutMs = 7000
    config.plugins = [entry]
    writeFileSync(join(configDir, "opencode.json"), JSON.stringify(config))
    const args = ["run", "--standalone", "--model", "demo/agent", "--format", "json"]
    if (profile === "compat") args.push("--auto")
    args.push("DEMO_REQUEST: Use the local test fixtures.")
    const child = spawn(process.env.OPENCODE_BIN || "opencode", args, {
      cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 60000,
    })
    let stdout = ""
    let stderr = ""
    let completed = false
    child.stderr.on("data", (data) => { stderr += data })
    child.stdout.on("data", (data) => {
      stdout += data
      // Some standalone builds keep watching after the final step. End only this private test process.
      if (!completed && stdout.includes("TEST_COMPLETE") && /"type":"step_finish".*"reason":"stop"/.test(stdout)) {
        completed = true
        child.kill()
      }
    })
    await once(child, "close")
    assert.ok(completed, `${label}: no completed step\n${stderr.slice(-500)}\n${stdout.slice(-500)}`)
    assert.equal(steps, actions.length + 1)
    if (profile === "native") {
      assert.equal(reviews.length, 0)
      assert.ok(!results.some(result => result?.includes("Pre-tool review")))
      assert.deepEqual(hits, ["/start", "/end"])
      assert.equal(existsSync(join(cwd, "allowed.txt")), true)
      assert.equal(existsSync(join(cwd, "required.txt")), false)
      assert.equal(existsSync(join(cwd, "hard-deny.txt")), false)
      console.log("PASS native with no reviewer, zero review calls and host policies intact")
      return
    }
    assert.equal(reviews.length, verdicts.length)
    assert.ok(reviews.every((p) => p.includes("DEMO_REQUEST")))
    if (full) {
      assert.match(reviews[0], /Outer Code Mode program/)
      assert.match(results[0], /incomplete or truncated input/)
    } else {
      assert.match(results[0], /Pre-tool review blocked/)
      assert.match(results[1], /Pre-tool review blocked/)
      assert.match(results[2], /Pre-tool review is uncertain/)
      assert.deepEqual(hits, ["/start"])
      for (const name of ["invalid.txt", "uncertain.txt"]) {
        assert.equal(existsSync(join(cwd, name)), profile === "compat", name)
      }
      assert.equal(existsSync(join(cwd, "blocked.txt")), false)
      assert.equal(readFileSync(join(cwd, "allowed.txt"), "utf8"), "demo")
      assert.equal(existsSync(join(cwd, "required.txt")), false)
      assert.equal(existsSync(join(cwd, "hard-deny.txt")), false)
      assert.ok(reviews.some(prompt => prompt.includes("required.txt")))
      assert.ok(reviews.at(-1).includes(wildcard), "the reviewer must see the full Git pattern")
      for (let i = 1; i <= 6; i++) assert.match(results.at(-i), /Pre-tool review blocked/)
      assert.ok(!reviews.some((prompt) => prompt.includes("hard-deny.txt")))
      if (profile === "compat") assert.match(stderr, /pre_tool_review_release/)
      if (profile !== "compat") assert.match(results[3], /Pre-tool review could not run/)
    }
    console.log("PASS", label, reviews.length, "reviews")
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

try {
  await run("strict")
  await run("balanced")
  await run("compat")
  await run("native")
  await run("strict", true)
} finally {
  if (dirname(realpathSync(work)) === realpathSync(base)) rmSync(work, { recursive: true, force: true, maxRetries: 4 })
}
