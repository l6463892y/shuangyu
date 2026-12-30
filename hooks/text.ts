// Pure text work: what to translate, what to protect, where to cut.

const HAN = /\p{Script=Han}/gu
// A fence may open right after quote and list marks: `> - ```js`. It closes on
// a line of its own, where a list mark would start a new item instead.
const OPENING =
  /^((?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])))*[ \t]*)(`{3,}(?!.*`)|~{3,})/
const CLOSING = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*$/
const CHUNK_CHARS = 4000

const count = (text: string, pattern: RegExp): number =>
  text.match(pattern)?.length ?? 0

export const hasChinese = (text: string): boolean => count(text, HAN) > 0

/** Swaps each fenced block for a `⟦CODE0⟧` mark, so no model ever sees it. */
export const maskFences = (text: string): { masked: string; blocks: string[] } => {
  const out: string[] = []
  const blocks: string[] = []
  let open: { mark: string; prefix: string; lines: string[] } | null = null

  const close = (): void => {
    if (open === null) return
    out.push(`${open.prefix}⟦CODE${blocks.length}⟧`)
    blocks.push(open.lines.join('\n').slice(open.prefix.length))
    open = null
  }

  for (const line of text.split('\n')) {
    if (open === null) {
      const opening = OPENING.exec(line)
      if (opening === null) out.push(line)
      else open = { prefix: opening[1]!, mark: opening[2]!, lines: [line] }
      continue
    }

    open.lines.push(line)
    const mark: string | undefined = CLOSING.exec(line)?.[1]
    const isClosing =
      mark !== undefined && mark[0] === open.mark[0] && mark.length >= open.mark.length

    if (isClosing) close()
  }

  // A fence nobody closed runs to the end, as Markdown reads it.
  close()

  return { masked: out.join('\n'), blocks }
}

export const unmaskFences = (text: string, blocks: readonly string[]): string =>
  text.replace(/⟦CODE(\d+)⟧/g, (mark, n) => blocks[Number(n)] ?? mark)

// Chinese runs on without spaces, so where a path ends is a guess. A name that
// starts in Chinese (`/报告`) is read to its end; Chinese after a Latin name
// (`/tmp/demo然后`) is the sentence going on, unless an extension follows it
// (`/tmp/v2报告.md`). A wrong guess fails the check; it never lets a change by.
const LATIN = String.raw`[\w.@%+~$-]`
const WIDE = String.raw`[^\x00-\x7F\p{P}\p{S}\p{Z}\p{C}]`
const ANY = `(?:${LATIN}|${WIDE})`
const NAME = `(?:${WIDE}${ANY}*|${LATIN}+)`
const LAST = `(?:${WIDE}${ANY}*|(?![\\w@%+~$-]*\\.\\w)[\\w-]+(?![和与或及、到])${WIDE}+${ANY}*\\.\\w+|${LATIN}+)`

const URL_PATTERN = new RegExp(
  String.raw`\b[a-z][a-z0-9+.-]*:\/\/(?:[\w\-.~:\/?#@!$&*+,;=%]|(?<=[\/=&?#_.%-])${WIDE}+)+`,
  'giu',
)
const PATH_PATTERN = new RegExp(
  [
    // C:\work\demo.txt, \\server\share
    String.raw`(?<![A-Za-z0-9])(?:[A-Za-z]:[\\/]+|\\\\)(?:${NAME}[\\/]+)*${LAST}?`,
    // /etc/hosts, ~/.zshrc, ../a, ..\a
    String.raw`(?<![\w.\/\\~-])(?:(?:~|\.{1,2})[\\/]|\/)(?:${NAME}[\\/])*${LAST}`,
    // src/app/main.ts, src\app\main.ts
    String.raw`(?<![\w.\/\\~-])[\w@-]+(?:[\\/]${NAME})*[\\/](?:${WIDE}${ANY}*|${LATIN}*)\.\w+`,
  ].join('|'),
  'gu',
)

