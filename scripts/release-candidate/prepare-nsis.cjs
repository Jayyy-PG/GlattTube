const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const pins = require('../../resources/licenses/nsis-inputs.json');
const { getPath7za } = require('app-builder-lib/out/toolsets/7zip');

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function run(program, args, options = {}) {
  return cp.execFileSync(program, args, {
    encoding: 'utf8', windowsHide: true, timeout: 180_000, maxBuffer: 8 * 1024 * 1024, ...options
  }).trim();
}

async function provision(input, destination, supplied) {
  const local = supplied && path.resolve(supplied);
  let content;
  if (local) {
    content = fs.readFileSync(local);
  } else {
    const response = await fetch(input.url, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error('NSIS download failed: ' + input.name + ' (' + response.status + ')');
    content = Buffer.from(await response.arrayBuffer());
  }
  assert.equal(crypto.createHash('sha256').update(content).digest('hex'), input.sha256, input.name);
  const file = path.join(destination, input.name);
  fs.writeFileSync(file, content, { flag: 'wx' });
  return file;
}

function buildShellPlugin(root, destination) {
  const source = path.join(__dirname, 'nsis-shell');
  const vswhere = path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const vcvars = run(vswhere, [
    '-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-find', 'VC/Auxiliary/Build/vcvars32.bat'
  ]);
  assert.ok(path.isAbsolute(vcvars) && fs.statSync(vcvars).isFile(), 'Visual Studio x86 C++ tools are required.');
  const buildDir = path.join(root, 'shell');
  fs.mkdirSync(buildDir);
  fs.copyFileSync(path.join(source, 'compile.cmd'), path.join(buildDir, 'compile.cmd'));
  run('cmd.exe', ['/d', '/c', 'compile.cmd'], {
    cwd: buildDir, env: { ...process.env, GT_NSIS_VCVARS: vcvars, GT_NSIS_SHELL: source }
  });
  const plugin = path.join(buildDir, 'WinShell.dll');
  run(path.join(buildDir, 'shell-test.exe'), [plugin, path.join(buildDir, 'fixture.lnk')]);
  fs.copyFileSync(plugin, destination, fs.constants.COPYFILE_EXCL);
  return { binarySha256: sha256(destination), sourceSha256: sha256(path.join(source, 'shell.cpp')) };
}

async function prepareToolset(tempParent) {
  assert.equal(process.platform, 'win32');
  const root = fs.mkdtempSync(path.join(tempParent, 'verified-nsis-'));
  const archive = await provision(pins.toolset, root, process.env.NSIS_TOOLSET_ARCHIVE);
  const include = ['windows', 'LICENSE', 'LICENSES', 'elevate.exe', 'VERSION.txt'].map(name => 'nsis-bundle/' + name);
  run('tar.exe', ['-xf', archive, '-C', root, ...include]);
  const distribution = path.join(root, 'nsis-bundle');
  const windows = path.join(distribution, 'windows');
  for (const [name, hash] of Object.entries(pins.binaries)) {
    assert.equal(sha256(path.join(distribution, name)), hash, name);
  }
  const pluginRoot = path.join(windows, 'Plugins');
  for (const architecture of fs.readdirSync(pluginRoot)) {
    const directory = path.join(pluginRoot, architecture);
    for (const file of fs.readdirSync(directory)) {
      if (/^(?:nsprocessw?|spiderbanner|winshell|inetc|embedhtml|nsisunz)\.dll$/i.test(file)) {
        fs.unlinkSync(path.join(directory, file));
      }
    }
  }
  const shell = buildShellPlugin(root, path.join(pluginRoot, 'x86-unicode', 'WinShell.dll'));

  // The pinned builder supports a native Bin/makensis.exe through this override.
  // Keep the verified compiler outside the installer-output directory.
  const bin = path.join(windows, 'Bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(windows, 'makensis.exe'), path.join(bin, 'makensis.exe'), fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(path.join(distribution, 'elevate.exe'), path.join(windows, 'elevate.exe'), fs.constants.COPYFILE_EXCL);
  const receipt = { version: '3.13', archiveSha256: pins.toolset.sha256, binaries: pins.binaries, shell };
  return {
    distribution, receipt,
    env: { ELECTRON_BUILDER_NSIS_DIR: windows, ELECTRON_BUILDER_NSIS_RESOURCES_DIR: distribution }
  };
}

function licenseFiles(toolset) {
  const root = toolset.distribution;
  const files = [
    'LICENSE', 'LICENSES/elevate/LICENSE.txt', 'LICENSES/elevate/readme.txt',
    'LICENSES/nsis7z/Contrib/nsis7z/DOC/License.txt',
    'LICENSES/StdUtils/LGPL.txt', 'LICENSES/StdUtils/LGPL_CLARIFICATION.txt', 'LICENSES/StdUtils/ReadMe.txt',
    'LICENSES/StdUtils/src/blake2/COPYING.txt', 'LICENSES/StdUtils/src/rhash/COPYING.txt',
    'LICENSES/UAC/License.txt'
  ];
  return Object.fromEntries(files.map(name => [name, fs.readFileSync(path.join(root, name), 'utf8')]));
}

async function writeInstallerSources(root, source, toolset) {
  const folder = path.join(root, 'installer-sources');
  fs.mkdirSync(folder);
  const downloads = path.join(root, 'installer-source-inputs');
  fs.mkdirSync(downloads);
  // The Windows system tar on some hosts cannot decode LZMA in 7z archives.
  // Use the same pinned 7-Zip toolset that electron-builder uses for NSIS.
  const sevenZip = await getPath7za();
  const extract7z = (file, destination, entries, exclude = []) => {
    run(sevenZip, ['x', '-bd', '-y', '-o' + destination, ...exclude, '--', file, ...entries]);
  };
  for (const input of pins.sources) {
    const local = process.env.NSIS_SOURCES_DIRECTORY && path.join(process.env.NSIS_SOURCES_DIRECTORY, input.name);
    const file = await provision(input, downloads, local);
    if (input.name === 'Nsis7z-19.00.7z') {
      const plugin = path.join(folder, 'Nsis7z-19.00');
      fs.mkdirSync(plugin);
      extract7z(file, plugin, ['Contrib/nsis7z'], ['-xr!*.vcxproj.user']);
    } else if (input.name === 'UAC.zip' || input.name === 'elevate-1.3.0-redist.7z') {
      const component = path.join(folder, input.name === 'UAC.zip' ? 'UAC-0.2.4c' : 'elevate-1.3.0');
      fs.mkdirSync(component);
      if (input.name === 'UAC.zip') {
        run('tar.exe', ['-xf', file, '-C', component, '--exclude=Plugins/*']);
      } else {
        extract7z(file, component, ['src']);
      }
    } else {
      fs.copyFileSync(file, path.join(folder, input.name));
    }
  }
  for (const [name, text] of Object.entries(licenseFiles(toolset))) {
    const file = path.join(folder, 'notices', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
  }
  extract7z(path.join(folder, '7z1900-src.7z'), folder, ['DOC/License.txt', 'DOC/copying.txt', 'DOC/unRarLicense.txt']);
  fs.cpSync(path.join(source, 'scripts/release-candidate/nsis-shell'), path.join(folder, 'GlattTube-NSIS-shell'), { recursive: true });
  fs.copyFileSync(path.join(source, 'LICENSE'), path.join(folder, 'GlattTube-NSIS-shell', 'LICENSE'));
  fs.copyFileSync(path.join(source, 'docs/NSIS_NOTICES.md'), path.join(folder, 'README.md'));
  fs.copyFileSync(path.join(source, 'resources/licenses/nsis-inputs.json'), path.join(folder, 'INPUTS.json'));
  fs.writeFileSync(path.join(folder, 'BINARY-RECEIPT.json'), JSON.stringify(toolset.receipt, null, 2) + '\n');
  const archive = path.join(root, 'artifacts', 'installer-sources.tar.gz');
  run('tar.exe', ['-czf', archive, '-C', folder, '.']);
  return sha256(archive);
}

module.exports = { prepareToolset, licenseFiles, writeInstallerSources, sha256 };
