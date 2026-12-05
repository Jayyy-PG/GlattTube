const assert = require('node:assert/strict')
const { readFileSync, writeFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { basename, join } = require('node:path')
const asar = require('@electron/asar')
const { serializeToYaml } = require('builder-util')
const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap')
const { readReleaseInputs, signReleaseFiles } = require('./release-inputs.cjs')

async function writeMetadata(artifacts, setup, version, releaseNotes, trust) {
  const filename = basename(setup)
  assert.equal(filename, `GlattTube-Setup-${version}.exe`)
  const { size, sha512 } = await buildBlockMap(setup, 'gzip', setup + '.blockmap')
  const info = { version, files: [{ url: filename, sha512, size }], path: filename, sha512, releaseNotes, releaseDate: new Date().toISOString() }
  writeFileSync(join(artifacts, 'latest.yml'), serializeToYaml(info, false, true))
  signReleaseFiles(artifacts, filename, version, trust)
}

// Invoked by ci-finalize.ps1 after the final NSIS archive and payload checks.
async function main() {
  const trust = readReleaseInputs()
  const artifacts = join(process.env.GT_NORMAL_WINDOWS_ROOT, 'artifacts')
  const manifest = JSON.parse(readFileSync(join(artifacts, 'BUILD-MANIFEST.json')))
  const checks = JSON.parse(readFileSync(join(artifacts, 'CHECKS.json')))
  assert.ok(checks.pass && checks.signed === false && checks.embeddedPayloadMatches && manifest.mode === 'release')
  assert.equal(manifest.commit, process.env.GITHUB_SHA)
  assert.equal(checks.commit, manifest.commit)
  const currentHash = createHash('sha256').update(readFileSync(manifest.setup)).digest('hex')
  assert.equal(currentHash, checks.sha256)
  const app = JSON.parse(asar.extractFile(join(artifacts, 'win-unpacked/resources/app.asar'), 'package.json'))
  assert.deepEqual(app.glatttubeUpdate, trust)
  await writeMetadata(artifacts, manifest.setup, app.version, readFileSync('docs/RELEASE_1_0_NOTES.md', 'utf8'), trust)
}
if (require.main === module) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
module.exports = { writeMetadata }
