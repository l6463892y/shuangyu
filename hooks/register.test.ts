import { expect, mock, test } from 'claude-code/testing'
import type { ModelCompleteResult, On, RenderSurface } from 'claude-code'

const USAGE = {
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
}
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

/** Stands for haiku: `answer` maps the source to its translation, null fails. */
const haiku = (on: On, answer: (source: string) => string | null): string[] => {
  const asked: string[] = []
  on('model.complete', (_, e) => {
    const source = /<source>\n([\s\S]*)\n<\/source>/.exec(e.prompt)![1]!
    asked.push(source)
    const text = answer(source)
    const value: ModelCompleteResult =
      text === null
        ? { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: USAGE }
        : { isAnswered: true, text, usage: USAGE }
    return { value }
  })
  return asked
}

const engine = (on: On, entries: Record<string, unknown> = {}) => {
  const toasts: string[] = []
  const store = new Map(Object.entries(entries))
  const versions = new Map<string, number>()
  const versionOf = (key: string) => versions.get(key) ?? (store.has(key) ? 1 : 0)
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.get', (_, e) => ({ value: store.get(e.key), version: versionOf(e.key) }))
  on('store.set', (_, e) => {
    const isSet = e.ifVersion === undefined || e.ifVersion === versionOf(e.key)
    if (isSet) {
      versions.set(e.key, versionOf(e.key) + 1)
      store.set(e.key, e.value)
    }
    return { value: { isSet, version: versionOf(e.key) } }
  })
  on('store.delete', (_, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  const clock = mock.clock(on, { now: 1000 })
  on('command.register', () => ({ value: { command: 'zh' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text ?? '')
    return { value: undefined }
  })
  return { clock, store, toasts }
}

const START = { cwd: '/', surface: 'desktop', isInteractive: true } as const
const reply = (text: string, surface: RenderSurface = 'desktop') =>
  ({
    plugin: 'shuangyu', component: 'AssistantMessage', requestId: `m-${text.length}`,
    surface, props: { text, isFirstOfReply: true },
  }) as const
const prompt = (text: string, surface: RenderSurface = 'desktop') =>
  ({
    plugin: 'shuangyu', component: 'UserMessage', requestId: 'u1', surface,
    props: { text, origin: { kind: 'composer' }, isExpanded: true },
  }) as const
const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' } }) as const

/** What the engine is asked to draw: the props that reach the bottom. */
const drawn = (on: On): string[] => {
  const texts: string[] = []
  on('ui.render', ($, e, next) => {
    if (e.component === 'AssistantMessage' || e.component === 'UserMessage') {
      texts.push(e.props.text)
    }
    return next(e)
  })
  return texts
}

test('a Chinese prompt goes out in English and is shown in Chinese', async ($, on) => {
  engine(on)
  const asked = haiku(on, () => 'Fix the crash in `main.ts`')
  const texts = drawn(on)

  const sent = await $.prompt.submit(typed('修复 `main.ts` 的崩溃'))
  expect(sent.text).toBe('Fix the crash in `main.ts`')
  expect(asked).toEqual(['修复 `main.ts` 的崩溃'])

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(prompt(sent.text!, surface))
    expect(texts.at(-1)).toBe('修复 `main.ts` 的崩溃')
    await ui.unmount()
  }
})

test('code blocks never reach the translator', async ($, on) => {
  engine(on)
  const asked = haiku(on, source => source.replace('解释', 'Explain'))
  const code = '```py\nprint("你好")\n```'

  const sent = await $.prompt.submit(typed(`解释\n\n${code}`))
  expect(sent.text).toBe(`Explain\n\n${code}`)
  expect(asked[0]).not.toContain('print')
  expect((await $.prompt.submit(typed(code))).text).toBe(code)
  expect(asked.length).toBe(1)
})

test('English prompts are left alone', async ($, on) => {
  engine(on)
  const asked = haiku(on, () => 'never')
  expect((await $.prompt.submit(typed('fix it'))).text).toBe('fix it')
  expect(asked).toEqual([])
})

test('a failed or mangled translation sends the original with a toast', async ($, on) => {
  const { toasts } = engine(on)
  haiku(on, source => (source.includes('路径') ? 'the path is gone' : null))

  expect((await $.prompt.submit(typed('修复'))).text).toBe('修复')
  expect((await $.prompt.submit(typed('路径 /etc/hosts'))).text).toBe('路径 /etc/hosts')
  expect(toasts).toEqual(['翻译失败，已发送中文原文', '翻译失败，已发送中文原文'])
})

test('a reply is translated once, then redrawn from the cache', async ($, on) => {
  const { clock, store } = engine(on)
  const asked = haiku(on, source => source.replace('All tests pass.', '测试全部通过。'))
  const texts = drawn(on)
  const text = 'All tests pass.\n\n```sh\nnpm test\n```'

  const first = await $.ui.mount(reply(text))
  expect(texts[0]).toBe(`${text}\n\n*翻译中…*`)
  await clock.advance(2000)
  expect(texts.at(-1)).toBe('测试全部通过。\n\n```sh\nnpm test\n```')
  await first.unmount()

  for (const surface of SURFACES) {
    const ui = await $.ui.mount(reply(text, surface))
    expect(texts.at(-1)).toBe('测试全部通过。\n\n```sh\nnpm test\n```')
    await ui.unmount()
  }
  expect(asked.length).toBe(1)

  expect([...store.keys()]).toContain('zh:0')
})

const band = (surface: RenderSurface = 'desktop') =>
  ({
    plugin: 'shuangyu', component: 'AbovePrompt', requestId: 'band', surface,
    props: {
      hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10,
      bodyColumns: 80, scroll: { offset: 0, bodyRows: 10 }, view: {},
    },
  }) as const

test('a failed reply is retried by itself', async ($, on) => {
  const { clock } = engine(on)
  let isUp = false
  haiku(on, () => (isUp ? '你好。' : null))
  const texts = drawn(on)

  const ui = await $.ui.mount(reply('Hello there.'))
  await clock.advance(2000)
  expect(texts.at(-1)).toBe('Hello there.\n\n*翻译中…*')
  isUp = true
  await clock.advance(5000)
  expect(texts.at(-1)).toBe('你好。')
  await ui.unmount()
})

test('after three tries it says so, and the button tries again', async ($, on) => {
  const { clock } = engine(on)
  let isUp = false
  const asked = haiku(on, () => (isUp ? '你好。' : null))
  const texts = drawn(on)

  const line = await $.ui.mount(band())
  const ui = await $.ui.mount(reply('Hello there.'))
  await clock.advance(600_000)
  expect(asked.length).toBe(6)
  expect(texts.at(-1)).toContain('翻译失败')
  expect(await line.find({ type: 'Text', text: /1 条回复翻译失败/ })).toBeDefined()

  isUp = true
  await line.press({ key: 'retry' })
  await clock.advance(10)
  expect(texts.at(-1)).toBe('你好。')
  expect(await line.find({ key: 'retry' })).toBeUndefined()
  await ui.unmount()
  await line.unmount()
})

test('one bad part leaves the rest translated, and is asked for alone', async ($, on) => {
  const { clock, store } = engine(on)
  let isUp = false
  const asked = haiku(on, source =>
    source.includes('BAD') ? (isUp ? '坏的 `x.ts`' : 'x') : '好。',
  )
  const texts = drawn(on)
  const good = Array.from({ length: 30 }, () => 'word '.repeat(50).trim()).join('\n\n')

  const ui = await $.ui.mount(reply(`${good}\n\n${'pad '.repeat(500)}BAD \`x.ts\``))
  await clock.advance(60_000)
  expect(texts.at(-1)).toContain('好。')
  expect(texts.at(-1)).toContain('BAD `x.ts`')
  expect(texts.at(-1)).toContain('部分内容翻译失败')
  expect([...store.keys()]).not.toContain('zh:0')
  expect(asked.filter(one => !one.includes('BAD')).length).toBe(2)
  await ui.unmount()
})

test('two prompts with the same English keep their own Chinese', async ($, on) => {
  const { store } = engine(on)
  haiku(on, () => 'OK')
  const texts = drawn(on)
  const show = async (id: string) => {
    const ui = await $.ui.mount({ ...prompt('OK'), requestId: id })
    await ui.unmount()
    return texts.at(-1)
  }

  await $.prompt.submit(typed('好的'))
  expect(await show('placeholder')).toBe('好的')
  expect(await show('u1')).toBe('好的')
  await $.prompt.submit(typed('可以'))
  expect(await show('u2')).toBe('可以')
  expect(await show('u1')).toBe('好的')
  // Queued together, drawn later.
  await $.prompt.submit(typed('行'))
  await $.prompt.submit(typed('没问题'))
  expect(await show('u3')).toBe('行')
  expect(await show('u4')).toBe('没问题')
  expect(JSON.stringify(store.get('original:0'))).toContain('row-u1')
})

test('the line says when a prompt is being translated', async ($, on) => {
  const { clock } = engine(on)
  on('model.complete', async () => {
    await clock.sleep(1000)
    return { value: { isAnswered: true, text: 'Hi', usage: USAGE } }
  })
  const line = await $.ui.mount(band())

  const sent = $.prompt.submit(typed('你好'))
  await clock.advance(500)
  expect(await line.find({ type: 'Text', text: /正在翻译你的消息/ })).toBeDefined()
  await clock.advance(1000)
  await sent
  expect(await line.find({ type: 'Text', text: /正在翻译/ })).toBeUndefined()
  await line.unmount()
})

test('a taken /zh name leaves the saved mode and the switch working', async ($, on) => {
  const toasts: string[] = []
  mock.store(on, { mode: 'off' })
  mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ deny: 'taken' }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text ?? '')
    return { value: undefined }
  })

  await $.session.start(START)
  const line = await $.ui.mount(band())
  expect(await line.find({ type: 'Text', text: /已关闭/ })).toBeDefined()
  await line.press({ key: 'power' })
  expect(await line.find({ type: 'Text', text: /已开启/ })).toBeDefined()
  expect(toasts.length).toBe(1)
  await line.unmount()
})

