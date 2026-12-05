param([switch]$Register, [long]$ExpectedRepositoryId = 1484512246)

$ErrorActionPreference = 'Stop'
$repo = 'Jayyy-PG/GlattTube'
$store = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'GlattTubeReleaseSigning'
$publicPath = Join-Path $store 'github-public-key.b64.txt'
$public = (Get-Content -Raw -LiteralPath $publicPath).Trim()
$fingerprint = (Get-Content -Raw -LiteralPath (Join-Path $store 'public-key-fingerprint.sha256')).Trim()
if ($Register -and $ExpectedRepositoryId -ne 1484512246) { throw 'Unexpected repository ID.' }

Add-Type -AssemblyName System.Security
$protected = [IO.File]::ReadAllBytes((Join-Path $store 'update-private-key.dpapi'))
$der = [Security.Cryptography.ProtectedData]::Unprotect(
  $protected, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser
)
try {
  $verify = @"
const {readFileSync}=require('node:fs')
const {createPrivateKey,createPublicKey,createHash,sign,verify}=require('node:crypto')
const stored=Buffer.from(readFileSync(process.argv[1],'ascii').trim(),'base64')
const publicKey=createPublicKey(stored)
const privateKey=createPrivateKey({key:Buffer.from(readFileSync(0,'ascii').trim(),'base64'),format:'der',type:'pkcs8'})
const challenge=Buffer.from('GlattTube update key')
if (publicKey.asymmetricKeyType!=='ed25519'||privateKey.asymmetricKeyType!=='ed25519'||!verify(null,challenge,publicKey,sign(null,challenge,privateKey))) process.exit(1)
process.stdout.write(createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex'))
"@
  $actual = [Convert]::ToBase64String($der) | node -e $verify $publicPath
  if ($LASTEXITCODE -ne 0 -or $actual -cne $fingerprint) { throw 'The local update key failed verification.' }
  "Public key SHA-256 fingerprint $fingerprint"
  if (!$Register) { return }

  $null = Get-Command gh -CommandType Application -ErrorAction Stop
  $details = gh api "repos/$repo" --jq '{id: .id, full_name: .full_name, private: .private}'
  if ($LASTEXITCODE -ne 0) { throw 'Could not read the GitHub repository.' }
  $repository = $details | ConvertFrom-Json
  if ($repository.private -ne $false -or $repository.full_name -cne $repo -or $repository.id -ne $ExpectedRepositoryId) {
    throw 'Repository does not match the expected public release origin.'
  }

  gh variable set GLATTTUBE_UPDATE_PUBLIC_KEY --repo $repo --env windows-release --body $public
  if ($LASTEXITCODE -ne 0) { throw 'Could not set the public key variable.' }

  $lines = [Convert]::ToBase64String($der, [Base64FormattingOptions]::InsertLineBreaks).Replace([string][char]13, '')
  $pem = ('-----BEGIN ' + 'PRIVATE KEY-----') + [char]10 + $lines + [char]10 + '-----END PRIVATE KEY-----' + [char]10
  [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($pem)) | gh secret set GLATTTUBE_UPDATE_SIGNING_KEY --repo $repo --env windows-release
  if ($LASTEXITCODE -ne 0) { throw 'Could not register the protected signing secret.' }
} finally {
  [Array]::Clear($der, 0, $der.Length)
  Remove-Variable pem,lines -ErrorAction SilentlyContinue
}
