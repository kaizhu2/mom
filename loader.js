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
    { id: 'overview', href: './index.html',    label: '总览与业绩' },
    { id: 'live',     href: './live.html',     label: '实时业绩' },
    { id: 'risk',     href: './risk.html',     label: '风险与效率' },
    { id: 'holdings', href: './holdings.html', label: '持仓与重合度' },
    { id: 'trades',   href: './trades.html',   label: '交易明细' },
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

  var bust = '?v=' + Date.now();
  function loadScripts() {
    (page === 'live' ? ['./app.js', './live.js', './upload.js'] : ['./app.js', './upload.js']).forEach(function (src) {
      var s = document.createElement('script');
      s.src = src + bust;
      s.async = false;
      document.body.appendChild(s);
    });
  }
  fetch('./data.json' + bust, { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (d) { window.MOM_DATA = d; loadScripts(); })
    .catch(function () {
      var s = document.createElement('script');
      s.src = './data.js' + bust;
      s.onload = loadScripts;
      document.body.appendChild(s);
    });
})();
