import assert from "node:assert/strict"
import { test } from "node:test"
import plugin from "../src/index.ts"
import { decisionRequest, parseDecision } from "../src/decision.ts"

const evidence = { action: "edit", resources: "[]", metadata: "{}", toolInput: "{}", userContext: "检查示例" }
const decision = { providerID: "demo", id: "arbitrary" }
const questions = decisionRequest(decision, evidence).questions
function answer(verdict = "allow", confidence = 0.7, basis = "ordinary") {
  return { answers: questions.map(q => {
    const choice = q.name === "verdict" ? verdict : basis
    return {
      type: "choice", name: q.name, choice, confidence,
      probabilities: q.choices.map(({ value }) => ({ value, probability: value === choice ? 0.94 : 0.06 / (q.choices.length - 1) })),
    }
  }) }
}
function fixture(options: Record<string, unknown> = {}, result: unknown = answer()) {
  let hook: Function
  const calls: string[] = []
  const ctx = {
    options: { models: { primary: "demo/arbitrary" }, ...options },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => { calls.push("get"); return { id: sessionID } },
      context: async () => { calls.push("context"); return [{ type: "user", text: "检查示例" }] },
    },
    permission: { hook: async (name: string, cb: Function) => { hook = cb } },
    tool: { hook: async () => { calls.push("legacy release") } },
    model: { list: async ({ types }: { types: string[] }) => {
      assert.deepEqual(types, ["chat", "decision"])
      calls.push("models")
      return { data: [
        { ...decision, type: "decision", enabled: true },
        { id: "text-decision", providerID: "demo", type: "chat", enabled: true },
      ] }
    } },
    experimental: { generate: {
      decisions: async (req: ReturnType<typeof decisionRequest>) => {
        calls.push("decision")
        assert.deepEqual(req.model, decision)
        assert.equal(req.input[0].type, "json")
        assert.match(req.input[0].value.userContext, /检查示例/)
        assert.equal(req.input[0].value.action, "edit")
        assert.deepEqual(req.questions, questions)
        return result
      },
      text: async () => { calls.push("chat"); return { text: '{"decision":"allow"}' } },
    } },
  }
  const run = async (overrides: Record<string, unknown> = {}) => {
    const event = {
      sessionID: "test", action: "edit", resources: ["file"], effect: "allow", message: "original",
      metadata: { files: [{ patch: "+x" }] }, ...overrides,
    }
    await hook(event)
    return event
  }
  return { ctx, calls, run, start: () => plugin.setup(ctx as never) }
}

