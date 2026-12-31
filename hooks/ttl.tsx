// The cache timer, ticking on the surface's own clock so that the display need not redraw.
import type { ClientModule } from 'claude-code'

import { ttlText } from './core'

/** `word` goes before the time while it runs. With one, the text keeps to the right of its place. */
type Props = { cacheUntil: number | null; color: string; word: string }

const Ttl: ClientModule<Props, { drawnAt: number }> = (props, surface) => {
  const { Box, Text } = surface.elements
  // The time itself, never counted ticks: ticks fall behind while the app is minimized.
  const now = Date.now()
  if (surface.state === undefined) {
    surface.setState({ drawnAt: now })
    surface.every(1000, () => surface.setState({ drawnAt: Date.now() }))
  }
  const time = (
    <Text tabular weight="semibold" color={props.color}>
      {ttlText(props.cacheUntil, now, props.word)}
    </Text>
  )
  if (props.word === '') return time
  return (
    <Box width="100%" justifyContent="flex-end">
      {time}
    </Box>
  )
}

export default Ttl
