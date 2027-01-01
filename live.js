/* 实时业绩与 GICS 一级行业 Brinson-Fachler 日内归因引擎 (mom/live.js) */
(function () {
  'use strict';

  var DATA = window.MOM_DATA;
  if (!DATA || !DATA.snapshots) return;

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
    expanded: {},        // entityId -> true
    expandedSec: {},     // 'entityId|ind' -> true
    secSort: { key: 'abs_total', dir: -1 },
    stkSort: { key: 'totBps', dir: -1 },
    autoSec: 30,
    timer: null,
    fetching: false,
    quotes: {},          // '00700.HK' -> { last, prev, ret, chgPct, name, ts, turnover }
    indices: {},         // 'HSI' | 'HSCEI' | 'HSTECH' -> { last, prev, ret, chgPct, ts }
    fxLive: null,        // 实时 HKD/CNY 汇率 (whHKDCNY)
    fxRet: 0,            // 日内 HKD/CNY 汇率涨跌幅 (用于将港币收益折算为人民币口径)
    bmDailyLive: null,   // 每日维护的基准历史权重/日收益/汇率 (data/bm_daily_live.json)
    anchor0720: null,    // 2026-07-20 相对业绩起算锚点 (data/anchor_20260720.json)
    sourceLabel: '未连接',
    lastQuoteTs: '',
    lastQuoteDate: '',   // 'YYYY-MM-DD' extracted from live HK quotes
    lastFetchAt: '',
    lastResult: null
  };

  var charts = {};

  function isHKColor() {
    try { return (localStorage.getItem('mom_color_mode') || 'cn') === 'hk'; } catch (e) { return false; }
  }
  function upHex() { return isDark() ? (isHKColor() ? '#3fb97c' : '#f06055') : (isHKColor() ? '#1f8a5f' : '#c8322b'); }
  function dnHex() { return isDark() ? (isHKColor() ? '#f06055' : '#3fb97c') : (isHKColor() ? '#c8322b' : '#1f8a5f'); }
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
  function fmtWanYi(valM, sign) {
    if (valM == null || isNaN(valM)) return '—';
    if (Math.abs(valM) >= 100) return fmtNum(valM / 100, 2, sign) + '亿';
    var w = valM * 100;
    return fmtNum(w, Math.abs(w) < 100 ? 1 : 0, sign) + '万';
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

  function todayStr() {
    var d = new Date();
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + dd;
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

  function getEffectiveFxRet() {
    if (liveState.fxRet && Math.abs(liveState.fxRet) > 1e-8) return liveState.fxRet;
    var fxL = liveState.fxLive;
    var dl = liveState.bmDailyLive;
    var liveDt = liveState.lastQuoteDate || todayStr();
    if (fxL && fxL > 0 && dl && dl.fx_by_date) {
      var prevKey = null;
      Object.keys(dl.fx_by_date).sort().forEach(function (k) {
        if (k < liveDt && Number(dl.fx_by_date[k]) > 0) prevKey = k;
      });
      if (prevKey) {
        var pfx = Number(dl.fx_by_date[prevKey]);
        if (pfx > 0.5 && pfx < 1.5) return fxL / pfx - 1;
      }
    }
    return 0;
  }

  function getSnap() {
    return DATA.snapshots[liveState.date] || DATA.snapshots[DATA.meta.latest_full_date] || DATA.snapshots[DATA.meta.latest_date];
  }

  function getBmContext() {
    var bm = DATA.benchmark || {};
    var memberMap = {};
    (bm.members || []).forEach(function (m) {
      if (m && m.code) memberMap[m.code] = m;
    });

    // 优先使用每日自动漂移维护的 data/bm_daily_live.json 权重：
    // 若当前行情日期 > latest_date（盘中最新交易日），开盘权重取 latest_date 收盘漂移权重；
    // 若当前行情日期 === latest_date（盘后/休市回看最新交易日），开盘权重取 prev_date 收盘漂移权重
    var dl = liveState.bmDailyLive;
    var liveDate = liveState.lastQuoteDate || '';
    if (dl && dl.weights_eod) {
      var pickDate = (liveDate && dl.latest_date && liveDate <= dl.latest_date && dl.weights_eod[dl.prev_date])
        ? dl.prev_date
        : dl.latest_date;
      var wObj = dl.weights_eod[pickDate];
      if (wObj && Object.keys(wObj).length > 50) {
        var wClean = {};
        Object.keys(wObj).forEach(function (c) {
          var w = Number(wObj[c]);
          if (w > 0) wClean[c] = w;
        });
        return { bmBaseDate: pickDate, weights: wClean, memberMap: memberMap };
      }
    }

    var compact = bm.daily_weights_compact || {};
    var bmDates = Object.keys(compact).sort();
    var bmBaseDate = bmDates.length ? bmDates[bmDates.length - 1] : '';
    var rawMap = bmBaseDate ? compact[bmBaseDate] : {};
    var weights = {};
    Object.keys(rawMap).forEach(function (c) {
      var val = rawMap[c];
      var w = Array.isArray(val) ? Number(val[0]) : Number(val);
      if (w > 0) weights[c] = w;
    });
    return { bmBaseDate: bmBaseDate, weights: weights, memberMap: memberMap };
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
      if (key === 'v_whHKDCNY' && p.length > 6) {
        var fxv = parseFloat(p[3]);
        var fxp = parseFloat(p[6]);
        var fxPct = parseFloat(p[13]);
        if (!isNaN(fxv) && fxv > 0.5 && fxv < 1.5) {
          idxOut.HKDCNY = fxv;
          idxOut.HKDCNY_RET = (!isNaN(fxp) && fxp > 0.5 && fxp < 1.5)
            ? ((fxv - fxp) / fxp)
            : (!isNaN(fxPct) ? fxPct / 100 : 0);
        }
        continue;
      }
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
    var idxQ = ['r_hkHSI', 'r_hkHSCEI', 'r_hkHSTECH', 'whHKDCNY'];
    var allSym = idxQ.concat(codes.map(function (c) { return 'r_hk' + c.split('.')[0].padStart(5, '0'); }));
    for (var i = 0; i < allSym.length; i += 60) batches.push(allSym.slice(i, i + 60));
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
      return { quotes: quotes, indices: indices, source: '腾讯港股实时源 (r_hk)' };
    });
  }

  function fetchTencentScript(codes) {
    var idxQ = ['r_hkHSI', 'r_hkHSCEI', 'r_hkHSTECH', 'whHKDCNY'];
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
      return { quotes: quotes, indices: indices, source: '腾讯港股实时源 (Script)' };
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
      return { quotes: quotes, indices: indices, source: '东方财富港股实时源 (JSONP)' };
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
    var fxRet = getEffectiveFxRet();
    var cashW = Math.max(0, 1 - eqPos);
    var isEq = (basis === 'eq');
    var scale = (isEq && eqPos > 1e-8) ? (1 / eqPos) : 1;
    var bmScale = isEq ? 1.0 : 0.95;          // AUM 口径采用政策基准 95% HKCCMCN1 + 5% 现金；纯股票口径用 100% HKCCMCN1
    var bmCashW = isEq ? 0.0 : 0.05;
    var bmEffRet = bmScale * bmInfo.bmRet;

    var portRet = 0;
    var covW = 0;
    var secPort = {};  // ind -> { w, wLiveRaw, wRet }
    var stockDrivers = [];

    var allCodes = {};
    Object.keys(holdingsMap).forEach(function (c) { allCodes[c] = true; });
    Object.keys(bmInfo.weightsBeg).forEach(function (c) { allCodes[c] = true; });

    var portDenom = 1 + 0; // 计算组合日内漂移分母
    Object.keys(holdingsMap).forEach(function (c) {
      var pm = holdingsMap[c];
      var wp = pm.w_aum * scale;
      var q = quotes[c];
      var rHkd = q ? q.ret : 0;
      var r = (1 + rHkd) * (1 + fxRet) - 1;
      portRet += wp * r;
    });
    portDenom = (1 + portRet) > 1e-9 ? (1 + portRet) : 1;

    var diffLiveSum = 0;
    var secStocksRaw = {};  // ind -> [ { code, name, wpBeg, wbBeg, wp, wb, activeW, ret, last, totContrib, totBps } ]
    Object.keys(allCodes).forEach(function (c) {
      var pm = holdingsMap[c];
      var wpBeg = pm ? (pm.w_aum * scale) : 0;
      var wbBeg = (bmInfo.weightsBeg[c] || 0) * bmScale;
      var wbLive = (bmInfo.weightsLive[c] || 0) * bmScale;

      var q = quotes[c];
      var rHkd = q ? q.ret : 0;
      var r = (1 + rHkd) * (1 + fxRet) - 1;
      var hasQ = !!q;

      var wpLive = (wpBeg * (1 + r)) / portDenom;
      diffLiveSum += Math.abs(wpLive - wbLive);

      if (pm && wpBeg > 0) {
        if (hasQ) covW += pm.w_aum;
        var ind = pm.ind || (bmInfo.memberMap[c] && bmInfo.memberMap[c].ind) || '其他';
        if (!secPort[ind]) secPort[ind] = { wBeg: 0, wLive: 0, wRet: 0 };
        secPort[ind].wBeg += wpBeg;
        secPort[ind].wLive += wpLive;
        secPort[ind].wRet += wpBeg * r;
      }

      var actW = wpBeg - wbBeg;
      var metaC = bmInfo.memberMap[c] || {};
      var stInd = (pm && pm.ind) || metaC.ind || '其他';
      var stName = (pm && pm.name) || metaC.name || (q && q.name) || c;
      var totContrib = actW * (r - bmEffRet);
      if (wpBeg > 1e-8 || wbBeg > 1e-8) {
        if (!secStocksRaw[stInd]) secStocksRaw[stInd] = [];
        secStocksRaw[stInd].push({
          code: c,
          name: stName,
          ind: stInd,
          wpBeg: wpBeg,
          wbBeg: wbBeg,
          wp: wpLive,
          wb: wbLive,
          activeW: wpLive - wbLive,
          ret: r,
          last: q ? q.last : null,
          totContrib: totContrib,
          totBps: totContrib * 10000
        });
      }
      if (Math.abs(actW) > 1e-6) {
        stockDrivers.push({
          code: c,
          name: stName,
          ind: stInd,
          wp: wpLive,
          wb: wbLive,
          activeW: wpLive - wbLive,
          ret: r,
          last: q ? q.last : null,
          contrib: totContrib
        });
      }
    });

    var cashLiveW = isEq ? 0 : (cashW / portDenom);
    var activeShare = isEq ? (0.5 * diffLiveSum) : (0.5 * (diffLiveSum + Math.abs(cashLiveW - bmCashW)));
    var relRet = portRet - bmEffRet;
    var pnlM = aumEnd * 100 * (isEq ? (portRet * eqPos) : portRet);

    // GICS 一级行业 Brinson-Fachler 精确拆解（展示实时漂移权重，收益归因按期初权重严格零残差）
    var secKeys = {};
    Object.keys(secPort).forEach(function (k) { secKeys[k] = true; });
    Object.keys(bmInfo.sectors).forEach(function (k) { secKeys[k] = true; });

    var sectorRows = [];
    var totAlloc = 0, totSelect = 0, totInteract = 0;

    Object.keys(secKeys).forEach(function (ind) {
      var sp = secPort[ind] || { wBeg: 0, wLive: 0, wRet: 0 };
      var sb = bmInfo.sectors[ind] || { wBeg: 0, wLive: 0, ret: 0 };
      var wpBeg = sp.wBeg;
      var wbBeg = sb.wBeg * bmScale;
      var rb = sb.ret;
      var rp = wpBeg > 1e-9 ? (sp.wRet / wpBeg) : rb;

      var alloc = (wpBeg - wbBeg) * (rb - bmEffRet);
      var select = wbBeg * (rp - rb);
      var interact = (wpBeg - wbBeg) * (rp - rb);
      var total = alloc + select + interact;

      totAlloc += alloc;
      totSelect += select;
      totInteract += interact;

      var stList = (secStocksRaw[ind] || []).map(function (st) {
        var selC = (st.wpBeg - st.wbBeg) * (st.ret - rb);
        return {
          code: st.code,
          name: st.name,
          wp: st.wp,
          wb: st.wb,
          activeW: st.activeW,
          ret: st.ret,
          last: st.last,
          selBps: selC * 10000,
          totBps: st.totBps
        };
      });
      sectorRows.push({
        ind: ind,
        wp: sp.wLive,
        wb: sb.wLive * bmScale,
        activeW: sp.wLive - sb.wLive * bmScale,
        rp: wpBeg > 1e-9 ? rp : null,
        rb: wbBeg > 1e-9 ? rb : null,
        alloc: alloc,
        select: select,
        interact: interact,
        total: total,
        stocks: stList
      });
    });

    sectorRows.sort(function (a, b) { return Math.abs(b.total) - Math.abs(a.total); });

    // AUM 口径下现金/货基效应 = -cashW * R_B（严格满足 sum(sector.total) + cashEffect === relRet）
    var cashEffect = isEq ? 0 : (-(cashW - bmCashW) * bmEffRet);

    stockDrivers.sort(function (a, b) { return b.contrib - a.contrib; });
    var topPos = stockDrivers.filter(function (x) { return x.contrib > 0; }).slice(0, 10);
    var topNeg = stockDrivers.filter(function (x) { return x.contrib < 0; }).slice(-10).reverse();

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
      cash_live_w: cashLiveW,
      cov_pct: eqPos > 1e-8 ? (covW / eqPos) : 1,
      abs_ret: portRet,
      bm_ret: bmEffRet,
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

    // 1. 基准 HKCCMCN1 日内实时穿透收益 & 当天实时漂移权重 w_live = w_beg*(1+r)/(1+R_B)
    var bmWTotal = 0;
    Object.keys(bm.weights).forEach(function (c) { bmWTotal += bm.weights[c]; });

    var weightsBeg = {};
    var bmRetSum = 0;
    var bmCovW = 0;
    var fxRet = getEffectiveFxRet();
    Object.keys(bm.weights).forEach(function (c) {
      var w = bmWTotal > 1e-9 ? (bm.weights[c] / bmWTotal) : 0;
      weightsBeg[c] = w;
      var q = quotes[c];
      var rHkd = q ? q.ret : 0;
      var r = (1 + rHkd) * (1 + fxRet) - 1;
      if (q) bmCovW += w;
      bmRetSum += w * r;
    });

    var bmDenom = (1 + bmRetSum) > 1e-9 ? (1 + bmRetSum) : 1;
    var weightsLive = {};
    var bmSecAcc = {};
    Object.keys(weightsBeg).forEach(function (c) {
      var wb = weightsBeg[c];
      var q = quotes[c];
      var rHkd = q ? q.ret : 0;
      var r = (1 + rHkd) * (1 + fxRet) - 1;
      var wl = (wb * (1 + r)) / bmDenom;
      weightsLive[c] = wl;
      var ind = (bm.memberMap[c] && bm.memberMap[c].ind) || '其他';
      if (!bmSecAcc[ind]) bmSecAcc[ind] = { wBeg: 0, wLive: 0, wRet: 0 };
      bmSecAcc[ind].wBeg += wb;
      bmSecAcc[ind].wLive += wl;
      bmSecAcc[ind].wRet += wb * r;
    });

    var bmSectors = {};
    Object.keys(bmSecAcc).forEach(function (ind) {
      var acc = bmSecAcc[ind];
      bmSectors[ind] = {
        wBeg: acc.wBeg,
        wLive: acc.wLive,
        ret: acc.wBeg > 1e-9 ? (acc.wRet / acc.wBeg) : 0
      };
    });

    // 基准权重日按当天实时日内更新
    var liveDateLabel = (liveState.lastQuoteDate || todayStr()) + ' 日内实时';

    var bmInfo = {
      bmBaseDate: bm.bmBaseDate,
      bmLiveDate: liveDateLabel,
      weightsBeg: weightsBeg,
      weightsLive: weightsLive,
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

    function mergeManagers(mgrIds, overrideTotalAum) {
      var sumMgrAum = 0;
      var map = {};
      var eqPosSum = 0;
      mgrIds.forEach(function (mid) {
        var mObj = s.managers && s.managers[mid];
        if (!mObj) return;
        sumMgrAum += Number(mObj.aum_end) || 0;
      });
      // 若大M层面存在未分配给小m的现金，使用大M总资产作为分母（差额自然归入大M现金）
      var totalAum = (overrideTotalAum && overrideTotalAum > sumMgrAum) ? overrideTotalAum : sumMgrAum;
      mgrIds.forEach(function (mid) {
        var mObj = s.managers && s.managers[mid];
        if (!mObj || totalAum <= 1e-9) return;
        var share = (Number(mObj.aum_end) || 0) / totalAum;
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

    var combData = mergeManagers(allIds, s.combined && Number(s.combined.aum_end));
    var p1Data = mergeManagers(p1Ids, s.portfolios && s.portfolios.p1 && Number(s.portfolios.p1.aum_end));
    var p2Data = mergeManagers(p2Ids, s.portfolios && s.portfolios.p2 && Number(s.portfolios.p2.aum_end));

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

  // ==================== 渲染：状态栏与顶部 5 张 KPI 卡片 ====================
  function renderStatusBar(res) {
    var dot = document.getElementById('liveDot');
    var txt = document.getElementById('liveStatusText');
    if (dot) {
      dot.className = 'live-dot' + (liveState.fetching ? ' loading' : (Object.keys(liveState.quotes).length ? '' : ' err'));
    }
    if (txt) {
      var tsNote = liveState.lastQuoteTs ? (' · ' + liveState.lastQuoteTs) : '';
      var covNote = res ? (' · ' + Object.keys(liveState.quotes).length + ' 只港股') : '';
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
    setPill('pillBm', 'HKCCMCN1', res ? res.bmInfo.bmRet : null, null);
    var hsi = liveState.indices.HSI;
    var hscei = liveState.indices.HSCEI;
    setPill('pillHsi', '恒指', hsi ? hsi.ret : null, hsi ? hsi.last : null);
    setPill('pillHscei', '国指', hscei ? hscei.ret : null, hscei ? hscei.last : null);
    var fxEl = document.getElementById('pillFx');
    if (fxEl) {
      if (liveState.fxLive != null) {
        fxEl.innerHTML = 'HKDCNY ' + liveState.fxLive.toFixed(4) + ' <b class="' + clsSign(getEffectiveFxRet()) + '">' + fmtPct(getEffectiveFxRet(), 2, true) + '</b>';
      } else {
        fxEl.innerHTML = 'HKDCNY <b>—</b>';
      }
    }
  }

  function renderKpis(res) {
    var host = document.getElementById('liveKpis');
    if (!host || !res) return;

    var comb = res.byId.combined;
    var p1 = res.byId.p1;
    var p2 = res.byId.p2;
    var bmRet = res.bmInfo.bmRet;
    var basisTag = liveState.basis === 'aum' ? 'AUM口径' : '底仓100%';

    function relBadge(r) {
      if (!r) return '';
      var cls = clsSign(r.rel_ret);
      return '<span class="kpi-rel-badge ' + cls + '">超额 ' + fmtPct(r.rel_ret, 2, true) + '</span>';
    }

    var cards = [
      {
        ac: 'var(--blue)',
        lbl: '总体产品 · 日内绝对收益',
        tag: basisTag,
        valHtml: '<span class="' + clsSign(comb.abs_ret) + '">' + fmtPct(comb.abs_ret, 2, true) + '</span>',
        sub1: '预估盈亏 <b class="' + clsSign(comb.pnl_m) + '">' + fmtWanYi(comb.pnl_m, true) + '</b>',
        sub2: '股票仓位 ' + fmtPct(comb.eq_pos, 1) + ' · 规模 ' + fmtNum(comb.aum_end, 1) + ' 亿'
      },
      {
        ac: comb.rel_ret >= 0 ? 'var(--up)' : 'var(--down)',
        lbl: '总体产品 · 日内相对超额',
        tag: fmtBps(comb.rel_ret, 1, true) + ' bps',
        valHtml: '<span class="' + clsSign(comb.rel_ret) + '">' + fmtPct(comb.rel_ret, 2, true) + '</span>',
        sub1: '配置 <b class="' + clsSign(comb.alloc_bps) + '">' + fmtNum(comb.alloc_bps, 1, true) + '</b> · 选股 <b class="' + clsSign(comb.select_bps) + '">' + fmtNum(comb.select_bps, 1, true) + ' bps</b>',
        sub2: 'Active Share ' + fmtPct(comb.active_share, 1) + (liveState.basis === 'aum' ? (' · 现金 ' + fmtNum(comb.cash_bps, 1, true) + ' bps') : '')
      },
      {
        ac: 'var(--gold)',
        lbl: 'HKCCMCN1 实时基准',
        tag: '日内漂移',
        valHtml: '<span class="' + clsSign(bmRet) + '">' + fmtPct(bmRet, 2, true) + '</span>',
        sub1: '411 只成分股实时穿透 · 覆盖 ' + fmtPct(res.bmInfo.bmCov, 1),
        sub2: '基准权重日 ' + esc(res.bmInfo.bmLiveDate)
      },
      {
        ac: '#2b5f8a',
        lbl: '1号产品 · 日内业绩',
        tag: '4 家管理人',
        valHtml: p1 ? ('<span class="' + clsSign(p1.abs_ret) + '">' + fmtPct(p1.abs_ret, 2, true) + '</span>' + relBadge(p1)) : '—',
        sub1: p1 ? ('预估盈亏 <b class="' + clsSign(p1.pnl_m) + '">' + fmtWanYi(p1.pnl_m, true) + '</b> · ' + fmtNum(p1.rel_bps, 1, true) + ' bps') : '当日未归档',
        sub2: p1 ? ('规模 ' + fmtNum(p1.aum_end, 2) + ' 亿 · 仓位 ' + fmtPct(p1.eq_pos, 1)) : ''
      },
      {
        ac: 'var(--purple)',
        lbl: '2号产品 · 日内业绩',
        tag: '5 家管理人',
        valHtml: p2 ? ('<span class="' + clsSign(p2.abs_ret) + '">' + fmtPct(p2.abs_ret, 2, true) + '</span>' + relBadge(p2)) : '—',
        sub1: p2 ? ('预估盈亏 <b class="' + clsSign(p2.pnl_m) + '">' + fmtWanYi(p2.pnl_m, true) + '</b> · ' + fmtNum(p2.rel_bps, 1, true) + ' bps') : '当日未归档',
        sub2: p2 ? ('规模 ' + fmtNum(p2.aum_end, 2) + ' 亿 · 仓位 ' + fmtPct(p2.eq_pos, 1)) : ''
      }
    ];

    host.innerHTML = cards.map(function (c) {
      return '<div class="kpi-card live-kpi-card" style="--ac:' + c.ac + '">' +
        '<div class="kpi-lbl"><span>' + esc(c.lbl) + '</span><span class="kpi-chip">' + esc(c.tag) + '</span></div>' +
        '<div class="kpi-val live-kpi-val">' + c.valHtml + '</div>' +
        '<div class="kpi-sub">' + c.sub1 + '</div>' +
        (c.sub2 ? '<div class="kpi-sub kpi-sub-dim">' + c.sub2 + '</div>' : '') +
      '</div>';
    }).join('');

    var itdHost = document.getElementById('liveKpisItd');
    if (itdHost) {
      var s = getSnap();
      var sc = (s && s.combined) || {};
      var sp1 = (s && s.portfolios && s.portfolios.p1) || null;
      var sp2 = (s && s.portfolios && s.portfolios.p2) || null;
      var holdDate = (s && s.date) || '';
      var liveDate = liveState.lastQuoteDate || '';
      var hasPostGap = !!(holdDate && liveDate && liveDate > holdDate);
      var fxLive = liveState.fxLive;

      // 从基准汇率表取指定日期及之前最近一个交易日的 HKD/CNY 汇率（兼容港股节假日，如 2026-12-25）
      function getFxOnOrBefore(dt) {
        var dl = liveState.bmDailyLive;
        if (!dl || !dl.fx_by_date) return null;
        if (dt && dl.fx_by_date[dt]) return Number(dl.fx_by_date[dt]);
        var keys = Object.keys(dl.fx_by_date).sort();
        var picked = null;
        for (var i = 0; i < keys.length; i++) {
          if (!dt || keys[i] <= dt) {
            var v = Number(dl.fx_by_date[keys[i]]);
            if (v > 0) picked = v;
          } else {
            break;
          }
        }
        return picked;
      }
      var fxUse = (fxLive && fxLive > 0) ? fxLive : getFxOnOrBefore(liveDate || (liveState.bmDailyLive && liveState.bmDailyLive.latest_date));

      // 计算 Excel 截面(holdDate) 之后的增量区间收益 (CNY 口径：直接对比 Excel 持仓人民币价 vs 实时港币价*有效汇率)
      function calcPortPostGap(mgrIds, fallbackIntraday) {
        if (!hasPostGap) return 0;
        if (!fxUse || !s || !s.holdings || !s.managers) return fallbackIntraday || 0;
        var totAum = 0;
        mgrIds.forEach(function (mid) {
          if (s.managers[mid]) totAum += Number(s.managers[mid].aum_end) || 0;
        });
        if (totAum <= 1e-9) return fallbackIntraday || 0;
        var gapRet = 0;
        var matchedW = 0;
        mgrIds.forEach(function (mid) {
          var mObj = s.managers[mid];
          if (!mObj) return;
          var share = (Number(mObj.aum_end) || 0) / totAum;
          (s.holdings[mid] || []).forEach(function (h) {
            if (h.is_mmf || !h.code) return;
            var c = String(h.code).toUpperCase();
            var pxCny0 = Number(h.price);
            var w = Number(h.weight) || 0;
            var q = liveState.quotes[c];
            if (pxCny0 > 0 && w > 0 && q && q.last > 0) {
              var rCny = (q.last * fxUse) / pxCny0 - 1;
              gapRet += share * w * rCny;
              matchedW += share * w;
            }
          });
        });
        return matchedW > 0.2 ? gapRet : (fallbackIntraday || 0);
      }

      // 计算基准在 Excel 截面(holdDate) 之后的精确区间收益 (逐日历史漂移收益复利 + 当日实时 + 实时/最近汇率比值，95% 人民币口径)
      function calcBmPostGap95() {
        if (!hasPostGap) return 0;
        var dl = liveState.bmDailyLive;
        if (dl && dl.daily_ret_hkd) {
          var prodHkd = 1.0;
          var histDays = 0;
          var dKeys = Object.keys(dl.daily_ret_hkd).sort();
          dKeys.forEach(function (dt) {
            // 叠加 holdDate 之后、且不超过当前行情日期的全部历史交易日基准收益
            if (dt > holdDate && (!liveDate || dt <= liveDate)) {
              // 若 dt === liveDate，用当日实时穿透 bmRet（盘中实时跳动），否则用历史收盘漂移收益
              var rDay = (liveDate && dt === liveDate) ? (((1 + (bmRet || 0)) / (1 + getEffectiveFxRet())) - 1) : Number(dl.daily_ret_hkd[dt]);
              if (!isNaN(rDay)) {
                prodHkd *= (1 + rDay);
                histDays += 1;
              }
            }
          });
          // 若当前为更新的盘中交易日（liveDate > dl.latest_date），叠加当日港币收益（再统一乘以区间汇率比值，避免重复计入当日汇率）
          var fxRetToday = getEffectiveFxRet();
          var bmRetHkdToday = ((1 + (bmRet || 0)) / (1 + fxRetToday)) - 1;
          if (liveDate && dl.latest_date && liveDate > dl.latest_date) {
            prodHkd *= (1 + bmRetHkdToday);
            histDays += 1;
          }
          if (histDays > 0) {
            var fx0 = getFxOnOrBefore(holdDate);
            var fxRatio = (fx0 && fxUse && fx0 > 0) ? (fxUse / fx0) : 1.0;
            var bmGapCny = prodHkd * fxRatio - 1.0;
            return 0.95 * bmGapCny;
          }
        }
        return 0.95 * bmRet;
      }

      var p1Ids = MGRS.filter(function (m) { return m.portfolio_key === 'p1' && s.managers && s.managers[m.id]; }).map(function (m) { return m.id; });
      var p2Ids = MGRS.filter(function (m) { return m.portfolio_key === 'p2' && s.managers && s.managers[m.id]; }).map(function (m) { return m.id; });
      var allIds = p1Ids.concat(p2Ids);

      var gapComb = calcPortPostGap(allIds, comb.abs_ret);
      var gapP1 = calcPortPostGap(p1Ids, p1 ? p1.abs_ret : 0);
      var gapP2 = calcPortPostGap(p2Ids, p2 ? p2.abs_ret : 0);
      var gapBm95 = calcBmPostGap95();

      function compGap(baseRet, gap) {
        if (baseRet == null || isNaN(baseRet)) return null;
        return (1 + baseRet) * (1 + (gap || 0)) - 1;
      }
      function relBadgeVal(v) {
        if (v == null || isNaN(v)) return '';
        var cls = clsSign(v);
        return '<span class="kpi-rel-badge ' + cls + '">超额 ' + fmtPct(v, 2, true) + '</span>';
      }

      var cAbsItd = compGap(sc.ret_itd, gapComb);
      var cBmItd = compGap(sc.bench_itd, gapBm95);
      var cExItd = (cAbsItd != null && cBmItd != null) ? (cAbsItd - cBmItd) : sc.excess_itd;
      var cPnlItd = sc.pnl_itd_m != null ? (sc.pnl_itd_m + (comb.aum_end || 0) * 100 * gapComb) : null;

      var p1AbsItd = sp1 ? compGap(sp1.ret_itd, gapP1) : null;
      var p1BmItd = sp1 ? compGap(sp1.bench_itd, gapBm95) : null;
      var p1ExItd = (p1AbsItd != null && p1BmItd != null) ? (p1AbsItd - p1BmItd) : (sp1 ? sp1.excess_itd : null);
      var p1PnlItd = (sp1 && sp1.pnl_itd_m != null) ? (sp1.pnl_itd_m + (p1 ? p1.aum_end : 0) * 100 * gapP1) : null;

      var p2AbsItd = sp2 ? compGap(sp2.ret_itd, gapP2) : null;
      var p2BmItd = sp2 ? compGap(sp2.bench_itd, gapBm95) : null;
      var p2ExItd = (p2AbsItd != null && p2BmItd != null) ? (p2AbsItd - p2BmItd) : (sp2 ? sp2.excess_itd : null);
      var p2PnlItd = (sp2 && sp2.pnl_itd_m != null) ? (sp2.pnl_itd_m + (p2 ? p2.aum_end : 0) * 100 * gapP2) : null;

      var anc = liveState.anchor0720;
      function segSince0720(rEnd, r0720) {
        if (rEnd == null || r0720 == null || isNaN(rEnd) || isNaN(r0720)) return null;
        return (1 + rEnd) / (1 + r0720) - 1;
      }

      // 精确计算 2026-07-20 以来（Excel段 + 后续实时段）相对收益
      var has0720 = !!(anc && anc.portfolios && anc.portfolios.p1 && anc.portfolios.p2);
      var p1_0720_xl = (has0720 && sp1) ? segSince0720(sp1.ret_itd, anc.portfolios.p1.ret_itd) : null;
      var p2_0720_xl = (has0720 && sp2) ? segSince0720(sp2.ret_itd, anc.portfolios.p2.ret_itd) : null;
      var bm_0720_xl = (sc && sc.bench_0720 != null) ? Number(sc.bench_0720)
                     : ((has0720 && sp1) ? segSince0720(sp1.bench_itd, anc.portfolios.p1.bench_itd)
                     : ((has0720 && sp2) ? segSince0720(sp2.bench_itd, anc.portfolios.p2.bench_itd) : null));

      var c_0720_xl = null;
      if (p1_0720_xl != null && p2_0720_xl != null) {
        var a1 = anc.portfolios.p1.aum || 1, a2 = anc.portfolios.p2.aum || 1;
        c_0720_xl = (a1 * p1_0720_xl + a2 * p2_0720_xl) / (a1 + a2);
      } else if (p1_0720_xl != null) c_0720_xl = p1_0720_xl;
      else if (p2_0720_xl != null) c_0720_xl = p2_0720_xl;

      var cAbs0720 = compGap(c_0720_xl, gapComb);
      var p1Abs0720 = compGap(p1_0720_xl, gapP1);
      var p2Abs0720 = compGap(p2_0720_xl, gapP2);
      var bm0720 = compGap(bm_0720_xl, gapBm95);

      var cEx0720_xl = (c_0720_xl != null && bm_0720_xl != null) ? (c_0720_xl - bm_0720_xl) : sc.excess_itd;
      var cEx0720 = (cAbs0720 != null && bm0720 != null) ? (cAbs0720 - bm0720) : cExItd;
      var p1Ex0720 = (p1Abs0720 != null && bm0720 != null) ? (p1Abs0720 - bm0720) : p1ExItd;
      var p2Ex0720 = (p2Abs0720 != null && bm0720 != null) ? (p2Abs0720 - bm0720) : p2ExItd;

      var p1Pnl0720 = (has0720 && sp1 && sp1.pnl_itd_m != null)
        ? ((sp1.pnl_itd_m - anc.portfolios.p1.pnl_itd_m) + (p1 ? p1.aum_end : 0) * 100 * gapP1) : p1PnlItd;
      var p2Pnl0720 = (has0720 && sp2 && sp2.pnl_itd_m != null)
        ? ((sp2.pnl_itd_m - anc.portfolios.p2.pnl_itd_m) + (p2 ? p2.aum_end : 0) * 100 * gapP2) : p2PnlItd;

      // 缓存各实体 720 以来相对超额供展开抽屉展示
      liveState.rel0720Map = {
        combined: cEx0720,
        p1: p1Ex0720,
        p2: p2Ex0720
      };
      if (has0720 && anc.managers && s && s.managers) {
        Object.keys(anc.managers).forEach(function (mid) {
          var mObj = s.managers[mid];
          var mAnc = anc.managers[mid];
          if (!mObj || !mAnc) return;
          var mGap = calcPortPostGap([mid], res.byId[mid] ? res.byId[mid].abs_ret : 0);
          var mAbs0720 = compGap(segSince0720(mObj.ret_itd, mAnc.ret_itd), mGap);
          if (mAbs0720 != null && bm0720 != null) {
            liveState.rel0720Map[mid] = mAbs0720 - bm0720;
          }
        });
      }

      var gapTag = hasPostGap ? ('Excel ' + holdDate.slice(5) + ' + 实时') : ('Excel 截至 ' + holdDate.slice(5));

      var itdCards = [
        {
          ac: 'var(--blue)',
          lbl: '总体产品 · 成立至今绝对',
          tag: gapTag,
          valHtml: '<span class="' + clsSign(cAbsItd) + '">' + fmtPct(cAbsItd, 2, true) + '</span>',
          sub1: '累计盈亏 <b class="' + clsSign(cPnlItd) + '">' + fmtWanYi(cPnlItd, true) + '</b>',
          sub2: 'Excel ' + fmtPct(sc.ret_itd, 2, true) + (hasPostGap ? (' · 后续 ' + fmtPct(gapComb, 2, true)) : '') + (cAbs0720 != null ? (' · 720以来 ' + fmtPct(cAbs0720, 2, true)) : '')
        },
        {
          ac: (cEx0720 != null && cEx0720 >= 0) ? 'var(--up)' : 'var(--down)',
          lbl: '总体产品 · 720以来相对',
          tag: '2026-07-20起',
          valHtml: '<span class="' + clsSign(cEx0720) + '">' + fmtPct(cEx0720, 2, true) + '</span>',
          sub1: '已归档(0720~' + holdDate.slice(5) + ') ' + fmtPct(cEx0720_xl, 2, true) + (hasPostGap ? (' · 后续 ' + fmtPct(gapComb - gapBm95, 2, true)) : ''),
          sub2: '组合 ' + fmtPct(cAbs0720, 2, true) + ' vs 基准 ' + fmtPct(bm0720, 2, true)
        },
        {
          ac: 'var(--gold)',
          lbl: 'HKCCMCN1 · 720以来基准',
          tag: '95% 人民币口径',
          valHtml: '<span class="' + clsSign(bm0720) + '">' + fmtPct(bm0720, 2, true) + '</span>',
          sub1: 'BBG(0720~' + holdDate.slice(5) + ') ' + fmtPct(bm_0720_xl, 2, true) + (hasPostGap ? (' · 后续 ' + fmtPct(gapBm95, 2, true)) : ''),
          sub2: '2026-07-20 切换相对基准以来累计'
        },
        {
          ac: '#2b5f8a',
          lbl: '1号产品 · 720以来业绩',
          tag: '2026-07-20起',
          valHtml: sp1 ? ('<span class="' + clsSign(p1Abs0720 != null ? p1Abs0720 : p1AbsItd) + '">' + fmtPct(p1Abs0720 != null ? p1Abs0720 : p1AbsItd, 2, true) + '</span>' + relBadgeVal(p1Ex0720)) : '—',
          sub1: sp1 ? ('720盈亏 <b class="' + clsSign(p1Pnl0720) + '">' + fmtWanYi(p1Pnl0720, true) + '</b> · 后续 ' + fmtPct(gapP1, 2, true)) : '当日未归档',
          sub2: sp1 ? ('成立至今绝对 ' + fmtPct(p1AbsItd, 2, true) + ' · 累计 ' + fmtWanYi(p1PnlItd, true)) : ''
        },
        {
          ac: 'var(--purple)',
          lbl: '2号产品 · 720以来业绩',
          tag: '2026-07-20起',
          valHtml: sp2 ? ('<span class="' + clsSign(p2Abs0720 != null ? p2Abs0720 : p2AbsItd) + '">' + fmtPct(p2Abs0720 != null ? p2Abs0720 : p2AbsItd, 2, true) + '</span>' + relBadgeVal(p2Ex0720)) : '—',
          sub1: sp2 ? ('720盈亏 <b class="' + clsSign(p2Pnl0720) + '">' + fmtWanYi(p2Pnl0720, true) + '</b> · 后续 ' + fmtPct(gapP2, 2, true)) : '当日未归档',
          sub2: sp2 ? ('成立至今绝对 ' + fmtPct(p2AbsItd, 2, true) + ' · 累计 ' + fmtWanYi(p2PnlItd, true)) : ''
        }
      ];

      itdHost.innerHTML = itdCards.map(function (c) {
        return '<div class="kpi-card live-kpi-card live-kpi-itd" style="--ac:' + c.ac + '">' +
          '<div class="kpi-lbl"><span>' + esc(c.lbl) + '</span><span class="kpi-chip">' + esc(c.tag) + '</span></div>' +
          '<div class="kpi-val live-kpi-val">' + c.valHtml + '</div>' +
          '<div class="kpi-sub">' + c.sub1 + '</div>' +
          (c.sub2 ? '<div class="kpi-sub kpi-sub-dim">' + c.sub2 + '</div>' : '') +
        '</div>';
      }).join('');
    }

    var winChip = document.getElementById('liveWinChip');
    if (winChip) {
      var winCnt = res.managers.filter(function (m) { return m.rel_ret > 0; }).length;
      winChip.innerHTML = '跑赢基准 <b>' + winCnt + ' / ' + res.managers.length + ' 家</b>';
    }
  }

  // ==================== 渲染：可展开明细抽屉 (GICS 行业超低配 + 可展开个股归因 + 双向表头排序) ====================
  function sortArrowCls(curKey, curDir, colKey) {
    if (curKey !== colKey) return 'sortable';
    return 'sortable ' + (curDir > 0 ? 'sort-asc' : 'sort-desc');
  }

  function renderSectorStocksHtml(entityId, sec) {
    var stks = (sec.stocks || []).slice();
    var sk = liveState.stkSort.key;
    var sd = liveState.stkSort.dir;
    stks.sort(function (a, b) {
      if (sk === 'code' || sk === 'name') {
        return String(a[sk] || '').localeCompare(String(b[sk] || ''), 'zh-CN') * sd;
      }
      var va = a[sk] == null ? -1e9 : a[sk];
      var vb = b[sk] == null ? -1e9 : b[sk];
      return (va - vb) * sd;
    });

    var maxAw = 0.005;
    stks.forEach(function (x) { if (Math.abs(x.activeW) > maxAw) maxAw = Math.abs(x.activeW); });

    var rowsHtml = stks.map(function (x) {
      var barW = Math.min(100, Math.round((Math.abs(x.activeW) / maxAw) * 100));
      var barColor = x.activeW >= 0 ? upHex() : dnHex();
      return '<tr>' +
        '<td class="l"><code>' + esc(x.code) + '</code></td>' +
        '<td class="l">' + esc(x.name) + '</td>' +
        '<td>' + fmtPct(x.wp, 2) + '</td>' +
        '<td>' + fmtPct(x.wb, 2) + '</td>' +
        '<td class="' + clsSign(x.activeW) + '"><div class="aw-cell"><span>' + fmtPp(x.activeW, 2) + '</span><span class="aw-bar-wrap"><span class="aw-bar-fill" style="display:block;width:' + barW + '%;background:' + barColor + '"></span></span></div></td>' +
        '<td class="' + clsSign(x.ret) + '">' + fmtPct(x.ret, 2, true) + '</td>' +
        '<td class="' + clsSign(x.selBps) + '">' + fmtNum(x.selBps, 2, true) + '</td>' +
        '<td class="' + clsSign(x.totBps) + '"><b>' + fmtNum(x.totBps, 2, true) + '</b></td>' +
      '</tr>';
    }).join('');

    var sumTotBps = stks.reduce(function (acc, x) { return acc + (x.totBps || 0); }, 0);
    var sumSelBps = stks.reduce(function (acc, x) { return acc + (x.selBps || 0); }, 0);

    return '<div class="sec-stock-drawer">' +
      '<div class="sec-stock-head">' +
        '<span><b>' + esc(sec.ind) + '</b> · 个股超低配与归因明细（共 ' + stks.length + ' 只，点击表头排序）</span>' +
        '<span class="sec-stock-sum">行业个股超额贡献合计：<b class="' + clsSign(sumTotBps) + '">' + fmtNum(sumTotBps, 2, true) + ' bps</b></span>' +
      '</div>' +
      '<div class="tw sec-stock-scroll"><table class="stk-attr-tbl">' +
        '<thead><tr>' +
          '<th class="l ' + sortArrowCls(sk, sd, 'code') + '" data-stk-sort="code">代码</th>' +
          '<th class="l ' + sortArrowCls(sk, sd, 'name') + '" data-stk-sort="name">名称</th>' +
          '<th class="' + sortArrowCls(sk, sd, 'wp') + '" data-stk-sort="wp">组合权重</th>' +
          '<th class="' + sortArrowCls(sk, sd, 'wb') + '" data-stk-sort="wb">基准权重</th>' +
          '<th class="' + sortArrowCls(sk, sd, 'activeW') + '" data-stk-sort="activeW">超 / 低配</th>' +
          '<th class="' + sortArrowCls(sk, sd, 'ret') + '" data-stk-sort="ret">日内涨跌(CNY)</th>' +
          '<th class="' + sortArrowCls(sk, sd, 'selBps') + '" data-stk-sort="selBps">行业内选股(bps)</th>' +
          '<th class="' + sortArrowCls(sk, sd, 'totBps') + '" data-stk-sort="totBps">超额贡献(bps)</th>' +
        '</tr></thead>' +
        '<tbody>' + rowsHtml +
          '<tr class="row-sum">' +
            '<td class="l" colspan="2">行业个股合计</td>' +
            '<td>' + fmtPct(sec.wp, 2) + '</td>' +
            '<td>' + fmtPct(sec.wb, 2) + '</td>' +
            '<td class="' + clsSign(sec.activeW) + '">' + fmtPp(sec.activeW, 2) + '</td>' +
            '<td class="' + clsSign(sec.rp) + '">' + (sec.rp == null ? '—' : fmtPct(sec.rp, 2, true)) + '</td>' +
            '<td class="' + clsSign(sumSelBps) + '">' + fmtNum(sumSelBps, 2, true) + '</td>' +
            '<td class="' + clsSign(sumTotBps) + '"><b>' + fmtNum(sumTotBps, 2, true) + '</b></td>' +
          '</tr>' +
        '</tbody>' +
      '</table></div>' +
    '</div>';
  }

  function renderDrawerHtml(r) {
    var maxAw = 0.01;
    r.sectors.forEach(function (s) {
      if (Math.abs(s.activeW) > maxAw) maxAw = Math.abs(s.activeW);
    });

    var secSk = liveState.secSort.key;
    var secSd = liveState.secSort.dir;
    var sortedSectors = r.sectors.slice().sort(function (a, b) {
      if (secSk === 'abs_total') return (Math.abs(b.total) - Math.abs(a.total));
      if (secSk === 'ind') return String(a.ind).localeCompare(String(b.ind), 'zh-CN') * secSd;
      var va = a[secSk] == null ? -1e9 : a[secSk];
      var vb = b[secSk] == null ? -1e9 : b[secSk];
      return (va - vb) * secSd;
    });

    var sectorTrs = sortedSectors.map(function (s) {
      var secKey = r.id + '|' + s.ind;
      var isSecOpen = !!liveState.expandedSec[secKey];
      var barW = Math.min(100, Math.round((Math.abs(s.activeW) / maxAw) * 100));
      var barColor = s.activeW >= 0 ? upHex() : dnHex();
      var cnt = (s.stocks && s.stocks.length) || 0;
      var mainSecTr = '<tr>' +
        '<td class="l">' +
          '<button type="button" class="sec-toggle-btn' + (isSecOpen ? ' open' : '') + '" data-sec-toggle="' + esc(secKey) + '">' +
            '<span class="chev">▸</span>' +
            '<b>' + esc(s.ind) + '</b>' +
            '<span class="sec-cnt">(' + cnt + ')</span>' +
          '</button>' +
        '</td>' +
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
      if (!isSecOpen) return mainSecTr;
      return mainSecTr + '<tr class="sec-expand-row"><td colspan="10">' + renderSectorStocksHtml(r.id, s) + '</td></tr>';
    }).join('');

    var cashTr = '';
    if (liveState.basis === 'aum' && r.cash_w > 1e-6) {
      cashTr = '<tr class="row-cash">' +
        '<td class="l"><b>现金 / 货基（仓位效应）</b></td>' +
        '<td>' + fmtPct(r.cash_live_w, 2) + '</td>' +
        '<td>5.00%</td>' +
        '<td class="' + clsSign(r.cash_live_w - 0.05) + '">' + fmtPp(r.cash_live_w - 0.05, 2) + '</td>' +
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
      '<td>100.00%</td>' +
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
      ? ('<a href="./managers.html?mgr=' + encodeURIComponent(r.id) + '" style="font-size:11.5px;font-weight:600">深度透视 →</a>')
      : '';

    return '<div class="attr-drawer">' +
      '<div class="attr-head">' +
        '<div class="attr-title">' +
          '<span class="mgr-dot" style="background:' + esc(r.color) + '"></span>' +
          '<span>' + esc(r.name) + ' · GICS 一级行业超低配与实时归因（点击行业展开个股 · 点击表头排序）</span>' +
          mgrLink +
        '</div>' +
        '<div class="attr-summary-pills">' +
          ((liveState.rel0720Map && liveState.rel0720Map[r.id] != null) ? '<span class="attr-pill">720以来超额 <b class="' + clsSign(liveState.rel0720Map[r.id]) + '">' + fmtPct(liveState.rel0720Map[r.id], 2, true) + '</b></span>' : '') +
          '<span class="attr-pill">股票仓位 <b>' + fmtPct(r.eq_pos, 1) + '</b></span>' +
          '<span class="attr-pill">Active Share <b>' + fmtPct(r.active_share, 1) + '</b></span>' +
          '<span class="attr-pill">配置 <b class="' + clsSign(r.alloc_bps) + '">' + fmtNum(r.alloc_bps, 1, true) + ' bps</b></span>' +
          '<span class="attr-pill">选股 <b class="' + clsSign(r.select_pure_bps) + '">' + fmtNum(r.select_pure_bps, 1, true) + ' bps</b></span>' +
          '<span class="attr-pill">交互 <b class="' + clsSign(r.interact_bps) + '">' + fmtNum(r.interact_bps, 1, true) + ' bps</b></span>' +
          (liveState.basis === 'aum' ? '<span class="attr-pill">现金 <b class="' + clsSign(r.cash_bps) + '">' + fmtNum(r.cash_bps, 1, true) + ' bps</b></span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="attr-subtbl"><div class="tw"><table class="sec-attr-tbl">' +
        '<thead><tr>' +
          '<th class="l ' + sortArrowCls(secSk, secSd, 'ind') + '" data-sec-sort="ind">GICS 一级行业</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'wp') + '" data-sec-sort="wp">组合实时权重</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'wb') + '" data-sec-sort="wb">基准实时权重</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'activeW') + '" data-sec-sort="activeW">超 / 低配</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'rp') + '" data-sec-sort="rp">组合行业涨跌</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'rb') + '" data-sec-sort="rb">基准行业涨跌</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'alloc') + '" data-sec-sort="alloc">配置(bps)</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'select') + '" data-sec-sort="select">选股(bps)</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'interact') + '" data-sec-sort="interact">交互(bps)</th>' +
          '<th class="' + sortArrowCls(secSk, secSd, 'total') + '" data-sec-sort="total">合计贡献(bps)</th>' +
        '</tr></thead>' +
        '<tbody>' + sectorTrs + cashTr + sumTr + '</tbody>' +
      '</table></div></div>' +
      '<div class="attr-stocks-grid">' +
        '<div class="attr-stock-box"><h4>日内超额正贡献 Top 10</h4>' + stockTable(r.topPos, '暂无正超额贡献个股') + '</div>' +
        '<div class="attr-stock-box"><h4>日内超额负拖累 Top 10</h4>' + stockTable(r.topNeg, '暂无负超额拖累个股') + '</div>' +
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
    if (bmEl) bmEl.textContent = res.bmInfo.bmLiveDate || '—';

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
        '<td class="' + clsSign(r.pnl_m) + '">' + fmtNum(r.pnl_m != null ? r.pnl_m * 100 : null, 0, true) + '</td>' +
        '<td class="' + clsSign(r.alloc_bps) + '">' + fmtNum(r.alloc_bps, 1, true) + '</td>' +
        '<td class="' + clsSign(r.select_bps) + '">' + fmtNum(r.select_bps, 1, true) + '</td>' +
        '<td class="' + clsSign(r.cash_bps) + '">' + (liveState.basis === 'aum' ? fmtNum(r.cash_bps, 1, true) : '—') + '</td>' +
        '<td>' + fmtPct(r.active_share, 1) + '</td>' +
      '</tr>';

      if (!isOpen) return mainTr;
      return mainTr + '<tr class="expand-row"><td colspan="12">' + renderDrawerHtml(r) + '</td></tr>';
    }

    var html = sumRows.map(buildRowHtml).join('');
    html += '<tr class="row-sep"><td colspan="12">9 家管理人（点击名称展开 GICS 一级行业超低配与归因）</td></tr>';
    html += mgrRows.map(buildRowHtml).join('');
    tb.innerHTML = html;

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

    tb.querySelectorAll('[data-sec-toggle]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = this.getAttribute('data-sec-toggle');
        if (liveState.expandedSec[key]) delete liveState.expandedSec[key];
        else liveState.expandedSec[key] = true;
        renderTable(liveState.lastResult);
      });
    });

    tb.querySelectorAll('[data-sec-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = this.getAttribute('data-sec-sort');
        if (liveState.secSort.key === k) liveState.secSort.dir *= -1;
        else { liveState.secSort.key = k; liveState.secSort.dir = (k === 'ind') ? 1 : -1; }
        renderTable(liveState.lastResult);
      });
    });

    tb.querySelectorAll('[data-stk-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = this.getAttribute('data-stk-sort');
        if (liveState.stkSort.key === k) liveState.stkSort.dir *= -1;
        else { liveState.stkSort.key = k; liveState.stkSort.dir = (k === 'code' || k === 'name') ? 1 : -1; }
        renderTable(liveState.lastResult);
      });
    });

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
    var sumRows = res.summaries.filter(function (r) {
      if (liveState.filter === 'p1') return r.id === 'p1';
      if (liveState.filter === 'p2') return r.id === 'p2';
      return true;
    });
    var mgrRows = res.managers.filter(function (r) {
      if (liveState.filter === 'p1') return r.group === 'p1';
      if (liveState.filter === 'p2') return r.group === 'p2';
      return true;
    });
    var items = sumRows.concat(mgrRows);
    var isRel = (liveState.barMode === 'rel');
    var sorted = items.slice().sort(function (a, b) {
      return (isRel ? a.rel_ret : a.abs_ret) - (isRel ? b.rel_ret : b.abs_ret);
    });

    var markLine = !isRel ? {
      silent: true,
      symbol: 'none',
      lineStyle: { type: 'dashed', color: '#a9812f', width: 1.5 },
      label: { formatter: (liveState.basis === 'eq' ? 'HKCCMCN1 ' : '95%基准 ') + fmtPct((liveState.basis === 'eq' ? 1 : 0.95) * res.bmInfo.bmRet, 2, true), color: '#a9812f', fontSize: 10.5 },
      data: [{ xAxis: +((liveState.basis === 'eq' ? 1 : 0.95) * res.bmInfo.bmRet * 100).toFixed(3) }]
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
            '预估盈亏: ' + fmtWanYi(it.pnl_m, true);
        }
      },
      grid: { left: 112, right: 64, top: 22, bottom: 24, containLabel: false },
      xAxis: {
        type: 'value',
        axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridLine() } }
      },
      yAxis: {
        type: 'category',
        data: sorted.map(function (x) { return x.name; }),
        axisLabel: { color: gridInk(), fontSize: 11, interval: 0 }
      },
      series: [{
        type: 'bar',
        barMaxWidth: 18,
        markLine: markLine,
        data: sorted.map(function (x) {
          var raw = isRel ? x.rel_ret : x.abs_ret;
          var v = +((raw || 0) * 100).toFixed(4);
          return {
            value: v,
            rawRet: raw,
            itemStyle: {
              color: v >= 0 ? upHex() : dnHex(),
              opacity: x.isSummary ? 1 : 0.85,
              borderRadius: 3
            },
            label: { position: v >= 0 ? 'right' : 'left' }
          };
        }),
        label: {
          show: true,
          fontSize: 10.5,
          color: gridInk(),
          formatter: function (p) {
            var raw = p.data && p.data.rawRet != null ? p.data.rawRet : (Number(p.value) / 100);
            return fmtPct(raw, 2, true);
          }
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
            '实时权重 ' + fmtPct(s.wp, 2) + ' / 基准 ' + fmtPct(s.wb, 2) + '（' + fmtPp(s.activeW, 2) + '）<br>' +
            '配置效应: ' + fmtBps(s.alloc, 1, true) + ' bps<br>' +
            '选股效应: ' + fmtBps(s.select, 1, true) + ' bps<br>' +
            '交互效应: ' + fmtBps(s.interact, 1, true) + ' bps<br>' +
            '<b>合计贡献: ' + fmtBps(s.total, 1, true) + ' bps</b>';
        }
      },
      legend: { top: 0, type: 'scroll', textStyle: { color: gridInk(), fontSize: 11 } },
      grid: { left: 72, right: 32, top: 34, bottom: 24, containLabel: false },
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
        if (pack.indices && pack.indices.HKDCNY) { liveState.fxLive = pack.indices.HKDCNY; liveState.fxRet = pack.indices.HKDCNY_RET || 0; }
        liveState.sourceLabel = pack.source;
        var maxTs = '';
        Object.keys(pack.quotes).forEach(function (c) {
          var t = pack.quotes[c].ts || '';
          if (t > maxTs) maxTs = t;
        });
        if (!maxTs && pack.indices.HSI && pack.indices.HSI.ts) maxTs = pack.indices.HSI.ts;
        liveState.lastQuoteTs = maxTs;
        var mDate = maxTs.match(/(\d{4})[\/-](\d{2})[\/-](\d{2})/);
        liveState.lastQuoteDate = mDate ? (mDate[1] + '-' + mDate[2] + '-' + mDate[3]) : todayStr();
        var now = new Date();
        liveState.lastFetchAt = now.toTimeString().slice(0, 8);
      })
      .catch(function (err) {
        liveState.sourceLabel = '行情获取失败（' + (err && err.message ? err.message : '网络异常') + '）';
      })
      .finally(function () {
        liveState.fetching = false;
        if (btn) { btn.disabled = false; btn.textContent = '↻ 刷新'; }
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
  bindTabs('liveFilter', 'lf', function (v) { liveState.filter = v; renderTable(liveState.lastResult); renderPerfChart(liveState.lastResult); });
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
      renderKpis(liveState.lastResult);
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

  // 初始启动：直接复用 loader.js 并行预拉取的基准漂移与 720 锚点，消除串行等待
  var pf = window.MOM_PREFETCH || {};
  (pf.bmDailyLive || fetch('./data/bm_daily_live.json').then(function (r) { return r.ok ? r.json() : null; }))
    .then(function (d) { if (d) { liveState.bmDailyLive = d; if (liveState.lastResult) renderAll(); } })
    .catch(function () {});
  (pf.anchor0720 || fetch('./data/anchor_20260720.json').then(function (r) { return r.ok ? r.json() : null; }))
    .then(function (d) { if (d) { liveState.anchor0720 = d; if (liveState.lastResult) renderAll(); } })
    .catch(function () {});
  doRefresh();
  resetTimer();
})();
