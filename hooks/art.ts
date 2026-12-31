// The drawings of the main display and the pane, as SVG sources, and the colors for them.
import type { Part } from '../types'
import type { Colors, Face, Segment, Track } from './core'

export type Paint = Record<Part | 'text' | 'quiet' | 'line', string>

/** For the app's own colors, which are names: an SVG takes none. Each shows on a light card and on a dark one. */
const OWN: Paint = {
  read: '#d97757',
  write: '#b5832a',
  output: '#a06cd5',
  input: '#8a8a8a',
  text: '#8a8a8a',
  quiet: '#8a8a8a',
  line: '#8a8a8a66',
}

/** The colors for the drawings, and for what must match them. */
export function paintOf(colors: Colors): Paint {
  const paint = (name: keyof Paint) => (colors[name].startsWith('#') ? colors[name] : OWN[name])
  return {
    read: paint('read'),
    write: paint('write'),
    output: paint('output'),
    input: paint('input'),
    text: paint('text'),
    quiet: paint('quiet'),
    line: paint('line'),
  }
}

const XMLNS = 'xmlns="http://www.w3.org/2000/svg"'

/** A drawing with round ends. It has no viewBox and every length across in percent, so that no width stretches its ends. */
const roundSvg = (height: number, inner: string) =>
  `<svg ${XMLNS} width="100%" height="${height}"><defs><clipPath id="round"><rect width="100%" height="${height}" rx="${height / 2}"/></clipPath></defs><g clip-path="url(#round)">${inner}</g></svg>`

/** A round bar, 8 pixels high. */
export function barSvg(segments: Segment[], paint: Paint): string {
  let x = 0
  const parts = segments.map(({ part, percent }) => {
    const rect = `<rect x="${x}%" width="${percent}%" height="8" fill="${paint[part]}"/>`
    x += percent
    return rect
  })
  const track = `<rect width="100%" height="8" fill="${paint.line}"/>`
  return roundSvg(8, parts.join('') || track)
}

/** The time track, 12 pixels high. The time that pings add is half clear, so nothing may lie under it. */
export function trackSvg({ warm, covered, pings, after }: Track, paint: Paint): string {
  const region = (from: number, to: number, look: string) =>
    to > from ? `<rect x="${from.toFixed(2)}%" width="${(to - from).toFixed(2)}%" height="12" ${look}/>` : ''
  // The outline is the whole track's, cut to the time after the warm one. The round clip takes its outer half.
  const outline = `<clipPath id="rest"><rect x="${covered.toFixed(2)}%" width="${(100 - covered).toFixed(2)}%" height="12"/></clipPath><g clip-path="url(#rest)"><rect width="100%" height="12" rx="6" fill="none" stroke="${paint.quiet}" stroke-width="2" stroke-dasharray="4 3"/></g>`
  const marks = pings.map(at => `<rect x="${at.toFixed(2)}%" width="2" height="12" fill="${paint.text}"/>`)
  const regions = [
    region(0, warm, `fill="${paint.read}"`),
    region(warm, covered, `fill="${paint.read}" fill-opacity=".5"`),
    after === 'write' ? region(covered, 100, `fill="${paint.write}"`) : outline,
  ]
  return roundSvg(12, [...regions, ...marks].join(''))
}

export function clockSvg({ share, isAlert }: Face, paint: Paint): string {
  // A whole circle has no dashes: they leave a hairline gap at the top.
  const dashes = share < 1 ? ` pathLength="1" stroke-dasharray="${share.toFixed(3)} 1"` : ''
  const left = share > 0 ? `<circle cx="12" cy="12" r="10" transform="rotate(-90 12 12)"${dashes} stroke="${isAlert ? paint.write : paint.read}"/>` : ''
  const ring = isAlert && share === 0 ? paint.write : paint.line
  return `<svg ${XMLNS} width="22" height="22" viewBox="0 0 24 24" fill="none" stroke-width="2.5"><circle cx="12" cy="12" r="10" stroke="${ring}"/>${left}<path d="M12 6.5V12l3.5 2" stroke="${paint.text}" stroke-width="1.6" stroke-linecap="round"/></svg>`
}

export const flameSvg = (isOn: boolean, paint: Paint) =>
  `<svg ${XMLNS} width="15" height="15" viewBox="0 1 16 16" fill="${isOn ? paint.read : 'none'}" stroke="${paint.quiet}" stroke-width="1.3" stroke-linejoin="round"><path d="M8.5 1.8c.5 2.4-1.4 3.5-1.4 5.2 0 1 .7 1.7 1.5 1.7 1 0 1.7-.9 1.6-2.2 1.8 1.2 2.8 3 2.8 4.8A5 5 0 1 1 3 11.3c0-2.5 1.8-4.5 3.6-6.2.8-.8 1.5-1.8 1.9-3.3Z"/></svg>`

const icon = (inner: string, size: number, width: number, color: string) =>
  `<svg ${XMLNS} width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`

export const paneSvg = (paint: Paint) => icon('<rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2"/><path d="M10 2.5v11"/>', 14, 1.5, paint.quiet)

export const chevronSvg = (isUp: boolean, paint: Paint) => icon(`<path d="${isUp ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'}"/>`, 12, 1.4, paint.text)
