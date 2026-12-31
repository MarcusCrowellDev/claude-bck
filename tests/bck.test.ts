import type { AgentInfo, ModelForkResult, On, RenderElement, RenderSurface, SessionCompactTrigger, SessionPromptCache, TurnUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Mounted, TestBody } from 'claude-code/testing'

import { afterPing, press as step, refill, stopLine } from '../hooks/core'
import type { Warmer } from '../types'

type Engine = Parameters<TestBody>[0]
type Request = Partial<Omit<TurnUsage, 'model'>>

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const OPUS = 'claude-opus-5-6'
const TRANSCRIPT = 'transcript.jsonl'
const PINGS = (value: string) => ({ options: { pings: value } })
/** The time that passes is looked at each 5 seconds. */
const CHECK = 5000
/** How long after the cache's last use a ping goes out. */
const UNTIL_PING = 58 * MINUTE

const band = (bodyColumns = 100, hasSurvey = false) => ({
  plugin: 'bck',
  component: 'AbovePrompt' as const,
  props: { hasSurvey, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns, scroll: { offset: 0, bodyRows: 10 }, view: {} },
})

/** The engine beneath: its figures are what a test last put in `says`; null means that the call fails. */
function engine(on: On) {
  const clock = mock.clock(on, { now: Date.now() })
  const says = {
    usd: 1 as number | null,
    context: undefined as number | undefined,
    cache: undefined as SessionPromptCache | undefined,
    /** By id: a cost, or more of what the engine says of that agent. */
    agents: {} as Record<string, number | undefined | Partial<AgentInfo>> | null,
    usage: null as TurnUsage | null,
    model: OPUS as string | null,
    /** Why a pane is not placed. */
    unplaced: null as string | null,
    isOpenRefused: false,
    isCompactionSkipped: false,
    /** What the request behind an idle summary reads from the cache; without it, the compaction gives no usage. */
    summaryRead: undefined as number | undefined,
    /** The session's transcript file; null while it has none. */
    transcript: null as string | null,
    /** The window that Claude Code compacts at, where it isn't the model's. */
    compactWindow: 1_000_000,
    /** What a ping gets; without it, one that reads the whole cache and renews it. */
    fork: null as (() => ModelForkResult | Promise<ModelForkResult>) | null,
    whileCompacting: async () => {},
  }
  /** The open panes, by id, and their titles. */
  const panes = new Map<string, string | undefined>()
  /** What BCK sent as pings, how often `/compact` ran, and the lines in the transcript. */
  const sent = { pings: [] as unknown[], compactions: 0, logs: [] as string[] }
  on('ui.log', (_$, e) => {
    if (e.to === 'transcript') sent.logs.push(e.text)
    return { value: undefined }
  })
  on('model.fork', async (_$, e) => {
    sent.pings.push(e)
    if (says.fork) return { value: await says.fork() } as never
    const tokens = says.cache?.recacheTokens ?? 0
    if (says.cache) says.cache = { ...says.cache, expiresAt: clock.now() + HOUR }
    return { value: pinged(tokens) } as never
  })
  on('command.run', { command: 'compact' } as never, () => {
    sent.compactions += 1
    return {} as never
  })
  on('session.usage', (_$, e) => {
    if (says.usd === null) throw new Error('no usage')
    return {
      value: {
        startedAt: 0,
        context: { window: 1_000_000, ...(says.context === undefined ? {} : { tokens: says.context }), ...((e as { breakdown?: string }).breakdown ? { breakdown: { rawMaxTokens: says.compactWindow } as never } : {}) },
        rateLimits: [],
        cost: { usd: says.usd },
        ...(says.cache ? { promptCache: says.cache } : {}),
      },
    }
  })
  on('session.model', () => {
    if (says.model === null) throw new Error('no model')
    return { value: says.model }
  })
  on('agent.list', () => {
    if (says.agents === null) throw new Error('no agents')
    const value = Object.entries(says.agents).map(([id, said]) => ({
      id,
      description: id,
      tokenCount: 0,
      startTime: 0,
      ...(typeof said === 'number' ? { cost: { usd: said } } : said),
    }))
    return { value } as never
  })
  on('ui.panes', () => ({ value: [...panes].map(([id, title]) => ({ id, title: title ?? id, isShown: true, isFocused: false, isPlaced: says.unplaced === null })) }))
  on('ui.open', (_$, e) => {
    if (says.isOpenRefused) throw new Error('refused')
    panes.set(e.id, e.title)
    return { value: says.unplaced === null ? { isPlaced: true as const } : { isPlaced: false as const, reason: says.unplaced } }
  })
  on('ui.close', (_$, e) => {
    panes.delete(e.id)
    return { value: undefined }
  })
  const fileOf = (path: string) => {
    // The engine makes a path absolute, in the system's own form.
    if (!path.endsWith(TRANSCRIPT) || says.transcript === null) throw new Error('ENOENT')
    return says.transcript
  }
  on('fs.stat', (_$, e) => ({ value: { kind: 'file', size: fileOf(e.path).length, mtimeMs: 0, isLink: false, version: 1 } }) as never)
  // Every transcript here is plain ASCII, so a character is a byte.
  on('fs.read', (_$, e) => {
    const { offset = 0, length } = e as { offset?: number; length?: number }
    return { value: fileOf(e.path).slice(offset, length === undefined ? undefined : offset + length) } as never
  })
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('classic.SessionStart', () => ({}))
  on('session.compact', async (_$, e) => {
    await says.whileCompacting()
    if (says.isCompactionSkipped) return { skip: 'no' }
    if (e.trigger !== 'precompute') return { messages: e.messages }
    // As Claude Code does: the request moves the expiry time, however little it read, and no session.measure says so.
    if (says.cache?.isWarm) says.cache = { ...says.cache, expiresAt: clock.now() + HOUR }
    const usage = { model: OPUS, input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: says.summaryRead }
    return { messages: e.messages, ...(says.summaryRead === undefined ? {} : { usage }) } as never
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn' as const, usage: says.usage }
  })

  const load = ($: Engine) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const begin = ($: Engine, turnId = 'T1', agentId?: string) => $.turn.start({ text: 'hello', turnId, ...(agentId ? { agentId } : {}) })
  const end = ($: Engine, turnId = 'T1', isAborted = false) =>
    $.turn.complete({ turnId, reason: isAborted ? 'aborted' : 'answer', isAborted, answer: '', durationMs: 1 } as never)
  const compact = ($: Engine, trigger: SessionCompactTrigger, agentId?: string) =>
    $.session.compact({ trigger, messages: [{ role: 'user', text: 'hello', toolUses: [] }], ...(agentId ? { agentId } : {}) } as never)
  /** The settings event of a reopened session, on an expired cache unless `fields` say otherwise. */
  const reopen = ($: Engine, fields: Record<string, unknown> = {}) =>
    $.classic.SessionStart({ source: 'resume', transcript_path: TRANSCRIPT, context_tokens: 180_000, prompt_cache_likely_expired: true, estimated_cache_write_usd: 1.44, ...fields } as never)
  /** One model request that ends with this usage. */
  async function request($: Engine, usage: Request | null, o: { model?: string; turnId?: string; agentId?: string } = {}) {
    const { model = OPUS, turnId = 'T1', agentId } = o
    says.usage = usage && {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      ...usage,
      model,
    }
    const step = $.turn.step({ turnId, index: 0, model, messageCount: 1, ...(agentId ? { agentId } : {}) })
    let last = await step.next()
    while (!last.done) last = await step.next()
    return last.value
  }
  /** A whole turn of one request, for which the engine charges `usd`. */
  async function run($: Engine, turnId: string, usage: Request, o: { usd?: number; model?: string } = {}) {
    await begin($, turnId)
    if (says.usd !== null) says.usd += o.usd ?? 0
    await request($, usage, { turnId, ...(o.model ? { model: o.model } : {}) })
    await end($, turnId)
  }
  /** A session that did one turn on a 1-hour cache of 180,000 tokens, `ago` before now, with the warmer as given. */
  async function rest($: Engine, o: { isOn?: boolean; ago?: number } = {}) {
    says.context = 180_000
    says.cache = { isWarm: true, expiresAt: clock.now() + HOUR - (o.ago ?? 0), ttl: '1h', recacheTokens: 180_000 }
    await load($)
    await run($, 'T1', NORMAL)
    if (o.isOn === false) await turnOff($)
    else if (!(await isOn($))) await press($, 'more')
  }
  /** The same session 54 minutes later, with the warmer as given all along: Claude Code has just prepared its idle summary, which read this much. */
  async function summarized($: Engine, summaryRead?: number, isOn = false) {
    await rest($, { isOn })
    await clock.advance(54 * MINUTE)
    says.summaryRead = summaryRead
    await compact($, 'precompute')
  }
  /** Claude Code tells its figures by itself. */
  const measure = ($: Engine) =>
    $.session.measure({ context: { window: 1_000_000, tokens: says.context }, rateLimits: [], changed: ['promptCache'], ...(says.cache ? { promptCache: says.cache } : {}) } as never)
  return { clock, says, sent, panes, rest, load, begin, end, compact, reopen, request, run, summarized, measure }
}

/** A ping's answer that read this many tokens from the cache. */
const pinged = (read: number, written = 500): ModelForkResult => ({
  isAnswered: true,
  text: 'ok',
  usage: { input_tokens: 20, output_tokens: 4, cache_read_input_tokens: read, cache_creation_input_tokens: written },
})

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

/** What one drawing of the main display shows, on any surface. A thing that isn't drawn is undefined. */
async function shownIn(ui: Pick<Mounted, 'drawn'>) {
  const root = await ui.drawn()
  const nodes = flat(root)
  const texts = textsOf(root)
  const typed = (type: string) => nodes.filter(node => typeof node !== 'string' && node.type === type)
  const button = (key: string) => typed('Button').find(node => propsOf(node).key === key)
  const drawing = (alt: RegExp) => {
    const node = typed('Svg').find(one => alt.test(String(propsOf(one).alt)))
    return node && String(propsOf(node).source)
  }

  /** `-` or `+`, in brackets where it is dead. */
  const sign = (key: 'less' | 'more') => {
    const node = button(key)
    const text = key === 'less' ? '-' : '+'
    return node && (propsOf(node).dimColor === true ? `(${text})` : text)
  }
  const flame = drawing(/^Warmer/)
  const word = typed('Text').find(node => textsOf(node)[0] === 'Warmer')
  const isFilled = flame === undefined ? word !== undefined && propsOf(word).color === 'text' : !/^<svg[^>]* fill="none"/.test(flame)
  // It comes before every token count.
  const number = texts.find(text => /^\d$/.test(text))

  const strokes = [...(drawing(/^Time left$/) ?? '').matchAll(/<circle[^>]*>/g)].map(([circle]) => {
    const share = /stroke-dasharray="([\d.]+)/.exec(circle)?.[1] ?? '1'
    return { color: /stroke="([^"]+)"/.exec(circle)?.[1], share: Number(share) }
  })

  const bar = drawing(/^Last turn/)
  const rects = [...(bar ?? '').matchAll(/<rect(?: x="([\d.]+)%")? width="(\d+)%" height="8" fill="([^"]+)"/g)]
  const cells = typed('Box').filter(node => typeof propsOf(node).width === 'string')

  const keys = typed('Box').filter(node => {
    const [square] = childrenOf(node)
    return square !== undefined && propsOf(square).width === 1 && propsOf(square).backgroundColor !== undefined
  })
  const isRemark = (node: Node) => node !== root && /^(Next message|Cache Rebuild)/.test(textsOf(node)[0] ?? '')
  const remark = typed('Box').find(isRemark)
  const cost = button('turn')
  return {
    root,
    border: propsOf(root).borderColor,
    /** The ring beneath, and the part of the lifetime that is left. */
    clock: strokes.length === 0 ? undefined : { ring: strokes[0]?.color, left: strokes[1] },
    stepper: `${sign('less')} ${number} ${sign('more')} ${isFilled ? 'filled' : 'empty'}`,
    cost: cost && textsOf(cost).join(' '),
    hasPane: button('pane') !== undefined,
    /** Each part's color and width. On the desktop an empty bar is one part, the track. */
    bar: bar === undefined ? cells.map(node => `${String(propsOf(node).backgroundColor)} ${String(propsOf(node).width)}`) : rects.map(([, x, width, fill]) => (x === undefined ? `track ${fill}` : `${fill} ${width}%`)),
    hasBar: bar !== undefined || typed('Box').some(node => /^(promptBorder|#202020)$/.test(String(propsOf(node).backgroundColor))),
    barAlt: typed('Svg').map(node => String(propsOf(node).alt)).find(alt => alt.startsWith('Last turn')),
    keys: keys.map(node => textsOf(node).join(' ')),
    squares: keys.map(node => String(propsOf(childrenOf(node)[0] ?? '').backgroundColor)),
    remark: remark && textsOf(remark).join(' '),
    place: remark && (childrenOf(root).includes(remark) ? 'under' : propsOf(remark).flexGrow === 1 ? 'end' : 'after'),
  }
}

/** The main display as it is now. */
async function shown($: Engine, columns = 200, surface: RenderSurface = 'desktop') {
  const ui = await $.ui.mount({ ...band(columns), surface })
  const found = await shownIn(ui)
  await ui.unmount()
  return found
}

type ButtonKey = 'less' | 'more' | 'turn' | 'pane'
const press = async ($: Engine, key: ButtonKey, surface: RenderSurface = 'desktop') => {
  const ui = await $.ui.mount({ ...band(200), surface })
  await ui.press({ key })
  await ui.unmount()
}

/** Whether the flame is filled. */
const isOn = async ($: Engine) => (await shown($)).stepper.endsWith('filled')
const turnOff = async ($: Engine) => {
  for (let i = 0; i < 8 && (await isOn($)); i += 1) await press($, 'less')
}

/** What the stepper shows, and the pane's Warmer row, which says why. */
const warmerNow = async ($: Engine) => {
  const texts = (await drawnPane($)).Cache?.texts ?? []
  return [(await shown($)).stepper, texts[texts.indexOf('Warmer') + 1]]
}
const LEFT = (pings: number) => [
  `- ${pings} ${pings === 8 ? '(+)' : '+'} filled`,
  pings === 0 ? 'Used up until your next message' : `${pings} ${pings === 1 ? 'ping' : 'pings'} left`,
]
const WAITING = (pings: number) => [`- ${pings} + filled`, 'On, after your next message']
const OFF = (why = '') => ['(-) 0 + empty', `Off${why}`]
const NEEDS_1H = ['(-) 0 (+) empty', 'Needs the 1-hour cache']

/** The turn cost and the breakdown, which a press opens where it is closed. */
const drawnRow = async ($: Engine, columns?: number, surface?: RenderSurface) => {
  const { cost, keys } = await shown($, 200)
  if (cost === undefined) return []
  if (keys.length === 0) await press($, 'turn')
  const opened = await shown($, columns, surface)
  return [opened.cost, ...opened.keys]
}
const drawnBar = async ($: Engine) => (await shown($)).bar
const remark = async ($: Engine, columns?: number, surface?: RenderSurface) => (await shown($, columns, surface)).remark

/** The colors of the desktop's drawings without theme-hub. */
const READ = '#d97757'
const WRITE = '#b5832a'
const OUTPUT = '#a06cd5'
const QUIET = '#8a8a8a'
const RING = '#8a8a8a66'
/** The bar of a turn like `NORMAL`, and one with nothing to show. */
const NORMAL_BAR = [`${READ} 43%`, `${WRITE} 38%`, `${OUTPUT} 19%`]
const EMPTY_BAR = [`track ${RING}`]

const ttlOf = async (ui: Pick<Mounted, 'find'>) => {
  const drawn = await ui.find({ type: 'Text', in: 'ttl' })
  return `${drawn?.text} ${String(drawn?.props.color)}`
}
const warm = (left: number): SessionPromptCache => ({ isWarm: true, expiresAt: Date.now() + left, ttl: '1h' })
/** Long expired: the engine's clock stands still while a slow test runs, and must not be behind this time. */
const cold = (recacheTokens?: number, ttl: '5m' | '1h' = '1h'): SessionPromptCache => ({
  isWarm: false,
  expiresAt: Date.now() - 10 * MINUTE,
  ttl,
  ...(recacheTokens === undefined ? {} : { recacheTokens }),
})

type Node = RenderElement | string

const childrenOf = (node: Node): Node[] => (typeof node === 'string' ? [] : ([(node as { children?: Node[] }).children ?? []].flat() as Node[]))
const propsOf = (node: Node) => (node as { props?: Record<string, unknown> }).props ?? {}
const flat = (node: Node): Node[] => [node, ...childrenOf(node).flatMap(flat)]

/** Each Text beneath, in order. */
const textsOf = (node: Node): string[] => {
  if (typeof node === 'string') return []
  if (node.type === 'Text') return [childrenOf(node).filter(one => typeof one === 'string').join('')]
  return childrenOf(node).flatMap(textsOf)
}

const paneAt = (bodyColumns: number) => ({
  plugin: 'bck',
  component: 'Pane' as const,
  requestId: 'bck',
  props: { title: 'BCK', isFocused: false, bodyColumns, placement: 'dock' as const, scroll: { offset: 0, bodyRows: 40 }, view: {} },
})

/** The pane's boxes: each one's texts under its title, and its border color. */
async function drawnPane($: Engine, columns = 80, surface: RenderSurface = 'desktop') {
  const ui = await $.ui.mount({ ...paneAt(columns), surface })
  const root = await ui.drawn()
  await ui.unmount()
  const found: Record<string, { texts: string[]; border: unknown }> = {}
  const walk = (node: Node) => {
    if (propsOf(node).borderStyle === undefined) return childrenOf(node).forEach(walk)
    const [title = '', ...texts] = textsOf(node)
    found[title] = { texts, border: propsOf(node).borderColor }
  }
  walk(root)
  return { root, ...found } as { root: RenderElement } & Record<'Cache' | 'Session' | 'Agents' | 'Turns', { texts: string[]; border: unknown } | undefined>
}

const typeOf = (node: Node) => (typeof node === 'string' ? undefined : node.type)
const drawingOf = (node: Node) => String(propsOf(flat(node).find(one => typeOf(one) === 'Svg') ?? '').source ?? '')

/** What the pane's Cache box shows under its title. */
async function cacheBox($: Engine, columns = 80, surface: RenderSurface = 'desktop') {
  const { root } = await drawnPane($, columns, surface)
  const box = flat(root).find(node => propsOf(node).borderStyle !== undefined && textsOf(node)[0] === 'Cache') ?? ''
  const parts = childrenOf(childrenOf(box)[1] ?? '')
  const isRow = (node: Node) => propsOf(node).justifyContent === 'space-between'
  const isRule = (node: Node) => propsOf(node).height === 0.05
  const notes = parts.filter(node => !isRow(node) && textsOf(node).length > 0)
  const track = parts.find(node => textsOf(node).length === 0 && !isRule(node))
  const [, drawing = ''] = drawingOf(track ?? '').split('</defs>')
  return {
    track,
    /** The desktop's track: each part's start, width and look, and where each ping's mark is. */
    regions: [
      ...drawing.matchAll(/<rect x="([\d.]+)%" width="([\d.]+)%" height="12" ([^/]*)\/>/g),
      // The outline is drawn whole, and shows only through its clip.
      ...drawing.matchAll(/<clipPath id="rest"><rect x="([\d.]+)%" width="([\d.]+)%" height="12"\/><\/clipPath><g clip-path="url\(#rest\)"><rect width="100%" height="12" ([^/]*)\/>/g),
    ].map(([, x, width, look]) => `${x} +${width} ${look}`),
    marks: [...drawing.matchAll(/<rect x="([\d.]+)%" width="2" height="12" fill="([^"]+)"/g)].map(([, x, fill]) => `${x} ${fill}`),
    /** The track made of Boxes: the color of each cell. */
    cells: childrenOf(track ?? '').flatMap(node => Array.from({ length: Number(propsOf(node).width ?? 0) }, () => String(propsOf(node).backgroundColor))),
    notes: notes.map(node => textsOf(node).join(' ')),
    /** Before each line: the square's color, `room` for its empty place, or undefined. */
    squares: notes.map(node => flat(node).filter(one => propsOf(one).width === 1).map(one => propsOf(one).backgroundColor ?? 'room')[0]),
    hasRule: parts.some(isRule),
    rows: Object.fromEntries(parts.filter(isRow).map(textsOf)) as Record<string, string>,
  }
}

/** The app's own colors in a track made of Boxes: read, added by pings, write, a ping and the empty part. */
const LETTERS: Record<string, string> = { claude: 'R', '#9c6a5a': 'a', warning: 'W', text: '|', promptBorder: '.' }
/** The track in the narrowest pane, of 20 cells, a letter for each. */
const trackNow = async ($: Engine) => (await cacheBox($, 24, 'terminal')).cells.map(color => LETTERS[color] ?? '?').join('')

/** The local time of day. */
const timeAt = (at: number) => new Date(at).toTimeString().slice(0, 5)

/** A desktop cell in pixels, about: the app's text is 14 pixels high. */
const CELL = 8
/** What the app's own button takes beside its text, in cells: a guess that agrees with what fitted in the live probe. */
const BUTTON_SIDES = 1.75

/** The fewest cells an element can be drawn in, by the layout rules both kinds of surface share. A desktop border is a line of 1 pixel, and one in text a whole cell. */
function needed(node: Node, border = 1, isInButton = false): number {
  if (typeof node === 'string') return 0
  const props = propsOf(node)
  // Out of the flow, it takes no room.
  if (props.position === 'absolute') return 0
  if (node.type === 'Client') return Number(props.width ?? 0)
  if (node.type === 'Svg') return Number(props.width) / CELL
  // A text wraps between words, but a button should never make it.
  if (node.type === 'Text' && isInButton) return textsOf(node).join('').length
  if (node.type === 'Text') return props.wrap === 'truncate' ? 1 : Math.max(0, ...textsOf(node).join('').split(' ').map(word => word.length))
  const parts = childrenOf(node).map(one => needed(one, border, isInButton || node.type === 'Button'))
  const isStacked = props.flexDirection === 'column' || props.flexWrap === 'wrap'
  const inside = isStacked ? Math.max(0, ...parts) : parts.reduce((n, one) => n + one, 0) + Number(props.columnGap ?? 0) * Math.max(0, parts.length - 1)
  const sides = node.type === 'Button' && props.plain !== true ? BUTTON_SIDES : 0
  const whole = inside + sides + (props.borderStyle ? 2 * border : 0) + 2 * Number(props.paddingX ?? 0)
  return typeof props.width === 'number' ? Math.max(props.width, props.overflow === 'hidden' ? 0 : whole) : whole
}

// On Opus 5.6: read $0.09, write $0.08, output $0.04, input $0.0004.
const NORMAL: Request = {
  input_tokens: 100,
  cache_read_input_tokens: 450_000,
  cache_creation_input_tokens: 10_000,
  ephemeral_5m_input_tokens: 0,
  ephemeral_1h_input_tokens: 10_000,
  output_tokens: 2000,
}

// ---------------------------------------------------------------- prices

test('a request is priced by part, its 1-hour writes at their own price', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  await request($, NORMAL)
  expect(await drawnRow($)).toEqual(['Turn $0.21', 'Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04'])
  // 4,000 at $8 and 6,000 at $5 per million: $0.032 and $0.03.
  await begin($, 'T2')
  await request($, { cache_creation_input_tokens: 10_000, ephemeral_1h_input_tokens: 4000, ephemeral_5m_input_tokens: 6000 }, { turnId: 'T2' })
  expect(await drawnRow($)).toContain('Write $0.06 10k')
  // No lifetime given: all of it at $5.
  await begin($, 'T3')
  await request($, { cache_creation_input_tokens: 10_000 }, { turnId: 'T3' })
  expect(await drawnRow($)).toContain('Write $0.05 10k')
})

