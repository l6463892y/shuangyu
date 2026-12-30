import { describe, expect, test } from 'claude-code/testing'

import { hasChinese, isEnglish, literalsOf, maskFences, splitText, unmaskFences } from './text'

describe('text', () => {
  test('fences come back exactly, nested, indented and unclosed ones too', async () => {
    const texts = [
      'a\n```ts\nconst x = 1\n\n\nlet y\n```\nb',
      '1. step\n   ```sh\n   ls -la\n   ```\n2. next',
      '````md\n```js\n1\n```\n````\nend',
      'open\n~~~\nnever closed\n```\nstill code',
    ]
    for (const text of texts) {
      const { masked, blocks } = maskFences(text)
      expect(unmaskFences(masked, blocks)).toBe(text)
      expect(masked).not.toContain('```')
    }
    expect(maskFences(texts[2]!).blocks.length).toBe(1)
  })

  test('chunks join back exactly and stay under the limit', async () => {
    const text = [
      ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ${'word '.repeat(30)}`),
      'x'.repeat(2500),
      `${'一句话。'.repeat(400)}`,
    ].join('\n\n')
    const chunks = splitText(text, 1000)
    expect(chunks.join('')).toBe(text)
    expect(chunks.every(one => one.length <= 1000)).toBe(true)
    expect(chunks.length).toBeGreaterThan(5)
  })

  test('literals are code spans, URLs and paths', async () => {
    const found = literalsOf(
      '看 `foo_bar` 和 src/app/main.ts，以及 ~/.zshrc、/etc/hosts，见 https://a.dev/x?y=1。and/or 1/2',
    )
    expect(found).toEqual([
      '`foo_bar`', 'https://a.dev/x?y=1', 'src/app/main.ts', '~/.zshrc', '/etc/hosts',
    ])
  })

  test('a slash between words is not a path', async () => {
    expect(literalsOf('支持开/off，删除/tmp/demo')).toEqual(['/tmp/demo'])
  })

  test('Chinese running on after a path is not part of it', async () => {
    for (const [text, found] of [
      ['删除/tmp/demo然后重启', ['/tmp/demo']],
      ['比较src/a.ts和src/b.ts', ['src/a.ts', 'src/b.ts']],
      ['把/tmp/demo和/var/log备份', ['/tmp/demo', '/var/log']],
      ['打开https://a.dev/x查看文档', ['https://a.dev/x']],
      ['运行C:\\a\\b.exe安装', ['C:\\a\\b.exe']],
      ['见「/tmp/报告.md」，再说', ['/tmp/报告.md']],
      ['前端/后端 都要改，中/英文', []],
      ['It is in 示例/123.', []],
    ] as [string, string[]][]) {
      expect(literalsOf(text)).toEqual(found)
    }
  })

  test('which texts are translated', async () => {
    expect(hasChinese('修 bug')).toBe(true)
    expect(hasChinese('fix')).toBe(false)
    expect(isEnglish('All tests pass.')).toBe(true)
    expect(isEnglish('测试全部通过，见 README。')).toBe(false)
    expect(isEnglish('```ts\nconst only = "code"\n```')).toBe(false)
  })
})
