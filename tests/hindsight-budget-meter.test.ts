/**
 * Unit tests for P0-3 budget meter (PR feat/hindsight-budget-meter).
 *
 * Covered (pure functions only — no network, no token spend):
 * 1. `parseHindsightMetricsText`: scientific notation, per-scope breakdown,
 *    pilot-direct sum, junk lines skipped.
 * 2. `resolveHindsightDayBaseline`: v2 midnight baseline, legacy fallback,
 *    fail-closed on missing/stale baseline, counter-reset handling.
 * 3. Exact reconstruction of the audit-time bug: old regex total 728.504 vs
 *    correct total 1.767.658 (baseline 723.453,02 -> today 1.044.204 floor).
 */
import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import {
  parseHindsightMetricsText,
  resolveHindsightDayBaseline,
  HINDSIGHT_INTERNAL_INPUT_SCOPES,
} from '../src/services/hindsight-pilot-service.js'

// Baris input audit 10 Des ~16:21 WIB (total riil 1.767.658) + baris pengecoh.
const FIXTURE = [
  '# HELP hindsight_llm_tokens_input_tokens_total Number of input tokens for LLM calls',
  '# TYPE hindsight_llm_tokens_input_tokens_total counter',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="verification",success="true",token_bucket="1k-5k"} 2086.0',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="retain_extract_facts",success="true",token_bucket="1k-5k"} 29706.0',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="consolidation",success="true",token_bucket="5k-10k"} 110729.0',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="reflect_tool_call",success="true",token_bucket="5k-10k"} 20508.0',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="reflect",success="true",token_bucket="5k-10k"} 7382.0',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="retain_extract_facts",success="true",token_bucket="5k-10k"} 555651.0',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="consolidation",success="true",token_bucket="10k-50k"} 1.039155e+06',
  'hindsight_llm_tokens_input_tokens_total{model="allybot",otel_scope_name="hindsight_api.metrics",otel_scope_schema_url="",otel_scope_version="",provider="openai",scope="consolidation_dedup",success="true",token_bucket="1k-5k"} 2441.0',
  'some_other_metric{scope="consolidation"} 42',
  'hindsight_llm_tokens_input_tokens_total{scope="consolidation",token_bucket="1k-5k"} +Inf',
  'hindsight_llm_tokens_input_tokens_total{scope="consolidation",token_bucket="1k-5k"} NaN',
  '',
].join('\n')

describe('parseHindsightMetricsText', () => {
  test('membaca notasi ilmiah 1.039155e+06 sebagai 1039155', () => {
    const p = parseHindsightMetricsText(
      'hindsight_llm_tokens_input_tokens_total{scope="consolidation",token_bucket="10k-50k"} 1.039155e+06',
    )
    assert.equal(p.totalInput, 1039155)
    assert.equal(p.inputByScope['consolidation'], 1039155)
  })

  test('total audit-time tepat 1.767.658 (bukan 728.504 seperti regex lama)', () => {
    const p = parseHindsightMetricsText(FIXTURE)
    assert.equal(p.totalInput, 1767658)
  })

  test('rincian per scope benar', () => {
    const p = parseHindsightMetricsText(FIXTURE)
    assert.deepEqual(p.inputByScope, {
      verification: 2086,
      retain_extract_facts: 585357,
      consolidation: 1149884,
      reflect_tool_call: 20508,
      reflect: 7382,
      consolidation_dedup: 2441,
    })
  })

  test('pilot langsung 615.333 (konsolidasi internal dikecualikan)', () => {
    const p = parseHindsightMetricsText(FIXTURE)
    assert.equal(p.pilotInput, 615333)
    assert.deepEqual([...HINDSIGHT_INTERNAL_INPUT_SCOPES].sort(), [
      'consolidation',
      'consolidation_dedup',
    ])
  })

  test('rekonstruksi eksak: 1.767.658 - 723.453,02 = 1.044.204 (floor; audit menampilkan 1.044.205 dibulatkan)', () => {
    const p = parseHindsightMetricsText(FIXTURE)
    assert.equal(Math.floor(p.totalInput - 723453.02), 1044204)
  })

  test('format angka lain: bulat, desimal, eksponen kecil, .5; +Inf/NaN dan metrik lain dilewati', () => {
    const p = parseHindsightMetricsText(
      [
        'hindsight_llm_tokens_input_tokens_total{scope="a"} 42',
        'hindsight_llm_tokens_input_tokens_total{scope="a"} 2086.0',
        'hindsight_llm_tokens_input_tokens_total{scope="a"} 2.5e-3',
        'hindsight_llm_tokens_input_tokens_total{scope="a"} .5',
        'hindsight_llm_tokens_input_tokens_total{scope="a"} 1e3',
        'hindsight_llm_tokens_input_tokens_total{scope="a"} +Inf',
        'hindsight_llm_tokens_input_tokens_total{scope="a"} NaN',
        'other_metric_total{scope="a"} 999',
      ].join('\n'),
    )
    assert.equal(p.totalInput, 42 + 2086 + 0.0025 + 0.5 + 1000)
    assert.equal(p.inputByScope['a'], 42 + 2086 + 0.0025 + 0.5 + 1000)
  })

  test('scope baru yang belum dikenal ikut dihitung sebagai pilot (default-include)', () => {
    const p = parseHindsightMetricsText(
      'hindsight_llm_tokens_input_tokens_total{scope="scope_baru"} 5',
    )
    assert.equal(p.pilotInput, 5)
  })
})

