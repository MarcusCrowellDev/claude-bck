// BCK's rules, as pure functions.
import type { AgentInfo, ModelForkResult, SessionUsage, TurnUsage } from 'claude-code'

import type { AgentSpend, Figures, IdleSummary, Part, Reading, Resumed, Rewrite, Share, Turn, Warmer } from '../types'
import { plainModel, priceOf } from './prices'

type Agents = Record<string, AgentSpend>

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const sum = (list: number[]) => list.reduce((total, n) => total + n, 0)

/** The local time of day, as `09:39`. */
const timeOfDay = (at: number) => new Date(at).toTimeString().slice(0, 5)

// ---------------------------------------------------------------- the turn

const NOTHING: Share = { tokens: 0, usd: 0 }

export const NO_FIGURES: Figures = {
  parts: { read: NOTHING, write: NOTHING, output: NOTHING, input: NOTHING },
  hasUnknownPrice: false,
}

export const newTurn = (id: string, startedAt: number, startUsd: number | null): Turn => ({
  ...NO_FIGURES,
  id,
  startedAt,
  startUsd,
  engineUsd: null,
  hasOtherCost: false,
  isRebuild: null,
  isDone: false,
})

export const isRunning = (turn: Turn | null) => turn !== null && !turn.isDone

/** Turns kept, the current one included. */
const KEPT = 50

export const keepTurn = (turns: Turn[], old: Turn): Turn[] => [old, ...turns].slice(0, KEPT - 1)

/** The figures with one more request in them, priced by itself: a price can depend on the request's size. */
export function addRequest<T extends Figures>(figures: T, usage: TurnUsage): T {
  const read = usage.cache_read_input_tokens
  const write = usage.cache_creation_input_tokens
  const input = usage.input_tokens
  const output = usage.output_tokens
  const write1h = usage.ephemeral_1h_input_tokens ?? 0
  const price = priceOf(usage.model, input + read + write)
  const add = (share: Share, tokens: number, millionths: number): Share => ({
    tokens: share.tokens + tokens,
    usd: share.usd + millionths / 1_000_000,
  })
  const { parts } = figures
  return {
    ...figures,
    parts: {
      read: add(parts.read, read, read * (price?.read ?? 0)),
      write: add(parts.write, write, write1h * (price?.write1h ?? 0) + (write - write1h) * (price?.write5m ?? 0)),
      output: add(parts.output, output, output * (price?.output ?? 0)),
      input: add(parts.input, input, input * (price?.input ?? 0)),
    },
    hasUnknownPrice: figures.hasUnknownPrice || price === null,
  }
}

/** The turn with one more of its own requests in it. The first one tells whether the turn had to rebuild the cache, unless no cache held the conversation yet. */
export function addTurnRequest(turn: Turn, usage: TurnUsage, isFresh: boolean): Turn {
  const isRebuild = !isFresh && usage.cache_creation_input_tokens > usage.cache_read_input_tokens
  return { ...addRequest(turn, usage), isRebuild: turn.isRebuild ?? isRebuild }
}

/** The engine's own figure for the turn, from the session's cost now. */
export const withEngineCost = (turn: Turn, sessionUsd: number | null, agentsUsd: number): Turn => ({
  ...turn,
  engineUsd: sessionUsd === null || turn.startUsd === null ? null : Math.max(0, sessionUsd - turn.startUsd - agentsUsd),
})

// ---------------------------------------------------------------- the agents

/** Each agent as the engine has it now. One that left the engine's list keeps its entry: its money is spent. */
export function recordAgents(agents: Agents, list: readonly AgentInfo[]): Agents {
  const next = { ...agents }
  for (const one of list) {
    const usd = one.cost?.usd ?? next[one.id]?.usd ?? null
    next[one.id] = {
      usd,
      // A cost under the turn's start means that the engine started the agent's count over.
      atTurnStart: Math.min(next[one.id]?.atTurnStart ?? 0, usd ?? 0),
      description: one.description,
      model: one.model ?? null,
      effort: one.lastRequest?.effort ?? one.effort ?? null,
      tokenCount: one.tokenCount,
      contextWindowSize: one.contextWindowSize ?? null,
      startTime: one.startTime,
    }
  }
  return next
}

export const startAgentsTurn = (agents: Agents): Agents =>
  Object.fromEntries(Object.entries(agents).map(([id, one]) => [id, { ...one, atTurnStart: one.usd ?? 0 }]))

