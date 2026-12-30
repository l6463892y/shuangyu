import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Mode, Progress } from '../types'
import { recall, remember } from './cache'
import { hasChinese, hashOf, isEnglish, maskFences } from './text'
import { translate } from './translate'

const mode = atom({ plugin: 'shuangyu', key: 'mode' } as const, null)
const IDLE: Progress = { prompts: 0, replies: 0, failed: 0 }
const progress = atom({ plugin: 'shuangyu', key: 'progress' } as const, IDLE)
const settled = { plugin: 'shuangyu', key: 'settled' } as const

const MAX_JOBS = 3
/** The waits before each further try; after the last, the person decides. */
const RETRY_MS = [5_000, 30_000]
// A streaming reply is drawn again as it grows: wait until it stops.
const SETTLE_MS = 1500
const PENDING = '*翻译中…*'
const FAILED = '*翻译失败，可点输入框上方的“重试”*'
const PARTLY_FAILED = '*部分内容翻译失败，可点输入框上方的“重试”*'

const SECTION = 'shuangyu:language'
const ENGLISH = `# Language
Always think and reply in English, whatever language earlier messages, files or tool output use. The user's messages are translated into English before you read them, and your replies are translated for the user when displayed, so never switch language to accommodate the user and never mention the translation. Only when the user asks for content in another language (a document, a UI string, a commit message) write that content in that language.`

const MODES: Record<string, Mode> = {
  on: 'zh', zh: 'zh', 开: 'zh', 中文: 'zh',
  both: 'both', 对照: 'both', 双语: 'both',
  off: 'off', 关: 'off',
}
const SAID: Record<Mode, string> = {
  zh: '翻译已开启：只显示中文。',
  both: '翻译已开启：中英对照。',
  off: '翻译已关闭：消息按原文发送，回复不再翻译。从新对话开始，插件不再要求模型用英文回复。',
}
const BAND: Record<Mode, string> = {
  zh: '● 中英翻译：已开启',
  both: '● 中英翻译：对照',
  off: '○ 中英翻译：已关闭',
}
const USAGE = '用法：/zh（开/关）、/zh on、/zh both（中英对照）、/zh off、/zh status'

const isMode = (value: unknown): value is Mode =>
  value === 'zh' || value === 'both' || value === 'off'

type Job = {
  text: string
  /** The transcript rows that show it. */
  rows: Set<string>
  tries: number
  /** The best translation so far, some parts still in English. */
  best: string | null
  hasGivenUp: boolean
}

/** Replies seen and not yet translated. One that is dropped here is forgotten. */
const jobs = new Map<string, Job>()
const queue: string[] = []
let running = 0
let prompts = 0

/** By hash of the text sent: what was typed, not yet drawn, oldest first. */
const undrawn = new Map<string, string[]>()
/** Stands for a prompt sent as it was typed. */
const AS_TYPED = ''

// /clear empties `$.state`, so the choice is read from the store until it is
// back: off must never turn itself on again.
async function modeOf($: EngineInterface): Promise<Mode> {
  const held = await read($, mode)
  if (held !== null) return held
  const saved = await $.store.get('mode').catch(() => undefined)

  return isMode(saved) ? saved : 'zh'
}

async function restore($: EngineInterface): Promise<void> {
  const saved = await modeOf($)
  await update($, mode, held => held ?? saved)
  await report($)
}

async function report($: EngineInterface): Promise<void> {
  const failed = [...jobs.values()].filter(job => job.hasGivenUp).length
  const now: Progress = { prompts, replies: running, failed }
  await update($, progress, () => now)
}

async function redraw($: EngineInterface, hash: string): Promise<void> {
  await $.state.set({ ...settled, id: hash }, await $.clock.now())
}

async function attempt($: EngineInterface, hash: string, job: Job): Promise<void> {
  const { text, isWhole } = await translate($, job.text, 'en-zh')
  if (isWhole && text !== null) {
    jobs.delete(hash)
    void remember($, 'zh', hash, text)
  } else if (jobs.get(hash) === job) {
    job.best = text ?? job.best
    const wait = RETRY_MS[job.tries]
    job.tries += 1
    if (wait === undefined) job.hasGivenUp = true
    else $.clock.after(wait, () => void enqueue($, hash))
  }
  await redraw($, hash)
}

