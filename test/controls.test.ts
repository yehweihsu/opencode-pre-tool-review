import assert from "node:assert/strict"
import { test } from "node:test"
import { setTimeout as wait } from "node:timers/promises"
import plugin from "../src/index.ts"

// The fake host deliberately does not honour cancellation of get(), list() or assert().
async function host(options: Record<string, unknown> = {}) {
  const session = { id: "s", projectID: "p", location: { directory: "project" } }
  let stream!: ReadableStreamDefaultController
  const events = new ReadableStream({ start(controller) { stream = controller } })
  const methods: Record<string, Function> = {}
  let evaluate!: Function
  const prompts: any[] = []
  const updates: string[] = []
  const ctx = {
    options: { models: { primary: "demo/one" }, ...options },
    location: { project: { id: "p" }, directory: "project" },
    session: { get: async () => session, context: async () => [] },
    model: { list: async () => [{ providerID: "demo", id: "one" }] },
    generate: { text: async () => ({ text: '{"decision":"allow"}' }) },
    rpc: { register: async (_schema: unknown, handlers: object) => {
      Object.assign(methods, handlers)
      return { events: { emit: async (_key: string, data: { sessionID: string }) => { updates.push(data.sessionID) } } }
    } },
    event: { subscribe({ signal }: { signal: AbortSignal }) {
      signal.addEventListener("abort", () => stream.close())
      return events
    } },
    permission: {
      hook: async (_name: string, fn: Function) => { evaluate = fn },
      assert: async (input: any) => {
        const ev = { ...input, effect: "allow" }
        await evaluate(ev)
        assert.equal(ev.effect, "ask")
        const id = "req-" + input.metadata.reviewID
        stream.enqueue({ type: "permission.asked", data: { id, ...input } })
        const pending = Promise.withResolvers<void>()
        prompts.push({ ...pending, input, message: ev.message, approve() {
          stream.enqueue({ type: "permission.replied", data: { requestID: id, sessionID: "s", reply: "once" } })
        } })
        return pending.promise
      },
    },
  }
  const stop = await plugin.setup(ctx as never)
  function change(value: string, signal = new AbortController().signal, key = "profile", locale = "en") {
    return methods.change({ sessionID: "s", key, value, locale }, { signal })
  }
  const status = (locale = "en", sessionID = "s") => methods.status({ sessionID, locale }, { signal: new AbortController().signal })
  async function prompt(index: number) {
    for (let i = 0; i < 50 && !prompts[index]; i++) await wait(3)
    assert.ok(prompts[index], "missing prompt " + index)
    return prompts[index]
  }
  return { session, ctx, change, status, prompt, prompts, stop, evaluate,
    updates,
    deleted(sessionID = "s") { stream.enqueue({ type: "session.deleted", data: { sessionID } }) },
    moved(sessionID: string) { stream.enqueue({ type: "session.moved", data: { sessionID } }) },
  }
}

for (const stage of ["lookup", "model list", "host assertion", "late reply", "early reply"]) {
  test("cancelling during " + stage + " frees the lock and invalidates the original approval", { timeout: 3000 }, async () => {
    const h = await host()
    try {
      const controller = new AbortController()
      const lookup = h.ctx.session.get
      const list = h.ctx.model.list
      const hold = Promise.withResolvers<void>()
      if (stage === "lookup") h.ctx.session.get = async () => { await hold.promise; return h.session }
      if (stage === "model list") h.ctx.model.list = async () => { await hold.promise; return list() }
      const old = stage === "model list" ? h.change("demo/one", controller.signal, "fallback")
        : h.change("native", controller.signal)
      if (stage === "lookup" || stage === "model list") await wait(5)
      else {
        const first = await h.prompt(0)
        if (stage === "late reply") first.resolve()
        if (stage === "early reply") first.approve()
        await wait(5)
      }
      assert.match((await h.change("compat")).message, /awaiting confirmation/)
      controller.abort()
      assert.match((await Promise.race([old, wait(350, { message: "still locked" })])).message, /cancelled/)
      h.ctx.session.get = lookup
      h.ctx.model.list = list
      const index = h.prompts.length
      const fresh = h.change("balanced", undefined, "profile", "zh-Hans")
      const current = await h.prompt(index)
      assert.match(current.message, /仅修改当前会话.*均衡/)
      hold.resolve()
      if (index) {
        const first = h.prompts[0]
        first.approve()
        first.resolve()
        const stale = { ...first.input, effect: "allow" }
        await h.evaluate(stale)
        assert.equal(stale.effect, "deny")
      }
      await wait(5)
      assert.equal(h.prompts.length, index + 1)
      assert.equal((await h.status()).profile, "strict")
      assert.match((await h.change("compat")).message, /awaiting confirmation/)
      current.approve()
      current.resolve()
      assert.equal((await fresh).ok, true)
      assert.equal((await h.status()).profile, "balanced")
    } finally { h.stop() }
  })
}

test("pre-cancelled requests, deletion and plugin disposal cannot leave a pending change", { timeout: 2000 }, async () => {
  const h = await host()
  assert.equal((await h.change("native", AbortSignal.abort())).ok, false)
  assert.equal(h.prompts.length, 0)
  const first = h.change("native")
  await h.prompt(0)
  h.deleted()
  assert.equal((await first).ok, false)
  const second = h.change("balanced")
  await h.prompt(1)
  h.stop()
  assert.equal((await second).ok, false)
  assert.equal((await h.status()).custom, false)
})