describe('resolveHindsightDayBaseline', () => {
  test('v2 tanggal cocok -> mode pilot dengan angka benar', () => {
    const r = resolveHindsightDayBaseline(
      { date: '2026-12-11', pilotInputBaseline: 1000000, totalInputBaseline: 2000000, source: 'midnight-snapshot' },
      '2026-12-11',
      1100000,
      2100000,
    )
    assert.deepEqual(r, { mode: 'pilot', pilotToday: 100000, totalToday: 100000, reset: false })
  })

  test('legacy tanggal cocok -> mode total-legacy, pilotToday null', () => {
    const r = resolveHindsightDayBaseline(
      { date: '2026-12-11', inputTokensBaseline: 2000000 },
      '2026-12-11',
      1100000,
      2100000,
    )
    assert.deepEqual(r, { mode: 'total-legacy', pilotToday: null, totalToday: 100000, reset: false })
  })

  test('tanggal beda / file kosong / null -> mode none (fail-closed)', () => {
    assert.equal(
      resolveHindsightDayBaseline(
        { date: '2026-12-10', pilotInputBaseline: 1, totalInputBaseline: 2 },
        '2026-12-11',
        10,
        20,
      ).mode,
      'none',
    )
    assert.equal(resolveHindsightDayBaseline(null, '2026-12-11', 10, 20).mode, 'none')
    assert.equal(
      resolveHindsightDayBaseline({ date: '2026-12-11' }, '2026-12-11', 10, 20).mode,
      'none',
    )
  })

  test('v2 tidak valid (pilot > total) -> none, bukan pilot', () => {
    const r = resolveHindsightDayBaseline(
      { date: '2026-12-11', pilotInputBaseline: 3000000, totalInputBaseline: 2000000 },
      '2026-12-11',
      3100000,
      2100000,
    )
    assert.equal(r.mode, 'none')
  })

  test('counter reset (now < baseline) -> hari ini 0 + flag reset', () => {
    const r = resolveHindsightDayBaseline(
      { date: '2026-12-11', pilotInputBaseline: 1000000, totalInputBaseline: 2000000 },
      '2026-12-11',
      500,
      800,
    )
    assert.deepEqual(r, { mode: 'pilot', pilotToday: 0, totalToday: 0, reset: true })
  })

  test('legacy dengan baseline > now -> 0 + flag reset', () => {
    const r = resolveHindsightDayBaseline(
      { date: '2026-12-11', inputTokensBaseline: 2000000 },
      '2026-12-11',
      500,
      800,
    )
    assert.deepEqual(r, { mode: 'total-legacy', pilotToday: null, totalToday: 0, reset: true })
  })
})