test('every model in the table has its own prices', async ($, on) => {
  const { begin, request } = engine(on)
  const million = 1_000_000
  const usage = { input_tokens: million, cache_read_input_tokens: million, cache_creation_input_tokens: 2 * million, ephemeral_1h_input_tokens: million, output_tokens: million }
  const cases: [string, string, string, string, string][] = [
    ['claude-opus-5-6', 'Read $0.20', 'Write $13.00', 'Output $20.00', 'Input $4.00'],
    ['claude-opus-5-5', 'Read $0.20', 'Write $13.00', 'Output $20.00', 'Input $4.00'],
    ['claude-sonnet-5-6', 'Read $0.10', 'Write $6.50', 'Output $10.00', 'Input $2.00'],
    ['claude-sonnet-5-5', 'Read $0.10', 'Write $6.50', 'Output $10.00', 'Input $2.00'],
    ['claude-fable-5-2', 'Read $0.20', 'Write $26.00', 'Output $40.00', 'Input $8.00'],
    ['claude-opus-5', 'Read $0.50', 'Write $16.25', 'Output $25.00', 'Input $5.00'],
  ]
  for (const [model, readText, write, output, input] of cases) {
    await begin($, model)
    await request($, usage, { model, turnId: model })
    expect((await drawnRow($)).slice(1)).toEqual([`${readText} 1.0M`, `${write} 2.0M`, output, `${input} 1.0M`])
  }
})

test('Haiku costs more only for a request over 100,000 input tokens, cached ones counted', async ($, on) => {
  const { begin, request } = engine(on)
  const model = 'claude-haiku-5-5'
  const usage = { cache_read_input_tokens: 60_000, cache_creation_input_tokens: 40_000, output_tokens: 100_000 }
  await begin($)
  await request($, usage, { model })
  expect(await drawnRow($)).toContain('Output $0.05')
  await begin($, 'T2')
  await request($, { ...usage, input_tokens: 1 }, { model, turnId: 'T2' })
  expect(await drawnRow($)).toContain('Output $0.25')
})

test('two Haiku requests that are over the limit only together stay at the low price', async ($, on) => {
  const { begin, request } = engine(on)
  const model = 'claude-haiku-5-5'
  await begin($)
  await request($, { cache_read_input_tokens: 60_000, output_tokens: 100_000 }, { model })
  await request($, { cache_read_input_tokens: 60_000, output_tokens: 100_000 }, { model })
  expect(await drawnRow($)).toContain('Output $0.10')
})

test('a dated or [1m] id is its model, and any other spelling is unknown', async ($, on) => {
  const { begin, request } = engine(on)
  const outputFor = async (model: string) => {
    await begin($, model)
    await request($, { output_tokens: 100_000 }, { model, turnId: model })
    return (await drawnRow($))[3]
  }
  for (const model of ['claude-opus-5-20261212', 'claude-opus-5[1m]', 'claude-opus-5-20261212[1m]']) {
    expect(await outputFor(model)).toBe('Output $2.50')
  }
  for (const model of ['claude-opus-5-7', 'claude-opus-5-fast', 'claude-opus-5-6-fast', 'us.anthropic.claude-opus-5-6', 'claude-opus-5-6-v1:0', 'claude-opus', 'gpt-6']) {
    expect(await outputFor(model)).toBe('Output 100k')
  }
})

// ---------------------------------------------------------------- the bar

test('a normal turn and a rebuild look different on the bar', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  expect(await drawnBar($)).toEqual(EMPTY_BAR)
  expect((await shown($)).barAlt).toBe('Last turn')
  await request($, NORMAL)
  // $0.09, $0.08 and $0.04 of $0.21: edges at 42.9, 81.0 and 100.
  expect(await drawnBar($)).toEqual([`${READ} 43%`, `${WRITE} 38%`, `${OUTPUT} 19%`])
  expect((await shown($)).barAlt).toBe('Last turn: read 43%, write 38%, output 19%')
  await begin($, 'T2')
  // $0.002, $1.44 and $0.02 of $1.462: a sliver of read under half a percent isn't drawn.
  await request($, { cache_read_input_tokens: 10_000, cache_creation_input_tokens: 180_000, ephemeral_1h_input_tokens: 180_000, output_tokens: 1000 }, { turnId: 'T2' })
  expect(await drawnBar($)).toEqual([`${WRITE} 99%`, `${OUTPUT} 1%`])
})

test('uncached input shows in the bar and the row only over 1% of the turn', async ($, on) => {
  const { begin, request } = engine(on)
  // Read is $0.099. 249 input tokens are 0.996% of the turn, 251 are 1.004%.
  await begin($)
  await request($, { cache_read_input_tokens: 495_000, input_tokens: 249 })
  expect((await drawnRow($)).join()).not.toContain('Input')
  await begin($, 'T2')
  await request($, { cache_read_input_tokens: 495_000, input_tokens: 251 }, { turnId: 'T2' })
  expect(await drawnRow($)).toContain('Input <$0.01 251')
  expect(await drawnBar($)).toEqual([`${READ} 99%`, `${QUIET} 1%`])
  // $0.09, $0.08, $0.04 and $0.02 of $0.23: edges at 39.1, 73.9, 91.3 and 100.
  await begin($, 'T3')
  await request($, { ...NORMAL, input_tokens: 5000 }, { turnId: 'T3' })
  expect(await drawnRow($)).toEqual(['Turn $0.23', 'Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04', 'Input $0.02 5k'])
  expect(await drawnBar($)).toEqual([`${READ} 39%`, `${WRITE} 35%`, `${OUTPUT} 17%`, `${QUIET} 9%`])
})

test('input that is too small to show still counts in the total', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  // $1.00 of output and $0.0096 of input: $1.0096.
  await request($, { output_tokens: 50_000, input_tokens: 2400 })
  expect(await drawnRow($)).toEqual(['Turn $1.01', 'Read $0.00 0', 'Write $0.00 0', 'Output $1.00'])
})

// ---------------------------------------------------------------- the turn

test('figures grow with each request, stay after the turn, and start over with the next', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  expect(await drawnRow($)).toEqual(['Turn $0.00', 'Read $0.00 0', 'Write $0.00 0', 'Output $0.00'])
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  const row = async () => {
    const { cost, keys } = await shownIn(ui)
    return [cost, ...keys]
  }
  await request($, NORMAL)
  expect((await row())[0]).toBe('Turn $0.21')
  await request($, { cache_read_input_tokens: 500_000, output_tokens: 500 })
  const both = ['Turn $0.32', 'Read $0.19 950k', 'Write $0.08 10k', 'Output $0.05']
  expect(await row()).toEqual(both)
  await $.turn.complete({ turnId: 'T1', reason: 'done' } as never)
  expect(await row()).toEqual(both)
  await begin($, 'T2')
  expect(await row()).toEqual(['Turn $0.00'])
  await ui.unmount()
})

test('a request with no usage changes nothing', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  await request($, NORMAL)
  await request($, null)
  expect((await drawnRow($))[0]).toBe('Turn $0.21')
})

test('token counts read short, and never as 1000k', async ($, on) => {
  const { begin, request } = engine(on)
  for (const [tokens, text] of [[999, '999'], [1000, '1k'], [999_499, '999k'], [999_999, '1.0M'], [1_200_000, '1.2M']] as const) {
    await begin($, text)
    await request($, { cache_read_input_tokens: tokens }, { turnId: text })
    expect((await drawnRow($))[1]).toEndWith(` ${text}`)
  }
})

test('an unknown model shows tokens, no bar, and the engine\'s total without the agents', async ($, on) => {
  const { says, begin, request } = engine(on)
  const model = 'claude-opus-6'
  says.usd = 2
  await begin($)
  says.usd = 2.5
  says.agents = { a1: 0.2 }
  await request($, NORMAL, { model })
  expect(await drawnRow($)).toEqual(['Turn $0.30', 'Read 450k', 'Write 10k', 'Output 2k'])
  expect(await drawnBar($)).toEqual(EMPTY_BAR)
  // One such request is enough to make the turn's dollars incomplete.
  await request($, NORMAL)
  expect((await drawnRow($))[1]).toBe('Read 900k')
  expect(await drawnBar($)).toEqual(EMPTY_BAR)
  // The next turn, on a known model, has dollars again.
  await begin($, 'T2')
  await request($, NORMAL, { turnId: 'T2' })
  expect((await drawnRow($))[0]).toBe('Turn $0.21')
})

test('on an unknown model, Input shows over 1% of the tokens', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  await request($, { cache_read_input_tokens: 99_000, input_tokens: 900 }, { model: 'x' })
  expect((await drawnRow($)).join()).not.toContain('Input')
  await begin($, 'T2')
  await request($, { cache_read_input_tokens: 99_000, input_tokens: 1100 }, { model: 'x', turnId: 'T2' })
  expect(await drawnRow($)).toContain('Input 1k')
})

test('the engine\'s figure is never under zero, and a question mark when the start was missed', async ($, on) => {
  const { says, begin, request } = engine(on)
  says.usd = 2
  await begin($)
  says.usd = 1.5
  await request($, NORMAL, { model: 'x' })
  expect((await drawnRow($))[0]).toBe('Turn $0.00')
  says.usd = 3
  await request($, NORMAL, { model: 'x', turnId: 'T9' })
  // A turn BCK never saw begin holds only its own requests.
  expect((await drawnRow($)).slice(0, 2)).toEqual(['Turn ?', 'Read 450k'])
})

for (const figure of ['usd', 'agents'] as const) {
  test(`a turn works while the engine can't give its ${figure}`, async ($, on) => {
    const { says, load, begin, request } = engine(on)
    await load($)
    await begin($)
    await request($, NORMAL)
    says[figure] = null
    await load($)
    await begin($, 'T2')
    expect((await drawnRow($))[0]).toBe('Turn $0.00')
    const result = await request($, NORMAL, { turnId: 'T2' })
    expect(result.answer).toBe('ok')
    expect(await drawnRow($)).toEqual(['Turn $0.21', 'Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04'])
    await request($, NORMAL, { model: 'x', turnId: 'T2' })
    expect((await drawnRow($))[0]).toBe(figure === 'usd' ? 'Turn ?' : 'Turn $0.00')
  })
}

// ---------------------------------------------------------------- agents

// On an unknown model the turn's cost is the engine's figure without what the agents spent in that turn, so it tells their sum.
const UNKNOWN = { model: 'x' }

test('only what agents spend in a turn is left out of its cost', async ($, on) => {
  const { says, begin, request } = engine(on)
  const cost = async () => (await shown($)).cost
  // The session's cost, the turn's own part of it, and the agents'.
  says.usd = 1
  await begin($)
  says.usd = 1.5
  says.agents = { a1: undefined }
  await request($, NORMAL, UNKNOWN)
  expect(await cost()).toBe('Turn $0.50')
  says.usd = 1.62
  says.agents = { a1: 0.12 }
  await request($, NORMAL, { turnId: 'A', agentId: 'a1' })
  await request($, NORMAL, UNKNOWN)
  expect(await cost()).toBe('Turn $0.50')
  // A background agent goes on in the next turn: only what it adds counts there, $0.03 and another's $0.04.
  await begin($, 'T2')
  says.usd = 1.99
  says.agents = { a1: 0.15, a2: 0.04 }
  await request($, NORMAL, { ...UNKNOWN, turnId: 'T2' })
  expect(await cost()).toBe('Turn $0.30')
})

test('an agent that leaves the engine\'s list keeps its spending, and one started over loses none', async ($, on) => {
  const { says, begin, request } = engine(on)
  says.usd = 1
  says.agents = { a1: 0.5 }
  await begin($)
  // The turn's own requests cost $0.40, and the agents spend nothing, nothing, $0.20 and $0.05, and nothing.
  for (const [usd, agents] of [[1.4, {}], [1.4, { a1: 0.1 }], [1.65, { a1: 0.3, a2: 0.05 }], [1.65, { a1: 0.3 }]] as [number, Record<string, number>][]) {
    says.usd = usd
    says.agents = agents
    await request($, NORMAL, UNKNOWN)
    expect((await shown($)).cost).toBe('Turn $0.40')
  }
})

test('the main display never shows agents, on any surface', async ($, on) => {
  const { says, begin, request, end } = engine(on)
  await begin($)
  says.agents = { a1: 0.12 }
  await request($, NORMAL, { turnId: 'A', agentId: 'a1' })
  await request($, NORMAL)
  await end($)
  for (const surface of SURFACES) {
    expect(await drawnRow($, 200, surface)).toEqual(['Turn $0.21', 'Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04'])
    expect(textsOf((await shown($, 200, surface)).root).join()).not.toContain('Agents')
  }
})

test('an agent\'s own turns and requests leave the main turn alone', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  await request($, NORMAL)
  await begin($, 'A', 'a1')
  await request($, { output_tokens: 50_000 }, { turnId: 'A', agentId: 'a1' })
  expect((await drawnRow($)).slice(0, 2)).toEqual(['Turn $0.21', 'Read $0.09 450k'])
})

