import type { Config, ModelRef } from "./index.ts"
import type { Profile, Settings } from "./rpc.ts"
import { modelID } from "./decision.ts"

export type State = { settings: Settings; config?: Config; error?: string; warnings: string[] }
type Effect = Config["onBlock"]
const MAX_TIMER_MS = 2_147_483_647
const lists = ["readOnlyActions", "interactiveActions", "shellActions", "shellVerbs", "gitReadSubcommands"]
const keys = ["profile", "models", "minAllowConfidence", "language", "onBlock", "onUncertain", "onReviewError",
  "allowRelease", "releaseTtlMs", "reviewTimeoutMs", "maxInputChars", "maxSourceChars", "recentUserMessages", "whitelist"]

const PROFILES = {
  strict: { uncertain: "deny", error: "deny", release: false, reads: [] },
  balanced: { uncertain: "ask", error: "deny", release: false, reads: ["read"] },
  compat: { uncertain: "ask", error: "ask", release: true, reads: ["read", "glob", "grep"] },
} satisfies Record<Exclude<Profile, "native">, { uncertain: Effect; error: Effect; release: boolean; reads: string[] }>
const DEFAULT_INTERACTIVE_ACTIONS = ["question"]
export const DEFAULT_SHELL_ACTIONS = ["shell", "bash"]

/** Simple, read-only shell commands. Kept deliberately narrow. */
export const DEFAULT_SHELL_VERBS = [
  "ls",
  "dir",
  "gci",
  "get-childitem",
  "pwd",
  "get-location",
  "gl",
  "cat",
  "gc",
  "get-content",
  "type",
  "get-date",
  "date",
  "whoami",
  "hostname",
  "echo",
  "write-output",
  "write-host",
]

const DEFAULT_GIT_READ_SUBCOMMANDS = [
  "status",
  "diff",
  "log",
  "show",
  "branch",
  "remote",
  "ls-files",
  "rev-parse",
  "describe",
  "shortlog",
  "blame",
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseModelRef(value: unknown): ModelRef | undefined {
  if (typeof value === "string" && value.includes("/")) {
    const slash = value.indexOf("/")
    value = { providerID: value.slice(0, slash), id: value.slice(slash + 1) }
  }
  if (!isRecord(value) || typeof value.providerID !== "string" || typeof value.id !== "string") return
  const providerID = value.providerID.trim()
  const id = value.id.trim()
  const type = value.type
  if (!providerID || !id || providerID.includes("/")) return
  if (type !== undefined && type !== "chat" && type !== "decision") return
  return { providerID, id, ...(type ? { type } : {}) }
}

// Throwing during setup would leave OpenCode running without a permission hook.
// Diagnostics use known field names only. Never echo user-supplied values into logs or RPC.
function invalid(reason: string): State {
  return {
    settings: { profile: "strict", primary: "", fallback: "", minAllowConfidence: 0 },
    error: "Pre-tool review configuration error. " + reason + " Fix the plugin options and reload OpenCode.",
    warnings: [],
  }
}

export function normalizeOptions(raw: unknown, next?: Settings): State {
  if (!isRecord(raw)) return invalid("Expected an options object.")
  const options = raw
  const profile = next?.profile ?? (options.profile === undefined ? "strict" : options.profile)
  if (profile !== "strict" && profile !== "balanced" && profile !== "compat" && profile !== "native") {
    return invalid("Expected profile strict, balanced, compat or native.")
  }
  const warnings: string[] = []
  const models = isRecord(options.models) ? options.models : {}
  function model(key: "primary" | "fallback") {
    const base = parseModelRef(models[key])
    if (!next || (base && next[key] === modelID(base))) return base
    return parseModelRef(next[key])
  }
  const primary = model("primary")
  const fallback = model("fallback")
  const minimum = next?.minAllowConfidence ?? (options.minAllowConfidence === undefined ? 0 : options.minAllowConfidence)
  const validThreshold = typeof minimum === "number" && Number.isFinite(minimum) && minimum >= 0 && minimum <= 1
  const settings: Settings = {
    profile, primary: primary ? modelID(primary) : "", fallback: fallback ? modelID(fallback) : "",
    minAllowConfidence: validThreshold ? minimum : 0,
  }
  // Native needs no reviewer. Do not consult review-only settings for host permissions.
  if (profile === "native") return { settings, warnings }
  if (Object.keys(options).some(key => !keys.includes(key))) return invalid("Unrecognized plugin option.")
  if (!validThreshold) return invalid("Expected minAllowConfidence between 0 and 1.")
  if (!primary) return invalid("Expected a valid models.primary reviewer.")
  if (!fallback && (next ? next.fallback !== "" : models.fallback !== undefined)) {
    return invalid("Expected a valid models.fallback reviewer or no fallback.")
  }

  const defaults = PROFILES[profile]
  const whitelist = options.whitelist === undefined ? {} : options.whitelist
  const validLists = isRecord(whitelist) && Object.keys(whitelist).every(key => lists.includes(key))
  if (!validLists) warnings.push("Invalid whitelist. All shortcuts are disabled.")
  function list(key: string, fallback: string[], lowercase = false): Set<string> {
    if (!validLists) return new Set()
    const value = whitelist[key]
    if (value === undefined) return new Set(fallback)
    if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim())) {
      warnings.push("Invalid whitelist." + key + ". This shortcut list is disabled.")
      return new Set()
    }
    return new Set(value.map(item => lowercase ? item.trim().toLowerCase() : item.trim()))
  }

  function number(key: string, fallback: number, max = Number.MAX_SAFE_INTEGER) {
    const value = options[key]
    if (value === undefined) return fallback
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max) return value
    warnings.push("Invalid " + key + ". Using " + fallback + ".")
    return fallback
  }
  function effect(key: string, fallback: Effect) {
    const value = options[key]
    if (value === undefined) return fallback
    if (value === "deny" || value === "ask") return value
    warnings.push("Invalid " + key + ". Using deny.")
    return "deny"
  }
  const language = typeof options.language === "string" ? options.language.trim() : ""
  if (options.language !== undefined && !language) warnings.push("Invalid language. Using auto.")
  if (options.allowRelease !== undefined && typeof options.allowRelease !== "boolean") {
    warnings.push("Invalid allowRelease. One-time releases are disabled.")
  }
  const config: Config = {
    primary, fallback, minAllowConfidence: minimum, language: language || "auto",
    onBlock: effect("onBlock", "deny"),
    onUncertain: effect("onUncertain", defaults.uncertain),
    onReviewError: effect("onReviewError", defaults.error),
    allowRelease: (options.onBlock === undefined || options.onBlock === "deny") &&
      (options.allowRelease === undefined ? defaults.release : options.allowRelease === true),
    releaseTtlMs: number("releaseTtlMs", 10 * 60 * 1000),
    reviewTimeoutMs: number("reviewTimeoutMs", 60_000, MAX_TIMER_MS),
    maxInputChars: number("maxInputChars", 12_000),
    maxSourceChars: number("maxSourceChars", 4_000),
    recentUserMessages: number("recentUserMessages", 3),
    readOnlyActions: list("readOnlyActions", defaults.reads),
    interactiveActions: list("interactiveActions", DEFAULT_INTERACTIVE_ACTIONS),
    shellActions: list("shellActions", DEFAULT_SHELL_ACTIONS),
    shellVerbs: list("shellVerbs", DEFAULT_SHELL_VERBS, true),
    gitReadSubcommands: list("gitReadSubcommands", DEFAULT_GIT_READ_SUBCOMMANDS, true),
  }
  return { settings, config, warnings }
}
