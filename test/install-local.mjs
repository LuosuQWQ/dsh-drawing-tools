// Unit tests for installing an already-downloaded file (the aria2 hand-off):
// hashing, normalized naming, collision handling, SHA guard and in-place adopt.
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { hashFile, installLocalFile, installDir, sanitizeFileName, writeProvenance, readProvenance } from '../lib/install.js'

let failed = 0
const check = (name, ok, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` — ${detail}`}`)
  if (!ok) failed += 1
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-install-'))
const models = path.join(tmp, 'models')
const loras = path.join(models, 'loras')
const incoming = path.join(loras, '.incoming')
mkdirSync(incoming, { recursive: true })

const payload = crypto.randomBytes(64 * 1024 + 5)
const sha = crypto.createHash('sha256').update(payload).digest('hex')
const source = path.join(incoming, 'My Model.safetensors')
writeFileSync(source, payload)

const hashed = await hashFile(source)
check('hashFile returns the sha256 and byte count', hashed.sha256 === sha && hashed.bytes === payload.length)

const name = sanitizeFileName('My Model.safetensors', 'lora')
const installed = await installLocalFile(source, { directory: loras, fileName: name })
check('installed into the kind folder under its normalized name', installed.path === path.join(loras, name))
check('payload survived the move', readFileSync(installed.path).equals(payload))
check('source file was moved, not copied', !existsSync(source))

// 同名再装：走 freePath，不覆盖已有文件
const source2 = path.join(incoming, 'My Model.safetensors')
writeFileSync(source2, crypto.randomBytes(1024))
const second = await installLocalFile(source2, { directory: loras, fileName: name })
check('a same-named install becomes name-2 instead of overwriting', path.basename(second.path) === 'My Model-2.safetensors')

// SHA 不匹配：报错且不动源文件
const badSource = path.join(tmp, 'bad.safetensors')
writeFileSync(badSource, payload)
let guardError = null
try {
  await installLocalFile(badSource, { directory: loras, fileName: 'bad.safetensors', expectedSha256: 'deadbeef' })
} catch (error) {
  guardError = error
}
check('a wrong expected sha256 is refused', guardError !== null && /SHA256/.test(guardError.message))
check('the refused file is left in place', existsSync(badSource))

// 源文件已经在目标目录：不移动、不改名，但仍然可以补写来源记录
const inPlace = await installLocalFile(installed.path, { directory: loras, fileName: name })
check('an in-place adopt keeps the same path', path.resolve(inPlace.path) === path.resolve(installed.path))

const record = await writeProvenance(loras, name, { source: 'local-file', kind: 'lora', sha256: inPlace.sha256 })
check('provenance sidecar is written', record !== null && existsSync(record))
const records = await readProvenance(loras)
check('provenance reads back keyed by file name', records.get(name)?.sha256 === inPlace.sha256)

check('installDir falls back to modelsRoot/<folder>', installDir('lora', { discovered: null, modelsRoot: models }) === loras)

rmSync(tmp, { recursive: true, force: true })

if (failed > 0) {
  console.error(`\n${failed} install check(s) failed`)
  process.exit(1)
}
console.log('\nALL INSTALL-LOCAL CHECKS PASSED')
