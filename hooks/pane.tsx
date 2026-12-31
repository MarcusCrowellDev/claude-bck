// The pane's boxes, and the bar and the time left that they share with the main display.
import type { BoxProps, Elements, RenderChildren, RenderElement, RenderSurface } from 'claude-code'

import { barSvg, paintOf, trackSvg } from './art'
import { GAP, ttlText } from './core'
import type { Colors, Note, PaneView, Row, Segment, Track } from './core'

/** How one surface draws. `canTick`: it draws a `Client`. */
export type Look = { surface: RenderSurface; els: Elements[RenderSurface]; colors: Colors; barHeight: number; canTick: boolean; now: number }

/** Cache and Session sit side by side from here. */
const SIDE_BY_SIDE = 64
/** An agent takes one line from here, and two in a narrower pane. */
const ONE_LINE = 60
/** What a box's border and padding take of its width. */
const FRAME = 4

const AGENT_CELLS = { model: 11, effort: 6, context: 12, cost: 8 }
const TIME = 5
const DOLLARS = 8
/** Below this the bar says too little to give the breakdown its room. */
const MIN_BAR = 8

const PARTS = ['read', 'write', 'output'] as const
const HEADINGS = { read: 'Read', write: 'Write', output: 'Output' }

/** Pixels in a row at the desktop app's own text size. */
const ROW = 20

/** A drawing with round ends, as wide as `room` lets it be. Out of the flow it can't push its neighbours, and the app shrinks it to the room there is. */
function drawRound({ Box, Svg }: Elements['desktop' | 'mobile' | 'vscode'], source: string, alt: string, height: number, room: BoxProps): RenderElement {
  return (
    <Box {...room} height={height / ROW} position="relative" overflow="hidden">
      <Box position="absolute" top={0} left={0} right={0}>
        <Svg source={source} alt={alt} width={2000} height={height} />
      </Box>
    </Box>
  )
}

/** A turn's bar: round on the desktop, and made of Boxes elsewhere. `name` says whose it is. */
export function drawBar({ surface, els, colors, barHeight }: Look, segments: Segment[], name: string, room: BoxProps): RenderElement {
  if (surface === 'desktop' && 'Svg' in els) {
    const shares = segments.map(({ part, percent }) => `${part} ${percent}%`).join(', ')
    return drawRound(els, barSvg(segments, paintOf(colors)), shares === '' ? name : `${name}: ${shares}`, 8, room)
  }
  const { Box } = els
  return (
    <Box {...room} height={barHeight} backgroundColor={colors.track}>
      {segments.map(({ part, percent }) => (
        <Box width={`${percent}%`} height={barHeight} flexShrink={0} backgroundColor={colors[part]} />
      ))}
    </Box>
  )
}

/** Rows around the track. In the terminal, which has only whole ones, a square right under it would look like a part of it. */
const AROUND_TRACK = { terminal: { marginBottom: 1 }, other: { marginTop: 0.4, marginBottom: 0.3 } }

/** The time track: round on the desktop, and made of whole cells elsewhere. */
function drawTrack({ surface, els, colors, barHeight }: Look, track: Track, width: number): RenderElement {
  const around = AROUND_TRACK[surface === 'terminal' ? surface : 'other']
  if (surface === 'desktop' && 'Svg' in els) {
    const count = track.pings.length
    const alt = count === 0 ? 'Time track' : `Time track: ${count} ${count === 1 ? 'ping' : 'pings'}`
    return drawRound(els, trackSvg(track, paintOf(colors)), alt, 12, { width: '100%', ...around })
  }
  const { Box } = els
  const cellsTo = (place: number) => Math.round((place / 100) * width)
  const readEnd = track.warm === 0 ? 0 : Math.max(1, cellsTo(track.warm))
  const addedEnd = cellsTo(track.covered)
  const marks = new Set(track.pings.map(place => Math.floor((place / 100) * width)))
  const colorAt = (cell: number) => {
    if (marks.has(cell)) return colors.text
    if (cell < readEnd) return colors.read
    if (cell < addedEnd) return colors.added
    return track.after === 'write' ? colors.write : colors.line
  }
  const parts: { color: string; width: number }[] = []
  for (let cell = 0; cell < width; cell += 1) {
    const color = colorAt(cell)
    const last = parts.at(-1)
    if (last?.color === color) last.width += 1
    else parts.push({ color, width: 1 })
  }
  return (
    <Box width={width} height={barHeight} flexShrink={0} {...around}>
      {parts.map(part => (
        <Box width={part.width} height={barHeight} flexShrink={0} backgroundColor={part.color} />
      ))}
    </Box>
  )
}

/** More cells for a time with a word before it: in the desktop app that text is wider than its count of cells, and would wrap. */
const WORD_ROOM = 2

/** The time left on the cache, ticking where the surface can. `word` goes before it while it runs. */
export function drawTime({ els, colors: { text }, canTick, now }: Look, until: number | null, word = ''): RenderElement {
  if (canTick && 'Client' in els) {
    const width = word === '' ? TIME : word.length + TIME + WORD_ROOM
    return <els.Client key="ttl" module="./ttl.tsx" width={width} props={{ cacheUntil: until, color: text, word }} />
  }
  return (
    <els.Text tabular weight="semibold" color={text}>
      {ttlText(until, now, word)}
    </els.Text>
  )
}