test('a long reply is translated in pieces', async ($, on) => {
  const { clock } = engine(on)
  const asked = haiku(on, source => source.replaceAll('word', '词'))
  const texts = drawn(on)
  const text = Array.from({ length: 60 }, () => 'word '.repeat(50).trim()).join('\n\n')

  const ui = await $.ui.mount(reply(text))
  await clock.advance(2000)
  expect(texts.at(-1)).toBe(text.replaceAll('word', '词'))
  expect(asked.length).toBeGreaterThan(3)
  await ui.unmount()
})

test('/zh toggles, shows both, and is remembered', async ($, on) => {
  const { clock, store } = engine(on)
  haiku(on, () => '完成。')
  const texts = drawn(on)
  const zh = (args: string) =>
    $.command.run({
      command: 'zh',
      args,
      origin: { kind: 'composer' },
      presentation: { isFullscreen: false, columns: 80 },
    })
  await $.session.start(START)

  const ui = await $.ui.mount(reply('Done now.'))
  await clock.advance(2000)
  expect(texts.at(-1)).toBe('完成。')

  await zh('both')
  await clock.settle()
  expect(texts.at(-1)).toBe('完成。\n\n---\n\nDone now.')

  await zh('')
  await clock.settle()
  expect(texts.at(-1)).toBe('Done now.')
  expect((await $.prompt.submit(typed('你好'))).text).toBe('你好')
  expect(store.get('mode')).toBe('off')

  expect((await zh('')).text).toContain('只显示中文')
  expect((await zh('huh')).text).toContain('用法')
  await ui.unmount()
})