test('agents\' spending from before BCK loaded is not counted, and a second start leaves the turn alone', async ($, on) => {
  const { says, load, begin, request } = engine(on)
  says.usd = 1
  says.agents = { a1: 0.4 }
  await load($)
  await begin($)
  says.usd = 1.4
  says.agents = { a1: 0.5 }
  await request($, NORMAL, UNKNOWN)
  expect((await shown($)).cost).toBe('Turn $0.30')
  await load($)
  says.usd = 1.5
  await request($, NORMAL, UNKNOWN)
  expect((await shown($)).cost).toBe('Turn $0.40')
  // The start of the next turn was missed: it holds only its own requests, and no figure from the engine.
  await request($, NORMAL, { ...UNKNOWN, turnId: 'T2' })
  expect((await drawnRow($)).slice(0, 2)).toEqual(['Turn ?', 'Read 450k'])
})

test('an agent\'s cost shows in the pane as soon as the engine measures it', async ($, on) => {
  const { says, begin } = engine(on)
  await begin($)
  says.agents = { a1: 0.12 }
  const measure = (changed: string[]) => $.session.measure({ context: { window: 1 }, rateLimits: [], changed } as never)
  await measure(['context'])
  expect((await drawnPane($)).Agents).toBe(undefined)
  await measure(['cost'])
  expect((await drawnPane($)).Agents?.texts.at(-1)).toBe('$0.12')
})

// ---------------------------------------------------------------- narrow windows

for (const [surface, widths] of [
  // The breakdown with its counts takes 52 cells, or 43 without them, and the remark 24 or 19, with 2 between and 3 for the frame.
  // The first row takes 56 with everything, then 51, 45, 39 and 27.
  ['desktop', [81, 67, 56, 51, 45, 39, 27]],
  // No frame. The first row takes 49, then 44, 38, 30 and 23.
  ['terminal', [78, 64, 49, 44, 38, 30, 23]],
] as const) {
  test(`in a narrow window on the ${surface}, the counts go first, then the remark goes under the breakdown, then the word, the bar, the pane button and the turn cost go`, async ($, on) => {
    const { rest } = engine(on)
    await rest($)
    await press($, 'turn')
    const order = ['counts', 'beside', 'word', 'bar', 'pane', 'cost']
    const seen = async (columns: number) => {
      const { keys, remark: said, place, cost, hasBar, hasPane, stepper } = await shown($, columns, surface)
      expect(stepper).toBe('- 1 + filled')
      const hasCounts = keys[0] === 'Read $0.09 450k'
      expect(keys).toEqual(hasCounts ? ['Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04'] : ['Read $0.09', 'Write $0.08', 'Output $0.04'])
      expect(said).toBe(hasCounts ? 'Cache Rebuild $1.44 180k' : 'Cache Rebuild $1.44')
      const has = { counts: hasCounts, beside: place === 'end', word: cost === 'Turn $0.21', bar: hasBar, pane: hasPane, cost: cost !== undefined }
      return order.filter(one => has[one as keyof typeof has])
    }
    for (const [gone, columns] of widths.entries()) {
      expect(await seen(columns)).toEqual(order.slice(gone))
      expect(await seen(columns - 1)).toEqual(order.slice(gone + 1))
    }
  })
}

test('the counts go no later than the word, also where the second row would still hold them', async ($, on) => {
  const { begin, request } = engine(on)
  await begin($)
  await request($, NORMAL)
  // With no remark, the breakdown and its counts fit from 55.
  expect(await drawnRow($, 56)).toEqual(['Turn $0.21', 'Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04'])
  expect(await drawnRow($, 55)).toEqual(['$0.21', 'Read $0.09', 'Write $0.08', 'Output $0.04'])
})

test('without dollars the tokens stay at every width, also those of Cache Rebuild', async ($, on) => {
  const { clock, says, load, begin, request } = engine(on)
  says.usd = 1
  says.model = 'x'
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await load($)
  await begin($)
  says.usd = 1.3
  await request($, { ...NORMAL, input_tokens: 5000 }, UNKNOWN)
  await press($, 'turn')
  for (const surface of SURFACES) {
    for (const columns of [200, 60, 30]) {
      const { keys, remark: said } = await shown($, columns, surface)
      expect(keys).toEqual(['Read 450k', 'Write 10k', 'Output 2k', 'Input 5k'])
      expect(said).toBe('Cache Rebuild 180k')
    }
  }
})

test('the bar takes the room that is left, and at least 4 cells', async ($, on) => {
  const { says, load, run } = engine(on)
  says.cache = warm(HOUR)
  await load($)
  const width = async (columns: number, surface: RenderSurface) =>
    propsOf(flat((await shown($, columns, surface)).root).find(node => propsOf(node).backgroundColor === 'promptBorder') ?? '').width
  // Time 5, stepper 16, pane button 6 and the gaps 6: 33.
  expect(await width(100, 'terminal')).toBe(67)
  await run($, 'T1', NORMAL)
  // The turn cost takes 10 and a gap, or 5 and a gap without its word.
  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    for (const [columns, cells] of [[100, 55], [49, 4], [48, 8], [44, 4], [43, undefined]] as const) {
      expect(await width(columns, surface)).toBe(cells)
    }
  }
})

for (const surface of SURFACES) {
  test(`nothing on ${surface} is wider than the window, from the narrowest that holds the stepper`, async ($, on) => {
    const { clock, says, load, run, compact } = engine(on)
    const isDesktop = surface === 'desktop'
    const tooWide = async () => {
      const found: string[] = []
      // At 70 the first row has everything, also with the largest cost here.
      for (let columns = isDesktop ? 27 : 23; columns <= 70; columns += 1) {
        const width = needed((await shown($, columns, surface)).root, isDesktop ? 1 / CELL : 1)
        if (width > columns) found.push(`${width} in ${columns}`)
      }
      return found
    }
    says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 999_000 }
    await load($)
    expect(await tooWide()).toEqual([])
    // $1036.17.
    await run($, 'T1', { ...NORMAL, output_tokens: 50_000_000, input_tokens: 9_000_000 })
    await press($, 'turn')
    expect(await tooWide()).toEqual([])
    await clock.advance(HOUR)
    expect(await tooWide()).toEqual([])
    await press($, 'turn')
    expect(await tooWide()).toEqual([])
    await compact($, 'precompute')
    expect(await tooWide()).toEqual([])
  })
}

// ---------------------------------------------------------------- the two rows in each state

/** The first request after the cache was lost: read $0.002, write $1.44, output $0.02. */
const REBUILD: Request = { cache_read_input_tokens: 10_000, cache_creation_input_tokens: 180_000, ephemeral_1h_input_tokens: 180_000, output_tokens: 1000 }
const REBUILD_KEYS = ['Read <$0.01 10k', 'Write $1.44 180k', 'Output $0.02']
const NORMAL_KEYS = ['Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04']
/** What `rest`'s cache would cost to write again: 180,000 tokens at $8 per million. */
const COST_OF_COLD = 'Cache Rebuild $1.44 180k'

/** The second row, the border and the clock. */
const stateOf = async ($: Engine) => {
  const { keys, remark: said, place, border, clock } = await shown($)
  return { keys, remark: said, place, border, clock }
}
const CLOSED = { keys: [], remark: undefined, place: undefined }
/** The border and the clock with this share of the lifetime left. */
const NEEDS_NOTHING = (share: number) => ({ border: 'promptBorder', clock: { ring: RING, left: { color: READ, share } } })
const NEEDS_YOU = (share: number) => ({ border: WRITE, clock: { ring: RING, left: { color: WRITE, share } } })
const IS_COLD = { border: WRITE, clock: { ring: WRITE, left: undefined } }

test('when calm, or under 10 minutes with a ping coming, the second row is closed and nothing is colored', async ($, on) => {
  const { clock, rest } = engine(on)
  await rest($)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_NOTHING(1) })
  // 9 minutes left, which the clock shows as 10 of 60.
  await clock.advance(51 * MINUTE)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_NOTHING(0.167) })
})

test('under 10 minutes with no ping coming, only the border and the clock change color', async ($, on) => {
  const { clock, rest } = engine(on)
  await rest($, { isOn: false })
  await clock.advance(50 * MINUTE)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_NOTHING(0.167) })
  await clock.advance(CHECK)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_YOU(0.167) })
  // A ping that will come takes the color away.
  await press($, 'more')
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_NOTHING(0.167) })
})

test('after a rebuild the breakdown and Cache Rebuild are open, and nothing is colored', async ($, on) => {
  const { rest, run } = engine(on)
  await rest($)
  await run($, 'T2', REBUILD)
  expect(await stateOf($)).toEqual({ keys: REBUILD_KEYS, remark: COST_OF_COLD, place: 'end', ...NEEDS_NOTHING(1) })
})

test('on a cold cache only the message shows, also after a rebuild, and the bar and the cost stay the last turn\'s', async ($, on) => {
  const { clock, rest, run } = engine(on)
  await rest($, { isOn: false })
  await clock.advance(HOUR)
  const cold = { keys: [], remark: WARNING, place: 'under', ...IS_COLD }
  expect(await stateOf($)).toEqual(cold)
  expect(await shown($)).toMatchObject({ cost: 'Turn $0.21', bar: NORMAL_BAR })
  await run($, 'T2', REBUILD)
  expect(await stateOf($)).toEqual(cold)
  expect(await shown($)).toMatchObject({ cost: 'Turn $1.46', bar: [`${WRITE} 99%`, `${OUTPUT} 1%`] })
})

test('on a cold cache with a summary waiting, the message says so', async ($, on) => {
  const { clock, summarized } = engine(on)
  await summarized($)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_YOU(0.167) })
  await clock.advance(6 * MINUTE)
  expect(await stateOf($)).toEqual({ keys: [], remark: 'Next message starts from a summary', place: 'under', ...IS_COLD })
})

test('a press on the turn cost opens the breakdown, with Cache Rebuild on a warm cache and the message on a cold one', async ($, on) => {
  const { clock, rest } = engine(on)
  await rest($, { isOn: false })
  const outline = async () => {
    const button = flat((await shown($)).root).find(node => propsOf(node).key === 'turn') ?? ''
    return flat(button).map(node => propsOf(node).borderColor).find(color => color !== undefined)
  }
  expect(await outline()).toBe('promptBorder')
  await press($, 'turn')
  expect(await stateOf($)).toEqual({ keys: NORMAL_KEYS, remark: COST_OF_COLD, place: 'end', ...NEEDS_NOTHING(1) })
  expect(await outline()).toBe(READ)
  await clock.advance(HOUR)
  expect(await stateOf($)).toEqual({ keys: NORMAL_KEYS, remark: WARNING, place: 'after', ...IS_COLD })
  await press($, 'turn')
  expect(await stateOf($)).toEqual({ keys: [], remark: WARNING, place: 'under', ...IS_COLD })
  await press($, 'turn')
  expect((await stateOf($)).keys).toEqual(NORMAL_KEYS)
})

test('while a summary waits on a warm cache, an open breakdown has no Cache Rebuild, and the next message brings it back', async ($, on) => {
  const { summarized, run } = engine(on)
  await summarized($)
  await press($, 'turn')
  // 6 minutes left, with no ping coming.
  expect(await stateOf($)).toEqual({ ...CLOSED, keys: NORMAL_KEYS, ...NEEDS_YOU(0.167) })
  await run($, 'T2', NORMAL)
  await press($, 'turn')
  expect(await stateOf($)).toMatchObject({ keys: NORMAL_KEYS, remark: COST_OF_COLD })
})

const isOpen = async ($: Engine) => (await shown($)).keys.length > 0

test('a turn that writes more than it reads is a rebuild, but not the first of a session or after a compaction', async ($, on) => {
  const { says, load, run, compact } = engine(on)
  await load($)
  const opensAfter = async (id: string) => {
    await run($, id, REBUILD)
    return isOpen($)
  }
  expect(await opensAfter('T1')).toBe(false)
  expect(await opensAfter('T2')).toBe(true)
  for (const trigger of ['manual', 'auto'] as const) {
    await compact($, trigger)
    expect(await opensAfter(`${trigger} 1`)).toBe(false)
    expect(await opensAfter(`${trigger} 2`)).toBe(true)
  }
  // These leave the conversation as it was.
  await compact($, 'manual', 'a1')
  expect(await opensAfter('T3')).toBe(true)
  await compact($, 'precompute')
  expect(await opensAfter('T4')).toBe(true)
  says.isCompactionSkipped = true
  await compact($, 'manual')
  expect(await opensAfter('T5')).toBe(true)
})

for (const [why, fields, isRebuild] of [['holds a conversation', {}, true], ['is empty', { context_tokens: 0 }, false]] as const) {
  test(`the first turn of a reopened session that ${why} is ${isRebuild ? '' : 'not '}a rebuild`, async ($, on) => {
    const { load, reopen, run } = engine(on)
    await reopen($, fields)
    await load($)
    await run($, 'T1', REBUILD)
    expect(await isOpen($)).toBe(isRebuild)
  })
}

test('only a turn\'s first request with figures tells a rebuild, and only by writing more than it reads', async ($, on) => {
  const { load, begin, request, end, run } = engine(on)
  await load($)
  await run($, 'T0', NORMAL)
  const tokens = (read: number, write: number): Request => ({ cache_read_input_tokens: read, cache_creation_input_tokens: write })
  for (const [i, [requests, isRebuild]] of ([
    [[REBUILD, NORMAL], true],
    [[NORMAL, REBUILD], false],
    [[null, REBUILD], true],
    [[tokens(50_000, 50_000)], false],
    [[tokens(50_000, 50_001)], true],
    // A large new file: the writes are most of the turn's cost.
    [[tokens(450_000, 200_000)], false],
    [[], false],
  ] as [(Request | null)[], boolean][]).entries()) {
    const turnId = `R${i}`
    await begin($, turnId)
    // An agent's request is not the turn's.
    await request($, isRebuild ? NORMAL : REBUILD, { turnId: 'A', agentId: 'a1' })
    for (const usage of requests) await request($, usage, { turnId })
    // Not while Claude works.
    expect(await isOpen($)).toBe(false)
    await end($, turnId)
    expect(await isOpen($)).toBe(isRebuild)
  }
})

test('a press on the turn cost counts until the next turn starts', async ($, on) => {
  const { rest, run, begin, request, end, measure } = engine(on)
  await rest($)
  await press($, 'turn')
  await measure($)
  expect(await isOpen($)).toBe(true)
  await begin($, 'T2')
  expect(await isOpen($)).toBe(false)
  // Opened during a turn, it is still open after it.
  await press($, 'turn')
  await request($, NORMAL, { turnId: 'T2' })
  await end($, 'T2')
  expect(await isOpen($)).toBe(true)
  await run($, 'T3', REBUILD)
  expect(await isOpen($)).toBe(true)
  await press($, 'turn')
  await measure($)
  expect(await isOpen($)).toBe(false)
  await run($, 'T4', REBUILD)
  expect(await isOpen($)).toBe(true)
})

test('during a turn there is no message, no colored border and no colored ring', async ($, on) => {
  const { clock, rest, begin, end } = engine(on)
  await rest($, { isOn: false })
  await clock.advance(55 * MINUTE)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_YOU(0.083) })
  await begin($, 'T2')
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_NOTHING(0.083) })
  await clock.advance(5 * MINUTE)
  expect(await stateOf($)).toEqual({ ...CLOSED, border: 'promptBorder', clock: { ring: RING, left: undefined } })
  await end($, 'T2', true)
  expect(await stateOf($)).toEqual({ keys: [], remark: WARNING, place: 'under', ...IS_COLD })
})

test('an unknown cache has an empty, quiet clock', async ($, on) => {
  const { begin, end } = engine(on)
  await begin($)
  await end($)
  expect(await stateOf($)).toEqual({ ...CLOSED, border: 'promptBorder', clock: { ring: RING, left: undefined } })
})

test('on a 5-minute cache the clock moves by the minute, and warns under 1 minute', PINGS('3'), async ($, on) => {
  const { clock, says, load, run } = engine(on)
  says.cache = { ...warm(0), expiresAt: clock.now() + 5 * MINUTE, ttl: '5m', recacheTokens: 180_000 }
  await load($)
  await run($, 'T1', NORMAL)
  // The time since the last step, and the share after it.
  for (const [wait, share] of [[0, 1], [MINUTE - CHECK, 1], [CHECK, 0.8], [MINUTE, 0.6], [MINUTE, 0.4], [MINUTE, 0.2]] as const) {
    await clock.advance(wait)
    expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_NOTHING(share) })
  }
  await clock.advance(CHECK)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_YOU(0.2) })
})

test('after a ping with an error the border lights up', async ($, on) => {
  const { clock, says, rest } = engine(on)
  await rest($)
  says.fork = () => ({ isAnswered: false, reason: 'nothing-to-fork' }) as ModelForkResult
  await clock.advance(UNTIL_PING - CHECK)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_NOTHING(0.083) })
  await clock.advance(CHECK)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...NEEDS_YOU(0.083) })
})

test('with pings left but under 30 seconds to send one, the border lights up by itself', PINGS('8'), async ($, on) => {
  const { clock, says, rest } = engine(on)
  await rest($)
  // The ping counts, but the engine's expiry time doesn't move.
  says.fork = () => ({ isAnswered: false, reason: 'empty-reply', usage: { ...NO_USAGE, cache_read_input_tokens: 180_000 } }) as ModelForkResult
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  await clock.advance(HOUR - 30_000)
  expect((await shownIn(ui)).border).toBe('promptBorder')
  await clock.advance(CHECK)
  expect((await shownIn(ui)).border).toBe(WRITE)
  await ui.unmount()
})

test('the clock is rounded up to the next 5 minutes', async ($, on) => {
  const { clock, says, load } = engine(on)
  for (const [left, share] of [[60 * MINUTE, 1], [55 * MINUTE + 1000, 1], [55 * MINUTE, 0.917], [35 * MINUTE + 1000, 0.667], [35 * MINUTE, 0.583], [1000, 0.083]] as const) {
    says.cache = { ...warm(0), expiresAt: clock.now() + left }
    await load($)
    expect((await shown($)).clock?.left?.share).toBe(share)
  }
})

test('the display draws again at each step of the clock, at 10 minutes and at cold, and never between', async ($, on) => {
  const { clock, says, load } = engine(on)
  let draws = 0
  on('state.get', { plugin: 'theme-hub' } as never, () => {
    draws += 1
    return { value: { value: null, version: 1 } } as never
  })
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await load($)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  await shownIn(ui)
  /** When it drew, in seconds left. */
  const drawnAt: number[] = []
  for (let left = 3600 - 5; left >= -600; left -= 5) {
    const before = draws
    await clock.advance(CHECK)
    await shownIn(ui)
    for (let i = before; i < draws; i += 1) drawnAt.push(left)
  }
  await ui.unmount()
  expect(drawnAt).toEqual([55, 50, 45, 40, 35, 30, 25, 20, 15, 10].map(minutes => minutes * 60).concat(595, 300, 0))
})