// A render hook may hold its `$` calls 30 seconds at most and may not write
// state, so translation runs from a timer and its state write redraws the row.
async function work($: EngineInterface): Promise<void> {
  if (running >= MAX_JOBS) return
  running += 1
  try {
    for (let hash = queue.shift(); hash !== undefined; hash = queue.shift()) {
      const job = jobs.get(hash)
      if (job === undefined) continue
      await report($)
      await attempt($, hash, job)
    }
  } finally {
    running -= 1
    await report($)
  }
}

async function enqueue($: EngineInterface, hash: string): Promise<void> {
  if (!jobs.has(hash) || queue.includes(hash)) return
  if ((await modeOf($)) === 'off') {
    jobs.delete(hash) // seen again once translation is back on
    return
  }
  queue.push(hash)
  await work($)
}

async function retryFailed($: EngineInterface): Promise<void> {
  for (const [hash, job] of jobs) {
    if (!job.hasGivenUp) continue
    job.hasGivenUp = false
    job.tries = 0
    await redraw($, hash)
    $.clock.after(1, () => void enqueue($, hash))
  }
  await report($)
}

/** Forgets the shorter versions of a reply that has grown in this same row. */
const dropOlder = (row: string, text: string): void => {
  for (const [hash, job] of jobs) {
    if (job.text === text || !text.startsWith(job.text.trimEnd())) continue
    // Another reply with the same opening keeps its own job.
    if (job.rows.delete(row) && job.rows.size === 0) jobs.delete(hash)
  }
}

/** Notes what was typed for a text about to be sent; the answer takes it back. */
async function expect($: EngineInterface, sent: string, typed: string): Promise<() => void> {
  const hash = await hashOf(sent)
  const list = undrawn.get(hash) ?? []
  undrawn.set(hash, [...list, typed])
  // A text sent as typed matters only where a translation reads the same.
  if (typed !== AS_TYPED || (await recall($, 'original', hash)) !== undefined) {
    void remember($, 'original', hash, typed)
  }

  return () => void undrawn.get(hash)?.pop()
}

/** The Chinese typed for this row: two prompts can share one English text. */
async function originalOf(
  $: EngineInterface,
  row: string,
  sent: string,
): Promise<string | undefined> {
  const id = `row-${row}`
  const hash = await hashOf(sent)
  // The row shown while a prompt is on its way is not the one that stays.
  if (row === 'placeholder') return undrawn.get(hash)?.at(-1) || undefined

  const own = await recall($, 'original', id)
  if (own !== undefined) return own || undefined

  const mine = undrawn.get(hash)?.shift()
  if (mine !== undefined) void remember($, 'original', id, mine)

  return (mine ?? (await recall($, 'original', hash))) || undefined
}

