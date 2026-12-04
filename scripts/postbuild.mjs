import { mkdirSync, copyFileSync, cpSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

mkdirSync(resolve(root, 'dist', 'assets'), { recursive: true })
mkdirSync(resolve(root, 'dist', 'web'), { recursive: true })

const assetsSrc = resolve(root, 'assets')
const assetsDst = resolve(root, 'dist', 'assets')
if (existsSync(assetsSrc)) {
  cpSync(assetsSrc, assetsDst, { recursive: true })
}

const htmlSrc = resolve(root, 'src', 'web', 'index.html')
const htmlDst = resolve(root, 'dist', 'web', 'index.html')
if (existsSync(htmlSrc)) {
  copyFileSync(htmlSrc, htmlDst)
}

// Direktori staff publik (JSON, tanpa JID) — disalin dari src/data
// supaya staff-directory-service bisa memuatnya dari dist/data saat
// runtime maupun test (tsc tidak menyalin file JSON).
const staffDataSrc = resolve(root, 'src', 'data')
const staffDataDst = resolve(root, 'dist', 'data')
if (existsSync(staffDataSrc)) {
  mkdirSync(staffDataDst, { recursive: true })
  cpSync(staffDataSrc, staffDataDst, { recursive: true })
}
