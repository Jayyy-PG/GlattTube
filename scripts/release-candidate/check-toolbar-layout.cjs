// Non-interactive CSS constraint geometry, NOT Chromium/paint verification.
const fs=require('fs'),path=require('path'),assert=require('assert/strict'),postcss=require('postcss');
const repo=path.resolve(__dirname,'../..'),css=postcss.parse(fs.readFileSync(path.join(repo,'src/renderer/styles/tailwind.css'),'utf8')),tokens=postcss.parse(fs.readFileSync(path.join(repo,'src/renderer/styles/tokens.css'),'utf8'));
const rules=[];css.walkRules(rule=>rules.push(rule));
const decl=(rule,name)=>rule.nodes.find(node=>node.type==='decl'&&node.prop===name)?.value;
const grid=rules.find(rule=>rule.selector==='.filter-controls'&&decl(rule,'grid-template-columns')?.includes('1fr'));
const wide=rules.find(rule=>rule.selector==='.filter-controls'&&rule.parent.name==='container');
assert.ok(rules.some(rule=>rule.selector==='.toolbar.filter-toolbar'&&decl(rule,'display')==='block'),'Shared .toolbar must not override the filter layout');
assert.equal(decl(grid,'grid-template-areas'),"'category source' 'sort manage'");
assert.equal(decl(wide,'grid-template-areas'),"'category source sort manage'");
const breakpoint=Number(wide.parent.params.match(/min-width:\s*(\d+)px/)[1]),gap=parseFloat(decl(grid,'gap'));
const ranges=[...decl(wide,'grid-template-columns').matchAll(/minmax\((\d+)px,\s*(\d+)px\)/g)].map(m=>[Number(m[1]),Number(m[2])]);
const fixed=decl(wide,'grid-template-columns').replace(/minmax\([^)]*\)/g,'').trim().split(/\s+/).map(parseFloat);
let controlSize;tokens.walkDecls('--control-size',d=>controlSize=parseFloat(d.value));
const result=[880,1366,1600,1920].map(viewport=>{
 let sidebar;for(const sheet of [tokens,css])sheet.walkDecls('--sidebar-width',d=>{const parent=d.parent.parent,query=parent.name==='media'?parent.params:null;if(!query||query.includes('min-width')&&viewport>=Number(query.match(/\d+/)[0])||query.includes('max-width')&&viewport<=Number(query.match(/\d+/)[0]))sidebar=parseFloat(d.value)});
 const container=viewport-sidebar-40; // existing px-5 = 20 CSS px on each side
 const desktop=container>=breakpoint,rows=desktop?1:2;
 const widths=desktop?[...ranges.map(r=>r[1]),...fixed]:[(container-gap)/2,(container-gap)/2];
 assert.ok(!desktop||widths.reduce((a,b)=>a+b,0)+3*gap<=container);
 const boxes=['category','source','sort','manage'].map((name,index)=>({name,x:desktop?widths.slice(0,index).reduce((a,b)=>a+b,0)+index*gap:index%2*(widths[0]+gap),y:desktop?0:Math.floor(index/2)*(controlSize+gap),width:desktop?widths[index]:widths[index%2],height:controlSize}));
 for(const b of boxes){assert.ok(b.width>=172,b.name+' minimum readable width');assert.ok(b.x+b.width<=container+.01,'horizontal overflow');}
 const sort=boxes[2];assert.ok(sort.width-38>=134,'Sort dropdown remains attached to direction control');
 return {viewport,sidebar,container,rows,controlsHeight:rows*controlSize+(rows-1)*gap,boxes};
});
console.log(JSON.stringify({kind:'CSS constraint calculation, no browser rendering',assumptions:['Expanded sidebar','Default 16px root font; toolbar px-5 padding','No physical screenshot or browser geometry measured'],result},null,2));
