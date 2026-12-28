import type { Entry } from "./rpc.ts"

const RECENT = 20
const SESSIONS = 128
type Row = { order: number; entry: Entry }
type Bucket = { parents: string[]; rows: Row[] }

// Retain each summary only at its source. A parent view merges the newest entries in
// its own subtree, without exposing siblings, tool inputs, paths or model output.
export function reviewHistory(notify: (id: string) => void) {
  const sources = new Map<string, Bucket>()
  let order = 0

  function recent(sessionID: string): Entry[] {
    const merged: Row[] = []
    for (const [id, bucket] of sources) {
      if (id === sessionID) merged.push(...bucket.rows)
      else if (bucket.parents.includes(sessionID)) {
        const subagent = id.slice(-6)
        for (const row of bucket.rows) merged.push({ order: row.order, entry: { ...row.entry, subagent } })
      }
    }
    // Multiple subagents can finish in the same millisecond.
    return merged.sort((a, b) => b.order - a.order).slice(0, RECENT).map(row => row.entry)
  }

  function begin(id: string, parents: string[]) {
    const previous = sources.get(id)
    // A changed/unverified chain must never reassign old reviews to a new parent.
    const same = previous && previous.parents.length === parents.length &&
      parents.every((parent, i) => parent === previous.parents[i])
    const bucket: Bucket = same ? previous : { parents, rows: [] }
    const affected = new Set<string>()
    if (previous && !same) {
      affected.add(id)
      for (const parent of previous.parents) affected.add(parent)
    }
    sources.delete(id)
    if (sources.size >= SESSIONS) {
      const [oldest, expired] = sources.entries().next().value!
      sources.delete(oldest)
      affected.add(oldest)
      for (const parent of expired.parents) affected.add(parent)
    }
    sources.set(id, bucket)
    for (const target of affected) notify(target)

    return (entry: Entry) => {
      // A late model or approval response cannot resurrect a deleted, moved or evicted session.
      if (sources.get(id) !== bucket) return
      bucket.rows.unshift({ entry, order: ++order })
      if (bucket.rows.length > RECENT) bucket.rows.pop()
      notify(id)
      for (const parent of parents) notify(parent)
    }
  }

  function remove(id: string) {
    const affected = new Set<string>()
    for (const [source, bucket] of sources) {
      if (id !== source && !bucket.parents.includes(id)) continue
      sources.delete(source)
      affected.add(source)
      for (const parent of bucket.parents) affected.add(parent)
    }
    for (const target of affected) notify(target)
  }

  return { recent, begin, delete: remove }
}