test('old cache segments are dropped, well under 4 MiB', async ($, on) => {
  const big = { old: 'x'.repeat(399_990) }
  const { clock, store } = engine(on, Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [`zh:${n}`, big])))
  haiku(on, () => '新的译文，足够让这一段超出上限。')

  const ui = await $.ui.mount(reply('A new reply.'))
  await clock.advance(2000)
  const keys = [...store.keys()].filter(key => key.startsWith('zh:'))
  expect(keys.sort()).toEqual(['zh:2', 'zh:3', 'zh:4', 'zh:5', 'zh:6', 'zh:7'])
  await ui.unmount()
})

const COMPOSE = {
  model: 'claude-opus-5-6', promptModel: 'claude-opus-5-6',
  surfaces: [], tools: [], outputStyle: null, traits: [],
} as const

test('the model is told to use English, exactly once', async ($, on) => {
  engine(on)
  on('prompt.section', (_, e) => ({ text: e.text }))
  let body = 'nothing'
  on('prompt.compose', () => ({ sections: [{ id: 'env', text: body, scope: 'session' }] }))
  const { text } = await $.prompt.section({ name: 'env_info_simple', text: 'Env' })
  expect(text).toContain('Always think and reply in English')

  body = text!
  expect((await $.prompt.compose(COMPOSE)).sections.length).toBe(1)
  body = 'nothing'
  expect((await $.prompt.compose(COMPOSE)).sections.at(-1)?.id).toBe('shuangyu:language')
})

