/* 完全独立隔离的 MoM 导航栏、主题切换、上传弹窗与无缓存加载器 (mom/loader.js) */
(function () {
  'use strict';

  var page = document.body.getAttribute('data-page') || 'overview';

  // 初始化独立主题与涨跌配色（不依赖外部站点）
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t === 'dark' ? 'dark' : 'light');
    try { localStorage.setItem('mom_theme', t === 'dark' ? 'dark' : 'light'); } catch (e) {}
  }
  function applyColorMode(m) {
    document.documentElement.setAttribute('data-color-mode', m === 'hk' ? 'hk' : 'cn');
    try { localStorage.setItem('mom_color_mode', m === 'hk' ? 'hk' : 'cn'); } catch (e) {}
    window.dispatchEvent(new CustomEvent('mom:colormode'));
  }
  try {
    applyTheme(localStorage.getItem('mom_theme') || 'light');
    applyColorMode(localStorage.getItem('mom_color_mode') || 'cn');
  } catch (e) {}

  var NAV_ITEMS = [
    { id: 'overview', href: './index.html',    label: '总览' },
    { id: 'live',     href: './live.html',     label: '实时业绩' },
    { id: 'risk',     href: './risk.html',     label: '风险分析' },
    { id: 'holdings', href: './holdings.html', label: '持仓分析' },
    { id: 'trades',   href: './trades.html',   label: '交易记录' },
    { id: 'managers', href: './managers.html', label: '管理人透视' }
  ];

  var headerHost = document.getElementById('appHeader');
  if (headerHost) {
    headerHost.innerHTML =
      '<div class="hd">' +
        '<a class="logo" href="./index.html"><i></i>MoM DESK <span>投研监控看板</span></a>' +
        '<nav id="nav">' +
          NAV_ITEMS.map(function (it) {
            return '<a href="' + it.href + '"' + (it.id === page ? ' class="on"' : '') + '>' + it.label + '</a>';
          }).join('') +
        '</nav>' +
        '<div class="sp"></div>' +
        '<div class="hd-ctrl">' +
          '<label style="font-size:11.5px;color:var(--ink3);font-weight:600">截面日期</label>' +
          '<select id="globalDate" class="sel" title="切换查看的业绩与持仓截面日期"></select>' +
          '<button id="momColorBtn" class="btn-sec" type="button" title="切换红涨绿跌 / 绿涨红跌" style="padding:6px 9px">红涨</button>' +
          '<button id="momThemeBtn" class="btn-sec" type="button" title="切换深色 / 浅色模式" style="padding:6px 9px">深色</button>' +
          '<button id="openUploadBtn" class="btn-upload" title="上传 Excel 自动归档并更新数据">↑ 上传 Excel</button>' +
        '</div>' +
      '</div>';

    var colorBtn = document.getElementById('momColorBtn');
    var themeBtn = document.getElementById('momThemeBtn');
    function syncBtns() {
      var isDk = document.documentElement.getAttribute('data-theme') === 'dark';
      var isHk = document.documentElement.getAttribute('data-color-mode') === 'hk';
      themeBtn.textContent = isDk ? '浅色' : '深色';
      colorBtn.textContent = isHk ? '绿涨' : '红涨';
    }
    syncBtns();
    themeBtn.addEventListener('click', function () {
      var next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      syncBtns();
      window.dispatchEvent(new CustomEvent('mom:colormode'));
    });
    colorBtn.addEventListener('click', function () {
      var next = document.documentElement.getAttribute('data-color-mode') === 'hk' ? 'cn' : 'hk';
      applyColorMode(next);
      syncBtns();
    });
  }

  var modalHost = document.getElementById('uploadModalHost');
  if (modalHost) {
    modalHost.innerHTML =
      '<div class="modal-mask" id="uploadModal">' +
        '<div class="modal">' +
          '<div class="modal-hd">' +
            '<h3>上传每日 Excel · 自动增量归档更新</h3>' +
            '<button class="modal-close" id="closeUploadBtn">×</button>' +
          '</div>' +
          '<div class="modal-bd">' +
            '<div>支持同时拖入多份同格式日报 Excel（解析归档后系统将自动清理原始 Excel）：</div>' +
            '<ul style="margin:6px 0 10px;padding-left:18px">' +
              '<li><b>1号组合</b>（平安量化 / Invesco / BNP / 富国）：命名为 <code>YYYYMMDD.xlsx</code></li>' +
              '<li><b>2号组合</b>（平安资管 / CICC / 大成 / 汇添富 / MSAM）：命名为 <code>YYYYMMDD.hk2.xlsx</code></li>' +
            '</ul>' +
            '<div style="margin-bottom:10px">' +
              '<label style="font-size:11.5px;font-weight:600;color:var(--ink3);display:block;margin-bottom:4px">访问密钥 Token（仅保存在本机浏览器 localStorage）</label>' +
              '<div style="display:flex;gap:6px">' +
                '<input id="ghTokenInp" class="inp" type="password" placeholder="粘贴访问 Token" style="flex:1">' +
                '<button id="saveTokenBtn" class="btn-sec" type="button">保存 Token</button>' +
              '</div>' +
            '</div>' +
            '<div class="dropzone" id="dropzone">' +
              '<div style="font-weight:700;font-size:13.5px;color:var(--ink)">点击选择或拖拽 Excel 文件到此处</div>' +
              '<div style="font-size:11.5px;color:var(--ink3);margin-top:4px">例如：20261218.xlsx、20261218.hk2.xlsx</div>' +
              '<input id="fileInput" type="file" accept=".xlsx" multiple style="display:none">' +
            '</div>' +
            '<div class="file-list" id="fileList"></div>' +
            '<div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:10px">' +
              '<button id="triggerWfBtn" class="btn-sec" type="button" title="手动触发增量归档重建">↻ 仅触发重建</button>' +
              '<button id="startUploadBtn" class="btn" type="button" disabled>上传并自动更新</button>' +
            '</div>' +
            '<div class="upload-log" id="uploadLog"></div>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  var footHost = document.getElementById('appFooter');
  if (footHost) {
    footHost.innerHTML =
      '<div><b>MoM 投研监控看板</b> · 增量归档自动更新系统（原始 Excel 解析入库后自动清理）。</div>' +
      '<div id="footMeta" style="margin-top:6px"></div>';
  }

  var _ver = '';
  var _snapCache = {};
  window.MOM_PREFETCH = {};

  window.MOM_ENSURE_SNAP = function (dt) {
    var d = window.MOM_DATA;
    if (!d || !d.snapshots || !dt) return Promise.resolve();
    var s = d.snapshots[dt];
    if (s && !s._stub) return Promise.resolve(s);
    if (_snapCache[dt]) return _snapCache[dt];
    var q = _ver ? ('?v=' + encodeURIComponent(_ver)) : '';
    _snapCache[dt] = fetch('./data/snaps/' + dt + '.json' + q)
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (pack) {
        if (pack && pack.snapshot) d.snapshots[dt] = pack.snapshot;
        if (pack && pack.bm_compact && d.benchmark && d.benchmark.daily_weights_compact) {
          d.benchmark.daily_weights_compact[dt] = pack.bm_compact;
        }
        return d.snapshots[dt];
      });
    return _snapCache[dt];
  };

  function resolveVersion() {
    var isReload = false;
    try {
      var nav = performance.getEntriesByType && performance.getEntriesByType('navigation');
      if (nav && nav[0] && nav[0].type === 'reload') isReload = true;
    } catch (e) {}
    if (!isReload) {
      try {
        var raw = sessionStorage.getItem('mom_ver_cache');
        if (raw) {
          var c = JSON.parse(raw);
          if (c && c.v && (Date.now() - c.ts) < 15000) return Promise.resolve(c.v);
        }
      } catch (e) {}
    }
    return fetch('./data/ver.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (obj) {
        var v = (obj && obj.v) ? String(obj.v) : String(Date.now());
        try { sessionStorage.setItem('mom_ver_cache', JSON.stringify({ v: v, ts: Date.now() })); } catch (e) {}
        return v;
      })
      .catch(function () { return String(Date.now()); });
  }

  // 自动统一 ECharts Tooltip、防重叠、ResizeObserver 与深浅色风格（独立于父站点）
  function patchECharts() {
    if (!window.echarts || window.echarts.__momUnified) return;
    window.echarts.__momUnified = true;
    var FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';
    var ro = (typeof ResizeObserver === 'function') ? new ResizeObserver(function (entries) {
      entries.forEach(function (entry) {
        var el = entry.target;
        var inst = window.echarts && window.echarts.getInstanceByDom && window.echarts.getInstanceByDom(el);
        if (!inst || el.__momRaf) return;
        el.__momRaf = requestAnimationFrame(function () {
          el.__momRaf = 0;
          try { if (el.offsetWidth > 0 && el.offsetHeight > 0) inst.resize(); } catch (e) {}
        });
      });
    }) : null;

    var origInit = window.echarts.init;
    window.echarts.init = function (dom) {
      var inst = origInit.apply(this, arguments);
      if (ro && dom && dom.nodeType === 1 && !dom.__momObserved) {
        dom.__momObserved = true;
        try { ro.observe(dom); } catch (e) {}
      }
      if (inst && typeof inst.setOption === 'function' && !inst.__momWrapped) {
        inst.__momWrapped = true;
        var origSet = inst.setOption.bind(inst);
        inst.setOption = function (option, notMerge, lazyUpdate) {
          try {
            if (option && typeof option === 'object') {
              var dk = document.documentElement.getAttribute('data-theme') === 'dark';
              if (!option.textStyle) option.textStyle = { fontFamily: FONT };
              else if (!option.textStyle.fontFamily) option.textStyle.fontFamily = FONT;

              if (option.tooltip && typeof option.tooltip === 'object' && !Array.isArray(option.tooltip)) {
                option.tooltip.confine = true;
                option.tooltip.backgroundColor = dk ? 'rgba(22, 27, 34, 0.96)' : 'rgba(255, 255, 255, 0.97)';
                option.tooltip.borderColor = dk ? '#30363d' : '#e3e6ea';
                option.tooltip.borderWidth = 1;
                option.tooltip.textStyle = Object.assign({}, option.tooltip.textStyle || {}, {
                  color: dk ? '#e6edf3' : '#101418',
                  fontSize: (option.tooltip.textStyle && option.tooltip.textStyle.fontSize) || 12
                });
                option.tooltip.extraCssText = dk
                  ? 'box-shadow:0 8px 24px rgba(0,0,0,.45);border-radius:8px;'
                  : 'box-shadow:0 6px 20px rgba(16,20,24,.10);border-radius:8px;';
                if (dk && option.tooltip.axisPointer && option.tooltip.axisPointer.type === 'shadow') {
                  option.tooltip.axisPointer.shadowStyle = Object.assign(
                    { color: 'rgba(88, 166, 255, 0.08)' },
                    option.tooltip.axisPointer.shadowStyle || {}
                  );
                }
              }

              // 图例项 >= 5 自动启用滚动防重叠
              if (option.legend && typeof option.legend === 'object' && !Array.isArray(option.legend)) {
                var nLeg = Array.isArray(option.legend.data) ? option.legend.data.length
                  : (Array.isArray(option.series) ? option.series.filter(function (s) { return s && s.name; }).length : 0);
                if (nLeg >= 5 && !option.legend.type) option.legend.type = 'scroll';
                if (dk) {
                  option.legend.pageTextStyle = Object.assign({ color: '#8b949e' }, option.legend.pageTextStyle || {});
                  option.legend.pageIconColor = option.legend.pageIconColor || '#58a6ff';
                  option.legend.pageIconInactiveColor = option.legend.pageIconInactiveColor || '#484f58';
                }
              }

              // X轴标签自动防重叠
              if (option.xAxis) {
                var xa = Array.isArray(option.xAxis) ? option.xAxis : [option.xAxis];
                xa.forEach(function (ax) {
                  if (ax && ax.axisLabel && ax.axisLabel.hideOverlap == null && ax.axisLabel.interval == null) {
                    ax.axisLabel.hideOverlap = true;
                  }
                });
              }
            }
          } catch (e) {}
          return origSet(option, notMerge, lazyUpdate);
        };
      }
      return inst;
    };
  }

  function loadScripts(ver) {
    function inject() {
      patchECharts();
      var q = '?v=' + encodeURIComponent(ver);
      var list = (page === 'live') ? ['./app.js', './live.js', './upload.js'] : ['./app.js', './upload.js'];
      list.forEach(function (src) {
        var s = document.createElement('script');
        s.src = src + q;
        s.async = false;
        document.body.appendChild(s);
      });
    }
    if (window.echarts) {
      inject();
      return;
    }
    var tries = 0;
    var waitTimer = setInterval(function () {
      tries += 1;
      if (window.echarts || tries >= 80) {
        clearInterval(waitTimer);
        inject();
      }
    }, 50);
  }

  resolveVersion().then(function (ver) {
    _ver = ver;
    var q = '?v=' + encodeURIComponent(ver);

    // live 页面并行预拉取基准漂移与 720 锚点，消除串行等待
    if (page === 'overview') {
      window.MOM_PREFETCH.bmDailyLive = fetch('./data/bm_daily_live.json' + q)
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    }
    if (page === 'live') {
      window.MOM_PREFETCH.bmDailyLive = fetch('./data/bm_daily_live.json' + q)
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      window.MOM_PREFETCH.anchor0720 = fetch('./data/anchor_20260720.json' + q)
        .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    }

    fetch('./data_latest.json' + q)
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) { window.MOM_DATA = d; loadScripts(ver); })
      .catch(function () {
        fetch('./data.json' + q)
          .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
          .then(function (d) { window.MOM_DATA = d; loadScripts(ver); })
          .catch(function () {
            var s = document.createElement('script');
            s.src = './data.js' + q;
            s.onload = function () { loadScripts(ver); };
            document.body.appendChild(s);
          });
      });
  });
})();
