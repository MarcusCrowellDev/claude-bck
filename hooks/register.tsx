import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register, RenderSurface, SessionUsage, UiOpenResult } from 'claude-code'

import type { Reading, Warmer } from '../types'
import type { Said } from './core'
import {
  addRequest,
  addTurnRequest,
  afterPing,
  agentsUsd,
  cacheUntilOf,
  colorsOf,
  displayOf,
  faceOf,
  fillUpTo,
  hasRoom,
  isHolding,
  isOn,
  isPingDue,
  isRenewed,
  isRunning,
  isShortLived,
  keepTurn,
  newTurn,
  NO_FIGURES,
  paneView,
  pingTrouble,
  press,
  readingOf,
  recordAgents,
  refill,
  resumedOf,
  startAgentsTurn,
  stopLine,
  withEngineCost,
} from './core'
import { drawDisplay, sizesOf } from './display'
import { drawPane } from './pane'
import type { Look } from './pane'

/** The narrowest pane Claude Code seats. */
const MIN_PANE = 24
const TICK = 5000
/** What BCK reads of a transcript, from its end. In 195 of them the last cache write was at most 200 KB from there. */
const TAIL = 1_000_000

const PANE = 'bck'
const TITLE = "Brother's Cache Keeper"
const PING = 'Cache ping. Do no work and reply with only: ok'

const turn = atom({ plugin: 'bck', key: 'turn' } as const, null, { shape: 'turn-3' })
const turns = atom({ plugin: 'bck', key: 'turns' } as const, [])
const session = atom({ plugin: 'bck', key: 'session' } as const, NO_FIGURES)
const agents = atom({ plugin: 'bck', key: 'agents' } as const, {}, { shape: 'agents-2' })
const reading = atom({ plugin: 'bck', key: 'reading' } as const, null)
const resumed = atom({ plugin: 'bck', key: 'resumed' } as const, null, { shape: 'resumed-2' })
const idleSummary = atom({ plugin: 'bck', key: 'idleSummary' } as const, 'none')
const isFresh = atom({ plugin: 'bck', key: 'isFresh' } as const, true)
const opened = atom({ plugin: 'bck', key: 'opened' } as const, null)
const warmer = atom({ plugin: 'bck', key: 'warmer' } as const, null, { shape: 'warmer-2' })
const pings = atom({ plugin: 'bck', key: 'pings' } as const, NO_FIGURES)

// This load's own: a reload stops the timer and starts the module over.
const live = {
  checkedAt: 0,
  stopTimer: () => {},
  /** The expiry time that BCK last pinged for, so that a reading that fails can't make it ping twice. */
  pingedFor: 0,
  isPinging: false,
  /** The `pings` setting. */
  setting: 0,
}

// The setting is never written to the state: session.start can run twice, and /clear wipes the state without firing it.
const readWarmer = async ($: EngineInterface) => (await read($, warmer)) ?? fillUpTo(live.setting)
const updateWarmer = ($: EngineInterface, change: (now: Warmer) => Warmer) => update($, warmer, now => change(now ?? fillUpTo(live.setting)))

/** The current turn may have cost more than its own requests did. */
const noteOtherCost = ($: EngineInterface) =>
  update($, turn, now => (now === null || now.isDone || now.hasOtherCost ? now : { ...now, hasOtherCost: true }))

/** Takes in the agents' figures and gives what they spent in the current turn. */
async function noteAgents($: EngineInterface): Promise<number> {
  const list = await $.agent.list().catch(() => [])
  // From the update, not a read after it: every read in one hook gives the state of one moment.
  const spent = agentsUsd(await update($, agents, old => recordAgents(old, list)))
  if (spent > 0) await noteOtherCost($)
  return spent
}

/** Keeps the engine's figures. The held cache comes from the update, not a read before it, so one let go in the same hook stays gone. */
const takeIn = ($: EngineInterface, said: Said) => update($, reading, old => readingOf(said, old?.held ?? null))

/** From here on the engine's own expiry time counts again. */
const letGo = ($: EngineInterface) => update($, reading, old => old && { ...old, held: null })

/** Takes in the engine's figures and gives the costs and the reading now. A figure that can't be read leaves the last one. */
async function refresh($: EngineInterface): Promise<{ usd: number | null; spent: number; now: Reading | null }> {
  const [usage, spent] = await Promise.all([$.session.usage().catch((): SessionUsage | null => null), noteAgents($)])
  if (usage === null) return { usd: null, spent, now: null }
  const now = await takeIn($, usage)
  return { usd: now?.usd ?? null, spent, now }
}

async function startTurn($: EngineInterface, id: string, startUsd: number | null) {
  const [old, now] = await Promise.all([read($, turn), $.clock.now()])
  if (old !== null) await update($, turns, list => keepTurn(list, old))
  await update($, turn, () => newTurn(id, now, startUsd))
  await update($, resumed, () => null)
  await update($, idleSummary, () => 'none')
  await update($, opened, () => null)
  await updateWarmer($, refill)
}