test('a streaming reply is translated once, when it stops growing', async ($, on) => {
  const { clock } = engine(on)
  const asked = haiku(on, () => '第一句。第二句。')
  const texts = drawn(on)

  let ui = await $.ui.mount({ ...reply('First'), requestId: 'm1' })
  for (const text of ['First sentence.', 'First sentence. Second', 'First sentence. Second one.']) {
    await clock.advance(400)
    await ui.unmount()
    ui = await $.ui.mount({ ...reply(text), requestId: 'm1' })
  }
  await clock.advance(2000)
  expect(asked).toEqual(['First sentence. Second one.'])
  expect(texts.at(-1)).toBe('第一句。第二句。')
  await ui.unmount()
})

test('an answer left in English is not taken for a translation', async ($, on) => {
  const { clock } = engine(on)
  const asked = haiku(on, source => source)
  const texts = drawn(on)
  const text = 'This reply has more than eight plain English words in it.'

  const ui = await $.ui.mount(reply(text))
  await clock.advance(2000)
  expect(asked.length).toBe(2)
  expect(texts.at(-1)).toBe(`${text}\n\n*翻译中…*`)
  await ui.unmount()
})

test('the switch above the prompt shows and changes the mode', async ($, on) => {
  for (const surface of SURFACES) {
    if (surface === 'terminal') engine(on)
    const ui = await $.ui.mount(band(surface))
    expect(await ui.find({ type: 'Text', text: /已开启/ })).toBeDefined()
    await ui.press({ key: 'both' })
    expect(await ui.find({ type: 'Text', text: /对照/ })).toBeDefined()
    await ui.press({ key: 'power' })
    expect(await ui.find({ type: 'Text', text: /已关闭/ })).toBeDefined()
    await ui.press({ key: 'power' })
    await ui.unmount()
  }
})

test('code opened on a list line stays code, and the text after it is translated', async ($, on) => {
  engine(on)
  const asked = haiku(on, source => source.replaceAll('步骤', 'Step'))
  for (const [open, pad] of [['- ', '  '], ['1. ', '   '], ['> - ', '>   '], ['* 1) ', '     ']]) {
    const code = `${open}\`\`\`js\n${pad}const secret = "步骤"\n${pad}\`\`\``
    const sent = await $.prompt.submit(typed(`步骤\n\n${code}\n\n步骤`))
    expect(sent.text).toBe(`Step\n\n${code}\n\nStep`)
  }
  expect(asked.length).toBe(4)
  expect(asked.join()).not.toContain('secret')
})

test('a path or URL that turned into another is refused', async ($, on) => {
  engine(on)
  let answer = ''
  haiku(on, () => answer)
  const send = async (text: string, translated: string) => {
    answer = translated
    return (await $.prompt.submit(typed(text))).text
  }

  for (const [text, bad] of [
    ['删除 /tmp/demo', 'Delete /tmp/demo.bak'],
    ['删除 /tmp/demo ', 'Delete /srv/tmp/demo'],
    ['删除  /tmp/demo', 'Delete /tmp/demo and /tmp/demo2'],
    ['看 https://a.dev/x', 'See https://a.dev/x/admin'],
  ] as const) {
    expect(await send(text, bad)).toBe(text)
  }
  expect(await send('请删除 /tmp/demo。', 'Delete `/tmp/demo`.')).toBe('Delete `/tmp/demo`.')
  expect(await send('用 foo 看 https://a.dev/x。', 'See https://a.dev/x with `foo`.'))
    .toBe('See https://a.dev/x with `foo`.')
})

test('off sends no English rule', async ($, on) => {
  engine(on, { mode: 'off' })
  on('prompt.section', (_, e) => ({ text: e.text }))
  on('prompt.compose', () => ({ sections: [{ id: 'env', text: 'x', scope: 'session' }] }))
  const section = () => $.prompt.section({ name: 'env_info_simple', text: 'Env' })
  await $.session.start(START)
  expect((await section()).text).toBe('Env')
  expect((await $.prompt.compose(COMPOSE)).sections.length).toBe(1)

  const line = await $.ui.mount(band())
  await line.press({ key: 'power' })
  expect((await section()).text).toContain('Always think and reply in English')
  await line.unmount()
})