/** What the agents spent in the current turn. */
export const agentsUsd = (agents: Agents) => sum(Object.values(agents).map(one => (one.usd ?? 0) - one.atTurnStart))

// ---------------------------------------------------------------- the parts, in the bar and the row

/** In drawing order. A part's name is also its color's name in `Colors`. */
const PARTS: readonly { part: Part; word: string }[] = [
  { part: 'read', word: 'Read' },
  { part: 'write', word: 'Write' },
  { part: 'output', word: 'Output' },
  { part: 'input', word: 'Input' },
]

const partsUsd = ({ parts }: Figures) => sum(PARTS.map(({ part }) => parts[part].usd))
const partsTokens = ({ parts }: Figures) => sum(PARTS.map(({ part }) => parts[part].tokens))

/** What the turn cost, in words: the engine's figure where a price is unknown, and a question mark without either. */
function turnTotal(turn: Turn): string {
  const usd = turn.hasUnknownPrice ? turn.engineUsd : partsUsd(turn)
  return usd === null ? '?' : money(usd)
}

/** Uncached input is a sliver of most turns, so it shows only above 1%. */
function shownParts({ parts, hasUnknownPrice }: Figures) {
  const sizes = PARTS.map(({ part }) => (hasUnknownPrice ? parts[part].tokens : parts[part].usd))
  return PARTS.filter(({ part }, i) => part !== 'input' || (sizes[i] ?? 0) > sum(sizes) / 100)
}

export type Segment = { part: Part; percent: number }

/** The bar's parts as whole percents. The edges are rounded, not the widths, so they add up to 100. */
export function segments(turn: Turn | null): Segment[] {
  if (turn === null || turn.hasUnknownPrice) return []
  const shown = shownParts(turn)
  const total = sum(shown.map(({ part }) => turn.parts[part].usd))
  if (total === 0) return []
  let usd = 0
  let edge = 0
  return shown
    .map(({ part }) => {
      usd += turn.parts[part].usd
      const start = edge
      edge = Math.round((usd / total) * 100)
      return { part, percent: edge - start }
    })
    .filter(({ percent }) => percent > 0)
}

export function money(usd: number): string {
  return usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}

export function count(tokens: number): string {
  if (tokens < 1000) return String(tokens)
  // From here on, whole thousands would round up to 1000k.
  if (tokens >= 999_500) return `${(tokens / 1_000_000).toFixed(1)}M`
  return `${Math.round(tokens / 1000)}k`
}

// ---------------------------------------------------------------- the cache

const MINUTE = 60_000
const LIFETIME = { '5m': 5 * MINUTE, '1h': 60 * MINUTE }

export type Said = Pick<SessionUsage, 'cost' | 'context' | 'promptCache'>

/** The engine's figures. The held cache stands in for the engine's own while that one claims to last longer. */
export function readingOf({ cost, context, promptCache }: Said, held: Reading['held']): Reading {
  const cache = promptCache
    ? { until: promptCache.expiresAt ?? 0, ttl: promptCache.ttl, recacheTokens: promptCache.recacheTokens ?? null }
    : null
  return {
    usd: cost?.usd ?? null,
    context: { tokens: context.tokens ?? null, window: context.window },
    cache: held !== null && cache !== null && held.until < cache.until ? held : cache,
    held,
  }
}

const parsed = (line: string): unknown => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

/**
 * The cache as the end of a transcript tells it: the lifetime that the API reported for the last write, and when the
 * last request that used the cache went out, in ms, or null where the transcript has no request times.
 */
function lastCacheUse(transcript: string): { at: number | null; ttl: '5m' | '1h' } | null {
  let sentAt: number | null = null
  let response: unknown
  let at: number | null = null
  let ttl: '5m' | '1h' | null = null
  for (const row of transcript.split('\n').map(parsed)) {
    if (!isObject(row)) continue
    if (row.type === 'api-request') sentAt = Date.parse(String(row.timestamp)) || null
    if (row.type !== 'assistant' || row.isSidechain === true || !isObject(row.message) || !isObject(row.message.usage)) continue
    const { cache_creation: written, cache_read_input_tokens: read } = row.message.usage
    const { ephemeral_5m_input_tokens: for5m, ephemeral_1h_input_tokens: for1h } = isObject(written) ? written : {}
    if (!for5m && !for1h && !read) continue
    // One response can take several rows, with its tools' results between them.
    if (row.message.id !== response) at = sentAt
    response = row.message.id
    // The shorter where it wrote both; a request that only read renews what the last write was given.
    ttl = for5m ? '5m' : for1h ? '1h' : ttl
  }
  return ttl && { at, ttl }
}

