# Update signing policy

GlattTube uses GitHub Actions to build Windows NSIS installers and GitHub Releases to distribute them. GlattTube signs the update manifest with Ed25519. The Windows installer itself has no Authenticode signature.

## How the app verifies an update

A release build embeds the trusted Ed25519 public key and canonical GitHub repository in its protected ASAR. The application checks the exact bytes of `latest.yml` against `latest.yml.sig` before interpreting the manifest. It only accepts the expected installer for a newer stable version. It verifies the entire download against the signed size and SHA-512, including when using the cache, and repeats the check for the installer path immediately before installation. Installation requires user approval and waits for the app's shutdown checks. The pinned electron-updater uses the builder configuration without a Windows publisher. GlattTube still checks the Ed25519 signature and package integrity even when the Windows publisher is absent.

The project never distributes the private key. Only the approved release job receives it to sign the final manifest. A compromised signing key or a locally compromised Windows account is outside this trust guarantee. See the [release procedure](docs/RELEASING.md) for key custody, rotation and recovery.

## Windows SmartScreen

Windows can display **Unknown publisher**, show a SmartScreen warning or block the installer under local or organisation policy. Ed25519 protects GlattTube's update channel. Windows does not use that signature for publisher verification or SmartScreen reputation. Each new unsigned file can have to build its own reputation. Keep Windows protections enabled and follow any organisation policy. [Microsoft SmartScreen documentation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)

## Manual download

Use the [official Releases page](https://github.com/Jayyy-PG/GlattTube/releases). Compare the complete SHA-256 with the value published for that installer. When establishing first-install trust, obtain the expected checksum or public key fingerprint independently from the maintainer. A checksum from the same download page detects corruption but does not establish an independent chain of trust for that first installation.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\GlattTube-Setup-1.0.0.exe'
```

Use the existing installation directory to migrate from an earlier build. See [Releasing](docs/RELEASING.md).
