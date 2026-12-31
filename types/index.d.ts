export type Part = 'read' | 'write' | 'output' | 'input'

export type Share = { tokens: number; usd: number }

/** What some model requests used, by part. */
export type Figures = {
  parts: Record<Part, Share>
  /** A request ran on a model the price table lacks, so the parts' dollars are incomplete. */
  hasUnknownPrice: boolean
}

export type Turn = Figures & {
  id: string
  /** In ms. */
  startedAt: number
  /** The session's cost when the turn began; null when the engine gave none or BCK missed the start. */
  startUsd: number | null
  /** What the engine says this turn cost, subagents left out, as of its last request. */
  engineUsd: number | null
  /** The engine's cost may hold more than the requests in `parts`: agents, a compaction, or a request that gave no usage. */
  hasOtherCost: boolean
  /** Whether it had to write most of the conversation to the cache again. Null until its first request with usage. */
  isRebuild: boolean | null
  isDone: boolean
}

/** One subagent as last seen: its cost now and when the current turn began, and what the pane shows of it. */
export type AgentSpend = {
  usd: number | null
  atTurnStart: number
  description: string
  model: string | null
  effort: string | number | null
  /** 0 before the first reading. */
  tokenCount: number
  contextWindowSize: number | null
  /** In ms. */
  startTime: number
}

/** The engine's last figures for the session, but for a cache that BCK holds. */
export type Reading = {
  usd: number | null
  context: { tokens: number | null; window: number }
  /** `until` is when the cache expires, in ms, and 0 when nothing is cached. Null while the engine knows of no cache. */
  cache: { until: number; ttl: '5m' | '1h'; recacheTokens: number | null } | null
  /** The cache as it was before an idle summary that renewed too little of it; null while the engine's own time counts. */
  held: Reading['cache']
}

/** What the next message caches again on a cold cache. */
export type Rewrite = { tokens: number; usd: number | null }

/** A reopened session before its first message, when the engine knows of no cache yet. `until` as in `Reading`. */
export type Resumed = Rewrite & {
  until: number
  /** Null where Claude Code only said that the cache has expired. */
  ttl: '5m' | '1h' | null
}

/**
 * The warmer's number. Each message fills `left`, the pings left now, up to `chosen`. It is on while `chosen` is over 0.
 * `stoppedBy` is the ping that turned it off.
 */
export type Warmer = { chosen: number; left: number; stoppedBy: null } | { chosen: 0; left: 0; stoppedBy: 'miss' | 'error' }

/** Whether a summary that Claude Code prepared since the last message waits for the next one. */
export type IdleSummary = 'none' | 'waiting'

declare module 'claude-code' {
  interface PluginState {
    'bck': {
      turn: Shaped<Turn | null>
      /** The turns before the current one, newest first. */
      turns: Turn[]
      /** Every main-loop request BCK has seen in this session. */
      session: Figures
      agents: Shaped<Record<string, AgentSpend>>
      reading: Reading | null
      /** Set while a reopened session waits for its first message, unless nothing tells its cache's state. */
      resumed: Shaped<Resumed | null>
      idleSummary: IdleSummary
      /** No cache holds the conversation yet: it is new, or was just compacted. */
      isFresh: boolean
      /** What the user's press on the turn cost chose for the breakdown, until the next turn starts. */
      opened: boolean | null
      /** Null while nothing has changed the number in this conversation: it is the setting's then. */
      warmer: Shaped<Warmer | null>
      /** Every ping of this session. */
      pings: Figures
    }
  }
}
