// List prices in US dollars per million tokens, updated by hand from the Claude docs.
// Last checked: 2026-12-27.

export type Price = { input: number; write5m: number; write1h: number; read: number; output: number }

/** `large` replaces `price` for a request with more than `over` input tokens, cached ones included. */
type Row = { price: Price; large?: { over: number; price: Price } }

const OPUS: Price = { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 }
const SONNET: Price = { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 }

const TABLE = new Map<string, Row>([
  ['claude-opus-5-6', { price: OPUS }],
  ['claude-opus-5-5', { price: OPUS }],
  ['claude-sonnet-5-6', { price: SONNET }],
  ['claude-sonnet-5-5', { price: SONNET }],
  ['claude-fable-5-2', { price: { input: 8, write5m: 10, write1h: 16, read: 0.2, output: 40 } }],
  [
    'claude-haiku-5-5',
    {
      price: { input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5 },
      large: { over: 100_000, price: { input: 0.5, write5m: 0.625, write1h: 1, read: 0.05, output: 2.5 } },
    },
  ],
  ['claude-opus-5', { price: { input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25 } }],
])

/** A model's id without its date and its `[1m]` mark. */
export const plainModel = (id: string) => id.replace(/\[1m\]$/, '').replace(/-\d{8}$/, '')

/** The price of one request, or null for a model the table lacks: it never borrows another model's. */
export function priceOf(model: string, promptTokens: number): Price | null {
  const row = TABLE.get(plainModel(model))
  if (row === undefined) return null
  return row.large !== undefined && promptTokens > row.large.over ? row.large.price : row.price
}
