/* 实时业绩与 GICS 一级行业 Brinson-Fachler 日内归因引擎 (mom/live.js) */
(function () {
  'use strict';

  var DATA = window.MOM_DATA;
  if (!DATA || !DATA.snapshots) return;

  var DATES = DATA.meta.dates || [];
  var MGRS = DATA.managers_meta || [];

  var liveState = {
    date: (function () {
      var g = document.getElementById('globalDate');
      return (g && g.value) || DATA.meta.latest_full_date || DATA.meta.latest_date;
    })(),
    basis: 'aum',        // 'aum' | 'eq'
    filter: 'all',       // 'all' | 'p1' | 'p2'
    sortKey: 'rel_ret',
    sortDir: -1,
    barMode: 'rel',      // 'rel' | 'abs'
    attrTarget: 'combined',
    expanded: {},        // key -> true
    autoSec: 30,
    timer: null,
    fetching: false,
    quotes: {},          // '00700.HK' -> { last, prev, ret, chgPct, name, ts, turnover }
    indices: {},         // 'HSI' | 'HSCEI' | 'HSTECH' -> { last, prev, ret, chgPct, ts }
    sourceLabel: '未连接',
    lastQuoteTs: '',
    lastFetchAt: '',
    lastResult: null
  };

  var charts = {};

  function isHKColor() {
    try { return (localStorage.getItem('mom_color_mode') || 'cn') === 'hk'; } catch (e) { return false; }
  }
  function upHex() { return isHKColor() ? '#1f8a5f' : '#c8322b'; }
  function dnHex() { return isHKColor() ? '#c8322b' : '#1f8a5f'; }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function gridInk() { return isDark() ? '#8b949e' : '#6b7580'; }
  function gridLine() { return isDark() ? '#21262d' : '#eef1f4'; }

  function clsSign(v) {
    if (v == null || isNaN(v) || Math.abs(v) < 1e-9) return 'flat';
    return v > 0 ? 'up' : 'down';
  }
  function fmtPct(v, d, sign) {
    if (v == null || isNaN(v)) return '—';
    var n = (v * 100).toFixed(d == null ? 2 : d);
    return (sign && v > 0 ? '+' : '') + n + '%';
  }
  function fmtBps(v, d, sign) {
    if (v == null || isNaN(v)) return '—';
    var n = (v * 10000).toFixed(d == null ? 1 : d);
    return (sign && v > 0 ? '+' : '') + n;
  }
  function fmtPp(v, d) {
    if (v == null || isNaN(v)) return '—';
    var n = (v * 100).toFixed(d == null ? 2 : d);
    return (v > 0 ? '+' : '') + n + 'pp';
  }
  function fmtNum(v, d, sign) {
    if (v == null || isNaN(v)) return '—';
    var n = Number(v).toLocaleString('zh-CN', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d });
    return (sign && v > 0 ? '+' : '') + n;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || !window.echarts) return null;
    if (!charts[id]) {
      charts[id] = window.echarts.getInstanceByDom(el) || window.echarts.init(el);
      if (window.ResizeObserver) {
        var ro = new ResizeObserver(function () {
          if (charts[id]) charts[id].resize();
        });
        ro.observe(el);
      }
    }
    return charts[id];
  }

  function getSnap() {
    return DATA.snapshots[liveState.date] || DATA.snapshots[DATA.meta.latest_full_date] || DATA.snapshots[DATA.meta.latest_date];
  }

  function getBmContext() {
    var bm = DATA.benchmark || {};
    var compact = bm.daily_weights_compact || {};
    var bmDates = Object.keys(compact).sort();
    var bmDate = bmDates.length ? bmDates[bmDates.length - 1] : '';
    var rawMap = bmDate ? compact[bmDate] : {};
    var memberMap = {};
    (bm.members || []).forEach(function (m) {
      if (m && m.code) memberMap[m.code] = m;
    });
    var weights = {};
    Object.keys(rawMap).forEach(function (c) {
      var val = rawMap[c];
      var w = Array.isArray(val) ? Number(val[0]) : Number(val);
      if (w > 0) weights[c] = w;
    });
    return { bmDate: bmDate, weights: weights, memberMap: memberMap };
  }

  function collectAllCodes() {
    var s = getSnap();
    var bm = getBmContext();
    var set = {};
    if (s && s.holdings) {
      Object.keys(s.holdings).forEach(function (mid) {
        (s.holdings[mid] || []).forEach(function (h) {
          if (!h.is_mmf && h.code && /\.HK$/i.test(h.code)) {
            set[h.code.toUpperCase()] = true;
          }
        });
      });
    }
    Object.keys(bm.weights).forEach(function (c) {
      if (/\.HK$/i.test(c)) set[c.toUpperCase()] = true;
    });
    return Object.keys(set).sort();
  }

  // ==================== 港股实时行情多源抓取引擎 ====================
  function parseTencentBody(text) {
    var out = {};
    var idxOut = {};
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      var eq = line.indexOf('="');
      if (eq < 0) continue;
      var key = line.slice(0, eq).replace(/^var\s+/, '').trim();
      var val = line.slice(eq + 2).replace(/";?\s*$/, '');
      if (!val) continue;
      var p = val.split('~');
      if (p.length < 33) continue;
      var last = parseFloat(p[3]);
      var prev = parseFloat(p[4]);
      var chgPct = parseFloat(p[32]);
      if (isNaN(last) || last <= 0) continue;
      var ret = (!isNaN(prev) && prev > 0) ? ((last - prev) / prev) : (!isNaN(chgPct) ? chgPct / 100 : 0);
      var rec = {
        name: p[1] || '',
        code: p[2] || '',
        last: last,
        prev: prev,
        ret: ret,
        chgPct: !isNaN(chgPct) ? chgPct : ret * 100,
        ts: p[30] || '',
        turnover: parseFloat(p[37]) || 0
      };
      if (key === 'v_r_hkHSI' || key === 'v_hkHSI') idxOut.HSI = rec;
      else if (key === 'v_r_hkHSCEI' || key === 'v_hkHSCEI') idxOut.HSCEI = rec;
      else if (key === 'v_r_hkHSTECH' || key === 'v_hkHSTECH') idxOut.HSTECH = rec;
      else {
        var m = key.match(/hk(\d{5})$/i);
        if (m) out[m[1] + '.HK'] = rec;
      }
    }
    return { quotes: out, indices: idxOut };
  }

  function decodeBuffer(buf) {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch (e) {
      try { return new TextDecoder('gbk').decode(buf); } catch (e2) {
        return new TextDecoder('utf-8').decode(buf);
      }
    }
  }

  function fetchTencentFetch(codes) {
    var batches = [];
    var idxQ = ['r_hkHSI', 'r_hkHSCEI', 'r_hkHSTECH'];
    var allSym = idxQ.concat(codes.map(function (c) { return 'r_hk' + c.split('.')[0].padStart(5, '0'); }));
    var chunk = 60;
    for (var i = 0; i < allSym.length; i += chunk) {
      batches.push(allSym.slice(i, i + chunk));
    }
    return Promise.all(batches.map(function (b) {
      var url = 'https://qt.gtimg.cn/q=' + b.join(',') + '&_=' + Date.now();
      return fetch(url, { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
        .then(function (buf) { return parseTencentBody(decodeBuffer(buf)); });
    })).then(function (parts) {
      var quotes = {}, indices = {};
      parts.forEach(function (pt) {
        Object.assign(quotes, pt.quotes);
        Object.assign(indices, pt.indices);
      });
      if (Object.keys(quotes).length === 0) throw new Error('Empty Tencent fetch response');
      return { quotes: quotes, indices: indices, source: '腾讯港股实时源 (r_hk · 直连)' };
    });
  }

  function fetchTencentScript(codes) {
    var idxQ = ['r_hkHSI', 'r_hkHSCEI', 'r_hkHSTECH'];
    var allSym = idxQ.concat(codes.map(function (c) { return 'r_hk' + c.split('.')[0].padStart(5, '0'); }));
    var batches = [];
    for (var i = 0; i < allSym.length; i += 60) batches.push(allSym.slice(i, i + 60));

    return Promise.all(batches.map(function (b) {
      return new Promise(function (resolve, reject) {
        var sc = document.createElement('script');
        sc.charset = 'gbk';
        sc.src = 'https://qt.gtimg.cn/q=' + b.join(',') + '&_=' + Date.now();
        var done = false;
        var t = setTimeout(function () { if (!done) { done = true; sc.remove(); reject(new Error('timeout')); } }, 12000);
        sc.onload = function () {
          if (done) return;
          done = true; clearTimeout(t);
          var lines = [];
          b.forEach(function (sym) {
            var k = 'v_' + sym;
            if (typeof window[k] === 'string') lines.push(k + '="' + window[k] + '";');
          });
          sc.remove();
          resolve(parseTencentBody(lines.join('\n')));
        };
        sc.onerror = function () {
          if (done) return;
          done = true; clearTimeout(t); sc.remove();
          reject(new Error('script error'));
        };
        document.head.appendChild(sc);
      });
    })).then(function (parts) {
      var quotes = {}, indices = {};
      parts.forEach(function (pt) {
        Object.assign(quotes, pt.quotes);
        Object.assign(indices, pt.indices);
      });
      if (Object.keys(quotes).length === 0) throw new Error('Empty Tencent script response');
      return { quotes: quotes, indices: indices, source: '腾讯港股实时源 (r_hk · Script)' };
    });
  }

  function fetchEastMoneyJsonp(codes) {
    var secids = ['100.HSI', '100.HSCEI', '124.HSTECH'].concat(
      codes.map(function (c) { return '116.' + c.split('.')[0].padStart(5, '0'); })
    );
    var batches = [];
    for (var i = 0; i < secids.length; i += 80) batches.push(secids.slice(i, i + 80));

    return Promise.all(batches.map(function (b, idx) {
      return new Promise(function (resolve, reject) {
        var cbName = '_emLiveCb_' + Date.now() + '_' + idx + '_' + Math.floor(Math.random() * 1e5);
        var sc = document.createElement('script');
        var done = false;
        var t = setTimeout(function () {
          if (!done) { done = true; delete window[cbName]; sc.remove(); reject(new Error('EM timeout')); }
        }, 12000);
        window[cbName] = function (resp) {
          if (done) return;
          done = true; clearTimeout(t); delete window[cbName]; sc.remove();
          resolve(resp);
        };
        sc.onerror = function () {
          if (done) return;
          done = true; clearTimeout(t); delete window[cbName]; sc.remove();
          reject(new Error('EM script error'));
        };
        sc.src = 'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f14,f2,f3,f18&secids=' + b.join(',') + '&cb=' + cbName;
        document.head.appendChild(sc);
      });
    })).then(function (resps) {
      var quotes = {}, indices = {};
      resps.forEach(function (resp) {
        var diff = resp && resp.data && resp.data.diff;
        if (!Array.isArray(diff)) return;
        diff.forEach(function (it) {
          var code = String(it.f12 || '');
          var last = Number(it.f2);
          var prev = Number(it.f18);
          var chgPct = Number(it.f3);
          if (!code || isNaN(last) || last <= 0) return;
          var ret = (!isNaN(prev) && prev > 0) ? ((last - prev) / prev) : (!isNaN(chgPct) ? chgPct / 100 : 0);
          var rec = { name: it.f14 || code, code: code, last: last, prev: prev, ret: ret, chgPct: !isNaN(chgPct) ? chgPct : ret * 100, ts: '' };
          if (code === 'HSI' || code === 'HSCEI' || code === 'HSTECH') indices[code] = rec;
          else if (/^\d{5}$/.test(code)) quotes[code + '.HK'] = rec;
        });
      });
      if (Object.keys(quotes).length === 0) throw new Error('Empty EastMoney response');
      return { quotes: quotes, indices: indices, source: '东方财富港股实时源 (JSONP 备源)' };
    });
  }

  function fetchAllLiveQuotes() {
    var codes = collectAllCodes();
    return fetchTencentFetch(codes)
      .catch(function () { return fetchTencentScript(codes); })
      .catch(function () { return fetchEastMoneyJsonp(codes); });
  }

  // ==================== 实时业绩与 Brinson-Fachler 归因计算 ====================
  function computeEntityMetrics(entity, holdingsMap, eqPos, aumEnd, bmInfo, quotes, basis) {
    // holdingsMap: code -> { w_aum, name, ind }
    var cashW = Math.max(0, 1 - eqPos);
    var isEq = (basis === 'eq');
    var scale = (isEq && eqPos > 1e-8) ? (1 / eqPos) : 1;

    var portRet = 0;
    var covW = 0;
    var secPort = {};  // ind -> { w, wRet, covW }
    var stockDrivers = [];

    var allCodes = {};
    Object.keys(holdingsMap).forEach(function (c) { allCodes[c] = true; });
    Object.keys(bmInfo.weights).forEach(function (c) { allCodes[c] = true; });

    var diffSum = 0;
    Object.keys(allCodes).forEach(function (c) {
      var pm = holdingsMap[c];
      var wp = pm ? (pm.w_aum * scale) : 0;
      var wb = bmInfo.weights[c] || 0;
      diffSum += Math.abs(wp - wb);

      var q = quotes[c];
      var r = q ? q.ret : 0;
      var hasQ = !!q;

      if (pm && wp > 0) {
        if (hasQ) covW += pm.w_aum;
        portRet += wp * r;
        var ind = pm.ind || (bmInfo.memberMap[c] && bmInfo.memberMap[c].ind) || '其他';
        if (!secPort[ind]) secPort[ind] = { w: 0, wRet: 0 };
        secPort[ind].w += wp;
        secPort[ind].wRet += wp * r;
      }

      var actW = wp - wb;
      if (Math.abs(actW) > 1e-6) {
        var metaC = bmInfo.memberMap[c] || {};
        stockDrivers.push({
          code: c,
          name: (pm && pm.name) || metaC.name || (q && q.name) || c,
          ind: (pm && pm.ind) || metaC.ind || '其他',
          wp: wp,
          wb: wb,
          activeW: actW,
          ret: r,
          last: q ? q.last : null,
          contrib: actW * (r - bmInfo.bmRet)
        });
      }
    });

    var activeShare = isEq ? (0.5 * diffSum) : (0.5 * (diffSum + cashW));
    var relRet = portRet - bmInfo.bmRet;
    var pnlM = aumEnd * 100 * (isEq ? (portRet * eqPos) : portRet);

    // GICS 一级行业 Brinson-Fachler 精确拆解
    var secKeys = {};
    Object.keys(secPort).forEach(function (k) { secKeys[k] = true; });
    Object.keys(bmInfo.sectors).forEach(function (k) { secKeys[k] = true; });

    var sectorRows = [];
    var totAlloc = 0, totSelect = 0, totInteract = 0;

    Object.keys(secKeys).forEach(function (ind) {
      var sp = secPort[ind] || { w: 0, wRet: 0 };
      var sb = bmInfo.sectors[ind] || { w: 0, ret: 0 };
      var wp = sp.w;
      var wb = sb.w;
      var rb = sb.ret;
      var rp = wp > 1e-9 ? (sp.wRet / wp) : rb;

      var alloc = (wp - wb) * (rb - bmInfo.bmRet);
      var select = wb * (rp - rb);
      var interact = (wp - wb) * (rp - rb);
      var total = alloc + select + interact;

      totAlloc += alloc;
      totSelect += select;
      totInteract += interact;

      sectorRows.push({
        ind: ind,
        wp: wp,
        wb: wb,
        activeW: wp - wb,
        rp: wp > 1e-9 ? rp : null,
        rb: wb > 1e-9 ? rb : null,
        alloc: alloc,
        select: select,
        interact: interact,
        total: total
      });
    });

    sectorRows.sort(function (a, b) { return Math.abs(b.total) - Math.abs(a.total); });

    // AUM 口径下现金/货基效应 = (cashW - 0) * (0 - R_B) = -cashW * R_B
    // 严格满足: sum(sector.total) + cashEffect === portRet - bmRet (0.00 bps 残差)
    var cashEffect = isEq ? 0 : (-cashW * bmInfo.bmRet);

    stockDrivers.sort(function (a, b) { return b.contrib - a.contrib; });
    var topPos = stockDrivers.filter(function (x) { return x.contrib > 0; }).slice(0, 5);
    var topNeg = stockDrivers.filter(function (x) { return x.contrib < 0; }).slice(-5).reverse();

    return {
      id: entity.id,
      name: entity.name,
      subLabel: entity.subLabel,
      group: entity.group,
      isSummary: !!entity.isSummary,
      isTotal: !!entity.isTotal,
      color: entity.color || '#2b5f8a',
      aum_end: aumEnd,
      eq_pos: eqPos,
      cash_w: cashW,
      cov_pct: eqPos > 1e-8 ? (covW / eqPos) : 1,
      abs_ret: portRet,
      bm_ret: bmInfo.bmRet,
      rel_ret: relRet,
      rel_bps: relRet * 10000,
      pnl_m: pnlM,
      alloc_bps: totAlloc * 10000,
      select_bps: (totSelect + totInteract) * 10000,
      select_pure_bps: totSelect * 10000,
      interact_bps: totInteract * 10000,
      cash_bps: cashEffect * 10000,
      active_share: activeShare,
      sectors: sectorRows,
      topPos: topPos,
      topNeg: topNeg
    };
  }

  function computeAll() {
    var s = getSnap();
    var bm = getBmContext();
    var quotes = liveState.quotes;

    // 1. 基准 HKCCMCN1 实时穿透收益与行业权重/收益
    var bmWTotal = 0;
    var bmRetSum = 0;
    var bmCovW = 0;
    var bmSecAcc = {}; // ind -> { w, wRet }

    Object.keys(bm.weights).forEach(function (c) {
      var w = bm.weights[c];
      bmWTotal += w;
    });
    var normBmW = {};
    Object.keys(bm.weights).forEach(function (c) {
      var w = bmWTotal > 1e-9 ? (bm.weights[c] / bmWTotal) : 0;
      normBmW[c] = w;
      var q = quotes[c];
      var r = q ? q.ret : 0;
      if (q) bmCovW += w;
      bmRetSum += w * r;
      var ind = (bm.memberMap[c] && bm.memberMap[c].ind) || '其他';
      if (!bmSecAcc[ind]) bmSecAcc[ind] = { w: 0, wRet: 0 };
      bmSecAcc[ind].w += w;
      bmSecAcc[ind].wRet += w * r;
    });

    var bmSectors = {};
    Object.keys(bmSecAcc).forEach(function (ind) {
      var acc = bmSecAcc[ind];
      bmSectors[ind] = {
        w: acc.w,
        ret: acc.w > 1e-9 ? (acc.wRet / acc.w) : 0
      };
    });

    var bmInfo = {
      bmDate: bm.bmDate,
      weights: normBmW,
      memberMap: bm.memberMap,
      bmRet: bmRetSum,
      bmCov: bmCovW,
      sectors: bmSectors
    };

    // 2. 构建每个管理人及组合(总体/1号/2号)的底层股票权重映射
    function buildMgrMap(mid) {
      var hlist = (s.holdings && s.holdings[mid]) || [];
      var map = {};
      var eqPos = 0;
      hlist.forEach(function (h) {
        if (h.is_mmf || !h.code) return;
        var c = String(h.code).toUpperCase();
        var w = Number(h.weight) || 0;
        if (w <= 0) return;
        eqPos += w;
        if (!map[c]) map[c] = { w_aum: 0, name: h.name || c, ind: h.ind || '其他' };
        map[c].w_aum += w;
      });
      return { map: map, eqPos: eqPos };
    }

    function mergeManagers(mgrIds) {
      var totalAum = 0;
      var map = {};
      var eqPosSum = 0;
      mgrIds.forEach(function (mid) {
        var mObj = s.managers && s.managers[mid];
        if (!mObj) return;
        var aum = Number(mObj.aum_end) || 0;
        totalAum += aum;
      });
      mgrIds.forEach(function (mid) {
        var mObj = s.managers && s.managers[mid];
        if (!mObj || totalAum <= 1e-9) return;
        var aum = Number(mObj.aum_end) || 0;
        var share = aum / totalAum;
        var built = buildMgrMap(mid);
        eqPosSum += share * built.eqPos;
        Object.keys(built.map).forEach(function (c) {
          var item = built.map[c];
          if (!map[c]) map[c] = { w_aum: 0, name: item.name, ind: item.ind };
          map[c].w_aum += share * item.w_aum;
        });
      });
      return { map: map, eqPos: eqPosSum, aum: totalAum };
    }

    var p1Ids = MGRS.filter(function (m) { return m.portfolio_key === 'p1' && s.managers && s.managers[m.id]; }).map(function (m) { return m.id; });
    var p2Ids = MGRS.filter(function (m) { return m.portfolio_key === 'p2' && s.managers && s.managers[m.id]; }).map(function (m) { return m.id; });
    var allIds = p1Ids.concat(p2Ids);

    var combData = mergeManagers(allIds);
    var p1Data = mergeManagers(p1Ids);
    var p2Data = mergeManagers(p2Ids);

    var summaries = [];
    summaries.push(computeEntityMetrics(
      { id: 'combined', name: '总体产品（合并）', subLabel: '全部 ' + allIds.length + ' 家管理人', group: 'all', isSummary: true, isTotal: true, color: '#2b5f8a' },
      combData.map, combData.eqPos, combData.aum, bmInfo, quotes, liveState.basis
    ));
    if (p1Ids.length) {
      summaries.push(computeEntityMetrics(
        { id: 'p1', name: '1号产品', subLabel: '1号组合 (' + p1Ids.length + ' 家)', group: 'p1', isSummary: true, color: '#2b5f8a' },
        p1Data.map, p1Data.eqPos, p1Data.aum, bmInfo, quotes, liveState.basis
      ));
    }
    if (p2Ids.length) {
      summaries.push(computeEntityMetrics(
        { id: 'p2', name: '2号产品', subLabel: '2号组合 (' + p2Ids.length + ' 家)', group: 'p2', isSummary: true, color: '#5b4a8a' },
        p2Data.map, p2Data.eqPos, p2Data.aum, bmInfo, quotes, liveState.basis
      ));
    }

    var managers = [];
    MGRS.forEach(function (meta) {
      var mObj = s.managers && s.managers[meta.id];
      if (!mObj) return;
      var built = buildMgrMap(meta.id);
      managers.push(computeEntityMetrics(
        { id: meta.id, name: meta.name, subLabel: meta.portfolio_name, group: meta.portfolio_key, isSummary: false, color: meta.color },
        built.map, built.eqPos, Number(mObj.aum_end) || 0, bmInfo, quotes, liveState.basis
      ));
    });

    var byId = {};
    summaries.concat(managers).forEach(function (r) { byId[r.id] = r; });

    return {
      holdDate: s.date,
      bmInfo: bmInfo,
      summaries: summaries,
      managers: managers,
      byId: byId
    };
  }

  // ==================== 渲染：状态栏与 Hero KPIs ====================
  function renderStatusBar(res) {
    var dot = document.getElementById('liveDot');
    var txt = document.getElementById('liveStatusText');
    if (dot) {
      dot.className = 'live-dot' + (liveState.fetching ? ' loading' : (Object.keys(liveState.quotes).length ? '' : ' err'));
    }
    if (txt) {
      var tsNote = liveState.lastQuoteTs ? (' · 港股行情时间 ' + liveState.lastQuoteTs) : '';
      var covNote = res ? (' · 覆盖 ' + Object.keys(liveState.quotes).length + ' 只港股') : '';
      txt.innerHTML = '<b>' + esc(liveState.sourceLabel) + '</b>' + esc(tsNote + covNote);
    }

    function setPill(id, label, ret, last) {
      var el = document.getElementById(id);
      if (!el) return;
      if (ret == null || isNaN(ret)) { el.innerHTML = label + ' <b>—</b>'; return; }
      var cls = clsSign(ret);
      var pxStr = last != null ? (' ' + fmtNum(last, 0) + ' ') : ' ';
      el.innerHTML = label + pxStr + '<b class="' + cls + '">' + fmtPct(ret, 2, true) + '</b>';
    }
    setPill('pillBm', 'HKCCMCN1 实时', res ? res.bmInfo.bmRet : null, null);
    var hsi = liveState.indices.HSI;
    var hscei = liveState.indices.HSCEI;
    setPill('pillHsi', '恒指', hsi ? hsi.ret : null, hsi ? hsi.last : null);
    setPill('pillHscei', '国指', hscei ? hscei.ret : null, hscei ? hscei.last : null);
  }

  function renderKpis(res) {
    var host = document.getElementById('liveKpis');
    var sub = document.getElementById('liveSubStrip');
    if (!host || !res) return;

    var comb = res.byId.combined;
    var p1 = res.byId.p1;
    var p2 = res.byId.p2;
    var bmRet = res.bmInfo.bmRet;
    var basisLabel = liveState.basis === 'aum' ? 'AUM 总资产口径' : '股票底仓 100% 口径';

    var cards = [
      {
        l: '总体产品 · 日内绝对收益',
        v: fmtPct(comb.abs_ret, 2, true),
        cls: clsSign(comb.abs_ret),
        s: '预估日内盈亏 ' + fmtNum(comb.pnl_m, 1, true) + ' 百万 · 仓位 ' + fmtPct(comb.eq_pos, 1)
      },
      {
        l: '总体产品 · 日内相对超额',
        v: fmtPct(comb.rel_ret, 2, true),
        cls: clsSign(comb.rel_ret),
        s: fmtBps(comb.rel_ret, 1, true) + ' bps · 配置 ' + fmtBps(comb.alloc_bps / 10000, 1, true) + ' / 选股 ' + fmtBps(comb.select_bps / 10000, 1, true)
      },
      {
        l: 'HKCCMCN1 实时基准',
        v: fmtPct(bmRet, 2, true),
        cls: clsSign(bmRet),
        s: '411 只成分股实时穿透 · 覆盖率 ' + fmtPct(res.bmInfo.bmCov, 1)
      },
      {
        l: '1号产品 · 绝对 / 相对',
        v: p1 ? (fmtPct(p1.abs_ret, 2, true) + ' / ' + fmtPct(p1.rel_ret, 2, true)) : '—',
        cls: p1 ? clsSign(p1.rel_ret) : 'flat',
        s: p1 ? ('规模 ' + fmtNum(p1.aum_end, 2) + ' 亿 · 预估盈亏 ' + fmtNum(p1.pnl_m, 1, true) + ' 百万') : '当日未归档'
      },
      {
        l: '2号产品 · 绝对 / 相对',
        v: p2 ? (fmtPct(p2.abs_ret, 2, true) + ' / ' + fmtPct(p2.rel_ret, 2, true)) : '—',
        cls: p2 ? clsSign(p2.rel_ret) : 'flat',
        s: p2 ? ('规模 ' + fmtNum(p2.aum_end, 2) + ' 亿 · 预估盈亏 ' + fmtNum(p2.pnl_m, 1, true) + ' 百万') : '当日未归档'
      }
    ];

    host.innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="l">' + esc(c.l) + '</div><div class="v ' + c.cls + '">' + esc(c.v) + '</div><div class="s">' + esc(c.s) + '</div></div>';
    }).join('');

    if (sub) {
      var winCnt = res.managers.filter(function (m) { return m.rel_ret > 0; }).length;
      sub.innerHTML =
        '<span>当前口径：<b>' + basisLabel + '</b></span>' +
        '<span>跑赢基准管理人：<b>' + winCnt + ' / ' + res.managers.length + '</b> 家</span>' +
        '<span>持仓截面：<b>' + esc(res.holdDate) + '</b></span>' +
        '<span>基准权重日：<b>' + esc(res.bmInfo.bmDate) + '</b></span>' +
        '<span>上次拉取：<b>' + esc(liveState.lastFetchAt || '—') + '</b></span>';
    }
  }

  // ==================== 渲染：可展开明细抽屉 (GICS 行业超低配 + Brinson 归因) ====================
  function renderDrawerHtml(r) {
    var maxAw = 0.01;
    r.sectors.forEach(function (s) {
      if (Math.abs(s.activeW) > maxAw) maxAw = Math.abs(s.activeW);
    });

    var sectorTrs = r.sectors.map(function (s) {
      var barW = Math.min(100, Math.round((Math.abs(s.activeW) / maxAw) * 100));
      var barColor = s.activeW >= 0 ? upHex() : dnHex();
      return '<tr>' +
        '<td class="l"><b>' + esc(s.ind) + '</b></td>' +
        '<td>' + fmtPct(s.wp, 2) + '</td>' +
        '<td>' + fmtPct(s.wb, 2) + '</td>' +
        '<td class="' + clsSign(s.activeW) + '"><div class="aw-cell"><span>' + fmtPp(s.activeW, 2) + '</span><span class="aw-bar-wrap"><span class="aw-bar-fill" style="display:block;width:' + barW + '%;background:' + barColor + '"></span></span></div></td>' +
        '<td class="' + clsSign(s.rp) + '">' + (s.rp == null ? '—' : fmtPct(s.rp, 2, true)) + '</td>' +
        '<td class="' + clsSign(s.rb) + '">' + (s.rb == null ? '—' : fmtPct(s.rb, 2, true)) + '</td>' +
        '<td class="' + clsSign(s.alloc) + '">' + fmtBps(s.alloc, 1, true) + '</td>' +
        '<td class="' + clsSign(s.select) + '">' + fmtBps(s.select, 1, true) + '</td>' +
        '<td class="' + clsSign(s.interact) + '">' + fmtBps(s.interact, 1, true) + '</td>' +
        '<td class="' + clsSign(s.total) + '"><b>' + fmtBps(s.total, 1, true) + '</b></td>' +
      '</tr>';
    }).join('');

    var cashTr = '';
    if (liveState.basis === 'aum' && r.cash_w > 1e-6) {
      cashTr = '<tr class="row-cash">' +
        '<td class="l"><b>现金 / 货基（仓位效应）</b></td>' +
        '<td>' + fmtPct(r.cash_w, 2) + '</td>' +
        '<td>0.00%</td>' +
        '<td class="flat">+' + (r.cash_w * 100).toFixed(2) + 'pp</td>' +
        '<td class="flat">0.00%</td>' +
        '<td class="' + clsSign(r.bm_ret) + '">' + fmtPct(r.bm_ret, 2, true) + '</td>' +
        '<td class="' + clsSign(r.cash_bps) + '">' + fmtNum(r.cash_bps, 1, true) + '</td>' +
        '<td class="flat">0.0</td>' +
        '<td class="flat">0.0</td>' +
        '<td class="' + clsSign(r.cash_bps) + '"><b>' + fmtNum(r.cash_bps, 1, true) + '</b></td>' +
      '</tr>';
    }

    var sumTr = '<tr class="row-sum">' +
      '<td class="l">合计（精确校验 = 相对超额）</td>' +
      '<td>' + (liveState.basis === 'aum' ? '100.00%' : '100.00%') + '</td>' +
      '<td>100.00%</td>' +
      '<td class="flat">0.00pp</td>' +
      '<td class="' + clsSign(r.abs_ret) + '">' + fmtPct(r.abs_ret, 2, true) + '</td>' +
      '<td class="' + clsSign(r.bm_ret) + '">' + fmtPct(r.bm_ret, 2, true) + '</td>' +
      '<td class="' + clsSign(r.alloc_bps + r.cash_bps) + '">' + fmtNum(r.alloc_bps + r.cash_bps, 1, true) + '</td>' +
      '<td class="' + clsSign(r.select_pure_bps) + '">' + fmtNum(r.select_pure_bps, 1, true) + '</td>' +
      '<td class="' + clsSign(r.interact_bps) + '">' + fmtNum(r.interact_bps, 1, true) + '</td>' +
      '<td class="' + clsSign(r.rel_bps) + '">' + fmtNum(r.rel_bps, 1, true) + ' bps</td>' +
    '</tr>';

    function stockTable(arr, emptyText) {
      if (!arr || !arr.length) return '<div style="font-size:11.5px;color:var(--ink3);padding:6px 0">' + emptyText + '</div>';
      return '<div class="tw"><table><thead><tr><th class="l">代码</th><th class="l">名称</th><th class="l">行业</th><th>主动权重</th><th>日内涨跌</th><th>超额贡献(bps)</th></tr></thead><tbody>' +
        arr.map(function (x) {
          return '<tr>' +
            '<td class="l"><code>' + esc(x.code) + '</code></td>' +
            '<td class="l">' + esc(x.name) + '</td>' +
            '<td class="l">' + esc(x.ind) + '</td>' +
            '<td class="' + clsSign(x.activeW) + '">' + fmtPp(x.activeW, 2) + '</td>' +
            '<td class="' + clsSign(x.ret) + '">' + fmtPct(x.ret, 2, true) + '</td>' +
            '<td class="' + clsSign(x.contrib) + '"><b>' + fmtBps(x.contrib, 1, true) + '</b></td>' +
          '</tr>';
        }).join('') +
      '</tbody></table></div>';
    }

    var mgrLink = !r.isSummary
      ? ('<a href="./managers.html?mgr=' + encodeURIComponent(r.id) + '" style="font-size:11.5px;font-weight:600">前往管理人深度透视 →</a>')
      : '';

    return '<div class="attr-drawer">' +
      '<div class="attr-head">' +
        '<div class="attr-title">' +
          '<span class="mgr-dot" style="background:' + esc(r.color) + '"></span>' +
          '<span>' + esc(r.name) + ' · GICS 一级行业超低配与 Brinson-Fachler 实时归因</span>' +
          mgrLink +
        '</div>' +
        '<div class="attr-summary-pills">' +
          '<span class="attr-pill">股票仓位 <b>' + fmtPct(r.eq_pos, 1) + '</b></span>' +
          '<span class="attr-pill">Active Share <b>' + fmtPct(r.active_share, 1) + '</b></span>' +
          '<span class="attr-pill">配置效应 <b class="' + clsSign(r.alloc_bps) + '">' + fmtNum(r.alloc_bps, 1, true) + ' bps</b></span>' +
          '<span class="attr-pill">选股效应 <b class="' + clsSign(r.select_pure_bps) + '">' + fmtNum(r.select_pure_bps, 1, true) + ' bps</b></span>' +
          '<span class="attr-pill">交互效应 <b class="' + clsSign(r.interact_bps) + '">' + fmtNum(r.interact_bps, 1, true) + ' bps</b></span>' +
          (liveState.basis === 'aum' ? '<span class="attr-pill">现金效应 <b class="' + clsSign(r.cash_bps) + '">' + fmtNum(r.cash_bps, 1, true) + ' bps</b></span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="attr-subtbl"><div class="tw"><table>' +
        '<thead><tr>' +
          '<th class="l">GICS 一级行业</th><th>组合权重</th><th>基准权重</th><th>超 / 低配</th>' +
          '<th>组合行业涨跌</th><th>基准行业涨跌</th><th>配置(bps)</th><th>选股(bps)</th><th>交互(bps)</th><th>合计贡献(bps)</th>' +
        '</tr></thead>' +
        '<tbody>' + sectorTrs + cashTr + sumTr + '</tbody>' +
      '</table></div></div>' +
      '<div class="attr-stocks-grid">' +
        '<div class="attr-stock-box"><h4>日内超额正贡献 Top 5（个股主动权重 × 相对基准收益）</h4>' + stockTable(r.topPos, '暂无正超额贡献个股') + '</div>' +
        '<div class="attr-stock-box"><h4>日内超额负拖累 Top 5（个股主动权重 × 相对基准收益）</h4>' + stockTable(r.topNeg, '暂无负超额拖累个股') + '</div>' +
      '</div>' +
    '</div>';
  }

  // ==================== 渲染：主表格 ====================
  function renderTable(res) {
    var tb = document.querySelector('#liveTable tbody');
    if (!tb || !res) return;

    var hdEl = document.getElementById('liveHoldDate');
    var bmEl = document.getElementById('liveBmDate');
    if (hdEl) hdEl.textContent = res.holdDate || '—';
    if (bmEl) bmEl.textContent = res.bmInfo.bmDate || '—';

    var sumRows = res.summaries.filter(function (r) {
      if (liveState.filter === 'p1') return r.id === 'p1';
      if (liveState.filter === 'p2') return r.id === 'p2';
      return true;
    });
    var mgrRows = res.managers.filter(function (r) {
      if (liveState.filter === 'p1') return r.group === 'p1';
      if (liveState.filter === 'p2') return r.group === 'p2';
      return true;
    }).slice().sort(function (a, b) {
      var k = liveState.sortKey;
      var va = a[k] == null ? -1e9 : a[k];
      var vb = b[k] == null ? -1e9 : b[k];
      return (va - vb) * liveState.sortDir;
    });

    function buildRowHtml(r) {
      var isOpen = !!liveState.expanded[r.id];
      var trCls = r.isSummary ? ('row-summary' + (r.isTotal ? ' row-total' : '')) : '';
      var badgeCls = r.group === 'p1' ? 'p1' : (r.group === 'p2' ? 'p2' : '');
      var mainTr = '<tr class="' + trCls + '" data-rid="' + esc(r.id) + '">' +
        '<td class="l">' +
          '<button type="button" class="mgr-toggle-btn' + (isOpen ? ' open' : '') + '" data-toggle-id="' + esc(r.id) + '">' +
            '<span class="chev">▸</span>' +
            '<span class="mgr-dot" style="background:' + esc(r.color) + '"></span>' +
            '<span>' + esc(r.name) + '</span>' +
          '</button>' +
        '</td>' +
        '<td class="l"><span class="tag ' + badgeCls + '">' + esc(r.subLabel) + '</span></td>' +
        '<td>' + fmtNum(r.aum_end, 2) + '</td>' +
        '<td>' + fmtPct(r.eq_pos, 1) + '</td>' +
        '<td class="' + clsSign(r.abs_ret) + '"><b>' + fmtPct(r.abs_ret, 2, true) + '</b></td>' +
        '<td class="' + clsSign(r.rel_ret) + '"><b>' + fmtPct(r.rel_ret, 2, true) + '</b></td>' +
        '<td class="' + clsSign(r.rel_bps) + '">' + fmtNum(r.rel_bps, 1, true) + '</td>' +
        '<td class="' + clsSign(r.pnl_m) + '">' + fmtNum(r.pnl_m, 2, true) + '</td>' +
        '<td class="' + clsSign(r.alloc_bps) + '">' + fmtNum(r.alloc_bps, 1, true) + '</td>' +
        '<td class="' + clsSign(r.select_bps) + '">' + fmtNum(r.select_bps, 1, true) + '</td>' +
        '<td class="' + clsSign(r.cash_bps) + '">' + (liveState.basis === 'aum' ? fmtNum(r.cash_bps, 1, true) : '—') + '</td>' +
        '<td>' + fmtPct(r.active_share, 1) + '</td>' +
      '</tr>';

      if (!isOpen) return mainTr;
      return mainTr + '<tr class="expand-row"><td colspan="12">' + renderDrawerHtml(r) + '</td></tr>';
    }

    var html = sumRows.map(buildRowHtml).join('');
    html += '<tr class="row-sep"><td colspan="12">9 家管理人明细（点击管理人名称展开 GICS 一级行业超低配与归因贡献）</td></tr>';
    html += mgrRows.map(buildRowHtml).join('');
    tb.innerHTML = html;

    // 绑定展开/收起按钮
    tb.querySelectorAll('[data-toggle-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = this.getAttribute('data-toggle-id');
        if (liveState.expanded[id]) {
          delete liveState.expanded[id];
        } else {
          liveState.expanded[id] = true;
          liveState.attrTarget = id;
          var sel = document.getElementById('liveAttrTarget');
          if (sel) sel.value = id;
          renderAttrChart(liveState.lastResult);
        }
        renderTable(liveState.lastResult);
        syncExpandAllBtn();
      });
    });

    // 排序箭头高亮
    document.querySelectorAll('#liveTable th.sortable').forEach(function (th) {
      th.classList.remove('sort-asc', 'sort-desc');
      if (th.getAttribute('data-lk') === liveState.sortKey) {
        th.classList.add(liveState.sortDir > 0 ? 'sort-asc' : 'sort-desc');
      }
    });
  }

  function syncExpandAllBtn() {
    var btn = document.getElementById('liveExpandAllBtn');
    if (!btn || !liveState.lastResult) return;
    var anyOpen = Object.keys(liveState.expanded).length > 0;
    btn.textContent = anyOpen ? '收起全部' : '展开全部';
  }

  // ==================== 渲染：双 ECharts 图表 ====================
  function renderPerfChart(res) {
    var ch = getChart('chartLivePerf');
    if (!ch || !res) return;
    var items = res.summaries.concat(res.managers);
    var isRel = (liveState.barMode === 'rel');
    var sorted = items.slice().sort(function (a, b) {
      return (isRel ? a.rel_ret : a.abs_ret) - (isRel ? b.rel_ret : b.abs_ret);
    });

    var markLine = !isRel ? {
      silent: true,
      symbol: 'none',
      lineStyle: { type: 'dashed', color: '#a9812f', width: 1.5 },
      label: { formatter: 'HKCCMCN1 ' + fmtPct(res.bmInfo.bmRet, 2, true), color: '#a9812f', fontSize: 10.5 },
      data: [{ xAxis: +(res.bmInfo.bmRet * 100).toFixed(3) }]
    } : {
      silent: true,
      symbol: 'none',
      lineStyle: { type: 'dashed', color: '#9aa3ad', width: 1 },
      data: [{ xAxis: 0 }]
    };

    ch.setOption({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        formatter: function (params) {
          var p = params[0];
          if (!p) return '';
          var it = sorted[p.dataIndex];
          return '<b>' + esc(it.name) + '</b> (' + esc(it.subLabel) + ')<br>' +
            '日内绝对收益: ' + fmtPct(it.abs_ret, 2, true) + '<br>' +
            '日内相对超额: ' + fmtPct(it.rel_ret, 2, true) + ' (' + fmtNum(it.rel_bps, 1, true) + ' bps)<br>' +
            '预估盈亏: ' + fmtNum(it.pnl_m, 2, true) + ' 百万';
        }
      },
      grid: { left: 104, right: 56, top: 24, bottom: 26, containLabel: false },
      xAxis: {
        type: 'value',
        axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridLine() } }
      },
      yAxis: {
        type: 'category',
        data: sorted.map(function (x) { return x.name; }),
        axisLabel: { color: gridInk(), fontSize: 11 }
      },
      series: [{
        type: 'bar',
        barMaxWidth: 18,
        markLine: markLine,
        data: sorted.map(function (x) {
          var v = +((isRel ? x.rel_ret : x.abs_ret) * 100).toFixed(3);
          return {
            value: v,
            itemStyle: {
              color: v >= 0 ? upHex() : dnHex(),
              opacity: x.isSummary ? 1 : 0.85,
              borderRadius: 3
            }
          };
        }),
        label: {
          show: true,
          position: 'right',
          fontSize: 10.5,
          color: gridInk(),
          formatter: function (p) { return (p.value > 0 ? '+' : '') + Number(p.value).toFixed(2) + '%'; }
        }
      }]
    }, true);
  }

  function renderAttrChart(res) {
    var ch = getChart('chartLiveAttr');
    if (!ch || !res) return;
    var target = res.byId[liveState.attrTarget] || res.byId.combined;
    if (!target) return;

    var secs = target.sectors.slice().sort(function (a, b) { return a.total - b.total; });
    ch.setOption({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        confine: true,
        formatter: function (params) {
          if (!params || !params.length) return '';
          var s = secs[params[0].dataIndex];
          return '<b>' + esc(s.ind) + '</b>（' + esc(target.name) + '）<br>' +
            '组合权重 ' + fmtPct(s.wp, 2) + ' / 基准 ' + fmtPct(s.wb, 2) + '（' + fmtPp(s.activeW, 2) + '）<br>' +
            '配置效应: ' + fmtBps(s.alloc, 1, true) + ' bps<br>' +
            '选股效应: ' + fmtBps(s.select, 1, true) + ' bps<br>' +
            '交互效应: ' + fmtBps(s.interact, 1, true) + ' bps<br>' +
            '<b>合计贡献: ' + fmtBps(s.total, 1, true) + ' bps</b>';
        }
      },
      legend: { top: 0, type: 'scroll', textStyle: { color: gridInk(), fontSize: 11 } },
      grid: { left: 72, right: 32, top: 36, bottom: 26, containLabel: false },
      xAxis: {
        type: 'value',
        axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value} bps' },
        splitLine: { lineStyle: { color: gridLine() } }
      },
      yAxis: {
        type: 'category',
        data: secs.map(function (s) { return s.ind; }),
        axisLabel: { color: gridInk(), fontSize: 11 }
      },
      series: [
        {
          name: '配置效应',
          type: 'bar',
          stack: 'attr',
          barMaxWidth: 16,
          itemStyle: { color: '#2b5f8a' },
          data: secs.map(function (s) { return +(s.alloc * 10000).toFixed(2); })
        },
        {
          name: '选股效应',
          type: 'bar',
          stack: 'attr',
          barMaxWidth: 16,
          itemStyle: { color: upHex() },
          data: secs.map(function (s) { return +(s.select * 10000).toFixed(2); })
        },
        {
          name: '交互效应',
          type: 'bar',
          stack: 'attr',
          barMaxWidth: 16,
          itemStyle: { color: '#a9812f' },
          data: secs.map(function (s) { return +(s.interact * 10000).toFixed(2); })
        }
      ]
    }, true);
  }

  function populateAttrSelect(res) {
    var sel = document.getElementById('liveAttrTarget');
    if (!sel || !res) return;
    var opts = res.summaries.concat(res.managers);
    sel.innerHTML = opts.map(function (o) {
      return '<option value="' + esc(o.id) + '">' + esc(o.name) + (o.isSummary ? '' : ' (' + esc(o.subLabel) + ')') + '</option>';
    }).join('');
    if (!res.byId[liveState.attrTarget]) liveState.attrTarget = 'combined';
    sel.value = liveState.attrTarget;
  }

  function renderAll() {
    var res = computeAll();
    liveState.lastResult = res;
    renderStatusBar(res);
    renderKpis(res);
    populateAttrSelect(res);
    renderTable(res);
    renderPerfChart(res);
    renderAttrChart(res);
    syncExpandAllBtn();
  }

  // ==================== 刷新与定时调度 ====================
  function doRefresh() {
    if (liveState.fetching) return;
    liveState.fetching = true;
    var btn = document.getElementById('liveRefreshBtn');
    if (btn) { btn.disabled = true; btn.textContent = '刷新中…'; }
    renderStatusBar(liveState.lastResult);

    fetchAllLiveQuotes()
      .then(function (pack) {
        liveState.quotes = pack.quotes;
        liveState.indices = pack.indices;
        liveState.sourceLabel = pack.source;
        // 取最新行情时间戳
        var maxTs = '';
        Object.keys(pack.quotes).forEach(function (c) {
          var t = pack.quotes[c].ts || '';
          if (t > maxTs) maxTs = t;
        });
        if (!maxTs && pack.indices.HSI && pack.indices.HSI.ts) maxTs = pack.indices.HSI.ts;
        liveState.lastQuoteTs = maxTs;
        var now = new Date();
        liveState.lastFetchAt = now.toTimeString().slice(0, 8);
      })
      .catch(function (err) {
        liveState.sourceLabel = '行情获取失败（' + (err && err.message ? err.message : '网络异常') + '）';
      })
      .finally(function () {
        liveState.fetching = false;
        if (btn) { btn.disabled = false; btn.textContent = '↻ 立即刷新'; }
        renderAll();
      });
  }

  function resetTimer() {
    if (liveState.timer) { clearInterval(liveState.timer); liveState.timer = null; }
    if (liveState.autoSec > 0) {
      liveState.timer = setInterval(function () {
        if (!document.hidden) doRefresh();
      }, liveState.autoSec * 1000);
    }
  }

  // ==================== 绑定交互事件 ====================
  function bindTabs(id, attr, cb) {
    var box = document.getElementById(id);
    if (!box) return;
    box.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        box.querySelectorAll('button').forEach(function (b) { b.classList.remove('on'); });
        btn.classList.add('on');
        cb(btn.getAttribute('data-' + attr));
      });
    });
  }

  bindTabs('liveBasisTabs', 'basis', function (v) { liveState.basis = v; renderAll(); });
  bindTabs('liveFilter', 'lf', function (v) { liveState.filter = v; renderTable(liveState.lastResult); });
  bindTabs('liveBarMode', 'bm', function (v) { liveState.barMode = v; renderPerfChart(liveState.lastResult); });

  var attrSel = document.getElementById('liveAttrTarget');
  if (attrSel) {
    attrSel.addEventListener('change', function () {
      liveState.attrTarget = this.value;
      renderAttrChart(liveState.lastResult);
    });
  }

  var autoSel = document.getElementById('liveAutoSec');
  if (autoSel) {
    autoSel.addEventListener('change', function () {
      liveState.autoSec = Number(this.value) || 0;
      resetTimer();
    });
  }

  var refBtn = document.getElementById('liveRefreshBtn');
  if (refBtn) refBtn.addEventListener('click', doRefresh);

  var expBtn = document.getElementById('liveExpandAllBtn');
  if (expBtn) {
    expBtn.addEventListener('click', function () {
      if (!liveState.lastResult) return;
      if (Object.keys(liveState.expanded).length > 0) {
        liveState.expanded = {};
      } else {
        liveState.lastResult.summaries.concat(liveState.lastResult.managers).forEach(function (r) {
          liveState.expanded[r.id] = true;
        });
      }
      renderTable(liveState.lastResult);
      syncExpandAllBtn();
    });
  }

  document.querySelectorAll('#liveTable th.sortable').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-lk');
      if (liveState.sortKey === k) liveState.sortDir *= -1;
      else { liveState.sortKey = k; liveState.sortDir = -1; }
      renderTable(liveState.lastResult);
    });
  });

  window.addEventListener('mom:colormode', function () {
    if (liveState.lastResult) {
      renderTable(liveState.lastResult);
      renderPerfChart(liveState.lastResult);
      renderAttrChart(liveState.lastResult);
    }
  });

  window.addEventListener('mom:datechange', function (e) {
    if (e && e.detail) {
      liveState.date = e.detail;
      doRefresh();
    }
  });

  window.addEventListener('resize', function () {
    Object.keys(charts).forEach(function (k) { if (charts[k]) charts[k].resize(); });
  });

  // 初始启动
  doRefresh();
  resetTimer();
})();
