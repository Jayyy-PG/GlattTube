# Windows release acceptance

Run this checklist in a fresh Windows Sandbox on Windows 11 x64 before approving the GlattTube 1.0.0 release. It uses only a demo video and profiles and libraries created in the guest.

## Run the local acceptance bundle

1. Open the prepared **GlattTube 1.0.0 Windows Acceptance.wsb** file once. The logon script copies and verifies the installers, demo media and harness on the guest drive. The network, clipboard, camera, microphone and printer redirection are disabled. The host exposes only a read-only staging folder and a writable reports folder.
2. Leave the Sandbox open until the console prints the final JSON summary. Approve Windows elevation prompts inside the guest if Windows asks for consent. The harness records whether its original token can write to the all-users installation directory. If Windows starts the harness with an administrator token, the evidence for the transition to an elevated token remains pending.
3. Read the newest JSONL file in the bundle's **Reports** folder. Each check records its own outcome and any error, and the record with event **summary** states the overall result. A missing summary, **PENDING** or **NOT_RUN** means the acceptance is incomplete. A bootstrap error is written to **Reports** as a text file. To rerun, close the Sandbox and open the same WSB file in a fresh session.

## Evidence to review

| Case | Expected result |
| --- | --- |
| Fresh 1.0.0 installation | The app starts with the normal app identity and default guest data location. It can import the demo video and save a category, favourite, playlist and archive profile. |
| Uninstallation | The executable, app payload and uninstall registration are removed. The guest database, configuration and demo video are retained. |
| Manual 4.0.1 → 1.0.0 transition | Setup reuses the registered install directory. The new payload starts and the guest media ID, favourite, category, playlist and archive profile survive. |
| Signed 1.0.0 → 1.0.1 update | The real updater rejects an invalid signature and an altered installer. It installs the valid package, restarts GlattTube and retains the guest metadata. |
| Rights elevation | The all-users installation is registered under HKLM. A non-elevated token cannot write in the install directory. The real update can replace the files there, and the installed elevation helper can launch a guest-only probe with an administrator token. |

The fresh-install and 4.0.1 transition cases use the checked local installer packages. The updater cases use two distinct packages built for Windows Sandbox. They embed an independent Ed25519 test public key and serve the manifest and installer on loopback. They exercise manifest verification, installer integrity, installation and restart. GitHub HTTPS delivery, GitHub Actions signing, and Windows reputation prompts for the eventual public download require separate verification against the release artifacts. See the [signing policy](../CODE_SIGNING.md).

Keep the disposable installers, premade update signatures, reports and host-specific WSB file with the local release evidence. Check both corresponding-source archives against the final package and checksum ledger before approving the draft. [FFmpeg source](FFMPEG_SOURCE.md) · [NSIS sources and notices](NSIS_NOTICES.md) · [Release procedure](RELEASING.md)
