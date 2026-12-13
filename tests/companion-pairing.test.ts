import { describe, expect, it } from 'vitest'
import { companionBrowser, PairingCodeGuard, describePairingError } from '../src/whatsapp.js'

describe('companion pairing', () => {
  it('memakai identitas macOS Chrome standar', () => {
    expect(companionBrowser()).toEqual(['Mac OS', 'Chrome', '14.4.1'])
  })
  it('pairing code hanya sekali per generation', () => {
    const g = new PairingCodeGuard()
    expect(g.tryAcquire(1)).toBe(true)
    expect(g.tryAcquire(1)).toBe(false)
    expect(g.tryAcquire(1)).toBe(false)
    expect(g.tryAcquire(2)).toBe(true)
  })
  it('detail error pairing memuat status tanpa membocorkan nomor', () => {
    const err = Object.assign(new Error('Connection Failure'), { output: { statusCode: 516 } })
    expect(describePairingError(err)).toEqual({ name: 'Error', message: 'Connection Failure', statusCode: 516 })
  })
})
