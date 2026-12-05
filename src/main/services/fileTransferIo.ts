import { dispatchTransfer } from './transferDispatch'
import type { FileHandle } from 'fs/promises'
import { join } from 'path'

export interface FileIdentity {
  path: string
  ino: bigint
  dev: bigint
}

/** Write through the exclusively created handle, never reopen/truncate a path. */
export async function copyBytes(source: FileHandle, target: FileHandle): Promise<void> {
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  let position = 0
  for (;;) {
    const { bytesRead } = await source.read(buffer, 0, buffer.length, position)
    if (!bytesRead) break
    let written = 0
    while (written < bytesRead) {
      const result = await target.write(buffer, written, bytesRead - written, position + written)
      if (!result.bytesWritten) throw new Error('EIO: zero-length write')
      written += result.bytesWritten
    }
    position += bytesRead
  }
  await target.sync()
}

// Node does not expose a conditional unlink or Windows share-delete control.
// Keep a non-share-delete handle from identity verification through the native
// operation. No user paths are interpolated into code: requests use JSON stdin.
// References and deployment limitations are recorded in docs/m12-acceptance.md.
const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class OwnedFileOps {
  public static bool PublicationAttempted = false;
  [StructLayout(LayoutKind.Sequential)]
  public struct Info {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CreateHardLinkW(string target, string source, IntPtr security);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, ref uint data, uint size);
  static Exception Error() { return new Win32Exception(Marshal.GetLastWin32Error()); }
  static int ReadFull(System.IO.FileStream stream, byte[] buffer, int length) {
    int count = 0;
    while (count < length) {
      int n = stream.Read(buffer, count, length - count);
      if (n == 0) break;
      count += n;
    }
    return count;
  }
  static void VerifyContent(SafeFileHandle source, SafeFileHandle destination) {
    // Non-owning wrappers: disposing streams must not release the locks before
    // SetFileInformationByHandle performs the destructive step.
    using (var a = new System.IO.FileStream(new SafeFileHandle(source.DangerousGetHandle(), false), System.IO.FileAccess.Read))
    using (var b = new System.IO.FileStream(new SafeFileHandle(destination.DangerousGetHandle(), false), System.IO.FileAccess.Read)) {
      if (a.Length != b.Length) throw new Exception("source/destination content differs");
      long left = a.Length;
      byte[] x = new byte[1048576], y = new byte[1048576];
      while (left > 0) {
        int want = (int)Math.Min(left, x.Length);
        if (ReadFull(a, x, want) != want || ReadFull(b, y, want) != want)
          throw new Exception("incomplete content verification");
        for (int i = 0; i < want; i++) if (x[i] != y[i]) throw new Exception("source/destination content differs");
        left -= want;
      }
    }
  }
  public static string Run(string action, string path, string target, ulong inode, uint volume, ulong targetInode, uint targetVolume) {
    // GENERIC_READ (+ DELETE for disposal); share READ/WRITE but never DELETE: namespace replacement cannot race
    // verification/publication/deletion. Destructive removal also denies WRITE.
    // CreateFile denies an existing writable mapping too (FILE_SHARE_WRITE contract).
    // READ_ATTRIBUTES alone does NOT enforce the required sharing lock.
    uint access = 0x80000000u | (action == "remove" ? 0x10000u : 0u);
    bool destructive = action == "remove" && !String.IsNullOrEmpty(target);
    // A destructive removal refuses both EXISTING and NEW writers. Cleanup of
    // an unpublished temporary name may coexist with our own writable handle.
    using (var h = CreateFileW(path, access, destructive ? 1u : 3u, IntPtr.Zero, 3u, 0x00200000u, IntPtr.Zero)) {
      if (h.IsInvalid) {
        int e = Marshal.GetLastWin32Error();
        if (e == 2 || e == 3) return "missing";
        throw new Win32Exception(e);
      }
      Info info;
      if (!GetFileInformationByHandle(h, out info)) throw Error();
      ulong id = ((ulong)info.IndexHigh << 32) | info.IndexLow;
      if (inode == 0 || id == 0 || id != inode || info.Volume != volume || (info.Attributes & 0x410u) != 0)
        return "replaced"; // reject directories and reparse points too
      if (action == "inspect") return "owned";
      if (action == "link") {
        PublicationAttempted = true;
        Console.WriteLine("GT:link-attempt"); // receipt precedes the irreversible namespace operation
        if (!CreateHardLinkW(target, path, IntPtr.Zero)) {
          int e = Marshal.GetLastWin32Error();
          if (e == 80 || e == 183) return "exists";
          throw new Win32Exception(e);
        }
        return "linked";
      }
      if (action != "remove") throw new Exception("unsupported operation");
      // Before removing a move's source, pin the published destination too.
      // For rename (two links to one inode), h already denies delete sharing.
      SafeFileHandle witness = null;
      try {
        if (!String.IsNullOrEmpty(target)) {
          uint share = targetInode == inode && targetVolume == volume ? 5u : 1u;
          witness = CreateFileW(target, 0x80000000u, share, IntPtr.Zero, 3u, 0x00200000u, IntPtr.Zero);
          if (witness.IsInvalid) throw Error();
          Info other;
          if (!GetFileInformationByHandle(witness, out other)) throw Error();
          ulong otherId = ((ulong)other.IndexHigh << 32) | other.IndexLow;
          if (otherId != targetInode || other.Volume != targetVolume || (other.Attributes & 0x410u) != 0)
            throw new Exception("published destination changed");
          VerifyContent(h, witness);
        }
        // POSIX unlink on this handle's close, even while the caller retains its
        // identity handle. Never release the destination lock before unlink.
        // Unsupported filesystems fail closed; no delayed-delete fallback.
        uint delete = destructive ? 3u : 1u; // DELETE | POSIX_SEMANTICS only for destructive removal
        if (!SetFileInformationByHandle(h, destructive ? 21 : 4, ref delete, destructive ? 4u : 1u)) throw Error();
        h.Dispose();
        return "removed";
      } finally { if (witness != null) witness.Dispose(); }
    }
  }
}
'@
try {
  $self = [System.Diagnostics.Process]::GetCurrentProcess()
  [Console]::WriteLine('GT:ready:' + $self.Id + ':' + $self.StartTime.ToUniversalTime().ToFileTimeUtc())
  [Console]::Out.Flush()
  $line = [Console]::ReadLine()
  if ([String]::IsNullOrWhiteSpace($line)) { throw 'No filesystem command authorized' }
  $r = $line | ConvertFrom-Json
  $result = [OwnedFileOps]::Run($r.action, $r.path, $r.target, [UInt64]::Parse($r.ino), [UInt32]::Parse($r.dev), [UInt64]::Parse($r.targetIno), [UInt32]::Parse($r.targetDev))
  [Console]::WriteLine($result)
} catch {
  if ($r.action -eq 'link' -and -not [OwnedFileOps]::PublicationAttempted) { [Console]::WriteLine('GT:not-published') }
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`

async function nativeOperation(action: 'link' | 'remove' | 'inspect', file: FileIdentity, target = '', witness?: FileIdentity): Promise<string> {
  if (process.platform !== 'win32') throw new Error('Sichere Dateioperation auf dieser Plattform nicht verfügbar')
  if (file.ino === 0n) throw new Error('Dateiidentität nicht verfügbar')
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout, stderr, error, uncertain } = await dispatchTransfer({ executable: powershell, gated: true,
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    timeout: 15000, maxBuffer: 65536,
    input: JSON.stringify({ action, path: file.path, target, ino: String(file.ino), dev: String(file.dev),
      targetIno: String(witness?.ino ?? 0n), targetDev: String(witness?.dev ?? 0n) }) + '\n'
  })
  if (error) throw Object.assign(new Error(stderr.trim() || error), {
    helperUncertain: uncertain,
    publicationAttempted: stdout.split(/\r?\n/).includes('GT:link-attempt') ? true :
      stdout.split(/\r?\n/).includes('GT:not-published') ? false : undefined
  })
  return stdout.trim().split(/\r?\n/).at(-1) ?? ''
}

/** Exclusive publication; unsupported filesystems fail closed. No rename fallback. */
export async function linkOwned(file: FileIdentity, target: string): Promise<void> {
  let result: string
  try {
    result = await nativeOperation('link', file, target)
    if (!['linked', 'exists', 'missing', 'replaced'].includes(result)) throw new Error('Publication acknowledgement missing')
  } catch (error) {
    if ((error as { helperUncertain?: boolean }).helperUncertain) {
      throw new PublicationUncertainError(target, 'uncertain', (error as Error).message)
    }
    // Process failure is not proof that publication did not happen. Reconcile
    // against the still-held original identity; never remove a target here.
    let confirmed = false
    let missing = false
    try {
      const state = await nativeOperation('inspect', { ...file, path: target })
      confirmed = state === 'owned'
      missing = state === 'missing'
    } catch { /* inability to inspect is uncertainty, never proof of no publication */ }
    const attempted = (error as { publicationAttempted?: boolean }).publicationAttempted
    if (confirmed || attempted !== false || !missing) {
      throw new PublicationUncertainError(target, confirmed ? 'confirmed' : 'uncertain', (error as Error).message)
    }
    throw error // helper definitely stopped before its attempt receipt, and target is absent
  }
  if (result === 'linked') return
  if (result === 'exists') throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
  throw new Error(`Quelldatei nicht mehr eindeutig zugeordnet: ${result}`)
}

export class PublicationUncertainError extends Error {
  constructor(readonly destination: string, readonly publication: 'confirmed' | 'uncertain', detail: string) {
    super(`Veröffentlichung ${publication === 'confirmed' ? 'bestätigt, Rückmeldung fehlgeschlagen' : 'ungewiss'}: ${destination} (${detail})`)
  }
}

/** Delete by the SAME pinned handle used to verify ownership. Never path-unlink. */
export async function removeOwnedFile(file: FileIdentity, published?: FileIdentity): Promise<'removed' | 'missing' | 'replaced'> {
  const result = await nativeOperation('remove', file, published?.path, published)
  if (result === 'removed' || result === 'missing' || result === 'replaced') return result
  throw new Error(`Unbekanntes Ergebnis der Dateibereinigung: ${result}`)
}
