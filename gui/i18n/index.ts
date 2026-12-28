// The desktop loader can only import modules inside gui/. The server and TUI use these same files.
import { en, type Messages } from "./en.ts"
import { zhHans } from "./zh-Hans.ts"

export type { Messages } from "./en.ts"
export const catalogs = { en, "zh-Hans": zhHans } satisfies Record<string, Messages>
export type Locale = keyof typeof catalogs

// Only exact tags select a catalog. Never guess the script from the contents of a conversation.
export function localeFor(option: unknown, host?: string): Locale {
  const language = typeof option === "string" ? option.trim() : ""
  const tag = !language || language.toLowerCase() === "auto" ? host : language
  return (Object.keys(catalogs) as Locale[]).find(key => key.toLowerCase() === tag?.toLowerCase()) ?? "en"
}

export function messages(option: unknown, host?: string): Messages {
  return catalogs[localeFor(option, host)]
}
