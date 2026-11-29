const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const from = `      text.textContent = 'Latest recon came back ' + latest.verdict + ': drift ' + money(latest.drift) +
        ' against a limit of ' + money(limitFor(latest.liabilities)) +
        '. Recon does not freeze on its own.' + (held ? ' Currently frozen at level ' + freeze + '.' : '');`;
const to = `      text.textContent = (latest.verdict === 'insolvent'
        ? 'Latest recon came back insolvent: cover ' +
          (latest.cover == null ? '-' : money(latest.cover)) +
          ' against ' + money(latest.liabilities) + ' owed. The treasury cannot cover the book.'
        : 'Latest recon came back ' + latest.verdict + ': drift ' + money(latest.drift) +
          ' against a limit of ' + money(limitFor(latest.liabilities)) + '.') +
        ' Recon does not freeze on its own.' + (held ? ' Currently frozen at level ' + freeze + '.' : '');`;
if (!h.includes(from)) { console.error('missing warn text'); process.exit(1); }
fs.writeFileSync(f, h.replace(from, to));
console.log('patched');