export function drawPane(look: Look, view: PaneView, columns: number): RenderElement {
  const { els, colors } = look
  const { Box, Text } = els
  const { text, low, write, quiet } = colors
  const inner = columns - FRAME

  const panel = (title: string, figure: RenderChildren, color: string, width: number, body: RenderChildren) => (
    <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1} width={width} flexShrink={0}>
      <Box justifyContent="space-between" columnGap={1}>
        <Text color={color} bold>
          {title}
        </Text>
        {typeof figure === 'string' ? <Text color={color}>{figure}</Text> : figure}
      </Box>
      {body}
    </Box>
  )

  // A value that doesn't fit beside its label goes under it.
  const line = (label: string, value: RenderChildren) => (
    <Box justifyContent="space-between" flexWrap="wrap" columnGap={1}>
      <Text color={quiet}>{label}</Text>
      {value}
    </Box>
  )
  const lines = (rows: Row[]) =>
    rows.map(row =>
      line(
        row.label,
        <Text tabular color={colors[row.color]}>
          {row.value}
        </Text>,
      ),
    )

  /** One cell of a table. */
  const cell = (width: number, value: string, color: string, isNumber = true) => (
    <Box width={width} flexShrink={0} overflow="hidden" justifyContent={isNumber ? 'flex-end' : 'flex-start'}>
      <Text tabular color={color} wrap="truncate">
        {value}
      </Text>
    </Box>
  )

  // ---- cache and session
  const { state, until, track, notes, rows } = view.cache
  const isDesktop = look.surface === 'desktop'
  // As the track draws them.
  const partColors = isDesktop ? paintOf(colors) : colors
  const hasSquares = notes.some(({ part }) => part !== null)
  const drawNote = ({ part, text: said, more }: Note) => (
    <Box columnGap={1}>
      {hasSquares && (
        // As high as one line, so that the square stays beside the first when the text takes more.
        <Box height={1} alignItems="center" flexShrink={0}>
          <Box width={1} height={look.barHeight} flexShrink={0} {...(part === null ? {} : { backgroundColor: partColors[part] })} />
        </Box>
      )}
      <Box columnGap={look.surface === 'terminal' ? 1 : 0.5} flexWrap="wrap">
        <Text color={text}>{said}</Text>
        {more !== null && <Text color={quiet}>{more}</Text>}
      </Box>
    </Box>
  )
  const isWide = columns >= SIDE_BY_SIDE
  const cacheWidth = isWide ? Math.floor((columns - GAP) / 2) : columns
  const top = (
    <Box flexDirection={isWide ? 'row' : 'column'} columnGap={GAP}>
      {panel('Cache', state === 'Warm' ? drawTime(look, until, 'Warm ') : state, state === 'Cold' ? write : colors.read, cacheWidth, (
        <Box flexDirection="column">
          {track && drawTrack(look, track, cacheWidth - FRAME)}
          {notes.map(drawNote)}
          {track && isDesktop && <Box height={1 / ROW} marginY={0.3} backgroundColor={partColors.line} />}
          {lines(rows)}
        </Box>
      ))}
      {panel('Session', view.session.total, colors.read, isWide ? columns - GAP - cacheWidth : columns, (
        <Box flexDirection="column">
          {lines(view.session.rows)}
          {view.session.isPriceStale && <Text color={low}>Prices may be out of date</Text>}
        </Box>
      ))}
    </Box>
  )

  // ---- agents
  const isOneLine = columns >= ONE_LINE
  const { model, effort, context, cost } = AGENT_CELLS
  const agents = view.agents.map(one =>
    isOneLine ? (
      <Box columnGap={GAP}>
        {cell(inner - model - effort - context - cost - 4 * GAP, one.task, text, false)}
        {cell(model, one.model, quiet, false)}
        {cell(effort, one.effort, quiet, false)}
        {cell(context, one.context, quiet)}
        {cell(cost, one.cost, colors.agents)}
      </Box>
    ) : (
      <Box flexDirection="column">
        <Box columnGap={GAP}>
          {cell(inner - cost - GAP, one.task, text, false)}
          {cell(cost, one.cost, colors.agents)}
        </Box>
        <Box columnGap={GAP} flexWrap="wrap">
          {[one.model, one.effort, one.context].map(value => (
            <Text color={quiet} wrap="truncate">
              {value}
            </Text>
          ))}
        </Box>
      </Box>
    ),
  )

  // ---- turns
  const roomForBar = inner - TIME - DOLLARS - 2 * GAP
  const roomBesideCells = roomForBar - PARTS.length * (DOLLARS + GAP)
  const hasCells = roomBesideCells >= MIN_BAR
  const barWidth = hasCells ? roomBesideCells : Math.max(1, roomForBar)
  const turns = (
    <Box flexDirection="column">
      <Box columnGap={GAP}>
        {cell(TIME, 'Time', quiet, false)}
        <Box width={barWidth} flexShrink={0} />
        {cell(DOLLARS, 'Cost', text)}
        {hasCells && PARTS.map(part => cell(DOLLARS, HEADINGS[part], colors[part]))}
      </Box>
      {view.turns.map(one => (
        <Box columnGap={GAP} alignItems="center">
          {cell(TIME, one.time, quiet, false)}
          {drawBar(look, one.bar, `Turn at ${one.time}`, { width: barWidth, flexShrink: 0 })}
          {cell(DOLLARS, one.cost, text)}
          {hasCells && PARTS.map(part => cell(DOLLARS, one.cells[part], colors[part]))}
        </Box>
      ))}
    </Box>
  )

  return (
    <Box flexDirection="column">
      {top}
      {view.agents.length > 0 && panel('Agents', String(view.agents.length), colors.agents, columns, agents)}
      {panel('Turns', String(view.turns.length), colors.read, columns, view.turns.length === 0 ? <Text color={quiet}>No turns yet</Text> : turns)}
    </Box>
  )
}
