/** `zh`: Chinese only. `both`: Chinese and English. `off`: nothing is translated. */
export type Mode = 'zh' | 'both' | 'off'

/** What the line above the prompt reports. */
export type Progress = {
  /** Prompts being translated before they are sent. */
  prompts: number
  /** Replies being translated. */
  replies: number
  /** Replies given up on, in whole or in part. */
  failed: number
}

declare module 'claude-code' {
  interface PluginState {
    'shuangyu': {
      /** Null until it is read back from the store: at the start, and after /clear. */
      mode: Mode | null
      progress: Progress
      /** By source hash: when its translation last settled. A write redraws the message. */
      settled: StateFamily<number>
    }
  }
}
