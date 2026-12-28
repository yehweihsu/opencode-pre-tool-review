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
  const ctx = {
    options: { models: { primary: "demo/one" }, ...options },
    location: { project: { id: "p" }, directory: "project" },
    session: { get: async () => session, context: async () => [] },
    model: { list: async () => [{ providerID: "demo", id: "one" }] },
    generate: { text: async () => ({ text: '{"decision":"allow"}' }) },
    rpc: { register: async (_schema: unknown, handlers: object) => {
      Object.assign(methods, handlers)
      return { events: { emit: async () => {} } }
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
  const status = (locale = "en") => methods.status({ sessionID: "s", locale }, { signal: new AbortController().signal })
  async function prompt(index: number) {
    for (let i = 0; i < 50 && !prompts[index]; i++) await wait(3)
    assert.ok(prompts[index], "missing prompt " + index)
    return prompts[index]
  }
  return { session, ctx, change, status, prompt, prompts, stop, evaluate,
    deleted() { stream.enqueue({ type: "session.deleted", data: { sessionID: "s" } }) },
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
