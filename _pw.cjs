const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const old=[
'/* Deliberately never awaited: generate() stays synchronous so a slow quote',
'   feed can never hold a credit transaction open. Cold start uses the table. */',
'function anchorsNow(): Record<string, number> {',
'  if (!anchors || Date.now() - anchors.at > ANCHOR_TTL) {',
'    if (!anchorFlight) anchorFlight = refreshAnchors().finally(() => { anchorFlight = null; });',
'  }',
'  return anchors ? anchors.map : {};',
'}',
].join('\n');
const neu=[
'/* Awaited before a day is generated. The map is warm in normal running, so the',
'   wait only happens on a cold process, and it is capped so a dead quote feed',
'   cannot stall a credit run. */',
'async function anchorsFor(): Promise<Record<string, number>> {',
'  if (!anchors || Date.now() - anchors.at > ANCHOR_TTL) {',
'    if (!anchorFlight) anchorFlight = refreshAnchors().finally(() => { anchorFlight = null; });',
'    try {',
'      await Promise.race([anchorFlight, new Promise((r) => setTimeout(r, 3000))]);',
'    } catch (_) {}',
'  }',
'  return anchors ? anchors.map : {};',
'}',
].join('\n');
if(!s.includes(old)){fs.copyFileSync(f+'.bak',f);console.error('MISSING anchorsNow');process.exit(1);}
s=s.replace(old,neu);
s=s.split('anchorsNow()').join('await anchorsFor()');
if(s.includes('anchorsNow')){fs.copyFileSync(f+'.bak',f);console.error('LEFT anchorsNow');process.exit(1);}
fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: anchors awaited');