/** Opens the pane, or closes it where it shows. Gives the engine's answer to an open. */
async function togglePane($: EngineInterface): Promise<UiOpenResult | null> {
  const panes = await $.ui.panes()
  if (!panes.some(one => one.id === PANE && one.isPlaced)) return $.ui.open({ id: PANE, title: TITLE })
  await $.ui.close({ id: PANE })
  return null
}

/** The end of a transcript, or nothing where there is none to read. */
async function tailOf($: EngineInterface, path: string): Promise<string> {
  try {
    const { size } = await $.fs.stat(path)
    return await $.fs.read(path, { offset: Math.max(0, size - TAIL), length: TAIL })
  } catch {
    return ''
  }
}

/** Renews the cache with one request that leaves nothing in the conversation, and turns the warmer off if it didn't work. */
async function ping($: EngineInterface, cached: number) {
  const [before, model] = await Promise.all([read($, turn), modelNow($)])
  // No effort: naming one could write the whole conversation to the cache again.
  const reply = await $.model.fork({ prompt: PING }).catch(() => null)
  if (reply !== null && 'usage' in reply) {
    const usage = { ...reply.usage, model: model ?? 'unknown' }
    await update($, pings, now => addRequest(now, usage))
    if (usage.cache_read_input_tokens + usage.cache_creation_input_tokens > 0) await letGo($)
  }
  await refresh($)
  const after = await noteOtherCost($)
  // A message came first: it has filled the number up without this ping.
  if (after?.id !== before?.id) return
  const trouble = pingTrouble(reply, cached)
  let wasOn = false
  await updateWarmer($, now => {
    wasOn = isOn(now)
    return afterPing(now, trouble)
  })
  if (trouble !== null && wasOn) $.ui.log(stopLine(trouble, await $.clock.now()))
}

/** Does what the passing of time calls for: a redraw at each step of the clock and when the cache starts to need the user, and a ping. */
async function tick($: EngineInterface) {
  const [now, last, reopened, current, number] = await Promise.all([
    $.clock.now(),
    read($, reading),
    read($, resumed),
    read($, turn),
    readWarmer($),
  ])
  const faceAt = (at: number) => faceOf({ turn: current, warmer: number, reading: last, resumed: reopened, now: at })
  const [before, after] = [faceAt(live.checkedAt), faceAt(now)]
  if (before.share !== after.share || before.isAlert !== after.isAlert) $.ui.invalidate('ui.render')
  live.checkedAt = now

  const isDue = (figures: Reading | null) => isPingDue({ turn: current, warmer: number, reading: figures, now })
  const until = cacheUntilOf(last, reopened) ?? 0
  if (!isDue(last) || live.isPinging || until === live.pingedFor) return
  live.isPinging = true
  live.pingedFor = until
  try {
    // The last reading can be an hour old, so look again before spending anything.
    const { now: figures } = await refresh($)
    if (isDue(figures)) await ping($, figures?.cache?.recacheTokens ?? 0)
  } finally {
    live.isPinging = false
  }
}

/** Whether BCK keeps Claude Code from putting its idle summary in place of the whole conversation. A full window is always Claude Code's to compact. */
async function isRefusing($: EngineInterface): Promise<boolean> {
  const [current, number, last, now] = await Promise.all([read($, turn), readWarmer($), read($, reading), $.clock.now()])
  if (!isHolding({ turn: current, warmer: number, reading: last, now })) return false
  // The window that Claude Code compacts at can be set smaller than the model's.
  const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => null)
  return usage !== null && hasRoom(usage.context.tokens, usage.context.breakdown?.rawMaxTokens ?? usage.context.window)
}

async function pressStepper($: EngineInterface, step: 1 | -1) {
  const [last, reopened] = await Promise.all([read($, reading), read($, resumed)])
  if (!isShortLived(last, reopened)) await updateWarmer($, now => press(now, step))
}

/** The theme theme-hub has published in this session, unchecked; read while drawing, so a switch repaints. */
async function hubTheme($: EngineInterface): Promise<unknown> {
  try {
    // @ts-expect-error theme-hub is an optional provider: its types are not laid in here
    return (await $.state.get({ plugin: 'theme-hub', key: 'published' } as const)).value
  } catch {
    return null
  }
}

const modelNow = ($: EngineInterface) => $.session.model().catch(() => null)

const lookOf = (surface: RenderSurface, els: Elements[RenderSurface], theme: unknown, now: number): Look => ({
  surface,
  els,
  colors: colorsOf(theme),
  barHeight: surface === 'terminal' ? 1 : 0.5,
  // The table holds a Client on every surface, but VS Code and the phones draw it as an empty Box.
  canTick: surface === 'terminal' || surface === 'desktop',
  now,
})