/** What the `SessionStart` settings event says of a reopened session. */
type Reopened = {
  context_tokens?: number
  seconds_since_last_response?: number
  prompt_cache_likely_expired?: boolean
  estimated_cache_write_usd?: number
}

/** What a reopened session's event and the end of its transcript tell, or null when that isn't enough. */
export function resumedOf(e: Reopened, transcript: string, now: number): Resumed | null {
  const tokens = e.context_tokens ?? 0
  if (tokens === 0) return null
  const rewrite = { tokens, usd: e.estimated_cache_write_usd ?? null }
  if (e.prompt_cache_likely_expired) return { ...rewrite, until: 0, ttl: null }
  const use = lastCacheUse(transcript)
  const age = e.seconds_since_last_response
  // The lifetime counts from the request. The response's age, a little shorter, stands in for it.
  const at = use?.at ?? (age === undefined ? null : now - age * 1000)
  return use === null || at === null ? null : { ...rewrite, until: at + LIFETIME[use.ttl], ttl: use.ttl }
}

/** The cache as the engine has it, or as a reopened session's transcript tells it. */
const cacheOf = (reading: Reading | null, resumed: Resumed | null) => reading?.cache ?? resumed

/** When the cache expires, in ms: null while unknown, 0 when nothing is cached or a reopened session's has expired. */
export const cacheUntilOf = (reading: Reading | null, resumed: Resumed | null): number | null => cacheOf(reading, resumed)?.until ?? null

/** The warmer can't hold a 5-minute cache. */
export const isShortLived = (reading: Reading | null, resumed: Resumed | null) => cacheOf(reading, resumed)?.ttl === '5m'

/** What a cold cache makes the next message cache again, or null when nobody knows. */
export function rewriteOf(reading: Reading | null, resumed: Rewrite | null, model: string | null): Rewrite | null {
  if (!reading?.cache) return resumed
  const { recacheTokens: tokens, ttl } = reading.cache
  if (!tokens) return null
  const price = model === null ? null : priceOf(model, tokens)
  return { tokens, usd: price && (tokens * (ttl === '1h' ? price.write1h : price.write5m)) / 1_000_000 }
}

