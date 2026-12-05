import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { expect, it } from 'vitest'
import { parseSignedManifest, parseUpdateTrust } from './signedUpdates'
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
const digest = createHash('sha512').update('fixture').digest('base64')
const signed = (version = '1.0.1', url = `GlattTube-Setup-${version}.exe`) => {
  const raw = Buffer.from(`version: ${version}\nfiles:\n  - url: ${url}\n    sha512: ${digest}\n    size: 7\nreleaseNotes: '<script>x</script>'\n`)
  return { raw, signature: sign(null, raw, privateKey).toString('base64') }
}
it('authenticates exact bytes before parsing, with no freely chosen asset URLs', () => {
  const info = signed()
  expect(parseSignedManifest(info.raw, info.signature, publicPem)).toMatchObject({ version: '1.0.1', releaseNotes: '<script>x</script>' })
  expect(() => parseSignedManifest(Buffer.concat([info.raw, Buffer.from('\n')]), info.signature, publicPem)).toThrow('Signatur')
  expect(() => parseSignedManifest(info.raw, Buffer.alloc(64).toString('base64'), publicPem)).toThrow('Signatur')
  for (const fixture of [signed('1.0.1-beta.1'), signed('1.0.1', 'https://example.invalid/GlattTube.exe')]) {
    expect(() => parseSignedManifest(fixture.raw, fixture.signature, publicPem)).toThrow('stabilen Windows-Kanal')
  }
})
it('requires the canonical GitHub channel, explicit Ed25519 mode and an embedded Ed25519 key', () => {
  const trust = { repository: 'Jayyy-PG/GlattTube', scheme: 'ed25519-v1', publicKey: publicPem }
  expect(parseUpdateTrust(trust)).toEqual(trust)
  for (const repository of ['Jayyy-PG/glatttube', 'Jayyy-PG/glatttube-releases', 'other/GlattTube']) {
    expect(parseUpdateTrust({ ...trust, repository })).toBeNull()
  }
  expect(parseUpdateTrust({ repository: trust.repository, publicKey: publicPem, publisher: 'CN=Legacy' })).toBeNull()
  expect(parseUpdateTrust({ ...trust, scheme: 'unknown' })).toBeNull()
  expect(parseUpdateTrust({ ...trust, publicKey: undefined })).toBeNull()
  expect(parseUpdateTrust({ ...trust, publicKey: 'invalid' })).toBeNull()
})
it('rejects a validly formed manifest signature from another Ed25519 key', () => {
  const { raw } = signed()
  const foreign = generateKeyPairSync('ed25519').privateKey
  expect(() => parseSignedManifest(raw, sign(null, raw, foreign).toString('base64'), publicPem)).toThrow('Signatur')
})