export const register: Register = (on, options) => {
  const isWarningOn = options.resumeWarning !== 'off'
  const isOpenAtStart = options.openPane === 'on'
  live.setting = Number(options.pings) || 0

  // On a resume this comes before session.start.
  on('classic.SessionStart', async ($, e, next) => {
    const [transcript, now] = await Promise.all([tailOf($, e.transcript_path ?? ''), $.clock.now()])
    await update($, resumed, () => resumedOf(e, transcript, now))
    if ((e.context_tokens ?? 0) > 0) await update($, isFresh, () => false)
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await refresh($)
    // session.start can run twice in one load: keep one timer.
    live.stopTimer()
    live.checkedAt = await $.clock.now()
    const timer = $.clock.every(TICK, () => tick($))
    live.stopTimer = () => timer.cancel()
    if (isOpenAtStart) void $.ui.open({ id: PANE, title: TITLE }).catch(() => null)
    await $.command.register({ name: 'bck', description: "Open or close Brother's Cache Keeper: what the session and its turns cost" })
    return started
  })

  on('command.run', { command: 'bck' }, async $ => {
    const opened = await togglePane($)
    if (opened === null || opened.isPlaced) return { isTextDisplayOnly: true }
    return { text: `The pane can't show yet: ${opened.reason}`, isTextDisplayOnly: true }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const { usd } = await refresh($)
    await update($, agents, startAgentsTurn)
    await startTurn($, e.turnId, usd)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const isMain = e.agentId === undefined
    const { usage } = result
    if (isMain) {
      // BCK missed this turn's start, so it gets no figure from the engine, and what the agents spent before doesn't matter.
      if ((await read($, turn))?.id !== e.turnId) await startTurn($, e.turnId, null)
      if (usage) {
        let wasFresh = true
        await update($, isFresh, now => {
          wasFresh = now
          return false
        })
        await update($, turn, now => now && addTurnRequest(now, usage, wasFresh))
        await update($, session, now => addRequest(now, usage))
        await letGo($)
      } else {
        // The engine may count a request that was cut off.
        await noteOtherCost($)
      }
    }
    const { usd, spent } = await refresh($)
    if (isMain) await update($, turn, now => now && withEngineCost(now, usd, spent))
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) await update($, turn, now => (now?.id === e.turnId ? { ...now, isDone: true } : now))
    return done
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const [before, summary] = await Promise.all([read($, turn), read($, idleSummary)])
    // Any other `auto` is a full window or a prompt too long.
    if (e.trigger === 'auto' && summary === 'waiting' && (await isRefusing($))) {
      return { skip: 'the warmer keeps the whole conversation in the cache' }
    }
    // The summary's request moves the engine's expiry time, however little of the cache it renews.
    const isIdle = e.trigger === 'precompute' && !isRunning(before)
    const held = isIdle ? (await update($, reading, now => now && { ...now, held: now.cache }))?.held : null
    const done = await next(e)
    if (done.skip !== undefined) return done
    if (held && isRenewed(done.usage, held.recacheTokens)) {
      await letGo($)
      await refresh($)
    }
    const after = await noteOtherCost($)
    if (e.trigger !== 'precompute') {
      await update($, idleSummary, () => 'none')
      await update($, isFresh, () => true)
      // The conversation has a new size, which nobody knows until the next response, and the engine raises no event.
      await update($, resumed, () => null)
      await update($, reading, old => old && { ...old, held: null, cache: old.cache && { ...old.cache, recacheTokens: null } })
    } else if (isIdle && before?.id === after?.id) {
      // With another turn in between, the summary was made too early for the next message.
      await update($, idleSummary, () => 'waiting')
    }
    return done
  })

  on('session.measure', async ($, e, next) => {
    await takeIn($, e)
    if (e.changed.includes('cost')) await noteAgents($)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const [shown, last, reopened, summary, chosen, number, theme, model, now] = await Promise.all([
      read($, turn),
      read($, reading),
      read($, resumed),
      read($, idleSummary),
      read($, opened),
      readWarmer($),
      hubTheme($),
      modelNow($),
      $.clock.now(),
    ])
    if (shown === null && cacheUntilOf(last, reopened) === null) return next(e)

    const view = displayOf(
      { turn: shown, reading: last, resumed: reopened, idleSummary: summary, opened: chosen, warmer: number, model, isWarningOn, now },
      e.props.bodyColumns,
      sizesOf(e.surface),
    )
    return drawDisplay(lookOf(e.surface, $.ui.resolve(e), theme, now), view, {
      less: () => pressStepper($, -1),
      more: () => pressStepper($, 1),
      turn: () => update($, opened, () => !view.isOpen),
      pane: () => togglePane($),
    })
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const [current, past, seen, spending, last, reopened, summary, number, pinged, theme, model, now] = await Promise.all([
      read($, turn),
      read($, turns),
      read($, session),
      read($, agents),
      read($, reading),
      read($, resumed),
      read($, idleSummary),
      readWarmer($),
      read($, pings),
      hubTheme($),
      modelNow($),
      $.clock.now(),
    ])
    const view = paneView({
      turn: current,
      turns: past,
      session: seen,
      agents: spending,
      reading: last,
      resumed: reopened,
      idleSummary: summary,
      warmer: number,
      pings: pinged,
      model,
      now,
    })
    return drawPane(lookOf(e.surface, $.ui.resolve(e), theme, now), view, Math.max(MIN_PANE, e.props.bodyColumns))
  })
}