/** `word` goes before a running time only. */
export function ttlText(cacheUntil: number | null, now: number, word = ''): string {
  if (cacheUntil === null) return '--:--'
  if (now >= cacheUntil) return 'Cold'
  const seconds = Math.ceil((cacheUntil - now) / 1000)
  return word + [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}

// ---------------------------------------------------------------- the warmer

const MOST_PINGS = 8

/** Also while its pings are used up. */
export const isOn = (warmer: Warmer) => warmer.chosen > 0

export function fillUpTo(pings: number): Warmer {
  const chosen = Math.max(0, Math.min(MOST_PINGS, pings))
  return { chosen, left: chosen, stoppedBy: null }
}

/** One press of `+` or `-`. It goes by what is left, so `-` with the pings used up turns the warmer off. */
export const press = (warmer: Warmer, step: 1 | -1) => fillUpTo(warmer.left + step)

/** What a message does. */
export const refill = (warmer: Warmer) => fillUpTo(warmer.chosen)

/** The number after a ping. One that was turned off while the ping was under way stays as it is. */
export function afterPing(warmer: Warmer, trouble: 'miss' | 'error' | null): Warmer {
  if (!isOn(warmer)) return warmer
  if (trouble !== null) return { chosen: 0, left: 0, stoppedBy: trouble }
  return { chosen: warmer.chosen, left: Math.max(0, warmer.left - 1), stoppedBy: null }
}

const TROUBLES = { miss: 'a ping missed the cache', error: 'a ping got an error' }

/** The transcript's line for a ping that turned the warmer off. */
export const stopLine = (trouble: 'miss' | 'error', at: number) => `${TROUBLES[trouble]} at ${timeOfDay(at)}, so the Warmer is off`

/**
 * The time left on the cache when BCK pings: 58 minutes after its last use. The idle summary starts at 54, so one of up
 * to 4 minutes is done by then. A summary that renewed the cache makes that ping unnecessary.
 */
const PING_AT = 2 * MINUTE
/** With less time left than this, a ping could find the cache cold. */
const TOO_LATE = 30_000
/** The share of the cached tokens that a request must read to count as renewing the cache. */
const HIT = 0.9
/** The share of its window from which a conversation is left to Claude Code's own compaction. */
const FULL = 0.8

type Idle = { turn: Turn | null; warmer: Warmer; reading: Reading | null; now: number }

/**
 * The cache while it holds the conversation for an hour from its last use, or null. After a compaction it holds only the
 * system prompt until the next response, and the engine gives no `recacheTokens`: a ping would pay the full price for
 * the conversation, and cache none of it.
 */
const liveCache = (reading: Reading | null, now: number) => {
  const cache = reading?.cache
  return cache?.ttl === '1h' && cache.recacheTokens && now < cache.until ? cache : null
}

/** The time left on a cache that the warmer will still renew, or null when no ping is coming. */
function timeToRenew({ warmer, reading, now }: Omit<Idle, 'turn'>): number | null {
  const cache = liveCache(reading, now)
  if (warmer.left === 0 || cache === null) return null
  const time = cache.until - now
  return time >= TOO_LATE ? time : null
}

/** Whether an idle session needs a ping now. */
export function isPingDue({ turn, ...rest }: Idle): boolean {
  const time = timeToRenew(rest)
  return time !== null && !isRunning(turn) && time <= PING_AT
}

/** The warmer keeps the whole conversation cached, so Claude Code's idle summary would only lose it. */
export const isHolding = ({ turn, warmer, reading, now }: Idle): boolean =>
  // A turn that BCK never saw could still be running.
  isOn(warmer) && turn !== null && turn.isDone && liveCache(reading, now) !== null

export const hasRoom = (tokens: number | null | undefined, window: number) => typeof tokens === 'number' && tokens < window * FULL

/** Whether an idle summary renewed the cache. It can read only a part, and the engine moves the expiry time all the same. */
export const isRenewed = (usage: { cache_read_input_tokens?: number | null } | undefined, cached: number | null) =>
  cached !== null && cached > 0 && (usage?.cache_read_input_tokens ?? 0) >= cached * HIT

/** What went wrong with a ping, or null. `cached` is how many tokens the cache held. */
export function pingTrouble(reply: ModelForkResult | null, cached: number): 'miss' | 'error' | null {
  if (reply === null || !('usage' in reply) || (!reply.isAnswered && reply.reason !== 'empty-reply')) return 'error'
  // Not a share of the ping's own prompt: that also holds the last answer, which was not cached yet.
  return reply.usage.cache_read_input_tokens < cached * HIT ? 'miss' : null
}

// ---------------------------------------------------------------- the main display

/** How far the clock moves at a time, and the time left under which it warns. */
const CLOCK = { '5m': { step: MINUTE, low: MINUTE }, '1h': { step: 5 * MINUTE, low: 10 * MINUTE } }

/** The clock's face: the share of the lifetime left, from 0 to 1, and whether the cache needs the user. */
export type Face = { share: number; isAlert: boolean }

export function faceOf({ turn, warmer, reading, resumed, now }: Idle & { resumed: Resumed | null }): Face {
  const cache = cacheOf(reading, resumed)
  if (cache === null) return { share: 0, isAlert: false }
  const time = cache.until - now
  if (time <= 0) return { share: 0, isAlert: !isRunning(turn) }
  const ttl = cache.ttl ?? '1h'
  const { step, low } = CLOCK[ttl]
  return {
    share: Math.min(1, (Math.ceil(time / step) * step) / LIFETIME[ttl]),
    isAlert: !isRunning(turn) && time < low && timeToRenew({ warmer, reading, now }) === null,
  }
}

/** Cells between two things in a row. */
export const GAP = 2
const MIN_BAR = 4

/** The cells that one kind of surface needs: its frame, and each thing in the first row. `cost` and `word` come on top of the turn cost's own text. */
export type Sizes = Record<'frame' | 'time' | 'stepper' | 'cost' | 'word' | 'pane', number>

/** `count` is a token count, drawn after the text. */
type Wording = { text: string; count: string | null }

/** Everything that the main display draws, fitted to its window. */
export type DisplayView = {
  until: number | null
  face: Face
  stepper: { count: number; isOn: boolean; canTake: boolean; canAdd: boolean }
  bar: { segments: Segment[]; width: number } | null
  cost: { text: string; hasWord: boolean } | null
  hasPaneButton: boolean
  /** Whether the breakdown shows: the turn's parts, in `keys`. */
  isOpen: boolean
  keys: (Wording & { part: Part })[]
  /** `place`: right after the keys, at the row's end, or on a line of its own. */
  remark: (Wording & { place: 'after' | 'end' | 'under' }) | null
}

const keysOf = (turn: Turn, hasCounts: boolean): DisplayView['keys'] =>
  shownParts(turn).map(({ part, word }) => {
    const { tokens, usd } = turn.parts[part]
    if (turn.hasUnknownPrice) return { part, text: `${word} ${count(tokens)}`, count: null }
    return { part, text: `${word} ${money(usd)}`, count: hasCounts && part !== 'output' ? count(tokens) : null }
  })

/** What a cold cache makes of the next message, or null when nobody knows. */
function coldText(rewrite: Rewrite | null, isSummarized: boolean, hasCounts: boolean): string | null {
  if (isSummarized) return 'Next message starts from a summary'
  if (rewrite === null) return null
  const tokens = count(rewrite.tokens)
  if (rewrite.usd === null) return `Next message rewrites ${tokens} tokens`
  return `Next message: about ${money(rewrite.usd)}${hasCounts ? `, rewrites ${tokens} tokens` : ''}`
}

/** What it would cost to let a warm cache go cold, or null when nobody knows. */
function rebuildWording(rewrite: Rewrite | null, hasCounts: boolean): Wording | null {
  if (rewrite === null) return null
  const tokens = count(rewrite.tokens)
  if (rewrite.usd === null) return { text: `Cache Rebuild ${tokens}`, count: null }
  return { text: `Cache Rebuild ${money(rewrite.usd)}`, count: hasCounts ? tokens : null }
}

/** What the first row holds beside the time and the stepper, from everything down to nothing. */
const LADDER = [
  { hasWord: true, hasBar: true, hasPane: true, hasCost: true },
  { hasWord: false, hasBar: true, hasPane: true, hasCost: true },
  { hasWord: false, hasBar: false, hasPane: true, hasCost: true },
  { hasWord: false, hasBar: false, hasPane: false, hasCost: true },
] as const
const LEAST = { hasWord: false, hasBar: false, hasPane: false, hasCost: false }

const wordingWidth = (one: Wording) => one.text.length + (one.count === null ? 0 : 1 + one.count.length)
const rowWidth = (widths: number[]) => sum(widths) + GAP * (widths.length - 1)

export function displayOf(
  state: Idle & { resumed: Resumed | null; idleSummary: IdleSummary; opened: boolean | null; model: string | null; isWarningOn: boolean },
  columns: number,
  sizes: Sizes,
): DisplayView {
  const { turn, warmer, reading, resumed, now } = state
  const until = cacheUntilOf(reading, resumed)
  const isCold = until !== null && now >= until
  const room = columns - sizes.frame

  // ---- the first row
  const total = turn && turnTotal(turn)
  const firstWidth = ({ hasWord, hasBar, hasPane, hasCost }: Record<keyof typeof LEAST, boolean>) =>
    rowWidth([
      sizes.time,
      sizes.stepper,
      ...(hasBar ? [MIN_BAR] : []),
      ...(hasCost && total !== null ? [sizes.cost + total.length + (hasWord ? sizes.word : 0)] : []),
      ...(hasPane ? [sizes.pane] : []),
    ])
  const first = LADDER.find(one => firstWidth(one) <= room) ?? LEAST
  const isShort = isShortLived(reading, resumed)

  // ---- the second row
  const isOpen = turn !== null && (state.opened ?? (turn.isDone && turn.isRebuild === true && !isCold))
  const rewrite = rewriteOf(reading, resumed, state.model)
  const isSummarized = state.idleSummary === 'waiting'
  const remarkOf = (hasCounts: boolean): Wording | null => {
    // With a summary waiting, a cold cache would not be rebuilt.
    if (!isCold) return isOpen && !isSummarized ? rebuildWording(rewrite, hasCounts) : null
    if (isRunning(turn) || !state.isWarningOn) return null
    const text = coldText(rewrite, isSummarized, hasCounts)
    return text === null ? null : { text, count: null }
  }
  const second = (hasCounts: boolean) => {
    const keys = isOpen ? keysOf(turn, hasCounts) : []
    const remark = remarkOf(hasCounts)
    // A key's square and the space after it take 2.
    const width = rowWidth([...keys.map(one => 2 + wordingWidth(one)), ...(remark ? [wordingWidth(remark)] : [])])
    return { keys, remark, isOneLine: width <= room }
  }
  const whole = second(true)
  const { keys, remark, isOneLine } = first === LADDER[0] && whole.isOneLine ? whole : second(false)

  return {
    until,
    face: faceOf(state),
    stepper: {
      count: isShort ? 0 : warmer.left,
      isOn: !isShort && isOn(warmer),
      canTake: !isShort && isOn(warmer),
      canAdd: !isShort && warmer.left < MOST_PINGS,
    },
    bar: first.hasBar ? { segments: segments(turn), width: MIN_BAR + room - firstWidth(first) } : null,
    cost: first.hasCost && total !== null ? { text: total, hasWord: first.hasWord } : null,
    hasPaneButton: first.hasPane,
    isOpen,
    keys,
    remark: remark && { ...remark, place: keys.length === 0 || !isOneLine ? 'under' : isCold ? 'after' : 'end' },
  }
}

// ---------------------------------------------------------------- the pane

const UNKNOWN = '—'

export type Row = { label: string; value: string; color: keyof Colors }

/** The time ahead, from now at the left. Lengths and places are percents of the track's width. */
export type Track = {
  /** When the cache goes cold if the user stays away, in ms: with every ping that can still go out. */
  coldAt: number
  /** Where the cache would expire by itself, and where it does with the pings. Both 0 on a cold cache. */
  warm: number
  covered: number
  /** Where each ping goes out. */
  pings: number[]
  /** What a message after that meets: a rebuild, or a summary that waits. */
  after: 'write' | 'summary'
}

/** A line under the track. `part` is the color of the square before it, where the track has that part. `more` is drawn quieter. */
export type Note = { part: 'read' | 'write' | null; text: string; more: string | null }

/** The state behind the pane's Cache box. */
type CacheState = Idle & { resumed: Resumed | null; idleSummary: IdleSummary; model: string | null }

/** How much longer each ping makes the cache last. */
const PING_ADDS = LIFETIME['1h'] - PING_AT
/** The track's whole length, in times the longest that the cache can last: some of what comes after it always shows. */
const TRACK_SPAN = 1.12

/** The time track, or null while the cache is unknown. */
export function trackOf({ warmer, reading, resumed, idleSummary, now }: Omit<CacheState, 'turn' | 'model'>): Track | null {
  const cache = cacheOf(reading, resumed)
  if (cache === null) return null
  const { until } = cache
  const after = idleSummary === 'waiting' ? 'summary' : 'write'
  if (now >= until) return { coldAt: until, warm: 0, covered: 0, pings: [], after }

  const first = Math.max(now, until - PING_AT)
  const coming = timeToRenew({ warmer, reading, now }) === null ? 0 : warmer.left
  const pings = Array.from({ length: coming }, (_, i) => first + i * PING_ADDS)
  const last = pings.at(-1)
  const coldAt = last === undefined ? until : last + LIFETIME['1h']
  // By the number chosen, not by what is left, so that the track drains as pings are used.
  const longest = cache.ttl === '5m' ? LIFETIME['5m'] : LIFETIME['1h'] + warmer.chosen * PING_ADDS
  const placeOf = (at: number) => Math.min(100, ((at - now) / (longest * TRACK_SPAN)) * 100)
  return { coldAt, warm: placeOf(until), covered: placeOf(coldAt), pings: pings.map(placeOf), after }
}

/** What a message costs while the cache is warm. */
function warmNote(coldAt: number, rewrite: Rewrite | null, model: string | null): Note {
  const note = (text: string, more: string | null = null): Note => ({ part: 'read', text: `Until ${timeOfDay(coldAt)}: ${text}`, more })
  if (rewrite === null) return note('warm')
  const tokens = count(rewrite.tokens)
  const price = model === null ? null : priceOf(model, rewrite.tokens)
  if (price === null) return note(`reads ${tokens} tokens`)
  return note(`from ${money((rewrite.tokens * price.read) / 1_000_000)}`, `to read ${tokens}`)
}

/** What a message meets once a warm cache has gone cold. */
function afterNote(rewrite: Rewrite | null, isSummarized: boolean): Note {
  if (isSummarized) return { part: null, text: 'After that: starts from a summary', more: null }
  if (rewrite === null) return { part: 'write', text: 'After that: cold', more: null }
  if (rewrite.usd === null) return { part: 'write', text: `After that: rebuilds ${count(rewrite.tokens)} tokens`, more: null }
  return { part: 'write', text: `After that: about ${money(rewrite.usd)}`, more: 'to rebuild' }
}

/** The lines under the track. */
function notesOf(track: Track, { turn, reading, resumed, model, now }: CacheState): Note[] {
  const rewrite = rewriteOf(reading, resumed, model)
  const isSummarized = track.after === 'summary'
  if (now < track.coldAt) return [warmNote(track.coldAt, rewrite, model), afterNote(rewrite, isSummarized)]
  // During a turn the message is already on its way.
  const text = isRunning(turn) ? null : coldText(rewrite, isSummarized, false)
  return text === null ? [] : [{ part: isSummarized ? null : 'write', text, more: null }]
}

function warmerRow({ warmer, reading, resumed, now }: CacheState): Row {
  const row = (value: string, color: Row['color']): Row => ({ label: 'Warmer', value, color })
  const { left, stoppedBy } = warmer
  if (isShortLived(reading, resumed)) return row('Needs the 1-hour cache', 'quiet')
  if (stoppedBy !== null) return row(`Off, ${TROUBLES[stoppedBy]}`, 'low')
  if (!isOn(warmer)) return row('Off', 'quiet')
  if (left === 0 && liveCache(reading, now) !== null) return row('Used up until your next message', 'text')
  // Cold or about to be, compacted, or reopened: until this process has sent a request, Claude Code has nothing to ping with.
  if (timeToRenew({ warmer, reading, now }) === null) return row('On, after your next message', 'text')
  return row(`${left} ${left === 1 ? 'ping' : 'pings'} left`, 'text')
}

export type PaneView = {
  cache: { state: 'Warm' | 'Cold' | 'Unknown'; until: number | null; track: Track | null; notes: Note[]; rows: Row[] }
  session: { total: string; rows: Row[]; isPriceStale: boolean }
  agents: { task: string; model: string; effort: string; context: string; cost: string }[]
  turns: { time: string; bar: Segment[]; cost: string; cells: Record<'read' | 'write' | 'output', string> }[]
}

/** `Opus 5.6` for `claude-opus-5-6`. An id of any other form shows as it is. */
function shortModel(id: string): string {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(plainModel(id)) ?? []
  if (family === undefined) return id
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor === undefined ? '' : `.${minor}`}`
}

const fill = (tokens: number, window: number | null) => (window === null ? count(tokens) : `${count(tokens)} of ${count(window)}`)

/** The newest turn that can be checked against the engine is over 2% off, so the price table is probably old. */
function isPriceStale(turns: Turn[]): boolean {
  const turn = turns.find(one => one.isDone && !one.hasUnknownPrice && !one.hasOtherCost && (one.engineUsd ?? 0) > 0)
  if (!turn?.engineUsd) return false
  return Math.abs(partsUsd(turn) - turn.engineUsd) > turn.engineUsd * 0.02
}

/** What the pane says. */
export function paneView(state: CacheState & { turns: Turn[]; session: Figures; agents: Agents; pings: Figures }): PaneView {
  const { session, pings, reading, resumed, now } = state
  const agents = Object.values(state.agents)
  const turns = state.turn === null ? state.turns : [state.turn, ...state.turns]

  const until = cacheUntilOf(reading, resumed)
  const track = trackOf(state)
  const context = reading?.context.tokens ?? resumed?.tokens ?? null
  const cacheRows: Row[] = []
  const ttl = cacheOf(reading, resumed)?.ttl
  if (ttl) cacheRows.push({ label: 'Lifetime', value: ttl === '1h' ? '1 hour' : '5 minutes', color: 'text' })
  if (context !== null) cacheRows.push({ label: 'Context', value: fill(context, reading?.context.window ?? null), color: 'text' })
  cacheRows.push(warmerRow(state))

  const agentsTotal = sum(agents.map(one => one.usd ?? 0))
  const known = partsUsd(session) + partsUsd(pings) + agentsTotal
  const total = reading?.usd ?? known
  const other = total - known
  const sessionRows: Row[] = shownParts(session).map(({ part, word }) => {
    const { tokens, usd } = session.parts[part]
    // Only an unknown model used this part: no dollars, rather than $0.00.
    const isUnpriced = session.hasUnknownPrice && usd === 0 && tokens > 0
    return { label: word, value: isUnpriced ? count(tokens) : `${money(usd)} (${count(tokens)})`, color: part }
  })
  if (agentsTotal > 0) sessionRows.push({ label: 'Agents', value: money(agentsTotal), color: 'agents' })
  const pingTokens = partsTokens(pings)
  if (pingTokens > 0) sessionRows.push({ label: 'Pings', value: pings.hasUnknownPrice ? count(pingTokens) : money(partsUsd(pings)), color: 'text' })
  if (other > total / 100) sessionRows.push({ label: 'Other', value: money(other), color: 'quiet' })

  return {
    cache: { state: until === null ? 'Unknown' : now < until ? 'Warm' : 'Cold', until, track, notes: track === null ? [] : notesOf(track, state), rows: cacheRows },
    session: { total: money(total), rows: sessionRows, isPriceStale: isPriceStale(turns) },
    agents: agents
      .sort((a, b) => b.startTime - a.startTime)
      .map(one => ({
        task: one.description.replace(/\s+/g, ' ').trim() || UNKNOWN,
        model: one.model === null ? UNKNOWN : shortModel(one.model),
        effort: one.effort === null ? UNKNOWN : String(one.effort),
        context: one.tokenCount === 0 ? UNKNOWN : fill(one.tokenCount, one.contextWindowSize),
        cost: one.usd === null ? UNKNOWN : money(one.usd),
      })),
    turns: turns.map(one => {
      const cell = (part: Part) => (one.hasUnknownPrice ? count(one.parts[part].tokens) : money(one.parts[part].usd))
      return {
        time: timeOfDay(one.startedAt),
        bar: segments(one),
        cost: turnTotal(one),
        cells: { read: cell('read'), write: cell('write'), output: cell('output') },
      }
    }),
  }
}

// ---------------------------------------------------------------- colors

/** `added` is for the time that pings add, `track` an empty bar's, and `line` that of outlines. */
export type Colors = Record<Part | 'added' | 'agents' | 'low' | 'text' | 'quiet' | 'track' | 'line', string>

/** The app's own colors, for when theme-hub gives none. */
const APP_COLORS: Colors = {
  read: 'claude',
  // The app has no name for a paler `claude`.
  added: '#9c6a5a',
  write: 'warning',
  output: 'merged',
  input: 'inactive',
  agents: 'suggestion',
  low: 'error',
  text: 'text',
  quiet: 'inactive',
  track: 'promptBorder',
  line: 'promptBorder',
}

/** The theme-hub color role behind each color that must read as text. */
const HUB_ROLES = {
  read: 'accent',
  write: 'git-modified',
  output: 'git-conflicting',
  input: 'text-secondary',
  agents: 'pro',
  low: 'warning',
  text: 'text-primary',
  quiet: 'text-secondary',
}
const HUB_SURFACES = ['surface-0', 'surface-1', 'surface-2', 'surface-3']

/** How far an outline goes from `surface-3` toward the text. The app's card is nearly `surface-3`, so that alone doesn't show on it. */
const LINE_SHARE = 0.3

/** WCAG AA for text, on every surface the display may sit on. */
const MIN_CONTRAST = 4.5

const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = channels(hex).map(c => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

const mix = (from: string, to: string, share: number) => {
  const target = channels(to)
  return `#${channels(from).map((c, i) => Math.round(c + ((target[i] ?? c) - c) * share).toString(16).padStart(2, '0')).join('')}`
}