test('the stepper never moves: at 0, at 8 and on a 5-minute cache a dead button stays, dim', PINGS('7'), async ($, on) => {
  const { clock, says, rest, load } = engine(on)
  await rest($)
  const elements = async (surface: RenderSurface) => flat((await shown($, 200, surface)).root).length
  const before = await Promise.all(SURFACES.map(elements))
  const check = async (stepper: string) => {
    for (const [i, surface] of SURFACES.entries()) {
      expect((await shown($, 200, surface)).stepper).toBe(stepper)
      expect(await elements(surface)).toBe(before[i])
    }
  }
  await check('- 7 + filled')
  await press($, 'more')
  await check('- 8 (+) filled')
  await press($, 'more')
  await check('- 8 (+) filled')
  await turnOff($)
  await check('(-) 0 + empty')
  await press($, 'less')
  await check('(-) 0 + empty')
  says.cache = { ...warm(0), expiresAt: clock.now() + 5 * MINUTE, ttl: '5m', recacheTokens: 180_000 }
  await load($)
  await check('(-) 0 (+) empty')
  // The number is dim there too.
  const color = async () => propsOf(flat((await shown($)).root).find(node => typeof node !== 'string' && node.type === 'Text' && textsOf(node)[0] === '0') ?? '').color
  expect(await color()).toBe('inactive')
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await load($)
  expect(await color()).toBe('text')
})

test('with the pings used up the flame stays filled, and one press on - turns the warmer off', PINGS('2'), async ($, on) => {
  const { clock, rest } = engine(on)
  await rest($)
  await clock.advance(2 * UNTIL_PING)
  expect(await warmerNow($)).toEqual(LEFT(0))
  await press($, 'less')
  expect(await warmerNow($)).toEqual(OFF())
})

// ---------------------------------------------------------------- the timer

// The kit's clocks don't move the `Date.now()` that the timer reads, so these two wait in real time.
declare const setTimeout: (done: () => void, ms: number) => void
const waitUntil = async (at: number) => {
  while (Date.now() < at) await new Promise<void>(done => setTimeout(done, 20))
}

test('the timer ticks by itself, and under 10 minutes its color stays that of text', async ($, on) => {
  const { says, load } = engine(on)
  says.cache = warm(10 * MINUTE + 1000)
  const lowAt = Date.now() + 1000
  await load($)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toMatch(/^10:01 text$/)
  await waitUntil(lowAt + 50)
  await ui.advance(1000)
  expect(await ttlOf(ui)).toMatch(/^(10:00|09:59) text$/)
  await ui.unmount()
})

test('the timer goes cold by itself', async ($, on) => {
  const { says, load } = engine(on)
  says.cache = warm(1000)
  const coldAt = Date.now() + 1000
  await load($)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toBe('00:01 text')
  await waitUntil(coldAt + 50)
  await ui.advance(1000)
  expect(await ttlOf(ui)).toBe('Cold text')
  await ui.unmount()
})

test('the timer follows each request and each measurement, and shows when the cache is empty or unknown', async ($, on) => {
  const { says, begin, request } = engine(on)
  await begin($)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toBe('--:-- text')
  says.cache = warm(HOUR)
  await request($, NORMAL)
  expect(await ttlOf(ui)).toMatch(/^(60:00|59:59) text$/)
  const measure = (promptCache?: SessionPromptCache) =>
    $.session.measure({ context: { window: 1 }, rateLimits: [], changed: ['promptCache'], ...(promptCache ? { promptCache } : {}) } as never)
  await measure(warm(30 * MINUTE))
  expect(await ttlOf(ui)).toMatch(/^(30:00|29:59) text$/)
  await measure({ isWarm: false, ttl: '1h' })
  expect(await ttlOf(ui)).toBe('Cold text')
  await measure()
  expect(await ttlOf(ui)).toBe('--:-- text')
  await ui.unmount()
})

test('a reading that fails keeps the last expiry time', async ($, on) => {
  const { says, load, begin } = engine(on)
  says.cache = warm(HOUR)
  await load($)
  says.usd = null
  await begin($)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toMatch(/^(60:00|59:59) text$/)
  await ui.unmount()
})

// ---------------------------------------------------------------- the resume warning

/** The last row of the pane's Cache box. */
const IS_OFF = ['Warmer', 'Off']
const WARNING = 'Next message: about $1.44, rewrites 180k tokens'

test('a cold cache warns of what the next message costs, by its lifetime and model, and of the tokens where there is room', async ($, on) => {
  const { says, load, run } = engine(on)
  await run($, 'T1', NORMAL)
  // 180,000 tokens at $8 per million.
  says.cache = cold(180_000)
  await load($)
  // The tokens go with the word `Turn`; the message's own 47 cells and the frame would fit in 50.
  for (const [surface, columns, text] of [
    ['desktop', 56, WARNING],
    ['desktop', 55, 'Next message: about $1.44'],
    ['desktop', 27, 'Next message: about $1.44'],
    ['terminal', 49, WARNING],
    ['terminal', 48, 'Next message: about $1.44'],
  ] as const) {
    expect(await remark($, columns, surface)).toBe(text)
  }
  expect(await drawnBar($)).toEqual(NORMAL_BAR)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toBe('Cold text')
  expect((await ui.find({ type: 'Text', text: WARNING }))?.props.color).toBe('text')
  await ui.unmount()
  // At $5 per million.
  says.cache = cold(180_000, '5m')
  await load($)
  expect(await remark($)).toBe('Next message: about $0.90, rewrites 180k tokens')
  // Haiku over 100,000 tokens: $1 per million.
  says.cache = cold(180_000)
  says.model = 'claude-haiku-5-5'
  await load($)
  expect(await remark($)).toBe('Next message: about $0.18, rewrites 180k tokens')
})

for (const [why, model] of [['of an unknown model', 'claude-opus-6'], ['with no model to read', null]] as const) {
  test(`the warning ${why} has tokens and no dollars`, async ($, on) => {
    const { says, load } = engine(on)
    says.cache = cold(180_000)
    says.model = model
    await load($)
    for (const columns of [200, 27]) expect(await remark($, columns)).toBe('Next message rewrites 180k tokens')
    expect((await drawnPane($)).Cache?.texts).toEqual(['Cold', 'Next message rewrites 180k tokens', 'Lifetime', '1 hour', ...IS_OFF])
  })
}

test('no warning on a warm cache, or without a token count', async ($, on) => {
  const { says, load, run } = engine(on)
  await run($, 'T1', NORMAL)
  for (const cache of [{ ...warm(HOUR), recacheTokens: 180_000 }, cold(), cold(0)]) {
    says.cache = cache
    await load($)
    expect(await shown($)).toMatchObject({ cost: 'Turn $0.21', bar: NORMAL_BAR, remark: undefined })
  }
})

test('no warning during a turn; after an aborted one it is back', async ($, on) => {
  const { says, begin, end } = engine(on)
  says.cache = cold(180_000)
  await begin($)
  expect(await shown($)).toMatchObject({ cost: 'Turn $0.00', remark: undefined })
  // An agent's end is not the turn's.
  await $.turn.complete({ turnId: 'A', agentId: 'a1', reason: 'answer', isAborted: false, answer: '', durationMs: 1 } as never)
  expect(await shown($)).toMatchObject({ cost: 'Turn $0.00', remark: undefined })
  await end($, 'T1', true)
  expect(await remark($)).toBe(WARNING)
})

test('the resumeWarning setting at off hides the message, and the timer, the border and the clock still say Cold', { options: { resumeWarning: 'off' } }, async ($, on) => {
  const { says, load, run, reopen, compact } = engine(on)
  await reopen($)
  await load($)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...IS_COLD })
  await run($, 'T1', NORMAL)
  says.cache = cold(180_000)
  await load($)
  expect(await stateOf($)).toEqual({ ...CLOSED, ...IS_COLD })
  expect(await shown($)).toMatchObject({ cost: 'Turn $0.21', bar: NORMAL_BAR })
  await press($, 'turn')
  expect(await stateOf($)).toEqual({ ...CLOSED, keys: NORMAL_KEYS, ...IS_COLD })
  await compact($, 'precompute')
  expect(await remark($)).toBe(undefined)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toBe('Cold text')
  await ui.unmount()
})

test('a reopened session warns before its first message, and no more after it', async ($, on) => {
  const { says, load, begin, end, reopen } = engine(on)
  says.context = 180_000
  await reopen($)
  await load($)
  // An empty bar and no turn cost.
  expect(await stateOf($)).toEqual({ keys: [], remark: WARNING, place: 'under', ...IS_COLD })
  expect(await shown($)).toMatchObject({ bar: EMPTY_BAR, cost: undefined, hasPane: true })
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toBe('Cold text')
  await ui.unmount()
  expect((await drawnPane($)).Cache).toEqual({ texts: ['Cold', 'Next message: about $1.44', 'Context', '180k of 1.0M', ...IS_OFF], border: 'warning' })
  await begin($)
  await end($, 'T1', true)
  expect(await shown($)).toMatchObject({ cost: 'Turn $0.00', remark: undefined })
})

test('a reopened session that is compacted before its first message warns no more', async ($, on) => {
  const { load, reopen, compact } = engine(on)
  await reopen($)
  await load($)
  await compact($, 'manual', 'a1')
  expect(await remark($)).toBe(WARNING)
  await compact($, 'manual')
  expect((await drawnPane($)).Cache?.texts).toEqual(['Unknown', ...IS_OFF])
})

test('a reopened session with no price warns in tokens, and one still cached or empty does not warn', async ($, on) => {
  const { says, load, reopen } = engine(on)
  says.usd = null
  await reopen($, { estimated_cache_write_usd: undefined })
  await load($)
  expect(await remark($)).toBe('Next message rewrites 180k tokens')
  for (const fields of [{ prompt_cache_likely_expired: false }, { prompt_cache_likely_expired: undefined }, { context_tokens: 0 }, { context_tokens: undefined }]) {
    await reopen($, fields)
    expect((await drawnPane($)).Cache?.texts).toEqual(['Unknown', ...IS_OFF])
  }
})

/** A transcript's lines for one request and its response. `ago` is how long ago the request went out, in ms. */
const recorded = (ago: number, written: { '1h'?: number; '5m'?: number }, o: { id?: string; read?: number; hasRequest?: boolean; fields?: object } = {}) => {
  const { id = 'm1', read = 0, hasRequest = true, fields = {} } = o
  const at = (ms: number) => new Date(ms).toISOString()
  const usage = {
    cache_read_input_tokens: read,
    cache_creation_input_tokens: (written['1h'] ?? 0) + (written['5m'] ?? 0),
    cache_creation: { ephemeral_1h_input_tokens: written['1h'] ?? 0, ephemeral_5m_input_tokens: written['5m'] ?? 0 },
  }
  const sent = Date.now() - ago
  return [
    ...(hasRequest ? [{ type: 'api-request', timestamp: at(sent) }] : []),
    // A response takes a while, and can take several rows.
    { type: 'assistant', timestamp: at(sent + 20_000), message: { id, usage }, ...fields },
    { type: 'user', timestamp: at(sent + 25_000), message: { content: 'x' } },
    { type: 'assistant', timestamp: at(sent + 30_000), message: { id, usage }, ...fields },
  ]
    .map(line => `${JSON.stringify(line)}\n`)
    .join('')
}
const STILL_CACHED = { prompt_cache_likely_expired: false, seconds_since_last_response: 90 }
const drawnTtl = async ($: Engine) => {
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  const text = await ttlOf(ui)
  await ui.unmount()
  return text
}

test('a session reopened on a warm cache shows its time left before any message, by the lifetime its transcript records', async ($, on) => {
  const { says, load, reopen, run } = engine(on)
  says.context = 180_000
  says.transcript = recorded(2 * MINUTE, { '1h': 500 })
  const sentAt = Date.parse(/"timestamp":"([^"]+)"/.exec(says.transcript)?.[1] ?? '')
  await reopen($, STILL_CACHED)
  await load($)
  // From the request, not from its response 30 seconds later.
  expect(await drawnTtl($)).toMatch(/^(58:00|57:5\d) text$/)
  expect(await shown($)).toMatchObject({ bar: EMPTY_BAR, cost: undefined, remark: undefined })
  const lines = [`Until ${timeAt(sentAt + HOUR)}: from $0.04`, 'to read 180k', 'After that: about $1.44', 'to rebuild']
  expect((await drawnPane($)).Cache?.texts).toEqual([...lines, 'Lifetime', '1 hour', 'Context', '180k of 1.0M', ...IS_OFF])
  says.transcript = recorded(2 * MINUTE, { '5m': 500 })
  await reopen($, STILL_CACHED)
  expect(await drawnTtl($)).toMatch(/^(03:00|02:5\d) text$/)
  expect((await drawnPane($)).Cache?.texts).toContain('5 minutes')
  // From the first message on, the engine's own figure counts.
  says.cache = warm(HOUR)
  await run($, 'T1', NORMAL)
  expect(await drawnTtl($)).toMatch(/^(60:00|59:5\d) text$/)
})

test('a reopened session whose cache runs out before the first message turns cold and warns by itself', async ($, on) => {
  const { clock, says, load, reopen } = engine(on)
  says.transcript = recorded(HOUR - 12_000, { '1h': 500 })
  await reopen($, STILL_CACHED)
  await load($)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  await clock.advance(5000)
  expect((await shownIn(ui)).remark).toBe(undefined)
  await clock.advance(10_000)
  expect((await shownIn(ui)).remark).toBe(WARNING)
  await ui.unmount()
})

test('the lifetime is that of the last cache write in the main conversation', async ($, on) => {
  const { says, load, reopen } = engine(on)
  await load($)
  const shown = async (transcript: string, fields = {}) => {
    says.transcript = transcript
    await reopen($, { ...STILL_CACHED, ...fields })
    return drawnTtl($)
  }
  const older = recorded(20 * MINUTE, { '5m': 500 }, { id: 'm0' })
  expect(await shown(older + recorded(2 * MINUTE, { '1h': 500 }))).toMatch(/^(58:00|57:5\d)/)
  // A request that only read renews what the last write was given, and one that used no cache renews nothing.
  expect(await shown(recorded(20 * MINUTE, { '1h': 500 }, { id: 'm0' }) + recorded(2 * MINUTE, {}, { read: 500 }))).toMatch(/^(58:00|57:5\d)/)
  expect(await shown(recorded(20 * MINUTE, { '1h': 500 }, { id: 'm0' }) + recorded(2 * MINUTE, {}))).toMatch(/^(40:00|39:5\d)/)
  // Written for both: the shorter one ends first.
  expect(await shown(recorded(2 * MINUTE, { '1h': 500, '5m': 500 }))).toMatch(/^(03:00|02:5\d)/)
  // Not an agent's, not a line that is cut off, and not one quoted in a message.
  const agent = recorded(MINUTE, { '5m': 500 }, { id: 'm2', hasRequest: false, fields: { isSidechain: true } })
  const quoted = `${JSON.stringify({ type: 'user', message: { content: recorded(MINUTE, { '5m': 500 }) } })}\n`
  expect(await shown(recorded(2 * MINUTE, { '1h': 500 }) + agent + quoted + '{"type":"assis')).toMatch(/^(58:00|57:5\d)/)
  // Far more text than BCK reads, and the write near its end.
  expect(await shown('x'.repeat(3_000_000) + '\n' + recorded(2 * MINUTE, { '1h': 500 }))).toMatch(/^(58:00|57:5\d)/)
  // A transcript with no request times: the event's age of the last response, 90 seconds.
  expect(await shown(recorded(2 * MINUTE, { '1h': 500 }, { hasRequest: false }))).toMatch(/^(58:30|58:2\d)/)
})

test('a reopened session shows no time when nothing tells the lifetime, and Cold when Claude Code says so', async ($, on) => {
  const { says, load, reopen } = engine(on)
  await load($)
  for (const transcript of [null, '', recorded(2 * MINUTE, {}), 'null\n7\n{"type":"assistant"}\n{"type":"assistant","message":{"usage":null}}\n']) {
    says.transcript = transcript
    await reopen($, STILL_CACHED)
    expect((await drawnPane($)).Cache?.texts).toEqual(['Unknown', ...IS_OFF])
  }
  says.transcript = recorded(2 * MINUTE, { '1h': 500 }, { hasRequest: false })
  await reopen($, { ...STILL_CACHED, seconds_since_last_response: undefined })
  expect((await drawnPane($)).Cache?.texts).toEqual(['Unknown', ...IS_OFF])
  await reopen($)
  expect(await drawnTtl($)).toBe('Cold text')
  expect(await remark($)).toBe(WARNING)
})

test('a summary that waits is what the next message starts from, until it is used', async ($, on) => {
  const { says, load, begin, end, run, compact } = engine(on)
  await run($, 'T1', NORMAL)
  says.cache = cold(180_000)
  await load($)
  await compact($, 'precompute')
  for (const columns of [200, 27]) expect(await remark($, columns)).toBe('Next message starts from a summary')
  expect(await drawnBar($)).toEqual(NORMAL_BAR)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /summary/ }))?.props.color).toBe('text')
  await ui.unmount()
  expect((await cacheBox($)).notes).toEqual(['Next message starts from a summary'])
  // An agent's compaction, or one that was refused, uses nothing.
  await compact($, 'auto', 'a1')
  says.isCompactionSkipped = true
  await compact($, 'auto')
  expect(await remark($)).toBe('Next message starts from a summary')
  says.isCompactionSkipped = false
  await compact($, 'auto')
  // The size that the warning would give is gone too.
  expect(await remark($)).toBe(undefined)
  await load($)
  expect(await remark($)).toBe(WARNING)
  await compact($, 'precompute')
  await begin($, 'T2')
  await end($, 'T2', true)
  expect(await remark($)).toBe(WARNING)
})

test('no summary waits when it was refused, was an agent\'s, or was made during a turn', async ($, on) => {
  const { says, begin, end, compact } = engine(on)
  says.cache = cold(180_000)
  await begin($)
  await compact($, 'precompute')
  await end($)
  await compact($, 'precompute', 'a1')
  says.isCompactionSkipped = true
  await compact($, 'precompute')
  expect(await remark($)).toBe(WARNING)
  // A whole turn went by while this one was written.
  says.isCompactionSkipped = false
  says.whileCompacting = async () => {
    await begin($, 'T2')
    await end($, 'T2')
  }
  await compact($, 'precompute')
  expect(await remark($)).toBe(WARNING)
})

