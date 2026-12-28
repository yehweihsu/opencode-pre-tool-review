import { catalogs, type Locale } from "../gui/i18n/index.ts"

// Portable JSON schemas are consumed directly by the server and the TUI.
export const profiles = ["strict", "balanced", "compat", "native"] as const
export type Profile = typeof profiles[number]
export type ModelOption = { id: string; name: string; type: "chat" | "decision" }
export type Settings = { profile: Profile; primary: string; fallback: string; minAllowConfidence: number }
export type Entry = {
  /** Short origin label on descendant summaries. Never used for routing. */
  subagent?: string
  at: number
  action: string
  result: "allow" | "block" | "uncertain" | "error"
  effect: "allow" | "ask" | "deny"
  model: string
  probability?: number
  confidence?: number
}
export type Status = Settings & {
  sessionID: string
  locale: Locale
  unavailable?: boolean
  error?: string
  warnings: string[]
  custom: boolean
  editable: boolean
  recent: Entry[]
}
export type Change = { sessionID: string; locale?: Locale; key: keyof Settings | "reset"; value: string }
export type ChangeResult = { ok: boolean; message: string }
const locale = { enum: Object.keys(catalogs) }
const sessionID = { type: "string", maxLength: 256 }
const status = {
  type: "object",
  required: ["sessionID", "locale", "profile", "primary", "fallback", "minAllowConfidence", "custom", "editable", "recent", "warnings"],
  properties: {
    sessionID, locale, profile: { enum: profiles }, primary: { type: "string" }, fallback: { type: "string" },
    minAllowConfidence: { type: "number", minimum: 0, maximum: 1 },
    unavailable: { type: "boolean" }, error: { type: "string" }, warnings: { type: "array", items: { type: "string" } },
    custom: { type: "boolean" }, editable: { type: "boolean" },
    recent: { type: "array", items: { type: "object" } },
  },
}

export const ReviewRpc = {
  id: "pre-tool-review",
  methods: {
    status: {
      input: { type: "object", properties: { sessionID, locale }, required: ["sessionID"], additionalProperties: false },
      output: status,
    },
    models: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "array", items: {
        type: "object", properties: { id: { type: "string" }, name: { type: "string" }, type: { enum: ["chat", "decision"] } },
        required: ["id", "name", "type"], additionalProperties: false,
      } },
    },
    change: {
      input: {
        type: "object", additionalProperties: false, required: ["sessionID", "key", "value"],
        properties: {
          locale, sessionID: { ...sessionID, minLength: 1 }, key: { enum: ["profile", "primary", "fallback", "minAllowConfidence", "reset"] },
          value: { type: "string", maxLength: 512 },
        },
      },
      output: { type: "object", required: ["ok", "message"], properties: { ok: { type: "boolean" }, message: { type: "string" } } },
    },
  },
  events: {
    updated: { schema: { type: "object", properties: { sessionID }, required: ["sessionID"], additionalProperties: false } },
  },
} as const

export default ReviewRpc
