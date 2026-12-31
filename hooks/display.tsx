// The main display's two rows: with icons and a border in the desktop app, in text everywhere else.
import type { Elements, RenderChildren, RenderElement, RenderSurface } from 'claude-code'

import type { Part } from '../types'
import { chevronSvg, clockSvg, flameSvg, paintOf, paneSvg } from './art'
import { GAP } from './core'
import type { DisplayView, Sizes } from './core'
import { drawBar, drawTime } from './pane'
import type { Look } from './pane'

/** What each button does. */
export type Presses = Record<'less' | 'more' | 'turn' | 'pane', () => Promise<unknown>>

const LABELS = { less: 'One ping fewer', more: 'One ping more', pane: 'Open or close the pane' }

/** Seen in the desktop app: with a turn cost of 5 cells and neither its word nor the bar, the row fits in 45 columns. */
const DESKTOP: Sizes = { frame: 3, time: 9, stepper: 13, cost: 5, word: 5, pane: 4 }
/** The lengths of the texts. */
const IN_TEXT: Sizes = { frame: 0, time: 5, stepper: 16, cost: 0, word: 5, pane: 6 }

export const sizesOf = (surface: RenderSurface) => (surface === 'desktop' ? DESKTOP : IN_TEXT)

/** Cells between the stepper's outline and its buttons. A first guess, for the user to judge in the app. */
const STEPPER_SIDE = 0.6
/** An outline without the height that the app gives a border by itself. */
const OUTLINE = { borderStyle: 'round', paddingY: 0, height: 1.5 }
const BAR_NAME = 'Last turn'

/** The breakdown and the remark, where there are any. `keyColors` are the bar's. */
function drawSecondRow({ els: { Box, Text }, colors, barHeight }: Look, { keys, remark }: DisplayView, keyColors: Record<Part, string>): RenderChildren {
  const count = (text: string | null) => text !== null && <Text color={colors.quiet}>{text}</Text>
  const said = remark && (
    <Box columnGap={1} {...(remark.place === 'end' ? { flexGrow: 1, justifyContent: 'flex-end' } : {})}>
      <Text color={colors.text}>{remark.text}</Text>
      {count(remark.count)}
    </Box>
  )
  const breakdown = keys.length > 0 && (
    <Box columnGap={GAP} flexWrap="wrap">
      {keys.map(one => (
        <Box columnGap={1} alignItems="center" flexShrink={0}>
          <Box width={1} height={barHeight} flexShrink={0} backgroundColor={keyColors[one.part]} />
          <Text color={colors.text}>{one.text}</Text>
          {count(one.count)}
        </Box>
      ))}
      {remark?.place !== 'under' && said}
    </Box>
  )
  return [breakdown, remark?.place === 'under' && said]
}