/** Code spans, URLs, paths and fence marks: each must survive word for word. */
export const literalsOf = (text: string): string[] => {
  const found = new Set<string>()

  const rest = text
    .replace(/⟦CODE\d+⟧/g, mark => (found.add(mark), ' '))
    .replace(/(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g, span => (found.add(span), ' '))
    .replace(URL_PATTERN, url => (found.add(url.replace(/[.,;:!?*]+$/, '')), ' '))

  for (const { 0: match, index } of rest.matchAll(PATH_PATTERN)) {
    const path = match.replace(/\.+$/, '')
    // `开/off` is a choice of words; `删除/tmp/demo` and `文档/报告.md` are paths.
    const isChoice =
      /^\/[^/.]+$/.test(path) && hasChinese(rest[index - 1] ?? '')
    if (!isChoice) found.add(path)
  }

  return [...found]
}

/**
 * True when a translation holds the very literals of its source: none lost, and
 * no path or URL changed into another (`/tmp/demo` to `/tmp/demo.bak`).
 */
export const keepsLiterals = (source: string, result: string): boolean => {
  const isSpan = (one: string) => one.startsWith('`')
  const bare = (one: string) => one.replace(/^`+ ?| ?`+$/g, '')
  const before = literalsOf(source)
  const after = literalsOf(result)
  const known = new Set(before.map(bare))
  // A mark said twice is the model talking about it, not translating.
  const marks = (text: string) => (text.match(/⟦CODE\d+⟧/g) ?? []).join()

  return (
    marks(source) === marks(result) &&
    // A path may gain backticks on the way; code may not lose its own.
    before.every(one =>
      after.some(other => other === one || (!isSpan(one) && bare(other) === one)),
    ) && after.every(one => isSpan(one) || known.has(one))
  )
}

/** True for a reply worth translating: it has English prose and is not Chinese already. */
export const isEnglish = (text: string): boolean => {
  let prose = maskFences(text).masked
  for (const literal of literalsOf(prose)) prose = prose.split(literal).join(' ')
  const words = count(prose, /[A-Za-z]{2,}/g)

  return words > 0 && count(prose, HAN) < words
}

// Words of English prose that commands, names and flags seldom hold.
const PROSE_WORDS =
  /\b(?:the|an?|is|are|was|were|be|been|to|of|in|on|at|by|with|from|it|its|this|that|these|those|you|your|we|i|and|or|but|if|when|then|not|no|can|will|has|have|had|do|does|as|so|there|here|all|than|now)\b/gi

/** True when a "translation" kept the English prose it was given. */
export const isLeftInEnglish = (source: string, result: string): boolean => {
  const proseWords = (text: string): number => {
    let prose = text.replace(/"[^"\n]*"/g, ' ')
    for (const literal of literalsOf(prose)) prose = prose.split(literal).join(' ')
    return count(prose, PROSE_WORDS)
  }
  const before = proseWords(source)
  const after = proseWords(result)

  // A command quoted in the text may keep a word or two of its own.
  return hasChinese(result) ? after >= 3 && after > before * 0.5 : before > 0 && after > 0
}

/** Cuts at blank lines, then lines, then anywhere; the pieces join back exactly. */
export const splitText = (text: string, limit = CHUNK_CHARS): string[] => {
  const cut = (piece: string, separators: readonly RegExp[]): string[] => {
    if (piece.length <= limit) return [piece]
    const [separator, ...finer] = separators

    if (separator === undefined) {
      const out: string[] = []
      let rest = [...piece]
      while (rest.length > 0) {
        out.push(rest.slice(0, limit / 2).join(''))
        rest = rest.slice(limit / 2)
      }
      return out
    }

    const chunks: string[] = []
    let chunk = ''
    for (const part of piece.split(separator).flatMap(one => cut(one, finer))) {
      if (chunk !== '' && chunk.length + part.length > limit) {
        chunks.push(chunk)
        chunk = ''
      }
      chunk += part
    }

    return [...chunks, chunk]
  }

  return cut(text, [
    /(?<=\n[ \t]*\n)(?![ \t]*\n)/,
    /(?<=\n)/,
    /(?<=[。！？；]|[.!?;] )/,
  ]).filter(piece => piece !== '')
}

export const hashOf = async (text: string): Promise<string> => {
  const bytes = new TextEncoder().encode(text.trim())
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))

  return [...digest.slice(0, 12)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export const byteSize = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length