/** `hex` moved toward `text` in tenths, only as far as it takes to read on every one of `surfaces`. */
const readable = (hex: string, text: string, surfaces: readonly string[]) => {
  for (let step = 0; step < 10; step += 1) {
    const mixed = mix(hex, text, step / 10)
    if (surfaces.every(s => contrast(mixed, s) >= MIN_CONTRAST)) return mixed
  }
  return text
}

/** The colors to draw with. `published` comes from another mod, so only a whole set of plain hex colors passes. */
export function colorsOf(published: unknown): Colors {
  const given = isObject(published) && isObject(published.colors) ? published.colors : {}
  const roles = [...Object.values(HUB_ROLES), ...HUB_SURFACES]
  if (!roles.every(r => typeof given[r] === 'string' && /^#[0-9a-f]{6}$/i.test(given[r]))) return APP_COLORS
  const hub = given as Record<string, string>
  const surfaces = HUB_SURFACES.map(s => hub[s]!)
  const entries = Object.entries(HUB_ROLES).map(([k, role]) => [k, readable(hub[role]!, hub['text-primary']!, surfaces)])
  const lifted = Object.fromEntries(entries) as Record<keyof typeof HUB_ROLES, string>
  const card = hub['surface-3']!
  return {
    ...lifted,
    added: mix(lifted.read, hub['surface-1']!, 0.5),
    track: card,
    line: mix(card, hub['text-secondary']!, LINE_SHARE),
  }
}