async function setMode($: EngineInterface, wanted: Mode): Promise<void> {
  await update($, mode, () => wanted)
  await $.store.set('mode', wanted).catch(() => undefined)
  // The language rule depends on the mode; a new conversation reads it again.
  $.ui.invalidate('prompt.section')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await restore($)
    try {
      await $.command.register({
        name: 'zh',
        description: '中英翻译：开关，或切换中英对照',
        argumentHint: '[on|both|off|status]',
        immediate: true,
      })
    } catch {
      $.ui.toast('/zh 已被其他插件占用，请用输入框上方的翻译开关')
    }

    return next(e)
  })

  // The one event after a /clear, which raises no `session.start`.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.source === 'clear') await restore($)

    return next(e)
  })

  on('command.run', { command: 'zh' }, async ($, e) => {
    const word = e.args.trim().toLowerCase()
    const current = await modeOf($)
    if (word === 'status') return { text: SAID[current], isTextDisplayOnly: true }

    const wanted = word === '' ? (current === 'off' ? 'zh' : 'off') : MODES[word]
    if (wanted === undefined) return { text: USAGE, isTextDisplayOnly: true }

    await setMode($, wanted)

    return { text: SAID[wanted], isTextDisplayOnly: true }
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command !== undefined || e.isMeta) return next(e)

    // Chinese inside a code block alone is code, and goes as it is.
    const isForUs =
      hasChinese(maskFences(e.text).masked) && (await modeOf($)) !== 'off'
    let english: string | null = null
    if (isForUs) {
      prompts += 1
      await report($)
      const translation = await translate($, e.text, 'zh-en')
      prompts -= 1
      await report($)
      if (translation.isWhole) english = translation.text
      if (english === null) $.ui.toast('翻译失败，已发送中文原文')
    }

    // Before `next`: the row may be drawn before it resolves.
    const text = english ?? e.text
    const takeBack = await expect($, text, english === null ? AS_TYPED : e.text)
    const entered = await next({ ...e, text })
    if (entered.drop !== undefined) takeBack()

    return entered
  })

  on('prompt.section', { name: 'env_info_simple' }, async ($, e, next) => {
    const section = await next(e)
    if ((await modeOf($)) === 'off') return section

    return section.text === null
      ? section
      : { ...section, text: `${section.text}\n\n${ENGLISH}` }
  })

  // `prompt.section` only edits sections a prompt already has. Where this one
  // is missing, the rule goes in as a section of its own.
  on('prompt.compose', async ($, e, next) => {
    const { sections } = await next(e)
    if ((await modeOf($)) === 'off') return { sections }
    if (sections.some(one => one.text.includes(ENGLISH))) return { sections }

    return { sections: [...sections, { id: SECTION, text: ENGLISH, scope: 'session' }] }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const shown = await modeOf($)
    const { prompts: sending, replies, failed } = await read($, progress)
    const doing =
      sending > 0
        ? ' · 正在翻译你的消息…'
        : replies > 0
          ? ' · 正在翻译回复…'
          : failed > 0
            ? ` · ${failed} 条回复翻译失败`
            : ''
    const isRetryable = shown !== 'off' && doing !== '' && sending + replies === 0

    return (
      <Box gap="sm">
        <Text dimColor>{BAND[shown] + (shown === 'off' ? '' : doing)}</Text>
        {isRetryable && (
          <Button key="retry" label="重试" onPress={() => retryFailed($)} />
        )}
        {shown !== 'off' && (
          <Button
            key="both"
            label={shown === 'both' ? '只看中文' : '中英对照'}
            onPress={() => setMode($, shown === 'both' ? 'zh' : 'both')}
          />
        )}
        <Button
          key="power"
          label={shown === 'off' ? '开启' : '关闭'}
          onPress={() => setMode($, shown === 'off' ? 'zh' : 'off')}
        />
      </Box>
    )
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const shown = await modeOf($)
    // Asked even when off, so that the row is tied to its own prompt.
    const original = await originalOf($, e.requestId, e.props.text)
    if (shown === 'off' || original === undefined) return next(e)
    const text = shown === 'both' ? `${original}\n\n${e.props.text}` : original

    return next({ ...e, props: { ...e.props, text } })
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const english = e.props.text
    const shown = await modeOf($)
    if (shown === 'off' || !isEnglish(english)) return next(e)

    const show = (text: string) => next({ ...e, props: { ...e.props, text } })
    const hash = await hashOf(english)
    await $.state.get({ ...settled, id: hash }) // redraws this row once translated

    const showBoth = (chinese: string) =>
      shown === 'both' ? `${chinese}\n\n---\n\n${english}` : chinese

    dropOlder(e.requestId, english)
    const chinese = await recall($, 'zh', hash)
    if (chinese !== undefined) return show(showBoth(chinese))

    const job = jobs.get(hash)
    if (job !== undefined) {
      job.rows.add(e.requestId)
      const note = !job.hasGivenUp ? PENDING : job.best === null ? FAILED : PARTLY_FAILED
      return show(`${job.best === null ? english : showBoth(job.best)}\n\n${note}`)
    }
    // Off screen, as most of a resumed conversation is: wait until it is seen.
    if (e.props.onScreen === null) return next(e)

    jobs.set(hash, { text: english, rows: new Set([e.requestId]), tries: 0, best: null, hasGivenUp: false })
    $.clock.after(SETTLE_MS, () => void enqueue($, hash))

    return show(`${english}\n\n${PENDING}`)
  })
}