function drawIcons(look: Look, { Box, Button, Svg, Text }: Elements['desktop' | 'mobile' | 'vscode'], view: DisplayView, on: Presses): RenderElement {
  const { colors } = look
  const { text, quiet, line } = colors
  const paint = paintOf(colors)
  const { face, stepper, bar, cost, isOpen } = view

  // At its end a button stays, dim and without effect, so that the stepper never moves.
  const step = (key: 'less' | 'more', sign: string, isLive: boolean) => (
    <Button key={key} label={LABELS[key]} {...(isLive ? {} : { dimColor: true })} onPress={on[key]}>
      <Text color={isLive ? text : quiet}>{sign}</Text>
    </Button>
  )
  // Around a card the app draws no button of its own. In a Box that doesn't shrink, the button keeps its size.
  const card = (key: 'turn' | 'pane', label: string, color: string, content: RenderChildren) => (
    <Box flexShrink={0}>
      <Button key={key} plain label={label} onPress={on[key]}>
        <Box paddingX={1} columnGap={1} alignItems="center" {...OUTLINE} borderColor={color}>
          {content}
        </Box>
      </Button>
    </Box>
  )

  return (
    <Box flexDirection="column" rowGap={0.4} borderStyle="round" borderColor={face.isAlert ? paint.write : line} paddingX={1} paddingY={0.4}>
      <Box columnGap={GAP} alignItems="center">
        <Box columnGap={1} alignItems="center" flexShrink={0}>
          <Svg source={clockSvg(face, paint)} alt="Time left" width={22} height={22} />
          {drawTime(look, view.until)}
        </Box>
        <Box columnGap={1} alignItems="center" flexShrink={0}>
          <Svg source={flameSvg(stepper.isOn, paint)} alt={`Warmer ${stepper.isOn ? 'on' : 'off'}`} width={15} height={15} />
          <Box alignItems="center" flexShrink={0} paddingX={STEPPER_SIDE} {...OUTLINE} borderColor={line}>
            {step('less', '\u2212', stepper.canTake)}
            <Box width={3} justifyContent="center">
              <Text tabular color={stepper.canTake || stepper.canAdd ? text : quiet}>
                {String(stepper.count)}
              </Text>
            </Box>
            {step('more', '+', stepper.canAdd)}
          </Box>
        </Box>
        {bar && drawBar(look, bar.segments, BAR_NAME, { flexGrow: 1, minWidth: 0 })}
        {cost &&
          card('turn', `Turn ${cost.text}`, isOpen ? paint.read : line, [
            cost.hasWord && <Text color={text}>Turn</Text>,
            <Text weight="semibold" color={text}>
              {cost.text}
            </Text>,
            <Svg source={chevronSvg(isOpen, paint)} alt="" width={12} height={12} />,
          ])}
        {view.hasPaneButton && card('pane', LABELS.pane, line, <Svg source={paneSvg(paint)} alt="Pane" width={14} height={14} />)}
      </Box>
      {drawSecondRow(look, view, paint)}
    </Box>
  )
}

function drawText(look: Look, view: DisplayView, on: Presses): RenderElement {
  const { els, colors } = look
  const { Box, Button, Text } = els
  const { text, quiet } = colors
  const { stepper, bar, cost } = view

  // Text and no Box in it: a card costs the terminal a column, and VS Code and the phones draw only its label.
  const button = (key: keyof Presses, label: string, drawn: string, isLive = true) => (
    <Box flexShrink={0}>
      <Button key={key} plain label={label} {...(isLive ? {} : { dimColor: true })} onPress={on[key]}>
        <Text color={isLive ? text : quiet}>{drawn}</Text>
      </Button>
    </Box>
  )

  return (
    <Box flexDirection="column">
      <Box columnGap={GAP} alignItems="center">
        <Box flexShrink={0}>{drawTime(look, view.until)}</Box>
        <Box columnGap={1} flexShrink={0}>
          <Text color={stepper.isOn ? text : quiet}>Warmer</Text>
          {button('less', LABELS.less, '[-]', stepper.canTake)}
          <Text tabular color={stepper.canTake || stepper.canAdd ? text : quiet}>
            {String(stepper.count)}
          </Text>
          {button('more', LABELS.more, '[+]', stepper.canAdd)}
        </Box>
        {bar && drawBar(look, bar.segments, BAR_NAME, { width: bar.width, flexShrink: 0 })}
        {cost && button('turn', `Turn ${cost.text}`, cost.hasWord ? `Turn ${cost.text}` : cost.text)}
        {/* In brackets: the terminal draws its own `[-]` right after it, and a bare word reads as the label of that. */}
        {view.hasPaneButton && button('pane', LABELS.pane, '[Pane]')}
      </Box>
      {drawSecondRow(look, view, colors)}
    </Box>
  )
}

export function drawDisplay(look: Look, view: DisplayView, on: Presses): RenderElement {
  const { surface, els } = look
  return surface === 'desktop' && 'Svg' in els ? drawIcons(look, els, view, on) : drawText(look, view, on)
}
