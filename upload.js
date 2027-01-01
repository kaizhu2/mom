/* MoM Excel 自动上传与 GitHub Actions 触发接口 (mom/upload.js)
 * 升级特性：
 *   1) 多份 Excel 打包为单次原子提交，避免重复触发并取消 Actions
 *   2) 依次等待 mom-data-update 与 GitHub Pages 发布完成后再带防缓存参数刷新页面
 *   3) Token 仅保存在本机浏览器 localStorage('wb_gh_pat')
 */
(function () {
  'use strict';

  var OWNER = 'kaizhu2', REPO = 'mom', BRANCH = 'main', WF = 'mom-data-update.yml';
  var API = 'https://api.github.com/repos/' + OWNER + '/' + REPO;

  var modal = document.getElementById('uploadModal');
  var openBtn = document.getElementById('openUploadBtn');
  var closeBtn = document.getElementById('closeUploadBtn');
  var tokInp = document.getElementById('ghTokenInp');
  var saveTokBtn = document.getElementById('saveTokenBtn');
  var dropzone = document.getElementById('dropzone');
  var fileInput = document.getElementById('fileInput');
  var fileList = document.getElementById('fileList');
  var startBtn = document.getElementById('startUploadBtn');
  var triggerBtn = document.getElementById('triggerWfBtn');
  var logBox = document.getElementById('uploadLog');

  if (!modal || !openBtn) return;

  var pendingFiles = [];

  function getTok() {
    try {
      return localStorage.getItem('wb_gh_pat') ||
             localStorage.getItem('longshort_gh_token') ||
             localStorage.getItem('stock_gh_token') || '';
    } catch (e) { return ''; }
  }
  function setTok(v) {
    try { localStorage.setItem('wb_gh_pat', v.trim()); } catch (e) {}
  }

  function log(msg, isErr) {
    logBox.classList.add('on');
    var div = document.createElement('div');
    div.style.color = isErr ? (document.documentElement.getAttribute('data-theme') === 'dark' ? '#f06055' : '#c8322b') : '';
    div.innerHTML = '[' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '] ' + msg;
    logBox.appendChild(div);
    logBox.scrollTop = logBox.scrollHeight;
  }

  function validateName(name) {
    return /^\d{8}(\.hk2)?\.xlsx$/i.test(name);
  }

  function renderFileList() {
    if (!pendingFiles.length) {
      fileList.innerHTML = '';
      startBtn.disabled = true;
      return;
    }
    fileList.innerHTML = pendingFiles.map(function (f, idx) {
      var ok = validateName(f.name);
      var badge = ok
        ? (/\.hk2\.xlsx$/i.test(f.name) ? '<span class="tag p2">2号组合</span>' : '<span class="tag p1">1号组合</span>')
        : '<span class="tag warn">命名需为 YYYYMMDD.xlsx 或 YYYYMMDD.hk2.xlsx</span>';
      return '<div class="file-item"><span><b>' + f.name + '</b> (' + (f.size / 1024).toFixed(0) + ' KB) ' + badge + '</span>' +
        '<button type="button" data-i="' + idx + '" style="border:0;background:none;color:var(--ink3);cursor:pointer;font-size:15px">×</button></div>';
    }).join('');
    fileList.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        pendingFiles.splice(Number(b.getAttribute('data-i')), 1);
        renderFileList();
      });
    });
    startBtn.disabled = !pendingFiles.some(function (f) { return validateName(f.name); });
  }

  function addFiles(files) {
    Array.prototype.forEach.call(files, function (f) {
      if (!pendingFiles.some(function (x) { return x.name === f.name; })) pendingFiles.push(f);
    });
    renderFileList();
  }

  function readBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var res = String(reader.result || '');
        resolve(res.slice(res.indexOf(',') + 1));
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function ghFetch(path, opt) {
    var tok = getTok();
    if (!tok) return Promise.reject(new Error('请先输入并保存 GitHub Token'));
    opt = opt || {};
    opt.headers = Object.assign({
      'Authorization': 'Bearer ' + tok,
      'Accept': 'application/vnd.github+json'
    }, opt.headers || {});
    return fetch(API + path, opt).then(function (r) {
      if (r.status === 204) return {};
      return r.json().then(function (j) {
        if (!r.ok) {
          var err = new Error(j && j.message ? j.message : ('HTTP ' + r.status));
          err.status = r.status;
          throw err;
        }
        return j;
      });
    });
  }

  // 将多份 Excel 合并为单次原子提交，避免连续触发多次冲突工作流
  async function uploadBatchAtomic(files) {
    var treeEntries = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      log('正在上传 <b>' + f.name + '</b> (' + (i + 1) + '/' + files.length + ')…');
      var b64 = await readBase64(f);
      var blob = await ghFetch('/git/blobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: b64, encoding: 'base64' })
      });
      treeEntries.push({
        path: 'raw/' + f.name,
        mode: '100644',
        type: 'blob',
        sha: blob.sha
      });
    }

    var names = files.map(function (f) { return f.name; }).join(', ');
    for (var attempt = 1; attempt <= 5; attempt++) {
      var ref = await ghFetch('/git/ref/heads/' + BRANCH);
      var baseSha = ref.object.sha;
      var baseCommit = await ghFetch('/git/commits/' + baseSha);
      var newTree = await ghFetch('/git/trees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree: treeEntries })
      });
      var newCommit = await ghFetch('/git/commits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'data(mom): batch upload ' + names,
          tree: newTree.sha,
          parents: [baseSha]
        })
      });
      try {
        await ghFetch('/git/refs/heads/' + BRANCH, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sha: newCommit.sha, force: false })
        });
        log('✓ 全部 ' + files.length + ' 份文件已合并为单次提交 <code>' + newCommit.sha.slice(0, 7) + '</code>');
        return newCommit.sha;
      } catch (e) {
        if (attempt === 5) throw e;
        log('主分支有并发写入，正在重试合并（第 ' + attempt + ' 次）…');
        await new Promise(function (r) { setTimeout(r, 2500); });
      }
    }
  }

  async function pollBuildAndPages(startIso) {
    log('1/2 等待 <code>' + WF + '</code> 解析并合并数据…');
    var dataDoneAt = null;

    for (var i = 0; i < 40; i++) {
      await new Promise(function (r) { setTimeout(r, 4000); });
      var res = await ghFetch('/actions/workflows/' + WF + '/runs?branch=' + BRANCH + '&per_page=3');
      var runs = (res.workflow_runs || []).filter(function (r) { return r.created_at >= startIso; });
      var run = runs[0];
      if (!run) continue;
      if (run.status === 'completed') {
        if (run.conclusion === 'success') {
          dataDoneAt = run.updated_at || new Date().toISOString();
          log('✓ 数据合并完成！2/2 等待 GitHub Pages 静态站点发布…');
          break;
        } else if (run.conclusion !== 'cancelled') {
          log('构建失败：' + run.conclusion + '（<a href="' + run.html_url + '" target="_blank">查看日志</a>）', true);
          return;
        }
      }
    }

    if (!dataDoneAt) {
      log('等待构建超时，请稍后点击浏览器刷新查看。');
      return;
    }

    // 等待 pages build and deployment 完成
    for (var j = 0; j < 35; j++) {
      await new Promise(function (r) { setTimeout(r, 4000); });
      var pres = await ghFetch('/actions/runs?branch=' + BRANCH + '&per_page=8');
      var prun = (pres.workflow_runs || []).find(function (r) {
        return r.name === 'pages build and deployment' && r.created_at >= startIso;
      });
      if (!prun) continue;
      if (prun.status === 'completed' && prun.conclusion === 'success') {
        log('<b>✓ 发布完成！正在刷新加载最新截面日期…</b>');
        setTimeout(function () {
          location.href = location.pathname + '?v=' + Date.now();
        }, 1200);
        return;
      }
    }
    log('站点发布接近完成，正在刷新页面…');
    location.href = location.pathname + '?v=' + Date.now();
  }

  openBtn.addEventListener('click', function () {
    tokInp.value = getTok();
    modal.classList.add('open');
  });
  closeBtn.addEventListener('click', function () { modal.classList.remove('open'); });
  modal.addEventListener('click', function (e) { if (e.target === modal) modal.classList.remove('open'); });

  saveTokBtn.addEventListener('click', function () {
    setTok(tokInp.value);
    log('GitHub Token 已保存到本机浏览器。');
  });

  dropzone.addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function () { addFiles(this.files); this.value = ''; });
  dropzone.addEventListener('dragover', function (e) { e.preventDefault(); dropzone.classList.add('over'); });
  dropzone.addEventListener('dragleave', function () { dropzone.classList.remove('over'); });
  dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dropzone.classList.remove('over');
    addFiles(e.dataTransfer.files);
  });

  startBtn.addEventListener('click', async function () {
    if (tokInp.value.trim()) setTok(tokInp.value);
    var valid = pendingFiles.filter(function (f) { return validateName(f.name); });
    if (!valid.length) return;
    startBtn.disabled = true;
    logBox.innerHTML = '';
    var startIso = new Date(Date.now() - 5000).toISOString();
    try {
      await uploadBatchAtomic(valid);
      pendingFiles = [];
      renderFileList();
      await pollBuildAndPages(startIso);
    } catch (e) {
      var hint = (e && e.status === 401) ? '（Token 已失效或权限不足，请在 GitHub 重新生成 Fine-grained Token 后点击「保存 Token」）' : '';
      log('上传失败：' + e.message + hint, true);
    } finally {
      startBtn.disabled = !pendingFiles.length;
    }
  });

  triggerBtn.addEventListener('click', async function () {
    if (tokInp.value.trim()) setTok(tokInp.value);
    logBox.innerHTML = '';
    var startIso = new Date(Date.now() - 5000).toISOString();
    try {
      log('正在触发 <code>' + WF + '</code> 重建数据…');
      await ghFetch('/actions/workflows/' + WF + '/dispatches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: BRANCH })
      });
      await pollBuildAndPages(startIso);
    } catch (e) {
      log('触发失败：' + e.message, true);
    }
  });
})();
