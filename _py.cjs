const fs=require('fs');
function rd(p){return fs.readFileSync(p,'utf8').replace(/\r\n/g,'\n');}
function rep(s,a,b,l){if(!s.includes(a))throw new Error('MISSING '+l);return s.replace(a,b);}
let d=rd('public/docs.html'), s=rd('public/search.js');
const DK='<link rel="stylesheet" href="/docs.css?v=4">';
const DH='<style>#perps,.grid a[href="#perps"]{display:none!important}</style>';
if(d.includes(DH)){console.log('docs: style already there');}else{d=rep(d,DK,DK+DH,'docs css');console.log('docs: style added');}
if(d.includes('<section id="perps" data-off>')){console.log('docs: section already marked');}else{d=rep(d,'<section id="perps">','<section id="perps" data-off>','docs section');console.log('docs: section marked off');}
if(d.includes('section[id]:not([data-off])')){console.log('docs: search already skips');}else{d=rep(d,"main.querySelectorAll('section[id]')","main.querySelectorAll('section[id]:not([data-off])')",'docs search selector');console.log('docs: search skips it');}
if(s.includes("hasAttribute('data-off')")){console.log('search: already skips');}else{s=rep(s,'            if (!h) return;','            if (s.hasAttribute(\'data-off\')) return;\n            if (!h) return;','search index guard');console.log('search: index skips it');}
if(s.includes("['Perps', 'perps']")){s=s.replace("['Perps', 'perps'], ","");console.log('search: fallback entry dropped');}
fs.writeFileSync('public/docs.html',d);
fs.writeFileSync('public/search.js',s);
console.log('OK');
