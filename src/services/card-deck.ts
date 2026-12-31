import { z } from 'zod'
import { requestJson } from './public-api.js'

const endpoint = 'https://deckofcardsapi.com/api/deck'
const deckId = z.string().regex(/^[a-zA-Z0-9]{1,64}$/).refine(id => id !== 'new')
const deck = z.object({
  success: z.literal(true),
  deck_id: deckId,
  remaining: z.int().min(0).max(52),
})
const shuffled = deck.extend({ shuffled: z.literal(true), remaining: z.literal(52) })
const draw = deck.extend({
  cards: z.array(z.object({
    code: z.string().regex(/^[A2-90JQK][SHDC]$/),
    suit: z.enum(['SPADES', 'HEARTS', 'DIAMONDS', 'CLUBS']),
    value: z.enum(['ACE', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'JACK', 'QUEEN', 'KING']),
  })),
})

// Each operation changes remote state. Replaying a cached draw or retrying
// after a timeout could deal the same card twice or skip cards.
export async function createDeck() {
  return shuffled.parse(await requestJson(`${endpoint}/new/shuffle/?deck_count=1`))
}

export async function shuffleDeck(id: string) {
  const result = shuffled.parse(await requestJson(`${endpoint}/${deckId.parse(id)}/shuffle/`))
  if (result.deck_id !== id) throw new Error('Unexpected deck')
  return result
}

export async function drawCards(id: string, count = 1) {
  z.int().min(1).max(52).parse(count)
  const result = draw.parse(await requestJson(`${endpoint}/${deckId.parse(id)}/draw/?count=${count}`))
  if (result.deck_id !== id || result.cards.length !== count || result.remaining + count > 52) {
    throw new Error('Invalid draw')
  }
  return result
}
