import { messages, type Messages } from "../gui/i18n/index.ts"
import type { Config, Ctx, PermissionEvent } from "./index.ts"

const MAX_LEGACY_ENTRIES = 256

function remember<T>(items: Map<string, T>, id: string, entry: T) {
  items.delete(id)
  if (items.size >= MAX_LEGACY_ENTRIES) items.delete(items.keys().next().value!)
  items.set(id, entry)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** A fresh HMAC key per plugin instance. Approvals never outlive the instance, so neither does the key. */
async function createIdKey(): Promise<CryptoKey> {
  const secret = crypto.getRandomValues(new Uint8Array(32))
  return crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
}

/** First 64 bits of HMAC-SHA-256: without the key, an agent cannot compute or collide ids. */
async function keyedHash(key: CryptoKey, text: string): Promise<string> {
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))
  return Array.from(new Uint8Array(signature).subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** JSON with sorted keys, so the same value always hashes the same way. */
function stableStringify(value: unknown): string {
  if (value === undefined) return "undefined"
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? String(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  const record = value as Record<string, unknown>
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
  return `{${entries.join(",")}}`
}

// Compatibility for old V2 hosts with no permission.assert. Only accept the exact, fixed form and
// one structured answer. A free-form question transcript cannot prove what the user selected.
function question(id: string, description: string, t: Messages["legacy"]) {
  return {
    header: t.header,
    question: t.question + " " + description,
    options: [
      { label: `${t.once} [release-request:${id}]`, description: "" },
      { label: t.cancel, description: "" },
    ],
  }
}

async function legacyRelease(ctx: Ctx, ttl: number, t: Messages["legacy"]) {
  const key = await createIdKey()
  const pending = new Map<string, { sessionID: string; description: string; time: number }>()
  const granted = new Map<string, number>()
  function prune() {
    const now = Date.now()
    const expired = (time: number) => now < time || now - time >= ttl
    for (const [id, block] of pending) if (expired(block.time)) pending.delete(id)
    for (const [id, time] of granted) if (expired(time)) granted.delete(id)
  }

  await ctx.tool.hook("execute.after", (event) => {
    if (event.tool !== "question" || event.status !== "completed" || !isRecord(event.input)) return
    const questions = event.input.questions
    if (!Array.isArray(questions) || questions.length !== 1) return
    const item = questions[0]
    if (!isRecord(item) || (item.multiple !== undefined && item.multiple !== false)) return
    const options = item.options
    if (!Array.isArray(options) || options.length !== 2 || !isRecord(options[0])) return
    const label = options[0].label
    const id = typeof label === "string" && / \[release-request:([0-9a-f]{16})\]$/.exec(label)?.[1]
    if (!id) return
    prune()
    const block = pending.get(id)
    if (!block || event.sessionID !== block.sessionID) return
    // The token only locates the challenge. All translated fields must match exactly below.
    const expected = question(id, block.description, t)
    if (item.header !== expected.header || item.question !== expected.question) return
    if (!options.every((opt, i) => isRecord(opt) && opt.label === expected.options[i]?.label && opt.description === "")) return
    const metadata = event.result?.metadata
    const answers = isRecord(metadata) ? metadata.answers : undefined
    if (!Array.isArray(answers) || answers.length !== 1 || !Array.isArray(answers[0])) return
    if (answers[0].length !== 1 || answers[0][0] !== label) return
    pending.delete(id)
    remember(granted, id, Date.now())
  })

  return {
    async identify(event: PermissionEvent, input: unknown, name?: string) {
      return keyedHash(key, stableStringify([
        ctx.location?.project?.id, event.sessionID, event.agent, name, event.action, event.resources, event.metadata, input,
      ]))
    },
    consume(id: string) {
      prune()
      return granted.delete(id)
    },
    offer(id: string, sessionID: string, description: string) {
      prune()
      remember(pending, id, { sessionID, description, time: Date.now() })
      return t.instruction + "\n" +
        JSON.stringify({ questions: [question(id, description, t)] })
    },
  }
}

export async function createLegacyRelease(ctx: Ctx, config?: Config) {
  if (ctx.permission.assert || !config?.allowRelease || config.onBlock !== "deny") return
  return legacyRelease(ctx, config.releaseTtlMs, messages(config.language).legacy)
}
