const assert = require('node:assert/strict')
const { createHash, generateKeyPairSync, verify } = require('node:crypto')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { load } = require('js-yaml')
const { readReleaseInputs, requireReleaseOrigin } = require('./release-inputs.cjs')
const { writeMetadata } = require('./final-update-metadata.cjs')

test('release origin requires the configured public repository ID and main dispatch', () => {
  const original = process.env
  process.env = {
    ...original,
    GITHUB_ACTIONS: 'true',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'Jayyy-PG/GlattTube',
    GITHUB_REPOSITORY_ID: '1484512246'
  }
  try {
    requireReleaseOrigin()
    const { publicKey } = generateKeyPairSync('ed25519')
    const pem = publicKey.export({ type: 'spki', format: 'pem' })
    process.env.GT_RELEASE_MANIFEST_PUBLIC_KEY = Buffer.from(pem).toString('base64')
    assert.deepEqual(readReleaseInputs(), { repository: 'Jayyy-PG/GlattTube', scheme: 'ed25519-v1', publicKey: pem })
    process.env.GITHUB_REPOSITORY_ID = '124'
    assert.throws(requireReleaseOrigin)
    process.env.GITHUB_REPOSITORY_ID = '1484512246'
    process.env.GITHUB_REPOSITORY = 'Jayyy-PG/glatttube-releases'
    assert.throws(requireReleaseOrigin)
  } finally {
    process.env = original
  }
})

test('final package metadata uses the final bytes and signs the exact resulting manifest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'glatttube-release-metadata-'))
  const setup = join(root, 'GlattTube-Setup-1.0.1.exe')
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const previous = process.env.GT_RELEASE_MANIFEST_KEY
  try {
    process.env.GT_RELEASE_MANIFEST_KEY = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64')
    const finalBytes = Buffer.alloc(48_000, 0x47)
    writeFileSync(setup, finalBytes)
    await writeMetadata(root, setup, '1.0.1', 'Release notes', { publicKey: publicKey.export({ type: 'spki', format: 'pem' }) })
    const manifest = readFileSync(join(root, 'latest.yml'))
    const signature = readFileSync(join(root, 'latest.yml.sig'), 'ascii').trim()
    assert.ok(verify(null, manifest, publicKey, Buffer.from(signature, 'base64')))
    const [file] = load(manifest.toString()).files
    assert.equal(file.sha512, createHash('sha512').update(finalBytes).digest('base64'))
    assert.equal(file.size, finalBytes.length)
    assert.ok(readFileSync(setup + '.blockmap').length > 0)
    const foreign = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' })
    await assert.rejects(writeMetadata(root, setup, '1.0.1', 'Wrong key', { publicKey: foreign }), /signing key mismatch/)
  } finally {
    if (previous === undefined) delete process.env.GT_RELEASE_MANIFEST_KEY
    else process.env.GT_RELEASE_MANIFEST_KEY = previous
    rmSync(root, { recursive: true, force: true })
  }
})
