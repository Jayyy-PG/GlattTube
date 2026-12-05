const assert = require('node:assert/strict')
const { readFileSync, writeFileSync } = require('node:fs')
const { createHash, createPrivateKey, createPublicKey, sign, verify } = require('node:crypto')
const { join } = require('node:path')
const yaml = require('js-yaml')

function privateKey() {
  try {
    const key = createPrivateKey(Buffer.from(process.env.GT_RELEASE_MANIFEST_KEY ?? '', 'base64'))
    if (key.asymmetricKeyType === 'ed25519') return key
  } catch { /* Do not print key material or crypto-parser diagnostics. */ }
  throw new Error('A valid Ed25519 release key is required.')
}

function requireReleaseOrigin() {
  assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_EVENT_NAME === 'workflow_dispatch')
  assert.equal(process.env.GITHUB_REF, 'refs/heads/main')
  assert.equal(process.env.GITHUB_REPOSITORY, 'Jayyy-PG/GlattTube')
  assert.equal(process.env.GITHUB_REPOSITORY_ID, '1484512246')
}

function readReleaseInputs() {
  requireReleaseOrigin()
  const repository = process.env.GITHUB_REPOSITORY
  const expected = createPublicKey(Buffer.from(process.env.GT_RELEASE_MANIFEST_PUBLIC_KEY ?? '', 'base64'))
  assert.equal(expected.asymmetricKeyType, 'ed25519')
  const publicKey = expected.export({ type: 'spki', format: 'pem' }).toString()
  return { repository, scheme: 'ed25519-v1', publicKey }
}

function signReleaseFiles(artifacts, filename, version, trust) {
  const key = privateKey()
  assert.ok(createPublicKey(trust.publicKey).equals(createPublicKey(key)), 'Release signing key mismatch.')
  const manifest = readFileSync(join(artifacts, 'latest.yml'))
  assert.ok(manifest.length > 0 && manifest.length <= 64 * 1024)
  const info = yaml.load(manifest.toString('utf8'))
  assert.equal(info.version, version)
  assert.equal(info.files.length, 1)
  assert.equal(info.files[0].url, filename)
  const installer = readFileSync(join(artifacts, filename))
  assert.equal(info.files[0].size, installer.length)
  assert.equal(info.files[0].sha512, createHash('sha512').update(installer).digest('base64'))
  const signature = sign(null, manifest, key)
  assert.ok(verify(null, manifest, trust.publicKey, signature))
  writeFileSync(join(artifacts, 'latest.yml.sig'), signature.toString('base64') + '\n', { flag: 'wx' })
}

module.exports = { readReleaseInputs, signReleaseFiles, requireReleaseOrigin }