test("status and change require a live session in the instance's project and directory", async () => {
  const h = await host()
  try {
    await h.evaluate({ sessionID: "s", action: "read", effect: "allow", resources: ["test.txt"] })
    assert.equal((await h.status()).recent.length, 1)
    for (const result of [undefined, { ...h.session, id: "another" }, { ...h.session, projectID: "different" },
      { ...h.session, location: { directory: "elsewhere" } }]) {
      h.ctx.session.get = async () => {
        if (!result) throw new Error("PRIVATE_HOST_FAILURE")
        return result
      }
      const state = await h.status()
      assert.equal(state.unavailable, true)
      assert.equal(state.editable, false)
      assert.deepEqual(state.recent, [])
      assert.equal(state.primary, "")
      assert.doesNotMatch(JSON.stringify(state), /PRIVATE_HOST_FAILURE|demo|test.txt/)
      assert.equal((await h.change("native")).ok, false)
    }
    assert.equal(h.prompts.length, 0)
  } finally { h.stop() }
})

test("configuration diagnostics follow the requesting locale unless the server has an explicit language", async () => {
  for (const language of ["auto", "zh-Hans", "zh-TW"]) {
    const h = await host({ language, reviewTimeoutMs: 0 })
    try {
      const [zh, en] = await Promise.all([h.status("zh-Hans"), h.status("en")])
      assert.match(zh.warnings[0], language === "zh-TW" ? /Invalid/ : /无效/)
      assert.match(en.warnings[0], language === "zh-Hans" ? /无效/ : /Invalid/)
    } finally { h.stop() }
  }
})

test("history merges only a verified subtree in completion order with independent limits and updates", async () => {
  const h = await host()
  try {
    const parents = { "child-123456": "s", "leaf-000001": "child-123456", "sibling-456789": "s" }
    h.ctx.session.get = async ({ sessionID }) => ({ ...h.session, id: sessionID, parentID: parents[sessionID] })
    const recent = async (id: string) => (await h.status("en", id)).recent
    const review = async (sessionID: string, action: string) =>
      h.evaluate({ sessionID, action, effect: "allow", resources: ["PRIVATE.txt"] })
    await review("leaf-000001", "read")
    assert.deepEqual(h.updates, ["leaf-000001", "child-123456", "s"])
    await review("s", "grep")
    await review("child-123456", "glob")
    await review("sibling-456789", "read")
    const root = await recent("s")
    assert.deepEqual(root.map(row => [row.action, row.subagent]),
      [["read", "456789"], ["glob", "123456"], ["grep", undefined], ["read", "000001"]])
    assert.doesNotMatch(JSON.stringify(root), /leaf-|sibling-|child-|PRIVATE/)
    assert.deepEqual((await recent("child-123456")).map(row => row.subagent), [undefined, "000001"])
    assert.deepEqual((await recent("leaf-000001")).map(row => row.subagent), [undefined])
    assert.equal((await recent("sibling-456789")).length, 1)
    for (let i = 0; i < 21; i++) await review("sibling-456789", "read")
    assert.equal((await recent("s")).length, 20)
    assert.equal((await recent("sibling-456789")).length, 20)
    assert.equal((await recent("child-123456")).length, 2)
    h.deleted("sibling-456789")
    await wait(0)
    assert.equal((await recent("s")).length, 3)
    h.moved("child-123456")
    await wait(0)
    assert.equal((await recent("s")).length, 1)
    assert.deepEqual(await recent("leaf-000001"), [])
  } finally { h.stop() }
})

test("an unresolved, cyclic or cross-location parent chain never republishes child history", async () => {
  const h = await host()
  try {
    for (const bad of [null, { parentID: "child" }, { id: "different" }, { projectID: "other" },
      { location: { directory: "other" } }]) {
      h.ctx.session.get = async ({ sessionID: id }) => {
        if (id === "s") return h.session
        if (id === "child") return { ...h.session, id, parentID: "middle" }
        if (!bad) throw new Error("Unavailable")
        return { ...h.session, id, parentID: "s", ...bad }
      }
      await h.evaluate({ sessionID: "child", action: "read", effect: "allow", resources: ["demo"] })
      assert.deepEqual((await h.status()).recent, [])
      assert.deepEqual((await h.status("en", "middle")).recent, [])
    }
    assert.ok(h.updates.every(id => id === "child"))
    h.ctx.session.get = async ({ sessionID: id }) => ({ ...h.session, id, parentID: id === "s" ? undefined : "s" })
    h.ctx.generate.text = async () => { throw new Error("PRIVATE") }
    await h.evaluate({ sessionID: "child", action: "read", effect: "allow", resources: ["demo"] })
    const { recent } = await h.status()
    assert.equal(recent.length, 1)
    assert.equal(recent[0].result, "error")
    assert.doesNotMatch(JSON.stringify(recent), /PRIVATE/)
  } finally { h.stop() }
})

test("a late subagent verdict cannot restore removed history or overwrite a new review", async () => {
  const h = await host()
  try {
    h.ctx.session.get = async ({ sessionID: id }) => ({ ...h.session, id, parentID: id === "s" ? undefined : "s" })
    const started = Promise.withResolvers<void>()
    const hold = Promise.withResolvers<void>()
    const generate = h.ctx.generate.text
    h.ctx.generate.text = async () => { started.resolve(); await hold.promise; return generate() }
    const pending = h.evaluate({ sessionID: "child", action: "read", effect: "allow", resources: ["demo"] })
    await started.promise
    h.deleted("child")
    await wait(0)
    h.ctx.generate.text = generate
    await h.evaluate({ sessionID: "child", action: "glob", effect: "allow", resources: ["demo"] })
    hold.resolve()
    await pending
    assert.deepEqual((await h.status()).recent.map(row => row.action), ["glob"])
  } finally { h.stop() }
})
