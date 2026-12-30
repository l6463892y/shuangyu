# Shuangyu 双语

**Claude Code 中英双向翻译插件。** 用中文提问，让 Claude 收到英文，在原对话里读中文回复。随时用 `/zh both` 对照实际发送的英文和 Claude 的原始回答。

[English](#english) · [安装](#安装) · [用法](#用法) · [用量与隐私](#用量与隐私)

| 看到的内容 | 示例 |
| --- | --- |
| 你输入的中文 | 帮我解释 `main.ts` 的入口函数。 |
| 发给 Claude 的英文 | Explain the entry function in `main.ts`. |
| Claude 的原始回复 | The entry function loads the configuration and starts the server. |
| 你看到的中文 | 入口函数加载配置并启动服务器。 |

## 安装

使用支持 [Mods](https://code.claude.com/docs/en/plugins/mods/overview) 的 Claude Code，确保当前账号可以调用 Haiku。翻译沿用 Claude Code 的模型访问权限，无需另外配置翻译服务。已在 macOS 的 Claude Code 2.1.358 终端测试。

在 **Claude Code 会话**中输入

```text
/plugin install shuangyu --marketplace l6463892y/shuangyu
```

也可以在**系统终端**中安装

```sh
claude plugin install shuangyu --marketplace l6463892y/shuangyu
```

安装后开启新会话，或在已有会话运行 `/reload-plugins`。输入 `/zh status` 确认状态。若已安装其他使用 `/zh` 的插件，请先停用其中一个，避免重复翻译。

桌面端可在 Claude Code 的插件面板添加市场 `l6463892y/shuangyu`，再安装 `shuangyu`。各客户端的具体步骤见[官方安装说明](https://code.claude.com/docs/en/plugins/install)。

## 用法

| 命令 | 作用 |
| --- | --- |
| `/zh` | 切换翻译开关 |
| `/zh on` | 显示中文译文，默认开启 |
| `/zh both` | 同时显示中文和英文 |
| `/zh off` | 按原文发送并停止回译。从新对话开始，插件不再要求模型用英文回复 |
| `/zh status` | 查看当前状态 |

也可以使用输入框上方的开关。回复生成时先显示英文，内容停止变化约 1.5 秒后开始翻译。工具调用、权限确认和提问框保持原样。

- 中文输入翻译失败时，插件会提示并发送原文。英文回复翻译失败后会自动重试，仍失败的段落保留英文，可点击“重试”。
- 插件会在翻译前移除识别到的围栏代码块，翻译后再放回原处。它也会核对行内代码、网址和路径，但可能漏掉中文目录、含空格的路径、没有斜杠的文件名等。**请用反引号包住需要精确保留的内容**，例如 `文档/报告.md`。
- 在有托管设置的环境中，部分钩子可能受限，插件可能无法指定回复语言。若需要，可以在对话中要求 Claude 用英文回复。

## 用量与隐私

- 翻译会调用 Haiku，消耗当前账号的额度或产生 API 费用。长文本分段和重试可能触发多次调用。即使使用 `claude -p`，中文输入也可能被翻译。
- 输入和回复中的可翻译内容会发送给翻译模型。请避免粘贴密钥等敏感信息。
- 插件在本机 Claude Code 配置目录以明文缓存中文原文和译文，磁盘缓存约 3.2 MB，旧条目自动清理。关闭翻译不会清除已有缓存。

## English

Shuangyu is a Claude Code mod for Chinese–English conversations. Write in Chinese, send an English translation to Claude, and read replies in Simplified Chinese. Use `/zh both` to compare the translation with the original. Shuangyu uses Haiku through your existing Claude Code access.

Install in a Claude Code session with Mods enabled and Haiku access.

```text
/plugin install shuangyu --marketplace l6463892y/shuangyu
```

Start a new session or run `/reload-plugins`, then check `/zh status`. Use `/zh` to toggle, `/zh on` for Chinese, `/zh both` for bilingual text, or `/zh off` to stop translating. Start a new conversation to drop the English reply instruction. Managed settings may block changes to the system prompt.

If a prompt translation fails, the original is sent with a notice. Failed reply segments stay in English after retries. Recognized fenced code blocks are excluded from translation. Wrap exact paths, filenames and strings in backticks. Tool calls, permission prompts and question dialogs are unchanged.

Haiku requests count toward your usage, including retries. Non-interactive prompts may also be translated. Avoid including secrets. Chinese prompts and translations are cached locally in plain text, up to about 3.2 MB.

## Development

```sh
claude plugin validate .
claude plugin test .
```

## License

[MIT](LICENSE)
