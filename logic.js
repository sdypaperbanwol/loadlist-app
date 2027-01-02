// 상차 대기 계산 로직 (화면·통신과 분리). dy_loadlist.py의 build_report와 같은 규칙.
(function (root) {
  // 공장별 설정: main=본창고 묶음, ext=그 외(반월은 2창고, 시화는 외부) 묶음
  var SITES = {
    banwol: { id: 'banwol', name: '반월', kw: '반월', other: '시화', cdTopPc: '9100', nmTopPc: '신대양제지 반월공장', cdCompany: '9000', nmCompany: '신대양제지반월(주)',
      main: { label: '본공장', short: '본공장', whs: ['9160'] },
      ext: { label: '2창고', short: '2창고', whs: ['9190'], names: { '9190': '2창고' } } },
    sihwa: { id: 'sihwa', name: '시화', kw: '시화', other: '반월', cdTopPc: '2200', nmTopPc: '신대양제지 시화공장', cdCompany: '2000', nmCompany: '신대양제지(주)',
      main: { label: '본공장', short: '본공장', whs: ['2260', '2280'] },
      ext: { label: '외부', short: '외부', whs: ['2261', '2262', '2263', '2270', '2290', '2291', '2292'],
        names: { '2261': '시화 2창고', '2262': '천막A(주차장옆)', '2263': '천막B(대양통운옆)', '2270': 'CY 창고', '2290': '반월2창고', '2291': '임대창고', '2292': '대양천막창고' } } },
  };

  function normNum(v) {
    return String(v == null ? '' : v).trim().replace(/\.0+$/, '');
  }
  function itemKey(j6, j7, j8) {
    return String(j6 == null ? '' : j6).trim() + normNum(j7) + '/' + normNum(j8);
  }
  function parseItemParts(key) {
    var k = String(key || '').trim();
    var m = k.match(/^([A-Za-z가-힣]+)(\d*)\s*\/\s*(\d+)$/);
    if (!m) return [(k.slice(0, 1).toUpperCase() || '기타'), k, 0];
    var g = m[1].toUpperCase();
    return [g, g + m[2], parseInt(m[3], 10)];
  }
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function buildReport(orders, stock) {
    var mainInit = stock.main || {}, secondInit = stock.ext || {};
    var remMain = Object.assign({}, mainInit), remSecond = Object.assign({}, secondInit);
    var sum = function (arr, f) { return arr.reduce(function (s, x) { return s + f(x); }, 0); };

    var sorted = orders.slice().sort(function (a, b) {
      return cmp(a.dispatched === false ? 1 : 0, b.dispatched === false ? 1 : 0) || cmp(-sum(a['품목'], function (i) { return i['상차']; }), -sum(b['품목'], function (i) { return i['상차']; })) ||
        cmp(a['차량'], b['차량']) || cmp(a['주문번호'], b['주문번호']);
    });

    var vehicles = new Map();
    var totNeed = {}, tot2f = {}, totShort = {};
    var add = function (o, k, n) { o[k] = (o[k] || 0) + n; };

    sorted.forEach(function (o) {
      var und = o.dispatched === false;      // 배차 안 된 오더: 재고를 차감하지 않고 '지금 있는 재고'만 보여줌
      var vk = o['차량'] || ('#' + o['주문번호']);
      if (!vehicles.has(vk)) vehicles.set(vk, { '차량': o['차량'], '오더': [], '2공장상차있음': false });
      var v = vehicles.get(vk);
      var left = sum(o['품목'], function (i) { return i['남음']; });
      var started = sum(o['품목'], function (i) { return i['상차']; }) > 0;
      var status = und ? '미배차' : (left === 0 ? '상차완료' : (started ? '상차중' : '대기'));
      var items = [], has2f = false;

      o['품목'].forEach(function (it) {
        var need = it['남음'], k = it['key'];
        var fromMain = 0, from2f = 0, shortage = 0;
        if (need > 0) {
          fromMain = Math.min(need, Math.max(remMain[k] || 0, 0));
          if (!und) remMain[k] = (remMain[k] || 0) - fromMain;
          var after = need - fromMain;
          if (after > 0) {
            from2f = Math.min(after, Math.max(remSecond[k] || 0, 0));
            if (!und) remSecond[k] = (remSecond[k] || 0) - from2f;
            shortage = Math.max(after - from2f, 0);
          }
          add(totNeed, k, need);      // 필요 = 배차된 오더 + 미배차 오더 (오더가 나왔으면 싣는 것으로 봄)
          if (!und) { add(tot2f, k, from2f); add(totShort, k, shortage); }
          if (from2f > 0) { has2f = true; if (!und) v['2공장상차있음'] = true; }
        }
        items.push(Object.assign({}, it, {
          '본창고총': mainInit[k] || 0, '2공장총': secondInit[k] || 0,
          '본창고상차': fromMain, '2공장상차': from2f, '부족롤': shortage,
          '2공장필수': need > 0 && (mainInit[k] || 0) < need && (secondInit[k] || 0) > 0,   // 본창고 재고만으로는 못 채움 (재고 숫자만 비교)
        }));
      });
      v['오더'].push(Object.assign({}, o, { '상태': status, '품목': items, '2공장상차있음': has2f, '2공장필수있음': items.some(function (i) { return i['2공장필수']; }) }));
    });

    var vlist = Array.from(vehicles.values());
    var remain = 0, done = 0, undisp = 0;
    vlist.forEach(function (v) { v['오더'].forEach(function (o) { if (o['상태'] === '미배차') undisp++; else if (o['상태'] === '상차완료') done++; else remain++; }); });

    var keySet = {};
    [mainInit, secondInit, totNeed].forEach(function (m) { Object.keys(m).forEach(function (k) { keySet[k] = 1; }); });
    var map = {};
    Object.keys(keySet).sort().forEach(function (k) {
      var p = parseItemParts(k), id = p[1] + '|' + p[2];
      var r = map[id] || (map[id] = { g: p[0], gsm: p[1], '본창고': 0, '2공장': 0, '본창고kg': 0, '2공장kg': 0, '상차필요': 0, '2공장상차': 0, '부족롤': 0, keys: [], extBy: {} });
      r['본창고'] += mainInit[k] || 0; r['2공장'] += secondInit[k] || 0;
      r['본창고kg'] += (stock.kgMain || {})[k] || 0; r['2공장kg'] += (stock.kgExt || {})[k] || 0;
      r['상차필요'] += totNeed[k] || 0; r['2공장상차'] += tot2f[k] || 0; r['부족롤'] += totShort[k] || 0;
      r.keys.push(k);
      Object.keys(stock.extBy || {}).forEach(function (wh) { var n = (stock.extBy[wh] || {})[k] || 0; if (n) r.extBy[wh] = (r.extBy[wh] || 0) + n; });
    });
    var d = new Date();
    return {
      '차량수': vlist.length, '남은오더': remain, '완료대기오더': done, '미배차오더': undisp, '차량': vlist, '재고맵': map, '창고합': stock.whTot || {},
      '2공장총롤': sum(Object.keys(tot2f), function (k) { return tot2f[k]; }),
      '시각': pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()),
    };
  }

  var api = { SITES: SITES, normNum: normNum, itemKey: itemKey, parseItemParts: parseItemParts, buildReport: buildReport };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
