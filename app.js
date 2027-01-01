(function () {
  'use strict';

  var DATA = window.MOM_DATA;
  if (!DATA || !DATA.snapshots) {
    document.body.innerHTML = '<div style="padding:40px;text-align:center">未加载到 MoM 数据（mom/data.json）。</div>';
    return;
  }

  var PAGE = document.body.getAttribute('data-page') || 'overview';
  var DATES = DATA.meta.dates || [];
  var MGRS = DATA.managers_meta || [];
  var MGR_MAP = {};
  MGRS.forEach(function (m) { MGR_MAP[m.id] = m; });

  var qs = new URLSearchParams(location.search);
  var savedDate = '';
  try { savedDate = sessionStorage.getItem('mom_selected_date') || ''; } catch (e) {}
  var initDate = qs.get('date') || (DATES.indexOf(savedDate) >= 0 ? savedDate : DATA.meta.latest_date);
  if (DATES.indexOf(initDate) < 0) initDate = DATA.meta.latest_date;

  var state = {
    date: initDate,
    perfFilter: 'all',
    perfSort: { key: 'aum_end', dir: -1 },
    exMetric: 'excess',
    exPeriod: 'day',
    tsMetric: 'excess_day',
    riskBar: 'ir_ytd',
    indMgr: 'all',
    relNavMode: 'nav',
    brinsonMode: 'cum',
    trMode: qs.get('mode') === 'date' ? 'date' : 'manager',
    trWindow: '7',
    trDate: DATES[DATES.length - 1],
    trMgrs: qs.get('mgr') && MGR_MAP[qs.get('mgr')] ? [qs.get('mgr')] : [],
    trAction: '',
    trSearch: '',
    trIncludeMmf: false,
    deepMgr: qs.get('mgr') && MGR_MAP[qs.get('mgr')] ? qs.get('mgr') : (MGRS.length ? MGRS[0].id : ''),
    mgrSearch: '',
    mgrShowMmf: true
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
    if (v == null || Math.abs(v) < 1e-9) return 'flat';
    return v > 0 ? 'up' : 'down';
  }
  function fmtPct(v, d, sign) {
    if (v == null || isNaN(v)) return '—';
    var n = (v * 100).toFixed(d == null ? 2 : d);
    return (sign && v > 0 ? '+' : '') + n + '%';
  }
  function fmtNum(v, d, sign) {
    if (v == null || isNaN(v)) return '—';
    var n = Number(v).toLocaleString('zh-CN', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d });
    return (sign && v > 0 ? '+' : '') + n;
  }
  function fmtWanYi(valM, sign) {
    if (valM == null || isNaN(valM)) return '—';
    if (Math.abs(valM) >= 100) return fmtNum(valM / 100, 2, sign) + '亿';
    var w = valM * 100;
    return fmtNum(w, Math.abs(w) < 100 ? 1 : 0, sign) + '万';
  }
  function fmtWanYiHtml(valM, sign) {
    if (valM == null || isNaN(valM)) return '—';
    if (Math.abs(valM) >= 100) return fmtNum(valM / 100, 2, sign) + '<span style="font-size:12px;font-weight:600;margin-left:3px">亿</span>';
    var w = valM * 100;
    return fmtNum(w, Math.abs(w) < 100 ? 1 : 0, sign) + '<span style="font-size:12px;font-weight:600;margin-left:3px">万</span>';
  }
  function fmtInt(v, sign) {
    if (v == null || isNaN(v)) return '—';
    var n = Math.round(v).toLocaleString('zh-CN');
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
      var inst = window.echarts.getInstanceByDom(el) || window.echarts.init(el);
      var origSetOption = inst.setOption.bind(inst);
      inst.setOption = function (opt, notMerge, lazyUpdate) {
        if (opt && typeof opt === 'object') {
          if (opt.tooltip && typeof opt.tooltip === 'object' && opt.tooltip.confine === undefined) {
            opt.tooltip.confine = true;
          }
          if (opt.legend && typeof opt.legend === 'object' && !Array.isArray(opt.legend)) {
            var lCnt = Array.isArray(opt.legend.data) ? opt.legend.data.length : (Array.isArray(opt.series) ? opt.series.filter(function (s) { return s && s.name; }).length : 0);
            if (lCnt >= 5 && !opt.legend.type) opt.legend.type = 'scroll';
          }
          ['xAxis', 'yAxis'].forEach(function (ak) {
            var ax = opt[ak];
            if (!ax) return;
            (Array.isArray(ax) ? ax : [ax]).forEach(function (a) {
              if (a && typeof a === 'object') {
                a.axisLabel = Object.assign({ hideOverlap: true }, a.axisLabel || {});
              }
            });
          });
          if (Array.isArray(opt.series)) {
            opt.series.forEach(function (sr) {
              if (sr && typeof sr === 'object' && sr.label && sr.label.show && !sr.labelLayout) {
                sr.labelLayout = { hideOverlap: true };
              }
            });
          }
        }
        return origSetOption(opt, notMerge, lazyUpdate);
      };
      charts[id] = inst;
      if (window.ResizeObserver) {
        try {
          var raf = 0;
          new ResizeObserver(function () {
            if (raf) cancelAnimationFrame(raf);
            raf = requestAnimationFrame(function () { if (charts[id]) charts[id].resize(); });
          }).observe(el);
        } catch (e) {}
      }
    }
    return charts[id];
  }
  function snap() { return DATA.snapshots[state.date]; }
  // 全站统一快捷区间解析：本月 / 上月 / 本季度 的起始日均锚定为上一月/季度的最后一个交易日（闭区间起点，含当期首个交易日收益与归因）
  function resolveQuickDateRange(ds, q) {
    if (!ds || !ds.length) return { s: 0, e: 0 };
    var e = ds.length - 1;
    var s = 0;
    var last = ds[e];
    if (q === 'all') s = 0;
    else if (q === '1d') s = Math.max(0, e - 1);
    else if (q === '5d') s = Math.max(0, e - 5);
    else if (q === '10d') s = Math.max(0, e - 10);
    else if (q === '20d') s = Math.max(0, e - 20);
    else if (q === '60d') s = Math.max(0, e - 60);
    else if (q === '3m') s = Math.max(0, e - 63);
    else if (q === 'mtd') {
      var ym = last.slice(0, 7);
      var fi = ds.findIndex(function (d) { return d.slice(0, 7) === ym; });
      s = fi > 0 ? fi - 1 : 0;
    } else if (q === 'prev_m') {
      var y = Number(last.slice(0, 4)), m = Number(last.slice(5, 7)) - 1;
      if (m <= 0) { m = 12; y -= 1; }
      var pym = y + '-' + (m < 10 ? '0' + m : m);
      var idxs = [];
      ds.forEach(function (d, idx) { if (d.slice(0, 7) === pym) idxs.push(idx); });
      if (idxs.length) {
        s = idxs[0] > 0 ? idxs[0] - 1 : 0;
        e = idxs[idxs.length - 1];
      }
    } else if (q === 'qtd') {
      var yq = Number(last.slice(0, 4)), mq = Number(last.slice(5, 7));
      var qStartM = Math.floor((mq - 1) / 3) * 3 + 1;
      var qPrefix = yq + '-' + (qStartM < 10 ? '0' + qStartM : qStartM) + '-01';
      var qi = ds.findIndex(function (d) { return d >= qPrefix; });
      s = qi > 0 ? qi - 1 : 0;
    }
    return { s: Math.min(s, e), e: Math.max(s, e) };
  }


  function getMapOnOrBefore(map, dt) {
    if (!map) return null;
    if (dt && map[dt]) return { date: dt, data: map[dt] };
    var ks = Object.keys(map).sort();
    var picked = null;
    for (var i = 0; i < ks.length; i++) {
      if (!dt || ks[i] <= dt) {
        if (map[ks[i]]) picked = { date: ks[i], data: map[ks[i]] };
      } else break;
    }
    return picked;
  }

  function bindTabs(containerId, attr, cb) {
    var box = document.getElementById(containerId);
    if (!box) return;
    box.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        box.querySelectorAll('button').forEach(function (b) { b.classList.remove('on'); });
        btn.classList.add('on');
        cb(btn.getAttribute('data-' + attr));
      });
    });
  }

  function renderPartialBanner() {
    var host = document.getElementById('partialBanner');
    if (!host) return;
    var c = snap().combined;
    if (!c.is_partial) {
      host.innerHTML = '';
      return;
    }
    var miss = c.missing_portfolios.map(function (k) { return k === 'p1' ? '1号组合（YYYYMMDD.xlsx）' : '2号组合（YYYYMMDD.hk2.xlsx）'; }).join('、');
    host.innerHTML = '<div class="note-box" style="margin:0 0 12px"><b>部分截面提示：</b>' + state.date + ' 缺少 <b>' + miss + '</b>，当前仅展示已上传组合（' + c.manager_count + ' 家管理人）；可在右上角点击「↑ 上传 Excel 更新」补传当日缺失组合。</div>';
  }

  function renderFooter() {
    var fm = document.getElementById('footMeta');
    if (fm) {
      fm.textContent = '已归档 ' + DATA.meta.date_count + ' 个交易日（' + DATES[0] + ' ~ ' + DATES[DATES.length - 1] + '，其中双组合完整日 ' + DATA.meta.full_date_count + ' 天）· 累计交易流水 ' + DATA.meta.total_trades_count + ' 条 · 最近构建：' + DATA.meta.generated_at;
    }
  }

  // ==================== 通用顶栏初始化 ====================
  function initGlobalControls() {
    var gDate = document.getElementById('globalDate');
    if (gDate) {
      gDate.innerHTML = DATES.slice().reverse().map(function (d) {
        var partial = DATA.snapshots[d].combined.is_partial;
        return '<option value="' + d + '">' + d + (partial ? ' (仅单组合)' : ' (9家完整)') + '</option>';
      }).join('');
      gDate.value = state.date;
      gDate.addEventListener('change', function () {
        state.date = this.value;
        try { sessionStorage.setItem('mom_selected_date', state.date); } catch (e) {}
        var ensure = window.MOM_ENSURE_SNAP ? window.MOM_ENSURE_SNAP(state.date) : Promise.resolve();
        ensure.then(function () {
          window.dispatchEvent(new CustomEvent('mom:datechange', { detail: state.date }));
          renderPage();
        });
      });
    }

    window.addEventListener('mom:colormode', renderPage);
    window.addEventListener('resize', function () {
      Object.keys(charts).forEach(function (k) { if (charts[k]) charts[k].resize(); });
    });
  }

  // ==================== PAGE 1: OVERVIEW ====================
  function initOverview() {
    bindTabs('perfFilter', 'pf', function (v) { state.perfFilter = v; renderPerfTable(); });
    bindTabs('exMetricTabs', 'em', function (v) { state.exMetric = v; renderExcessBar(); });
    bindTabs('exPeriodTabs', 'p', function (v) { state.exPeriod = v; renderExcessBar(); });
    bindTabs('tsMetricTabs', 'm', function (v) { state.tsMetric = v; renderTimeSeries(); });
    bindTabs('relNavTabs', 'rn', function (v) { state.relNavMode = v; renderRelNav(); });

    document.querySelectorAll('#perfTable th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        if (state.perfSort.key === k) state.perfSort.dir *= -1;
        else { state.perfSort.key = k; state.perfSort.dir = (k === 'name' || k === 'portfolio_name') ? 1 : -1; }
        renderPerfTable();
      });
    });
  }

  function renderHero() {
    var s = snap();
    var c = s.combined;
    var p1 = s.portfolios.p1;
    var p2 = s.portfolios.p2;

    var cards = [
      {
        ac: '#2b5f8a',
        lbl: '合并期末规模 (' + c.manager_count + '家)',
        badge: s.date,
        val: fmtNum(c.aum_end, 2) + '<span style="font-size:12px;font-weight:600;margin-left:3px">亿</span>',
        cls: '',
        sub: '委托 ' + fmtNum(c.aum_mandate, 2) + '亿 · 年初 ' + fmtNum(c.aum_ytd_start, 2) + '亿'
      },
      {
        ac: '#5b4a8a',
        lbl: '合并股票仓位',
        badge: '加权',
        val: fmtPct(c.equity_pos, 2),
        cls: '',
        sub: '1号 ' + (p1 ? fmtPct(p1.equity_pos, 2) : '缺') + ' · 2号 ' + (p2 ? fmtPct(p2.equity_pos, 2) : '缺')
      },
      {
        ac: c.pnl_day_m >= 0 ? upHex() : dnHex(),
        lbl: '当日合并盈亏 / 收益',
        badge: '单日',
        val: fmtWanYiHtml(c.pnl_day_m, true),
        cls: clsSign(c.pnl_day_m),
        sub: '收益 ' + fmtPct(c.ret_day, 2, true) + ' · 超额 ' + fmtPct(c.excess_day, 2, true)
      },
      {
        ac: c.pnl_ytd_m >= 0 ? upHex() : dnHex(),
        lbl: '今年以来合并盈亏',
        badge: 'YTD',
        val: fmtWanYiHtml(c.pnl_ytd_m, true),
        cls: clsSign(c.pnl_ytd_m),
        sub: '组合 ' + fmtPct(c.ret_ytd, 2, true) + ' · 720相对超额 ' + fmtPct(c.excess_0720 != null ? c.excess_0720 : c.excess_ytd, 2, true)
      },
      {
        ac: '#a9812f',
        lbl: '官方跟踪误差 (YTD)',
        badge: 'TE / IR',
        val: (p1 ? fmtPct(p1.te_ytd, 2) : '—') + ' / ' + (p2 ? fmtPct(p2.te_ytd, 2) : '—'),
        cls: '',
        sub: '1号 IR ' + (p1 ? fmtNum(p1.ir_ytd, 2) : '—') + ' · 2号 IR ' + (p2 ? fmtNum(p2.ir_ytd, 2) : '—')
      }
    ];

    document.getElementById('kpis').innerHTML = cards.map(function (k) {
      return '<div class="kpi-card" style="--ac:' + k.ac + '">' +
        '<div class="kpi-lbl"><span>' + k.lbl + '</span><span class="tag">' + k.badge + '</span></div>' +
        '<div class="kpi-val ' + k.cls + '">' + k.val + '</div>' +
        '<div class="kpi-sub">' + k.sub + '</div>' +
      '</div>';
    }).join('');

    var ts = s.trade_summary;
    var stripItems = [];
    stripItems.push(p1
      ? '<div class="it"><div class="n">1号组合 (70B979 · 4家)</div><div class="p">' + fmtNum(p1.aum_end, 2) + '亿 <span class="' + clsSign(p1.excess_day) + '" style="font-size:12px;margin-left:4px">日超额 ' + fmtPct(p1.excess_day, 2, true) + '</span></div><div class="c">当日 ' + fmtWanYi(p1.pnl_day_m, true) + ' · 720超额 ' + fmtPct(p1.excess_0720 != null ? p1.excess_0720 : p1.excess_ytd, 2, true) + ' · 回撤 ' + fmtPct(p1.max_dd_ytd, 2) + '</div></div>'
      : '<div class="it"><div class="n">1号组合 (70B979 · 4家)</div><div class="p" style="color:var(--ink3)">当日未上传</div><div class="c">需补传 ' + s.date.replace(/-/g, '') + '.xlsx</div></div>'
    );
    stripItems.push(p2
      ? '<div class="it"><div class="n">2号组合 (70D215 · 5家)</div><div class="p">' + fmtNum(p2.aum_end, 2) + '亿 <span class="' + clsSign(p2.excess_day) + '" style="font-size:12px;margin-left:4px">日超额 ' + fmtPct(p2.excess_day, 2, true) + '</span></div><div class="c">当日 ' + fmtWanYi(p2.pnl_day_m, true) + ' · 720超额 ' + fmtPct(p2.excess_0720 != null ? p2.excess_0720 : p2.excess_ytd, 2, true) + ' · 成立IR ' + fmtNum(p2.ir_itd, 2) + '</div></div>'
      : '<div class="it"><div class="n">2号组合 (70D215 · 5家)</div><div class="p" style="color:var(--ink3)">当日未上传</div><div class="c">需补传 ' + s.date.replace(/-/g, '') + '.hk2.xlsx</div></div>'
    );
    stripItems.push(
      '<div class="it"><div class="n">当日股票交易概览 (<a href="./trades.html?mode=date">查看明细 →</a>)</div>' +
      '<div class="p">' + (ts ? (ts.stock_trade_count + ' 笔 · 净买 <span class="' + clsSign(ts.net_buy_m) + '">' + fmtWanYi(ts.net_buy_m, true) + '</span>') : '首日基准截面') + '</div>' +
      '<div class="c">' + (ts ? ('买入 ' + fmtWanYi(ts.buy_m) + ' / 卖出 ' + fmtWanYi(ts.sell_m) + ' · 对倒 ' + ts.crossings.length + ' 只') : '与下一日自动比对生成交易') + '</div></div>'
    );
    var bmInfo = DATA.benchmark && DATA.benchmark.meta;
    var rrComb = (DATA.relative_risk && DATA.relative_risk.combined) || {};
    var relSnapC = s.relative && s.relative.combined;
    stripItems.push(
      '<div class="it"><div class="n">基准 HKCCMCN1 (<a href="./holdings.html">主动偏离 →</a>)</div>' +
      '<div class="p">' + (rrComb.cum_bm_bbg != null ? ('<span class="' + clsSign(rrComb.cum_bm_bbg) + '">' + fmtPct(rrComb.cum_bm_bbg, 2, true) + '</span> · AS ' + fmtPct(relSnapC ? relSnapC.active_share_aum : rrComb.active_share_aum, 1)) : (DATA.meta.date_count + ' 日归档')) + '</div>' +
      '<div class="c">' + (bmInfo ? ('Rebal ' + bmInfo.latest_rebalance_date + ' · ' + bmInfo.member_count + '只 · 相对 ' + fmtPct(rrComb.cum_rel_geo, 2, true)) : (s.consolidated_holdings.length + ' 只穿透股票')) + '</div></div>'
    );
    document.getElementById('subStrip').innerHTML = stripItems.join('');
  }

  function renderPerfTable() {
    var s = snap();
    document.getElementById('perfDateTag').textContent = s.date;
    var rows = MGRS.map(function (m) { return s.managers[m.id]; }).filter(Boolean);
    if (state.perfFilter !== 'all') rows = rows.filter(function (r) { return r.portfolio_key === state.perfFilter; });

    var sk = state.perfSort.key, sd = state.perfSort.dir;
    rows.sort(function (a, b) {
      var va = a[sk], vb = b[sk];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (typeof va === 'string' ? va.localeCompare(vb, 'zh-CN') : (va - vb)) * sd;
    });

    var html = rows.map(function (r) {
      return '<tr>' +
        '<td class="l"><a href="./managers.html?mgr=' + r.id + '&date=' + s.date + '" style="font-weight:700;color:var(--ink)"><span class="dot" style="background:' + r.color + '"></span>' + esc(r.name) + '</a></td>' +
        '<td class="l"><span class="tag ' + r.portfolio_key + '">' + esc(r.portfolio_name) + '</span></td>' +
        '<td><b>' + fmtNum(r.aum_end, 2) + '</b></td>' +
        '<td>' + fmtPct(r.equity_pos, 2) + '</td>' +
        '<td class="' + clsSign(r.ret_day) + '">' + fmtPct(r.ret_day, 2, true) + '</td>' +
        '<td class="' + clsSign(r.excess_day) + '"><b>' + fmtPct(r.excess_day, 2, true) + '</b></td>' +
        '<td class="' + clsSign(r.pnl_day_m) + '">' + fmtNum(r.pnl_day_m != null ? r.pnl_day_m * 100 : null, 0, true) + '</td>' +
        '<td class="' + clsSign(r.excess_mtd) + '">' + fmtPct(r.excess_mtd, 2, true) + '</td>' +
        '<td class="' + clsSign(r.ret_ytd) + '">' + fmtPct(r.ret_ytd, 2, true) + '</td>' +
        '<td class="' + clsSign(r.excess_0720) + '"><b>' + fmtPct(r.excess_0720 != null ? r.excess_0720 : r.excess_ytd, 2, true) + '</b></td>' +
        '<td class="' + clsSign(r.pnl_ytd_m) + '">' + fmtNum(r.pnl_ytd_m != null ? r.pnl_ytd_m / 100 : null, 2, true) + '</td>' +
        '<td class="' + clsSign(r.ret_itd) + '">' + fmtPct(r.ret_itd, 2, true) + '</td>' +
        '<td class="' + clsSign(r.ir_ytd) + '">' + fmtNum(r.ir_ytd, 2) + '</td>' +
        '<td>' + fmtPct(r.implied_te_ytd, 2) + '</td>' +
        '<td class="down">' + fmtPct(r.max_dd_ytd, 2) + '</td>' +
      '</tr>';
    }).join('');

    function sumRow(label, tag, obj, cls) {
      if (!obj) return '';
      return '<tr class="' + cls + '">' +
        '<td class="l">' + label + '</td><td class="l">' + tag + '</td>' +
        '<td>' + fmtNum(obj.aum_end, 2) + '</td><td>' + fmtPct(obj.equity_pos, 2) + '</td>' +
        '<td class="' + clsSign(obj.ret_day) + '">' + fmtPct(obj.ret_day, 2, true) + '</td>' +
        '<td class="' + clsSign(obj.excess_day) + '">' + fmtPct(obj.excess_day, 2, true) + '</td>' +
        '<td class="' + clsSign(obj.pnl_day_m) + '">' + fmtNum(obj.pnl_day_m != null ? obj.pnl_day_m * 100 : null, 0, true) + '</td>' +
        '<td class="' + clsSign(obj.excess_mtd) + '">' + fmtPct(obj.excess_mtd, 2, true) + '</td>' +
        '<td class="' + clsSign(obj.ret_ytd) + '">' + fmtPct(obj.ret_ytd, 2, true) + '</td>' +
        '<td class="' + clsSign(obj.excess_0720) + '"><b>' + fmtPct(obj.excess_0720 != null ? obj.excess_0720 : obj.excess_ytd, 2, true) + '</b></td>' +
        '<td class="' + clsSign(obj.pnl_ytd_m) + '">' + fmtNum(obj.pnl_ytd_m != null ? obj.pnl_ytd_m / 100 : null, 2, true) + '</td>' +
        '<td class="' + clsSign(obj.ret_itd) + '">' + fmtPct(obj.ret_itd, 2, true) + '</td>' +
        '<td class="' + clsSign(obj.ir_ytd) + '">' + fmtNum(obj.ir_ytd, 2) + '</td>' +
        '<td>' + fmtPct(obj.te_ytd, 2) + '</td><td class="down">' + fmtPct(obj.max_dd_ytd, 2) + '</td>' +
      '</tr>';
    }
    if ((state.perfFilter === 'all' || state.perfFilter === 'p1') && s.portfolios.p1) html += sumRow('1号组合汇总 (含母组合)', '<span class="tag p1">70B979</span>', s.portfolios.p1, 'sumrow');
    if ((state.perfFilter === 'all' || state.perfFilter === 'p2') && s.portfolios.p2) html += sumRow('2号组合汇总 (含母组合)', '<span class="tag p2">70D215</span>', s.portfolios.p2, 'sumrow');
    if (state.perfFilter === 'all') html += sumRow('MoM 合并总项目', '<span class="tag">合计 ' + s.combined.manager_count + ' 家</span>', s.combined, 'totrow');

    document.querySelector('#perfTable tbody').innerHTML = html;
  }

  // ==================== 首页排名图实时预估引擎（与 live.js 完全同口径：腾讯Fetch/Script + 东财JSONP三源 + whHKDCNY p[6]/p[13]） ====================
  var ovLive = {
    ready: false, fetching: false, liveDate: '', liveTs: '',
    gapDates: [], bmDailyLive: null, bmToday95: 0, gapBm95: 0,
    retToday: {}, exToday: {}, gapPort: {}, timer: null
  };

  function ovTodayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function ovToQtCode(code) {
    var m = String(code || '').toUpperCase().match(/^(\d+)\.HK$/);
    if (!m) return null;
    var num = m[1];
    while (num.length < 5) num = '0' + num;
    return 'r_hk' + num;
  }

  function ovDecodeBuf(buf) {
    try { return new TextDecoder('gb18030').decode(buf); } catch (e) {
      try { return new TextDecoder('gbk').decode(buf); } catch (e2) {
        return new TextDecoder('utf-8').decode(buf);
      }
    }
  }

  function ovParseQtText(txt, qtMap, outQ, outFx) {
    String(txt || '').split(/\r?\n|;/).forEach(function (rawLine) {
      var line = rawLine.trim();
      var eq = line.indexOf('=');
      if (eq < 0) return;
      var k = line.slice(0, eq).replace(/^var\s+/, '').trim();
      var v = line.slice(eq + 1).trim().replace(/^"/, '').replace(/"$/, '');
      if (!v) return;
      var p = v.split('~');
      if (k === 'v_whHKDCNY' && p.length > 6) {
        var fxv = parseFloat(p[3]);
        var fxp = parseFloat(p[6]);
        var fxPct = parseFloat(p[13]);
        if (!isNaN(fxv) && fxv > 0.5 && fxv < 1.5) {
          outFx.val = fxv;
          if (!isNaN(fxp) && fxp > 0.5 && fxp < 1.5) {
            outFx.prev = fxp;
            outFx.ret = (fxv - fxp) / fxp;
          } else if (!isNaN(fxPct)) {
            outFx.ret = fxPct / 100;
          }
        }
        return;
      }
      var qc = k.indexOf('v_') === 0 ? k.slice(2) : k;
      var code = qtMap[qc];
      if (code && p.length > 32) {
        var last = parseFloat(p[3]), prev = parseFloat(p[4]), chgPct = parseFloat(p[32]), ts = p[30] || '';
        if (!isNaN(last) && last > 0) {
          var ret = (!isNaN(prev) && prev > 0) ? ((last - prev) / prev) : (!isNaN(chgPct) ? chgPct / 100 : 0);
          outQ[code] = { last: last, prev: prev, ret: ret, ts: ts };
        }
      }
    });
  }

  function ovFetchQuotesFetch(qtMap, batches) {
    var outQ = {}, outFx = { val: null, prev: null, ret: 0 };
    return Promise.all(batches.map(function (b) {
      return fetch('https://qt.gtimg.cn/q=' + b.join(',') + '&_=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
        .then(function (buf) { ovParseQtText(ovDecodeBuf(buf), qtMap, outQ, outFx); });
    })).then(function () {
      if (Object.keys(outQ).length === 0) throw new Error('Empty Tencent fetch');
      return { quotes: outQ, fx: outFx };
    });
  }

  function ovFetchQuotesScript(qtMap, batches) {
    var outQ = {}, outFx = { val: null, prev: null, ret: 0 };
    return Promise.all(batches.map(function (b) {
      return new Promise(function (resolve) {
        var sc = document.createElement('script');
        sc.charset = 'gbk';
        sc.src = 'https://qt.gtimg.cn/q=' + b.join(',') + '&_=' + Date.now();
        var done = false;
        function finish() {
          if (done) return;
          done = true;
          try {
            var lines = [];
            b.forEach(function (sym) {
              var k = 'v_' + sym;
              if (typeof window[k] === 'string') lines.push(k + '="' + window[k] + '";');
            });
            ovParseQtText(lines.join('\n'), qtMap, outQ, outFx);
          } catch (e) {}
          if (sc.parentNode) sc.parentNode.removeChild(sc);
          resolve();
        }
        sc.onload = finish;
        sc.onerror = finish;
        setTimeout(finish, 10000);
        document.head.appendChild(sc);
      });
    })).then(function () {
      if (Object.keys(outQ).length === 0) throw new Error('Empty Tencent script');
      return { quotes: outQ, fx: outFx };
    });
  }

  function ovFetchEastMoneyJsonp(codes) {
    var secids = codes.filter(function (c) { return /\.HK$/i.test(c); }).map(function (c) {
      return '116.' + c.split('.')[0].padStart(5, '0');
    });
    var batches = [];
    for (var i = 0; i < secids.length; i += 80) batches.push(secids.slice(i, i + 80));
    return Promise.all(batches.map(function (b, idx) {
      return new Promise(function (resolve, reject) {
        var cbName = '_ovEmCb_' + Date.now() + '_' + idx + '_' + Math.floor(Math.random() * 1e5);
        var sc = document.createElement('script');
        var done = false;
        var t = setTimeout(function () {
          if (!done) { done = true; delete window[cbName]; if (sc.parentNode) sc.parentNode.removeChild(sc); reject(new Error('EM timeout')); }
        }, 12000);
        window[cbName] = function (resp) {
          if (done) return;
          done = true; clearTimeout(t); delete window[cbName]; if (sc.parentNode) sc.parentNode.removeChild(sc);
          resolve(resp);
        };
        sc.onerror = function () {
          if (done) return;
          done = true; clearTimeout(t); delete window[cbName]; if (sc.parentNode) sc.parentNode.removeChild(sc);
          reject(new Error('EM error'));
        };
        sc.src = 'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f14,f2,f3,f18&secids=' + b.join(',') + '&cb=' + cbName;
        document.head.appendChild(sc);
      });
    })).then(function (resps) {
      var outQ = {};
      resps.forEach(function (resp) {
        var diff = resp && resp.data && resp.data.diff;
        if (!Array.isArray(diff)) return;
        diff.forEach(function (it) {
          var code = String(it.f12 || '');
          var last = Number(it.f2), prev = Number(it.f18), chgPct = Number(it.f3);
          if (!/^\d{5}$/.test(code) || isNaN(last) || last <= 0) return;
          var ret = (!isNaN(prev) && prev > 0) ? ((last - prev) / prev) : (!isNaN(chgPct) ? chgPct / 100 : 0);
          outQ[code + '.HK'] = { last: last, prev: prev, ret: ret, ts: '' };
        });
      });
      if (Object.keys(outQ).length === 0) throw new Error('Empty EastMoney response');
      return { quotes: outQ, fx: { val: null, prev: null, ret: 0 } };
    });
  }

  function ovFetchQuotes(codes) {
    var qtMap = {}, qList = [];
    codes.forEach(function (c) {
      var q = ovToQtCode(c);
      if (q && !qtMap[q]) { qtMap[q] = c; qList.push(q); }
    });
    var batches = [];
    for (var i = 0; i < qList.length; i += 60) {
      var b = qList.slice(i, i + 60);
      if (i === 0) b.push('whHKDCNY');
      batches.push(b);
    }
    return ovFetchQuotesFetch(qtMap, batches)
      .catch(function () { return ovFetchQuotesScript(qtMap, batches); })
      .catch(function () { return ovFetchEastMoneyJsonp(codes); });
  }

  function ovGetFxOnOrBefore(dl, dt, extraFxMap) {
    var merged = {};
    if (dl && dl.fx_by_date) {
      Object.keys(dl.fx_by_date).forEach(function (k) {
        var v = Number(dl.fx_by_date[k]);
        if (v > 0.5 && v < 1.5) merged[k] = v;
      });
    }
    if (extraFxMap) {
      Object.keys(extraFxMap).forEach(function (k) {
        var v = Number(extraFxMap[k]);
        if (v > 0.5 && v < 1.5) merged[k] = v;
      });
    }
    if (dt && merged[dt]) return merged[dt];
    var ks = Object.keys(merged).sort();
    var picked = null;
    for (var i = 0; i < ks.length; i++) {
      if (!dt || ks[i] <= dt) picked = merged[ks[i]];
      else break;
    }
    return picked;
  }

  function refreshOverviewLive() {
    if (PAGE !== 'overview' || ovLive.fetching) return;
    var latestDt = DATA.meta && DATA.meta.latest_date;
    var sLat = latestDt && DATA.snapshots && DATA.snapshots[latestDt];
    if (!sLat || sLat._stub || !sLat.holdings) return;
    ovLive.fetching = true;

    var dlProm = ovLive.bmDailyLive
      ? Promise.resolve(ovLive.bmDailyLive)
      : ((window.MOM_PREFETCH && window.MOM_PREFETCH.bmDailyLive)
          ? window.MOM_PREFETCH.bmDailyLive
          : fetch('./data/bm_daily_live.json?t=' + Date.now()).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }));

    dlProm.then(function (dl) {
      if (dl) ovLive.bmDailyLive = dl;
      var codeSet = {};
      Object.keys(sLat.holdings).forEach(function (mid) {
        (sLat.holdings[mid] || []).forEach(function (h) {
          if (!h.is_mmf && h.code) codeSet[String(h.code).toUpperCase()] = 1;
        });
      });
      var bmW = {};
      if (dl && dl.weights_eod) {
        var wKeys = Object.keys(dl.weights_eod).sort();
        // 同时收集 prev_date 与 latest_date 成分股，确保盘中/盘后权重 100% 覆盖行情
        wKeys.slice(-2).forEach(function (wk) {
          Object.keys(dl.weights_eod[wk] || {}).forEach(function (c) { codeSet[String(c).toUpperCase()] = 1; });
        });
      }

      return ovFetchQuotes(Object.keys(codeSet)).then(function (pack) {
        var quotes = pack.quotes || {};
        var fxLive = (pack.fx && pack.fx.val) ? pack.fx.val : null;
        var fxPrevLive = (pack.fx && pack.fx.prev) ? pack.fx.prev : null;
        var fxRet = (pack.fx && pack.fx.ret) || 0;
        var maxTs = '';
        Object.keys(quotes).forEach(function (c) { if (quotes[c].ts && quotes[c].ts > maxTs) maxTs = quotes[c].ts; });
        var mDate = maxTs.match(/(\d{4})[\/-](\d{2})[\/-](\d{2})/);
        var liveDate = mDate ? (mDate[1] + '-' + mDate[2] + '-' + mDate[3]) : '';
        if (!liveDate) {
          // 东财 JSONP 无时间戳时，用 bm_daily_live.latest_date 或本地日期回退
          liveDate = (dl && dl.latest_date && dl.latest_date > latestDt) ? dl.latest_date : ovTodayStr();
        }
        if (!liveDate || liveDate <= latestDt) {
          ovLive.ready = false;
          ovLive.fetching = false;
          return;
        }

        // 若实时汇率昨收缺失导致 fxRet 为 0，再用 bmDailyLive 前一交易日收盘汇率补算
        if (Math.abs(fxRet) < 1e-8 && fxLive && fxLive > 0 && dl && dl.fx_by_date) {
          var prevFxKey = null;
          Object.keys(dl.fx_by_date).sort().forEach(function (k) { if (k < liveDate && Number(dl.fx_by_date[k]) > 0) prevFxKey = k; });
          if (prevFxKey) {
            var pfx = Number(dl.fx_by_date[prevFxKey]);
            if (pfx > 0.5 && pfx < 1.5) fxRet = fxLive / pfx - 1;
          }
        }

        // 与 live.js 完全一致的今日开盘基准权重选择：
        // liveDate <= dl.latest_date 时取 dl.prev_date（昨日收盘即今日开盘权重）；liveDate > dl.latest_date 时取 dl.latest_date
        if (dl && dl.weights_eod) {
          var pickDate = (dl.latest_date && liveDate <= dl.latest_date && dl.weights_eod[dl.prev_date])
            ? dl.prev_date
            : dl.latest_date;
          if (pickDate && dl.weights_eod[pickDate]) bmW = dl.weights_eod[pickDate];
        }

        var bmWTotal = 0;
        Object.keys(bmW).forEach(function (c) {
          var w = Number(bmW[c]) || 0;
          if (w > 0) bmWTotal += w;
        });
        var bmTodayCny = 0;
        Object.keys(bmW).forEach(function (c) {
          var w = bmWTotal > 1e-9 ? ((Number(bmW[c]) || 0) / bmWTotal) : 0;
          var q = quotes[c.toUpperCase()];
          var rHkd = q ? q.ret : 0;
          var rCny = (1 + rHkd) * (1 + fxRet) - 1;
          bmTodayCny += w * rCny;
        });
        var bmToday95 = 0.95 * bmTodayCny;

        // 构造完整汇率映射（补全昨日收盘汇率 fxPrevLive 和今日实时汇率 fxLive）
        var extraFx = {};
        if (fxPrevLive && dl && dl.prev_date) extraFx[dl.prev_date] = fxPrevLive;
        if (fxLive) extraFx[liveDate] = fxLive;
        var fxUse = (fxLive && fxLive > 0) ? fxLive : ovGetFxOnOrBefore(dl, liveDate, extraFx);

        // 基准在 latestDt -> liveDate 区间逐日复利（与 95% HKCCMCN1 + 5% 现金政策基准完全同口径）
        var gapDates = [];
        if (dl && dl.daily_ret_hkd) {
          Object.keys(dl.daily_ret_hkd).sort().forEach(function (dt) {
            if (dt > latestDt && dt <= liveDate) gapDates.push(dt);
          });
        }
        if (gapDates.indexOf(liveDate) < 0) gapDates.push(liveDate);
        gapDates.sort();

        var compBm95 = 1.0;
        var prevFxVal = ovGetFxOnOrBefore(dl, latestDt, extraFx);
        gapDates.forEach(function (dt) {
          if (dt === liveDate) {
            compBm95 *= (1 + bmToday95);
            if (fxUse) prevFxVal = fxUse;
          } else {
            var rHkdDay = (dl && dl.daily_ret_hkd && dl.daily_ret_hkd[dt] != null) ? Number(dl.daily_ret_hkd[dt]) : 0;
            var fxDay = ovGetFxOnOrBefore(dl, dt, extraFx);
            var fxRetDay = (prevFxVal && fxDay && prevFxVal > 0) ? (fxDay / prevFxVal - 1) : 0;
            var rCnyDay = (1 + rHkdDay) * (1 + fxRetDay) - 1;
            compBm95 *= (1 + 0.95 * rCnyDay);
            if (fxDay) prevFxVal = fxDay;
          }
        });
        var gapBm95 = compBm95 - 1.0;

        var retToday = {}, exToday = {}, gapPort = {};
        MGRS.forEach(function (m) {
          var hlist = sLat.holdings[m.id] || [];
          var rDay = 0, rGap = 0, mW = 0;
          hlist.forEach(function (h) {
            if (h.is_mmf || !h.code) return;
            var c = String(h.code).toUpperCase();
            var w = Number(h.weight) || 0;
            var q = quotes[c];
            if (w > 0 && q && q.last > 0) {
              rDay += w * ((1 + q.ret) * (1 + fxRet) - 1);
              var px0 = Number(h.price);
              if (px0 > 0 && fxUse > 0) {
                rGap += w * ((q.last * fxUse) / px0 - 1);
                mW += w;
              }
            }
          });
          retToday[m.id] = rDay;
          exToday[m.id] = rDay - bmToday95;
          gapPort[m.id] = mW > 0.2 ? rGap : rDay;
        });

        ovLive.ready = true;
        ovLive.liveDate = liveDate;
        ovLive.liveTs = maxTs;
        ovLive.gapDates = gapDates;
        ovLive.bmToday95 = bmToday95;
        ovLive.gapBm95 = gapBm95;
        ovLive.retToday = retToday;
        ovLive.exToday = exToday;
        ovLive.gapPort = gapPort;
        ovLive.fetching = false;
        renderExcessBar();
      });
    }).catch(function () {
      ovLive.fetching = false;
    });

    if (!ovLive.timer) {
      ovLive.timer = setInterval(function () {
        if (!document.hidden && PAGE === 'overview') refreshOverviewLive();
      }, 60000);
    }
  }

  function renderExcessBar() {
    var ch = getChart('chartExcessBar');
    if (!ch) return;
    var s = snap();
    var isRet = state.exMetric === 'ret';
    var pKey = state.exPeriod;
    var retField = 'ret_' + pKey;
    var exField = 'excess_' + pKey;
    var bmField = 'bench_' + pKey;

    var useLive = !!(ovLive.ready && s && s.date === (DATA.meta && DATA.meta.latest_date) && ovLive.liveDate && ovLive.liveDate > s.date);
    var liveShort = ovLive.liveTs ? ovLive.liveTs.slice(5, 16) : (ovLive.liveDate ? ovLive.liveDate.slice(5) : '');
    var gapSpan = (ovLive.gapDates && ovLive.gapDates.length > 1)
      ? (ovLive.gapDates[0].slice(5) + '~' + ovLive.gapDates[ovLive.gapDates.length - 1].slice(5))
      : (ovLive.liveDate ? ovLive.liveDate.slice(5) : '');

    var pNames = { day: '当日', mtd: '本月', '0720': '0720以来', ytd: '今年以来', itd: '成立以来' };
    var pLabel = pNames[pKey] || pKey;
    var tEl = document.getElementById('exChartTitle');
    var sEl = document.getElementById('exChartSub');
    if (tEl) {
      var baseTitle = '各管理人' + (isRet ? '绝对收益' : '相对收益') + '排名（' + pLabel + '）';
      tEl.innerHTML = esc(baseTitle) + (useLive ? (' <span class="tag buy" style="font-size:10.5px;margin-left:6px;vertical-align:middle">实时预估 ' + esc(liveShort) + '</span>') : '');
    }
    if (sEl) {
      var liveNote = '';
      if (useLive) {
        liveNote = (pKey === 'day')
          ? (' · 今日(' + ovLive.liveDate.slice(5) + ')实时行情预估（与实时业绩页 AUM 口径一致）')
          : (' · 已叠加 ' + s.date.slice(5) + ' Excel 真实收益 + ' + gapSpan + ' 实时预估');
      }
      if (isRet) {
        sEl.textContent = pLabel + '组合绝对收益率（%），虚线为同期基准参考线' + liveNote;
      } else if (pKey === '0720') {
        sEl.textContent = '自 2026-07-20 切换相对基准以来从 0 起算的纯相对超额收益（%）' + liveNote;
      } else if (pKey === 'ytd' || pKey === 'itd') {
        sEl.textContent = 'Excel 原表' + pLabel + '超额（含 7/20 前年化 7% 绝对基准段，纯相对请点击「0720以来」）' + liveNote;
      } else {
        sEl.textContent = pLabel + '相对基准的超额收益率（%），直观识别领跑与拖累管理人' + liveNote;
      }
    }

    var crossedMonth = useLive && pKey === 'mtd' && ovLive.liveDate.slice(0, 7) !== s.date.slice(0, 7);
    var crossedYear = useLive && pKey === 'ytd' && ovLive.liveDate.slice(0, 4) !== s.date.slice(0, 4);
    var resetBase = crossedMonth || crossedYear;

    var bmVal = s.combined && s.combined[bmField];
    if (useLive) {
      if (pKey === 'day') {
        bmVal = ovLive.bmToday95;
      } else if (resetBase) {
        bmVal = ovLive.gapBm95;
      } else if (bmVal != null) {
        bmVal = (1 + bmVal) * (1 + ovLive.gapBm95) - 1;
      }
    }

    var items = MGRS.map(function (m) {
      var r = s.managers[m.id];
      if (!r) return null;
      var absV = r[retField];
      var exV = r[exField];
      if (useLive) {
        if (pKey === 'day') {
          absV = ovLive.retToday[m.id];
          exV = ovLive.exToday[m.id];
        } else {
          var gP = ovLive.gapPort[m.id] || 0;
          if (resetBase) {
            absV = gP;
            exV = gP - ovLive.gapBm95;
          } else {
            var baseBm = (r[bmField] != null) ? r[bmField] : (s.combined && s.combined[bmField]);
            if (absV != null) absV = (1 + absV) * (1 + gP) - 1;
            if (absV != null && baseBm != null) {
              var bmComp = (1 + baseBm) * (1 + ovLive.gapBm95) - 1;
              exV = absV - bmComp;
            } else if (exV != null) {
              exV = exV + (gP - ovLive.gapBm95);
            }
          }
        }
      }
      var v = isRet ? absV : exV;
      return {
        name: m.name,
        val: v != null ? +(v * 100).toFixed(2) : 0,
        abs: absV,
        ex: exV,
        p: m.portfolio_name
      };
    }).filter(Boolean).sort(function (a, b) { return a.val - b.val; });

    var markLine = (isRet && bmVal != null && pKey !== 'itd') ? {
      silent: true,
      symbol: 'none',
      lineStyle: { type: 'dashed', color: '#a9812f', width: 1.5 },
      label: { formatter: '基准 ' + fmtPct(bmVal, 2, true), color: '#a9812f', fontSize: 10.5 },
      data: [{ xAxis: +(bmVal * 100).toFixed(2) }]
    } : undefined;

    ch.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, formatter: function (ps) {
        var it = items[ps[0].dataIndex];
        var tagStr = useLive ? (pKey === 'day' ? '（今日实时预估）' : '（含 ' + gapSpan + ' 实时叠加）') : '';
        return '<b>' + it.name + '</b> (' + it.p + ')' + tagStr + '<br>' +
          pLabel + '收益：<b>' + fmtPct(it.abs, 2, true) + '</b><br>' +
          pLabel + '超额：<b>' + fmtPct(it.ex, 2, true) + '</b>' +
          (bmVal != null && pKey !== 'itd' ? '<br>同期基准：<b>' + fmtPct(bmVal, 2, true) + '</b>' : '');
      }},
      grid: { left: 82, right: 64, top: 14, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
      yAxis: { type: 'category', data: items.map(function (i) { return i.name; }), axisLabel: { color: gridInk(), fontSize: 11.5, fontWeight: 600 } },
      series: [{
        type: 'bar', barWidth: 18,
        markLine: markLine,
        data: items.map(function (i) {
          return {
            value: i.val,
            itemStyle: { color: i.val >= 0 ? upHex() : dnHex(), borderRadius: i.val >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] },
            label: { show: true, position: i.val >= 0 ? 'right' : 'left', distance: 5, fontSize: 11, color: gridInk(), formatter: (i.val > 0 ? '+' : '') + i.val.toFixed(2) + '%' }
          };
        })
      }]
    }, true);
  }

  function renderAumPos() {
    var ch = getChart('chartAumPos');
    if (!ch) return;
    var s = snap();
    var rows = MGRS.map(function (m) { return s.managers[m.id]; }).filter(Boolean);
    var avgPos = +(s.combined.equity_pos * 100).toFixed(2);

    ch.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
      grid: { left: 46, right: 46, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: rows.map(function (r) { return r.name; }), axisLabel: { color: gridInk(), fontSize: 11, rotate: 20 } },
      yAxis: [
        { type: 'value', name: '亿元', nameTextStyle: { color: gridInk(), fontSize: 10 }, axisLabel: { color: gridInk(), fontSize: 11 }, splitLine: { lineStyle: { color: gridLine() } } },
        { type: 'value', name: '仓位%', min: 0, max: 105, nameTextStyle: { color: gridInk(), fontSize: 10 }, axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { show: false } }
      ],
      series: [
        { name: '期末规模(亿)', type: 'bar', barWidth: 22, data: rows.map(function (r) { return { value: +(r.aum_end || 0).toFixed(2), itemStyle: { color: r.portfolio_key === 'p1' ? '#2b5f8a' : '#5b4a8a', borderRadius: [4, 4, 0, 0] } }; }) },
        { name: '股票仓位(%)', type: 'line', yAxisIndex: 1, symbolSize: 8, lineStyle: { width: 2, color: '#a9812f' }, itemStyle: { color: '#a9812f' },
          data: rows.map(function (r) { return +((r.equity_pos || 0) * 100).toFixed(2); }),
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#a9812f' }, label: { formatter: '合并 ' + avgPos + '%', fontSize: 10, color: '#a9812f' }, data: [{ yAxis: avgPos }] }
        }
      ]
    }, true);
  }

  function renderTimeSeries() {
    var ch = getChart('chartTimeSeries');
    if (!ch) return;
    var metric = state.tsMetric;
    var isPct = metric !== 'aum_end';
    var is0720Ex = (metric === 'excess_0720');
    var isAbsCum = (metric === 'ret_ytd');
    var isRebase = is0720Ex || isAbsCum;

    var curStart = (typeof state.tsStartIdx === 'number' && state.tsStartIdx >= 0 && state.tsStartIdx < DATES.length)
      ? state.tsStartIdx : 0;
    var curEnd = (typeof state.tsEndIdx === 'number' && state.tsEndIdx >= curStart && state.tsEndIdx < DATES.length)
      ? state.tsEndIdx : (DATES.length - 1);

    function rawArrForMgr(m) {
      var sm = DATA.series.managers[m.id];
      var rm = DATA.relative_series && DATA.relative_series.managers && DATA.relative_series.managers[m.id];
      return DATES.map(function (d) {
        if (is0720Ex) {
          if (d === '2026-07-20') return 0;
          if (!rm) return null;
          var ri = rm.dates.indexOf(d);
          if (ri < 0 || rm.cum_rel_geo[ri] == null) return null;
          return rm.cum_rel_geo[ri];
        }
        var arr = sm[metric];
        if (!arr) return null;
        var i = sm.dates.indexOf(d);
        if (i < 0 || arr[i] == null) return null;
        return arr[i];
      });
    }

    function rawArrForComb() {
      var sc = DATA.series.combined;
      var rc = DATA.relative_series && DATA.relative_series.combined;
      return DATES.map(function (d, idx) {
        if (is0720Ex) {
          if (d === '2026-07-20') return 0;
          if (!rc) return null;
          var ri = rc.dates.indexOf(d);
          if (ri < 0 || rc.cum_rel_geo[ri] == null) return null;
          return rc.cum_rel_geo[ri];
        }
        var arr = sc[metric];
        if (!arr || arr[idx] == null) return null;
        return arr[idx];
      });
    }

    function rebaseFrom(arr, sIdx) {
      if (!isRebase) {
        return arr.map(function (v) { return v == null ? null : (isPct ? +(v * 100).toFixed(2) : +v.toFixed(2)); });
      }
      var base = null;
      for (var k = sIdx; k < arr.length; k++) {
        if (arr[k] != null && (1 + arr[k]) > 1e-6) { base = arr[k]; break; }
      }
      if (base == null) {
        return arr.map(function () { return null; });
      }
      return arr.map(function (v, idx) {
        if (idx < sIdx || v == null) return null;
        return +((((1 + v) / (1 + base)) - 1) * 100).toFixed(2);
      });
    }

    var mgrRaws = MGRS.map(function (m) { return { m: m, raw: rawArrForMgr(m) }; });
    var combRaw = isPct ? rawArrForComb() : null;

    function buildSeries(sIdx) {
      var out = mgrRaws.map(function (it) {
        return {
          name: it.m.name, type: 'line', symbolSize: 4, connectNulls: false,
          lineStyle: { width: 2, color: it.m.color }, itemStyle: { color: it.m.color },
          data: rebaseFrom(it.raw, sIdx)
        };
      });
      if (isPct && combRaw) {
        out.push({
          name: '合并总组合', type: 'line', symbolSize: 5, connectNulls: false,
          lineStyle: { width: 2.5, type: 'dashed', color: isDark() ? '#e6edf3' : '#101418' },
          itemStyle: { color: isDark() ? '#e6edf3' : '#101418' },
          data: rebaseFrom(combRaw, sIdx)
        });
      }
      return out;
    }

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { type: 'scroll', top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
      grid: { left: 54, right: 24, top: 38, bottom: 58 },
      dataZoom: [
        {
          type: 'slider',
          xAxisIndex: 0,
          height: 20,
          bottom: 10,
          filterMode: 'none',
          startValue: curStart,
          endValue: curEnd,
          labelFormatter: function (val) { return DATES[val] || ''; }
        }
      ],
      xAxis: { type: 'category', data: DATES, axisLabel: { color: gridInk(), fontSize: 11 } },
      yAxis: {
        type: 'value',
        scale: isRebase,
        axisLabel: { color: gridInk(), fontSize: 11, formatter: isPct ? '{value}%' : '{value}亿' },
        splitLine: { lineStyle: { color: gridLine() } }
      },
      series: buildSeries(curStart)
    }, true);

    // 拖动底部滑动条时，动态将起点处的超额收益/绝对收益重新归 0.00%
    if (ch._tsZoomHandler) ch.off('datazoom', ch._tsZoomHandler);
    ch._tsZoomHandler = function () {
      var opt = ch.getOption();
      var dz = opt && opt.dataZoom && opt.dataZoom[0];
      if (!dz) return;
      var sIdx = (typeof dz.startValue === 'number')
        ? dz.startValue
        : Math.round(((dz.start || 0) / 100) * (DATES.length - 1));
      var eIdx = (typeof dz.endValue === 'number')
        ? dz.endValue
        : Math.round(((dz.end == null ? 100 : dz.end) / 100) * (DATES.length - 1));
      sIdx = Math.max(0, Math.min(DATES.length - 1, sIdx));
      eIdx = Math.max(sIdx, Math.min(DATES.length - 1, eIdx));
      if (sIdx === state.tsStartIdx && eIdx === state.tsEndIdx) return;
      state.tsStartIdx = sIdx;
      state.tsEndIdx = eIdx;
      if (isRebase) {
        ch.setOption({ series: buildSeries(sIdx) });
      }
    };
    ch.on('datazoom', ch._tsZoomHandler);
  }

  // ==================== PAGE 2: RISK ====================
  function initRisk() {
    bindTabs('riskBarTabs', 'r', function (v) { state.riskBar = v; renderRiskBar(); });
  }

  function renderRisk() {
    var s = snap();
    var tag = document.getElementById('riskDateTag');
    if (tag) tag.textContent = s.date;

    var ch = getChart('chartRiskScatter');
    var pts = MGRS.map(function (m) {
      var r = s.managers[m.id];
      var rr = (DATA.relative_risk && DATA.relative_risk[m.id]) || {};
      var te = rr.realized_te_bbg != null ? rr.realized_te_bbg : (r && r.implied_te_ytd);
      var ex = (r && r.excess_0720 != null) ? r.excess_0720 : (rr.cum_rel_geo != null ? rr.cum_rel_geo : (r && r.excess_ytd));
      var ir = rr.realized_ir_bbg != null ? rr.realized_ir_bbg : (r && r.ir_ytd);
      if (!r || te == null || ex == null) return null;
      return {
        name: m.name,
        value: [+(te * 100).toFixed(2), +(ex * 100).toFixed(2), +(r.aum_end || 5).toFixed(2), +(ir || 0).toFixed(2)],
        itemStyle: { color: (ir || 0) >= 0 ? upHex() : dnHex(), opacity: 0.85 }
      };
    }).filter(Boolean);

    if (ch) {
      ch.setOption({
        tooltip: { formatter: function (p) {
          var d = p.data;
          return '<b>' + d.name + '</b><br>YTD 隐含 TE：' + d.value[0] + '%<br>YTD 超额收益：' + (d.value[1] > 0 ? '+' : '') + d.value[1] + '%<br>YTD IR：' + d.value[3] + '<br>期末规模：' + d.value[2] + ' 亿';
        }},
        grid: { left: 54, right: 28, top: 20, bottom: 38 },
        xAxis: { type: 'value', name: '隐含年化 TE (%)', nameLocation: 'middle', nameGap: 24, nameTextStyle: { color: gridInk(), fontSize: 11 }, axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        yAxis: { type: 'value', name: 'YTD 超额 (%)', nameTextStyle: { color: gridInk(), fontSize: 11 }, axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        series: [{
          type: 'scatter',
          symbolSize: function (v) { return Math.max(16, Math.min(44, Math.sqrt(v[2]) * 10)); },
          label: { show: true, position: 'top', formatter: function (p) { return p.data.name; }, fontSize: 11, fontWeight: 600, color: gridInk() },
          data: pts,
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#9aa3ad' }, data: [{ yAxis: 0 }] }
        }]
      }, true);
    }

    renderRiskBar();

    document.querySelector('#riskTable tbody').innerHTML = MGRS.map(function (m) {
      var r = s.managers[m.id];
      var hr = DATA.historical_risk[m.id] || {};
      var rr = (DATA.relative_risk && DATA.relative_risk[m.id]) || {};
      var rsMgr = (s.relative && s.relative.managers && s.relative.managers[m.id]) || {};
      var asVal = rsMgr.active_share_aum != null ? rsMgr.active_share_aum : rr.active_share_aum;
      if (!r) return '';
      return '<tr>' +
        '<td class="l"><a href="./managers.html?mgr=' + m.id + '&date=' + s.date + '" style="font-weight:700;color:var(--ink)"><span class="dot" style="background:' + m.color + '"></span>' + esc(m.name) + '</a></td>' +
        '<td class="l"><span class="tag ' + m.portfolio_key + '">' + esc(m.portfolio_name) + '</span></td>' +
        '<td class="' + clsSign(r.ir_ytd) + '"><b>' + fmtNum(r.ir_ytd, 2) + '</b></td>' +
        '<td>' + fmtPct(r.implied_te_ytd, 2) + '</td>' +
        '<td class="down">' + fmtPct(r.max_dd_ytd, 2) + '</td>' +
        '<td>' + fmtPct(asVal, 1) + '</td>' +
        '<td>' + fmtNum(rr.beta, 2) + '</td>' +
        '<td>' + (rr.upside_capture != null ? (rr.upside_capture * 100).toFixed(0) + '%' : '—') + '</td>' +
        '<td>' + (rr.downside_capture != null ? (rr.downside_capture * 100).toFixed(0) + '%' : '—') + '</td>' +
        '<td class="' + clsSign(rr.cum_rel_geo) + '"><b>' + fmtPct(rr.cum_rel_geo, 2, true) + '</b></td>' +
        '<td class="down">' + fmtPct(rr.max_rel_dd, 2) + '</td>' +
        '<td>' + (rr.win_rate_bbg != null ? (fmtPct(rr.win_rate_bbg, 0) + ' (' + rr.win_days_bbg + '/' + rr.obs_days + ')') : '—') + '</td>' +
        '<td>' + (hr.realized_te != null ? fmtPct(hr.realized_te, 2) : '—') + '</td>' +
        '<td class="' + clsSign(hr.sharpe) + '"><b>' + (hr.sharpe != null ? fmtNum(hr.sharpe, 2) : '需≥5日') + '</b></td>' +
      '</tr>';
    }).join('');
    renderRelDD();
    renderCapture();
  }

  function renderRiskBar() {
    var ch = getChart('chartRiskBar');
    if (!ch) return;
    var s = snap();
    var mode = state.riskBar;
    var isPct = (mode === 'implied_te_ytd' || mode === 'realized_te' || mode === 'ann_vol' || mode === 'active_share_aum');
    var items = MGRS.map(function (m) {
      var r = s.managers[m.id] || {};
      var hr = DATA.historical_risk[m.id] || {};
      var v = null;
      if (mode === 'ir_ytd') v = r.ir_ytd;
      else if (mode === 'ir_itd') v = r.ir_itd;
      else if (mode === 'implied_te_ytd') v = r.implied_te_ytd != null ? r.implied_te_ytd * 100 : null;
      else if (mode === 'realized_te') v = hr.realized_te != null ? hr.realized_te * 100 : null;
      else if (mode === 'ann_vol') v = hr.ann_vol != null ? hr.ann_vol * 100 : null;
      else if (mode === 'sharpe') v = hr.sharpe;
      else if (mode === 'active_share_aum') { var rrM = (DATA.relative_risk && DATA.relative_risk[m.id]) || {}; v = rrM.active_share_aum != null ? rrM.active_share_aum * 100 : null; }
      return v != null ? { name: m.name, val: +v.toFixed(2) } : null;
    }).filter(Boolean).sort(function (a, b) { return a.val - b.val; });

    ch.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { left: 82, right: 56, top: 14, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: isPct ? '{value}%' : '{value}' }, splitLine: { lineStyle: { color: gridLine() } } },
      yAxis: { type: 'category', data: items.map(function (x) { return x.name; }), axisLabel: { color: gridInk(), fontSize: 12, fontWeight: 600 } },
      series: [{
        type: 'bar', barWidth: 18,
        data: items.map(function (x) {
          var col = isPct ? '#2b5f8a' : (x.val >= 0 ? upHex() : dnHex());
          return {
            value: x.val,
            itemStyle: { color: col, borderRadius: x.val >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] },
            label: { show: true, position: x.val >= 0 ? 'right' : 'left', distance: 5, fontSize: 11, color: gridInk(), formatter: x.val.toFixed(2) + (isPct ? '%' : '') }
          };
        })
      }]
    }, true);
  }

  // ==================== PAGE 3: HOLDINGS ====================
  var holdRange = { dates: [], sIdx: 0, eIdx: 0, inited: false, brinsonDaily: null, sectorDaily: null, seq: 0 };

  function getHoldSnap() {
    if (holdRange.dates.length) {
      var dt = holdRange.dates[holdRange.eIdx];
      var s = DATA.snapshots && DATA.snapshots[dt];
      if (s && !s._stub) return s;
    }
    return snap();
  }

  function syncHoldSliderUI() {
    var rS = document.getElementById('holdRangeStart');
    var rE = document.getElementById('holdRangeEnd');
    var fill = document.getElementById('holdRangeFill');
    var selS = document.getElementById('holdStartSel');
    var selE = document.getElementById('holdEndSel');
    var badge = document.getElementById('holdRangeBadge');
    if (!rS || !rE || !holdRange.dates.length) return;
    rS.value = holdRange.sIdx;
    rE.value = holdRange.eIdx;
    if (selS) selS.value = holdRange.dates[holdRange.sIdx];
    if (selE) selE.value = holdRange.dates[holdRange.eIdx];
    var max = Math.max(1, holdRange.dates.length - 1);
    var p1 = (holdRange.sIdx / max) * 100;
    var p2 = (holdRange.eIdx / max) * 100;
    if (fill) { fill.style.left = p1 + '%'; fill.style.width = Math.max(0.5, p2 - p1) + '%'; }
    if (badge) {
      var mLbl = state.indMgr === 'all' ? '全部合并' : (state.indMgr === 'p1' ? '1号产品' : (state.indMgr === 'p2' ? '2号产品' : ((MGR_MAP[state.indMgr] && MGR_MAP[state.indMgr].name) || state.indMgr)));
      var nDays = Math.max(1, holdRange.eIdx - holdRange.sIdx);
      badge.textContent = mLbl + ' · 区间 ' + holdRange.dates[holdRange.sIdx] + ' ~ ' + holdRange.dates[holdRange.eIdx] + '（' + nDays + '日）';
    }
  }

  function applyHoldRangeChange() {
    syncHoldSliderUI();
    if (!holdRange.dates.length) return;
    var endDt = holdRange.dates[holdRange.eIdx];
    var mySeq = ++holdRange.seq;
    var ensure = window.MOM_ENSURE_SNAP || function () { return Promise.resolve(); };
    ensure(endDt).then(function () {
      if (mySeq !== holdRange.seq) return;
      state.date = endDt;
      var gd = document.getElementById('globalDate');
      if (gd && gd.value !== endDt) gd.value = endDt;
      renderHoldingsAll();
    });
  }

  function syncMgrSelection(val) {
    state.indMgr = val || 'all';
    sfState.account = (state.indMgr === 'all') ? 'combined' : state.indMgr;
    var indSel = document.getElementById('indMgrSel');
    if (indSel && indSel.value !== state.indMgr) indSel.value = state.indMgr;
    var chips = document.getElementById('holdMgrChips');
    if (chips) {
      chips.querySelectorAll('button[data-hm]').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-hm') === state.indMgr);
      });
    }
    var sfTabs = document.getElementById('sfAccountTabs');
    if (sfTabs) {
      sfTabs.querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-acc') === sfState.account);
      });
    }
    syncHoldSliderUI();
    renderIndChart(); renderSectorActive(); renderBrinson(); renderStyleFactor(); renderActiveStocks(); renderBmWeights();
  }

  function renderHoldingsAll() {
    renderIndChart(); renderOverlapMatrix(); renderSectorActive(); renderBrinson(); renderStyleFactor();
    renderActiveStocks(); renderBmFilters(); renderBmWeights(); renderConsFilters(); renderConsTable();
    setTimeout(function () { Object.keys(charts).forEach(function (k) { try { if (charts[k]) charts[k].resize(); } catch (e) {} }); }, 80);
  }

  function initHoldings() {
    var indSel = document.getElementById('indMgrSel');
    if (indSel) {
      indSel.innerHTML = '<option value="all">全部合并</option>' + MGRS.map(function (m) {
        return '<option value="' + m.id + '">' + m.name + ' (' + m.portfolio_name + ')</option>';
      }).join('');
      indSel.addEventListener('change', function () { syncMgrSelection(this.value); });
    }
    var hmBox = document.getElementById('holdMgrChips');
    if (hmBox) {
      hmBox.innerHTML =
        '<button type="button" class="chip on" data-hm="all">全部合并</button>' +
        '<button type="button" class="chip" data-hm="p1"><i style="background:#2b5f8a"></i>1号产品</button>' +
        '<button type="button" class="chip" data-hm="p2"><i style="background:#6f42c1"></i>2号产品</button>' +
        '<span style="width:1px;height:18px;background:var(--line);margin:0 2px"></span>' +
        MGRS.map(function (m) {
          return '<button type="button" class="chip" data-hm="' + m.id + '"><i style="background:' + m.color + '"></i>' + esc(m.name) + ' <span style="opacity:.72;font-size:10px">' + esc(m.portfolio_name.replace('组合', '')) + '</span></button>';
        }).join('');
      hmBox.querySelectorAll('button[data-hm]').forEach(function (btn) {
        btn.addEventListener('click', function () { syncMgrSelection(btn.getAttribute('data-hm')); });
      });
    }
    bindTabs('brinsonModeTabs', 'bm', function (v) { state.brinsonMode = v; renderBrinson(); });

    // Initialize dual time slider on holdings.html
    var allDates = Object.keys(DATA.snapshots || {}).sort().filter(function (d) { return d >= '2026-07-20'; });
    if (allDates.length < 2) allDates = Object.keys(DATA.snapshots || {}).sort();
    holdRange.dates = allDates;
    if (allDates.length >= 2) {
      var maxI = allDates.length - 1;
      holdRange.eIdx = maxI;
      holdRange.sIdx = Math.max(0, maxI - 20);
      var rS = document.getElementById('holdRangeStart');
      var rE = document.getElementById('holdRangeEnd');
      var selS = document.getElementById('holdStartSel');
      var selE = document.getElementById('holdEndSel');
      if (rS && rE && selS && selE) {
        rS.max = maxI; rE.max = maxI;
        document.getElementById('holdSliderMin').textContent = allDates[0];
        document.getElementById('holdSliderMax').textContent = allDates[maxI];
        var opts = allDates.map(function (d) { return '<option value="' + d + '">' + d + '</option>'; }).join('');
        selS.innerHTML = opts; selE.innerHTML = opts;
        function clrQ() {
          var qt = document.getElementById('holdQuickTabs');
          if (qt) qt.querySelectorAll('button').forEach(function (b) { b.classList.remove('on'); });
        }
        rS.addEventListener('input', function () {
          var v = Number(rS.value);
          if (v >= holdRange.eIdx) v = Math.max(0, holdRange.eIdx - 1);
          holdRange.sIdx = v; syncHoldSliderUI();
        });
        rE.addEventListener('input', function () {
          var v = Number(rE.value);
          if (v <= holdRange.sIdx) v = Math.min(maxI, holdRange.sIdx + 1);
          holdRange.eIdx = v; syncHoldSliderUI();
        });
        rS.addEventListener('change', function () { clrQ(); applyHoldRangeChange(); });
        rE.addEventListener('change', function () { clrQ(); applyHoldRangeChange(); });
        selS.addEventListener('change', function () {
          var i = allDates.indexOf(selS.value);
          if (i >= 0) { holdRange.sIdx = Math.min(i, Math.max(0, holdRange.eIdx - 1)); clrQ(); applyHoldRangeChange(); }
        });
        selE.addEventListener('change', function () {
          var i = allDates.indexOf(selE.value);
          if (i >= 0) { holdRange.eIdx = Math.max(i, Math.min(maxI, holdRange.sIdx + 1)); clrQ(); applyHoldRangeChange(); }
        });
        bindTabs('holdQuickTabs', 'hq', function (q) {
          var rng = resolveQuickDateRange(allDates, q);
          holdRange.sIdx = rng.s; holdRange.eIdx = rng.e;
          applyHoldRangeChange();
        });
        syncHoldSliderUI();
      }
    }

    fetch('./data/brinson_daily.json?t=' + Date.now())
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && d.by_date) { holdRange.brinsonDaily = d; renderBrinson(); } })
      .catch(function () {});
    fetch('./data/sector_daily.json?t=' + Date.now())
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d && d.by_date) { holdRange.sectorDaily = d; renderIndChart(); renderSectorActive(); } })
      .catch(function () {});

    initStyleFactor();
    var bmS = document.getElementById('bmSearch');
    if (bmS) bmS.addEventListener('input', renderBmWeights);
    var bmI = document.getElementById('bmInd');
    if (bmI) bmI.addEventListener('change', renderBmWeights);
    var bmSo = document.getElementById('bmSort');
    if (bmSo) bmSo.addEventListener('change', renderBmWeights);
    var expBm = document.getElementById('expBmCsv');
    if (expBm) expBm.addEventListener('click', exportBmCsv);

    document.getElementById('consSearch').addEventListener('input', renderConsTable);
    document.getElementById('consInd').addEventListener('change', renderConsTable);
    document.getElementById('consMultiOnly').addEventListener('change', renderConsTable);
    document.getElementById('expConsCsv').addEventListener('click', exportConsCsv);
  }

  function computeRangeSectorStats() {
    var sd = holdRange.sectorDaily;
    if (!sd || !sd.by_date || !holdRange.dates.length) return null;
    var d0 = holdRange.dates[holdRange.sIdx];
    var d1 = holdRange.dates[holdRange.eIdx];
    var key = state.indMgr || 'all';
    var matched = (sd.dates || []).filter(function (dt) { return (d0 < d1) ? (dt > d0 && dt <= d1) : (dt === d1); });
    if (!matched.length) matched = (sd.dates || []).filter(function (dt) { return dt >= d0 && dt <= d1; });
    if (!matched.length) return null;

    var acc = {};
    var used = 0;
    var firstRec = sd.by_date[d0] || sd.by_date[matched[0]];
    var lastRec = sd.by_date[matched[matched.length - 1]];
    matched.forEach(function (dt) {
      var rec = sd.by_date[dt];
      if (!rec) return;
      var pm = rec[key] || {};
      var bm = rec.bm || {};
      used += 1;
      var inds = {};
      Object.keys(pm).forEach(function (k) { inds[k] = 1; });
      Object.keys(bm).forEach(function (k) { inds[k] = 1; });
      Object.keys(inds).forEach(function (ind) {
        if (!acc[ind]) acc[ind] = { pSum: 0, bSum: 0 };
        acc[ind].pSum += pm[ind] || 0;
        acc[ind].bSum += bm[ind] || 0;
      });
    });
    if (!used) return null;

    var list = Object.keys(acc).map(function (ind) {
      var pw = acc[ind].pSum / used;
      var bw = acc[ind].bSum / used;
      var pBeg = (firstRec && firstRec[key] && firstRec[key][ind]) || 0;
      var pEnd = (lastRec && lastRec[key] && lastRec[key][ind]) || 0;
      var bBeg = (firstRec && firstRec.bm && firstRec.bm[ind]) || 0;
      var bEnd = (lastRec && lastRec.bm && lastRec.bm[ind]) || 0;
      return {
        ind: ind,
        weight: pw,
        bm_w: bw,
        active_w: pw - bw,
        p_beg: pBeg, p_end: pEnd,
        b_beg: bBeg, b_end: bEnd,
        act_beg: pBeg - bBeg, act_end: pEnd - bEnd
      };
    });
    return { d0: d0, d1: d1, days: used, list: list };
  }

  function renderIndChart() {
    var ch = getChart('chartInd');
    if (!ch) return;
    var subEl = document.getElementById('indChartSub');
    var rangeStats = computeRangeSectorStats();
    var list = [], isRange = false, subTxt = '';

    if (rangeStats && rangeStats.list.length) {
      isRange = rangeStats.days > 1;
      list = rangeStats.list.slice().sort(function (a, b) {
        return (b.weight - a.weight) || (b.bm_w - a.bm_w);
      }).slice(0, 15).reverse();
      subTxt = isRange
        ? ('区间 ' + rangeStats.d0 + ' ~ ' + rangeStats.d1 + '（' + rangeStats.days + '日日均）：各 GICS 一级行业占比（%）、HKCCMCN1 基准权重与日均主动偏离（pp）')
        : ('截面 ' + rangeStats.d1 + '：各 GICS 一级行业占比（%）、HKCCMCN1 基准权重与主动偏离（pp）');
    } else {
      var s = getHoldSnap();
      if (!s) return;
      var rawPort = state.indMgr === 'all'
        ? (s.consolidated_industries || [])
        : ((s.holding_stats && s.holding_stats[state.indMgr] && s.holding_stats[state.indMgr].industries) || []).map(function (x) {
            return { ind: x.ind, mv_m: +(x.mv / 1e6).toFixed(2), weight: x.weight };
          });
      var bmHit = getMapOnOrBefore(DATA.benchmark && DATA.benchmark.daily_sector_weights, s.date);
      var bmSecMap = (bmHit && bmHit.data) || {};
      var portByInd = {};
      rawPort.forEach(function (x) { if (x && x.ind) portByInd[x.ind] = x; });
      var allInds = {};
      Object.keys(portByInd).forEach(function (k) { allInds[k] = 1; });
      Object.keys(bmSecMap).forEach(function (k) { allInds[k] = 1; });
      list = Object.keys(allInds).map(function (ind) {
        var p = portByInd[ind], b = bmSecMap[ind];
        return { ind: ind, weight: p ? (p.weight || 0) : 0, bm_w: b ? (b.w_eod || 0) : 0, active_w: (p ? (p.weight || 0) : 0) - (b ? (b.w_eod || 0) : 0) };
      }).sort(function (a, b) { return (b.weight - a.weight) || (b.bm_w - a.bm_w); }).slice(0, 15).reverse();
      subTxt = '截面 ' + s.date + '：各 GICS 一级行业占比（%）、HKCCMCN1 基准权重与主动偏离（pp）';
    }
    if (subEl) subEl.textContent = subTxt;

    var bmVals = list.map(function (x) { return +(x.bm_w * 100).toFixed(2); });
    ch.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: function (ps) {
        var idx = ps[0].dataIndex, it = list[idx], bw = bmVals[idx] || 0, pw = +(it.weight * 100).toFixed(2);
        var extra = (isRange && it.p_beg != null)
          ? ('<br><span style="color:var(--ink3)">期初→期末：组合 ' + (it.p_beg * 100).toFixed(2) + '% → ' + (it.p_end * 100).toFixed(2) + '%</span>')
          : '';
        return '<b>' + it.ind + '</b><br>' + (isRange ? '区间日均组合' : '组合权重') + '：<b>' + pw.toFixed(2) + '%</b><br>' + (isRange ? '区间日均基准' : '基准权重') + '：' + bw.toFixed(2) + '%<br>主动偏离：<b>' + (pw - bw >= 0 ? '+' : '') + (pw - bw).toFixed(2) + ' pp</b>' + extra;
      }},
      legend: { top: 0, right: 4, textStyle: { color: gridInk(), fontSize: 11 }, data: ['组合权重', 'HKCCMCN1 基准'] },
      grid: { left: 82, right: 48, top: 28, bottom: 24 },
      xAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
      yAxis: { type: 'category', data: list.map(function (x) { return x.ind; }), axisLabel: { color: gridInk(), fontSize: 11.5 } },
      series: [
        { name: '组合权重', type: 'bar', barMaxWidth: 12, barGap: '15%', data: list.map(function (x) { return +(x.weight * 100).toFixed(2); }), itemStyle: { color: '#2b5f8a', borderRadius: [0, 3, 3, 0] } },
        { name: 'HKCCMCN1 基准', type: 'bar', barMaxWidth: 12, data: bmVals, itemStyle: { color: isDark() ? '#64748b' : '#9aa5b1', borderRadius: [0, 3, 3, 0] } }
      ]
    }, true);
  }

  function renderOverlapMatrix() {
    var ch = getChart('chartOverlap');
    if (!ch) return;
    var ov = snap().overlap;
    var names = ov.managers.map(function (id) { return MGR_MAP[id] ? MGR_MAP[id].name : id; });
    var hdata = ov.cells.map(function (c) { return { value: [c.j, c.i, +(c.overlap * 100).toFixed(1)], common: c.common_count }; });

    ch.setOption({
      tooltip: { formatter: function (p) {
        var v = p.data.value;
        return '<b>' + names[v[1]] + ' × ' + names[v[0]] + '</b><br>股票权重重合度：<b>' + v[2] + '%</b><br>共同持有股票：<b>' + p.data.common + ' 只</b>';
      }},
      grid: { left: 70, right: 16, top: 14, bottom: 56 },
      xAxis: { type: 'category', data: names, axisLabel: { color: gridInk(), fontSize: 10.5, rotate: 28 }, splitArea: { show: true } },
      yAxis: { type: 'category', data: names, axisLabel: { color: gridInk(), fontSize: 10.5 }, splitArea: { show: true } },
      visualMap: { min: 0, max: 65, show: false, inRange: { color: isDark() ? ['#161b22', '#1d3b58', '#2b5f8a', '#c8322b'] : ['#f6f8fa', '#d4e4f2', '#5b8ec0', '#2b5f8a'] } },
      series: [{ type: 'heatmap', data: hdata, label: { show: true, fontSize: 10, formatter: function (p) { return p.data.value[0] === p.data.value[1] ? '—' : p.data.value[2] + '%'; }, color: isDark() ? '#e6edf3' : '#101418' } }]
    }, true);
  }

  function renderConsFilters() {
    var s = snap();
    var tag = document.getElementById('consDateTag');
    if (tag) tag.textContent = s.date;
    var inds = s.consolidated_industries.map(function (x) { return x.ind; });
    var sel = document.getElementById('consInd');
    var cur = sel.value;
    sel.innerHTML = '<option value="">全部GICS一级行业 (' + inds.length + ')</option>' + inds.map(function (i) { return '<option value="' + esc(i) + '">' + esc(i) + '</option>'; }).join('');
    sel.value = inds.indexOf(cur) >= 0 ? cur : '';
  }

  function getFilteredCons() {
    var q = (document.getElementById('consSearch').value || '').trim().toLowerCase();
    var ind = document.getElementById('consInd').value;
    var multi = document.getElementById('consMultiOnly').checked;
    return snap().consolidated_holdings.filter(function (h) {
      if (multi && h.holder_count < 2) return false;
      if (ind && h.ind !== ind) return false;
      if (q && h.code.toLowerCase().indexOf(q) < 0 && h.name.toLowerCase().indexOf(q) < 0 && h.ind.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function renderConsTable() {
    var rows = getFilteredCons();
    document.getElementById('consCount').textContent = '共 ' + rows.length + ' 只股票（展示前 80 大）';
    document.querySelector('#consTable tbody').innerHTML = rows.slice(0, 80).map(function (h) {
      var tags = h.holders.map(function (x) { return '<span class="tag" style="margin:1px 3px 1px 0">' + esc(x.name) + ' ' + fmtWanYi(x.mv_m) + '</span>'; }).join('');
      return '<tr>' +
        '<td class="l num">' + esc(h.code) + '</td><td class="l"><b>' + esc(h.name) + '</b></td>' +
        '<td class="l"><span class="tag">' + esc(h.ind) + '</span></td>' +
        '<td><b>' + fmtNum(h.mv_m != null ? h.mv_m / 100 : null, 2) + '</b></td><td>' + fmtPct(h.weight, 2) + '</td>' +
        '<td><span class="tag ' + (h.holder_count >= 4 ? 'buy' : (h.holder_count >= 2 ? 'p1' : '')) + '">' + h.holder_count + ' 家</span></td>' +
        '<td class="l" style="white-space:normal;min-width:220px">' + tags + '</td>' +
        '<td>' + fmtNum(h.price, 2) + '</td>' +
        '<td class="' + clsSign(h.fpnl_m) + '">' + fmtNum(h.fpnl_m != null ? h.fpnl_m * 100 : null, 0, true) + '</td>' +
        '<td class="' + clsSign(h.fpnl_pct) + '">' + fmtPct(h.fpnl_pct, 2, true) + '</td>' +
      '</tr>';
    }).join('');
  }

  // ==================== PAGE 4: TRADES ====================
  function initTrades() {
    var trDate = document.getElementById('trDate');
    var trCntByDate = {};
    (DATA.all_trades || []).forEach(function (t) {
      if (!t.is_mmf) trCntByDate[t.date] = (trCntByDate[t.date] || 0) + 1;
    });
    var firstDate = DATES.length ? DATES[0] : '';
    trDate.innerHTML = DATES.slice().reverse().map(function (d) {
      if (d === firstDate) return '<option value="' + d + '">' + d + ' (基准首日)</option>';
      var sn = DATA.snapshots[d];
      var ts = (sn && !sn._stub) ? sn.trade_summary : null;
      var cnt = (ts && ts.stock_trade_count != null) ? ts.stock_trade_count : (trCntByDate[d] || 0);
      return '<option value="' + d + '">' + d + ' (' + cnt + '笔)</option>';
    }).join('');
    trDate.value = state.trDate;
    trDate.addEventListener('change', function () { state.trDate = this.value; renderTrades(); });

    renderTradeMgrChips();

    var trWinEl = document.getElementById('trWindow');
    if (trWinEl) {
      trWinEl.value = String(state.trWindow);
      trWinEl.addEventListener('change', function () { state.trWindow = String(this.value); renderTrades(); });
    }
    document.getElementById('trAction').addEventListener('change', function () { state.trAction = this.value; renderTrades(); });
    document.getElementById('trSearch').addEventListener('input', function () { state.trSearch = this.value.trim().toLowerCase(); renderTrades(); });
    document.getElementById('trIncludeMmf').addEventListener('change', function () { state.trIncludeMmf = this.checked; renderTrades(); });
    document.getElementById('expTradeCsv').addEventListener('click', exportTradeCsv);

    bindTabs('trModeTabs', 'mode', function (v) {
      state.trMode = v;
      syncTradeModeUI();
      renderTrades();
    });
    syncTradeModeUI();
  }

  function syncTradeModeUI() {
    var isMgrMode = state.trMode === 'manager';
    document.getElementById('trRangeWrap').style.display = isMgrMode ? 'inline-flex' : 'none';
    document.getElementById('trDateWrap').style.display = isMgrMode ? 'none' : 'inline-flex';
    document.querySelectorAll('#trModeTabs button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-mode') === state.trMode);
    });
  }

  function isAllMgrsSelected() {
    return !state.trMgrs.length || state.trMgrs.length === MGRS.length;
  }
  function selectedMgrLabel() {
    if (isAllMgrsSelected()) return '全部 9 家管理人';
    return state.trMgrs.map(function (id) { return MGR_MAP[id] ? MGR_MAP[id].name : id; }).join(' + ');
  }
  function renderTradeMgrChips() {
    var box = document.getElementById('trMgrChips');
    if (!box) return;
    var allOn = isAllMgrsSelected();
    var p1Ids = MGRS.filter(function (m) { return m.portfolio_key === 'p1'; }).map(function (m) { return m.id; });
    var p2Ids = MGRS.filter(function (m) { return m.portfolio_key === 'p2'; }).map(function (m) { return m.id; });
    var isP1 = !allOn && state.trMgrs.length === p1Ids.length && p1Ids.every(function (id) { return state.trMgrs.indexOf(id) >= 0; });
    var isP2 = !allOn && state.trMgrs.length === p2Ids.length && p2Ids.every(function (id) { return state.trMgrs.indexOf(id) >= 0; });

    var html =
      '<button type="button" class="chip' + (allOn ? ' on' : '') + '" data-preset="all">全部 9 家</button>' +
      '<button type="button" class="chip' + (isP1 ? ' on' : '') + '" data-preset="p1">1号组合 (4)</button>' +
      '<button type="button" class="chip' + (isP2 ? ' on' : '') + '" data-preset="p2">2号组合 (5)</button>' +
      '<span style="width:1px;height:20px;background:var(--line);margin:4px 2px"></span>' +
      MGRS.map(function (m) {
        var on = !allOn && state.trMgrs.indexOf(m.id) >= 0;
        return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-mid="' + m.id + '">' +
          '<i style="background:' + m.color + '"></i>' + esc(m.name) +
          ' <span style="opacity:.68;font-size:10px">' + m.portfolio_name + '</span></button>';
      }).join('');
    box.innerHTML = html;

    box.querySelectorAll('button[data-preset]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var p = btn.getAttribute('data-preset');
        if (p === 'all') state.trMgrs = [];
        else if (p === 'p1') state.trMgrs = p1Ids.slice();
        else if (p === 'p2') state.trMgrs = p2Ids.slice();
        renderTradeMgrChips();
        renderTrades();
      });
    });

    box.querySelectorAll('button[data-mid]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-mid');
        if (isAllMgrsSelected()) {
          state.trMgrs = [id];
        } else {
          var idx = state.trMgrs.indexOf(id);
          if (idx >= 0) state.trMgrs.splice(idx, 1);
          else state.trMgrs.push(id);
          if (state.trMgrs.length === MGRS.length) state.trMgrs = [];
        }
        renderTradeMgrChips();
        renderTrades();
      });
    });
  }

  function getDayTradeBundle(dt) {
    var s = DATA.snapshots && DATA.snapshots[dt];
    if (s && !s._stub && s.trade_summary && s.trades) {
      return { trades: s.trades, summary: s.trade_summary };
    }
    if (!dt || (DATES && DATES.length && dt === DATES[0])) {
      return { trades: {}, summary: null };
    }
    var list = (DATA.all_trades || []).filter(function (t) { return t.date === dt; });
    var byMgr = {};
    var byCode = {};
    list.forEach(function (t) {
      if (!byMgr[t.manager_id]) byMgr[t.manager_id] = [];
      byMgr[t.manager_id].push(t);
      if (!t.is_mmf) {
        if (!byCode[t.code]) byCode[t.code] = { code: t.code, name: t.name, buys: [], sells: [] };
        var item = { manager_id: t.manager_id, manager_name: t.manager_name, action: t.action, amt_m: t.est_amt_m };
        if (t.side === 'buy') byCode[t.code].buys.push(item);
        else byCode[t.code].sells.push(item);
      }
    });
    var crossings = [], consensus = [];
    Object.keys(byCode).forEach(function (c) {
      var g = byCode[c];
      if (g.buys.length > 0 && g.sells.length > 0) {
        crossings.push({ code: g.code, name: g.name, buys: g.buys, sells: g.sells });
      } else if (g.buys.length >= 2) {
        consensus.push({ code: g.code, name: g.name, side: 'buy', actions: g.buys });
      } else if (g.sells.length >= 2) {
        consensus.push({ code: g.code, name: g.name, side: 'sell', actions: g.sells });
      }
    });
    return { trades: byMgr, summary: { crossings: crossings, consensus: consensus } };
  }

  function inTradeWindow(dtStr) {
    if (!dtStr) return false;
    var w = String(state.trWindow || '7');
    if (w === 'all' || w === '9999') return true;
    var latestStr = DATA.meta.latest_date || '';
    if (!latestStr) return true;
    if (w === 'mtd') {
      return dtStr.slice(0, 7) === latestStr.slice(0, 7);
    }
    if (w === 'prev_m') {
      var y = Number(latestStr.slice(0, 4)), m = Number(latestStr.slice(5, 7)) - 1;
      if (m <= 0) { m = 12; y -= 1; }
      var pym = y + '-' + (m < 10 ? '0' + m : m);
      return dtStr.slice(0, 7) === pym;
    }
    var days = Number(w);
    if (!isNaN(days) && days > 0) {
      var latestDt = new Date(latestStr + 'T00:00:00');
      var cutoff = new Date(latestDt.getTime() - days * 86400000);
      var td = new Date(dtStr + 'T00:00:00');
      return td >= cutoff && td <= latestDt;
    }
    return true;
  }

  function getFilteredTrades() {
    var baseList = [];
    if (state.trMode === 'manager') {
      baseList = (DATA.all_trades || []).filter(function (t) {
        if (!isAllMgrsSelected() && state.trMgrs.indexOf(t.manager_id) < 0) return false;
        return inTradeWindow(t.date);
      });
    } else {
      var dayB = getDayTradeBundle(state.trDate);
      if (dayB && dayB.trades) {
        var mids = isAllMgrsSelected() ? MGRS.map(function (m) { return m.id; }) : state.trMgrs;
        mids.forEach(function (mid) { (dayB.trades[mid] || []).forEach(function (t) { baseList.push(t); }); });
      }
    }

    return baseList.filter(function (t) {
      if (!state.trIncludeMmf && t.is_mmf) return false;
      if (state.trAction && t.action !== state.trAction) return false;
      if (state.trSearch) {
        var q = state.trSearch;
        if (t.code.toLowerCase().indexOf(q) < 0 && t.name.toLowerCase().indexOf(q) < 0 && t.ind.toLowerCase().indexOf(q) < 0 && t.manager_name.toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      if (a.date !== b.date) return b.date.localeCompare(a.date); // 时间倒序
      return b.abs_amt_m - a.abs_amt_m;
    });
  }

  function renderTrades() {
    var rows = getFilteredTrades();
    var totB = 0, totS = 0;
    var stockFreq = {};
    rows.forEach(function (r) {
      if (r.side === 'buy') totB += r.abs_amt_m; else totS += r.abs_amt_m;
      if (!r.is_mmf) {
        if (!stockFreq[r.code]) stockFreq[r.code] = { code: r.code, name: r.name, cnt: 0, net: 0, gross: 0 };
        stockFreq[r.code].cnt += 1;
        stockFreq[r.code].net += r.est_amt_m;
        stockFreq[r.code].gross += r.abs_amt_m;
      }
    });

    var insEl = document.getElementById('tradeInsights');
    var ch = getChart('chartTradeBar');

    if (state.trMode === 'manager') {
      var mgrLabel = selectedMgrLabel();
      var topStocks = Object.keys(stockFreq).map(function (k) { return stockFreq[k]; })
        .sort(function (a, b) { return b.gross - a.gross; }).slice(0, 5);
      var topHtml = topStocks.length
        ? topStocks.map(function (x) {
            return '<span class="tag" style="margin:3px 5px 0 0"><b>' + esc(x.name) + '</b> (' + x.cnt + '笔, 净 ' + fmtWanYi(x.net, true) + ')</span>';
          }).join('')
        : '<span style="color:var(--ink3)">暂无股票交易</span>';

      insEl.innerHTML =
        '<div class="note-box blue"><b>' + esc(mgrLabel) + ' · 区间交易汇总（按时间倒序）</b>' +
        '<div style="margin-top:4px">共 <b>' + rows.length + '</b> 笔交易 · 累计买入 <b class="up">' + fmtWanYi(totB) + '</b> / 累计卖出 <b class="down">' + fmtWanYi(totS) + '</b> · 净买入 <b class="' + clsSign(totB - totS) + '">' + fmtWanYi(totB - totS, true) + '</b></div></div>' +
        '<div class="note-box"><b>区间最活跃交易标的 Top 5（按双边成交额）</b><div style="margin-top:2px">' + topHtml + '</div></div>';

      document.getElementById('tradeChartTitle').textContent = mgrLabel + ' · 逐日买卖金额走势（万元）';
      if (ch) {
        var byDate = {};
        DATES.forEach(function (d) { byDate[d] = { b: 0, s: 0 }; });
        rows.forEach(function (r) {
          if (!byDate[r.date]) byDate[r.date] = { b: 0, s: 0 };
          if (r.side === 'buy') byDate[r.date].b += r.abs_amt_m; else byDate[r.date].s += r.abs_amt_m;
        });
        var ds = DATES.filter(function (d, idx) {
          if (idx === 0) return false;
          return inTradeWindow(d);
        });
        var useZoom = ds.length > 35;
        ch.setOption({
          tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true },
          legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
          grid: { left: 58, right: 20, top: 30, bottom: useZoom ? 54 : 28 },
          dataZoom: useZoom ? [{ type: 'slider', height: 18, bottom: 8, startValue: ds[Math.max(0, ds.length - 30)], endValue: ds[ds.length - 1] }] : [],
          xAxis: { type: 'category', data: ds, axisLabel: { color: gridInk(), fontSize: 11 } },
          yAxis: { type: 'value', name: '万元', nameTextStyle: { color: gridInk(), fontSize: 10 }, axisLabel: { color: gridInk(), fontSize: 11 }, splitLine: { lineStyle: { color: gridLine() } } },
          series: [
            { name: '买入额', type: 'bar', stack: 'tr', barMaxWidth: 12, itemStyle: { color: upHex() }, data: ds.map(function (d) { return +(byDate[d].b * 100).toFixed(1); }) },
            { name: '卖出额', type: 'bar', stack: 'tr', barMaxWidth: 12, itemStyle: { color: dnHex() }, data: ds.map(function (d) { return +(-byDate[d].s * 100).toFixed(1); }) },
            { name: '净买入', type: 'line', symbolSize: 7, lineStyle: { width: 2, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, data: ds.map(function (d) { return +((byDate[d].b - byDate[d].s) * 100).toFixed(1); }) }
          ]
        }, true);
      }
    } else {
      var dayB2 = getDayTradeBundle(state.trDate);
      var s = { trades: dayB2.trades };
      var ts = dayB2.summary;
      if (!ts) {
        insEl.innerHTML = '<div class="note-box blue" style="grid-column:1/-1"><b>提示：</b>' + state.trDate + ' 为当前归档首个基准日，无前一日持仓可比对。</div>';
      } else {
        var crossHtml = ts.crossings.length
          ? ts.crossings.map(function (c) {
              var bStr = c.buys.map(function (x) { return x.manager_name + ' ' + x.action + ' +' + fmtWanYi(Math.abs(x.amt_m)); }).join('、');
              var sStr = c.sells.map(function (x) { return x.manager_name + ' ' + x.action + ' -' + fmtWanYi(Math.abs(x.amt_m)); }).join('、');
              return '<div style="margin-top:4px"><b>' + esc(c.code) + ' ' + esc(c.name) + '</b>：买 [' + esc(bStr) + '] vs 卖 [' + esc(sStr) + ']</div>';
            }).join('')
          : '<div style="margin-top:4px;color:var(--ink3)">当日无跨管理人内部对倒交易。</div>';
        var consHtml = ts.consensus.length
          ? ts.consensus.map(function (c) {
              var aStr = c.actions.map(function (x) { return x.manager_name + ' ' + x.action + ' ' + fmtWanYi(x.amt_m, true); }).join('、');
              return '<div style="margin-top:4px"><b>' + esc(c.code) + ' ' + esc(c.name) + '</b>（' + (c.side === 'buy' ? '同向买入' : '同向卖出') + '）：' + esc(aStr) + '</div>';
            }).join('')
          : '<div style="margin-top:4px;color:var(--ink3)">当日无多管理人同向共识交易。</div>';
        insEl.innerHTML =
          '<div class="note-box red"><b>内部对倒 / 观点分歧预警（' + ts.crossings.length + ' 只）</b>' + crossHtml + '</div>' +
          '<div class="note-box blue"><b>多管理人同向共识交易（' + ts.consensus.length + ' 只）</b>' + consHtml + '</div>';
      }

      document.getElementById('tradeChartTitle').textContent = state.trDate + ' · 各管理人买卖金额对比（万元）';
      if (ch) {
        if (!ts) { ch.clear(); }
        else {
          var activeMgrs = isAllMgrsSelected() ? MGRS : MGRS.filter(function (m) { return state.trMgrs.indexOf(m.id) >= 0; });
          var buys = [], sells = [], nets = [];
          activeMgrs.forEach(function (m) {
            var trs = (s.trades[m.id] || []).filter(function (t) { return state.trIncludeMmf || !t.is_mmf; });
            var b = 0, sl = 0;
            trs.forEach(function (t) { if (t.side === 'buy') b += Math.abs(t.est_amt_m); else sl += Math.abs(t.est_amt_m); });
            buys.push(+(b * 100).toFixed(1)); sells.push(+(-sl * 100).toFixed(1)); nets.push(+((b - sl) * 100).toFixed(1));
          });
          ch.setOption({
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
            legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
            grid: { left: 52, right: 20, top: 30, bottom: 28 },
            xAxis: { type: 'category', data: activeMgrs.map(function (m) { return m.name; }), axisLabel: { color: gridInk(), fontSize: 11 } },
            yAxis: { type: 'value', name: '万元', nameTextStyle: { color: gridInk(), fontSize: 10 }, axisLabel: { color: gridInk(), fontSize: 11 }, splitLine: { lineStyle: { color: gridLine() } } },
            series: [
              { name: '买入额', type: 'bar', stack: 'tr', barMaxWidth: 18, itemStyle: { color: upHex() }, data: buys },
              { name: '卖出额', type: 'bar', stack: 'tr', barMaxWidth: 18, itemStyle: { color: dnHex() }, data: sells },
              { name: '净买入', type: 'line', symbolSize: 7, lineStyle: { width: 2, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, data: nets }
            ]
          }, true);
        }
      }
    }

    document.getElementById('tradeMeta').innerHTML = '共 <b>' + rows.length + '</b> 笔 · 买入 <b class="up">' + fmtWanYi(totB) + '</b> / 卖出 <b class="down">' + fmtWanYi(totS) + '</b>';

    var tb = document.querySelector('#tradeTable tbody');
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="13" style="text-align:center;color:var(--ink3);padding:24px">所选条件下无交易记录。</td></tr>';
      return;
    }
    tb.innerHTML = rows.map(function (r) {
      var badgeCls = r.action === '新建仓' ? 'newpos' : (r.action === '清仓' ? 'clearpos' : (r.side === 'buy' ? 'buy' : 'sell'));
      var gapTag = r.is_multi_day_gap ? ' <span class="tag warn" title="因中间日期缺失，此为 ' + r.prev_date + ' 至 ' + r.date + ' 的跨多日变动">跨多日</span>' : '';
      return '<tr>' +
        '<td class="l num"><b>' + esc(r.date) + '</b>' + gapTag + '</td>' +
        '<td class="l"><b>' + esc(r.manager_name) + '</b> <span class="tag" style="font-size:9.5px">' + esc(r.portfolio_name) + '</span></td>' +
        '<td class="l"><span class="tag ' + badgeCls + '">' + esc(r.action) + '</span></td>' +
        '<td class="l num">' + esc(r.code) + '</td><td class="l"><b>' + esc(r.name) + '</b></td>' +
        '<td class="' + clsSign(r.weight_chg) + '"><b>' + fmtPct(r.weight_chg, 2, true) + '</b></td>' +
        '<td class="l"><span class="tag">' + esc(r.ind) + '</span></td>' +
        '<td>' + fmtInt(r.qty_prev) + '</td><td>' + fmtInt(r.qty_curr) + '</td>' +
        '<td class="' + clsSign(r.qty_diff) + '"><b>' + fmtInt(r.qty_diff, true) + '</b></td>' +
        '<td>' + fmtNum(r.est_price, 2) + '</td>' +
        '<td class="' + clsSign(r.est_amt_m) + '"><b>' + fmtNum(r.est_amt_m != null ? r.est_amt_m * 100 : null, 0, true) + '</b></td>' +
        '<td class="' + clsSign(r.cost_diff_m) + '">' + fmtNum(r.cost_diff_m != null ? r.cost_diff_m * 100 : null, 0, true) + '</td>' +
      '</tr>';
    }).join('');
  }

  // ==================== PAGE 5: MANAGERS DEEP DIVE ====================
  function initManagers() {
    document.getElementById('mgrSearch').addEventListener('input', function () { state.mgrSearch = this.value.trim().toLowerCase(); renderDeepDive(); });
    document.getElementById('mgrShowMmf').addEventListener('change', function () { state.mgrShowMmf = this.checked; renderDeepDive(); });
    document.getElementById('expMgrCsv').addEventListener('click', exportMgrCsv);
  }

  function renderDeepDive() {
    var chips = document.getElementById('mgrChips');
    chips.innerHTML = MGRS.map(function (m) {
      var on = m.id === state.deepMgr ? ' on' : '';
      return '<button class="chip' + on + '" data-id="' + m.id + '"><i style="background:' + m.color + '"></i>' + esc(m.name) + ' <span style="opacity:.7;font-size:10.5px">' + m.portfolio_name + '</span></button>';
    }).join('');
    chips.querySelectorAll('.chip').forEach(function (btn) {
      btn.addEventListener('click', function () { state.deepMgr = btn.getAttribute('data-id'); renderDeepDive(); });
    });

    var trLink = document.getElementById('mgrTradesLink');
    if (trLink) trLink.href = './trades.html?mode=manager&mgr=' + state.deepMgr;

    var s = snap();
    var m = s.managers[state.deepMgr];
    var st = s.holding_stats[state.deepMgr];
    var hr = DATA.historical_risk[state.deepMgr] || {};

    if (!m || !st) {
      document.getElementById('mgrKpis').innerHTML = '<div class="k" style="grid-column:1/-1;text-align:center;color:var(--ink3)">该管理人在 ' + state.date + ' 未上传数据（请切换顶部截面日期至完整日，如 ' + DATA.meta.latest_full_date + '）。</div>';
      document.querySelector('#mgrHoldTable tbody').innerHTML = '';
      return;
    }

    document.getElementById('mgrKpis').innerHTML = [
      { l: '期末规模 / 股票仓位', v: fmtNum(m.aum_end, 2) + '亿 · ' + fmtPct(m.equity_pos, 1) },
      { l: '持股数 / 现金及货基', v: st.stock_count + ' 只 / ' + fmtWanYi(st.mmf_mv_m) },
      { l: 'CR5 / CR10 集中度', v: fmtPct(st.cr5, 1) + ' / ' + fmtPct(st.cr10, 1) },
      { l: '第一大重仓 / HHI', v: fmtPct(st.cr1, 2) + ' / ' + fmtNum(st.hhi, 0) },
      { l: '股票持仓浮盈亏', v: '<span class="' + clsSign(st.eq_fpnl_m) + '">' + fmtWanYi(st.eq_fpnl_m, true) + ' (' + fmtPct(st.eq_fpnl_pct, 2, true) + ')</span>' },
      { l: 'YTD IR / 日频 Sharpe', v: '<span class="' + clsSign(m.ir_ytd) + '">' + fmtNum(m.ir_ytd, 2) + '</span> / <span class="' + clsSign(hr.sharpe) + '">' + fmtNum(hr.sharpe, 2) + '</span>' },
      { l: 'Active Share / Beta', v: fmtPct(((s.relative && s.relative.managers && s.relative.managers[state.deepMgr]) || {}).active_share_aum, 1) + ' / ' + fmtNum(((DATA.relative_risk && DATA.relative_risk[state.deepMgr]) || {}).beta, 2) },
      { l: '区间相对 / 最大相对回撤', v: (function(){ var rrm=(DATA.relative_risk&&DATA.relative_risk[state.deepMgr])||{}; return '<span class="' + clsSign(rrm.cum_rel_geo) + '">' + fmtPct(rrm.cum_rel_geo, 2, true) + '</span> / <span class="down">' + fmtPct(rrm.max_rel_dd, 2) + '</span>'; })() }
    ].map(function (k) { return '<div class="k"><div class="l">' + k.l + '</div><div class="v">' + k.v + '</div></div>'; }).join('');

    // 单管理人行业图
    var chInd = getChart('chartMgrInd');
    if (chInd) {
      var inds = (st.industries || []).slice(0, 10).reverse();
      chInd.setOption({
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 76, right: 44, top: 8, bottom: 22 },
        xAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        yAxis: { type: 'category', data: inds.map(function (x) { return x.ind; }), axisLabel: { color: gridInk(), fontSize: 11 } },
        series: [{ type: 'bar', barWidth: 14, data: inds.map(function (x) { return +(x.weight * 100).toFixed(2); }), itemStyle: { color: m.color, borderRadius: [0, 4, 4, 0] }, label: { show: true, position: 'right', fontSize: 10, color: gridInk(), formatter: '{c}%' } }]
      }, true);
    }

    // 单管理人历史每日超额柱图（支持缩放滑动，避免 100+ 交易日固定柱宽重叠）
    var chHist = getChart('chartMgrHist');
    if (chHist) {
      var sm = DATA.series.managers[state.deepMgr];
      var hDates = sm.dates || [];
      var hVals = (sm.excess_day || []).map(function (v) {
        return v != null ? +(v * 100).toFixed(2) : null;
      });
      var startIdx = hDates.length > 45 ? hDates.length - 45 : 0;
      chHist.setOption({
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          formatter: function (ps) {
            var p = ps[0];
            var val = p && p.value != null ? p.value : null;
            return '<b>' + (p ? p.axisValue : '') + '</b><br>当日超额：<b>' + (val == null ? '—' : ((val > 0 ? '+' : '') + val.toFixed(2) + '%')) + '</b>';
          }
        },
        grid: { left: 48, right: 16, top: 14, bottom: 54 },
        xAxis: {
          type: 'category',
          data: hDates,
          axisLabel: {
            color: gridInk(),
            fontSize: 10,
            hideOverlap: true,
            formatter: function (d) { return d && d.length >= 10 ? d.slice(5) : d; }
          }
        },
        yAxis: {
          type: 'value',
          axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value}%' },
          splitLine: { lineStyle: { color: gridLine() } }
        },
        dataZoom: [
          { type: 'inside', startValue: startIdx, endValue: Math.max(0, hDates.length - 1) },
          {
            type: 'slider',
            height: 18,
            bottom: 8,
            startValue: startIdx,
            endValue: Math.max(0, hDates.length - 1),
            borderColor: gridLine(),
            handleSize: '85%',
            textStyle: { color: gridInk(), fontSize: 9.5 }
          }
        ],
        series: [{
          name: '当日超额',
          type: 'bar',
          barMaxWidth: 10,
          barCategoryGap: '28%',
          markLine: { silent: true, symbol: 'none', lineStyle: { color: gridInk(), opacity: 0.35, width: 1 }, data: [{ yAxis: 0 }] },
          data: hVals.map(function (pv) {
            if (pv == null) return null;
            return { value: pv, itemStyle: { color: pv >= 0 ? upHex() : dnHex(), borderRadius: pv >= 0 ? [2, 2, 0, 0] : [0, 0, 2, 2] } };
          })
        }]
      }, true);
    }

    var items = (s.holdings[state.deepMgr] || []).filter(function (it) {
      if (!state.mgrShowMmf && it.is_mmf) return false;
      if (state.mgrSearch) {
        var q = state.mgrSearch;
        if (it.code.toLowerCase().indexOf(q) < 0 && it.name.toLowerCase().indexOf(q) < 0 && it.ind.toLowerCase().indexOf(q) < 0) return false;
      }
      return true;
    });

    document.getElementById('mgrHoldCount').textContent = '共 ' + items.length + ' 条持仓';
    renderMgrRelative(s, state.deepMgr);
    document.querySelector('#mgrHoldTable tbody').innerHTML = items.map(function (it) {
      return '<tr>' +
        '<td class="l num">' + esc(it.code) + '</td><td class="l"><b>' + esc(it.name) + '</b></td>' +
        '<td class="l"><span class="tag">' + esc(it.ind) + '</span></td>' +
        '<td>' + fmtInt(it.qty) + '</td><td><b>' + fmtNum(it.mv / 1e4, 0) + '</b></td>' +
        '<td>' + fmtPct(it.weight, 2) + '</td><td>' + fmtNum(it.cost_px, 2) + '</td>' +
        '<td>' + fmtNum(it.price, 2) + '</td><td>' + fmtNum(it.impair / 1e4, 0) + '</td>' +
        '<td class="' + clsSign(it.fpnl) + '">' + fmtNum(it.fpnl / 1e4, 0, true) + '</td>' +
        '<td class="' + clsSign(it.fpnl_pct) + '">' + fmtPct(it.fpnl_pct, 2, true) + '</td>' +
      '</tr>';
    }).join('');
  }

  // ==================== CSV 导出 ====================
  function downloadCsv(filename, headers, rows) {
    var bom = '\uFEFF';
    var lines = [headers.join(',')].concat(rows.map(function (r) {
      return r.map(function (v) {
        var s = String(v == null ? '' : v);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }));
    var blob = new Blob([bom + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  }

  function exportConsCsv() {
    var rows = getFilteredCons();
    downloadCsv('mom_consolidated_holdings_' + state.date + '.csv',
      ['代码', '证券名称', 'GICS一级行业', '合并市值(亿)', '占总AUM%', '持有家数', '持有管理人', '收市价', '合并浮盈亏(万)', '浮盈亏率%'],
      rows.map(function (h) {
        return [h.code, h.name, h.ind, (h.mv_m / 100).toFixed(4), (h.weight * 100).toFixed(2), h.holder_count,
          h.holders.map(function (x) { return x.name + ':' + fmtWanYi(x.mv_m); }).join('; '),
          h.price, (h.fpnl_m * 100).toFixed(2), (h.fpnl_pct * 100).toFixed(2)];
      }));
  }

  function exportTradeCsv() {
    var rows = getFilteredTrades();
    var mTag = isAllMgrsSelected() ? 'all' : state.trMgrs.join('-');
    var wTag = (state.trWindow === '7' || state.trWindow === '30') ? ('last' + state.trWindow + 'd') : String(state.trWindow);
    var suffix = state.trMode === 'manager' ? (wTag + '_' + mTag) : (state.trDate + '_' + mTag);
    downloadCsv('mom_trades_' + suffix + '.csv',
      ['交易日期', '对比前日', '跨多日缺口', '管理人', '组合', '操作', '代码', '证券名称', '占AUM变动%', 'GICS一级行业', '前日股数', '当日股数', '变动股数', '估算成交价', '估算成交额(万)', '成本变动(万)'],
      rows.map(function (r) {
        return [r.date, r.prev_date, r.is_multi_day_gap ? '是' : '否', r.manager_name, r.portfolio_name, r.action, r.code, r.name, (r.weight_chg * 100).toFixed(3), r.ind,
          r.qty_prev, r.qty_curr, r.qty_diff, r.est_price, (r.est_amt_m * 100).toFixed(2), (r.cost_diff_m * 100).toFixed(2)];
      }));
  }

  function exportMgrCsv() {
    var m = MGR_MAP[state.deepMgr];
    var items = snap().holdings[state.deepMgr] || [];
    downloadCsv('mom_holdings_' + (m ? m.name : state.deepMgr) + '_' + state.date + '.csv',
      ['代码', '证券名称', 'GICS一级行业', '持仓数量', '市值(万)', '占AUM%', '成本单价', '收市价', '减值准备(万)', '浮动盈亏(万)', '浮动盈亏率%'],
      items.map(function (it) {
        return [it.code, it.name, it.ind, it.qty, (it.mv / 1e4).toFixed(2), (it.weight * 100).toFixed(2),
          it.cost_px, it.price, (it.impair / 1e4).toFixed(2), (it.fpnl / 1e4).toFixed(2), (it.fpnl_pct * 100).toFixed(2)];
      }));
  }


  // ==================== RELATIVE RETURN & HKCCMCN1 ANALYTICS ====================
  function renderRelNav() {
    var ch = getChart('chartRelNav');
    var rs = DATA.relative_series && DATA.relative_series.combined;
    if (!ch || !rs) return;
    var note = document.getElementById('relReconNote');
    var sub = document.getElementById('relNavSub');
    var dates = rs.dates || [];
    var mode = state.relNavMode || 'nav';

    if (mode === 'nav') {
      if (sub) sub.textContent = '对比合并组合真实累计收益 vs Bloomberg HKCCMCN1 Index（100% 股票）与 95% 政策基准';
      if (note) note.style.display = 'none';
      ch.setOption({
        tooltip: { trigger: 'axis', valueFormatter: function (v) { return v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%'; } },
        legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
        grid: { left: 52, right: 20, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: dates, axisLabel: { color: gridInk(), fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        series: [
          { name: '合并组合累计收益', type: 'line', smooth: true, symbolSize: 5, data: rs.cum_port.map(function (v) { return v == null ? null : +(v * 100).toFixed(2); }), lineStyle: { width: 2.5, color: upHex() }, itemStyle: { color: upHex() } },
          { name: 'HKCCMCN1 Index', type: 'line', smooth: true, symbolSize: 4, data: rs.cum_bm_bbg.map(function (v) { return v == null ? null : +(v * 100).toFixed(2); }), lineStyle: { width: 2, color: '#2b5f8a', type: 'solid' }, itemStyle: { color: '#2b5f8a' } },
          { name: '95% 政策基准', type: 'line', smooth: true, symbolSize: 0, data: rs.cum_bm_policy95.map(function (v) { return v == null ? null : +(v * 100).toFixed(2); }), lineStyle: { width: 1.5, color: '#94a3b8', type: 'dashed' } }
        ]
      }, true);
    } else if (mode === 'rel') {
      if (sub) sub.textContent = '几何累计相对收益 = (1+R_组合)/(1+R_HKCCMCN1) − 1；同步对比日报原始超额累加（注意 2026-12-14 日报缺基准）';
      if (note) {
        note.style.display = 'block';
        note.innerHTML = '<b>核对提示：</b>2026-12-14 日报 Excel 未填基准涨跌幅（隐含为 0.00%），而 Bloomberg <b>HKCCMCN1 Index</b> 当日实际 <b>+1.42%</b>（95% 政策基准 +1.35%）。左侧蓝/红实线已按真实 Bloomberg 基准校准。';
      }
      ch.setOption({
        tooltip: { trigger: 'axis', valueFormatter: function (v) { return v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%'; } },
        legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
        grid: { left: 52, right: 20, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: dates, axisLabel: { color: gridInk(), fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        series: [
          { name: '相对 HKCCMCN1（校准）', type: 'line', smooth: true, symbolSize: 5, areaStyle: { opacity: 0.12 }, data: rs.cum_rel_geo.map(function (v) { return v == null ? null : +(v * 100).toFixed(2); }), lineStyle: { width: 2.5, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#9aa3ad' }, data: [{ yAxis: 0 }] } },
          { name: '日报原始超额累加(含7/20前)', type: 'line', smooth: true, symbolSize: 4, data: rs.cum_ex_excel.map(function (v) { return v == null ? null : +(v * 100).toFixed(2); }), lineStyle: { width: 1.8, color: '#d97706', type: 'dashed' }, itemStyle: { color: '#d97706' } }
        ]
      }, true);
    } else {
      if (sub) sub.textContent = '逐日核对：日报隐含基准 vs 95% × HKCCMCN1 Index 差值（%），快速定位缺失或口径偏差日';
      if (note) {
        note.style.display = 'block';
        note.innerHTML = '<b>核对结果：</b>上游 Excel 日报在 2026-07-31 切换基准时误以 07-17 为基期（多计 07-20 单日 <b>+2.45%</b> 涨幅），且部分节假日存在 T+1 补录偏差。全站 2026-07-20 以来基准与相对收益均已统一校准至 <b>Bloomberg 官方 HKCCMCN1 Index（CNY，95% 日收益复利）</b>。';
      }
      ch.setOption({
        tooltip: { trigger: 'axis', valueFormatter: function (v) { return v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(3) + '%'; } },
        grid: { left: 56, right: 20, top: 20, bottom: 28 },
        xAxis: { type: 'category', data: dates, axisLabel: { color: gridInk(), fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        series: [{
          name: '日报基准 − 95%×BBG', type: 'bar', barMaxWidth: 24,
          data: rs.excel_bm_gap.map(function (v) {
            if (v == null) return null;
            var pct = +(v * 100).toFixed(3);
            return { value: pct, itemStyle: { color: Math.abs(pct) > 0.1 ? (isDark() ? '#f06055' : '#c8322b') : (isDark() ? '#64748b' : '#94a3b8'), borderRadius: 3 } };
          })
        }]
      }, true);
    }
  }

  function renderRelDD() {
    var ch = getChart('chartRelDD');
    var rs = DATA.relative_series && DATA.relative_series.combined;
    if (!ch || !rs) return;
    ch.setOption({
      tooltip: { trigger: 'axis', valueFormatter: function (v) { return v == null ? '—' : v.toFixed(2) + '%'; } },
      grid: { left: 54, right: 20, top: 18, bottom: 30 },
      xAxis: {
        type: 'category',
        data: rs.dates,
        axisLabel: { color: gridInk(), fontSize: 10.5, hideOverlap: true, formatter: function (d) { return d && d.length >= 10 ? d.slice(5) : d; } }
      },
      yAxis: { type: 'value', max: 0, axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
      series: [{
        name: '相对回撤', type: 'line', smooth: false, showSymbol: false, symbolSize: 4,
        data: rs.rel_dd.map(function (v) { return v == null ? null : +(v * 100).toFixed(2); }),
        lineStyle: { width: 2, color: dnHex() }, itemStyle: { color: dnHex() },
        areaStyle: { color: dnHex(), opacity: 0.16 }
      }]
    }, true);
  }

  function renderCapture() {
    var ch = getChart('chartCapture');
    if (!ch || !DATA.relative_risk) return;
    var items = MGRS.map(function (m) {
      var rr = DATA.relative_risk[m.id] || {};
      return {
        name: m.name,
        up: rr.upside_capture != null ? +(rr.upside_capture * 100).toFixed(1) : null,
        dn: rr.downside_capture != null ? +(rr.downside_capture * 100).toFixed(1) : null
      };
    });
    ch.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: function (v) { return v == null ? '—' : v.toFixed(1) + '%'; } },
      legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
      grid: { left: 48, right: 18, top: 34, bottom: 32 },
      xAxis: { type: 'category', data: items.map(function (x) { return x.name; }), axisLabel: { color: gridInk(), fontSize: 11, interval: 0 } },
      yAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
      series: [
        { name: '上行捕获', type: 'bar', barMaxWidth: 16, data: items.map(function (x) { return x.up; }), itemStyle: { color: upHex(), borderRadius: [3, 3, 0, 0] } },
        { name: '下行捕获', type: 'bar', barMaxWidth: 16, data: items.map(function (x) { return x.dn; }), itemStyle: { color: dnHex(), borderRadius: [3, 3, 0, 0] }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#9aa3ad' }, data: [{ yAxis: 100 }] } }
      ]
    }, true);
  }

  function getActiveRelObj() {
    var s = getHoldSnap();
    if (!s || !s.relative) return null;
    if (state.indMgr === 'all') return s.relative.combined;
    if (state.indMgr === 'p1' || state.indMgr === 'p2') {
      var mids = MGRS.filter(function (m) { return m.portfolio_key === state.indMgr; }).map(function (m) { return m.id; });
      var totAum = 0;
      mids.forEach(function (id) { if (s.managers && s.managers[id]) totAum += Number(s.managers[id].aum_end) || 0; });
      if (totAum <= 1e-9) return s.relative.combined;
      // Merge holdings weights across portfolio's managers
      var pMap = {}, eqSum = 0;
      mids.forEach(function (id) {
        var mObj = s.managers && s.managers[id];
        if (!mObj) return;
        var sh = (Number(mObj.aum_end) || 0) / totAum;
        ((s.holdings && s.holdings[id]) || []).forEach(function (h) {
          if (h.is_mmf || !h.code) return;
          var c = String(h.code).toUpperCase();
          var w = sh * (Number(h.weight) || 0);
          if (!pMap[c]) pMap[c] = { code: c, name: h.name || c, ind: h.ind || '其他', port_w: 0, holders: 0 };
          pMap[c].port_w += w;
          pMap[c].holders += 1;
          eqSum += w;
        });
      });
      var cwHit = getMapOnOrBefore(DATA.benchmark && DATA.benchmark.daily_weights_compact, s.date);
      var cw = (cwHit && cwHit.data) || {};
      var bmMetaMap = {};
      ((DATA.benchmark && DATA.benchmark.members) || []).forEach(function (m) { bmMetaMap[m.code] = m; });
      var allCodes = {};
      Object.keys(pMap).forEach(function (c) { allCodes[c] = 1; });
      Object.keys(cw).forEach(function (c) { allCodes[c] = 1; });
      var asAum = 0, asEq = 0, rows = [];
      Object.keys(allCodes).forEach(function (c) {
        var pm = pMap[c], arr = cw[c], mm = bmMetaMap[c];
        var pw = pm ? pm.port_w : 0;
        var pwEq = eqSum > 1e-8 ? (pw / eqSum) : 0;
        var bw = arr ? Number(arr[0]) : 0;
        asAum += Math.abs(pw - bw);
        asEq += Math.abs(pwEq - bw);
        rows.push({
          code: c,
          name: (pm && pm.name) || (mm && mm.name) || c,
          ind: (pm && pm.ind) || (mm && mm.ind) || '其他',
          in_bm: !!arr,
          port_w: pw,
          bm_w: bw,
          active_w: pw - bw,
          holder_count: pm ? pm.holders : 0
        });
      });
      // Also attach day Brinson from brinsonDaily if available
      var bdObj = null, bDt = s.date;
      if (holdRange.brinsonDaily && holdRange.brinsonDaily.by_date) {
        var bh = getMapOnOrBefore(holdRange.brinsonDaily.by_date, s.date);
        if (bh && bh.data && bh.data[state.indMgr]) { bdObj = bh.data[state.indMgr]; bDt = bh.date; }
      }
      return {
        active_share_aum: 0.5 * (asAum + Math.max(0, 1 - eqSum)),
        active_share_eq: asEq * 0.5,
        brinson_date: bDt,
        brinson_totals: bdObj ? { alloc: bdObj.a, select: bdObj.s, interact: bdObj.i, total: bdObj.t } : {},
        sector_active: bdObj ? bdObj.secs.map(function (x) { return { ind: x[0], alloc: x[1], select: x[2], interact: x[3], total: x[1] + x[2] + x[3] }; }) : [],
        top_ow: rows.filter(function (r) { return r.active_w > 0; }).sort(function (a, b) { return b.active_w - a.active_w; }).slice(0, 15),
        top_uw: rows.filter(function (r) { return r.active_w < 0; }).sort(function (a, b) { return a.active_w - b.active_w; }).slice(0, 15)
      };
    }
    return s.relative.managers && s.relative.managers[state.indMgr];
  }

  function renderSectorActive() {
    var ch = getChart('chartSectorActive');
    var rel = getActiveRelObj();
    var badge = document.getElementById('asBadge');
    var subEl = document.getElementById('saChartSub');
    if (badge) {
      badge.textContent = rel ? ('Active Share ' + fmtPct(rel.active_share_aum, 1) + ' (股票 ' + fmtPct(rel.active_share_eq, 1) + ')') : 'Active Share —';
    }
    if (!ch) return;

    var rangeStats = computeRangeSectorStats();
    var list = [], isRange = false;
    if (rangeStats && rangeStats.list.length) {
      isRange = rangeStats.days > 1;
      list = rangeStats.list.slice().sort(function (a, b) { return a.active_w - b.active_w; }).map(function (x) {
        return { ind: x.ind, port_w: x.weight, bm_w: x.bm_w, active_w: x.active_w, act_beg: x.act_beg, act_end: x.act_end };
      });
      if (subEl) {
        subEl.textContent = isRange
          ? ('区间 ' + rangeStats.d0 + ' ~ ' + rangeStats.d1 + '（' + rangeStats.days + '日日均）：正值代表超配基准，负值代表低配基准（AUM 总资产口径）')
          : ('截面 ' + rangeStats.d1 + '：正值代表超配基准，负值代表低配基准（AUM 总资产口径）');
      }
    } else if (rel) {
      list = (rel.sector_active || []).slice().sort(function (a, b) { return a.active_w - b.active_w; });
    } else {
      return;
    }

    ch.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: function (ps) {
        var it = list[ps[0].dataIndex];
        var chg = (isRange && it.act_beg != null)
          ? ('<br><span style="color:var(--ink3)">期初→期末偏离：' + fmtPct(it.act_beg, 2, true) + ' → ' + fmtPct(it.act_end, 2, true) + '</span>')
          : '';
        return '<b>' + it.ind + '</b><br>' + (isRange ? '日均组合权重' : '组合权重') + '：' + fmtPct(it.port_w, 2) + '<br>' + (isRange ? '日均基准权重' : '基准权重') + '：' + fmtPct(it.bm_w, 2) + '<br>' + (isRange ? '区间日均偏离' : '主动偏离') + '：<b>' + fmtPct(it.active_w, 2, true) + '</b>' + chg;
      }},
      grid: { left: 76, right: 64, top: 12, bottom: 24 },
      xAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 11, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
      yAxis: { type: 'category', data: list.map(function (x) { return x.ind; }), axisLabel: { color: gridInk(), fontSize: 11.5 } },
      series: [{
        type: 'bar', barMaxWidth: 16,
        data: list.map(function (x) {
          var v = +(x.active_w * 100).toFixed(2);
          return {
            value: v,
            itemStyle: { color: v >= 0 ? upHex() : dnHex(), borderRadius: 3 },
            label: { position: v >= 0 ? 'right' : 'left' }
          };
        }),
        label: { show: true, fontSize: 10.5, color: gridInk(), formatter: function (p) { return (p.value > 0 ? '+' : '') + p.value.toFixed(2) + '%'; } }
      }]
    }, true);
  }

  function renderBrinson() {
    var ch = getChart('chartBrinson');
    if (!ch) return;
    var key = state.indMgr === 'all' ? 'combined' : state.indMgr;
    var mode = state.brinsonMode || 'cum';
    var sub = document.getElementById('brinsonSub');
    var list = [], totTxt = '';
    if (mode === 'cum') {
      var d0 = holdRange.dates.length ? holdRange.dates[holdRange.sIdx] : '';
      var d1 = holdRange.dates.length ? holdRange.dates[holdRange.eIdx] : snap().date;
      if (holdRange.brinsonDaily && holdRange.brinsonDaily.by_date) {
        var bd = holdRange.brinsonDaily.by_date;
        var matchedDates = (holdRange.brinsonDaily.dates || []).filter(function (dt) { return (d0 && d1 && d0 < d1) ? (dt > d0 && dt <= d1) : ((!d0 || dt >= d0) && (!d1 || dt <= d1)); });
        if (matchedDates.length > 0) {
          var sMap = {}, aTot = 0, sTot = 0, iTot = 0, usedDays = 0;
          matchedDates.forEach(function (dt) {
            var obj = bd[dt] && bd[dt][key];
            if (!obj) return;
            usedDays += 1;
            aTot += obj.a || 0; sTot += obj.s || 0; iTot += obj.i || 0;
            (obj.secs || []).forEach(function (arr) {
              var ind = arr[0];
              if (!sMap[ind]) sMap[ind] = { ind: ind, alloc: 0, select: 0, interact: 0, total: 0 };
              sMap[ind].alloc += arr[1] || 0;
              sMap[ind].select += arr[2] || 0;
              sMap[ind].interact += arr[3] || 0;
              sMap[ind].total += (arr[1] || 0) + (arr[2] || 0) + (arr[3] || 0);
            });
          });
          list = Object.keys(sMap).map(function (k) { return sMap[k]; }).sort(function (a, b) { return a.total - b.total; });
          totTxt = '区间累计(' + matchedDates[0] + ' ~ ' + matchedDates[matchedDates.length - 1] + '，共' + usedDays + '个港股交易日)：配置 ' + (aTot * 10000).toFixed(1) + 'bp · 选股 ' + (sTot * 10000).toFixed(1) + 'bp · 交互 ' + (iTot * 10000).toFixed(1) + 'bp · 合计 ' + ((aTot + sTot + iTot) * 10000).toFixed(1) + 'bp';
        }
      }
      if (!list.length && DATA.brinson_cum && DATA.brinson_cum[key]) {
        var bc = DATA.brinson_cum[key];
        list = (bc.sectors || []).slice().sort(function (a, b) { return a.total - b.total; });
        totTxt = '区间累计(' + bc.days + '日，基准成分覆盖起始 2026-12-01)：配置 ' + (bc.alloc * 10000).toFixed(1) + 'bp · 选股 ' + (bc.select * 10000).toFixed(1) + 'bp · 交互 ' + (bc.interact * 10000).toFixed(1) + 'bp · 合计 ' + (bc.total * 10000).toFixed(1) + 'bp';
      }
    } else {
      var endDt = holdRange.dates.length ? holdRange.dates[holdRange.eIdx] : snap().date;
      var bh = (holdRange.brinsonDaily && holdRange.brinsonDaily.by_date) ? getMapOnOrBefore(holdRange.brinsonDaily.by_date, endDt) : null;
      var bdObj = (bh && bh.data && bh.data[key]) ? bh.data[key] : null;
      if (bdObj && bdObj.secs && bdObj.secs.length) {
        list = bdObj.secs.map(function (x) {
          return { ind: x[0], alloc: x[1] || 0, select: x[2] || 0, interact: x[3] || 0, total: (x[1] || 0) + (x[2] || 0) + (x[3] || 0) };
        }).sort(function (a, b) { return a.total - b.total; });
        var bDtLbl = (bh.date && bh.date !== endDt) ? (endDt + '（港股休市，沿用 ' + bh.date + '）当日') : (endDt + ' 当日');
        totTxt = bDtLbl + '：配置 ' + ((bdObj.a || 0) * 10000).toFixed(1) + 'bp · 选股 ' + ((bdObj.s || 0) * 10000).toFixed(1) + 'bp · 交互 ' + ((bdObj.i || 0) * 10000).toFixed(1) + 'bp · 合计 ' + ((bdObj.t || 0) * 10000).toFixed(1) + 'bp';
      } else {
        var rel = getActiveRelObj();
        if (!rel) return;
        var bt = rel.brinson_totals || {};
        list = (rel.sector_active || []).slice().sort(function (a, b) { return (a.total || 0) - (b.total || 0); });
        var bDtLbl2 = (rel.brinson_date && rel.brinson_date !== snap().date) ? (snap().date + '（港股休市，沿用 ' + rel.brinson_date + '）当日') : (snap().date + ' 当日');
        totTxt = bDtLbl2 + '：配置 ' + ((bt.alloc || 0) * 10000).toFixed(1) + 'bp · 选股 ' + ((bt.select || 0) * 10000).toFixed(1) + 'bp · 交互 ' + ((bt.interact || 0) * 10000).toFixed(1) + 'bp · 合计 ' + ((bt.total || 0) * 10000).toFixed(1) + 'bp';
      }
    }
    if (sub) sub.textContent = totTxt;
    ch.setOption({
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: function (v) { return (v > 0 ? '+' : '') + v.toFixed(1) + ' bp'; } },
      legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 } },
      grid: { left: 76, right: 20, top: 30, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value}bp' }, splitLine: { lineStyle: { color: gridLine() } } },
      yAxis: { type: 'category', data: list.map(function (x) { return x.ind; }), axisLabel: { color: gridInk(), fontSize: 11 } },
      series: [
        { name: '配置', type: 'bar', stack: 'bf', barMaxWidth: 16, data: list.map(function (x) { return +((x.alloc || 0) * 10000).toFixed(1); }), itemStyle: { color: '#2b5f8a' } },
        { name: '选股', type: 'bar', stack: 'bf', barMaxWidth: 16, data: list.map(function (x) { return +((x.select || 0) * 10000).toFixed(1); }), itemStyle: { color: '#1f8a5f' } },
        { name: '交互', type: 'bar', stack: 'bf', barMaxWidth: 16, data: list.map(function (x) { return +((x.interact || 0) * 10000).toFixed(1); }), itemStyle: { color: '#d97706' } }
      ]
    }, true);
  }

  function renderActiveStocks() {
    var rel = getActiveRelObj();
    document.querySelectorAll('.relDateTag').forEach(function (el) { el.textContent = snap().date; });
    var owTb = document.querySelector('#owTable tbody');
    var uwTb = document.querySelector('#uwTable tbody');
    if (!owTb || !uwTb) return;
    if (!rel) { owTb.innerHTML = ''; uwTb.innerHTML = ''; return; }
    function rowsHtml(arr) {
      return arr.map(function (r) {
        return '<tr>' +
          '<td class="l"><code>' + esc(r.code) + '</code>' + (r.in_bm ? '' : ' <span class="tag warn" style="font-size:9px;padding:1px 4px">非指</span>') + '</td>' +
          '<td class="l">' + esc(r.name) + '</td>' +
          '<td class="l">' + esc(r.ind) + '</td>' +
          '<td>' + fmtPct(r.port_w, 2) + '</td>' +
          '<td>' + fmtPct(r.bm_w, 2) + '</td>' +
          '<td class="' + clsSign(r.active_w) + '"><b>' + fmtPct(r.active_w, 2, true) + '</b></td>' +
          '<td>' + (r.holder_count || 0) + '</td>' +
        '</tr>';
      }).join('');
    }
    owTb.innerHTML = rowsHtml(rel.top_ow || []);
    uwTb.innerHTML = rowsHtml(rel.top_uw || []);
  }

  function renderBmFilters() {
    var sel = document.getElementById('bmInd');
    if (!sel || !DATA.benchmark || sel.options.length > 1) return;
    var inds = {};
    (DATA.benchmark.members || []).forEach(function (m) { inds[m.ind] = 1; });
    Object.keys(inds).sort().forEach(function (k) {
      var opt = document.createElement('option'); opt.value = k; opt.textContent = k; sel.appendChild(opt);
    });
  }

  function getBmRows() {
    if (!DATA.benchmark) return [];
    var s = snap();
    var dt = s.date;
    var cwHit = getMapOnOrBefore(DATA.benchmark.daily_weights_compact, dt);
    var cw = (cwHit && cwHit.data) || {};
    var portMap = {};
    if (state.indMgr === 'all') {
      (s.consolidated_holdings || []).forEach(function (h) { portMap[h.code] = h.weight || 0; });
    } else {
      ((s.holdings && s.holdings[state.indMgr]) || []).forEach(function (h) { if (!h.is_mmf) portMap[h.code] = h.weight || 0; });
    }
    var q = (document.getElementById('bmSearch') ? document.getElementById('bmSearch').value : '').trim().toLowerCase();
    var ind = document.getElementById('bmInd') ? document.getElementById('bmInd').value : '';
    var sortBy = document.getElementById('bmSort') ? document.getElementById('bmSort').value : 'w_desc';

    var rows = (DATA.benchmark.members || []).map(function (m) {
      var arr = cw[m.code] || [m.base_w, 0, 0, 0];
      var pw = portMap[m.code] || 0;
      return {
        code: m.code, name: m.name, ind: m.ind,
        base_w: m.base_w, w_eod: arr[0], chg_1d_bps: arr[1], chg_cum_bps: arr[2], ret_1d: arr[3] / 100.0,
        port_w: pw, active_w: pw - arr[0]
      };
    });
    if (q) rows = rows.filter(function (r) { return r.code.toLowerCase().indexOf(q) >= 0 || r.name.toLowerCase().indexOf(q) >= 0; });
    if (ind) rows = rows.filter(function (r) { return r.ind === ind; });

    if (sortBy === 'w_desc') rows.sort(function (a, b) { return b.w_eod - a.w_eod; });
    else if (sortBy === 'chg_cum_abs') rows.sort(function (a, b) { return Math.abs(b.chg_cum_bps) - Math.abs(a.chg_cum_bps); });
    else if (sortBy === 'chg_1d_abs') rows.sort(function (a, b) { return Math.abs(b.chg_1d_bps) - Math.abs(a.chg_1d_bps); });
    else if (sortBy === 'active_abs') rows.sort(function (a, b) { return Math.abs(b.active_w) - Math.abs(a.active_w); });
    return rows;
  }

  function renderBmWeights() {
    var tb = document.querySelector('#bmWeightTable tbody');
    if (!tb || !DATA.benchmark) return;
    var rows = getBmRows();
    var metaTag = document.getElementById('bmMetaTag');
    if (metaTag) metaTag.textContent = '基准日 ' + DATA.benchmark.meta.latest_rebalance_date + ' → 截面 ' + snap().date;
    var cnt = document.getElementById('bmCount');
    if (cnt) cnt.textContent = '显示 ' + Math.min(rows.length, 100) + ' / ' + rows.length + ' 只成分股';
    tb.innerHTML = rows.slice(0, 100).map(function (r) {
      return '<tr>' +
        '<td class="l"><code>' + esc(r.code) + '</code></td>' +
        '<td class="l">' + esc(r.name) + '</td>' +
        '<td class="l">' + esc(r.ind) + '</td>' +
        '<td>' + fmtPct(r.base_w, 3) + '</td>' +
        '<td><b>' + fmtPct(r.w_eod, 3) + '</b></td>' +
        '<td class="' + clsSign(r.chg_1d_bps) + '">' + (r.chg_1d_bps > 0 ? '+' : '') + r.chg_1d_bps.toFixed(2) + '</td>' +
        '<td class="' + clsSign(r.chg_cum_bps) + '">' + (r.chg_cum_bps > 0 ? '+' : '') + r.chg_cum_bps.toFixed(2) + '</td>' +
        '<td>' + (r.port_w > 0 ? fmtPct(r.port_w, 2) : '—') + '</td>' +
        '<td class="' + clsSign(r.active_w) + '">' + fmtPct(r.active_w, 2, true) + '</td>' +
        '<td class="' + clsSign(r.ret_1d) + '">' + fmtPct(r.ret_1d, 2, true) + '</td>' +
      '</tr>';
    }).join('');
  }

  function exportBmCsv() {
    var rows = getBmRows();
    downloadCsv('hkccmcn1_weights_' + snap().date + '.csv',
      ['代码', '名称', 'GICS行业', '初始权重(%)', '当日基准权重(%)', '当日变动(bps)', '累计漂移(bps)', '组合权重(%)', '主动偏离(%)', '当日涨跌(%)'],
      rows.map(function (r) {
        return [r.code, r.name, r.ind, (r.base_w * 100).toFixed(4), (r.w_eod * 100).toFixed(4), r.chg_1d_bps.toFixed(2), r.chg_cum_bps.toFixed(2), (r.port_w * 100).toFixed(4), (r.active_w * 100).toFixed(4), (r.ret_1d * 100).toFixed(2)];
      }));
  }

  function renderMgrRelative(s, mid) {
    var rel = s.relative && s.relative.managers && s.relative.managers[mid];
    var chInd = getChart('chartMgrActiveInd');
    if (chInd && rel) {
      var list = (rel.sector_active || []).slice().sort(function (a, b) { return a.active_w - b.active_w; });
      chInd.setOption({
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: function (v) { return (v > 0 ? '+' : '') + v.toFixed(2) + '%'; } },
        grid: { left: 76, right: 56, top: 10, bottom: 24 },
        xAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        yAxis: { type: 'category', data: list.map(function (x) { return x.ind; }), axisLabel: { color: gridInk(), fontSize: 10.5 } },
        series: [{
          type: 'bar', barMaxWidth: 14,
          data: list.map(function (x) {
            var v = +(x.active_w * 100).toFixed(2);
            return {
              value: v,
              itemStyle: { color: v >= 0 ? upHex() : dnHex(), borderRadius: v >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3] },
              label: { show: true, position: v >= 0 ? 'right' : 'left', distance: 5, fontSize: 10, color: gridInk(), formatter: (v > 0 ? '+' : '') + v.toFixed(1) + '%' }
            };
          })
        }]
      }, true);
    }

    var chCum = getChart('chartMgrRelCum');
    var ms = DATA.relative_series && DATA.relative_series.managers && DATA.relative_series.managers[mid];
    if (chCum && ms) {
      chCum.setOption({
        tooltip: { trigger: 'axis', valueFormatter: function (v) { return v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(2) + '%'; } },
        grid: { left: 48, right: 16, top: 16, bottom: 26 },
        xAxis: { type: 'category', data: ms.dates, axisLabel: { color: gridInk(), fontSize: 10 } },
        yAxis: { type: 'value', axisLabel: { color: gridInk(), fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridLine() } } },
        series: [{
          name: '累计相对收益', type: 'line', smooth: true, symbolSize: 4, areaStyle: { opacity: 0.12 },
          data: ms.cum_rel_geo.map(function (v) { return v == null ? null : +(v * 100).toFixed(2); }),
          lineStyle: { width: 2.2, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#9aa3ad' }, data: [{ yAxis: 0 }] }
        }]
      }, true);
    }

    var owTb = document.querySelector('#mgrOwTable tbody');
    var uwTb = document.querySelector('#mgrUwTable tbody');
    if (owTb && uwTb && rel) {
      function miniRows(arr) {
        return arr.slice(0, 8).map(function (r) {
          return '<tr><td class="l"><code>' + esc(r.code) + '</code></td><td class="l">' + esc(r.name) + '</td><td>' + fmtPct(r.port_w, 2) + '</td><td>' + fmtPct(r.bm_w, 2) + '</td><td class="' + clsSign(r.active_w) + '"><b>' + fmtPct(r.active_w, 2, true) + '</b></td></tr>';
        }).join('');
      }
      owTb.innerHTML = miniRows(rel.top_ow || []);
      uwTb.innerHTML = miniRows(rel.top_uw || []);
    }
  }


  // ==================== NEW FEATURE 1: 区间交易记录与仓位变化 (overview) ====================
  var rtState = { dates: [], sIdx: 0, eIdx: 0, sort: 'w_abs', mode: 'buy_25', inited: false, bbgPx: null, seq: 0 };

  function fmtQtyWan(q) {
    var a = Math.abs(q);
    var sign = q > 0 ? '+' : (q < 0 ? '-' : '');
    if (a >= 10000) return sign + (a / 10000).toFixed(1) + '万';
    return sign + Math.round(a).toLocaleString();
  }

  function updateRtSliderUI() {
    var rS = document.getElementById('rtRangeStart');
    var rE = document.getElementById('rtRangeEnd');
    var fill = document.getElementById('rtRangeFill');
    var selS = document.getElementById('rtStartSel');
    var selE = document.getElementById('rtEndSel');
    if (!rS || !rE || !rtState.dates.length) return;
    rS.value = rtState.sIdx;
    rE.value = rtState.eIdx;
    if (selS) selS.value = rtState.dates[rtState.sIdx];
    if (selE) selE.value = rtState.dates[rtState.eIdx];
    var max = Math.max(1, rtState.dates.length - 1);
    var p1 = (rtState.sIdx / max) * 100;
    var p2 = (rtState.eIdx / max) * 100;
    if (fill) { fill.style.left = p1 + '%'; fill.style.width = Math.max(0.5, p2 - p1) + '%'; }
  }

  function applyRtQuick(q) {
    var ds = rtState.dates;
    if (!ds.length) return;
    var rng = resolveQuickDateRange(ds, q);
    rtState.sIdx = rng.s;
    rtState.eIdx = rng.e;
    updateRtSliderUI();
    renderRangeTrades();
  }

  function initRangeTrades() {
    if (rtState.inited) return;
    var panel = document.getElementById('rangeTradesPanel');
    if (!panel) return;
    var allDates = Object.keys(DATA.snapshots || {}).sort();
    rtState.dates = allDates.filter(function (d) { return d >= '2026-07-20'; });
    if (rtState.dates.length < 2) rtState.dates = allDates;
    if (rtState.dates.length < 2) return;

    var max = rtState.dates.length - 1;
    rtState.eIdx = max;
    rtState.sIdx = Math.max(0, max - 20);

    var rS = document.getElementById('rtRangeStart');
    var rE = document.getElementById('rtRangeEnd');
    rS.max = max; rE.max = max;
    document.getElementById('rtSliderMin').textContent = rtState.dates[0];
    document.getElementById('rtSliderMax').textContent = rtState.dates[max];

    var selS = document.getElementById('rtStartSel');
    var selE = document.getElementById('rtEndSel');
    var opts = rtState.dates.map(function (d) { return '<option value="' + d + '">' + d + '</option>'; }).join('');
    selS.innerHTML = opts; selE.innerHTML = opts;

    rS.addEventListener('input', function () {
      var v = Number(rS.value);
      if (v >= rtState.eIdx) v = Math.max(0, rtState.eIdx - 1);
      rtState.sIdx = v;
      updateRtSliderUI();
    });
    rE.addEventListener('input', function () {
      var v = Number(rE.value);
      if (v <= rtState.sIdx) v = Math.min(max, rtState.sIdx + 1);
      rtState.eIdx = v;
      updateRtSliderUI();
    });
    rS.addEventListener('change', function () { clearQuickActive(); renderRangeTrades(); });
    rE.addEventListener('change', function () { clearQuickActive(); renderRangeTrades(); });
    selS.addEventListener('change', function () {
      var i = rtState.dates.indexOf(selS.value);
      if (i >= 0) { rtState.sIdx = Math.min(i, rtState.eIdx - 1); updateRtSliderUI(); clearQuickActive(); renderRangeTrades(); }
    });
    selE.addEventListener('change', function () {
      var i = rtState.dates.indexOf(selE.value);
      if (i >= 0) { rtState.eIdx = Math.max(i, rtState.sIdx + 1); updateRtSliderUI(); clearQuickActive(); renderRangeTrades(); }
    });

    function clearQuickActive() {
      var qt = document.getElementById('rtQuickTabs');
      if (qt) qt.querySelectorAll('button').forEach(function (b) { b.classList.remove('on'); });
    }
    bindTabs('rtQuickTabs', 'q', function (v) { applyRtQuick(v); });
    bindTabs('rtSortTabs', 's', function (v) { rtState.sort = v; renderRangeTrades(); });
    bindTabs('rtTopTabs', 'n', function (v) { rtState.mode = v || 'buy_25'; renderRangeTrades(); });

    fetch('./data/bm_bbg_hkccmcn1.json?t=' + Date.now())
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (obj) { if (obj && obj.px_by_date) { rtState.bbgPx = obj.px_by_date; renderRangeTrades(); } })
      .catch(function () {});

    rtState.inited = true;
    updateRtSliderUI();
  }

  function renderRangeTrades() {
    var tb = document.querySelector('#rtTable tbody');
    if (!tb || !rtState.dates.length) return;
    var d0 = rtState.dates[rtState.sIdx];
    var d1 = rtState.dates[rtState.eIdx];
    var mySeq = ++rtState.seq;

    var ensure = window.MOM_ENSURE_SNAP || function () { return Promise.resolve(); };
    Promise.all([ensure(d0), ensure(d1)]).then(function () {
      if (mySeq !== rtState.seq) return;
      var s0 = DATA.snapshots[d0];
      var s1 = DATA.snapshots[d1];
      if (!s0 || !s1 || s0._stub || s1._stub) {
        tb.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--ink3)">正在加载截面快照…</td></tr>';
        return;
      }

      // Compute HKCCMCN1 badge
      var bmBadge = document.getElementById('rtBmBadge');
      if (bmBadge) {
        var retTxt = '—';
        if (rtState.bbgPx) {
          var ks = Object.keys(rtState.bbgPx).sort();
          var getPx = function (dt) {
            if (rtState.bbgPx[dt]) return Number(rtState.bbgPx[dt]);
            var p = null;
            for (var i = 0; i < ks.length; i++) { if (ks[i] <= dt) p = Number(rtState.bbgPx[ks[i]]); else break; }
            return p;
          };
          var p0 = getPx(d0), p1 = getPx(d1);
          if (p0 && p1 && p0 > 0) {
            var r = (p1 / p0 - 1) * 100;
            retTxt = '<b class="' + clsSign(r) + '">' + (r > 0 ? '+' : '') + r.toFixed(2) + '%</b> (' + p0.toFixed(1) + ' → ' + p1.toFixed(1) + ')';
          }
        } else if (DATA.relative_series && DATA.relative_series.combined) {
          var rs = DATA.relative_series.combined;
          var i0 = rs.dates.indexOf(d0), i1 = rs.dates.indexOf(d1);
          if (i0 >= 0 && i1 >= 0 && rs.cum_bm_bbg[i0] != null && rs.cum_bm_bbg[i1] != null) {
            var r2 = ((1 + rs.cum_bm_bbg[i1]) / (1 + rs.cum_bm_bbg[i0]) - 1) * 100;
            retTxt = '<b class="' + clsSign(r2) + '">' + (r2 > 0 ? '+' : '') + r2.toFixed(2) + '%</b>';
          }
        }
        bmBadge.innerHTML = 'HKCCMCN1: ' + retTxt;
      }

      // Aggregate stock holdings by code across all 9 managers for s0 and s1
      function aggSnap(sn) {
        var aumTot = (sn.combined && sn.combined.aum_end) || 0;
        var map = {};
        if (!sn.holdings || !sn.managers) return { aumTot: aumTot, map: map };
        if (aumTot <= 0) {
          Object.keys(sn.managers).forEach(function (mid) { aumTot += Number(sn.managers[mid].aum_end) || 0; });
        }
        Object.keys(sn.holdings).forEach(function (mid) {
          var mObj = sn.managers[mid];
          if (!mObj) return;
          var mShare = aumTot > 0 ? ((Number(mObj.aum_end) || 0) / aumTot) : 0;
          (sn.holdings[mid] || []).forEach(function (h) {
            if (h.is_mmf || !h.code) return;
            var c = String(h.code).toUpperCase();
            if (!map[c]) map[c] = { code: c, name: h.name || c, qty: 0, w: 0, px: 0, mv: 0, byMgr: {} };
            var qty = Number(h.qty) || 0;
            var w = Number(h.weight) || 0;
            var px = Number(h.price) || 0;
            var mv = Number(h.mv) || 0;
            map[c].qty += qty;
            map[c].w += mShare * w;
            map[c].mv += mv;
            if (px > 0) map[c].px = px;
            if (!map[c].byMgr[mid]) map[c].byMgr[mid] = { qty: 0, w: 0 };
            map[c].byMgr[mid].qty += qty;
            map[c].byMgr[mid].w += w;
          });
        });
        return { aumTot: aumTot, map: map };
      }

      var a0 = aggSnap(s0), a1 = aggSnap(s1);
      var allCodes = {};
      Object.keys(a0.map).forEach(function (k) { allCodes[k] = 1; });
      Object.keys(a1.map).forEach(function (k) { allCodes[k] = 1; });

      var rows = [];
      var buyCnt = 0, sellCnt = 0;
      Object.keys(allCodes).forEach(function (c) {
        var o0 = a0.map[c] || { qty: 0, w: 0, px: 0, byMgr: {} };
        var o1 = a1.map[c] || { qty: 0, w: 0, px: 0, byMgr: {} };
        var dQty = o1.qty - o0.qty;
        var dW = o1.w - o0.w;
        if (Math.abs(dW) < 0.0001 && Math.abs(dQty) < 1) return;
        if (dW > 0 || (Math.abs(dW) < 0.0001 && dQty > 0)) buyCnt++;
        else sellCnt++;

        var op = o0.qty <= 0 ? '买入' : (o1.qty <= 0 ? '清仓' : (dQty >= 0 ? '增持' : '减持'));
        var isBuy = (op === '买入' || op === '增持');
        var pxRet = (o0.px > 0 && o1.px > 0) ? (o1.px / o0.px - 1) : null;

        var mSet = {};
        Object.keys(o0.byMgr).forEach(function (m) { mSet[m] = 1; });
        Object.keys(o1.byMgr).forEach(function (m) { mSet[m] = 1; });
        var mList = Object.keys(mSet).map(function (mid) {
          var b0 = o0.byMgr[mid] || { qty: 0, w: 0 };
          var b1 = o1.byMgr[mid] || { qty: 0, w: 0 };
          var dq = b1.qty - b0.qty;
          var dw = b1.w - b0.w;
          if (Math.abs(dq) < 1 && Math.abs(dw) < 0.0002) return null;
          var mName = (MGR_MAP[mid] && MGR_MAP[mid].name) ? MGR_MAP[mid].name.replace('平安资管', '平安') : mid;
          return { name: mName, dq: dq, dw: dw };
        }).filter(Boolean).sort(function (x, y) { return Math.abs(y.dw) - Math.abs(x.dw); });

        rows.push({
          code: c, name: (o1.name || o0.name || c), op: op, isBuy: isBuy,
          dQty: dQty, w0: o0.w, w1: o1.w, dW: dW, pxRet: pxRet, mgrs: mList
        });
      });

      if (rtState.sort === 'qty_abs') rows.sort(function (a, b) { return Math.abs(b.dQty) - Math.abs(a.dQty); });
      else rows.sort(function (a, b) { return Math.abs(b.dW) - Math.abs(a.dW); });

      var sumEl = document.getElementById('rtSummaryTxt');
      if (sumEl) {
        sumEl.innerHTML = '区间 ' + d0 + ' → ' + d1 + ' · 共 <b>' + rows.length + '</b> 条（<span class="up">买/增 ' + buyCnt + '</span> / <span class="down">卖/减 ' + sellCnt + '</span>）· 规模 ' + a0.aumTot.toFixed(2) + '亿 → ' + a1.aumTot.toFixed(2) + '亿';
      }

      var parts = String(rtState.mode || 'buy_25').split('_');
      var isBuyMode = (parts[0] !== 'sell');
      var limitN = Number(parts[1]) || 25;
      var filtered = rows.filter(function (r) { return isBuyMode ? r.isBuy : !r.isBuy; });
      var show = filtered.slice(0, limitN);
      tb.innerHTML = show.map(function (r, idx) {
        var mgrHtml = r.mgrs.slice(0, 6).map(function (m) {
          var cls = 'color:' + (m.dq >= 0 ? upHex() : dnHex());
          return '<span style="' + cls + '">' + esc(m.name) + '(' + fmtQtyWan(m.dq) + ', ' + (m.dw > 0 ? '+' : '') + (m.dw * 100).toFixed(2) + '%)</span>';
        }).join(' ');
        if (r.mgrs.length > 6) mgrHtml += ' <span style="color:var(--ink3)">等' + r.mgrs.length + '家</span>';
        return '<tr>' +
          '<td>' + (idx + 1) + '</td>' +
          '<td><span class="rt-op ' + (r.isBuy ? 'buy' : 'sell') + '">' + r.op + '</span></td>' +
          '<td class="l"><code>' + esc(r.code) + '</code></td>' +
          '<td class="l"><b>' + esc(r.name) + '</b></td>' +
          '<td class="' + (r.dQty >= 0 ? 'up' : 'down') + '">' + fmtQtyWan(r.dQty) + '</td>' +
          '<td>' + (r.w0 * 100).toFixed(2) + '% → ' + (r.w1 * 100).toFixed(2) + '%</td>' +
          '<td class="' + (r.dW >= 0 ? 'up' : 'down') + '"><b>' + (r.dW > 0 ? '+' : '') + (r.dW * 100).toFixed(2) + '%</b></td>' +
          '<td class="' + (r.pxRet != null ? clsSign(r.pxRet) : '') + '">' + (r.pxRet != null ? fmtPct(r.pxRet, 2, true) : '—') + '</td>' +
          '<td class="l rt-mgr-cell">' + mgrHtml + '</td>' +
        '</tr>';
      }).join('') || '<tr><td colspan="9" style="text-align:center;color:var(--ink3)">该区间无显著持仓变化</td></tr>';
    });
  }

  // ==================== NEW FEATURE 2: 风格因子归因 (holdings, 联动时间滑块 + 管理人) ====================
  var sfState = { data: null, account: 'combined', inited: false };

  function initStyleFactor() {
    if (sfState.inited) return;
    var panel = document.getElementById('styleFactorPanel');
    if (!panel) return;
    sfState.inited = true;

    var tabs = document.getElementById('sfAccountTabs');
    if (tabs) {
      var list = [{ id: 'combined', name: '全部合并' }].concat(MGRS.map(function (m) { return { id: m.id, name: m.name }; }));
      tabs.innerHTML = list.map(function (it) {
        return '<button type="button" data-acc="' + it.id + '"' + (it.id === sfState.account ? ' class="on"' : '') + '>' + esc(it.name) + '</button>';
      }).join('');
      bindTabs('sfAccountTabs', 'acc', function (v) {
        syncMgrSelection(v === 'combined' ? 'all' : v);
      });
    }

    fetch('./data/style_factors.json?t=' + Date.now())
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { sfState.data = d; renderStyleFactor(); })
      .catch(function () {});
  }

  function renderStyleFactor() {
    var ch = getChart('chartStyleFactor');
    var sub = document.getElementById('sfSummarySub');
    var drvHost = document.getElementById('sfDrivers');
    var d = sfState.data;
    if (!ch || !d || !d.z_scores || !d.daily_factor_rets) return;

    var s = getHoldSnap();
    if (!s) return;
    var d0 = holdRange.dates.length ? holdRange.dates[holdRange.sIdx] : '2026-12-01';
    var d1 = holdRange.dates.length ? holdRange.dates[holdRange.eIdx] : s.date;

    // 1. Compound daily WLS factor returns over (d0, d1]
    var fMeta = d.factors || [];
    var nF = fMeta.length;
    var fProd = [];
    for (var fi = 0; fi < nF; fi++) fProd.push(1.0);
    var dKeys = Object.keys(d.daily_factor_rets).sort();
    var usedDays = 0;
    dKeys.forEach(function (dt) {
      if (dt > d0 && dt <= d1) {
        var arr = d.daily_factor_rets[dt];
        if (arr && arr.length === nF) {
          usedDays += 1;
          for (var j = 0; j < nF; j++) fProd[j] *= (1.0 + (arr[j] || 0));
        }
      }
    });
    var fRets = fProd.map(function (p) { return p - 1.0; });

    // 2. Compute equity-normalized portfolio weights on endDate snapshot for selected manager/combined
    var pw = {};
    var eqSum = 0;
    if (sfState.account === 'combined') {
      (s.consolidated_holdings || []).forEach(function (h) {
        if (!h.code) return;
        var c = String(h.code).toUpperCase();
        var w = Number(h.weight) || 0;
        if (w > 0) { pw[c] = (pw[c] || 0) + w; eqSum += w; }
      });
    } else if (sfState.account === 'p1' || sfState.account === 'p2') {
      var pMids = MGRS.filter(function (m) { return m.portfolio_key === sfState.account; }).map(function (m) { return m.id; });
      var pTotAum = 0;
      pMids.forEach(function (id) { if (s.managers && s.managers[id]) pTotAum += Number(s.managers[id].aum_end) || 0; });
      pMids.forEach(function (id) {
        var mObj = s.managers && s.managers[id];
        if (!mObj || pTotAum <= 1e-9) return;
        var sh = (Number(mObj.aum_end) || 0) / pTotAum;
        ((s.holdings && s.holdings[id]) || []).forEach(function (h) {
          if (h.is_mmf || !h.code) return;
          var c = String(h.code).toUpperCase();
          var w = sh * (Number(h.weight) || 0);
          if (w > 0) { pw[c] = (pw[c] || 0) + w; eqSum += w; }
        });
      });
    } else {
      ((s.holdings && s.holdings[sfState.account]) || []).forEach(function (h) {
        if (h.is_mmf || !h.code) return;
        var c = String(h.code).toUpperCase();
        var w = Number(h.weight) || 0;
        if (w > 0) { pw[c] = (pw[c] || 0) + w; eqSum += w; }
      });
    }
    if (eqSum > 1e-8) {
      Object.keys(pw).forEach(function (c) { pw[c] = pw[c] / eqSum; });
    }

    var bmW = d.bm_w || {};
    var zMap = d.z_scores || {};
    var names = d.names || {};
    var uSet = {};
    Object.keys(pw).forEach(function (c) { if (zMap[c]) uSet[c] = 1; });
    Object.keys(bmW).forEach(function (c) { if (zMap[c]) uSet[c] = 1; });
    var uCodes = Object.keys(uSet);

    var factors = [];
    var totPP = 0;
    for (var k = 0; k < nF; k++) {
      var expP = 0, expB = 0;
      var drivers = [];
      for (var ui = 0; ui < uCodes.length; ui++) {
        var code = uCodes[ui];
        var wp = pw[code] || 0;
        var wb = bmW[code] || 0;
        var zc = zMap[code][k] || 0;
        expP += wp * zc;
        expB += wb * zc;
        var imp = (wp - wb) * zc;
        if (Math.abs(imp) > 0.0001) {
          drivers.push({ code: code, name: names[code] || code, port_w: wp, bm_w: wb, z: zc, impact: imp });
        }
      }
      drivers.sort(function (a, b) { return Math.abs(b.impact) - Math.abs(a.impact); });
      var activeExp = expP - expB;
      var contribPP = activeExp * fRets[k] * 100.0;
      totPP += contribPP;
      factors.push({
        key: fMeta[k].key,
        name: fMeta[k].name,
        cov_pct: fMeta[k].cov_pct,
        exposure: +activeExp.toFixed(3),
        port_z: +expP.toFixed(3),
        bm_z: +expB.toFixed(3),
        factor_ret_pct: +(fRets[k] * 100.0).toFixed(2),
        contrib_pp: +contribPP.toFixed(3),
        drivers: drivers.slice(0, 3)
      });
    }
    factors.sort(function (a, b) { return b.contrib_pp - a.contrib_pp; });

    var accName = sfState.account === 'combined' ? '全部合并' : (sfState.account === 'p1' ? '1号产品' : (sfState.account === 'p2' ? '2号产品' : ((MGR_MAP[sfState.account] && MGR_MAP[sfState.account].name) || sfState.account)));
    if (sub) {
      sub.innerHTML = '<b>' + esc(accName) + '</b> · 区间 ' + d0 + ' ~ ' + d1 + '（' + usedDays + '个港股交易日）· 基准权重覆盖 <b>' + (d.bm_cov_pct || 100).toFixed(1) + '%</b> · 因子超额合计 <b class="' + clsSign(totPP) + '">' + (totPP > 0 ? '+' : '') + totPP.toFixed(2) + 'pp</b>';
    }

    ch.setOption({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (ps) {
          var idx = ps[0].dataIndex;
          var fx = factors[idx];
          return '<b>' + esc(fx.name) + '</b><br>' +
            '超额贡献：<b>' + (fx.contrib_pp > 0 ? '+' : '') + fx.contrib_pp.toFixed(3) + 'pp</b><br>' +
            '超配程度：<b>' + (fx.exposure > 0 ? '+' : '') + fx.exposure.toFixed(3) + '</b>（组合 ' + fx.port_z.toFixed(2) + ' vs 基准 ' + fx.bm_z.toFixed(2) + '）<br>' +
            '区间因子收益：<b>' + (fx.factor_ret_pct > 0 ? '+' : '') + fx.factor_ret_pct.toFixed(2) + '%</b>' +
            (fx.cov_pct != null ? ('<br>BBG 权重覆盖率：<b>' + fx.cov_pct.toFixed(1) + '%</b>') : '');
        }
      },
      legend: { top: 0, textStyle: { color: gridInk(), fontSize: 11 }, data: ['超额贡献 (pp)', '超配/低配 (z)'] },
      grid: { left: 52, right: 52, top: 34, bottom: 28 },
      xAxis: { type: 'category', data: factors.map(function (f) { return f.name; }), axisLabel: { color: gridInk(), fontSize: 11, interval: 0 } },
      yAxis: [
        { type: 'value', name: '贡献 pp', nameTextStyle: { color: gridInk(), fontSize: 10 }, axisLabel: { color: gridInk(), fontSize: 10.5 }, splitLine: { lineStyle: { color: gridLine() } } },
        { type: 'value', name: '超配 z', nameTextStyle: { color: gridInk(), fontSize: 10 }, axisLabel: { color: gridInk(), fontSize: 10.5 }, splitLine: { show: false } }
      ],
      series: [
        {
          name: '超额贡献 (pp)',
          type: 'bar',
          barMaxWidth: 28,
          data: factors.map(function (f) {
            return {
              value: f.contrib_pp,
              itemStyle: { color: f.contrib_pp >= 0 ? upHex() : dnHex(), borderRadius: f.contrib_pp >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3] },
              label: { position: f.contrib_pp >= 0 ? 'top' : 'bottom' }
            };
          }),
          label: { show: true, fontSize: 11, color: gridInk(), formatter: function (p) { return (p.value > 0 ? '+' : '') + p.value.toFixed(2); } }
        },
        {
          name: '超配/低配 (z)',
          type: 'line',
          yAxisIndex: 1,
          symbolSize: 6,
          lineStyle: { width: 2, color: '#2b5f8a' },
          itemStyle: { color: '#2b5f8a' },
          data: factors.map(function (f) { return f.exposure; })
        }
      ]
    }, true);

    if (drvHost) {
      var pos = factors.filter(function (f) { return f.contrib_pp >= 0; }).slice(0, 2);
      var neg = factors.filter(function (f) { return f.contrib_pp < 0; }).sort(function (a, b) { return a.contrib_pp - b.contrib_pp; }).slice(0, 2);
      function renderBox(title, isPos, arr) {
        if (!arr.length) return '';
        var rows = arr.map(function (f, idx) {
          var drvs = (f.drivers || []).map(function (dr) {
            var act = dr.port_w > 0.0005 ? ('买 ' + (dr.port_w * 100).toFixed(1) + '%') : '没买';
            return '<b>' + esc(dr.name) + '</b> ' + act + '（基准 ' + (dr.bm_w * 100).toFixed(1) + '%），因子分数' + (dr.z >= 0 ? '偏高' : '偏低');
          }).join('；');
          return '<div>' + (idx + 1) + '. <b>' + esc(f.name) + '</b> ' + (f.exposure >= 0 ? '超配' : '低配') + '（暴露 ' + (f.exposure > 0 ? '+' : '') + f.exposure.toFixed(2) + '），' + (isPos ? '带来' : '拖累') + ' <b class="' + clsSign(f.contrib_pp) + '">' + (f.contrib_pp > 0 ? '+' : '') + f.contrib_pp.toFixed(2) + 'pp</b>，而' + esc(f.name) + '因子这段 <b class="' + clsSign(f.factor_ret_pct) + '">' + (f.factor_ret_pct >= 0 ? '涨 ' : '跌 ') + Math.abs(f.factor_ret_pct).toFixed(1) + '%</b>。背后主要是：' + drvs + '。</div>';
        }).join('');
        return '<div class="sf-drv-box"><div class="sf-drv-title"><span class="sf-drv-dot ' + (isPos ? 'pos' : 'neg') + '"></span>' + title + '</div>' + rows + '</div>';
      }
      drvHost.innerHTML = renderBox('正贡献 Top 2', true, pos) + renderBox('负贡献 Top 2', false, neg);
    }
  }

  function renderPage() {
    renderPartialBanner();
    renderFooter();
    if (PAGE === 'overview') {
      renderHero(); renderPerfTable(); renderExcessBar(); renderAumPos(); renderRelNav(); renderTimeSeries(); initRangeTrades(); renderRangeTrades(); if (!ovLive.ready && !ovLive.fetching) refreshOverviewLive();
    } else if (PAGE === 'risk') {
      renderRisk();
    } else if (PAGE === 'holdings') {
      if (holdRange.dates.length) {
        var gi = holdRange.dates.indexOf(state.date);
        if (gi >= 0 && gi !== holdRange.eIdx) {
          holdRange.eIdx = gi;
          if (holdRange.sIdx >= holdRange.eIdx) holdRange.sIdx = Math.max(0, holdRange.eIdx - 1);
          syncHoldSliderUI();
        }
      }
      renderHoldingsAll();
    } else if (PAGE === 'trades') {
      renderTrades();
    } else if (PAGE === 'managers') {
      renderDeepDive();
    }
  }

  initGlobalControls();
  if (PAGE === 'overview') initOverview();
  else if (PAGE === 'risk') initRisk();
  else if (PAGE === 'holdings') initHoldings();
  else if (PAGE === 'trades') initTrades();
  else if (PAGE === 'managers') initManagers();
  if (window.MOM_ENSURE_SNAP && DATA.snapshots[state.date] && DATA.snapshots[state.date]._stub) {
    window.MOM_ENSURE_SNAP(state.date).then(renderPage);
  } else {
    renderPage();
  }
})();
