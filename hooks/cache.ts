import type { EngineInterface } from 'claude-code'

import { byteSize } from './text'

// `$.store` rejects writes past 4 MiB in all, and is shared by every session.
// Entries sit in numbered segments: a full one is followed by a new one, and
// the oldest is dropped whole. The caps below add up to about 3.2 MB.
type Segment = Record<string, string>
export type Kind = 'zh' | 'original'

const SEGMENT_BYTES = 400_000
const SEGMENTS: Record<Kind, number> = { zh: 6, original: 2 }
const WRITE_TRIES = 6

const memory: Record<Kind, Map<string, string>> = { zh: new Map(), original: new Map() }
let loading: Promise<void> | null = null
let writes: Promise<void> = Promise.resolve()

async function segmentsOf($: EngineInterface, kind: Kind): Promise<number[]> {
  return (await $.store.keys())
    .filter(key => key.startsWith(`${kind}:`))
    .map(key => Number(key.slice(kind.length + 1)))
    .sort((a, b) => a - b)
}

async function load($: EngineInterface): Promise<void> {
  for (const kind of ['zh', 'original'] as const) {
    for (const n of await segmentsOf($, kind)) {
      const segment = (await $.store.get(`${kind}:${n}`)) as Segment | undefined
      for (const [hash, text] of Object.entries(segment ?? {})) {
        if (!memory[kind].has(hash)) memory[kind].set(hash, text)
      }
    }
  }
}

export async function recall(
  $: EngineInterface,
  kind: Kind,
  hash: string,
): Promise<string | undefined> {
  const held = memory[kind].get(hash)
  if (held !== undefined) return held

  loading ??= load($)
  try {
    await loading
  } catch {
    loading = null // unreadable now: ask again next time
  }

  return memory[kind].get(hash)
}

async function persist(
  $: EngineInterface,
  kind: Kind,
  hash: string,
  text: string,
): Promise<void> {
  if (byteSize({ [hash]: text }) > SEGMENT_BYTES) return // kept in memory alone

  for (let i = 0; i < WRITE_TRIES; i += 1) {
    const numbers = await segmentsOf($, kind)
    const last = numbers.at(-1) ?? 0
    const held = await $.store.get(`${kind}:${last}`, { isVersioned: true })
    const grown = { ...((held.value as Segment | undefined) ?? {}), [hash]: text }
    const isFull = byteSize(grown) > SEGMENT_BYTES

    // The condition makes two sessions writing at once both land.
    const { isSet } = isFull
      ? await $.store.set(`${kind}:${last + 1}`, { [hash]: text }, { ifVersion: 0 })
      : await $.store.set(`${kind}:${last}`, grown, { ifVersion: held.version })
    if (!isSet) continue

    if (isFull) {
      const excess = numbers.length + 1 - SEGMENTS[kind]
      for (const n of numbers.slice(0, Math.max(0, excess))) {
        await $.store.delete(`${kind}:${n}`)
      }
    }
    return
  }
}

/** In memory at once; in the store in the background, one write at a time. */
export function remember(
  $: EngineInterface,
  kind: Kind,
  hash: string,
  text: string,
): Promise<void> {
  memory[kind].set(hash, text)
  // A store that cannot be written costs a translation next session, no more.
  writes = writes.then(() => persist($, kind, hash, text)).catch(() => undefined)

  return writes
}