test('English typed by hand is never shown as an earlier Chinese prompt', async ($, on) => {
  engine(on)
  haiku(on, () => 'OK')
  const texts = drawn(on)
  const show = async (id: string) => {
    const ui = await $.ui.mount({ ...prompt('OK'), requestId: id })
    await ui.unmount()
    return texts.at(-1)
  }

  await $.prompt.submit(typed('OK'))
  expect(await show('u1')).toBe('OK')
  await $.prompt.submit(typed('好的'))
  expect(await show('u2')).toBe('好的')
  await $.prompt.submit(typed('OK'))
  expect(await show('placeholder')).toBe('OK')
  expect(await show('u3')).toBe('OK')
  expect([await show('u1'), await show('u2'), await show('u3')]).toEqual(['OK', '好的', 'OK'])
})

test('a remark about a code mark is not taken for a translation', async ($, on) => {
  const { clock } = engine(on)
  haiku(on, source => `⟦CODE0⟧ 是占位符，需要保留。\n\n${source.replace('Run this:', '运行：')}`)
  const texts = drawn(on)

  const ui = await $.ui.mount(reply('Run this:\n\n```sh\nls\n```'))
  await clock.advance(2000)
  expect(texts.at(-1)).not.toContain('占位符')
  await ui.unmount()
})

test('replies with the same opening are each translated', async ($, on) => {
  const { clock } = engine(on)
  haiku(on, source => (source === 'Done.' ? '完成。' : '完成。还有别的。'))
  const texts = drawn(on)

  const first = await $.ui.mount({ ...reply('Done.'), requestId: 'm1' })
  await clock.advance(500)
  const second = await $.ui.mount({ ...reply('Done. And more.'), requestId: 'm2' })
  await clock.advance(2000)
  expect(texts).toContain('完成。')
  expect(texts).toContain('完成。还有别的。')
  await first.unmount()
  await second.unmount()
})

test('long commands do not make a translation look untranslated', async ($, on) => {
  const { clock } = engine(on)
  const command = 'npm install --save-dev typescript eslint prettier vitest husky commitlint'
  haiku(on, source => source.replace('Run', '运行').replace('now.', '即可。'))
  const texts = drawn(on)

  for (const [i, code] of [command, `\`${command}\``, 'git commit -m "Fix the bug in the parser"'].entries()) {
    const ui = await $.ui.mount({ ...reply(`Run ${code} now.`), requestId: `m${i}` })
    await clock.advance(2000)
    expect(texts.at(-1)).toBe(`运行 ${code} 即可。`)
    await ui.unmount()
  }
})

test('off stays off through /clear', async ($, on) => {
  let isCleared = false
  on('state.get', (_, e, next) => (isCleared ? { value: { value: undefined, version: 0 } } : next(e)))
  engine(on, { mode: 'off' })
  on('classic.SessionStart', () => ({}))
  const asked = haiku(on, () => 'Hello')
  await $.session.start(START)
  isCleared = true

  // Before the event that restores it, and whatever becomes of that event.
  expect((await $.prompt.submit(typed('你好'))).text).toBe('你好')
  isCleared = false
  await $.classic.SessionStart({ source: 'clear' })
  expect((await $.prompt.submit(typed('你好'))).text).toBe('你好')
  expect(asked).toEqual([])
})

test('Chinese, Windows and other paths may not change', async ($, on) => {
  engine(on)
  let answer = ''
  haiku(on, () => answer)
  const send = async (text: string, translated: string) => {
    answer = translated
    return (await $.prompt.submit(typed(text))).text
  }

  for (const [path, changed] of [
    ['/tmp/报告.md', '/tmp/报表.md'],
    ['/tmp/报告', '/tmp/report'],
    ['/tmp/v2报告.md', '/tmp/v2报表.md'],
    ['~/文档/a.txt', '~/Documents/a.txt'],
    ['docs/报告.md', 'docs/report.md'],
    ['文档/报告.md', '文档/报表.md'],
    ['C:\\work\\demo.txt', 'C:\\work\\demo.bak'],
    ['C:\\work\\demo.txt', 'D:\\work\\demo.txt'],
    ['C:\\工作\\报告.docx', 'C:\\work\\报告.docx'],
    ['\\\\server\\share\\a.txt', '\\\\server\\share\\b.txt'],
    ['src\\app\\main.ts', 'src\\app\\index.ts'],
    ['https://a.dev/文档', 'https://a.dev/手册'],
    ['https://a.dev/s?q=中文', 'https://a.dev/s?q=chinese'],
    ['file:///tmp/a.md', 'file:///tmp/b.md'],
  ] as const) {
    expect(await send(`请看 ${path} 。`, `See ${changed} .`)).toBe(`请看 ${path} 。`)
    expect(await send(`请看  ${path} 。`, `See ${path} .`)).toBe(`See ${path} .`)
  }
})