test('the display draws again once when the cache expires, after two starts as well', async ($, on) => {
  const { clock, says, load } = engine(on)
  let draws = 0
  on('state.get', { plugin: 'theme-hub' } as never, () => {
    draws += 1
    return { value: { value: null, version: 1 } } as never
  })
  says.cache = { ...warm(12_000), recacheTokens: 180_000 }
  await load($)
  await load($)
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  const before = draws
  await clock.advance(10_000)
  expect((await shownIn(ui)).remark).toBe(undefined)
  expect(draws).toBe(before)
  await clock.advance(5000)
  expect((await shownIn(ui)).remark).toBe(WARNING)
  await clock.advance(60_000)
  expect(draws).toBe(before + 1)
  // A cache that came after the timer started, and expires in its turn.
  const measure = { context: { window: 1 }, rateLimits: [], changed: ['promptCache'] }
  await $.session.measure({ ...measure, promptCache: { isWarm: true, expiresAt: clock.now() + 8000, ttl: '1h', recacheTokens: 90_000 } } as never)
  expect((await shownIn(ui)).remark).toBe(undefined)
  await clock.advance(10_000)
  expect((await shownIn(ui)).remark).toBe('Next message: about $0.72, rewrites 90k tokens')
  await ui.unmount()
})

// ---------------------------------------------------------------- the warmer

test('the stepper is off at first, and its buttons turn the warmer on and off on every surface', async ($, on) => {
  const { rest } = engine(on)
  await rest($, { isOn: false })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...band(), surface })
    const stepper = async () => (await shownIn(ui)).stepper
    const row = async () => (await drawnPane($, 80, surface)).Cache?.texts.slice(-2)
    expect(await stepper()).toBe('(-) 0 + empty')
    await ui.press({ key: 'more' })
    expect(await stepper()).toBe('- 1 + filled')
    expect(await row()).toEqual(['Warmer', '1 ping left'])
    await ui.press({ key: 'more' })
    expect(await stepper()).toBe('- 2 + filled')
    await ui.press({ key: 'less' })
    await ui.press({ key: 'less' })
    expect(await stepper()).toBe('(-) 0 + empty')
    expect(await row()).toEqual(IS_OFF)
    await ui.unmount()
  }
})

test('a press takes the pings left one up or down, between 0 and 8, and makes that the number chosen', () => {
  const on = (chosen: number, left = chosen): Warmer => ({ chosen, left, stoppedBy: null })
  const stopped = (stoppedBy: 'miss' | 'error'): Warmer => ({ chosen: 0, left: 0, stoppedBy })
  for (const [before, by, after] of [
    [on(0), 1, on(1)],
    [on(1), -1, on(0)],
    [on(8), 1, on(8)],
    [on(0), -1, on(0)],
    // After some pings.
    [on(3, 1), 1, on(2)],
    [on(3, 1), -1, on(0)],
    // With the pings used up, `-` turns it off.
    [on(3, 0), 1, on(1)],
    [on(3, 0), -1, on(0)],
    [stopped('miss'), 1, on(1)],
    [stopped('error'), -1, on(0)],
  ] as [Warmer, 1 | -1, Warmer][]) {
    expect(step(before, by)).toEqual(after)
  }
})

test('a message fills the pings left up to the number chosen, and clears what stopped the warmer', () => {
  expect(refill({ chosen: 3, left: 1, stoppedBy: null })).toEqual({ chosen: 3, left: 3, stoppedBy: null })
  expect(refill({ chosen: 3, left: 0, stoppedBy: null })).toEqual({ chosen: 3, left: 3, stoppedBy: null })
  expect(refill({ chosen: 0, left: 0, stoppedBy: 'miss' })).toEqual({ chosen: 0, left: 0, stoppedBy: null })
})

test('a ping that worked takes one off the pings left, and one that failed takes both numbers to 0', () => {
  const some: Warmer = { chosen: 3, left: 2, stoppedBy: null }
  expect(afterPing(some, null)).toEqual({ chosen: 3, left: 1, stoppedBy: null })
  expect(afterPing({ ...some, left: 0 }, null)).toEqual({ chosen: 3, left: 0, stoppedBy: null })
  for (const trouble of ['miss', 'error'] as const) {
    expect(afterPing(some, trouble)).toEqual({ chosen: 0, left: 0, stoppedBy: trouble })
  }
})

test('the pings setting is the number a session starts at, and its pings go out without a press', PINGS('3'), async ($, on) => {
  const { clock, says, sent, load, run } = engine(on)
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await load($)
  expect(await warmerNow($)).toEqual(LEFT(3))
  await run($, 'T1', NORMAL)
  expect(await warmerNow($)).toEqual(LEFT(3))
  await clock.advance(UNTIL_PING)
  expect(sent.pings).toHaveLength(1)
  expect(await warmerNow($)).toEqual(LEFT(2))
  // A message after some of the pings.
  await run($, 'T2', NORMAL)
  expect(await warmerNow($)).toEqual(LEFT(3))
})

test('a second start keeps the number, after a ping and after the user turned the warmer off', PINGS('3'), async ($, on) => {
  const { clock, says, load, rest, run } = engine(on)
  await rest($)
  await clock.advance(UNTIL_PING)
  await load($)
  expect(await warmerNow($)).toEqual(LEFT(2))
  await turnOff($)
  await load($)
  expect(await warmerNow($)).toEqual(OFF())
  await run($, 'T2', NORMAL)
  expect(await warmerNow($)).toEqual(OFF())
  // Turned on again, it counts from there and not from the setting, also after the next message.
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await load($)
  await press($, 'more')
  expect(await warmerNow($)).toEqual(LEFT(1))
  await run($, 'T3', NORMAL)
  expect(await warmerNow($)).toEqual(LEFT(1))
})

test('after /clear the setting\'s number is back, also when the user had turned the warmer off', PINGS('3'), async ($, on) => {
  const { clock, says, rest, measure } = engine(on)
  // The kit can't wipe its own state, so this test keeps BCK's as the app does.
  const state = new Map<string, { value: unknown; version: number }>()
  const kept = (key: string) => state.get(key) ?? { value: undefined, version: 0 }
  on('state.get', { plugin: 'bck' } as never, (_$, e) => ({ value: kept((e as { key: string }).key) }) as never)
  on('state.set', { plugin: 'bck' } as never, (_$, e) => {
    const { key, value, ifVersion } = e as { key: string; value: unknown; ifVersion?: number }
    const { version } = kept(key)
    if (ifVersion !== undefined && ifVersion !== version) return { value: { isSet: false, version } } as never
    state.set(key, { value, version: version + 1 })
    return { value: { isSet: true, version: version + 1 } } as never
  })
  const clear = async () => {
    state.clear()
    // The next conversation's cache.
    says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 20_000 }
    await measure($)
  }
  await rest($)
  await clock.advance(UNTIL_PING)
  expect(await warmerNow($)).toEqual(LEFT(2))
  await clear()
  expect(await warmerNow($)).toEqual(LEFT(3))
  await turnOff($)
  expect(await warmerNow($)).toEqual(OFF())
  await clear()
  expect(await warmerNow($)).toEqual(LEFT(3))
})

test('the flame always has its outline, and is filled when the warmer is on, in theme-hub\'s colors or its own without them', async ($, on) => {
  let published: unknown = null
  on('state.get', { plugin: 'theme-hub' } as never, () => ({ value: { value: published, version: 1 } }) as never)
  const { rest } = engine(on)
  await rest($, { isOn: false })
  const look = async (alt: string) => {
    const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
    const flame = (await ui.findAll({ type: 'Svg' })).find(one => one.props.alt === alt)
    await ui.unmount()
    return /fill="([^"]+)" stroke="([^"]+)"/.exec(String(flame?.props.source))?.slice(1)
  }
  expect(await look('Warmer off')).toEqual(['none', QUIET])
  published = { colors: HUB }
  expect(await look('Warmer off')).toEqual(['none', '#bbbbbb'])
  await press($, 'more')
  expect(await look('Warmer on')).toEqual(['#88aaff', '#bbbbbb'])
  published = null
  expect(await look('Warmer on')).toEqual([READ, QUIET])
})

test('on a 5-minute cache the stepper is dead at 0, and the pane says why', async ($, on) => {
  const { clock, says, sent, load, reopen } = engine(on)
  says.transcript = recorded(MINUTE, { '5m': 500 })
  await reopen($, STILL_CACHED)
  await load($)
  const short = { ...warm(5 * MINUTE), ttl: '5m' as const, recacheTokens: 180_000 }
  for (const cache of [undefined, short]) {
    says.cache = cache
    await load($)
    await press($, 'more')
    expect(await warmerNow($)).toEqual(NEEDS_1H)
    await clock.advance(CHECK)
  }
  expect(sent.pings).toEqual([])
  // A warmer that was on before the lifetime changed says the same, and is on again after it.
  await press($, 'more')
  says.cache = warm(HOUR)
  await load($)
  expect(await warmerNow($)).toEqual(OFF())
  await press($, 'more')
  says.cache = short
  await load($)
  expect(await warmerNow($)).toEqual(NEEDS_1H)
  expect((await shown($, 200, 'terminal')).stepper).toBe('(-) 0 (+) empty')
  await clock.advance(CHECK)
  expect(sent.pings).toEqual([])
  says.cache = { ...warm(HOUR), recacheTokens: 180_000 }
  await load($)
  expect(await warmerNow($)).toEqual(LEFT(1))
})

test('on a 5-minute cache a session that starts with pings shows 0, a press does nothing, and no ping goes out', PINGS('3'), async ($, on) => {
  const { clock, says, sent, load, run } = engine(on)
  says.cache = { ...warm(5 * MINUTE), ttl: '5m', recacheTokens: 180_000 }
  await load($)
  await run($, 'T1', NORMAL)
  expect(await warmerNow($)).toEqual(NEEDS_1H)
  await press($, 'more')
  await press($, 'less')
  await press($, 'less')
  await clock.advance(5 * MINUTE)
  expect(sent.pings).toEqual([])
  // The press would show once the cache lasts an hour.
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await load($)
  expect(await warmerNow($)).toEqual(LEFT(3))
})

test('a reopened session can turn it on, and is pinged only after its first message', async ($, on) => {
  const { clock, says, sent, load, reopen, run } = engine(on)
  says.transcript = recorded(UNTIL_PING, { '1h': 500 })
  await reopen($, STILL_CACHED)
  await load($)
  await press($, 'more')
  expect(await warmerNow($)).toEqual(WAITING(1))
  await clock.advance(CHECK)
  expect(sent.pings).toEqual([])
  says.cache = { ...warm(HOUR), recacheTokens: 180_000 }
  await run($, 'T1', NORMAL)
  expect(await warmerNow($)).toEqual(LEFT(1))
})

test('one ping goes out 58 minutes after the last request, and its cost shows in the pane', async ($, on) => {
  const { clock, says, sent, rest } = engine(on)
  await rest($)
  await clock.advance(UNTIL_PING - CHECK)
  expect(sent.pings).toEqual([])
  await clock.advance(CHECK)
  // No effort, or some models would write the whole conversation again.
  expect(sent.pings).toEqual([{ prompt: 'Cache ping. Do no work and reply with only: ok' }])
  expect(await warmerNow($)).toEqual(LEFT(0))
  // 180,000 read at $0.20, 500 written at $5, 20 in at $4 and 4 out at $20 per million: $0.0387.
  expect((await drawnPane($)).Session?.texts.slice(7, 9)).toEqual(['Pings', '$0.04'])
  expect(await drawnRow($)).toEqual(['Turn $0.21', 'Read $0.09 450k', 'Write $0.08 10k', 'Output $0.04'])
  const until = says.cache?.expiresAt
  await clock.advance(3 * HOUR)
  expect(sent.pings).toHaveLength(1)
  expect(says.cache?.expiresAt).toBe(until)
})

test('three pings keep the cache warm until 3 h 54 min, and a message starts the count over', PINGS('3'), async ($, on) => {
  const { clock, says, sent, rest, run } = engine(on)
  const start = clock.now()
  await rest($)
  expect(await warmerNow($)).toEqual(LEFT(3))
  for (const left of [2, 1, 0]) {
    await clock.advance(UNTIL_PING)
    expect(await warmerNow($)).toEqual(LEFT(left))
  }
  expect(sent.pings).toHaveLength(3)
  expect(((says.cache?.expiresAt ?? 0) - start) / MINUTE).toBe(234)
  expect(sent.logs).toEqual([])
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await run($, 'T2', NORMAL)
  expect(await warmerNow($)).toEqual(LEFT(3))
  await clock.advance(UNTIL_PING)
  expect(sent.pings).toHaveLength(4)
})

test('it never pings when off, during a turn, or when the cache is cold or about to be', async ($, on) => {
  const { clock, says, sent, load, rest, begin, end } = engine(on)
  await rest($, { isOn: false })
  await clock.advance(58 * MINUTE)
  await press($, 'more')
  await begin($, 'T2')
  // The turn ends with 25 seconds left, too late for a ping.
  await clock.advance(MINUTE + 35_000)
  await end($, 'T2')
  await clock.advance(HOUR)
  expect(sent.pings).toEqual([])
  // The computer slept through the time to ping.
  says.cache = { ...warm(0), expiresAt: clock.now() - MINUTE, recacheTokens: 180_000 }
  await load($)
  await clock.advance(HOUR)
  expect(sent.pings).toEqual([])
})

test('a long last answer, which was not cached yet, doesn\'t make a ping a miss; under 90% of the cache does', async ($, on) => {
  const { clock, says, rest, run } = engine(on)
  // Each ping of its own break: what it read of 180,000 tokens, and what it wrote.
  await rest($)
  for (const [i, [read, written, text]] of ([[180_000, 60_000, LEFT(0)], [162_000, 0, LEFT(0)], [161_999, 0, OFF(', a ping missed the cache')]] as const).entries()) {
    says.fork = () => {
      if (says.cache) says.cache = { ...says.cache, expiresAt: clock.now() + HOUR }
      return pinged(read, written)
    }
    says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
    await run($, `B${i}`, NORMAL)
    await clock.advance(UNTIL_PING)
    expect(await warmerNow($)).toEqual([...text])
  }
  // The next message clears the reason, and the warmer stays off.
  await run($, 'T9', NORMAL)
  expect(await warmerNow($)).toEqual(OFF())
})

test('after a compaction between turns, nothing is pinged or refused until the next message', async ($, on) => {
  const { clock, says, sent, rest, run, compact } = engine(on)
  await rest($)
  await clock.advance(10 * MINUTE)
  await compact($, 'manual')
  expect(await warmerNow($)).toEqual(WAITING(1))
  await compact($, 'precompute')
  expect(await isSummaryWaiting($)).toBe(true)
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
  await clock.advance(3 * HOUR)
  expect(sent.pings).toEqual([])
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 20_000 }
  await run($, 'T2', NORMAL)
  expect(await warmerNow($)).toEqual(LEFT(1))
  await clock.advance(UNTIL_PING)
  expect(sent.pings).toHaveLength(1)
})

test('BCK looks at the cache again before a ping, and sends none when the conversation has left it', async ($, on) => {
  const { clock, says, sent, rest } = engine(on)
  await rest($)
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR }
  await clock.advance(3 * HOUR)
  expect(sent.pings).toEqual([])
  expect(await warmerNow($)).toEqual(WAITING(1))
})

test('on a cold cache the warmer stays on and waits for the next message', async ($, on) => {
  const { clock, rest } = engine(on)
  await rest($, { isOn: false, ago: 58 * MINUTE + 45_000 })
  await clock.advance(2 * MINUTE)
  await press($, 'more')
  expect(await warmerNow($)).toEqual(WAITING(1))
  expect((await drawnPane($)).Cache?.texts.slice(-1)).toEqual(['On, after your next message'])
})

const NO_USAGE = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
for (const [why, fork] of [
  ['an error from the API', () => ({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: NO_USAGE })],
  ['nothing to ping with', () => ({ isAnswered: false, reason: 'nothing-to-fork' })],
  ['a call that throws', () => { throw new Error('no') }],
] as [string, () => ModelForkResult][]) {
  test(`${why} turns the warmer off, and the display says so`, async ($, on) => {
    const { clock, says, sent, rest } = engine(on)
    await rest($)
    says.fork = fork
    await clock.advance(UNTIL_PING + MINUTE)
    expect(await warmerNow($)).toEqual(OFF(', a ping got an error'))
    expect(sent.pings).toHaveLength(1)
    expect((await drawnPane($)).Session?.texts).not.toContain('Pings')
  })
}

test('each ping that turns the warmer off leaves one line in the transcript, with the time of its answer', async ($, on) => {
  expect(stopLine('miss', new Date(2026, 11, 29, 9, 39).getTime())).toBe('a ping missed the cache at 09:39, so the Warmer is off')
  const { clock, says, sent, rest, run } = engine(on)
  /** Lets a ping go out and get this answer, and gives the time of the answer. */
  const pingWith = async (reply: ModelForkResult) => {
    let answer = () => {}
    says.fork = () => new Promise(done => { answer = () => done(reply) })
    await clock.advance(UNTIL_PING)
    // Long enough to end in another minute than it began.
    await clock.advance(90_000)
    const lines = sent.logs.length
    answer()
    while (sent.logs.length === lines) await new Promise<void>(done => setTimeout(done, 5))
    return new Date(clock.now()).toTimeString().slice(0, 5)
  }
  await rest($)
  const missed = `a ping missed the cache at ${await pingWith(pinged(0))}, so the Warmer is off`
  expect(await warmerNow($)).toEqual(OFF(', a ping missed the cache'))
  expect(sent.logs).toEqual([missed])
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await run($, 'T2', NORMAL)
  await press($, 'more')
  const failed = `a ping got an error at ${await pingWith({ isAnswered: false, reason: 'nothing-to-fork' })}, so the Warmer is off`
  expect(await warmerNow($)).toEqual(OFF(', a ping got an error'))
  await clock.advance(HOUR)
  expect(sent.logs).toEqual([missed, failed])
})

