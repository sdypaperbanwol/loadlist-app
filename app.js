(function () {
  var L = window.Logic, N = window.Net, SITES = L.SITES;
  var $ = function (id) { return document.getElementById(id); };
  var KEY_IVL = 'loadlistInterval', IVL_OPTS = [60, 120, 180, 300];
  var KEY = 'loadlistCfg', KEY_SITE = 'loadlistSite', KEY_OK = 'loadlistUnlocked', KEY_SITES = 'loadlistSites', KEY_ALL = 'loadlistAll';
  var APP_VERSION = 4;
  var SWITCH_URL = 'https://raw.githubusercontent.com/sdypaperbanwol/loadlist-switch/main/status.json';
  var KEYHASH = 194154734;   // 마스터키 확인용 (간단한 잠금일 뿐 보안 장치는 아님)
  var state = { rep: null, busy: false, req: 0, site: 'banwol', view: 'grade', gSel: null, whSel: 'main', timer: null, unlocked: false, prevTab: 'prod', lockMode: 'start', guardOk: 0, booted: false, scale: null, scaleErr: '', data: { banwol: null, sihwa: null }, stockSite: 'banwol', all: false, lastFetch: 0, cool: null };

  function hashKey(s) { var x = 5381; for (var i = 0; i < s.length; i++) x = ((x << 5) + x + s.charCodeAt(i)) | 0; return x; }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }
  function S() { return SITES[state.site]; }

  function el(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') e.className = attrs[k];
      else if (k === 'text') e.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    });
    var add = function (c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) { c.forEach(add); return; }
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    };
    for (var i = 2; i < arguments.length; i++) add(arguments[i]);
    return e;
  }

  // ───────── 설정 ─────────
  function loadCfg() { try { return JSON.parse(lsGet(KEY) || '{}'); } catch (e) { return {}; } }
  function saveCfg(cfg) { lsSet(KEY, JSON.stringify(cfg)); }
  var SC_FIELDS = [['banwol', 'Bw'], ['sihwa', 'Sh']];      // scale 설정 칸: 공장별 주소·아이디·비밀번호 (id: sc<Bw|Sh><Url|Id|Pw>)
  function scKeys() { var o = []; SC_FIELDS.forEach(function (p) { ['url', 'id', 'pw'].forEach(function (k) { o.push(['scale_' + p[0] + '_' + k, 'sc' + p[1] + k.charAt(0).toUpperCase() + k.slice(1)]); }); }); return o; }
  function readForm() {
    var f = { tms_id: $('tmsId').value.trim(), tms_pw: $('tmsPw').value.trim(), scm_id: $('scmId').value.trim(), scm_pw: $('scmPw').value.trim() };
    scKeys().forEach(function (k) { f[k[0]] = $(k[1]).value.trim(); });
    f.relay_url = $('rlUrl').value.trim(); f.relay_key = $('rlKey').value.trim();
    return f;
  }
  // 화면에 보여줄 공장 (설정 탭에서 선택, 기본은 전부). 조회는 선택과 상관없이 전부 한다
  function enabledSites() {
    var v; try { v = JSON.parse(lsGet(KEY_SITES) || 'null'); } catch (e) { v = null; }
    v = Array.isArray(v) ? v.filter(function (x) { return SITES[x]; }) : [];
    var all = Object.keys(SITES);
    v = all.filter(function (x) { return v.indexOf(x) >= 0; });      // 항상 반월 → 시화 → (대양) 순서
    return v.length ? v : all;
  }
  function stockOn(id) { var d = state.data[id]; return !(d && d.rep && d.rep.noStock); }
  function ensureStockSite() { var en = enabledSites(); if (en.indexOf(state.stockSite) < 0) { state.stockSite = en[0]; state.gSel = null; } }
  // scale 주소·아이디·비밀번호를 (한 공장이라도) 다 입력했을 때만 '계근' 탭을 보여줌
  function scaleOn(f) { return SC_FIELDS.some(function (p) { return !!(f['scale_' + p[0] + '_url'] && f['scale_' + p[0] + '_id'] && f['scale_' + p[0] + '_pw']); }); }
  function updateScaleTab() {
    var on = scaleOn(readForm()), b = document.querySelector('nav button[data-tab="raw"]');
    if (b) b.style.display = on ? '' : 'none';
    if (!on && activeTab() === 'raw') showTab('prod');
  }
  function hasCreds(f) { return !!(f.tms_id && f.tms_pw && f.scm_id && f.scm_pw); }
  function isWeb() { return !window.Capacitor && !/^(127\.0\.0\.1|localhost)$/.test(location.hostname); }      // 폰 앱(APK)도 PC exe도 아닌 일반 웹

  // ───────── 탭 ─────────
  function activeTab() { return document.querySelector('.tab.active').id.replace('tab-', ''); }
  function showTab(name) {
    var cur = activeTab();
    if (name === 'settings' && cur !== 'settings') state.prevTab = cur;
    if (name !== 'settings') { /* 계정 화면을 벗어나면 입력칸은 그대로 두되 다시 열 때 마스터키를 묻는다 */ }
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.id === 'tab-' + name); });
    document.querySelectorAll('nav button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === name); });
  }

  // ───────── 원격 중지 스위치 (읽지 못하면 열리지 않음) ─────────
  function blockGuard(title, msg, retry) {
    $('guardT').textContent = title; $('guardM').textContent = msg;
    $('guardBtn').style.display = retry ? '' : 'none';
    $('guard').style.display = 'flex';
  }
  async function guardCheck(maxAge) {
    if (maxAge && Date.now() - state.guardOk < maxAge) return true;
    var st;
    try { st = await N.getJson(SWITCH_URL); }
    catch (e0) {
      try { await new Promise(function (r) { setTimeout(r, 1500); }); st = await N.getJson(SWITCH_URL); }      // 일시적인 끊김이면 한 번 더
      catch (e) { st = undefined; }
    }
    if (st === undefined) { state.guardOk = 0; blockGuard('연결을 확인할 수 없습니다', '사용 가능 여부를 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.', true); return false; }
    if (!st || typeof st !== 'object') { state.guardOk = 0; blockGuard('연결을 확인할 수 없습니다', '사용 가능 여부를 확인하지 못했습니다. 다시 시도해 주세요.', true); return false; }
    if (st.enabled === false) { state.guardOk = 0; blockGuard('사용이 중지되었습니다', st.message || '관리자에게 문의해 주세요.', true); return false; }
    if (Number(st.minVersion) > APP_VERSION) { state.guardOk = 0; blockGuard('새 버전이 필요합니다', st.message || '새 버전을 설치한 뒤 사용해 주세요.', true); return false; }
    state.guardOk = Date.now(); $('guard').style.display = 'none';
    return true;
  }
  async function boot() {
    if (!(await guardCheck(0))) return;
    if (state.booted) return;
    state.booted = true;
    if (lsGet(KEY_OK) === '1') start(); else { $('lock').style.display = 'flex'; setTimeout(function () { $('lockIn').focus(); }, 50); }
  }

  // ───────── 조회 ─────────
  function setStatus(msg, err) { var s = $('status'); s.textContent = msg; s.className = 'status' + (err ? ' err' : ''); }
  function setStamp(t) { $('stamp').textContent = t || ''; }
  function use(id) {   // 지금 보는 공장 데이터를 state.rep/scale에 연결
    state.site = id;
    var d = state.data[id] || {};
    state.rep = d.rep || null; state.scale = d.scale || null; state.scaleErr = d.scaleErr || '';
  }
  function setBusy(on) {
    var b = $('btnFetch'); b.disabled = on;
    if (on) { b.textContent = ''; b.appendChild(el('span', { class: 'spin' })); b.appendChild(document.createTextNode('조회 중')); }
    else b.textContent = '조회';
  }
  function getIvl() { var v = parseInt(lsGet(KEY_IVL), 10); return IVL_OPTS.indexOf(v) >= 0 ? v : 60; }   // 조회 간격(초), 기본 1분
  function fmtLeft(n) { return n >= 60 ? Math.floor(n / 60) + ':' + ('0' + (n % 60)).slice(-2) : String(n); }
  function startCooldown() {   // 조회 후 설정한 간격 동안은 다시 누를 수 없음
    if (state.cool) clearInterval(state.cool);
    var b = $('btnFetch');
    var tick = function () {
      var left = getIvl() - Math.floor((Date.now() - state.lastFetch) / 1000);
      if (left <= 0) { clearInterval(state.cool); state.cool = null; b.disabled = false; b.textContent = '조회'; return; }
      b.disabled = true; b.textContent = '조회 (' + fmtLeft(left) + ')';
    };
    tick(); state.cool = setInterval(tick, 1000);
  }
  var emsg = function (e) { return (e && e.message) || String(e); };

  async function doFetch(force) {
    if (!state.unlocked || (state.busy && !force)) return;
    if (!force && Date.now() - state.lastFetch < getIvl() * 1000) return;
    if (!(await guardCheck(20000))) return;
    var f = readForm();
    if (!hasCreds(f)) { showTab('settings'); setStatus('TMS와 SCM의 아이디·비밀번호를 모두 입력해 주세요.', true); return; }
    Object.assign(N.creds, f);
    if (isWeb()) {
      if (!f.relay_url || !f.relay_key) { showTab('settings'); setStatus('웹에서는 중계기 주소와 비밀키가 필요합니다.', true); return; }
      N.relay.url = f.relay_url; N.relay.key = f.relay_key;
    }
    var sig = [f.tms_id, f.tms_pw, f.scm_id, f.scm_pw].concat(scKeys().map(function (k) { return f[k[0]]; })).join('\u0001');
    if (state.credSig !== sig) { N.resetSessions(); state.credSig = sig; }      // 계정이 바뀌면 새로 로그인
    var my = ++state.req;
    state.busy = true; setBusy(true); setStatus('반월·시화 조회 중…'); setStamp('');
    var ids = ['banwol', 'sihwa'], errs = [];
    try { await N.tmsLogin(); } catch (e) { errs.push('TMS: ' + emsg(e)); }
    var orders = {}, scales = {}, stocks = {}, moves = {};
    if (!errs.length) {
      await Promise.all(ids.map(async function (id) {
        var rs = await Promise.allSettled([N.fetchOrders(SITES[id]), N.fetchScale(SITES[id])]);
        orders[id] = rs[0]; scales[id] = rs[1];
      }));
      for (var i = 0; i < ids.length; i++) {      // SCM 로그인이 겹치지 않게 공장별로 차례로
        try { stocks[ids[i]] = { ok: true, v: await N.fetchStock(SITES[ids[i]]) }; } catch (e) { stocks[ids[i]] = { ok: false, e: e }; }
        try { moves[ids[i]] = { ok: true, v: await N.fetchMoves(SITES[ids[i]]) }; } catch (e) { moves[ids[i]] = { ok: false, e: e }; }
      }
    }
    if (my !== state.req) return;
    state.busy = false; state.lastFetch = Date.now(); startCooldown();
    ids.forEach(function (id) {
      if (!orders[id]) return;
      var prev = state.data[id] || {}, d = { rep: prev.rep, scale: prev.scale, scaleErr: '', moves: prev.moves, movesErr: '' }, nm = SITES[id].name;
      var mv = moves[id];
      if (mv && mv.ok) d.moves = mv.v; else if (mv) { d.movesErr = emsg(mv.e); errs.push(nm + ' 이동: ' + d.movesErr); }
      var o = orders[id], st = stocks[id], sc = scales[id];
      if (o.status === 'rejected') errs.push(nm + ' TMS: ' + emsg(o.reason));
      if (!st.ok) errs.push(nm + ' SCM: ' + emsg(st.e));
      else if (st.v && st.v.truncated && st.v.truncated.length) errs.push(nm + ' SCM: 재고 줄 수가 많아 일부가 빠졌을 수 있습니다 (창고 ' + st.v.truncated.join(', ') + ')');
      if (o.status === 'fulfilled' && st.ok) { d.rep = L.buildReport(o.value, st.v); if (st.skip) d.rep.noStock = true; }
      d.scaleOff = false;
      if (sc.status === 'fulfilled' && sc.value === null) { d.scale = null; d.scaleOff = true; }      // scale 설정이 비어 있음 = 기능 끔
      else if (sc.status === 'fulfilled') { d.scale = sc.value; d.scale.at = new Date(); d.scaleErr = sc.value.failed.length ? (sc.value.failed.join(', ') + ' 조회 실패') : ''; }
      else {
        d.scale = null; d.scaleErr = emsg(sc.reason) || '입차 현황을 가져오지 못했습니다';
        if (sc.reason && /^SCALE_/.test(sc.reason.code || '')) errs.push(nm + ' ' + emsg(sc.reason));      // 설정·로그인 문제는 맨 위에도 알림
      }
      state.data[id] = d;
    });
    if ($('saveCred').checked) saveCfg(Object.assign({}, f, { save: true }));
    var d0 = new Date(), hm = ('0' + d0.getHours()).slice(-2) + ':' + ('0' + d0.getMinutes()).slice(-2);
    if (errs.length) { setStamp(hm + ' 조회'); setStatus('일부 실패: ' + errs.join('  /  '), true); } else { setStamp(hm + ' 조회 완료'); setStatus(''); }
    renderAll();
    if (activeTab() === 'settings') showTab('prod');
  }

  // ───────── 공통 그리기 ─────────
  function chip(text, cls) { return el('span', { class: 'chip ' + (cls || ''), text: text }); }
  function renderAll() { ensureStockSite(); use(state.stockSite); renderLabels(); renderOrders(); renderMoveTab(); renderGateTab(); renderStock(); }

  // ───────── 공장 선택 버튼 줄 (출하·계근·제품 재고 공통, 하나만 선택. PC에는 '전체'도 있음) ─────────
  function isPC() { return !!(window.matchMedia && window.matchMedia('(min-width:820px)').matches); }
  function shownSites() {      // 지금 화면에 보여줄 공장
    var en = enabledSites();
    if (state.all && isPC() && en.length > 1) return en;
    return [en.indexOf(state.stockSite) >= 0 ? state.stockSite : en[0]];
  }
  function orderCount(id) { var d = state.data[id]; return d && d.rep ? d.rep['차량'].reduce(function (n, v) { return n + v['오더'].length; }, 0) : null; }
  function moveCount(id) { var d = state.data[id]; return d && d.moves ? d.moves.length : null; }
  function gateTotal(id) { var g = gateCounts(id); return g ? g.prodN + g.raw + g.sub + g.wait : null; }
  function renderSegs() {
    var en = enabledSites();
    [['segProd', orderCount], ['segMove', moveCount], ['siteSeg', null], ['segRaw', gateTotal]].forEach(function (p) {
      var box = $(p[0]); if (!box) return; box.textContent = '';
      box.style.display = en.length > 1 ? '' : 'none';
      en.forEach(function (id) {
        var n = p[1] ? p[1](id) : null;
        var on = p[0] === 'siteSeg' ? id === state.stockSite : (!state.all || !isPC()) && id === shownSites()[0];
        box.appendChild(el('button', { class: on ? 'on' : '', text: SITES[id].name + (n === null ? '' : ' (' + n + ')'), onclick: function () { setSite(id); } }));
      });
      if (p[0] !== 'siteSeg' && isPC() && en.length > 1) box.appendChild(el('button', { class: state.all ? 'on' : '', text: '전체', onclick: function () { setAll(); } }));
    });
  }

  function renderLabels() {
    var s = S();
    $('legendTxt').textContent = '노란 줄 = 재고 부족 · 줄을 누르면 해당 배차를 볼 수 있습니다';
    $('only2Lbl').textContent = s.ext.short + '만';
    var en = enabledSites();
    $('siteBw').checked = en.indexOf('banwol') >= 0; $('siteSh').checked = en.indexOf('sihwa') >= 0;
    renderSegs();
  }

  // 입차 중인 차 대수 (제품·원료·부자재)
  function gateCounts(id) {
    var d = state.data[id], sc = d && d.scale;
    if (!sc) return null;
    var prod = 0, sub = 0;
    sc.prodIn.forEach(function (g) { if (/부자재/.test(g.kind || '')) sub++; else prod++; });
    return { prod: prod, prodN: (sc.prod || []).length, raw: sc.rawIn.length, sub: sub, wait: sc.arrival.length };
  }
  // ───────── 아래에서 올라오는 상세 ─────────
  function openSheet(title, sub, nodes) {
    var b = $('sheetBody'); b.textContent = '';
    b.appendChild(el('div', { class: 'sh-t', text: title }));
    if (sub) b.appendChild(el('div', { class: 'sh-s', text: sub }));
    nodes.forEach(function (n) { if (n) b.appendChild(n); });
    $('sheet').hidden = false;
  }
  function closeSheet() { $('sheet').hidden = true; use(state.stockSite); }
  // 제품 카드: 누른 자리에서 아래로 펼침 (하나만 열림, 다시 누르면 접힘)
  function closeInline() {
    document.querySelectorAll('.inl').forEach(function (n) { n.parentNode && n.parentNode.removeChild(n); });
    document.querySelectorAll('.card2.open').forEach(function (c) { c.classList.remove('open'); });
    use(state.stockSite);
  }
  function openInline(card, id, v, o) {
    use(id);
    var l3 = card.querySelector('.l3');           // 머리줄의 거래처가 잘렸거나 태그가 숨겨졌을 때만 펼친 칸에 보조 줄을 둠
    o._needSub = !!((l3 && l3.scrollWidth > l3.clientWidth + 1) || (o._tags && o._tags.length > 2));
    var box = el('div', { class: 'inl s-' + id });
    card.classList.add('open');
    card.parentNode.insertBefore(box, card.nextSibling);
    orderSheet(v['차량'], o, box);
    return box;
  }
  function cardOf(id, o) {
    var list = document.querySelectorAll('#orders .card2'), k = id + '|' + o['주문번호'];
    for (var i = 0; i < list.length; i++) if (list[i].getAttribute('data-ord') === k) return list[i];
    return null;
  }
  function toggleInline(card, id, v, o) {
    var nx = card.nextSibling, wasOpen = !!(nx && nx.classList && nx.classList.contains('inl'));
    closeInline();
    if (wasOpen) return;
    var pc = o._pair && shownSites().indexOf(o._pair.id) >= 0 ? cardOf(o._pair.id, o._pair.o) : null;   // 전체 보기에서 합짐이면 짝 카드도 같이 펼침
    var pbox = pc ? openInline(pc, o._pair.id, o._pair.v, o._pair.o) : null;
    var box = openInline(card, id, v, o);
    try {
      if (!pbox) { box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
      var r1 = { t: Math.min(card.getBoundingClientRect().top, pc.getBoundingClientRect().top), b: Math.max(box.getBoundingClientRect().bottom, pbox.getBoundingClientRect().bottom) };
      var H = window.innerHeight, dy = 0;
      if (r1.b - r1.t <= H - 20) { if (r1.t < 10) dy = r1.t - 10; else if (r1.b > H - 10) dy = r1.b - H + 10; }
      else dy = card.getBoundingClientRect().top - 10;
      if (dy) window.scrollBy({ top: dy, behavior: 'smooth' });
    } catch (e) {}
  }
  function showDetail(title, sub, nodes, host) {
    if (!host) { openSheet(title, sub, nodes); return; }
    host.textContent = '';                       // 카드 머리가 곧 제목: 제목·접기 버튼 없이 표만 붙임 (머리를 누르면 접힘)
    if (sub) host.appendChild(el('div', { class: 'sh-s', text: sub }));
    nodes.forEach(function (n) { if (n) host.appendChild(n); });
  }

  function usersOf(id) {
    var out = [];
    state.rep['차량'].forEach(function (v) {
      v['오더'].forEach(function (o) {
        o['품목'].forEach(function (i) {
          var p = L.parseItemParts(i.key);
          if (p[1] + '|' + p[2] === id && i['남음'] > 0) out.push({ car: v['차량'], o: o, i: i });
        });
      });
    });
    return out;
  }

  function vlist(us, withCar) {
    return el('div', { class: 'vlist' }, us.map(function (u) {
      return el('div', { class: 'vrow' },
        el('div', { class: 'vl' }, el('b', { text: u.car || '미배차' }), u.o['납품처'] && el('span', { text: u.o['납품처'] })),
        el('div', { class: 'vc', text: u.i['남음'] + '롤' }));
    }));
  }

  function last4(c) { var d = String(c || '').replace(/\D+/g, ''); return d.slice(-4); }
  function gateOf(car, id) {
    var d = state.data[id || state.site], sc = d && d.scale;
    if (!sc || !car) return null;
    var k = last4(car), n = 0, hit = null;
    sc.prodIn.forEach(function (g) { if (g.car === k && !/부자재/.test(g.kind || '')) { n++; hit = g; } });
    return n === 1 ? hit : (n > 1 ? { car: k, time: '', multi: true } : null);
  }
  function numKg(n) { return Math.round(n).toLocaleString('ko-KR'); }
  function kgText(n) { return n ? Math.round(n).toLocaleString('ko-KR') + 'kg' : ''; }

  function orderSheet(car, o, host) {
    var site = S(), sp = site.main.short, xp = site.ext.short, und = o.dispatched === false, sk = stockOn(state.site);
    var sp_ = 0, sm = 0, sf = 0, ss = 0, sdone = 0, sel = null;
    var rb = el('div');
    var getRolls = async function (force) {
      if (o._rolls && !force && Date.now() - o._rollsAt < 60000) return o._rolls;
      o._rolls = await N.fetchLoadRolls(site, o); o._rollsAt = Date.now(); return o._rolls;
    };
    var showRolls = async function (key) {
      rb.textContent = '';
      rb.appendChild(el('div', { class: 'sh-none', text: '롤 목록을 불러오는 중…' }));
      var list;
      try { list = await getRolls(false); }
      catch (e) {
        rb.textContent = '';
        rb.appendChild(el('div', { class: 'sh-none', text: emsg(e) }));
        rb.appendChild(el('button', { class: 'wide', text: '다시 시도', onclick: function () { o._rolls = null; showRolls(key); } }));
        return;
      }
      rb.textContent = '';
      var rows = key ? list.filter(function (r) { return r.key === key; }) : list;
      if (!rows.length) { rb.appendChild(el('div', { class: 'sh-none', text: '조회된 롤이 없습니다.' })); return; }
      var by = {}, order = [];
      rows.forEach(function (r) { if (!by[r.key]) { by[r.key] = []; order.push(r.key); } by[r.key].push(r); });
      var wrap = el('div', { class: 'rolls' });
      order.forEach(function (k) {
        var want = 0; o['품목'].forEach(function (i) { if (i.key === k) want += i['롤']; });
        wrap.appendChild(el('div', { class: 'rl-h' }, el('span', { text: k }), el('span', { text: by[k].length + (want ? '/' + want : '') + '롤' })));
        by[k].forEach(function (r) { wrap.appendChild(el('div', { class: 'rl-r' }, el('b', { text: r.lot }), el('span', { text: kgText(r.kg) }), el('span', { class: 't', text: r.time }))); });
      });
      rb.appendChild(wrap);
      if (!key) {
        var total = o['품목'].reduce(function (a, i) { return a + i['상차']; }, 0);
        if (total !== list.length) rb.appendChild(el('div', { class: 'sh-warn', text: 'TMS 상차 수량(' + total + '롤)과 롤번호 목록(' + list.length + '롤)이 다릅니다. 잠시 후 다시 확인해 주세요.' }));
      }
    };

    var extSet = {}; site.ext.whs.forEach(function (w) { extSet[w] = 1; });
    var t = el('table', { class: 'mini' });
    t.appendChild(el('thead', null, el('tr', null, ['품목', '계획', und && sk ? sp + ' 재고' : sp, und && sk ? xp + ' 재고' : xp, ''].map(function (h) { return el('th', { text: h }); }))));
    var tb = el('tbody'), cells = [], needBy = {}, stkBy = {};
    var setCell = function (td, cnt, stk) {      // 윗줄: 실은 롤 수 / 아랫줄: 서버가 준 현재 재고 (괄호)
      td.textContent = '';
      td.appendChild(document.createTextNode(cnt));
      if (stk != null) td.appendChild(el('span', { class: 'stk', text: '(' + stk + ')' }));
    };
    var remainTxt = function (i) {        // 재고 숫자만 알려줌 (어디서 실을지는 정하지 않음)
      var s2 = '재고 ' + sp + ' ' + i['본창고총'] + ' · ' + xp + ' ' + i['2공장총'];
      if (i['본창고총'] + i['2공장총'] < i['남음']) s2 += ' · 재고 부족';
      return s2;
    };
    o['품목'].forEach(function (i) {
      sp_ += i['롤']; sdone += i['상차']; needBy[i.key] = (needBy[i.key] || 0) + i['남음']; stkBy[i.key] = i['본창고총'] + i['2공장총'];
      var fin = i['남음'] <= 0, canRoll = !und && i['상차'] > 0;
      var state_ = fin ? ['완료', 'fin'] : (i['상차'] > 0 ? ['상차 ' + i['상차'] + '/' + i['롤'], 'mid'] : ['', '']);
      var nm = el('td', { class: 'l' }, i.key,
        !und && state_[0] ? el('span', { class: 'sub ' + state_[1], text: state_[0] }) : null,
        null);
      var c3, c4;
      if (und) {
        c3 = el('td', { text: sk ? String(dash(i['본창고총'])) : '-' });
        c4 = el('td', { text: sk ? String(dash(i['2공장총'])) : '-' });
      } else {
        c3 = el('td'); c4 = el('td');
        var s3 = sk ? i['본창고총'] : null, s4 = sk ? i['2공장총'] : null;
        setCell(c3, i['상차'] > 0 ? '…' : '-', s3); setCell(c4, i['상차'] > 0 ? '…' : '-', s4);
        cells.push({ key: i.key, c3: c3, c4: c4, has: i['상차'] > 0, s3: s3, s4: s4 });
      }
      var tr = el('tr', { class: (fin ? 'fin ' : '') + (canRoll ? 'clk' : '') }, nm, el('td', { text: String(i['롤']) }), c3, c4, el('td', { class: 'star', text: sk && i['2공장필수'] ? '*' : '' }));
      if (canRoll) tr.addEventListener('click', function () {
        if (sel) sel.classList.remove('sel'); sel = tr; tr.classList.add('sel'); showRolls(i.key);
      });
      tb.appendChild(tr);
    });
    var tot3 = el('td', { class: 'b', text: '' }), tot4 = el('td', { class: 'b', text: '' });
    tb.appendChild(el('tr', { class: 'sum' }, el('td', { class: 'b l', text: '합계' }), el('td', { class: 'b', text: String(sp_) }), tot3, tot4, el('td', { class: 'star' })));
    var kg3 = el('td', { class: 'kgc', text: '' }), kg4 = el('td', { class: 'kgc', text: '' });
    var kgTr = el('tr', { class: 'sum kgr' }, el('td', { class: 'l kgc', text: '상차 kg' }), el('td'), kg3, kg4, el('td'));
    kgTr.style.display = 'none'; tb.appendChild(kgTr);
    t.appendChild(tb);
    // 실제로 실은 롤을 창고별로 세어서 채움 (시트가 열리면 바로 조회)
    var fillCounts = function (list) {
      var tm = 0, tf = 0, km = 0, kf = 0;
      cells.forEach(function (c) {
        if (!c.has) return;
        var m = 0, f = 0;
        list.forEach(function (r) { if (r.key === c.key) { if (extSet[r.wh]) { f++; kf += r.kg || 0; } else { m++; km += r.kg || 0; } } });
        tm += m; tf += f;
        setCell(c.c3, m ? String(m) : '-', c.s3); setCell(c.c4, f ? String(f) : '-', c.s4);
        if (f) c.c4.className = 'f2';
      });
      tot3.textContent = tm ? String(tm) : '-'; tot4.textContent = tf ? String(tf) : '-';
      if (tm + tf > 0) { kg3.textContent = km ? numKg(km) : '-'; kg4.textContent = kf ? numKg(kf) : '-'; kgTr.style.display = ''; }
    };
    if (!und && sdone > 0) {
      getRolls(false).then(fillCounts).catch(function (e) {
        cells.forEach(function (c) { if (c.has) { setCell(c.c3, '?', c.s3); setCell(c.c4, '?', c.s4); } });
        rb.textContent = '';
        rb.appendChild(el('div', { class: 'sh-none', text: '롤 목록을 불러오지 못했습니다 — ' + emsg(e) }));
      });
    }
    var nodes = [];
    if (o.dups && o.dups.length) nodes.push(el('div', { class: 'sh-warn', text: '같은 품목이 2줄 이상 들어 있습니다 — ' + o.dups.map(function (d) { return d.key + ' (' + d.qtys.join('롤 + ') + '롤 = ' + d.qtys.reduce(function (a, b) { return a + b; }, 0) + '롤)'; }).join(', ') + '. 하나로 합쳐서 다시 오더가 필요합니다.' }));
    if (und) nodes.push(el('div', { class: 'sh-none', style: 'padding:6px 0 0;text-align:left', text: sk ? '배차되지 않은 오더입니다. 아래 숫자는 지금 있는 재고 기준입니다.' : '배차되지 않은 오더입니다.' }));
    if (o._pair && shownSites().indexOf(o._pair.id) < 0) {      // 두 공장이 같이 보이는 전체 보기에서는 짝이 같이 열리므로 줄을 안 둠
      var pr = o._pair, pp = 0, pd = 0;
      pr.o['품목'].forEach(function (i) { pp += i['롤']; pd += i['상차']; });
      var pk = pr.o['품목'].slice(0, 2).map(function (i) { return i.key; }).join(', ') + (pr.o['품목'].length > 2 ? ' 외 ' + (pr.o['품목'].length - 2) : '');
      nodes.push(el('div', { class: 'pairln', onclick: function () { jumpToOrder(pr.id, pr.o); } },
        el('span', { text: '짝 · ' + SITES[pr.id].name + ' ' + pk + ' ' + pp + '롤 (' + pd + '/' + pp + ')' }), el('b', { text: '보기 ↗' })));
    }
    nodes.push(t);
    Object.keys(needBy).forEach(function (k) { ss += Math.max(needBy[k] - stkBy[k], 0); });
    if (sk && ss > 0) nodes.push(el('div', { class: 'sh-warn', text: '재고 ' + ss + '롤 부족 (모든 창고를 합쳐도 모자랍니다)' }));
    if (sk && o['2공장필수있음']) nodes.push(el('div', { class: 'sh-star', text: '* ' + sp + ' 재고만으로는 부족해 ' + xp + '에서 상차해야 하는 품목' }));
    if (!und) {
      if (sdone > 0) {
        nodes.push(el('div', { class: 'rhint', text: sp + '·' + xp + ' 숫자는 실제로 실은 롤 수, (괄호)는 서버가 알려준 현재 재고입니다. 품목 줄을 누르면 롤번호가 나옵니다.' }));
        nodes.push(el('button', { class: 'sm', text: '전체 롤번호 보기 (' + sdone + '롤)', onclick: function () { if (sel) { sel.classList.remove('sel'); sel = null; } showRolls(null); } }));
      } else nodes.push(el('div', { class: 'rhint', text: '아직 상차된 롤이 없습니다.' }));
      nodes.push(rb);
    }
    var g = gateOf(car, state.site);
    var sub = [o['납품처'], (o._tags || []).join(' · ')].filter(Boolean).join(' · ');
    if (host && !o._needSub) sub = '';
    showDetail(und ? '차량 미정' : car + ' · ' + o['상태'], sub, nodes, host);
  }

  function stockSheet(id) {
    var rec = state.rep['재고맵'][id], parts = id.split('|'), us = usersOf(id), nodes = [];
    var need = us.reduce(function (s, u) { return s + u.i['남음']; }, 0);
    if (rec) {
      var sp = S().main.short, xl = S().ext.short, sum = '재고  ' + sp + ' ' + rec['본창고'] + ' · ' + xl + ' ' + rec['2공장'] + (need > 0 ? '  ·  필요 ' + need + '롤' : '');
      nodes.push(el('div', { class: 'sh-h', text: sum }));
      if (need > 0 && rec['본창고'] + rec['2공장'] < need) nodes.push(el('div', { class: 'sh-warn', text: '재고 ' + (need - rec['본창고'] - rec['2공장']) + '롤 부족 (모든 창고를 합쳐도 모자랍니다)' }));
      else if (rec['본창고'] === 0 && rec['2공장'] > 0) nodes.push(el('div', { class: 'sh-none', text: sp + '에는 없고 ' + xl + '에만 있는 지폭입니다.' }));
    }
    if (us.length) {
      nodes.push(el('div', { class: 'sh-h', text: '오늘 싣는 오더 ' + us.length + '건 · 남은 ' + need + '롤' }));
      nodes.push(vlist(us));
    } else nodes.push(el('div', { class: 'sh-none', text: '오늘 이 지폭을 싣는 오더가 없습니다.' }));
    var wh = rec ? Object.keys(rec.extBy || {}) : [];
    if (wh.length) {
      var names = S().ext.names || {};
      nodes.push(el('div', { class: 'sh-h', text: '외부 위치' }));
      nodes.push(tbl(['창고', '롤'], wh.sort().map(function (w) { return { cells: [{ t: names[w] || w }, rec.extBy[w]] }; })));
    }
    openSheet(parts[0] + ' · ' + parts[1] + 'mm', '', nodes);
  }

  // ───────── 배차 (반월·시화 2열, 카드는 4줄 고정) ─────────
  function rawTag(id, car) {      // 같은 차가 원료·부자재로도 들어와 있으면 표시 (한 대만 맞을 때). 두 공장의 계근을 모두 봄
    if (!car) return '';
    var k = last4(car), hits = [];
    Object.keys(state.data).forEach(function (sid) {
      var d = state.data[sid], sc = d && d.scale;
      if (!sc) return;
      var pre = sid === id ? '' : (SITES[sid] ? SITES[sid].name : sid) + ' ';
      (sc.arrival || []).forEach(function (g) { if (g.car === k) hits.push(pre + '원료 대기'); });
      (sc.rawIn || []).forEach(function (g) { if (g.car === k) hits.push(pre + '원료 하차'); });
      (sc.prodIn || []).forEach(function (g) { if (g.car === k && /부자재/.test(g.kind || '')) hits.push(pre + '부자재 입차'); });
    });
    return hits.length === 1 ? hits[0] : '';
  }
  // ───────── 합짐 번호·짝 (두 공장 목록에서 같은 주문번호를 찾아 같은 번호를 매김) ─────────
  function pnMark(n) { return n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : '(' + n + ')'; }
  function buildPairs() {
    var by = {};
    ['banwol', 'sihwa'].forEach(function (id) {
      var d = state.data[id], rep = d && d.rep;
      if (!rep) return;
      rep['차량'].forEach(function (v) { v['오더'].forEach(function (o) {
        o._pn = 0; o._pair = null;
        if (!o['합짐'] || !o['주문번호']) return;
        (by[o['주문번호']] = by[o['주문번호']] || {})[id] = { id: id, v: v, o: o };
      }); });
    });
    var keys = Object.keys(by).filter(function (k) { return by[k].banwol && by[k].sihwa; }).sort(), n = 0;
    keys.forEach(function (k) {
      n++; var a = by[k].banwol, b = by[k].sihwa;
      a.o._pn = b.o._pn = n; a.o._pair = b; b.o._pair = a;
    });
  }
  function jumpToOrder(id, o) {
    closeInline();
    if (shownSites().indexOf(id) < 0) setSite(id);      // 상대 공장이 안 보이면 그 공장으로 전환
    var hit = cardOf(id, o);
    if (!hit) return;
    hit.scrollIntoView({ block: 'center', behavior: 'smooth' });
    hit.classList.add('flash'); setTimeout(function () { hit.classList.remove('flash'); }, 1800);
  }
  var SHORT = { '상차완료': '완료' };
  var dash = function (n) { return n > 0 ? n : '-'; };
  function tbl(heads, rows, cls) {
    var t = el('table', { class: 'mini ' + (cls || '') });
    t.appendChild(el('thead', null, el('tr', null, heads.map(function (h) { return el('th', { text: h }); }))));
    var tb = el('tbody');
    rows.forEach(function (r) {
      tb.appendChild(el('tr', { class: r.cls || '' }, r.cells.map(function (c) {
        var o = (typeof c === 'object') ? c : { t: c };
        return el('td', { class: o.c || '', text: o.t == null ? '' : String(o.t) });
      })));
    });
    t.appendChild(tb); return t;
  }

  function orderCard(id, v, o) {
    var und = o.dispatched === false, dup = o.dups && o.dups.length > 0;
    var g = und ? null : gateOf(v['차량'], id);
    var label = o['상태'];
    if (label === '대기') label = g ? '도착' : '미도착';
    var plan = 0, done = 0;
    o['품목'].forEach(function (i) { plan += i['롤']; done += i['상차']; });
    var pct = plan > 0 ? Math.min(100, Math.round(done / plan * 100)) : 0;
    var col = done >= plan && plan > 0 ? '#16a34a' : done > 0 ? '#f59e0b' : '#d1d5db';
    var tags = [];                                    // 우선순위: 중복 > 입차 > 원료/부자재 > 합짐
    if (dup) tags.push(['품목 중복', 'dup']);
    if (g) tags.push([g.multi ? '입차' : '입차 ' + g.time, 'gate']);
    var rt = und ? '' : rawTag(id, v['차량']); if (rt) tags.push([rt, /부자재/.test(rt) ? 'sub' : 'raw']);
    if (o['합짐']) tags.push([o._pn ? '합짐 ' + pnMark(o._pn) : '합짐', 'hz']);
    o._tags = tags.map(function (t) { return t[0]; });
    var shown = tags.slice(0, 2).map(function (t) { return el('span', { class: 'tg ' + t[1], text: t[0] }); });
    if (tags.length > 2) shown.push(el('span', { class: 'tg more', text: '+' + (tags.length - 2) }));
    return el('div', { class: 'card card2' + (dup ? ' dupcard' : '') + (und ? ' dim' : ''), 'data-ord': id + '|' + (o['주문번호'] || ''), onclick: function () { toggleInline(this, id, v, o); } },
      el('div', { class: 'l1' }, el('span', { class: 'car', text: und ? '차량 미정' : v['차량'] }), el('span', { class: 'badge st-' + label, text: SHORT[label] || label }), shown, el('span', { class: 'l3', text: o['납품처'] || '' }), o['2공장필수있음'] && stockOn(id) ? el('span', { class: 'star', text: '*' }) : null),
      el('div', { class: 'prog' }, el('div', { class: 'bar' }, el('i', { style: 'width:' + pct + '%;background:' + col })), el('span', { style: 'color:' + (done > 0 ? col : 'var(--muted)'), text: done + '/' + plan + '롤' })),
      el('span', { class: 'chev' }));
  }
  function colHead(name, lines) {
    return el('div', { class: 'colhd' }, el('b', { text: name }), lines.filter(Boolean).map(function (t) { return el('span', { class: 'sm', text: t }); }));
  }

  function renderOrders() {
    buildPairs();
    var vis = shownSites();
    var box = $('orders'); box.textContent = ''; box.className = 'cols' + (vis.length === 1 ? ' one' : '');
    $('fnote').style.display = vis.some(stockOn) ? '' : 'none';
    box.style.setProperty('--n', vis.length);
    vis.forEach(function (id) {
      var d = state.data[id], rep = d && d.rep, site = SITES[id];
      var col = el('div', { class: 'col s-' + id });
      box.appendChild(col);
      if (!rep) { col.appendChild(colHead(site.name, [])); col.appendChild(el('div', { class: 'empty', text: '조회를 누르면 표시됩니다.' })); return; }
      var list = [], dispN = 0, undN = 0, dupN = 0;
      rep['차량'].forEach(function (v) { v['오더'].forEach(function (o) {
        list.push({ v: v, o: o });
        if (o.dispatched === false) undN++; else dispN++;
        if (o.dups && o.dups.length) dupN++;
      }); });
      var gk = gateCounts(id), l2 = [];
      if (dupN) l2.push('⚠ 중복 ' + dupN);
      if (gk) l2.push('입차 중 ' + gk.prod + '대');
      col.appendChild(colHead(site.name, ['총 ' + list.length + ' · 배차 ' + dispN + ' · 미배차 ' + undN, l2.join(' · ')]));
      var rk = function (x) { return [x.o.dups && x.o.dups.length ? 0 : 1, x.o.dispatched === false ? 1 : 0, x.o['합짐'] ? 0 : 1]; };
      list.sort(function (a, b) { var A = rk(a), B = rk(b); for (var i = 0; i < 3; i++) if (A[i] !== B[i]) return A[i] - B[i]; return 0; });
      var shown = 0;
      list.forEach(function (x) {
        col.appendChild(orderCard(id, x.v, x.o)); shown++;
      });
      if (!shown) col.appendChild(el('div', { class: 'empty', text: '표시할 배차가 없습니다.' }));
    });
  }

  // ───────── 계근 (scale 서버: 제품·원료·부자재 입차 — 차량번호·입차시각만) ─────────
  function nowMin() { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  function elapsed(t) {
    var m = /^(\d\d):(\d\d)$/.exec(t || ''); if (!m) return '';
    var d = nowMin() - (+m[1] * 60 + +m[2]); if (d < 0) d += 1440;
    return d + '분';
  }
  function prodCars(id) {      // 출하 탭에 배차되어 있는 차량 (뒤 4자리)
    var d = state.data[id], set = {};
    if (d && d.rep) d.rep['차량'].forEach(function (v) { if (v['차량'] && v['오더'].some(function (o) { return o.dispatched !== false; })) set[last4(v['차량'])] = 1; });
    return set;
  }
  function gateRow(g, id, pcs, noTag) {      // 제품 배차: 이 공장 출하에 배차돼 있으면 '제품 배차', 다른 공장이면 '반월 제품 배차'
    var lab = '';
    if (!noTag && pcs) {
      if (pcs[id] && pcs[id][g.car]) lab = '제품 배차';
      else Object.keys(pcs).some(function (sid) { if (sid !== id && pcs[sid] && pcs[sid][g.car]) { lab = (SITES[sid] ? SITES[sid].name : sid) + ' 제품 배차'; return true; } return false; });
    }
    return el('div', { class: 'gate-r' }, el('b', { text: g.car }), lab ? el('span', { class: 'hpt', text: lab }) : null, el('span', { class: 't', text: g.time }), el('span', { class: 'el', text: elapsed(g.time) }));
  }
  function renderGateTab() {      // 반월·시화의 같은 섹션이 같은 줄에서 시작하도록 격자로 배치
    var box = $('rawBox'); box.textContent = ''; box.className = 'cols rows';
    var ids = shownSites(), ds = ids.map(function (id) { return state.data[id]; });
    box.style.setProperty('--n', ids.length); box.classList.toggle('one', ids.length === 1);
    var ord = function (k, q) { return '--o:' + (k * 100 + q); };      // 폰(1열)에서는 공장별로 묶어서, PC(여러 열)에서는 같은 섹션이 같은 줄에 오게
    var isSub = function (g) { return /부자재/.test(g.kind || ''); };
    ids.forEach(function (id, k) {
      var d = ds[k], sc = d && d.scale, site = SITES[id];
      var cell = el('div', { class: 'rc hdc s-' + id, style: ord(k, 0) });
      var cnt = sc ? '제품 ' + (sc.prod || []).length + ' · 원료 ' + sc.rawIn.length + ' · 대기 ' + sc.arrival.length + ' · 부자재 ' + sc.prodIn.filter(isSub).length : '';
      cell.appendChild(colHead(site.name, [cnt]));
      if (d && d.scaleErr) cell.appendChild(el('div', { class: 'gate-note', text: d.scaleErr }));
      box.appendChild(cell);
    });
    var pcs = {}; Object.keys(state.data).forEach(function (id) { pcs[id] = prodCars(id); });
    var secs = [
      ['제품 입차 중', 'prod', function (sc) { return sc.prod || []; }],
      ['원료 입차 중', 'raw', function (sc) { return sc.rawIn; }],
      ['원료 대기 중', 'wait', function (sc) { return sc.arrival; }],
      ['부자재 입차 중', 'sub', function (sc) { return sc.prodIn.filter(isSub); }],
    ];
    secs.forEach(function (sec, si) {
      var rowsOf = ids.map(function (id, k) { var sc = ds[k] && ds[k].scale; return sc ? sec[2](sc) : null; });
      ids.forEach(function (id, k) {
        var cell = el('div', { class: 'rc s-' + id, style: ord(k, 10 + si * 2) });
        cell.appendChild(el('div', { class: 'gate-h gh-' + sec[1] }, el('span', { text: sec[0] }), el('small', { text: rowsOf[k] ? rowsOf[k].length + '대' : '' })));
        box.appendChild(cell);
      });
      ids.forEach(function (id, k) {
        var cell = el('div', { class: 'rc s-' + id, style: ord(k, 11 + si * 2) }), list = el('div', { class: 'gate-list' }), rows = rowsOf[k];
        if (!rows) list.appendChild(el('div', { class: 'gate-e', text: (ds[k] && ds[k].scaleOff) ? '설정 탭에서 scale 주소·계정을 입력하면 표시됩니다.' : '조회 후 표시됩니다.' }));
        else if (!rows.length) list.appendChild(el('div', { class: 'gate-e', text: '없습니다.' }));
        else rows.forEach(function (g) { list.appendChild(gateRow(g, id, pcs, sec[1] === 'prod')); });
        cell.appendChild(list); box.appendChild(cell);
      });
    });
    box.appendChild(el('div', { class: 'status', style: 'grid-column:1/-1;order:9999', text: '색이 칠해진 줄 = 출하 탭에 배차된 차량 · 1111 같은 시험용 번호는 제외됩니다.' }));
  }

  // ───────── 이동 (오늘 재고 이동: 본공장↔2창고 등) ─────────
  function whGroup(site, cd, nm) {      // 창고 코드 → 화면 용어(본공장 / 2창고·외부)
    if (site.main.whs.indexOf(cd) >= 0) return site.main.short;
    if (site.ext.whs.indexOf(cd) >= 0) return (site.ext.names && site.ext.names[cd]) || site.ext.short;
    return nm || cd;
  }
  function renderMoveTab() {
    var box = $('moveBox'); box.textContent = ''; box.className = 'cols rows';
    var ids = shownSites(), ds = ids.map(function (id) { return state.data[id]; });
    box.style.setProperty('--n', ids.length); box.classList.toggle('one', ids.length === 1);
    var ord = function (k, q) { return '--o:' + (k * 100 + q); };
    ids.forEach(function (id, k) {
      var d = ds[k], site = SITES[id], rows = d && d.moves, cell = el('div', { class: 'rc hdc s-' + id, style: ord(k, 0) });
      var lines = [];
      if (rows) {
        var cars = {}, roll = 0, kg = 0;
        rows.forEach(function (r) { cars[last4(r.car)] = 1; roll += r.roll; kg += r.kg; });
        lines = ['이동 ' + rows.length + '건 · 차량 ' + Object.keys(cars).length + '대', 'Roll ' + roll + ' · ' + numKg(kg) + 'kg'];
      }
      cell.appendChild(colHead(site.name, lines));
      if (d && d.movesErr) cell.appendChild(el('div', { class: 'gate-note', text: d.movesErr }));
      box.appendChild(cell);
    });
    ids.forEach(function (id, k) {
      var d = ds[k], site = SITES[id], rows = d && d.moves, cell = el('div', { class: 'rc s-' + id, style: ord(k, 10) }), list = el('div', { class: 'gate-list' });
      if (!rows) list.appendChild(el('div', { class: 'gate-e', text: '조회 후 표시됩니다.' }));
      else if (!rows.length) list.appendChild(el('div', { class: 'gate-e', text: '오늘 이동이 없습니다.' }));
      else rows.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) { return a.r.seq < b.r.seq ? -1 : a.r.seq > b.r.seq ? 1 : a.i - b.i; }).forEach(function (o, n) {
        var r = o.r;
        var dir = whGroup(site, r.from, r.fromNm) + '→' + whGroup(site, r.to, r.toNm);
        list.appendChild(el('div', { class: 'gate-r', title: r.fromNm + ' → ' + r.toNm },
          el('span', { class: 'mn', text: String(n + 1) }), el('b', { text: last4(r.car) }), el('em', { text: dir }), el('span', { class: 't', text: numKg(r.kg) + 'kg' }), el('span', { class: 'el', text: r.roll + '롤' })));
      });
      cell.appendChild(list); box.appendChild(cell);
    });
  }

  // ───────── 재고표 ─────────
  // 지종 순서: 고정 순서(공장별) → 그 뒤는 재고 많은 순
  var G_FIRST = { banwol: ['S', 'K'], sihwa: ['K', 'SK', 'UK', 'KLB'] };
  function gradeCmp() {
    var map = state.rep['재고맵'], tot = {}, fx = G_FIRST[S().id] || [];
    Object.keys(map).forEach(function (id) { var r = map[id]; tot[r.g] = (tot[r.g] || 0) + r['본창고'] + r['2공장']; });
    var rk = function (g) { var i = fx.indexOf(g); return i < 0 ? 999 : i; };
    return function (ga, gb) { return (rk(ga) - rk(gb)) || ((tot[gb] || 0) - (tot[ga] || 0)) || (ga < gb ? -1 : ga > gb ? 1 : 0); };
  }
  function gradeTabs(onlyNeed) {
    var map = state.rep['재고맵'], byG = {}, gc = gradeCmp();
    Object.keys(map).forEach(function (id) {
      var r = map[id];
      if (onlyNeed ? r['상차필요'] <= 0 : (r['본창고'] + r['2공장'] <= 0 && r['상차필요'] <= 0)) return;
      (byG[r.g] = byG[r.g] || {})[r.gsm] = 1;
    });
    var tabs = [];
    Object.keys(byG).sort(gc).forEach(function (g) {
      var gs = Object.keys(byG[g]).sort();
      if (gs.length === 1) tabs.push({ label: g, gsm: gs[0] });
      else gs.forEach(function (x) { tabs.push({ label: x, gsm: x }); });
    });
    return tabs;
  }
  function pill(text, on, fn) { return el('button', { class: 'pill' + (on ? ' on' : ''), text: text, onclick: fn }); }

  function renderStock() {
    var t = $('grid'), box = $('subTabs'); t.textContent = ''; box.textContent = '';
    var r = state.rep;
    if (!r || r.noStock) { t.appendChild(el('tbody', null, el('tr', null, el('td', { class: 'z', text: '조회 후 표시됩니다.' })))); return; }
    var kw = $('wSearch').value.trim(), map = r['재고맵'], st = S(), needOnly = $('needOnly').checked, only2 = $('only2').checked;
    var tabs = gradeTabs(needOnly && !kw), gc = gradeCmp();
    var byGW = function (a, b) { return gc(a[2].g, b[2].g) || (a[2].gsm < b[2].gsm ? -1 : a[2].gsm > b[2].gsm ? 1 : 0) || a[1] - b[1]; };
    var empty = function () { t.appendChild(el('tbody', null, el('tr', null, el('td', { colspan: 4, class: 'z', text: '표시할 재고가 없습니다.' })))); };
    var list = [], first = '지폭', grouped = false;
    if (kw) {          // 검색 중: 모든 지종에서 찾아서 지종 지폭 순으로
      first = '지종 지폭';
      Object.keys(map).forEach(function (id) {
        var rec = map[id], w = parseInt(id.split('|')[1], 10);
        if (String(w).indexOf(kw) < 0 || (rec['본창고'] + rec['2공장'] <= 0 && rec['상차필요'] <= 0)) return;
        list.push([rec.gsm + ' ' + w, w, rec, id]);
      });
      list.sort(byGW);
      if (needOnly) list = list.filter(function (x) { return x[2]['상차필요'] > 0; });
    } else if (needOnly) {      // 필요한 것만: 기본은 전체 지종 한 목록(지종별 묶음), 위 버튼으로 지종만 골라 볼 수도 있음
      if (!tabs.length) { empty(); return; }
      if (state.nSel !== '전체' && !tabs.some(function (z) { return z.label === state.nSel; })) state.nSel = '전체';
      if (!state.nSel) state.nSel = '전체';
      box.appendChild(pill('전체', state.nSel === '전체', function () { state.nSel = '전체'; renderStock(); }));
      tabs.forEach(function (z) { box.appendChild(pill(z.label, state.nSel === z.label, function () { state.nSel = z.label; renderStock(); })); });
      var cur = state.nSel === '전체' ? null : tabs.filter(function (z) { return z.label === state.nSel; })[0];
      grouped = !cur;
      Object.keys(map).forEach(function (id) {
        var rec = map[id], w = parseInt(id.split('|')[1], 10);
        if (rec['상차필요'] > 0 && (!cur || rec.gsm === cur.gsm)) list.push([String(w), w, rec, id]);
      });
      list.sort(byGW);
    } else {
      if (!tabs.length) { empty(); return; }
      if (!tabs.some(function (z) { return z.label === state.gSel; })) state.gSel = tabs[0].label;
      tabs.forEach(function (z) { box.appendChild(pill(z.label, state.gSel === z.label, function () { state.gSel = z.label; renderStock(); })); });
      var tab = tabs.filter(function (z) { return z.label === state.gSel; })[0];
      Object.keys(map).forEach(function (id) {
        var rec = map[id], w = parseInt(id.split('|')[1], 10);
        if (rec.gsm !== tab.gsm || (rec['본창고'] + rec['2공장'] <= 0 && rec['상차필요'] <= 0)) return;
        list.push([String(w), w, rec, id]);
      });
      list.sort(function (a, b) { return a[1] - b[1]; });
    }
    if (only2) list = list.filter(function (x) { return x[2]['본창고'] === 0 && x[2]['2공장'] > 0; });
    var heads = [first, st.main.short, st.ext.short, '필요'];
    t.appendChild(el('thead', null, el('tr', null, heads.map(function (h) { return el('th', { class: h === first ? 'w narrow' : (h === '필요' ? 'nd' : ''), text: h }); }))));
    var tb = el('tbody'), sm = 0, sf = 0, sn = 0, lastG = null, skm = 0, skf = 0;
    list.forEach(function (it) {
      var rec = it[2];
      if (grouped && rec.gsm !== lastG) { lastG = rec.gsm; tb.appendChild(el('tr', { class: 'grp' }, el('td', { colspan: 4, text: rec.gsm }))); }
      sm += rec['본창고']; sf += rec['2공장']; sn += rec['상차필요']; skm += rec['본창고kg'] || 0; skf += rec['2공장kg'] || 0;
      var lack = rec['상차필요'] > rec['본창고'] + rec['2공장'];
      tb.appendChild(el('tr', { class: lack ? 'shortrow' : '', onclick: function () { stockSheet(it[3]); } },
        el('td', { class: 'w narrow', text: it[0] }),
        el('td', { class: rec['본창고'] ? '' : 'z', text: rec['본창고'] ? String(rec['본창고']) : '-' }),
        el('td', { class: rec['2공장'] ? '' : 'z', text: rec['2공장'] ? String(rec['2공장']) : '-' }),
        el('td', { class: rec['상차필요'] > 0 ? 'nd' : 'z', text: rec['상차필요'] > 0 ? String(rec['상차필요']) : '-' })));
    });
    if (!list.length) tb.appendChild(el('tr', null, el('td', { colspan: 4, class: 'z', text: '표시할 재고가 없습니다.' })));
    t.appendChild(tb);
    t.appendChild(el('tfoot', null, el('tr', null, el('td', { class: 'w', text: '합계' }), el('td', { text: String(sm) }), el('td', { text: String(sf) }), el('td', { class: 'nd', text: sn ? String(sn) : '-' }))));
    t.lastChild.appendChild(el('tr', { class: 'kgrow' }, el('td', { class: 'w', text: '무게(kg)' }), el('td', { text: numKg(skm) }), el('td', { text: numKg(skf) }), el('td')));
    renderWhBox();
  }

  // ───────── 창고별 합산 (전체 지종) + 적재율 ─────────
  var KEY_CAPA = 'loadlistCapa';
  function loadCapa() { try { return JSON.parse(lsGet(KEY_CAPA) || '{}') || {}; } catch (e) { return {}; } }
  function whGroups(id) {      // [{k:'main'|창고코드, name, whs:[...]}]
    var st = SITES[id], g = [{ k: 'main', name: st.main.label, whs: st.main.whs }];
    st.ext.whs.forEach(function (w) { g.push({ k: w, name: (st.ext.names && st.ext.names[w]) || st.ext.label, whs: [w] }); });
    return g;
  }
  function renderWhBox() {
    var box = $('whBox'); box.textContent = '';
    var r = state.rep; if (!r || r.noStock) return;
    var tot = r['창고합'] || {}, capa = (loadCapa()[state.site] || {}), rows = [], anyCapa = false;
    whGroups(state.site).forEach(function (g) {
      var rolls = 0, kg = 0; g.whs.forEach(function (w) { var x = tot[w]; if (x) { rolls += x.rolls; kg += x.kg; } });
      if (rolls <= 0 && kg <= 0) return;      // 재고 없는 창고는 숨김
      var c = parseFloat(capa[g.k]); if (!(c > 0)) c = 0;
      if (c) anyCapa = true;
      rows.push({ name: g.name, rolls: rolls, kg: kg, pct: c ? Math.round(kg / (c * 1000) * 100) : null });
    });
    if (!rows.length) return;
    box.appendChild(el('div', { class: 'whhd', text: '창고별 재고 · 전체 지종 합산' }));
    var t = el('table', { class: 'mini wh' });
    t.appendChild(el('thead', null, el('tr', null, el('th', { text: '창고' }), el('th', { text: '롤' }), el('th', { text: 'kg' }), anyCapa ? el('th', { text: '적재율' }) : null)));
    var tb = el('tbody');
    rows.forEach(function (x) { tb.appendChild(el('tr', null, el('td', { class: 'l', text: x.name }), el('td', { text: String(x.rolls) }), el('td', { text: numKg(x.kg) }), anyCapa ? el('td', { class: 'b', text: x.pct == null ? '-' : x.pct + '%' }) : null)); });
    t.appendChild(tb); box.appendChild(t);
    box.appendChild(el('div', { class: 'whnt', text: '위 표의 지종 탭·검색과 상관없이 해당 창고의 모든 지종 재고입니다.' + (anyCapa ? ' 적재율 = 재고 kg ÷ 설정한 최대 적재량.' : '') }));
  }
  function renderCapaForm() {
    var box = $('capaBox'); box.textContent = '';
    var cap = loadCapa();
    Object.keys(SITES).forEach(function (id) {
      box.appendChild(el('div', { class: 'capahd', text: SITES[id].name }));
      whGroups(id).forEach(function (g) {
        var inp = el('input', { type: 'number', inputmode: 'decimal', step: 'any', placeholder: '미입력' });
        inp.value = (cap[id] && cap[id][g.k]) || '';
        inp.addEventListener('input', function () {
          var all = loadCapa(); all[id] = all[id] || {}; if (inp.value === '') delete all[id][g.k]; else all[id][g.k] = inp.value;
          lsSet(KEY_CAPA, JSON.stringify(all)); renderWhBox();
        });
        box.appendChild(el('label', { class: 'capar' }, el('span', { text: g.name }), inp, el('em', { text: '톤' })));
      });
    });
  }

  // ───────── 재고표 공장 전환 ─────────
  function setSite(id) {
    if (!SITES[id]) return;
    state.all = false; lsSet(KEY_ALL, '0');
    state.stockSite = id; lsSet(KEY_SITE, id); state.gSel = null;
    renderAll();
  }
  function setAll() { state.all = true; lsSet(KEY_ALL, '1'); renderAll(); }

  // ───────── 잠금·시작 ─────────
  function start() {
    state.unlocked = true; $('lock').style.display = 'none';
    var saved = lsGet(KEY_SITE);
    state.stockSite = SITES[saved] ? saved : 'banwol';
    var sa = lsGet(KEY_ALL); state.all = sa === null ? isPC() : sa === '1';
    begin();
  }
  function begin() {
    $('siteBox').style.display = 'none';
    renderAll();
    if (hasCreds(readForm())) doFetch(true); else showTab('settings');
  }
  function openAcct() {      // 계정은 누를 때마다 마스터키를 묻는다
    state.lockMode = 'acct';
    $('lockT').textContent = '설정'; $('lockP').textContent = '마스터키를 입력해 주세요.';
    $('lockMsg').textContent = ''; $('lockIn').value = ''; $('lockCancel').style.display = '';
    $('lock').style.display = 'flex'; setTimeout(function () { $('lockIn').focus(); }, 50);
  }
  function closeLock() { $('lock').style.display = 'none'; $('lockIn').value = ''; $('lockMsg').textContent = ''; }
  function tryUnlock() {
    var v = $('lockIn').value.trim();
    if (hashKey(v) !== KEYHASH) { $('lockMsg').textContent = '마스터키가 올바르지 않습니다.'; $('lockIn').value = ''; return; }
    if (state.lockMode === 'acct') { closeLock(); showTab('settings'); return; }
    lsSet(KEY_OK, '1');   // 처음 한 번만 입력
    $('lockIn').value = ''; start();
  }

  function init() {
    var cfg = loadCfg();
    $('tmsId').value = cfg.tms_id || ''; $('tmsPw').value = cfg.tms_pw || '';
    $('rlUrl').value = cfg.relay_url || ''; $('rlKey').value = cfg.relay_key || '';
    if (isWeb()) $('relayBox').style.display = '';
    $('scmId').value = cfg.scm_id || ''; $('scmPw').value = cfg.scm_pw || '';
    scKeys().forEach(function (k) { $(k[1]).value = cfg[k[0]] || ''; $(k[1]).addEventListener('input', updateScaleTab); });
    updateScaleTab();
    $('saveCred').checked = cfg.save !== false;
    renderCapaForm();
    var en = enabledSites(); $('siteBw').checked = en.indexOf('banwol') >= 0; $('siteSh').checked = en.indexOf('sihwa') >= 0;
    [['siteBw', 'banwol'], ['siteSh', 'sihwa']].forEach(function (p) {
      $(p[0]).addEventListener('change', function () {
        var v = []; if ($('siteBw').checked) v.push('banwol'); if ($('siteSh').checked) v.push('sihwa');
        if (!v.length) { $(p[0]).checked = true; setStatus('공장은 하나 이상 선택해야 합니다.', true); return; }
        setStatus(''); lsSet(KEY_SITES, JSON.stringify(v)); ensureStockSite(); renderAll();
      });
    });
    document.querySelectorAll('nav button').forEach(function (b) { b.addEventListener('click', function () { showTab(b.dataset.tab); }); });
    $('btnFetch').addEventListener('click', function () { doFetch(); });
    $('btnGear').addEventListener('click', openAcct);
    $('lockCancel').addEventListener('click', closeLock);
    $('btnClose').addEventListener('click', function () { showTab(state.prevTab); });
    $('btnSave').addEventListener('click', function () { N.clearScaleFail(); doFetch(true); });
    document.querySelectorAll('input[name=ivl]').forEach(function (r) {
      r.checked = (parseInt(r.value, 10) === getIvl());
      r.addEventListener('change', function () { if (r.checked) { lsSet(KEY_IVL, r.value); if (state.lastFetch && state.cool) startCooldown(); } });
    });
    $('btnClear').addEventListener('click', function () {
      try { localStorage.removeItem(KEY); } catch (e) { }
      ['tmsId', 'tmsPw', 'scmId', 'scmPw'].concat(scKeys().map(function (k) { return k[1]; })).forEach(function (id) { $(id).value = ''; });
      setStatus('저장된 계정을 삭제했습니다.'); updateScaleTab();
    });
    if (window.matchMedia) { var mq = window.matchMedia('(min-width:820px)'); (mq.addEventListener ? mq.addEventListener('change', renderAll) : mq.addListener(renderAll)); }
    $('wSearch').addEventListener('input', renderStock);
    $('only2').addEventListener('change', renderStock);
    $('needOnly').addEventListener('change', renderStock);
    $('sheetBg').addEventListener('click', closeSheet); $('sheetX').addEventListener('click', closeSheet);
    $('lockBtn').addEventListener('click', tryUnlock);
    $('lockIn').addEventListener('keydown', function (e) { if (e.key === 'Enter') tryUnlock(); });
    var saved = lsGet(KEY_SITE); if (SITES[saved]) state.stockSite = saved;
    renderAll();
    $('guardBtn').addEventListener('click', function () { $('guardT').textContent = '확인 중입니다'; $('guardM').textContent = '사용 가능 여부를 확인하고 있습니다.'; $('guardBtn').style.display = 'none'; boot(); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden && state.booted) guardCheck(2 * 60 * 1000); });
    boot();
  }
  document.addEventListener('DOMContentLoaded', init);
})();
