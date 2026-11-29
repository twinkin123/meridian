
(function(){
  var token = localStorage.getItem('admin_token') || '';
  var panel = document.getElementById('panel');
  var gate = document.getElementById('gate');

  function h(extra){
    var o = { 'x-admin-token': token };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }

  function msg(id, text, kind){
    var el = document.getElementById(id);
    el.textContent = text;
    el.className = 'msg ' + (kind || '');
    setTimeout(function(){ if (el.textContent === text) el.className = 'msg'; }, 6000);
  }

  function money(m){
    if (!isFinite(Number(m))) return '-'; return '$' + (Number(m) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  async function unlock(){
    var t = (document.getElementById('tok').value || '').trim() || token;
    if (!t) return msg('gateMsg', 'Enter the token.', 'err');
    token = t;
    localStorage.setItem('admin_token', t);
    var ok = await loadFreeze();
    if (ok) { gate.classList.add('hide'); panel.classList.remove('hide'); loadPromoters(); loadQueue(); loadClaims(); loadSweeps(); loadRuns(); loadUsers(); loadFlow(); loadTreasury(); }
    else msg('gateMsg', 'Token rejected.', 'err');
  }

  async function loadFreeze(){
    try {
      var r = await fetch('/admin/freeze', { headers: h() });
      if (r.status === 401) return false;
      var j = await r.json();
      document.getElementById('lvl').textContent = j.level;
      document.getElementById('lvlReason').textContent = j.reason || 'no reason recorded';
      return true;
    } catch (_) { return false; }
  }

  document.querySelectorAll('[data-lvl]').forEach(function(b){
    b.addEventListener('click', async function(){
      var cur = Number(document.getElementById('lvl').textContent) || 0;
      var want = Number(b.dataset.lvl);
      if (want === 2 && cur !== 2 && !confirm('Freeze level 2? Withdrawals stop leaving until you clear it.')) return;
      if (want === 0 && cur > 0 && !confirm('Clear the freeze? Stale withdrawals will start paying again.')) return;
      var r = await fetch('/admin/freeze?level=' + b.dataset.lvl, { method: 'POST', headers: h() });
      var j = await r.json().catch(function(){ return {}; });
      if (!r.ok) return msg('fMsg', j.error || 'Failed.', 'err');
      msg('fMsg', 'Freeze level set to ' + j.level + '.', 'ok');
      loadFreeze(); loadRuns();
    });
  });

  document.getElementById('recon').onclick = async function(){
    var btn = this;
    btn.disabled = true;
    try {
      var r = await fetch('/admin/recon/run', { method: 'POST', headers: h() });
      var j = await r.json().catch(function(){ return {}; });
      if (!r.ok) { msg('rMsg', j.error || 'Recon failed.', 'err'); return; }
      msg('rMsg', 'Verdict: ' + j.verdict + (Number(j.frozen) > 0 ? ' - suggests freeze level ' + j.frozen : ' - no freeze suggested'), j.verdict === 'ok' || j.verdict === 'surplus' ? 'ok' : 'err');
      var rows = [
        ['Chain', money(j.chainUsd)],
        ['Ledger assets', money(j.assets)],
        ['Liabilities', money(j.liabilities)],
        ['Margin', money(j.margin)],
        ['Cover', j.cover == null ? '-' : money(j.cover)]
      ];
      document.getElementById('reconOut').innerHTML = rows.map(function(x){
        return '<li><div>' + x[0] + '</div><div>' + x[1] + '</div></li>';
      }).join('');
      loadFreeze(); loadRuns();
    } finally { btn.disabled = false; }
  };

  async function loadQueue(){
    var el = document.getElementById('queue');
    try {
      var r = await fetch('/admin/withdrawals', { headers: h() });
      var j = await r.json();
      var rows = j.withdrawals || [];
      if (!rows.length) { el.innerHTML = '<li class="empty">No withdrawals.</li>'; return; }
      el.innerHTML = rows.map(function(w){
        var cls = w.status === 'paid' ? 'ok' : (w.status === 'failed' || w.status === 'cancelled') ? 'bad' : 'warn';
        return '<li><div><b>' + money(w.usd_amount) + '</b> ' + w.asset +
          '<span class="sub">' + (w.address || '') + '</span>' +
          '<span class="sub">' + new Date(w.created_at).toLocaleString() + '</span></div>' +
          '<div style="text-align:right"><span class="pill ' + cls + '">' + w.status + '</span>' +
          (w.status === 'requested' ? '<div class="row" style="margin-top:6px;justify-content:flex-end"><button class="btn" data-approve="' + w.id + '">Approve</button><button class="btn d" data-cancel="' + w.id + '">Cancel</button></div>' : '') +
          (w.status === 'sending' ? '<div class="row" style="margin-top:6px;justify-content:flex-end"><button class="btn" data-pay="' + w.id + '">Retry</button></div>' : '') +
          (w.status === 'approved' ? '<div class="row" style="margin-top:6px;justify-content:flex-end"><button class="btn p" data-pay="' + w.id + '">Pay</button><button class="btn d" data-cancel="' + w.id + '">Cancel</button></div>' : '') +
          '</div></li>';
      }).join('');

      el.querySelectorAll('[data-approve]').forEach(function(b){
        b.onclick = function(){ act('approve', b.dataset.approve); };
      });
      el.querySelectorAll('[data-pay]').forEach(function(b){
        b.onclick = function(){ act('payout', b.dataset.pay); };
      });
      el.querySelectorAll('[data-cancel]').forEach(function(b){
        b.onclick = function(){ act('cancel', b.dataset.cancel); };
      });
    } catch (_) { el.innerHTML = '<li class="empty">Could not load.</li>'; }
  }

  async function act(what, id){
    if (what === 'cancel' && !confirm('Cancel this request? The full amount goes back to their available balance and they are told it was rejected.')) return;
    var r = await fetch('/admin/withdrawals/' + id + '/' + what + (what === 'payout' ? '?force=1' : ''), { method: 'POST', headers: h() });
    var j = await r.json().catch(function(){ return {}; });
    msg('wMsg', r.ok
      ? (what === 'approve' ? 'Approved.' : what === 'cancel' ? 'Cancelled and refunded.' : 'Paid: ' + (j.sig || 'sent'))
      : (j.error || 'Failed.'), r.ok ? 'ok' : 'err');
    loadQueue(); loadClaims();
  }

  async function loadClaims(){
    var el = document.getElementById('claims');
    try {
      var r = await fetch('/admin/claims', { headers: h() });
      var j = await r.json();
      var rows = j.claims || [];
      if (!rows.length) { el.innerHTML = '<li class="empty">No claims.</li>'; return; }
      el.innerHTML = rows.map(function(d){
        return '<li><div><b>' + money(d.usd_at_det) + '</b> ' + d.asset + '<span class="sub">requested ' + new Date(d.claim_requested_at).toLocaleString() + '</span></div><div style="text-align:right"><button class="btn p" data-ca=' + d.id + '>Approve</button></div></li>';
      }).join('');
      el.querySelectorAll('[data-ca]').forEach(function(b){
        b.onclick = function(){ approveClaim(b.dataset.ca); };
      });
    } catch (_) { el.innerHTML = '<li class="empty">Could not load.</li>'; }
  }

  async function approveClaim(id){
    var r = await fetch('/admin/claims/' + id + '/approve', { method: 'POST', headers: h() });
    var j = await r.json().catch(function(){ return {}; });
    msg('cMsg', r.ok ? 'Released.' : (j.error || 'Failed.'), r.ok ? 'ok' : 'err');
    loadClaims();
  }

  async function loadSweeps(){
    var el = document.getElementById('sweeps');
    try {
      var r = await fetch('/admin/sweep/status', { headers: h() });
      var j = await r.json();
      var rows = j.sweeps || [];
      el.innerHTML = rows.length
        ? rows.map(function(s){
            return '<li><div>' + s.deposit_address + '<span class="sub">' + s.asset + ' ' + s.amount_raw + '</span></div><span class="pill">' + s.status + '</span></li>';
          }).join('')
        : '<li class="empty">No sweeps.</li>';
    } catch (_) { el.innerHTML = '<li class="empty">Could not load.</li>'; }
  }

  document.getElementById('dry').onclick = function(){ runSweep(true); };
  document.getElementById('sweep').onclick = function(){ runSweep(false); };

  async function runSweep(dry){
    var r = await fetch('/admin/sweep' + (dry ? '?dryRun=1' : ''), { method: 'POST', headers: h() });
    var j = await r.json().catch(function(){ return {}; });
    msg('sMsg', r.ok ? 'Scanned ' + (j.scanned || 0) + ', swept ' + (j.sweptCount || 0) + '.' : (j.error || 'Failed.'), r.ok ? 'ok' : 'err');
    loadSweeps();
  }

  function limitFor(liab){
    return Math.max(2000000, Math.floor(Number(liab || 0) * 1000 / 10000));
  }

  function paintWarn(latest, freeze, reason){
    var card = document.getElementById('warnCard');
    var bad = latest && (latest.verdict === 'drift' || latest.verdict === 'underbooked' || latest.verdict === 'insolvent');
    var held = Number(freeze) > 0;
    if (!bad && !held) { card.classList.add('hide'); return; }
    card.classList.remove('hide');
    var text = document.getElementById('warnText');
    if (bad) {
      text.textContent = (latest.verdict === 'insolvent'
        ? 'Latest recon came back insolvent: cover ' +
          (latest.cover == null ? '-' : money(latest.cover)) +
          ' against ' + money(latest.liabilities) + ' owed. The treasury cannot cover the book.'
        : 'Latest recon came back ' + latest.verdict + ': drift ' + money(latest.drift) +
          ' against a limit of ' + money(limitFor(latest.liabilities)) + '.') +
        ' Recon does not freeze on its own.' + (held ? ' Currently frozen at level ' + freeze + '.' : '');
    } else {
      text.textContent = 'Frozen at level ' + freeze + (reason ? ' by ' + reason : '') +
        '. Latest verdict is ' + (latest ? latest.verdict : 'unknown') + '.';
    }
  }

  async function loadRuns(){
    try {
      var r = await fetch('/admin/recon/latest', { headers: h() });
      var j = await r.json();
      document.getElementById('lvl').textContent = j.freeze;
      var rows = j.runs || [];
      paintWarn(rows[0], j.freeze, j.reason);
      document.getElementById('reconOut').innerHTML = rows.length ? rows.map(function(x){
        var cls = (x.verdict === 'ok' || x.verdict === 'surplus') ? 'ok' : 'bad';
        return '<li><div>' + new Date(x.created_at).toLocaleString() + '<span class="sub">' + (x.verdict === 'insolvent' ? 'cover ' + (x.cover == null ? '-' : money(x.cover)) : 'drift ' + money(x.drift)) + '</span></div><span class="pill ' + cls + '">' + x.verdict + '</span></li>';
      }).join('') : '<li class="empty">No runs yet.</li>';
    } catch (_) {}
  }

  var uState = { q: '', sort: 'created_at', dir: 'desc', offset: 0 };

  function esc(s){
    return String(s == null ? '' : s)
      .split('&').join('&amp;').split('<').join('&lt;')
      .split('>').join('&gt;').split('"').join('&quot;');
  }

  function ago(d){
    var s = (Date.now() - new Date(d).getTime()) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  }

  document.getElementById('pGo').addEventListener('click', loadPromoters);
  document.getElementById('flowGo').addEventListener('click', function(){ loadFlow(); });
  document.querySelector('[data-flow="today"]').parentNode.addEventListener('click', function(ev){
    var b = ev.target.closest('[data-flow]');
    if (!b) return;
    flowRange = b.getAttribute('data-flow');
    document.getElementById('flowFrom').value = '';
    document.getElementById('flowTo').value = '';
    loadFlow();
  });

  document.getElementById('pAdd').addEventListener('click', async function(){
    var e = document.getElementById('pEmail');
    var m = document.getElementById('pMsg');
    m.textContent = '';
    var v = (e.value || '').trim() || (document.getElementById('uSearch').value || '').trim();
    if (!v) { m.textContent = 'Enter an email or account id.'; return; }
    var r = await fetch('/admin/promoters', { method: 'POST', headers: h({ 'Content-Type': 'application/json' }), body: JSON.stringify({ email: v }) });
    if (!r.ok) {
      var j = await r.json().catch(function(){ return {}; });
      m.textContent = j.error === 'no_such_user' ? 'No account with that email or id.' : 'Could not add: ' + (j.error || r.status);
      return;
    }
    e.value = ''; m.textContent = 'Added.'; loadPromoters();
  });
  document.getElementById('promoters').addEventListener('click', function(ev){
    var r = ev.target.closest('[data-prom]');
    if (r) {
      fetch('/admin/promoters/' + r.getAttribute('data-prom') + '/remove', { method: 'POST', headers: h() }).then(loadPromoters);
      return;
    }
    var b = ev.target.closest('[data-act]');
    if (b) userAct(b.getAttribute('data-act'), b.getAttribute('data-id'), b.getAttribute('data-v'));
  });


  async function loadPromoters(){
    var box = document.getElementById('promoters');
    var tot = document.getElementById('pTotals');
    try {
      var r = await fetch('/admin/promoters?t=' + Date.now(), { headers: h(), cache: 'no-store' });
      var j = await r.json().catch(function(){ return {}; });
      if (!r.ok) { box.innerHTML = '<tr><td colspan="15" class="empty">' + esc(j.error || 'Could not load.') + '</td></tr>'; return; }
      var rows = j.promoters || [];
      if (!rows.length) { box.innerHTML = '<tr><td colspan="15" class="empty">No promoters yet.</td></tr>'; tot.textContent = ''; return; }
      var brought = rows.reduce(function(a, x){ return a + Number(x.brought || 0); }, 0);
      var paid = rows.reduce(function(a, x){ return a + Number(x.commission || 0); }, 0);
      tot.textContent = rows.length + ' promoters - ' + money(brought) + ' brought in - ' + money(paid) + ' paid out';
      box.innerHTML = rows.map(function(x){
        var acts = '<button class="btn sm" data-act="fund" data-id="' + x.id + '" type="button">Fund</button> ' +
          '<button class="btn sm" data-act="stake" data-id="' + x.id + '" type="button">Stake</button> ' +
          '<button class="btn sm" data-act="limit" data-id="' + x.id + '" type="button">Limit</button> ' +
          '<button class="btn sm" data-act="freeze" data-id="' + x.id + '" data-v="' + (x.frozen_at ? '0' : '1') + '" type="button">' + (x.frozen_at ? 'Unfreeze' : 'Freeze') + '</button> ' +
          '<button class="btn sm" data-prom="' + x.id + '" type="button">Remove</button>';
        return '<tr>' +
          '<td><b>' + esc(x.email || 'unknown') + '</b>' +
            '<span class="sub">' + esc(x.referral_code || '-') + ' - ' + x.invited + ' invited - ' + x.same_ip + ' same IP</span></td>' +
          '<td class="num">' + Number(x.tier || 0) + '</td>' +
          '<td>' + (x.is_admin ? '<span class="pill ok">admin</span>' : '<span class="pill">user</span>') + '</td>' +
          '<td>' + new Date(x.created_at).toLocaleDateString() + '</td>' +
          '<td>' + (x.last_polled_at ? ago(x.last_polled_at) : 'never') + '</td>' +
          '<td class="num">' + money(x.available) + '</td>' +
          '<td class="num">' + money(x.reserve) + '</td>' +
          '<td class="num">' + money(x.locked) + '</td>' +
          '<td class="num">' + money(x.vesting) + '</td>' +
          '<td class="num">' + money(x.rewards) + '</td>' +
          '<td class="num">' + money(x.life_usd) + '</td>' +
          '<td class="num">' + money(x.brought) + '</td>' +
          '<td class="num">' + money(x.dep_usd) + '</td>' +
          '<td class="num">' + money(x.wd_usd) + '</td>' +
          '<td class="acts">' + acts + '</td>' +
        '</tr>';
      }).join('');
    } catch (_) {
      box.innerHTML = '<tr><td colspan="15" class="empty">Could not load.</td></tr>';
    }
  }

  document.getElementById('users').addEventListener('click', async function(ev){
    var b = ev.target.closest('[data-act="limit"]');
    if (!b) return;
    ev.stopPropagation();
    var cur = prompt('Daily withdrawal limit in dollars. Blank clears it.', '');
    if (cur === null) return;
    var r = await fetch('/admin/users/' + b.getAttribute('data-id') + '/wd-limit', {
      method: 'POST',
      headers: h(),
      body: JSON.stringify({ usd: cur.trim() === '' ? null : cur.trim() })
    });
    var m = document.getElementById('uMsg');
    if (!r.ok) { m.textContent = 'Could not set the limit.'; return; }
    m.textContent = cur.trim() === '' ? 'Limit cleared.' : 'Limit set to $' + cur.trim() + ' per 24h.';
    loadUsers();
  });
  document.getElementById('users').addEventListener('click', async function(ev){
    var b = ev.target.closest('[data-act="fee"]');
    if (!b) return;
    var hist = await (await fetch('/admin/users/' + b.getAttribute('data-id') + '/fee-history?days=7', { headers: h() })).json();
    var g = 0, f = 0;
    if (!Array.isArray(hist)) hist = [];
    hist.forEach(function (r) { g += r.gross; f += r.fee; });
    var dflt = g > 0 ? String(Math.round((f / g) * 100000) / 1000) : '';
    var cur = prompt('Platform cut on this user credit, in percent. Blank restores the 15% default.', dflt);
    if (cur === null) return;
    var r = await fetch('/admin/users/' + b.getAttribute('data-id') + '/fee-bp', {
      method: 'POST',
      headers: h(),
      body: JSON.stringify({ pct: cur.trim() === '' ? null : cur.trim() })
    });
    var m = document.getElementById('uMsg');
    if (!r.ok) { m.textContent = 'Could not set the split.'; return; }
    m.textContent = cur.trim() === '' ? 'Split restored to default.' : 'Platform cut set to ' + cur.trim() + '% for this user.';
    loadUsers();
  });
  async function loadUsers(){
    var box = document.getElementById('users');
    var tot = document.getElementById('uTotals');
    var url = '/admin/users?q=' + encodeURIComponent(uState.q) + '&sort=' + uState.sort +
      '&dir=' + uState.dir + '&offset=' + uState.offset;
    try {
      var r = await fetch(url, { headers: h() });
      var j = await r.json().catch(function(){ return {}; });
      if (!r.ok) {
        box.innerHTML = '<tr><td colspan="15" class="empty">' + esc(j.error || 'Could not load.') + '</td></tr>';
        return;
      }
      var rows = j.users || [];
      var t = j.totals || {};
      tot.textContent = j.total + ' users match - available ' + money(t.available) +
        ' - reserve ' + money(t.reserve) + ' - locked ' + money(t.locked) +
        ' - deposited ' + money(t.dep) + ' - withdrawn ' + money(t.wd) + ' - lifetime ' + money(t.life) + ' - referred ' + money(t.ref);
      if (!rows.length) {
        box.innerHTML = '<tr><td colspan="15" class="empty">No users match.</td></tr>';
        return;
      }

      box.innerHTML = rows.map(function(u){
        var acts =
          '<button class="btn sm" data-act="admin" data-id="' + u.id + '" data-v="' +
            (u.is_admin ? '0' : '1') + '" type="button">' + (u.is_admin ? 'Demote' : 'Make admin') + '</button> ' +
          '<button class="btn sm" data-act="pw" data-id="' + u.id + '" type="button">Reset pw</button> ' +
          '<button class="btn sm ' + (u.frozen_at ? '' : 'd') + '" data-act="freeze" data-id="' + u.id +
            '" data-v="' + (u.frozen_at ? '0' : '1') + '" type="button">' + (u.frozen_at ? 'Unfreeze' : 'Freeze') + '</button> ' + '<button class="btn sm" data-act="limit" data-id="' + u.id + '" type="button">Limit</button> ' + '<button class="btn sm" data-act="fund" data-id="' + u.id + '" type="button">Fund</button> ' +
          '<button class="btn sm" data-act="stake" data-id="' + u.id + '" type="button">Stake</button> ' +
          '<button class="btn sm" data-act="fee" data-id="' + u.id + '" type="button">Split</button>';
        return '<tr>' +
          '<td><b>' + esc(u.email) + '</b>' +
            '<span class="sub">' + esc(u.id.slice(0, 8)) + ' - ' + esc(u.referral_code || 'no code') + '</span>' +
            '<span class="sub">' + esc(u.privy_address || u.deposit_addr || 'no wallet') + '</span>' +
            (u.frozen_at ? '<span class="sub">frozen ' + ago(u.frozen_at) +
              (u.frozen_reason ? ': ' + esc(u.frozen_reason) : '') + '</span>' : '') +
          '</td>' +
          '<td><select class="tier" data-act="tier" data-id="' + u.id + '">' +
            [0,1,2,3,4].map(function(n){
              return '<option value="' + n + '"' + (Number(u.tier) === n ? ' selected' : '') + '>' + n + '</option>';
            }).join('') +
          '</select></td>' +
          '<td>' + (u.is_admin ? '<span class="pill ok">admin</span>' : '<span class="pill">user</span>') +
            (u.must_change_pw ? '<span class="sub">must change pw</span>' : '') + '</td>' +
          '<td>' + new Date(u.created_at).toLocaleDateString() + '</td>' +
          '<td>' + (u.last_polled_at ? ago(u.last_polled_at) : 'never') +
            '<span class="sub">' + u.live_sessions + ' session(s)</span></td>' +
          '<td class="num">' + money(u.available) + '</td>' +
          '<td class="num">' + money(u.reserve) + '</td>' +
          '<td class="num">' + money(u.locked) + '<span class="sub">' + u.stake_n + ' stakes</span></td>' +
          '<td class="num">' + money(u.funded) + '</td>' +
          '<td class="num">' + money(u.vesting) + '</td>' +
          '<td class="num">' + money(u.rewards) + '</td>' +
          '<td class="num">' + money(u.life_usd) + '</td>' +
          '<td class="num">' + money(u.ref_usd) + '<span class="sub">' + u.ref_n + ' referred</span></td>' +
          '<td class="num">' + money(u.wd_usd) + '<span class="sub">' + u.wd_n + ' wd</span></td>' +
          '<td class="acts">' + acts + '</td>' +
        '</tr>';
      }).join('');
    } catch (_) {
      box.innerHTML = '<tr><td colspan="15" class="empty">Could not load.</td></tr>';
    }
  }
  async function userAct(act, id, v){
    if (act === 'freeze' && v === '1' && !confirm('Freeze this user? They cannot request withdrawals until you unfreeze.')) return;
    if (act === 'admin' && v === '0' && !confirm('Remove admin rights from this user?')) return;
    if (act === 'pw' && !confirm('Set a new temporary password? All their sessions end now.')) return;
    var amt = null;
    if (act === 'fund' || act === 'stake') {
      amt = prompt(act === 'fund'
        ? 'Amount to add to their available balance, in dollars.'
        : 'Amount to stake for 30 days, in dollars.');
      if (amt === null) return;
      if (!/^\d+(\.\d+)?$/.test(amt.trim()) || !(Number(amt) > 0)) { msg('uMsg', 'Bad amount.', 'err'); return; }
    }
    var body = act === 'tier' ? { tier: Number(v) }
      : act === 'admin' ? { is_admin: v === '1' }
      : act === 'freeze' ? { frozen: v === '1' }
      : act === 'fund' || act === 'stake' ? { usd: amt.trim() } : {};
    var r = await fetch('/admin/users/' + id + '/' + act, {
      method: 'POST',
      headers: h({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
    var j = await r.json().catch(function(){ return {}; });
    if (!r.ok) { msg('uMsg', j.error || 'Failed.', 'err'); return; }
    if (act === 'stake' && j.id) { msg('uMsg', 'Stake opened.', 'ok'); loadUsers(); return; }
    if (act === 'fund') { msg('uMsg', 'Funded ' + j.usd / 1e6 + ' USD.', 'ok'); loadUsers(); return; }
    msg('uMsg', j.password
      ? 'Temporary password: ' + j.password + ' - they must change it on next sign-in.'
      : 'Saved.', 'ok');
    loadUsers();
  }

  document.getElementById('uGo').onclick = function(){
    uState.q = document.getElementById('uSearch').value.trim();
    uState.offset = 0;
    loadUsers();
  };
  document.getElementById('uSearch').addEventListener('keydown', function(e){
    if (e.key === 'Enter') document.getElementById('uGo').onclick();
  });
  document.getElementById('uPrev').onclick = function(){
    uState.offset = Math.max(0, uState.offset - 50);
    loadUsers();
  };
  document.getElementById('uNext').onclick = function(){
    uState.offset += 50;
    loadUsers();
  };
  document.querySelectorAll('[data-sort]').forEach(function(b){
    b.onclick = function(){
      if (uState.sort === b.dataset.sort) uState.dir = uState.dir === 'asc' ? 'desc' : 'asc';
      else { uState.sort = b.dataset.sort; uState.dir = 'desc'; }
      uState.offset = 0;
      loadUsers();
    };
  });
  document.getElementById('users').addEventListener('click', function(e){
    var b = e.target.closest('[data-act]');
    if (b && (b.getAttribute('data-act') === 'limit' || b.getAttribute('data-act') === 'fee')) return;
    if (!b || b.tagName === 'SELECT') return;
    userAct(b.dataset.act, b.dataset.id, b.dataset.v);
  });
  document.getElementById('users').addEventListener('change', function(e){
    var s = e.target.closest('select[data-act]');
    if (s) userAct('tier', s.dataset.id, s.value);
  });

  var flowRange = 'today';
  async function loadFlow(){
    var el = document.getElementById('flowRows');
    try {
      var df = document.getElementById('flowFrom').value;
var dt = document.getElementById('flowTo').value;
var qs = 'range=' + flowRange;
if (df) qs += '&from=' + df + (dt ? '&to=' + dt : '');
var r = await fetch('/admin/flow?' + qs, { headers: h(), cache: 'no-store' });
      var j = await r.json().catch(function(){ return {}; });
      if (!r.ok) { el.innerHTML = '<tr><td colspan="3" class="empty">' + (j.error || 'Failed.') + '</td></tr>'; return; }
      var net = Number(j.deposits.usd) - Number(j.withdrawals.usd);
      var life = j.lifetime || { deposits: {}, withdrawals: {} };
      var ln = Number(life.deposits.usd || 0) - Number(life.withdrawals.usd || 0);
      document.getElementById('flowSince').textContent = df ? (df + (dt ? ' to ' + dt : ' onwards')) : flowRange === 'today' ? 'Since 00:00 UTC.' : flowRange === 'all' ? 'All time.' : 'Last ' + flowRange + '.';
      el.innerHTML =
        '<tr><td>Deposits</td><td class="num">' + j.deposits.count + '</td><td class="num">' + money(j.deposits.usd) + '</td></tr>' +
        '<tr><td>Withdrawals</td><td class="num">' + j.withdrawals.count + '</td><td class="num">' + money(j.withdrawals.usd) + '</td></tr>' +
        '<tr><td>Net</td><td></td><td class="num">' + money(net) + '</td></tr>' +
        '<tr><td><b>Lifetime deposits</b></td><td class="num">' + (life.deposits.count || 0) + '</td><td class="num">' + money(life.deposits.usd || 0) + '</td></tr>' +
        '<tr><td><b>Lifetime withdrawals</b></td><td class="num">' + (life.withdrawals.count || 0) + '</td><td class="num">' + money(life.withdrawals.usd || 0) + '</td></tr>' +
        '<tr><td><b>Lifetime net</b></td><td></td><td class="num">' + money(ln) + '</td></tr>';
    } catch (_) { el.innerHTML = '<tr><td colspan="3" class="empty">Could not load.</td></tr>'; }
  }

  async function loadTreasury(){
    var el = document.getElementById('treRows');
    try {
      var r = await fetch('/admin/treasury', { headers: h() });
      var j = await r.json().catch(function(){ return {}; });
      if (!r.ok) { el.innerHTML = '<tr><td colspan="2" class="empty">' + (j.error || 'Failed.') + '</td></tr>'; return; }
      document.getElementById('treAddr').textContent = j.address;
      el.innerHTML =
        '<tr><td>USDC on chain</td><td class="num">' + money(j.usdc) + '</td></tr>' +
        '<tr><td>SOL on chain</td><td class="num">' + (Number(j.lamports) / 1e9).toFixed(4) + '</td></tr>' +
        '<tr><td>SOL value</td><td class="num">' + money(j.solUsd) + '</td></tr>' +
        '<tr><td>Paper</td><td class="num">' + money(j.paper || 0) + '</td></tr>' +
        '<tr><td>Ledger assets</td><td class="num">' + money(j.assets) + '</td></tr>' +
        '<tr><td>Cover</td><td class="num"' + (Number(j.cover) < 0 ? ' style="color:#e5484d"' : '') + '>' + (j.cover == null ? '-' : money(j.cover)) + '</td></tr>' +
        '<tr><td>Liabilities</td><td class="num">' + money(j.liabilities) + '</td></tr>' +
        '<tr><td>Margin</td><td class="num">' + money(j.margin) + '</td></tr>';
    } catch (_) { el.innerHTML = '<tr><td colspan="2" class="empty">Could not load.</td></tr>'; }
  }
  document.getElementById('gateGo').onclick = unlock;
  document.getElementById('tok').addEventListener('keydown', function(e){ if (e.key === 'Enter') unlock(); });
  document.getElementById('lock').onclick = function(){
    localStorage.removeItem('admin_token');
    token = '';
    panel.classList.add('hide');
    gate.classList.remove('hide');
  };

  if (token) unlock();
})();