for (const [how, reply] of [['works', pinged(180_000)], ['misses', pinged(0)], ['gets an error', { isAnswered: false, reason: 'nothing-to-fork' }]] as [string, ModelForkResult][]) {
  test(`a warmer turned off during a ping that ${how} stays off, with no reason and no line`, async ($, on) => {
    const { clock, says, sent, rest } = engine(on)
    await rest($)
    says.fork = async () => {
      await press($, 'less')
      return reply
    }
    await clock.advance(UNTIL_PING)
    expect(sent.pings).toHaveLength(1)
    expect(await warmerNow($)).toEqual(OFF())
    expect((await drawnPane($)).Cache?.texts.slice(-2)).toEqual(IS_OFF)
    expect(sent.logs).toEqual([])
  })
}

test('a reply with no text still renewed the cache, and one expiry time gets one ping', PINGS('8'), async ($, on) => {
  const { clock, says, sent, rest } = engine(on)
  await rest($)
  // The engine's figures don't move: the ping counts, and isn't sent again 5 seconds later.
  says.fork = () => ({ isAnswered: false, reason: 'empty-reply', usage: { ...NO_USAGE, cache_read_input_tokens: 180_000 } }) as ModelForkResult
  await clock.advance(59 * MINUTE)
  expect(sent.pings).toHaveLength(1)
  expect(await warmerNow($)).toEqual(LEFT(7))
})

test('no second ping goes out while one is under way, also when the expiry time moves a little', PINGS('8'), async ($, on) => {
  const { clock, says, sent, rest, measure } = engine(on)
  await rest($)
  says.fork = async () => {
    if (sent.pings.length === 1) {
      if (says.cache) says.cache = { ...says.cache, expiresAt: (says.cache.expiresAt ?? 0) - 1000 }
      await measure($)
      await clock.advance(CHECK)
    }
    if (says.cache) says.cache = { ...says.cache, expiresAt: clock.now() + HOUR }
    return pinged(180_000)
  }
  await clock.advance(UNTIL_PING + MINUTE)
  expect(sent.pings).toHaveLength(1)
  expect(await warmerNow($)).toEqual(LEFT(7))
})

test('a message that comes during a ping starts the count over, and the ping still costs', PINGS('2'), async ($, on) => {
  const { clock, says, sent, rest, begin, end } = engine(on)
  await rest($)
  says.fork = async () => {
    await begin($, 'T2')
    return { isAnswered: false, reason: 'aborted', usage: { ...NO_USAGE, cache_read_input_tokens: 1_000_000 } } as ModelForkResult
  }
  await clock.advance(UNTIL_PING)
  await end($, 'T2')
  expect(await warmerNow($)).toEqual(LEFT(2))
  expect(sent.logs).toEqual([])
  expect((await drawnPane($)).Session?.texts.slice(7, 9)).toEqual(['Pings', '$0.20'])
})

test('pings on an unknown model show their tokens', async ($, on) => {
  const { clock, says, rest } = engine(on)
  await rest($)
  says.model = null
  await clock.advance(UNTIL_PING)
  expect((await drawnPane($)).Session?.texts.slice(7, 9)).toEqual(['Pings', '181k'])
})

// ---------------------------------------------------------------- idle compaction

/** What the compaction came to: `kept` is a refusal. */
const outcome = async (done: Promise<{ skip?: string }>) => ((await done).skip === undefined ? 'compacted' : 'kept')

/** Whether the pane says that a summary waits. The line has to be there: without it, nothing tells. */
const isSummaryWaiting = async ($: Engine) => {
  const line = (await cacheBox($)).notes.at(-1)
  expect(line).toMatch(/^(After that|Next message)/)
  return line === 'After that: starts from a summary' || line === 'Next message starts from a summary'
}

test('a summary prepared before the warmer was turned on is kept out while the cache is warm', async ($, on) => {
  const { clock, says, rest, compact, load } = engine(on)
  await rest($, { isOn: false })
  await compact($, 'precompute')
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
  await load($)
  await compact($, 'precompute')
  await press($, 'more')
  expect(await outcome(compact($, 'auto'))).toBe('kept')
  // On a cold cache the summary is the cheaper start.
  says.cache = { ...cold(180_000), expiresAt: clock.now() - 1 }
  await load($)
  expect(await remark($)).toBe('Next message starts from a summary')
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
})

/** The time left, on a surface that draws it by the kit's clock. */
const timeLeft = async ($: Engine) => {
  const ui = await $.ui.mount({ ...band(), surface: 'vscode' })
  const text = (await ui.find({ type: 'Text', text: /^(\d\d:\d\d|Cold|--:--)$/ }))?.text
  await ui.unmount()
  return text
}

// Of 180,000 cached tokens: a summary that read under 90% of them renewed too little to count on.
for (const [why, read] of [['read under 90% of the cache', 161_999], ['gives no usage', undefined]] as const) {
  test(`a warmer turned on after an idle summary that ${why} pings before the cache expires`, async ($, on) => {
    const { clock, says, sent, summarized, compact } = engine(on)
    await summarized($, read)
    await clock.advance(4 * MINUTE)
    expect(await timeLeft($)).toBe('02:00')
    await press($, 'more')
    await clock.advance(CHECK)
    expect(sent.pings).toHaveLength(1)
    expect(await warmerNow($)).toEqual(LEFT(0))
    // The ping did renew the cache, so Claude Code's own time counts again.
    expect(await timeLeft($)).toBe('60:00')
    expect(says.cache?.expiresAt).toBe(clock.now() + HOUR)
    await clock.advance(17 * MINUTE)
    expect(await outcome(compact($, 'auto'))).toBe('kept')
    expect(sent.pings).toHaveLength(1)
  })

  test(`with the warmer on, an idle summary that ${why} waits, one ping goes out 58 minutes after the last request, and the summary is used on a cold cache`, async ($, on) => {
    const { clock, sent, summarized, compact } = engine(on)
    await summarized($, read, true)
    expect(await isSummaryWaiting($)).toBe(true)
    expect(await timeLeft($)).toBe('06:00')
    await clock.advance(4 * MINUTE - CHECK)
    expect(sent.pings).toEqual([])
    await clock.advance(CHECK)
    expect(sent.pings).toHaveLength(1)
    expect(await warmerNow($)).toEqual(LEFT(0))
    expect(await timeLeft($)).toBe('60:00')
    await clock.advance(17 * MINUTE)
    expect(await outcome(compact($, 'auto'))).toBe('kept')
    // An hour after the ping.
    await clock.advance(43 * MINUTE)
    expect(sent.pings).toHaveLength(1)
    expect(await timeLeft($)).toBe('Cold')
    expect(await remark($)).toBe('Next message starts from a summary')
    expect(await outcome(compact($, 'auto'))).toBe('compacted')
  })

  test(`after an idle summary that ${why}, the cache still goes cold an hour after the last request, and the summary is used`, async ($, on) => {
    const { clock, sent, load, summarized, measure, compact } = engine(on)
    await summarized($, read)
    // Neither a measurement nor a new look at the figures brings in the time that the summary moved.
    await measure($)
    expect(await timeLeft($)).toBe('06:00')
    await load($)
    expect(await timeLeft($)).toBe('06:00')
    await clock.advance(6 * MINUTE)
    expect(await timeLeft($)).toBe('Cold')
    expect(await remark($)).toBe('Next message starts from a summary')
    // Turned on too late, the warmer keeps nothing out.
    await press($, 'more')
    await clock.advance(13 * MINUTE)
    expect(sent.pings).toEqual([])
    expect(await outcome(compact($, 'auto'))).toBe('compacted')
  })
}

for (const [when, isOn] of [['on all along', true], ['turned on after it', false]] as const) {
  test(`an idle summary that read 90% of the cache renewed it, and a warmer ${when} pings 58 minutes after that`, async ($, on) => {
    const { clock, sent, summarized, compact } = engine(on)
    const start = clock.now()
    await summarized($, 162_000, isOn)
    if (!isOn) await press($, 'more')
    expect(await isSummaryWaiting($)).toBe(true)
    expect(await timeLeft($)).toBe('60:00')
    expect(await warmerNow($)).toEqual(LEFT(1))
    await clock.advance(UNTIL_PING - CHECK)
    expect(sent.pings).toEqual([])
    expect(await outcome(compact($, 'auto'))).toBe('kept')
    await clock.advance(CHECK)
    expect(sent.pings).toHaveLength(1)
    expect(await warmerNow($)).toEqual(LEFT(0))
    await clock.advance(HOUR - CHECK)
    expect(await timeLeft($)).toBe('00:05')
    await clock.advance(CHECK)
    expect(await timeLeft($)).toBe('Cold')
    expect((clock.now() - start) / MINUTE).toBe(172)
  })
}

test('the summary still waits after the last of three pings, and is used once the cache is cold', PINGS('3'), async ($, on) => {
  const { clock, sent, summarized, compact } = engine(on)
  await summarized($, 45_000, true)
  await clock.advance(4 * MINUTE + 2 * UNTIL_PING)
  expect(sent.pings).toHaveLength(3)
  expect(await warmerNow($)).toEqual(LEFT(0))
  expect(await isSummaryWaiting($)).toBe(true)
  await clock.advance(HOUR - CHECK)
  expect(await outcome(compact($, 'auto'))).toBe('kept')
  await clock.advance(CHECK)
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
  expect(sent.pings).toHaveLength(3)
})

test('a slow idle summary that renews the cache is done before the ping is due, so the ping is kept', async ($, on) => {
  const { clock, says, sent, summarized } = engine(on)
  says.whileCompacting = async () => {
    await clock.advance(4 * MINUTE - CHECK)
  }
  await summarized($, 180_000, true)
  expect(await isSummaryWaiting($)).toBe(true)
  await clock.advance(5 * MINUTE)
  expect(sent.pings).toEqual([])
  expect(await warmerNow($)).toEqual(LEFT(1))
})

test('a ping that goes out while the idle summary is written renews the cache, and the summary waits', async ($, on) => {
  const { clock, says, sent, summarized } = engine(on)
  says.whileCompacting = async () => {
    await clock.advance(5 * MINUTE)
  }
  await summarized($, 45_000, true)
  expect(sent.pings).toHaveLength(1)
  // The ping went out a minute ago.
  expect(await timeLeft($)).toBe('59:00')
  expect(await isSummaryWaiting($)).toBe(true)
  await clock.advance(30 * MINUTE)
  expect(sent.pings).toHaveLength(1)
})

for (const [why, prepare] of [
  ['with a summary waiting', ({ summarized }, $) => summarized($, 45_000, true)],
  ['with no summary', ({ rest }, $) => rest($)],
] as [string, (host: ReturnType<typeof engine>, $: Engine) => Promise<void>][]) {
  test(`BCK never runs /compact by itself, ${why}`, async ($, on) => {
    const host = engine(on)
    await prepare(host, $)
    await host.clock.advance(5 * HOUR)
    expect(host.sent.pings).toHaveLength(1)
    expect(host.sent.compactions).toBe(0)
    // The count works.
    await $.command.run({ command: 'compact', args: '' } as never)
    expect(host.sent.compactions).toBe(1)
  })
}

test('after an idle summary that renewed little, the next response or compaction brings back Claude Code\'s own time', async ($, on) => {
  const { clock, says, summarized, run, begin, request, end, measure, compact } = engine(on)
  await summarized($, 45_000)
  // A request that was cut off renewed nothing that BCK knows of.
  await begin($, 'T2')
  await request($, null, { turnId: 'T2' })
  await end($, 'T2', true)
  expect(await timeLeft($)).toBe('06:00')
  await run($, 'T3', NORMAL)
  expect(await timeLeft($)).toBe('60:00')
  await compact($, 'precompute')
  await clock.advance(MINUTE)
  await compact($, 'manual')
  if (says.cache) says.cache = { ...says.cache, expiresAt: clock.now() + HOUR }
  await measure($)
  expect(await timeLeft($)).toBe('60:00')
})

test('figures that come while the idle summary is written don\'t bring in the time it moved', async ($, on) => {
  const { clock, says, summarized, measure } = engine(on)
  says.whileCompacting = async () => {
    if (says.cache) says.cache = { ...says.cache, expiresAt: clock.now() + HOUR }
    await measure($)
  }
  await summarized($, 45_000)
  expect(await timeLeft($)).toBe('06:00')
})

test('after an idle summary that renewed little, a ping that fails leaves the time as it was', async ($, on) => {
  const { clock, says, summarized } = engine(on)
  await summarized($, 45_000)
  await clock.advance(4 * MINUTE)
  await press($, 'more')
  says.fork = () => ({ isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: NO_USAGE }) as ModelForkResult
  await clock.advance(CHECK)
  expect(await warmerNow($)).toEqual(OFF(', a ping got an error'))
  expect(await timeLeft($)).toBe('01:55')
})

test('after an idle summary that renewed little, an earlier time from Claude Code counts, and so does no cache', async ($, on) => {
  const { clock, says, summarized, measure } = engine(on)
  await summarized($, 45_000)
  says.cache = { ...warm(0), expiresAt: clock.now() + 3 * MINUTE, recacheTokens: 180_000 }
  await measure($)
  expect(await timeLeft($)).toBe('03:00')
  says.cache = undefined
  await measure($)
  expect(await timeLeft($)).toBe('--:--')
})

test('compaction that isn\'t idle always works', async ($, on) => {
  const { says, load, rest, begin, end, compact } = engine(on)
  await rest($)
  // A compaction uses the summary up and leaves the cache's size unknown.
  const prepare = async () => {
    await load($)
    await compact($, 'precompute')
    expect(await isSummaryWaiting($)).toBe(true)
  }
  await prepare()
  expect(await outcome(compact($, 'auto'))).toBe('kept')
  // An agent's own and the user's own, though a summary waits. Then one for a full window or a prompt too long, when none does.
  expect(await outcome(compact($, 'auto', 'a1'))).toBe('compacted')
  expect(await outcome(compact($, 'manual'))).toBe('compacted')
  await load($)
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
  // From 80% of the window that Claude Code compacts at, which can be smaller than the model's.
  for (const [tokens, window, result] of [[799_999, 1_000_000, 'kept'], [800_000, 1_000_000, 'compacted'], [159_999, 200_000, 'kept'], [160_000, 200_000, 'compacted'], [undefined, 1_000_000, 'compacted']] as const) {
    await prepare()
    says.context = tokens
    says.compactWindow = window
    expect(await outcome(compact($, 'auto'))).toBe(result)
  }
  says.context = 180_000
  says.compactWindow = 1_000_000
  await prepare()
  says.usd = null
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
  says.usd = 1
  await prepare()
  await begin($, 'T2')
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
  await end($, 'T2')
})

test('a summary is let in while BCK has seen no turn, as one could be running', async ($, on) => {
  const { clock, says, load, compact } = engine(on)
  says.context = 180_000
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await load($)
  await press($, 'more')
  await compact($, 'precompute')
  expect(await isSummaryWaiting($)).toBe(true)
  expect(await warmerNow($)).toEqual(LEFT(1))
  expect(await outcome(compact($, 'auto'))).toBe('compacted')
})

// ---------------------------------------------------------------- opening the pane

test('the pane button opens and closes the pane on every surface, and the turn cost doesn\'t', async ($, on) => {
  const { says, panes, load, begin, end } = engine(on)
  await begin($)
  await end($)
  for (const cache of [warm(HOUR), cold(180_000)]) {
    says.cache = cache
    await load($)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...band(), surface })
      await ui.press({ key: 'turn' })
      expect(panes.size).toBe(0)
      await ui.press({ key: 'pane' })
      expect([...panes]).toEqual([['bck', "Brother's Cache Keeper"]])
      await ui.press({ key: 'pane' })
      expect(panes.size).toBe(0)
      await ui.unmount()
    }
  }
})

test('/bck opens and closes the pane without a word, and says why when it can\'t show', async ($, on) => {
  const { says, panes, load } = engine(on)
  await load($)
  const bck = () => $.command.run({ command: 'bck' } as never)
  expect((await bck()).text).toBe(undefined)
  expect(panes.has('bck')).toBe(true)
  expect((await bck()).text).toBe(undefined)
  expect(panes.has('bck')).toBe(false)
  says.unplaced = 'no-surface: none is attached'
  const answer = await bck()
  expect(answer.text).toContain('no-surface: none is attached')
  expect(answer.isTextDisplayOnly).toBe(true)
  // A pane that waits unseen is asked for again, not closed.
  await bck()
  expect(panes.has('bck')).toBe(true)
})

test('the pane stays shut at start by default', async ($, on) => {
  const { panes, load } = engine(on)
  await load($)
  expect(panes.size).toBe(0)
})

test('the openPane setting at on opens it at start', { options: { openPane: 'on' } }, async ($, on) => {
  const { panes, load } = engine(on)
  await load($)
  expect([...panes]).toEqual([['bck', "Brother's Cache Keeper"]])
})

test('a start goes on when the pane can\'t open', { options: { openPane: 'on' } }, async ($, on) => {
  const { says, load, run } = engine(on)
  says.isOpenRefused = true
  expect((await load($)).cwd).toBe('/')
  await run($, 'T1', NORMAL)
  expect((await drawnRow($))[0]).toBe('Turn $0.21')
})

// ---------------------------------------------------------------- the pane

test('a new session\'s pane has the cache, the session and no turns', async ($, on) => {
  engine(on)
  const pane = await drawnPane($)
  expect(pane.Cache).toEqual({ texts: ['Unknown', ...IS_OFF], border: 'claude' })
  expect(pane.Session?.texts).toEqual(['$0.00', 'Read', '$0.00 (0)', 'Write', '$0.00 (0)', 'Output', '$0.00 (0)'])
  expect(pane.Agents).toBe(undefined)
  expect(pane.Turns).toEqual({ texts: ['0', 'No turns yet'], border: 'claude' })
})

test('the cache box of a warm cache, its time ticking where a surface can', async ($, on) => {
  const { says, load } = engine(on)
  says.context = 180_000
  says.cache = { ...warm(30 * MINUTE), ttl: '5m', recacheTokens: 180_000 }
  const until = says.cache.expiresAt ?? 0
  await load($)
  // 180,000 tokens, to read at $0.20 and to write at $5 per million.
  const lines = [`Until ${timeAt(until)}: from $0.04`, 'to read 180k', 'After that: about $0.90', 'to rebuild']
  const rows = ['Lifetime', '5 minutes', 'Context', '180k of 1.0M', 'Warmer', 'Needs the 1-hour cache']
  for (const surface of ['desktop', 'terminal'] as const) {
    expect((await drawnPane($, 80, surface)).Cache).toEqual({ texts: [...lines, ...rows], border: 'claude' })
    const ui = await $.ui.mount({ ...paneAt(80), surface })
    const timer = await ui.find({ type: 'Text', in: 'ttl' })
    expect(timer?.text).toMatch(/^Warm (30:00|29:5\d)$/)
    expect(timer?.props).toMatchObject({ color: 'text', weight: 'semibold', tabular: true })
    // In the desktop app the text is wider than its count of cells, and wraps in a place that small.
    expect(flat(await ui.drawn()).filter(node => typeOf(node) === 'Client').map(node => propsOf(node).width)).toEqual(['Warm 30:00'.length + 2])
    expect((await ui.find({ type: 'Box', in: 'ttl' }))?.props).toMatchObject({ width: '100%', justifyContent: 'flex-end' })
    await ui.unmount()
  }
  for (const surface of ['vscode', 'mobile'] as const) {
    const [time, ...others] = (await drawnPane($, 80, surface)).Cache?.texts ?? []
    expect(time).toMatch(/^Warm (30:0[01]|29:5\d)$/)
    expect(others).toEqual([...lines, ...rows])
  }
})