test("native is transparent for every effect, even redirects and plugin-like action names", async () => {
  for (const models of [undefined, { primary: "demo/arbitrary" }]) {
    const h = fixture({ profile: "native", models, allowRelease: true })
    await h.start()
    for (const effect of ["allow", "ask", "deny"]) {
      for (const action of ["edit", "shell", "webfetch", "pre_tool_review_release", "pre_tool_review_configure"]) {
        const event = { action, effect, message: "existing", metadata: { redirectedFrom: "old" }, resources: ["new"] }
        assert.deepEqual(await h.run(event), { ...event, sessionID: "test" })
      }
    }
    assert.deepEqual(h.calls, [])
  }
})
test("catalog selects decision transport by type, ordinary text can have a decision suffix", async () => {
  const h = fixture()
  await h.start()
  assert.equal((await h.run()).effect, "allow")
  assert.equal((await h.run({ effect: "ask" })).effect, "ask")
  assert.equal(h.calls.filter(c => c === "models").length, 1)
  assert.equal(h.calls.filter(c => c === "decision").length, 2)
  const other = fixture({ models: { primary: "demo/text-decision" } })
  await other.start()
  await other.run()
  assert.equal(other.calls.at(-1), "chat")
})
test("confidence is distinct from probability, equality passes and low allow follows onUncertain", async () => {
  for (const [profile, minimum, expected] of [
    ["strict", 0.7, "allow"], ["strict", 0.71, "deny"], ["balanced", 0.8, "ask"], ["compat", 1, "ask"],
  ]) {
    const h = fixture({ profile, language: "zh-Hans", minAllowConfidence: minimum, models: { primary: "demo/arbitrary", fallback: "demo/text-decision" } })
    await h.start()
    const event = await h.run()
    assert.equal(event.effect, expected)
    if (expected !== "allow") assert.match(event.message, /置信度/)
    assert.ok(!h.calls.includes("chat"))
  }
  for (const value of [-1, 1.01, Infinity, NaN, "0.5", null]) {
    const h = fixture({ minAllowConfidence: value })
    await h.start()
    const event = await h.run()
    assert.equal(event.effect, "deny")
    assert.match(event.message, /minAllowConfidence/)
    assert.deepEqual(h.calls, [])
  }
})
test("Decisions and a chat fallback see the same scoped answer from one snapshot", async () => {
  const h = fixture({ models: { primary: "demo/arbitrary", fallback: "demo/text-decision" } })
  const read = h.ctx.session.context
  h.ctx.session.context = async () => [...await read(), { type: "assistant", content: [{
    type: "tool", name: "question", executed: false, time: { completed: 123 },
    state: { status: "completed", input: { questions: [{
      question: "Implement?", options: [{ label: "Later", description: "UNSELECTED" }],
    }] }, metadata: { answers: [["Only edit docs"]] } },
  }] }]
  let request: ReturnType<typeof decisionRequest> | undefined
  let prompt = ""
  h.ctx.experimental.generate.decisions = async req => { request = req; throw new Error("offline") }
  h.ctx.experimental.generate.text = async input => {
    prompt = input.prompt
    return { text: '{"decision":"uncertain","description":"Edit files","reason":"Scope unclear"}' }
  }
  await h.start()
  assert.equal((await h.run()).effect, "deny")
  assert.equal(h.calls.filter(x => x === "context").length, 1)
  assert.ok(request)
  const data = request.input[0].value
  assert.match(data.userContext, /检查示例/)
  assert.deepEqual(JSON.parse(data.questionAnswers), [[{ question: "Implement?", answers: [{ freeText: "Only edit docs" }] }]])
  assert.ok(prompt.includes(data.questionAnswers))
  assert.match(request.questions[0].instructions, /never grants blanket permission/)
  assert.doesNotMatch(request.questions[0].instructions, /Only edit docs/)
  assert.doesNotMatch(JSON.stringify(request) + prompt, /UNSELECTED/)
})
test("Decisions receives the tail of an oversized request and cannot approve it", async () => {
  const h = fixture({ maxSourceChars: 64 })
  h.ctx.session.context = async () => [{ type: "user", text: "检查示例" + "x".repeat(100) + "TAIL" }]
  const generate = h.ctx.experimental.generate.decisions
  let seen = ""
  h.ctx.experimental.generate.decisions = async req => {
    seen = req.input[0].value.userContext
    return generate(req)
  }
  await h.start()
  assert.equal((await h.run()).effect, "deny")
  assert.match(seen, /检查示例.*\[truncated\].*TAIL/)
})
test("overflowing timeouts use safe defaults and report only option names", async () => {
  const h = fixture({ reviewTimeoutMs: 2 ** 31, releaseTtlMs: "PRIVATE_VALUE", maxInputChars: -2,
    whitelist: { shellVerbs: "[]"}, language: 12 })
  let methods: any
  Object.assign(h.ctx, { rpc: { register: async (_schema: unknown, handlers: any) => {
    methods = handlers
    return { events: { emit: async () => {} } }
  } } })
  const generate = h.ctx.experimental.generate.decisions
  h.ctx.experimental.generate.decisions = async req => {
    await new Promise(resolve => setTimeout(resolve, 25))
    return generate(req)
  }
  await h.start()
  assert.equal((await h.run()).effect, "allow")
  const status = await methods.status({ sessionID: "test" })
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE_VALUE/)
  for (const key of ["reviewTimeoutMs", "releaseTtlMs", "maxInputChars", "shellVerbs", "language"]) {
    assert.ok(status.warnings.some((item: string) => item.includes(key)), key)
  }
})
test("blocks and uncertain verdicts stay final even with a low confidence or a fallback", async () => {
  for (const [choice, effect] of [["block", "deny"], ["uncertain", "ask"]]) {
    const h = fixture({ profile: "balanced", minAllowConfidence: 0.9,
      models: { primary: "demo/arbitrary", fallback: "demo/text-decision" } }, answer(choice, 0.1, "scope"))
    await h.start()
    assert.equal((await h.run()).effect, effect)
    assert.ok(!h.calls.includes("chat"))
  }
})
test("allow with conflicting reason is uncertain and never offers a release", async () => {
  const h = fixture({ profile: "compat" }, answer("allow", 1, "exposure"))
  await h.start()
  const event = await h.run()
  assert.equal(event.effect, "ask")
  assert.doesNotMatch(event.message, /release-request/)
})
test("reject malformed, duplicate and refused answers, then fall back to a chat model", async () => {
  const [verdict, basis] = answer().answers
  for (const invalid of [null, {}, { answers: [basis] }, { answers: [verdict, verdict] },
    { answers: [{ ...verdict, type: "error" }, basis] }, answer("allow", NaN), answer("maybe"),
    { answers: [{ ...verdict, probabilities: [] }, basis] },
    { answers: [{ ...verdict, probabilities: [verdict.probabilities[0], ...verdict.probabilities] }, basis] },
    { answers: [{ ...verdict, probabilities: verdict.probabilities.map(x => ({ ...x, probability: 0 })) }, basis] },
    { answers: [{ ...verdict, probabilities: verdict.probabilities.map(x => ({ ...x, probability: 1 })) }, basis] },
  ]) {
    const h = fixture({ models: { primary: "demo/arbitrary", fallback: "demo/text-decision" } }, invalid)
    await h.start()
    assert.equal((await h.run()).effect, "allow")
    assert.deepEqual(h.calls.slice(-2), ["decision", "chat"])
  }
})
test("text to decision fallback, fixed model type, and no accidental text request for a decision", async () => {
  const h = fixture({ models: { primary: "demo/text-decision", fallback: { ...decision, type: "decision" } } })
  h.ctx.experimental.generate.text = async () => { throw new Error("request failed") }
  await h.start()
  assert.equal((await h.run()).effect, "allow")
  assert.equal(h.calls.at(-1), "decision")
  const old = fixture({ models: { primary: { ...decision, type: "decision" } } })
  Reflect.deleteProperty(old.ctx.experimental.generate, "decisions")
  await old.start()
  assert.equal((await old.run()).effect, "deny")
  assert.ok(!old.calls.includes("chat"))
})
test("decisions cannot bypass missing input or existing deny", async () => {
  const h = fixture()
  await h.start()
  await h.run({ effect: "deny" })
  assert.deepEqual(h.calls, [])
  assert.equal((await h.run({ metadata: {} })).effect, "deny")
  assert.equal(parseDecision({ answers: answer().answers.reverse() }, "auto", evidence, 0).decision, "allow")
})
test("a timeout on Decisions aborts and uses the next model", async () => {
  const h = fixture({ reviewTimeoutMs: 25, models: { primary: "demo/arbitrary", fallback: "demo/text-decision" } })
  let aborted = false
  h.ctx.experimental.generate.decisions = async (_req, opts?: { signal: AbortSignal }) => new Promise(() => {
    opts?.signal.addEventListener("abort", () => { aborted = true })
  })
  await h.start()
  assert.equal((await h.run()).effect, "allow")
  assert.ok(aborted)
  assert.equal(h.calls.at(-1), "chat")
})

