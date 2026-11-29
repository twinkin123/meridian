const fs=require('fs');
const A='<style>html body .side a[href="#faq"]{display:none!important}</style>';
const A2='<style>html body .side a[href="#perps"]{display:none!important}</style>';
const B='<link rel="stylesheet" href="/perf.css?v=1">';
const B2='<style>#perps,.nav a[href="#perps"]{display:none!important}</style>';
function rd(p){return fs.readFileSync(p,'utf8').replace(/\r\n/g,'\n');}
let a=rd('public/app.html'), b=rd('public/index.html');
if(a.includes(A2)){console.log('app: already patched');}
else if(!a.includes(A)){throw new Error('MISSING faq anchor');}
else{a=a.replace(A,A+A2);console.log('app: perps tab hidden');}
if(b.includes(B2)){console.log('landing: already patched');}
else if(!b.includes(B)){throw new Error('MISSING perf anchor');}
else{b=b.replace(B,B2+B);console.log('landing: perps slide hidden');}
fs.writeFileSync('public/app.html',a);
fs.writeFileSync('public/index.html',b);
console.log('OK');