test('the time in the title turns from Warm into Cold by itself', async ($, on) => {
  const { says, load } = engine(on)
  says.cache = warm(1000)
  const coldAt = Date.now() + 1000
  await load($)
  const ui = await $.ui.mount({ ...paneAt(80), surface: 'desktop' })
  const time = async () => (await ui.find({ type: 'Text', in: 'ttl' }))?.text
  expect(await time()).toBe('Warm 00:01')
  await waitUntil(coldAt + 50)
  await ui.advance(1000)
  expect(await time()).toBe('Cold')
  await ui.unmount()
})

test('where nothing ticks, the title has the time of the drawing, then Cold', async ($, on) => {
  const { clock, rest } = engine(on)
  await rest($, { isOn: false })
  const title = async (surface: RenderSurface) => (await drawnPane($, 80, surface)).Cache?.texts[0]
  await clock.advance(3 * MINUTE + 19_000)
  expect(await title('vscode')).toBe('Warm 56:41')
  await clock.advance(HOUR)
  for (const surface of SURFACES) expect(await title(surface)).toBe('Cold')
})

// ---- the time track

test('with no pings the track is the time left, out of 1.12 lifetimes, and then the write color', async ($, on) => {
  const { clock, rest } = engine(on)
  await rest($, { isOn: false })
  expect(await trackNow($)).toBe('RRRRRRRRRRRRRRRRRRWW')
  // 60 of 67.2 minutes.
  expect(await cacheBox($)).toMatchObject({ regions: [`0.00 +89.29 fill="${READ}"`, `89.29 +10.71 fill="${WRITE}"`], marks: [] })
  await clock.advance(30 * MINUTE)
  expect((await cacheBox($)).regions).toEqual([`0.00 +44.64 fill="${READ}"`, `44.64 +55.36 fill="${WRITE}"`])
  // Under a third of a cell: some warm time always shows.
  await clock.advance(29 * MINUTE)
  expect(await trackNow($)).toBe('RWWWWWWWWWWWWWWWWWWW')
})

test('a ping has a mark 2 minutes before the cache would expire, and makes it last 58 minutes longer', async ($, on) => {
  const { clock, rest } = engine(on)
  const start = clock.now()
  await rest($)
  expect(await trackNow($)).toBe('RRRRRRRR|aaaaaaaaaWW')
  // 60, 58 and 118 of 1.12 times 118 minutes.
  const box = await cacheBox($)
  expect(box.regions).toEqual([`0.00 +45.40 fill="${READ}"`, `45.40 +43.89 fill="${READ}" fill-opacity=".5"`, `89.29 +10.71 fill="${WRITE}"`])
  expect(box.marks).toEqual([`43.89 ${QUIET}`])
  expect(box.notes[0]).toBe(`Until ${timeAt(start + 118 * MINUTE)}: from $0.04 to read 180k`)
})

test('eight pings are eight marks, 58 minutes from each other', PINGS('8'), async ($, on) => {
  const { clock, rest } = engine(on)
  const start = clock.now()
  await rest($)
  expect(await trackNow($)).toBe('R|a|a|a|a|a|a|a|aaWW')
  const box = await cacheBox($)
  // Of 1.12 times 524 minutes.
  expect(box.marks.map(mark => mark.split(' ')[0])).toEqual(['9.88', '19.77', '29.65', '39.53', '49.41', '59.30', '69.18', '79.06'])
  expect(box.regions.map(one => one.split(' ', 2).join(' '))).toEqual(['0.00 +10.22', '10.22 +79.06', '89.29 +10.71'])
  expect(box.notes[0]).toBe(`Until ${timeAt(start + 524 * MINUTE)}: from $0.04 to read 180k`)
  const alt = (count: string) => flat(box.track ?? '').some(node => propsOf(node).alt === `Time track: ${count}`)
  expect(alt('8 pings')).toBe(true)
})

test('the track keeps its scale and drains as pings are used, and a message fills it again', PINGS('3'), async ($, on) => {
  const { clock, says, rest, run } = engine(on)
  await rest($)
  const full = 'RRRR|aaa|aaaa|aaaaWW'
  expect(await trackNow($)).toBe(full)
  await clock.advance(UNTIL_PING)
  expect(await trackNow($)).toBe('RRRR|aaa|aaaaWWWWWWW')
  expect((await cacheBox($)).notes[0]).toStartWith(`Until ${timeAt(clock.now() + 176 * MINUTE)}:`)
  await clock.advance(2 * UNTIL_PING)
  // Used up: an hour of 262 minutes.
  expect(await trackNow($)).toBe('RRRRRWWWWWWWWWWWWWWW')
  expect(await cacheBox($)).toMatchObject({ notes: [expect.stringMatching(`^Until ${timeAt(clock.now() + HOUR)}:`), 'After that: about $1.44 to rebuild'], rows: { Warmer: 'Used up until your next message' } })
  await clock.advance(HOUR)
  expect((await cacheBox($)).rows.Warmer).toBe('On, after your next message')
  says.cache = { ...warm(0), expiresAt: clock.now() + HOUR, recacheTokens: 180_000 }
  await run($, 'T2', NORMAL)
  expect(await trackNow($)).toBe(full)
})

test('a cold cache has a track all in the write color, no pings, and one line that goes while a turn runs', async ($, on) => {
  const { clock, rest, begin, end } = engine(on)
  await rest($, { isOn: false })
  await clock.advance(HOUR)
  await press($, 'more')
  const cold = { regions: [`0.00 +100.00 fill="${WRITE}"`], marks: [], hasRule: true }
  expect(await cacheBox($)).toMatchObject({ ...cold, notes: ['Next message: about $1.44'], squares: [WRITE], rows: { Warmer: 'On, after your next message' } })
  expect(await trackNow($)).toBe('W'.repeat(20))
  await begin($, 'T2')
  expect(await cacheBox($)).toMatchObject({ ...cold, notes: [] })
  await end($, 'T2', true)
  expect((await cacheBox($)).notes).toEqual(['Next message: about $1.44'])
})

test('a waiting summary is an empty outline after the warm time, and all of the track on a cold cache', async ($, on) => {
  const { clock, summarized } = engine(on)
  const outline = `rx="6" fill="none" stroke="${QUIET}" stroke-width="2" stroke-dasharray="4 3"`
  // 6 minutes left, and a ping in 4.
  await summarized($, 45_000, true)
  const start = clock.now()
  expect(await trackNow($)).toBe('|aaaaaaaaa..........')
  const box = await cacheBox($)
  expect(box.regions).toEqual([`0.00 +4.54 fill="${READ}"`, `4.54 +43.89 fill="${READ}" fill-opacity=".5"`, `48.43 +51.57 ${outline}`])
  expect(box.notes).toEqual([`Until ${timeAt(start + 64 * MINUTE)}: from $0.04 to read 180k`, 'After that: starts from a summary'])
  // The line without a square starts where the other does.
  expect(box.squares).toEqual([READ, 'room'])
  await clock.advance(64 * MINUTE)
  expect(await trackNow($)).toBe('.'.repeat(20))
  expect(await cacheBox($)).toMatchObject({ regions: [`0.00 +100.00 ${outline}`], marks: [], notes: ['Next message starts from a summary'], squares: [undefined], hasRule: true })
})

test('on the 5-minute cache the track is that long, with no pings', PINGS('3'), async ($, on) => {
  const { clock, says, load, run } = engine(on)
  const until = clock.now() + 5 * MINUTE
  says.cache = { ...warm(0), expiresAt: until, ttl: '5m', recacheTokens: 180_000 }
  await load($)
  await run($, 'T1', NORMAL)
  expect(await trackNow($)).toBe('RRRRRRRRRRRRRRRRRRWW')
  await clock.advance(MINUTE * 2.5)
  expect(await trackNow($)).toBe('RRRRRRRRRWWWWWWWWWWW')
  expect(await cacheBox($)).toMatchObject({
    marks: [],
    notes: [`Until ${timeAt(until)}: from $0.04 to read 180k`, 'After that: about $0.90 to rebuild'],
    rows: { Lifetime: '5 minutes', Warmer: 'Needs the 1-hour cache' },
  })
})

test('while the cache is unknown there is no track, no line and no rule', PINGS('3'), async ($, on) => {
  const { load } = engine(on)
  await load($)
  for (const surface of SURFACES) {
    expect(await cacheBox($, 80, surface)).toMatchObject({ track: undefined, notes: [], hasRule: false, rows: { Warmer: 'On, after your next message' } })
  }
})

test('after a compaction the track has no pings though the warmer is on, and the lines give no size', async ($, on) => {
  const { clock, rest, compact } = engine(on)
  const until = clock.now() + HOUR
  await rest($)
  await clock.advance(10 * MINUTE)
  await compact($, 'manual')
  // 50 of 132 minutes.
  expect(await trackNow($)).toBe('RRRRRRRRWWWWWWWWWWWW')
  expect(await cacheBox($)).toMatchObject({
    marks: [],
    notes: [`Until ${timeAt(until)}: warm`, 'After that: cold'],
    squares: [READ, WRITE],
    rows: { Warmer: 'On, after your next message' },
  })
  await clock.advance(HOUR)
  expect(await cacheBox($)).toMatchObject({ regions: [`0.00 +100.00 fill="${WRITE}"`], notes: [], hasRule: true })
})

test('in a reopened session the track has no pings before the first message, though the warmer is on', PINGS('1'), async ($, on) => {
  const { says, load, reopen, run } = engine(on)
  says.transcript = recorded(2 * MINUTE, { '1h': 500 })
  await reopen($, STILL_CACHED)
  await load($)
  // 58 of 132 minutes.
  expect(await trackNow($)).toBe('RRRRRRRRRWWWWWWWWWWW')
  expect(await cacheBox($)).toMatchObject({ marks: [], rows: { Warmer: 'On, after your next message' } })
  says.cache = { ...warm(HOUR), recacheTokens: 180_000 }
  await run($, 'T1', NORMAL)
  expect((await cacheBox($)).marks).toHaveLength(1)
})

for (const [left, track, minutes, row] of [
  [30_000, '|aaaaaaaaWWWWWWWWWWW', 60, '1 ping left'],
  [29_999, 'RWWWWWWWWWWWWWWWWWWW', 0, 'On, after your next message'],
] as const) {
  test(`with ${left} ms left, the track and the Warmer row say ${row}`, async ($, on) => {
    const { clock, rest } = engine(on)
    await rest($, { ago: HOUR - left })
    expect(await trackNow($)).toBe(track)
    const { notes, rows } = await cacheBox($)
    // A ping that is due goes out now, and not at a time that has passed.
    expect(notes[0]).toStartWith(`Until ${timeAt(clock.now() + (minutes === 0 ? left : minutes * MINUTE))}:`)
    expect(rows.Warmer).toBe(row)
  })
}

test('the lines go by the model\'s own prices for a request of that size, and have tokens where it is unknown', async ($, on) => {
  const { clock, says, load, rest } = engine(on)
  await rest($, { isOn: false })
  const until = timeAt(clock.now() + HOUR)
  const notes = async (model: string | null) => {
    says.model = model
    return (await cacheBox($)).notes
  }
  if (says.cache) says.cache = { ...says.cache, recacheTokens: 999_000 }
  await load($)
  // Haiku over 100,000 tokens: $0.05 and $1 per million.
  expect(await notes('claude-haiku-5-5')).toEqual([`Until ${until}: from $0.05 to read 999k`, 'After that: about $1.00 to rebuild'])
  for (const model of ['claude-opus-6', null]) {
    expect(await notes(model)).toEqual([`Until ${until}: reads 999k tokens`, 'After that: rebuilds 999k tokens'])
    expect((await cacheBox($)).squares).toEqual([READ, WRITE])
  }
  await clock.advance(HOUR)
  expect(await notes(null)).toEqual(['Next message rewrites 999k tokens'])
})

test('the resumeWarning setting at off leaves the pane\'s line', { options: { resumeWarning: 'off' } }, async ($, on) => {
  const { load, reopen } = engine(on)
  await reopen($)
  await load($)
  expect((await cacheBox($)).notes).toEqual(['Next message: about $1.44'])
})

test('the Warmer row is red for a failed ping, quiet while off, and in the text color while on', async ($, on) => {
  const { clock, says, rest } = engine(on)
  const color = async (value: string) => {
    const found = flat((await drawnPane($)).root).find(node => typeOf(node) === 'Text' && textsOf(node)[0] === value)
    return found && propsOf(found).color
  }
  await rest($, { isOn: false })
  expect(await color('Off')).toBe('inactive')
  await press($, 'more')
  expect(await color('1 ping left')).toBe('text')
  await clock.advance(UNTIL_PING)
  expect(await color('Used up until your next message')).toBe('text')
  await press($, 'more')
  says.fork = () => pinged(0)
  await clock.advance(UNTIL_PING)
  expect(await color('Off, a ping missed the cache')).toBe('error')
})

test('the session box splits the engine\'s total, with what BCK can\'t place under Other', async ($, on) => {
  const { says, begin, request } = engine(on)
  // $0.50 from before BCK, then a turn of $0.21 and an agent's $0.12.
  says.usd = 0.5
  await begin($)
  says.usd = 0.83
  says.agents = { a1: 0.12 }
  await request($, NORMAL)
  await begin($, 'T2')
  const box = (await drawnPane($)).Session
  // $0.83 less $0.2104 and $0.12 is $0.4996.
  expect(box).toEqual({
    texts: ['$0.83', 'Read', '$0.09 (450k)', 'Write', '$0.08 (10k)', 'Output', '$0.04 (2k)', 'Agents', '$0.12', 'Other', '$0.50'],
    border: 'claude',
  })
})

test('Other needs over 1% of the total, and Input over 1% of the parts', async ($, on) => {
  const { says, run } = engine(on)
  says.usd = 0
  // $0.09, $0.08, $0.04 and $0.02 of input.
  await run($, 'T1', { ...NORMAL, input_tokens: 5000 }, { usd: 0.232 })
  expect((await drawnPane($)).Session?.texts.slice(7)).toEqual(['Input', '$0.02 (5k)'])
  says.usd = 0.24
  await run($, 'T2', {})
  expect((await drawnPane($)).Session?.texts.slice(9)).toEqual(['Other', '$0.01'])
})

test('without the engine\'s total the session is the sum of what BCK knows', async ($, on) => {
  const { says, run } = engine(on)
  says.usd = null
  says.agents = { a1: 0.12 }
  await run($, 'T1', NORMAL)
  const texts = (await drawnPane($)).Session?.texts ?? []
  expect(texts[0]).toBe('$0.33')
  expect(texts).not.toContain('Other')
})

test('a session on an unknown model shows tokens, and its cost under Other', async ($, on) => {
  const { says, run } = engine(on)
  says.usd = 0
  await run($, 'T1', NORMAL, { model: 'x', usd: 0.3 })
  expect((await drawnPane($)).Session?.texts).toEqual(['$0.30', 'Read', '450k', 'Write', '10k', 'Output', '2k', 'Other', '$0.30'])
})

test('50 turns are kept, newest first, and the session counts every one', async ($, on) => {
  const { says, run, begin, request } = engine(on)
  says.usd = null
  // $0.02 for the first, $0.04 for the next 50.
  await run($, 'T0', { output_tokens: 1000 })
  for (let i = 1; i <= 50; i += 1) await run($, `T${i}`, { output_tokens: 2000 })
  const rows = async () => ((await drawnPane($)).Turns?.texts ?? []).slice(6)
  let texts = await rows()
  expect(texts).toHaveLength(50 * 5)
  expect(texts).not.toContain('$0.02')
  expect((await drawnPane($)).Session?.texts[0]).toBe('$2.02')
  // The current turn is on top, and grows.
  await begin($, 'T51')
  await request($, NORMAL, { turnId: 'T51' })
  texts = await rows()
  expect(texts).toHaveLength(50 * 5)
  expect(texts.slice(1, 6)).toEqual(['$0.21', '$0.09', '$0.08', '$0.04', expect.stringMatching(/^\d\d:\d\d$/)])
  await request($, NORMAL, { turnId: 'T51' })
  expect((await rows())[1]).toBe('$0.42')
})

