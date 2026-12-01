(function(){
  var ov = null, body = null, days = [], i = 0;
  function pad(n){ return (n < 10 ? '0' : '') + n; }
  function hhmm(m){ return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
  /* Prices print with a two decimal floor and thousands separators, so every
     row in the book is quoted to the same shape instead of one coin reading
     like it came off a different tick size. */
  function money(v){
    v = Number(v);
    if (!isFinite(v)) return '-';
    var a = Math.abs(v);
    var d = a >= 1000 ? 0 : a >= 100 ? 1 : Math.max(2, Math.min(8, 3 - Math.floor(Math.log10(a || 1))));
    var s = v.toFixed(d);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }
  function fmt(v){ v = Number(v); return isFinite(v) ? v.toFixed(4) : '-'; }

  function build(){
    ov = document.createElement('div');
    ov.className = 'tr-overlay';
    ov.hidden = true;
    ov.innerHTML = '<div class="tr-sheet" role="dialog" aria-modal="true" aria-label="Trade results">'
      + '<div class="tr-head"><span class="tr-ico">&#8599;</span><h3>Trade results</h3>'
      + '<button class="tr-x" type="button" aria-label="Close">&times;</button></div>'
      + '<div class="tr-body"></div>'
      + '<p class="tr-note">Closed positions for the selected session. Returns are net of fees.</p></div>';
    document.body.appendChild(ov);
    body = ov.querySelector('.tr-body');
    ov.querySelector('.tr-x').addEventListener('click', close);
    ov.addEventListener('click', function(e){ if (e.target === ov) close(); });
    document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !ov.hidden) close(); });
  }

  function render(){
    var d = days[i];
    if (!d){ body.innerHTML = '<div class="res-empty">No session recorded yet.</div>'; return; }
    var day = new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    var srcDay = new Date(new Date(d.day + 'T00:00:00Z').getTime() - 86400000).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    var all = d.rows || [];

    var sum = 0;
    for (var q = 0; q < all.length; q++) sum += Number(all[q].ret) || 0;
    var pct = all.length ? sum / 100 : null;
    var tot = pct == null ? '\u2014' : (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
    var rows = all.map(function(x){
      var v = Number(x.ret) / 100;
      return '<tr><td class="sym">' + x.symbol + '<span class="lng' + (x.side === 'short' ? ' sht' : '') + '">' + (x.side === 'short' ? 'SHORT' : 'LONG') + '</span></td>'
        + '<td class="num">' + money(x.open) + '</td><td class="num">' + money(x.close) + '</td>'
        + '<td>' + hhmm(Number(x.opened)) + '</td><td>' + hhmm(Number(x.closed)) + '</td>'
        + '<td class="' + (v >= 0 ? 'pos' : 'neg') + '">' + (v >= 0 ? '+' : '') + v.toFixed(2) + '%</td></tr>';
    }).join('');
    body.innerHTML = '<div class="res-head" style="display:grid;grid-template-columns:minmax(0,1fr) auto auto;grid-template-areas:"t tot nav" "src src src";column-gap:10px;row-gap:4px;align-items:start;margin-bottom:16px">'
      + '<div style="grid-area:t;min-width:0"><div class="res-title" style="max-width:none;white-space:nowrap">Trade results<div class="res-date">' + day + '</div></div></div>'
      + '<div class="res-total' + (pct != null && pct < 0 ? ' dn' : '') + '" style="grid-area:tot;margin:0">' + tot + '</div>'
      + '<div class="res-nav" style="grid-area:nav;margin:0"><button type="button" data-o="1"' + (i >= days.length - 1 ? ' disabled' : '') + '>&lt;</button>'
      + '<button type="button" data-o="-1"' + (i <= 0 ? ' disabled' : '') + '>&gt;</button></div>'
      + '<div style="grid-area:src;display:flex;align-items:baseline;gap:12px"><div class="res-src" style="margin-top:0">Derived from the previous session</div><div class="res-sess" style="margin-left:auto;margin-top:0">Session: ' + srcDay + '</div></div></div>'
      + (rows ? '<div class="res-scroll"><table class="res"><thead><tr><th>Symbol</th><th class="num">Open</th><th class="num">Close</th><th>Opened</th><th>Closed</th><th>Return</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
             : '<div class="res-empty">No closed positions.</div>');
    body.querySelectorAll('.res-nav button').forEach(function(b){
      b.addEventListener('click', function(){
        i += Number(b.getAttribute('data-o'));
        if (i < 0) i = 0;
        if (i > days.length - 1) i = days.length - 1;
        render();
      });
    });
  }

  function open(){
    if (!ov) build();
    ov.hidden = false;
    document.body.classList.add('tr-open');
    if (!days.length){
      body.innerHTML = '<div class="res-empty">Loading...</div>';
      fetch('/results?limit=30', { credentials: 'same-origin' })
        .then(function(x){ return x.ok ? x.json() : null; })
        .then(function(j){ days = ((j && j.days) || []).filter(function(d){ return d && d.day; }); i = 0; render(); })
        .catch(function(){ days = []; i = 0; render(); });
    }
    var x = ov.querySelector('.tr-x');
    if (x) x.focus();
  }
  function close(){
    if (!ov) return;
    ov.hidden = true;
    document.body.classList.remove('tr-open');
  }

  document.querySelectorAll('.tr-open').forEach(function(b){ b.addEventListener('click', open); });
})();