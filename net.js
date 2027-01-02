// TMS·SCM 통신. 앱 안에서는 기기 자체 통신(CapacitorHttp)을 써서 브라우저 보안 규칙(CORS)에 안 막힘.
(function (root) {
  var TMS_BASE = 'https://dytms.dygroup.co.kr:8443/api/v1/dispatch/salesorder';
  var TMS_LOGIN_URL = 'https://dytms.dygroup.co.kr:8443/api/v1/login';
  var SCM_BASE = 'http://scm.dygroup.co.kr/wisen.dyscm';
  var SCM_LOGIN_URL = SCM_BASE + '/webApp/wisen/fd/sys/control/LoginC';
  var SCM_INV_URL = SCM_BASE + '/webApp/wisen/in/trn/control/InTrn563AC';
  var SCM_MOV_URL = SCM_BASE + '/webApp/wisen/in/mov/control/InMov011AC';      // 재고 이동 조회
  var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

  var creds = { tms_id: '', tms_pw: '', scm_id: '', scm_pw: '' };      // scale 주소·계정은 설정에서 입력한 값이 scale_<공장>_url/id/pw 로 들어옴 (코드에는 없음)
  var relay = { url: '', key: '' };      // 웹(폰 브라우저·아이폰)에서 쓰는 클라우드 중계기 주소·비밀키 (설정에서 입력, 코드에는 없음)
  var relayJar = {};      // 로그인 쿠키: 중계기는 보관하지 않고 이 화면(기기)이 들고 있다가 요청마다 실어 보냄
  var tmsToken = { v: '', ts: 0 }, scmSess = { ts: 0 }, tmsLoginP = null, scmLoginP = null;
  var SESSION_MS = 30 * 60 * 1000;      // 로그인 재사용 시간 (서버가 먼저 끊으면 자동으로 다시 로그인)
  var MAX_PAGES = 6, PAGE_UNIT = 500;   // SCM 재고: 창고당 최대 3,000줄까지 읽음

  function tryJson(s) { try { return JSON.parse(s); } catch (e) { return s; } }
  function lowerKeys(h) { var o = {}; Object.keys(h || {}).forEach(function (k) { o[k.toLowerCase()] = h[k]; }); return o; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // 폰 앱 안의 기기 자체 통신(CapacitorHttp) 찾기. 못 찾으면 직접 등록해 본다.
  function httpPlugin() {
    var C = root.Capacitor; if (!C) return null;
    if (C.Plugins && C.Plugins.CapacitorHttp) return C.Plugins.CapacitorHttp;
    try { if (typeof C.registerPlugin === 'function') return C.registerPlugin('CapacitorHttp'); } catch (e) { }
    return null;
  }
  function capInfo() { var C = root.Capacitor; return C ? ('Capacitor 있음, 플러그인: ' + Object.keys(C.Plugins || {}).join(',')) : 'Capacitor 없음'; }

  // opts: {url, method, headers, data, form}
  async function http(opts) {
    var P = httpPlugin();
    var headers = Object.assign({}, opts.headers || {});
    var method = opts.method || 'GET';
    if (P) {
      if (opts.form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      else if (opts.data !== undefined) headers['Content-Type'] = 'application/json';
      var res = await P.request({ url: opts.url, method: method, headers: headers, data: opts.data, connectTimeout: 20000, readTimeout: 30000 });
      return { status: res.status, headers: lowerKeys(res.headers), data: typeof res.data === 'string' ? tryJson(res.data) : res.data };
    }
    // PC에서 상차대기 프로그램(exe)으로 열었을 때: 요청을 그 프로그램이 대신 보냄 (브라우저는 다른 서버를 직접 못 부름)
    if (!root.Capacitor && root.location && /^(127\.0\.0\.1|localhost)$/.test(root.location.hostname)) {
      var rr = await fetch('/relay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Loadlist': '1' },
        body: JSON.stringify({ url: opts.url, method: method, headers: headers, data: opts.data, form: !!opts.form }) });
      var rj = null; try { rj = await rr.json(); } catch (e) { }
      if (!rr.ok || !rj || rj.status === undefined) throw new Error((rj && rj.message) || ('프로그램 연결 오류 ' + rr.status));
      return { status: rj.status, headers: lowerKeys(rj.headers), data: typeof rj.body === 'string' ? tryJson(rj.body) : rj.body };
    }
    // 웹(github.io 등): 클라우드 중계기를 통해 보냄
    if (!root.Capacitor && relay.url && relay.key) {
      var host = ''; try { host = new URL(opts.url).hostname; } catch (e0) { }
      var jar = relayJar[host] || (relayJar[host] = {});
      var ck = Object.keys(jar).map(function (n) { return n + '=' + jar[n]; }).join('; ');
      var wr;
      try {
        wr = await fetch(relay.url.replace(/\/+$/, '') + '/relay', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Key': relay.key },
          body: JSON.stringify({ url: opts.url, method: method, headers: headers, data: opts.data, form: !!opts.form, cookie: ck }) });
      } catch (e1) { throw new Error('중계기에 연결하지 못했습니다 (중계기 주소 확인)'); }
      var wj = null; try { wj = await wr.json(); } catch (e2) { }
      if (wr.status === 401) throw new Error('중계기 비밀키가 맞지 않습니다');
      if (!wr.ok || !wj || wj.status === undefined) throw new Error((wj && wj.message) || ('중계기 오류 ' + wr.status));
      (wj.cookies || []).forEach(function (c) { var i = c.indexOf('='); if (i > 0) jar[c.slice(0, i)] = c.slice(i + 1); });
      return { status: wj.status, headers: lowerKeys(wj.headers), data: typeof wj.body === 'string' ? tryJson(wj.body) : wj.body };
    }
    // 그 밖의 브라우저(점검용). 서버가 허용하지 않으면 막힘.
    var init = { method: method, headers: headers, credentials: 'include' };
    if (opts.data !== undefined) {
      if (opts.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; init.body = new URLSearchParams(opts.data).toString(); }
      else { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.data); }
    }
    try {
      var r = await fetch(opts.url, init);
      var text = await r.text(), hd = {};
      r.headers.forEach(function (v, k) { hd[k] = v; });
      return { status: r.status, headers: lowerKeys(hd), data: tryJson(text) };
    } catch (e) {
      if (root.Capacitor) throw new Error('폰 통신 기능을 찾지 못했습니다 (' + capInfo() + ')');      // 앱 안인데 기기 통신을 못 쓰는 경우: 원인 확인용
      throw e;
    }
  }

  function todayStr() {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  // 원격 스위치 등 작은 JSON 읽기 (8초 안에 못 읽으면 실패)
  async function getJson(url) {
    var P = httpPlugin();
    url += (url.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now();
    if (P) {
      var res = await P.request({ url: url, method: 'GET', headers: { 'Cache-Control': 'no-cache' }, connectTimeout: 8000, readTimeout: 8000 });
      if (res.status !== 200) throw new Error('HTTP ' + res.status);
      return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    }
    var ctl = new AbortController(), tm = setTimeout(function () { ctl.abort(); }, 8000);
    try {
      var r = await fetch(url, { cache: 'no-store', signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return JSON.parse(await r.text());
    } finally { clearTimeout(tm); }
  }

  function resetSessions() { tmsToken.v = ''; tmsToken.ts = 0; scmSess.ts = 0; scaleSess = {}; scaleBad = {}; relayJar = {}; }
  function clearScaleFail() { scaleBad = {}; }      // 설정에서 '저장하고 조회'를 직접 눌렀을 때만 로그인 실패 기록을 지움

  async function tmsLogin(force) {
    if (!force && tmsToken.v && Date.now() - tmsToken.ts < SESSION_MS) return tmsToken.v;
    if (tmsLoginP) return tmsLoginP;      // 동시에 여러 요청이 만료를 만나도 로그인은 한 번만
    tmsLoginP = (async function () {
      try {
        var r = await http({ url: TMS_LOGIN_URL, method: 'POST', data: { userId: creds.tms_id, userPw: creds.tms_pw } });
        var auth = r.headers['authorization'] || '';
        var tok = auth.indexOf('Bearer ') === 0 ? auth.slice(7) : auth;
        if (!tok) throw new Error('TMS 로그인 실패 (TMS 아이디/비밀번호 확인)');
        tmsToken.v = tok; tmsToken.ts = Date.now();
        return tok;
      } finally { tmsLoginP = null; }
    })();
    return tmsLoginP;
  }

  function tmsHeaders(token) { return { Authorization: 'Bearer ' + token, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'ko-KR,ko;q=0.9', 'User-Agent': UA }; }
  // TMS 요청. 인증이 거절되면(만료) 한 번만 다시 로그인해서 같은 요청을 다시 보냄
  async function tmsPost(url, data) {
    var used = await tmsLogin(), r;
    for (var attempt = 0; attempt < 2; attempt++) {
      r = await http({ url: url, method: 'POST', headers: tmsHeaders(used), data: data });
      var bad = r.status === 401 || r.status === 403 || (typeof r.data === 'string' && r.data.replace(/^\s+/, '').charAt(0) === '<');
      if (!bad) return r;
      if (attempt === 0) used = (tmsToken.v && tmsToken.v !== used) ? tmsToken.v : await tmsLogin(true);
    }
    throw new Error('TMS 인증이 거절되었습니다 (다시 로그인해도 실패)');
  }

  async function scmLogin(force) {
    if (!force && scmSess.ts && Date.now() - scmSess.ts < SESSION_MS) return true;
    if (scmLoginP) return scmLoginP;
    scmLoginP = (async function () {
      try {
        var r = await http({
          url: SCM_LOGIN_URL, method: 'POST', form: true,
          data: { params: JSON.stringify({ idLogin: creds.scm_id, noPassword: creds.scm_pw, chkIdSave: '' }), methodName: 'login' },
        });
        if (!(r.data && typeof r.data === 'object' && r.data.sess)) throw new Error('SCM 로그인 실패 (SCM 아이디/비밀번호 확인)');
        scmSess.ts = Date.now();
        return true;
      } finally { scmLoginP = null; }
    })();
    return scmLoginP;
  }

  async function scmPost(data, url) {
    var stamp = scmSess.ts;
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        var r = await http({ url: url || SCM_INV_URL, method: 'POST', form: true, data: data });
        var j = r.data;
        if (j && typeof j === 'object' && String(j.returnCode) !== '401') return j;
      } catch (e) { /* 재시도 */ }
      if (attempt === 0) { if (scmSess.ts !== stamp) { /* 다른 요청이 이미 다시 로그인함 */ } else await scmLogin(true); }
    }
    throw new Error('SCM 조회 실패');
  }

  async function mapLimit(items, limit, fn) {
    var out = new Array(items.length), idx = 0;
    async function worker() {
      while (idx < items.length) { var i = idx++; try { out[i] = { ok: true, v: await fn(items[i]) }; } catch (e) { out[i] = { ok: false, e: e }; } }
    }
    var ws = []; for (var n = 0; n < Math.min(limit, items.length); n++) ws.push(worker());
    await Promise.all(ws);
    return out;
  }

  async function fetchOrders(site) {
    var L = root.Logic, PLANT = site.kw;
    var mstRes = await tmsPost(TMS_BASE + '/retriveOrderMstList',
      { dtDelivery: todayStr(), cdDeliveryPlace: '', noJumunOrderSerialSearch: '', bizArea: '전체', cdCompany: '', outPartner: null, partner: null, random: Math.random(), searchCar: null, status: '' });
    var mst = (mstRes.data && mstRes.data.orderMstList) || [];
    var rows = [];
    mst.forEach(function (r) {
      if (String(r.nmBizArea || '').indexOf(PLANT) < 0) return;
      if (String(r.stsTran || '') === 'C') return;
      var car = String(r.noCar || r.erpNoCar || '').trim();
      var disp = String(r.stsDispatch || '') === '60' && !!car;
      rows.push([r, disp ? car : '', disp]);
    });

    var res = await mapLimit(rows, 5, async function (pair) {
      await sleep(100);
      var d = await tmsPost(TMS_BASE + '/retriveOrderDtlList', pair[0]);
      return [pair[0], pair[1], (d.data && d.data.orderDtlList) || [], pair[2]];
    });

    var orders = [];
    res.forEach(function (x) {
      if (!x.ok) return;
      var r = x.v[0], car = x.v[1], dtl = x.v[2], disp = x.v[3], items = [];
      dtl.forEach(function (d) {
        if (String(d.nmPc || '').indexOf(PLANT) < 0) return;
        var qty = Math.trunc(parseFloat(d.qtyJumun || 0)) || 0;
        var done = Math.trunc(parseFloat(d.rolePicked || 0)) || 0;
        var key = L.itemKey(d.jbat006, d.jbat007, d.jbat008);
        if (key === '/') key = String(d.nmItem || '').trim();
        var p = L.parseItemParts(key);
        items.push({ key: key, '지종': p[0], '지폭': p[2], '롤': qty, '상차': done, '남음': Math.max(qty - done, 0) });
      });
      if (!items.length) return;
      var biz = String(r.nmBizArea || '');
      var dupMap = {};
      items.forEach(function (it) { (dupMap[it.key] = dupMap[it.key] || []).push(it['롤']); });
      var dups = Object.keys(dupMap).filter(function (k) { return dupMap[k].length >= 2; }).map(function (k) { return { key: k, qtys: dupMap[k] }; });
      orders.push({
        '차량': car, '납품처': String(r.nmOutPartner || r.nmPartner || ''), '주문번호': String(r.noJumunOrderSerial || ''),
        '합짐': biz.indexOf('반월') >= 0 && biz.indexOf('시화') >= 0, '품목': items,
        dispatched: disp, dups: dups, _row: r, _dtl: dtl,      // 같은 품목 2줄 이상 / 롤 목록 조회용 원본
      });
    });
    return orders;
  }

  async function fetchStock(site) {
    var L = root.Logic;
    await scmLogin();
    var whs = site.main.whs.map(function (w) { return [w, 'main']; }).concat(site.ext.whs.map(function (w) { return [w, 'ext']; }));
    var res = await mapLimit(whs, 3, async function (pair) {
      var wh = pair[0];
      var params = JSON.stringify({ cdTopPc: site.cdTopPc, cdWh: wh, clsItem1: '', cdItemType: '', cdItem: '', noLotFr: '', noLotTo: '', jBat006: '', jBat007: '', jBat008: '', cdCompany: '9000', nmTopPc: site.nmTopPc, nmWh: '', nmItemType: '', nmItem: '' });
      var allRows = [], cut = false, prevSig = '';
      for (var pg = 1; pg <= MAX_PAGES; pg++) {      // 한 페이지가 가득 차면 다음 페이지도 읽음 (최대 MAX_PAGES)
        var j = await scmPost({ params: params, pagingPage: String(pg), pagingUnit: String(PAGE_UNIT), sortField: '', methodName: 'findD1' });
        var rs = (j.grid && j.grid.rows) || [];
        if (rs.length) {
          var sig = JSON.stringify(rs[0]) + JSON.stringify(rs[rs.length - 1]);
          if (pg > 1 && sig === prevSig) { cut = true; break; }       // 서버가 같은 페이지를 또 줌 → 더 못 읽음
          prevSig = sig;
        }
        allRows = allRows.concat(rs);
        if (rs.length < PAGE_UNIT) break;
        if (pg === MAX_PAGES) cut = true;
      }
      var cnt = {}, kg = {}, tr = 0, tk = 0;
      allRows.forEach(function (row) {
        var k = L.itemKey(row.JBat006, row.JBat007, row.JBat008);
        var n = Math.trunc(parseFloat(row.cntInventoryGood || 0)) || 0, w = parseFloat(row.qtyInventoryGood || 0) || 0;
        cnt[k] = (cnt[k] || 0) + n; kg[k] = (kg[k] || 0) + w; tr += n; tk += w;
      });
      return { cnt: cnt, kg: kg, rolls: tr, tkg: tk, cut: cut };
    });
    var out = { main: {}, ext: {}, extBy: {}, kgMain: {}, kgExt: {}, whTot: {}, truncated: [] };
    for (var i = 0; i < res.length; i++) {
      if (!res[i].ok) throw new Error('SCM 재고 조회 실패 (창고 ' + whs[i][0] + ')');
      var grp = whs[i][1], wh = whs[i][0], v = res[i].v, kgm = grp === 'ext' ? out.kgExt : out.kgMain;
      if (grp === 'ext') out.extBy[wh] = v.cnt;
      if (v.cut) out.truncated.push(wh);
      out.whTot[wh] = { rolls: v.rolls, kg: v.tkg };      // 창고별 전체 지종 합계
      Object.keys(v.cnt).forEach(function (k) { out[grp][k] = (out[grp][k] || 0) + v.cnt[k]; });
      Object.keys(v.kg).forEach(function (k) { kgm[k] = (kgm[k] || 0) + v.kg[k]; });
    }
    return out;
  }


  // ─────────── 재고 이동 (오늘 하루, 조회만) ───────────
  async function fetchMoves(site) {
    await scmLogin();
    var day = todayStr(), rows = [], PAGE = 200;
    var params = JSON.stringify({ cdCompany: site.cdCompany, noTransactionPlan: '', dtTransactionFr: day, dtTransactionTo: day, noCar: '', idLoginH: creds.scm_id, cdTopPc: '', nmTopPc: '', nmCompany: site.nmCompany, tpSales1: 'Y', tpSales2: 'Y', tpSales3: 'Y' });
    for (var pg = 1; pg <= 5; pg++) {
      var j = await scmPost({ params: params, pagingPage: String(pg), pagingUnit: String(PAGE), sortField: '', methodName: 'findM1' }, SCM_MOV_URL);
      var rs = (j.grid && j.grid.rows) || [];
      rows = rows.concat(rs);
      if (rs.length < PAGE) break;
    }
    function moveNo(r) {      // 재고이동번호(IONS2…)가 든 필드를 이름 상관없이 찾음
      for (var k in r) { if (typeof r[k] === 'string' && /^ION[A-Z0-9]{8,}$/.test(r[k])) return r[k]; }
      return '';
    }
    return rows.map(function (r) {      // 화면에 쓰는 값만 남김 (운송사·기사는 버림, 이동번호는 정렬용으로만)
      return { car: String(r.noCar || ''), roll: Math.trunc(parseFloat(r.roll || 0)) || 0, kg: parseFloat(r.qtyConvert || 0) || 0, from: String(r.cdWh || ''), to: String(r.cdMoveWh || ''), fromNm: String(r.nmWh || ''), toNm: String(r.nmMoveWh || ''), seq: moveNo(r) };
    });
  }

  // ─────────── 상차된 롤번호 (TMS 상차 목록) — 카드를 눌렀을 때만 조회 ───────────
  function hhmm(v) {
    var s = String(v == null ? '' : v).replace(/\D/g, '');
    if (!s) return '';
    s = s.length <= 4 ? s.padStart(4, '0') : s.padStart(6, '0');
    return s.slice(0, 2) + ':' + s.slice(2, 4);
  }
  async function fetchLoadRolls(site, order) {
    var L = root.Logic, row = order._row || {}, PLANT = site.kw;
    var dtl = (order._dtl || []).filter(function (d) { return String(d.nmPc || '').indexOf(PLANT) >= 0; });
    var defWh = String(row.cdWh || site.main.whs[0]).trim();
    var combos = [], seen = {}, keyOf = {}, picked = {}, order_ = [], firstComp = '';
    dtl.forEach(function (d) {
      var ci = String(d.cdItem == null ? '' : d.cdItem).trim();
      var cw = String(d.cdWh || defWh).trim();
      var k = L.itemKey(d.jbat006, d.jbat007, d.jbat008);
      if (k === '/') k = String(d.nmItem || '').trim();
      if (!firstComp && d.cdCompany) firstComp = String(d.cdCompany).trim();
      if (ci) {
        keyOf[ci] = k; if (order_.indexOf(k) < 0) order_.push(k);
        picked[ci] = (picked[ci] || 0) + (Math.trunc(parseFloat(d.rolePicked || 0)) || 0);
        if (!seen[ci + '|' + cw]) { seen[ci + '|' + cw] = 1; combos.push([ci, cw]); }
      }
    });
    combos = combos.filter(function (c) { return picked[c[0]] > 0; });   // 아직 하나도 안 실은 품목은 조회 생략
    var comps = [];
    [String(row.cdCompany || '').trim(), firstComp, '2000', '9000'].forEach(function (c) { if (c && comps.indexOf(c) < 0) comps.push(c); });
    async function ask(ci, cw, comp) {
      var body = Object.assign({}, row, { cdCompany: comp, platformType: 'ADMIN', cdWh: cw, cdItem: ci, random: Math.random() });
      var r = await tmsPost(TMS_BASE + '/retriveLoadItemList', body);
      return (r.data && typeof r.data === 'object') ? r.data : {};
    }
    var res = await mapLimit(combos, 3, async function (pair) {
      var loaded = [], whs = {}, usedWh = pair[1];
      for (var i = 0; i < comps.length && !loaded.length; i++) {
        var j = await ask(pair[0], pair[1], comps[i]);
        if (Array.isArray(j.loadedItemList) && j.loadedItemList.length) loaded = j.loadedItemList;
        else (j.wareHouseItemList || []).forEach(function (w) { if (w && w.cdWh) whs[String(w.cdWh).trim()] = 1; });
      }
      // 못 찾으면 응답에 있던 다른 창고코드로 다시
      var others = Object.keys(whs).filter(function (w) { return w !== pair[1]; });
      for (var w = 0; w < others.length && !loaded.length; w++) {
        for (var c = 0; c < comps.length && !loaded.length; c++) {
          var j2 = await ask(pair[0], others[w], comps[c]);
          if (Array.isArray(j2.loadedItemList) && j2.loadedItemList.length) { loaded = j2.loadedItemList; usedWh = others[w]; }
        }
      }
      return [pair[0], loaded, usedWh];
    });
    if (res.length && res.every(function (x) { return !x.ok; })) throw new Error('TMS 롤 목록 조회 실패');
    var out = [], seenLot = {};
    res.forEach(function (x) {
      if (!x.ok) return;
      x.v[1].forEach(function (it) {
        if (!it || !it.noLot) return;
        var lot = String(it.noLot).trim();
        if (seenLot[lot]) return;
        seenLot[lot] = 1;
        var ci = String(it.cdItem == null ? x.v[0] : it.cdItem).trim();
        out.push({ lot: lot, wh: String(it.cdWh || x.v[2] || '').trim(), key: keyOf[ci] || keyOf[x.v[0]] || ci, kg: parseFloat(it.qtyTran || 0) || 0, time: hhmm(it.tmScan), ts: String(it.dtScan || '') + String(it.tmScan || '') });
      });
    });
    out.sort(function (a, b) {
      var ia = order_.indexOf(a.key), ib = order_.indexOf(b.key);
      return (ia - ib) || (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);
    });
    return out;
  }

  // ─────────── 입차 현황 (scale 서버) — 차량번호와 시각만 가져와서 씀 ───────────
  // 주소·아이디·비밀번호는 코드에 없고 설정에서 입력합니다. 비어 있으면 조회하지 않음(null).
  var scaleSess = {}, scaleBad = {};      // 공장별 로그인 시각 / 로그인 실패한 계정 기록 (실패하면 같은 계정으로 자동 재시도하지 않음)
  function scaleCfg(site) {
    var url = String(creds['scale_' + site.id + '_url'] || '').trim().replace(/\/login\.do.*$/i, '').replace(/\/+$/, '');
    var id = String(creds['scale_' + site.id + '_id'] || '').trim(), pw = String(creds['scale_' + site.id + '_pw'] || '').trim();
    if (!url && !id && !pw) return null;                                   // 아무것도 안 넣음 = 이 기능 끔
    if (!/^https?:\/\/[^\s\/]+/i.test(url)) { var e = new Error('scale 주소를 확인해 주세요 (http:// 또는 https:// 로 시작)'); e.code = 'SCALE_CFG'; throw e; }
    if (!id || !pw) { var e2 = new Error('scale 아이디·비밀번호를 모두 입력해 주세요'); e2.code = 'SCALE_CFG'; throw e2; }
    return { url: url, id: id, pw: pw, sig: url + '\u0001' + id + '\u0001' + pw };
  }
  async function scaleLogin(site, cfg) {
    if (scaleBad[site.id] === cfg.sig) { var e0 = new Error('scale 로그인 실패 — 설정에서 아이디·비밀번호를 확인하고 \'저장하고 조회\'를 눌러 주세요'); e0.code = 'SCALE_LOGIN'; throw e0; }
    var t = scaleSess[site.id];
    if (t && t.sig === cfg.sig && Date.now() - t.ts < SESSION_MS) return;
    var r = await http({ url: cfg.url + '/login.do?loginID=' + encodeURIComponent(cfg.id) + '&loginPW=' + encodeURIComponent(cfg.pw), method: 'GET', headers: { Accept: 'application/json, text/plain, */*' } });
    var msg = r.data && typeof r.data === 'object' ? r.data.resultMsg : '';
    if (r.status === 200 && msg === 'OK') { scaleSess[site.id] = { ts: Date.now(), sig: cfg.sig }; return; }
    delete scaleSess[site.id];
    if (r.status === 200 && msg === 'DSMTCH') {
      scaleBad[site.id] = cfg.sig;       // 틀린 비밀번호로 계속 시도하면 계정이 잠길 수 있어 다시 시도하지 않음
      var e1 = new Error('scale 로그인 실패 (아이디·비밀번호 불일치) — 설정에서 확인해 주세요'); e1.code = 'SCALE_LOGIN'; throw e1;
    }
    var e2 = new Error('scale 로그인 응답을 확인할 수 없습니다'); e2.code = 'SCALE_LOGIN_X'; throw e2;
  }
  function plate4(s) { var d = String(s == null ? '' : s).replace(/\D+/g, ''); return d.length === 4 ? d : ''; }
  function isMono(d) { return d.length >= 4 && d.split('').every(function (c) { return c === d[0]; }); }
  function pick(list, carKey, timeKey, extra) {
    var out = [];
    (list || []).forEach(function (r) {
      var d = plate4(r[carKey]);
      if (!d || isMono(d)) return;            // 5자리 이상 / 1111 같은 시험용 번호는 뺌
      var o = { car: d, time: hhmm(r[timeKey]), raw: String(r[timeKey] == null ? '' : r[timeKey]) };
      if (extra) extra(o, r);
      out.push(o);
    });
    out.sort(function (a, b) { return a.raw < b.raw ? -1 : a.raw > b.raw ? 1 : 0; });
    return out;
  }
  async function fetchScale(site) {
    var cfg = scaleCfg(site);
    if (!cfg) return null;                    // 설정이 없으면 조회하지 않음
    await scaleLogin(site, cfg);
    var base = cfg.url + '/';
    var jobs = [
      ['arrival', '원료 대기 중', base + 'getArrivalList.do'],
      ['rawIn', '원료 입차 중', base + 'getVehicleList.do?srchInsyaj=&srchInsimp=&srchInserr=&srchInsetc='],
      ['prodIn', '부자재 입차 중', base + 'searchIncomingList.do?searchDay=' + todayStr() + '&productClassification=00&carnum='],
      ['prod', '제품 입차 중', base + 'searchIncomingList.do?searchDay=' + todayStr() + '&productClassification=02&carnum='],      // 02 = 제품
    ];
    var res = await Promise.all(jobs.map(async function (j) {
      try {
        var r = await http({ url: j[2], method: 'GET', headers: { Accept: 'application/json, text/plain, */*' } });
        var d = r.data, list = d && typeof d === 'object' ? (Array.isArray(d) ? d : d.list) : null;
        if (r.status !== 200 || !Array.isArray(list)) throw new Error('응답 형식');
        return { ok: true, list: list };
      } catch (e) { return { ok: false }; }
    }));
    var failed = [];
    res.forEach(function (x, i) { if (!x.ok) failed.push(jobs[i][1]); });
    if (failed.length === jobs.length) { delete scaleSess[site.id]; throw new Error('scale 서버에 연결하지 못했습니다'); }      // 다음 조회 때 로그인부터 다시
    return {
      arrival: res[0].ok ? pick(res[0].list, 'CARNUM', 'RESTIM') : [],
      rawIn: res[1].ok ? pick(res[1].list, 'CARNUM', 'INTIME') : [],
      prodIn: res[2].ok ? pick(res[2].list, 'CARNUM', 'INTIME', function (o, r) { o.plant = String(r.PLNTNM || ''); o.kind = String(r.WEITEM || r.WEICLA || ''); }) : [],
      prod: res[3].ok ? pick(res[3].list, 'CARNUM', 'INTIME') : [],
      failed: failed,
    };
  }

  root.Net = { resetSessions: resetSessions, clearScaleFail: clearScaleFail, tmsLogin: tmsLogin, fetchLoadRolls: fetchLoadRolls, fetchMoves: fetchMoves, fetchScale: fetchScale, getJson: getJson, creds: creds, relay: relay, tmsToken: tmsToken, http: http, fetchOrders: fetchOrders, fetchStock: fetchStock };
})(typeof window !== 'undefined' ? window : globalThis);