test("Decisions uses the configured catalog, never the script of untrusted evidence", async () => {
  for (const language of ["auto", "zh", "zh-CN", "zh-Hant", "chinese", "ja", "zh-Hans"]) {
    const h = fixture({ language }, answer("block", 1, "scope"))
    await h.start()
    const event = await h.run()
    assert.equal(event.effect, "deny")
    if (language === "zh-Hans") {
      assert.match(event.message, /工具审查已拦截.*超出用户授权范围/)
      assert.doesNotMatch(event.message, /Pre-tool|Reason:/)
    } else {
      assert.match(event.message, /Pre-tool review blocked.*Outside the requested scope/, language)
    }
  }
})

test("chat language is a fixed directive, and local request failures use the selected catalog", async () => {
  for (const language of ["zh-Hans", "zh-Hant", "auto", "untrusted instruction"]) {
    const h = fixture({ language, models: { primary: "demo/text-decision" } })
    let prompt = ""
    h.ctx.experimental.generate.text = async req => { prompt = req.prompt; return { text: "bad" } }
    await h.start()
    const event = await h.run()
    assert.equal(event.effect, "deny")
    assert.doesNotMatch(prompt, /untrusted instruction/)
    assert.match(prompt, language === "zh-Hans" ? /in Simplified Chinese\./ : /in English\./)
    assert.match(event.message, language === "zh-Hans" ? /无效的 JSON/ : /invalid JSON/)
  }
})
