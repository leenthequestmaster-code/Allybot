import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadConfig, publicConfig } from '../dist/config.js'

const testSecrets = {
  SUGGEST_SECRET: 'test-suggestion-secret-key',
  MENFESS_SECRET: 'test-menfess-secret-key',
}

test('Codebase export configuration is disabled and bounded by default', () => {
  const config = loadConfig({ NODE_ENV: 'test', ...testSecrets })
  assert.equal(config.CODEBASE_EXPORT_ENABLED, false)
  assert.equal(config.CODEBASE_EXPORT_PATH, './Codebase/allybot-codebase-latest.zip')
  assert.equal(config.CODEBASE_EXPORT_MAX_BYTES, 3 * 1024 * 1024)
  const exposed = publicConfig(config)
  assert.equal(exposed.codebaseExportEnabled, false)
  assert.equal(exposed.codebaseExportMaxBytes, 3 * 1024 * 1024)
  assert.equal('codebaseExportPath' in exposed, false)
})

test('Codebase export configuration rejects unsafe paths and oversized limits', () => {
  assert.throws(() => loadConfig({ CODEBASE_EXPORT_PATH: '/tmp/export.zip' }), /inside the application directory/)
  assert.throws(() => loadConfig({ CODEBASE_EXPORT_PATH: '../export.zip' }), /inside the application directory/)
  assert.throws(() => loadConfig({ CODEBASE_EXPORT_PATH: 'C:\\export.zip' }), /inside the application directory/)
  assert.throws(() => loadConfig({ CODEBASE_EXPORT_MAX_BYTES: String(4 * 1024 * 1024 + 1) }), /must be between/)
})


test('Legacy Character Guide and Group Context tuning values keep bounded safe defaults', () => {
  const config = loadConfig({ NODE_ENV: 'test', ...testSecrets })
  assert.equal(config.CHARACTER_GUIDE_SESSION_TTL_SECONDS, 1800)
  assert.equal(config.GROUP_CONTEXT_OOC_COOLDOWN_MS, 30000)
  assert.equal(config.GROUP_CONTEXT_OOC_WINDOW_MS, 600000)
  assert.equal(config.GROUP_CONTEXT_OOC_MAX_PER_WINDOW, 3)
  const exposed = publicConfig(config)
  assert.equal('SUPABASE_SERVICE_ROLE_KEY' in exposed, false)
})

test('Legacy Character/Group Context tuning values keep valid bounds', () => {
  assert.throws(() => loadConfig({ CHARACTER_GUIDE_SESSION_TTL_SECONDS: '299' }), /must be between/)
  assert.throws(() => loadConfig({ GROUP_CONTEXT_OOC_MAX_PER_WINDOW: '21' }), /must be between/)
})

test('Retired feature flags are not part of config and stale env values are ignored', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    ...testSecrets,
    ECONOMY_ENABLED: 'true',
    CHARACTER_GUIDE_ENABLED: 'true',
    GROUP_CONTEXT_ENABLED: 'true',
    WEB_COMPANION_ENABLED: 'true',
  })
  for (const flag of ['ECONOMY_ENABLED', 'CHARACTER_GUIDE_ENABLED', 'GROUP_CONTEXT_ENABLED', 'WEB_COMPANION_ENABLED']) {
    assert.equal(flag in config, false)
  }
  const exposed = publicConfig(config)
  for (const field of ['characterGuideEnabled', 'groupContextEnabled', 'webCompanionEnabled']) {
    assert.equal(field in exposed, false)
  }
})

test('Suggestion and menfess secrets are required when their features are enabled', () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'test' }),
    /SUGGEST_SECRET is required when SUGGEST_ENABLED=true/,
  )
  assert.throws(
    () => loadConfig({ NODE_ENV: 'test', SUGGEST_SECRET: 'test-suggestion-secret-key' }),
    /MENFESS_SECRET is required when MENFESS_ENABLED=true/,
  )
  assert.throws(
    () =>
      loadConfig({
        NODE_ENV: 'test',
        SUGGEST_SECRET: 'short',
        MENFESS_SECRET: 'test-menfess-secret-key',
      }),
    /Invalid Allybot configuration/,
  )
  const disabled = loadConfig({
    NODE_ENV: 'test',
    SUGGEST_ENABLED: 'false',
    MENFESS_ENABLED: 'false',
  })
  assert.equal(disabled.SUGGEST_SECRET, undefined)
  assert.equal(disabled.MENFESS_SECRET, undefined)
  const configured = loadConfig({ NODE_ENV: 'test', ...testSecrets })
  assert.equal(configured.SUGGEST_SECRET, 'test-suggestion-secret-key')
  assert.equal(configured.MENFESS_SECRET, 'test-menfess-secret-key')
})
