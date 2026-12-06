# Releasing GlattTube on Windows

## Opening the public repository

1. Review the [MIT License](../LICENSE) and check the [third-party inventory](../THIRD_PARTY_NOTICES.md), [NSIS installer sources](NSIS_NOTICES.md) and the matching FFmpeg runtime and source pins.
2. Push the reviewed source snapshot to the existing private `Jayyy-PG/GlattTube` repository, ID `1484512246`. The owner's original local history remains separate. Workflows skip private repositories. Leave the old public download repository in place.
3. When approved, switch the new repository to public and check its name and numeric ID. Protect the main branch, set up the `windows-release` environment, enable MFA and private vulnerability reporting. Review access to the signing secret, review the product screenshots and public links.
4. Preserve `Jayyy-PG/glatttube-releases` and its existing assets. The old feed returned `v3.7.0` with an installer and update metadata on 4 December 2026. Existing clients that use it stay on it. Add a link to the new project and the manual migration once approved. [Legacy releases](https://github.com/Jayyy-PG/glatttube-releases/releases)
5. Configure the repository to use standard GitHub-hosted runners and keep paid spending disabled. CI and distribution use GitHub only. The workflow keeps the installer handoff for one day, caps it at 240 MiB, and retrieves the potentially larger FFmpeg source archive directly from GitHub Releases for the draft. Check the account's shared artifact storage allowance before dispatch. [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Preparing a release

1. Update `package.json`, both root versions in `package-lock.json`, the Windows build version, `CHANGELOG.md` and `docs/RELEASE_1_0_NOTES.md`. Keep the Windows app ID, NSIS GUID, install path and SQLite migrations.
2. Publish the matching FFmpeg runtime ZIP and `ffmpeg-corresponding-source.tar.xz` in the same GitHub repository under the prerelease tag pinned in [ffmpeg-runtime.json](../resources/ffmpeg-runtime.json). The prerelease stays out of the stable update feed. The build verifies the runtime ZIP and both executables. The release workflow verifies the matching source archive and attaches it to the installer release.
3. For the first release, use the locally prepared key and steps in [GitHub setup](GITHUB_SETUP.de.md). For a new key after a planned rotation, generate it outside the repository using `openssl genpkey -algorithm ED25519 -out gt-update-private.pem`. Export the public part using `openssl pkey -in gt-update-private.pem -pubout -out gt-update-public.pem`. Keep an encrypted offline copy of the private key. Set the GitHub variable `GLATTTUBE_UPDATE_PUBLIC_KEY` to the Base64-encoded public PEM and the protected secret `GLATTTUBE_UPDATE_SIGNING_KEY` to the Base64-encoded private PEM. Base64 is encoding. Keep private key material out of source, logs and packages.
4. Run Windows CI for the reviewed commit. Dispatch **Prepare Windows release draft** on public `main` with the exact stable version. It checks the source inputs, builds and inspects the final NSIS installer, signs the update manifest with Ed25519 and checks the signed manifest against the same installer bytes. A separate job checks the artifact hashes and uploads a draft with both source archives. Publishing the draft requires explicit approval.
5. Review the binaries, accompanying sources, notices, checksums and [signing policy](../CODE_SIGNING.md). In an isolated Windows VM, test the manual bootstrap, an authorised **N → N+1** update and restart, followed by an invalid or missing signature case. Check the Windows policies relevant to unsigned installers. Publish only after approval. Preserve the released assets and their signatures. For replacement bytes, use a new release version.

If an installed build has no trusted key or expects the earlier Windows certificate policy, bootstrap it with the first approved installer manually. For routine key rotation, use an explicitly reviewed transition that existing clients can authenticate and that installs the next trusted key. The single-key workflow requires adaptation for that transition. If a key is lost or compromised, stop the channel and use a separately verified manual installer with a new public key.

Use the [Windows acceptance checklist](WINDOWS_ACCEPTANCE.md) for the offline Sandbox checks and save the report before approving the release draft.

## Manual 4.0.1 to 1.0.0 transition

Verify the installer, finish file operations and close GlattTube. Run the installer manually into the existing installation directory. App ID `com.glatttube.app`, NSIS identity and `%APPDATA%\glatttube` are retained. After launch, confirm the version and check existing profiles, categories, favourites and playlists. Verify this sequence first with disposable media and data in an isolated VM. The stable updater rejects downgrades.
