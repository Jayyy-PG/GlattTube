const fs=require('fs'),path=require('path'),assert=require('assert/strict');
// Full verbatim notices for installed runtime modules plus bundled React/fonts.
exports.writeLicenses=function(root,toolset){
 const repo=path.resolve(__dirname,'../..'),lock=require('../../package-lock.json'),entries=[];
 for(const [relative,info] of Object.entries(lock.packages)){
  if(!relative.startsWith('node_modules/')||info.dev===true&&!/node_modules\/(?:react|react-dom|scheduler|@fontsource\/[^/]+)$/.test(relative))continue;
  const folder=path.join(repo,relative);if(!fs.existsSync(folder))continue;
  const pkg=JSON.parse(fs.readFileSync(path.join(folder,'package.json'),'utf8'));
  const names=fs.readdirSync(folder).filter(name=>/^(?:licen[cs]e|copying|notice|ofl)(?:[.\-_]|$)/i.test(name)&&fs.statSync(path.join(folder,name)).isFile());
  if(!names.length){
   assert.ok(pkg.name==='lazy-val' && pkg.version==='1.0.5' && pkg.author==='Vladimir Krivosheev' &&
    pkg.license==='MIT' && pkg.repository==='develar/lazy-val' &&
    info.resolved==='https://registry.npmjs.org/lazy-val/-/lazy-val-1.0.5.tgz',
   'Missing third-party license: '+pkg.name);
   entries.push('\n## lazy-val 1.0.5 (MIT)\n'+fs.readFileSync(path.join(repo,'resources/licenses/lazy-val-1.0.5.txt'),'utf8'));
   continue;
  }
  entries.push(`\n## ${pkg.name} ${pkg.version} (${pkg.license||'see text'})\n`+names.map(name=>`\n### ${name}\n\n`+fs.readFileSync(path.join(folder,name),'utf8')).join('\n'));
 }
 assert.ok(entries.length>10,'Incomplete dependency notice inventory');
 for(const relative of ['docs/NSIS_NOTICES.md','LICENSE']){
  const text=fs.readFileSync(path.join(repo,relative),'utf8');
  entries.push('\n## '+path.basename(relative)+'\n'+text);
 }
 for(const [name,notice] of Object.entries(require('./prepare-nsis.cjs').licenseFiles(toolset))){
  entries.push('\n## NSIS toolset: '+name+'\n'+notice)
 }
 for(const name of ['License.txt','copying.txt','unRarLicense.txt']){
  entries.push('\n## 7-Zip 19.00: '+name+'\n'+fs.readFileSync(path.join(root,'installer-sources','DOC',name),'utf8'))
 }
 const file=path.join(root,'THIRD_PARTY_LICENSES.txt');fs.writeFileSync(file,'GlattTube — bundled third-party notices\n'+entries.join('\n'));return file;
};