test('a turn shows its local time and its bar; one on an unknown model has tokens and no bar', async ($, on) => {
  const { clock, says, run } = engine(on)
  await run($, 'T1', NORMAL)
  const at = new Date(clock.now()).toTimeString().slice(0, 5)
  says.usd = 1
  await run($, 'T2', NORMAL, { model: 'x', usd: 0.3 })
  const pane = await drawnPane($)
  expect(pane.Turns?.texts).toEqual([
    '2', 'Time', 'Cost', 'Read', 'Write', 'Output',
    at, '$0.30', '450k', '10k', '2k',
    at, '$0.21', '$0.09', '$0.08', '$0.04',
  ])
  // On the desktop each bar is a drawing with round ends that says whose it is, in the column's width.
  const inTurns = async (surface: RenderSurface) => {
    const box = flat((await drawnPane($, 80, surface)).root).find(node => propsOf(node).borderStyle !== undefined && textsOf(node)[0] === 'Turns') ?? ''
    return childrenOf(childrenOf(box)[1] ?? '').slice(1).map(row => childrenOf(row)[1] ?? '')
  }
  const drawn = await inTurns('desktop')
  // 76 cells, less the time, the cost, three figures and the gaps.
  expect(drawn.map(node => propsOf(node).width)).toEqual([29, 29])
  expect(drawn.map(node => flat(node).map(one => propsOf(one).alt).find(alt => alt !== undefined))).toEqual([`Turn at ${at}`, `Turn at ${at}: read 43%, write 38%, output 19%`])
  const [empty = '', full = ''] = drawn.map(drawingOf)
  expect(full).toContain('rx="4"')
  expect([...full.matchAll(/width="(\d+)%" height="8" fill="([^"]+)"/g)].map(([, width, fill]) => `${fill} ${width}%`)).toEqual(NORMAL_BAR)
  expect([...empty.matchAll(/fill="([^"]+)"/g)].map(([, fill]) => fill)).toEqual([RING])
  // Elsewhere it is made of Boxes.
  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const boxes = await inTurns(surface)
    expect(boxes.map(node => propsOf(node).width)).toEqual([29, 29])
    expect(boxes.map(node => childrenOf(node).map(one => `${String(propsOf(one).backgroundColor)} ${String(propsOf(one).width)}`))).toEqual([[], ['claude 43%', 'warning 38%', 'merged 19%']])
  }
  // Too narrow for the breakdown: time, bar and cost stay.
  expect((await drawnPane($, 40)).Turns?.texts).toEqual(['2', 'Time', 'Cost', at, '$0.30', at, '$0.21'])
})

test('each agent has a row, newest first, also once it left the engine\'s list', async ($, on) => {
  const { says, begin, request } = engine(on)
  says.agents = {
    a1: { description: 'Read the\nplan', startTime: 1, cost: { usd: 0.12 }, model: 'claude-opus-5-6', effort: 'high', lastRequest: { effort: 'medium' } as never, tokenCount: 45_000, contextWindowSize: 200_000 },
    a2: { description: 'Look around', startTime: 2 },
  }
  await begin($)
  says.agents = {}
  await request($, NORMAL)
  const first = ['Read the plan', 'Opus 5.6', 'medium', '45k of 200k', '$0.12']
  const wide = (await drawnPane($, 60)).Agents
  expect(wide).toEqual({ texts: ['2', 'Look around', '—', '—', '—', '—', ...first], border: 'suggestion' })
  const narrow = (await drawnPane($, 59)).Agents
  expect(narrow?.texts.slice(6)).toEqual(['Read the plan', '$0.12', 'Opus 5.6', 'medium', '45k of 200k'])
})

// ---------------------------------------------------------------- a stale price table

const STALE = 'Prices may be out of date'
const isStale = async ($: Engine) => (await drawnPane($)).Session?.texts.includes(STALE)

test('prices may be out of date when the engine is over 2% off, by the newest turn that can be checked', async ($, on) => {
  const { says, begin, request, run } = engine(on)
  // BCK says $1.00 each time. 2% of $1.02 is $0.0204, and of $1.03 $0.0206.
  await run($, 'T1', { output_tokens: 50_000 }, { usd: 1.02 })
  expect(await isStale($)).toBe(false)
  await run($, 'T2', { output_tokens: 50_000 }, { usd: 1.03 })
  expect(await isStale($)).toBe(true)
  // A turn on an unknown model, and one still running, settle nothing.
  await run($, 'T3', { output_tokens: 50_000 }, { usd: 1, model: 'x' })
  await begin($, 'T4')
  says.usd = (says.usd ?? 0) + 1
  await request($, { output_tokens: 50_000 }, { turnId: 'T4' })
  expect(await isStale($)).toBe(true)
  await run($, 'T5', { output_tokens: 50_000 }, { usd: 1 })
  expect(await isStale($)).toBe(false)
})

for (const [why, model, during] of [
  ['an agent spent something', OPUS, ({ says }) => { says.agents = { a1: 0.2 } }],
  ['the conversation was compacted', OPUS, ({ compact }, $) => compact($, 'auto')],
  ['a request was cut off', OPUS, ({ request }, $) => request($, null)],
  ['the model is unknown', 'x', () => {}],
] as [string, string, (host: ReturnType<typeof engine>, $: Engine) => unknown][]) {
  test(`a turn says nothing of the prices when ${why}`, async ($, on) => {
    const host = engine(on)
    await host.begin($)
    host.says.usd = 6
    await during(host, $)
    await host.request($, { output_tokens: 50_000 }, { model })
    await host.end($)
    expect(await isStale($)).toBe(false)
  })
}

// ---------------------------------------------------------------- the pane's width

test('nothing in the pane is wider than the pane', PINGS('8'), async ($, on) => {
  const { says, load, run, begin, request, end, compact } = engine(on)
  says.agents = {
    a1: { description: 'A long description of what this agent was asked to do', startTime: 1, cost: { usd: 12.34 }, model: 'claude-sonnet-5-6', effort: 'medium', tokenCount: 999_000, contextWindowSize: 1_000_000 },
    a2: { startTime: 2, model: 'a-model-with-a-name-that-is-long', cost: { usd: 0.001 } },
  }
  says.context = 999_000
  says.cache = { ...warm(HOUR), recacheTokens: 999_000 }
  await load($)
  await run($, 'T1', { ...NORMAL, output_tokens: 5_000_000, input_tokens: 9_000_000 }, { usd: 300 })
  await begin($, 'T2')
  await request($, { ...NORMAL, cache_read_input_tokens: 999_000_000 }, { model: 'x', turnId: 'T2' })
  await end($, 'T2')
  /** What the Cache box holds: its last line, and the pings. */
  const check = async (line: string, pings: number) => {
    const box = await cacheBox($)
    expect(box.notes.at(-1)).toBe(line)
    expect(box.marks).toHaveLength(pings)
    for (const columns of [24, 40, 60, 63, 64, 80, 81, 120]) {
      for (const surface of SURFACES) {
        expect(needed((await drawnPane($, columns, surface)).root)).toBeLessThanOrEqual(columns)
        // Side by side, the Cache box has the smaller half.
        const inner = (columns < 64 ? columns : Math.floor((columns - 2) / 2)) - 4
        if (surface !== 'desktop') expect((await cacheBox($, columns, surface)).cells).toHaveLength(inner)
      }
    }
  }
  await check('After that: about $7.99 to rebuild', 8)
  await compact($, 'precompute')
  await check('After that: starts from a summary', 8)
  says.cache = cold(999_000)
  await load($)
  await check('Next message starts from a summary', 0)
  await begin($, 'T3')
  await end($, 'T3')
  await check('Next message: about $7.99', 0)
})

test('the round drawings are laid out as the desktop app was seen to draw them right', async ($, on) => {
  const { rest } = engine(on)
  await rest($)
  const nodes = flat((await drawnPane($)).root)
  const cropOf = (alt: RegExp) => nodes.find(node => childrenOf(childrenOf(node)[0] ?? '').some(one => alt.test(String(propsOf(one).alt)))) ?? ''
  for (const [alt, room, height] of [[/^Time track/, { width: '100%', height: 0.6 }, 12], [/^Turn at/, { width: 29, flexShrink: 0, height: 0.4 }, 8]] as const) {
    const crop = cropOf(alt)
    const [place = ''] = childrenOf(crop)
    expect(propsOf(crop)).toMatchObject({ ...room, position: 'relative', overflow: 'hidden' })
    expect(propsOf(place)).toMatchObject({ position: 'absolute', top: 0, left: 0, right: 0 })
    expect(propsOf(childrenOf(place)[0] ?? '')).toMatchObject({ width: 2000, height })
  }
})

test('Cache and Session sit side by side from 64 columns', async ($, on) => {
  engine(on)
  for (const [columns, direction] of [[64, 'row'], [63, 'column']] as const) {
    const [top] = childrenOf((await drawnPane($, columns)).root)
    expect(top && propsOf(top).flexDirection).toBe(direction)
  }
})

// ---------------------------------------------------------------- colors

// As theme-hub publishes a theme, with colors that read on its surfaces already.
const HUB = {
  'surface-0': '#000000', 'surface-1': '#0a0a0a', 'surface-2': '#101010', 'surface-3': '#202020',
  'text-primary': '#ffffff', 'text-secondary': '#bbbbbb',
  accent: '#88aaff', pro: '#ff99ff', warning: '#ffaa00', 'git-modified': '#ffee88', 'git-conflicting': '#cc99ff',
}
const publish = (on: On, value: unknown) =>
  on('state.get', { plugin: 'theme-hub' } as never, () => ({ value: { value, version: 1 } }) as never)

/** The colors of an open display: its texts, the squares before the keys, the bar's parts and the border. */
async function painted($: Engine, surface: RenderSurface = 'desktop') {
  const { root, squares, bar: parts, border } = await shown($, 200, surface)
  const texts = flat(root).filter(node => typeof node !== 'string' && node.type === 'Text')
  return { texts: Object.fromEntries(texts.map(node => [textsOf(node)[0], propsOf(node).color])), squares, bar: parts, border }
}
/** A turn with every part in it, after which 5 minutes are left, and the breakdown open. */
async function fullTurn($: Engine, on: On) {
  const { says, begin, request } = engine(on)
  await begin($)
  says.agents = { a1: 0.2 }
  says.cache = { ...warm(5 * MINUTE), recacheTokens: 180_000 }
  await request($, { ...NORMAL, input_tokens: 5000 })
  await press($, 'turn')
  return says
}
/** The display's texts, all but the counts and a dead button in the first color. */
const textColors = (text: string, quiet: string) => ({
  '\u2212': quiet, '0': text, '+': text, Turn: text, '$0.23': text,
  'Read $0.09': text, '450k': quiet, 'Write $0.08': text, '10k': quiet, 'Output $0.04': text, 'Input $0.02': text, '5k': quiet,
  'Cache Rebuild $1.44': text, '180k': quiet,
})
const APP_PAINT = {
  texts: textColors('text', 'inactive'),
  squares: [READ, WRITE, OUTPUT, QUIET],
  bar: [`${READ} 39%`, `${WRITE} 35%`, `${OUTPUT} 17%`, `${QUIET} 9%`],
  border: 'promptBorder',
}

test('theme-hub\'s colors paint the keys and the bar alike, and every text is in the text color', async ($, on) => {
  publish(on, { colors: HUB })
  const { bar: parts, ...rest } = await fullTurn($, on).then(() => painted($))
  expect(parts).toEqual(['#88aaff 39%', '#ffee88 35%', '#cc99ff 17%', '#bbbbbb 9%'])
  expect(rest).toEqual({
    texts: textColors('#ffffff', '#bbbbbb'),
    squares: ['#88aaff', '#ffee88', '#cc99ff', '#bbbbbb'],
    // From #202020, 0.3 of the way to #bbbbbb: 32 and 46.5 of 155.
    border: '#4f4f4f',
  })
  // Under 10 minutes the time doesn't change its color.
  const ui = await $.ui.mount({ ...band(), surface: 'desktop' })
  expect(await ttlOf(ui)).toMatch(/ #ffffff$/)
  await ui.unmount()
})

test('a color too dark to read on the app\'s card is lifted, and the track and the outline are not', async ($, on) => {
  // Four tenths of the way from #333333 to white, #858585, read at 4.5 to 1 on the first three surfaces but not on #202020. Five tenths do.
  publish(on, { colors: { ...HUB, accent: '#333333' } })
  await fullTurn($, on)
  const { squares, bar: parts, border } = await painted($)
  expect(squares[0]).toBe('#999999')
  expect(parts[0]).toBe('#999999 39%')
  expect(border).toBe('#4f4f4f')
  const track = flat((await shown($, 200, 'vscode')).root).map(node => propsOf(node)).find(props => typeof props.width === 'number' && props.width > 1 && props.backgroundColor !== undefined)
  expect(track?.backgroundColor).toBe('#202020')
  // In the pane, the time that a ping adds is halfway from the lifted color to #0a0a0a.
  await press($, 'more')
  expect((await cacheBox($, 80, 'vscode')).cells).toContain('#525252')
})

test('the app\'s own colors paint when theme-hub is absent', async ($, on) => {
  await fullTurn($, on)
  expect(await painted($)).toEqual(APP_PAINT)
})

for (const [when, value] of [['with theme-hub', { colors: HUB }], ['without theme-hub', null]] as const) {
  test(`the squares before the keys are the bar's colors on every surface, ${when}`, async ($, on) => {
    publish(on, value)
    await fullTurn($, on)
    for (const surface of SURFACES) {
      const { squares, bar: parts } = await painted($, surface)
      expect(squares).toHaveLength(4)
      expect(parts.map(part => part.split(' ')[0])).toEqual(squares)
    }
  })
}

for (const [when, value, app, paint] of [
  ['with theme-hub', { colors: HUB }, null, null],
  ['without theme-hub', null, { read: 'claude', added: '#9c6a5a', write: 'warning', mark: 'text', line: 'promptBorder' }, { read: READ, write: WRITE, mark: QUIET, line: QUIET, rule: RING }],
] as const) {
  test(`the track, the squares and the lines have the same colors on every surface, ${when}`, async ($, on) => {
    publish(on, value)
    // The added time is halfway from #88aaff to #0a0a0a, and the outline as in the main display.
    const cells = app ?? { read: '#88aaff', added: '#495a85', write: '#ffee88', mark: '#ffffff', line: '#4f4f4f' }
    const drawn = paint ?? { read: '#88aaff', write: '#ffee88', mark: '#ffffff', line: '#bbbbbb', rule: '#4f4f4f' }
    const { clock, rest, compact } = engine(on)
    await rest($)
    for (const surface of SURFACES) {
      const isDesktop = surface === 'desktop'
      const box = await cacheBox($, 24, surface)
      expect(box.squares).toEqual(isDesktop ? [drawn.read, drawn.write] : [cells.read, cells.write])
      expect(box.hasRule).toBe(isDesktop)
      expect(propsOf(box.track ?? '').height).toBe(isDesktop ? 0.6 : surface === 'terminal' ? 1 : 0.5)
      const texts = flat((await drawnPane($, 24, surface)).root).filter(node => typeOf(node) === 'Text')
      const colorOf = (text: string) => propsOf(texts.find(node => textsOf(node)[0] === text) ?? '').color
      expect([colorOf('After that: about $1.44'), colorOf('to rebuild')]).toEqual(value ? ['#ffffff', '#bbbbbb'] : ['text', 'inactive'])
      if (isDesktop) {
        expect(box.cells).toEqual([])
        expect(box.regions.map(one => one.split(' ').slice(2).join(' '))).toEqual([`fill="${drawn.read}"`, `fill="${drawn.read}" fill-opacity=".5"`, `fill="${drawn.write}"`])
        expect(box.marks).toEqual([`43.89 ${drawn.mark}`])
      } else {
        expect(box.regions).toEqual([])
        expect([...new Set(box.cells)]).toEqual([cells.read, cells.mark, cells.added, cells.write])
      }
    }
    const rule = flat((await drawnPane($)).root).find(node => propsOf(node).height === 0.05)
    expect(rule && propsOf(rule).backgroundColor).toBe(drawn.rule)
    // A waiting summary.
    await compact($, 'precompute')
    await clock.advance(3 * HOUR)
    expect((await cacheBox($)).regions.join()).toContain(`fill="none" stroke="${drawn.line}"`)
    for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
      expect([...new Set((await cacheBox($, 24, surface)).cells)]).toEqual([cells.line])
    }
  })
}

for (const [why, value] of [
  ['stands aside', null],
  ['lacks a color', { colors: { ...HUB, 'surface-3': undefined } }],
  ['holds a color that is no plain hex', { colors: { ...HUB, pro: 'rgb(1, 2, 3)' } }],
] as const) {
  test(`the app's own colors paint when theme-hub ${why}`, async ($, on) => {
    publish(on, value)
    await fullTurn($, on)
    expect(await painted($)).toEqual(APP_PAINT)
  })
}

// ---------------------------------------------------------------- when it shows

test('nothing shows before there is something to say, or during a survey', async ($, on) => {
  const { says, load } = engine(on)
  const texts = async (hasSurvey: boolean) => {
    const ui = await $.ui.mount({ ...band(100, hasSurvey), surface: 'desktop' })
    const found = textsOf(await ui.drawn())
    await ui.unmount()
    return found
  }
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e)
    return Box({})
  })
  await load($)
  expect(await texts(false)).toEqual([])
  says.cache = warm(HOUR)
  await load($)
  // No turn cost yet.
  expect(await texts(false)).toEqual(['\u2212', '0', '+'])
  expect(await texts(true)).toEqual([])
})

for (const surface of SURFACES) {
  test(`the two rows on ${surface}`, async ($, on) => {
    const { says, begin, request } = engine(on)
    await begin($)
    says.cache = { ...warm(HOUR), recacheTokens: 180_000 }
    await request($, NORMAL)
    await press($, 'more', surface)
    const isDesktop = surface === 'desktop'
    const hasClient = surface === 'terminal' || isDesktop
    const ui = await $.ui.mount({ ...band(), surface })

    const timer = await ui.find(hasClient ? { type: 'Text', in: 'ttl' } : { type: 'Text', text: /^(60:0[01]|59:5\d)$/ })
    expect(timer?.text).toMatch(/^(60:0[01]|59:5\d)$/)
    expect(timer?.props).toMatchObject({ color: 'text', weight: 'semibold', tabular: true })
    const row = async () => textsOf(await ui.drawn()).filter(text => text !== timer?.text)
    const first = isDesktop ? ['\u2212', '1', '+', 'Turn', '$0.21'] : ['Warmer', '[-]', '1', '[+]', 'Turn $0.21', '[Pane]']
    expect(await row()).toEqual(first)
    expect((await shownIn(ui)).bar).toEqual(isDesktop ? NORMAL_BAR : ['claude 43%', 'warning 38%', 'merged 19%'])
    if (isDesktop) expect((await ui.find({ type: 'Text', text: '$0.21' }))?.props.weight).toBe('semibold')
    // The icons and the border are the desktop's alone: the clock, the flame, the bar, the chevron and the pane icon.
    expect(flat(await ui.drawn()).filter(node => typeof node !== 'string' && node.type === 'Svg')).toHaveLength(isDesktop ? 5 : 0)
    expect((await ui.findAll({ type: 'Box' })).some(one => one.props.borderStyle !== undefined)).toBe(isDesktop)

    const labels = Object.fromEntries((await ui.findAll({ type: 'Button' })).map(one => [one.key, one.props.label]))
    expect(labels).toEqual({ less: 'One ping fewer', more: 'One ping more', turn: 'Turn $0.21', pane: 'Open or close the pane' })

    await ui.press({ key: 'turn' })
    expect(await row()).toEqual([...first, 'Read $0.09', '450k', 'Write $0.08', '10k', 'Output $0.04', 'Cache Rebuild $1.44', '180k'])
    const square = (await ui.findAll({ type: 'Box' })).find(one => one.props.width === 1)
    expect(square?.props.height).toBe(surface === 'terminal' ? 1 : 0.5)
    await ui.press({ key: 'turn' })
    expect(await row()).toEqual(first)
    await ui.unmount()
  })
}
