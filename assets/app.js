/* ==========================================================================
   圣诞树信箱 · 应用逻辑
   --------------------------------------------------------------------------
   · 不需要登录：进来直接选「布置圣诞树 / 写信 / 钥匙卡登录」
   · 信箱密钥（密钥2）：程序生成的高强度 P-256 密钥，以「钥匙卡」交给用户
   · 留言正文：用公钥1 + 公钥2 双密钥上锁，缺任何一把都解不开
   · 信件：一段可复制的文本，人工转发给收信人
   ========================================================================== */
(function () {
  'use strict';

  var C = window.CMB_CONFIG || {};
  var K = window.CMB_Crypto;

  var STORE_KEY = 'cmb.mailbox.v3';
  var MAX_MSG = Number(C.maxMessageLength) || 800;

  var SLOTS = [
    [33.33, 65.1],
    [60.67, 49.7],
    [50.0, 81.8],
    [39.33, 49.7],
    [66.67, 65.1],
    [44.67, 35.9],
    [26.67, 81.0],
    [50.0, 65.6],
    [55.33, 35.9],
    [73.33, 81.0],
    [50.0, 50.3],
  ];

  var LIGHTS = [
    [300, 166], [284, 194], [271, 222], [258, 250], [245, 276],
    [317, 190], [331, 216], [345, 243], [357, 270],
    [290, 252], [312, 260],
    [300, 300], [281, 318], [320, 330], [259, 348], [341, 360],
    [300, 370], [267, 388], [333, 392],
    [300, 404], [283, 424], [318, 438], [251, 452], [349, 464], [300, 470],
    [231, 486], [369, 488], [300, 502],
    [201, 528], [399, 530], [300, 542], [261, 560], [339, 568],
    [300, 582], [241, 600], [359, 602], [300, 620], [212, 638], [388, 640],
  ];
  var LIGHT_COLORS = ['#ffd98a', '#ff8a7a', '#8ef0c4', '#9fc6ff', '#fff6d8', '#ffb86b'];

  /* ------------------------------ 小工具 ------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return ('0' + n).slice(-2); }
  function fmtDate(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '--';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtFp(fp) {
    return String(fp || '').slice(0, 12).replace(/(.{4})(?=.)/g, '$1-');
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function toast(msg, type) {
    var root = $('#toastRoot');
    if (!root) return;
    var node = document.createElement('div');
    node.className = 'toast' + (type ? ' ' + type : '');
    node.textContent = msg;
    root.appendChild(node);
    setTimeout(function () {
      node.classList.add('leaving');
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 260);
    }, type === 'err' ? 4200 : 2600);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve().then(function () { return legacyCopy(text); });
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.top = '-2000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    if (!ok) throw new Error('复制失败，请长按选中文字手动复制');
    return true;
  }

  /* 头像：用昵称首字生成一个圆形徽章（不加载任何外部图片） */
  function avatarHTML(name, cls) {
    var initial = String(name || '?').trim().slice(0, 1) || '?';
    return '<span class="ava ' + (cls || '') + '"><b>' + esc(initial) + '</b></span>';
  }

  /* ------------------------------ 本地存储 ------------------------------ */

  function blankDB() {
    return {
      v: 3,
      createdAt: Date.now(),
      mode: null,
      owner: null,
      friend: null,
      letters: [],
      sent: [],
    };
  }

  function loadDB() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return migrateOld() || blankDB();
      var d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return blankDB();
      d.letters = Array.isArray(d.letters) ? d.letters : [];
      return d;
    } catch (e) {
      return blankDB();
    }
  }

  /** 把旧版（v2，带角色）的数据迁移过来，避免升级后信箱消失 */
  function migrateOld() {
    try {
      var old = localStorage.getItem('cmb.mailbox.v2');
      if (!old) return null;
      var o = JSON.parse(old);
      if (!o || !o.owner || !o.owner.pub) return null;
      var migrated = {
        v: 3,
        createdAt: o.createdAt || Date.now(),
        mode: 'mailbox',
        owner: o.owner,
        friend: o.friend || null,
        letters: Array.isArray(o.letters) ? o.letters : [],
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(migrated));
      return migrated;
    } catch (e) {
      return null;
    }
  }

  function saveDB() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(db));
      return true;
    } catch (e) {
      toast('本地存储写入失败（可能是无痕模式或空间已满）', 'err');
      return false;
    }
  }

  function storageOK() {
    try {
      localStorage.setItem('cmb.probe', '1');
      localStorage.removeItem('cmb.probe');
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ------------------------------ 运行时状态 ------------------------------ */

  var db = blankDB();
  var rt = {
    key1: null,
    key1State: 'placeholder',
    key1Error: '',
    key1FromUrl: false,
    pub1: null,
    priv2: null,
    meta: {},
    plain: {},
    gate: { nick: '' },
    share: null,
    shareCodeText: '',
    sealedText: '',
    keyCardText: '',
    modalPending: null,
    tickTimer: null,
    busy: false,
    pendingShare: '',
    letterStyle: 'plain',
    draft: null,
    draftTimer: null,
  };

  /* ------------------------------ 时间 ------------------------------ */

  function unlockDate() {
    if (C.unlockAt) {
      var t = new Date(C.unlockAt);
      if (!isNaN(t.getTime())) return t;
    }
    var now = new Date();
    var y = now.getFullYear();
    var d = new Date(y + '-12-25T00:00:00+08:00');
    if (isNaN(d.getTime())) d = new Date(y, 11, 25, 0, 0, 0);
    if (now.getTime() - d.getTime() > 14 * 86400000) {
      d = new Date((y + 1) + '-12-25T00:00:00+08:00');
      if (isNaN(d.getTime())) d = new Date(y + 1, 11, 25, 0, 0, 0);
    }
    return d;
  }

  function leftMs() { return Math.max(0, unlockDate().getTime() - Date.now()); }

  function leftParts() {
    var left = leftMs();
    return {
      total: left,
      d: Math.floor(left / 86400000),
      h: Math.floor(left / 3600000) % 24,
      m: Math.floor(left / 60000) % 60,
      s: Math.floor(left / 1000) % 60,
    };
  }

  function leftText() {
    var p = leftParts();
    if (p.total <= 0) return '已经到时间了';
    return '还有 ' + p.d + ' 天 ' + pad2(p.h) + ' 小时 ' + pad2(p.m) + ' 分';
  }

  /* ------------------------------ URL 参数 ------------------------------ */

  function urlParams() {
    var out = new URLSearchParams(location.search || '');
    var hash = String(location.hash || '').replace(/^#/, '');
    if (hash) {
      hash.split('&').forEach(function (part) {
        var i = part.indexOf('=');
        if (i > 0) {
          var k = part.slice(0, i);
          var v = part.slice(i + 1);
          if (!out.has(k)) out.set(k, v);
        }
      });
    }
    return out;
  }

  /* ------------------------------ 密钥读取 ------------------------------ */

  function parsePub1(v) {
    if (!v) return null;
    if (typeof v === 'object') {
      if (v.x && v.y) return { kty: 'EC', crv: 'P-256', x: v.x, y: v.y };
      return null;
    }
    var s = String(v).trim();
    var idx = s.indexOf('CMB2-PUB1.');
    if (idx >= 0) {
      var tok = s.slice(idx + 10).match(/^[A-Za-z0-9_-]+/);
      if (!tok) return null;
      try {
        var j = JSON.parse(K.fromUtf8(K.fromB64u(tok[0])));
        return j && j.x && j.y ? { kty: 'EC', crv: 'P-256', x: j.x, y: j.y } : null;
      } catch (e) { return null; }
    }
    if (s.charAt(0) === '{') {
      try {
        var jj = JSON.parse(s);
        return jj && jj.x && jj.y ? { kty: 'EC', crv: 'P-256', x: jj.x, y: jj.y } : null;
      } catch (e) { return null; }
    }
    return null;
  }

  function isPlaceholder(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return true;
    if (s.indexOf('CMB2-K2.') === 0 || s.indexOf('CMB2-K1.') === 0 || s.charAt(0) === '{') return false;
    return true;
  }

  function resolveKey1() {
    return Promise.resolve()
      .then(function () { return parsePub1(C.publicKey1); })
      .then(function (pub) {
        rt.pub1 = pub;
        rt.key1 = null;
        rt.plain = {};
        rt.key1FromUrl = false;
        var p = urlParams();
        var raw = C.privateKey1;
        if (C.allowUrlKey !== false) {
          var u = p.get('k1') || p.get('key1');
          if (u) { raw = u; rt.key1FromUrl = true; }
        }
        if (isPlaceholder(raw)) { rt.key1State = 'placeholder'; return; }
        var jwk;
        try { jwk = K.parsePrivateCode(raw); } catch (e) {
          rt.key1State = 'invalid';
          rt.key1Error = e.message;
          return;
        }
        if (pub && (pub.x !== jwk.x || pub.y !== jwk.y)) {
          rt.key1State = 'invalid';
          rt.key1Error = '这把阅读密钥与网页里的公钥1 不匹配';
          return;
        }
        /* 时间闸门：钥匙提前放出来了也不启用，等解锁时间到 */
        if (leftMs() > 0) {
          rt.key1State = 'early';
          rt.key1Error = '';
          return;
        }
        return K.importPrivateJwk(jwk).then(function () {
          rt.key1 = jwk;
          rt.key1State = 'valid';
        }).catch(function (e) {
          rt.key1State = 'invalid';
          rt.key1Error = (e && e.message) || '阅读密钥无法使用';
        });
      });
  }

  /* ------------------------------ 解密缓存 ------------------------------ */

  function refreshMeta() {
    if (!rt.priv2) return Promise.resolve();
    var jobs = db.letters.map(function (l) {
      var cur = rt.meta[l.id];
      if (cur && (cur.ok || cur.fatal)) return null;
      return K.eciesDecrypt(rt.priv2, l.bundle.account, K.aadAccount(l.bundle.tree, l.id))
        .then(function (txt) {
          var acc = JSON.parse(txt);
          rt.meta[l.id] = {
            ok: true,
            nick: acc.nickname || '好友',
            contact: acc.contact || '',
            style: styleById(acc.style).id,
            chars: acc.chars || 0,
            ts: acc.ts || l.bundle.sentAt,
          };
        })
        .catch(function () {
          rt.meta[l.id] = {
            ok: false, fatal: true, nick: '未知发件人', contact: '', err: '无法解密发件人信息',
          };
        });
    }).filter(Boolean);
    return Promise.all(jobs).then(function () {});
  }

  function refreshPlain() {
    if (!rt.key1 || !rt.priv2) return Promise.resolve();
    var jobs = db.letters.map(function (l) {
      if (rt.plain[l.id]) return null;
      return K.dualDecrypt(rt.key1, rt.priv2, l.bundle.message, K.aadMessage(l.bundle.tree, l.id))
        .then(function (txt) { rt.plain[l.id] = { ok: true, text: txt }; })
        .catch(function () {
          rt.plain[l.id] = { ok: false, err: '解密失败：需要阅读密钥和信箱钥匙同时在场' };
        });
    }).filter(Boolean);
    return Promise.all(jobs).then(function () {});
  }

  function refreshAll() {
    return refreshMeta().then(refreshPlain).then(function () { renderShell(); });
  }

  /* ------------------------------ 背景装饰 ------------------------------ */

  function buildStars() {
    var root = $('#stars');
    if (!root) return;
    var html = '';
    for (var i = 0; i < 46; i++) {
      var x = (Math.random() * 100).toFixed(2);
      var y = (Math.random() * 72).toFixed(2);
      var dur = (2.6 + Math.random() * 4).toFixed(2);
      var delay = (Math.random() * 5).toFixed(2);
      var size = Math.random() > 0.85 ? 2.5 : 1.6;
      html += '<i class="star" style="left:' + x + '%;top:' + y + '%;--dur:' + dur + 's;--delay:' + delay +
        's;width:' + size + 'px;height:' + size + 'px"></i>';
    }
    root.innerHTML = html;
  }

  function initSnow() {
    var canvas = $('#snow');
    if (!canvas) return;
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = 0, h = 0, flakes = [], raf = null;

    function resize() {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var count = Math.min(70, Math.max(26, Math.round(w / 16)));
      flakes = [];
      for (var i = 0; i < count; i++) {
        flakes.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: 0.7 + Math.random() * 2.1,
          vy: 0.16 + Math.random() * 0.62,
          vx: -0.12 + Math.random() * 0.24,
          p: Math.random() * Math.PI * 2,
          a: 0.25 + Math.random() * 0.55,
        });
      }
    }

    function frame() {
      if (document.hidden) { raf = null; return; }
      ctx.clearRect(0, 0, w, h);
      for (var i = 0; i < flakes.length; i++) {
        var f = flakes[i];
        f.p += 0.011;
        f.x += f.vx + Math.sin(f.p) * 0.42;
        f.y += f.vy;
        if (f.y > h + 6) { f.y = -6; f.x = Math.random() * w; }
        if (f.x > w + 6) f.x = -6;
        if (f.x < -6) f.x = w + 6;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(233,242,255,' + f.a + ')';
        ctx.fill();
      }
      raf = requestAnimationFrame(frame);
    }

    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (raf) { cancelAnimationFrame(raf); raf = null; }
      } else if (!raf) {
        frame();
      }
    });
    frame();
  }

  function buildLights() {
    var g = $('#lights');
    if (!g) return;
    var html = '';
    for (var i = 0; i < LIGHTS.length; i++) {
      var p = LIGHTS[i];
      var c = LIGHT_COLORS[i % LIGHT_COLORS.length];
      var dur = (2.4 + ((i * 7) % 30) / 10).toFixed(1);
      var delay = (((i * 13) % 40) / 10).toFixed(1);
      html += '<g class="light" style="--ldur:' + dur + 's;--ldelay:' + delay + 's">' +
        '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="9" fill="' + c + '" opacity=".16"/>' +
        '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="2.9" fill="' + c + '"/>' +
        '</g>';
    }
    g.innerHTML = html;
  }

  /* ------------------------------ 倒计时 ------------------------------ */

  function tick() {
    var p = leftParts();

    /* 时间闸门放开的那一刻：自动取用已经在页面里的阅读密钥 */
    if (rt.key1State === 'early' && p.total <= 0) {
      rt.key1State = 'placeholder';
      resolveKey1().then(function () { return refreshAll(); });
      return;
    }

    $$('[data-cd]').forEach(function (n) {
      var k = n.getAttribute('data-cd');
      n.textContent = k === 'd' ? String(p.d) : k === 'h' ? pad2(p.h) : k === 'm' ? pad2(p.m) : pad2(p.s);
    });
    $$('[data-cd-text]').forEach(function (n) { n.textContent = leftText(); });

    var clock = $('#clockText');
    if (clock) {
      if (rt.key1State === 'valid') clock.textContent = '信箱已开启';
      else if (p.total > 0) clock.textContent = p.d + ' 天 ' + pad2(p.h) + ':' + pad2(p.m) + ':' + pad2(p.s);
      else clock.textContent = '等待开信';
    }
  }

  /* ------------------------------ 顶部 ------------------------------ */

  function setTopbar() {
    var chip = $('#userChip');
    if (chip) {
      var name = db.owner ? db.owner.name : '';
      chip.hidden = !name;
      if (name) {
        $('#userChipAvatar').innerHTML = avatarHTML(name, 'ava-xs');
        $('#userChipName').textContent = name;
      }
    }
    var brand = $('#brandName');
    if (brand && C.siteName) brand.textContent = C.siteName;
  }

  /* ------------------------------ 入口页 ------------------------------ */

  function renderGate(kind) {
    var gate = $('#gate');
    var shell = $('#shell');
    if (!gate || !shell) return;
    shell.hidden = true;
    gate.hidden = false;
    gate.innerHTML = gateHTML(kind);
    setTopbar();
    if (kind === 'setup') {
      var el = $('#setupName');
      if (el) { fitNameWidth(el); el.focus(); }
    }
  }

  /** 让输入框宽度跟着内容走，好让「的信箱」紧贴在名字后面 */
  function fitNameWidth(el) {
    if (!el) return;
    var ruler = fitNameWidth.ruler;
    if (!ruler) {
      ruler = document.createElement('span');
      ruler.setAttribute('aria-hidden', 'true');
      ruler.style.cssText =
        'position:absolute;left:-9999px;top:-9999px;white-space:pre;visibility:hidden;pointer-events:none';
      document.body.appendChild(ruler);
      fitNameWidth.ruler = ruler;
    }
    var cs = window.getComputedStyle(el);
    ruler.style.fontFamily = cs.fontFamily;
    ruler.style.fontSize = cs.fontSize;
    ruler.style.fontWeight = cs.fontWeight;
    ruler.style.letterSpacing = cs.letterSpacing;
    ruler.textContent = el.value || el.placeholder || '';
    var w = 0;
    try { w = ruler.getBoundingClientRect().width; } catch (e) { w = 0; }
    if (!w) w = (el.value || el.placeholder || '').length * 16;
    el.style.width = Math.max(26, Math.ceil(w) + 3) + 'px';
  }

  function gateHTML(kind) {
    if (kind === 'import') return gateImport();
    if (kind === 'setup') return gateSetup();
    return gateStart();
  }

  function gateStart() {
    var locked = db.owner && !rt.priv2;

    /* 已经登录了信箱：不再摆「创建我的信箱」，免得误点把信箱换掉 */
    if (db.owner && rt.priv2) {
      return '' +
        '<div class="gate-card">' +
        '  <div class="gate-art">🎄</div>' +
        '  <h2 class="gate-title">' + esc(db.owner.name) + '</h2>' +
        '  <p class="gate-sub">这个信箱已经在你这台设备上了。</p>' +
        '  <div class="gate-body">' +
        '    <button type="button" class="btn btn-gold btn-block" data-act="back-mailbox">回到我的信箱</button>' +
        '    <div class="gate-or">或者</div>' +
        '    <button type="button" class="btn btn-ghost btn-block" data-act="goto-import">📥 换成另一个信箱</button>' +
        '    <p class="gate-hint">粘贴另一份备份文本，会覆盖这台设备上当前的信箱。</p>' +
        '  </div>' +
        '  <p class="gate-foot">当前信箱的钥匙只保存在这台设备上，换设备前先导出备份。</p>' +
        '</div>';
    }

    return '' +
      '<div class="gate-card">' +
      '  <div class="gate-art">🎄</div>' +
      '  <h2 class="gate-title">' + esc(C.siteName || '圣诞树信箱') + '</h2>' +
      '  <p class="gate-sub">一棵只属于你们的圣诞树。<br>写下的信会被两把钥匙锁住，圣诞夜才能打开。</p>' +
      '  <div class="gate-body">' +
      (locked
        ? '<div class="note note-warn" style="margin-bottom:16px"><span>🔒</span><span>这台设备上没有「' + esc(db.owner.name) + '」的钥匙。导入备份文本就能继续用。</span></div>'
        : '') +
      '    <button type="button" class="btn btn-gold btn-block" data-act="create-mailbox">🌲 创建我的信箱</button>' +
      '    <p class="gate-hint">程序会生成一把只属于你的钥匙，保存它，它就是你的账号。</p>' +
      '    <div class="gate-or">或者</div>' +
      '    <button type="button" class="btn btn-ghost btn-block" data-act="goto-import">📥 从文本导入信箱</button>' +
      '    <p class="gate-hint">粘贴之前导出的备份文本，把信箱和信一起搬过来。</p>' +
      '    <div class="gate-or">或者</div>' +
      '    <button type="button" class="linkbtn" data-act="guest-mode">我只想给好友写封信</button>' +
      '  </div>' +
      '  <p class="gate-foot">不用注册。钥匙、信件全部保存在本机浏览器，不会上传到任何地方。</p>' +
      '</div>';
  }

  function gateImport() {
    return '' +
      '<div class="gate-card">' +
      '  <div class="gate-art">📥</div>' +
      '  <h2 class="gate-title">从文本导入</h2>' +
      '  <p class="gate-sub">粘贴之前导出的那段备份文字；<br>或者只粘贴钥匙卡。</p>' +
      '  <div class="gate-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>备份文本</span><span class="opt">只在本机解析</span></div>' +
      '      <textarea class="textarea mono" id="importInput" placeholder="粘贴备份文字或钥匙卡…" style="min-height:130px"></textarea>' +
      '    </div>' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="do-import">导入</button>' +
      '    <div class="status" id="importStatus"></div>' +
      '    <div class="gate-or">或者</div>' +
      '    <button type="button" class="btn btn-ghost btn-block" data-act="back-start">返回</button>' +
      '  </div>' +
      '  <p class="gate-foot">导入会覆盖本机当前的信箱，请先确认已经导出旧信箱。</p>' +
      '</div>';
  }

  function gateSetup() {
    return '' +
      '<div class="gate-card">' +
      '  <div class="gate-art">🌲</div>' +
      '  <h2 class="gate-title">创建我的信箱</h2>' +
      '  <p class="gate-sub">起个名字吧，好友写信时会看到它。<br>接下来程序会生成一把只属于你的钥匙。</p>' +
      '  <div class="gate-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>信箱名称</span><span class="opt">好友写信时能看到</span></div>' +
      '      <div class="name-field">' +
      '        <input id="setupName" maxlength="12" placeholder="你的名字" autocomplete="off" spellcheck="false" autofocus>' +
      '        <span class="name-suffix">的信箱</span>' +
      '      </div>' +
      '    </div>' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="do-setup">生成我的信箱钥匙</button>' +
      '    <div class="status" id="setupStatus"></div>' +
      '    <div class="gate-or">或者</div>' +
      '    <button type="button" class="btn btn-ghost btn-block" data-act="back-start">返回</button>' +
      '  </div>' +
      '  <p class="gate-foot">下一步会把钥匙卡交给你：抄下来 / 下载，换设备时用它恢复。</p>' +
      '</div>';
  }

  /* ------------------------------ 主界面 ------------------------------ */

  function renderShell() {
    var gate = $('#gate');
    var shell = $('#shell');
    if (!gate || !shell) return;
    if (!db.owner && db.mode !== 'guest') return;
    if (db.owner && !rt.priv2) return;

    gate.hidden = true;
    gate.innerHTML = '';
    shell.hidden = false;

    setTopbar();

    var unlocked = rt.key1State === 'valid';
    document.body.classList.toggle('is-unlocked', unlocked);

    var yy = unlockDate().getFullYear();
    var eyebrow = $('.hero-eyebrow');
    if (eyebrow) {
      eyebrow.textContent = db.owner
        ? yy + ' · 冬 · 已收 ' + db.letters.length + ' 封时光信'
        : yy + ' · 冬 · 写一封时光信';
    }

    var cd = $('#countdown');
    if (cd) cd.hidden = unlocked || leftMs() <= 0;
    var note = $('#unlockNote');
    if (note) {
      note.className = 'unlock-note';
      if (unlocked) {
        note.innerHTML = '🎄 信箱已开启，树上的信都可以看了。' +
          (rt.key1FromUrl
            ? '<br><span style="color:var(--gold-deep)">提醒：这个网页地址现在带着开信的钥匙，分享给别人时请用「复制链接」。</span>'
            : '');
        note.classList.add('is-open');
      } else if (rt.key1State === 'invalid') {
        note.textContent = '⚠️ 开信的钥匙有问题：' + rt.key1Error;
      } else if (rt.key1State === 'early') {
        note.innerHTML = '🔒 开信的钥匙已经就位，<span data-cd-text></span>后自动启用。';
      } else if (leftMs() > 0) {
        note.innerHTML = db.owner
          ? '圣诞夜会公布开信的钥匙。<span data-cd-text></span>后，树上的信就能拆开。'
          : '正文被两把钥匙锁着，圣诞夜才会打开。<span data-cd-text></span>后。';
      } else {
        note.textContent = '⏳ 时间已经到了，但开信的钥匙还没挂上 —— 再等等。';
        note.classList.add('is-wait');
      }
    }

    var tag = $('#stageTag');
    if (tag) {
      tag.hidden = false;
      if (unlocked) {
        tag.className = 'stage-tag is-open';
        tag.textContent = '✨ 信箱已开启';
      } else if (leftMs() > 0) {
        tag.className = 'stage-tag';
        tag.textContent = '⏳ 时间锁 · ' + leftText();
      } else {
        tag.className = 'stage-tag';
        tag.textContent = '⏳ 等待开信的钥匙';
      }
    }

    renderLetters();
    renderPanel();
    renderHeroSub();
    tick();
  }

  function renderHeroSub() {
    var sub = $('#heroSub');
    if (!sub) return;
    if (!db.owner) {
      sub.textContent = '写完这封信，把它交给收信人，TA 会挂到自己的圣诞树上。';
    } else if (db.letters.length === 0) {
      sub.textContent = '树已经种好了。把海报发给好友，等第一封信挂上来。';
    } else {
      sub.textContent = C.tagline || '把想说的话挂上树，等圣诞夜的钟声替你拆开。';
    }
  }

  function renderLetters() {
    var layer = $('#letters');
    var hint = $('#stageHint');
    if (!layer) return;

    var sorted = db.letters.slice().sort(function (a, b) { return b.receivedAt - a.receivedAt; });
    var shown = sorted.slice(0, SLOTS.length);

    layer.innerHTML = shown.map(function (l, i) {
      var pos = SLOTS[i];
      var m = rt.meta[l.id] || { nick: '好友' };
      var st = styleById(m.style);
      var opened = rt.key1 && rt.plain[l.id] && rt.plain[l.id].ok;
      return '' +
        '<button type="button" class="ornament ' + (opened ? 'is-open' : 'is-sealed') + '"' +
        ' data-act="open-letter" data-id="' + esc(l.id) + '"' +
        ' style="left:' + pos[0] + '%;top:' + pos[1] + '%;--in-delay:' + (i * 0.07) + 's;--swing-delay:' + (i * 0.4) + 's"' +
        ' title="' + esc(m.nick) + ' 的信 · ' + esc(st.name) + '">' +
        '  <span class="ornament-thread"></span>' +
        '  <span class="ornament-body sc-' + st.id + '">' +
        '    <span class="ornament-flap"></span>' +
        '    <span class="ornament-icon">' + st.icon + '</span>' +
        '    <span class="ornament-badge">' + (opened ? '✉️' : '🔒') + '</span>' +
        '  </span>' +
        '</button>';
    }).join('');

    if (hint) {
      if (!db.owner) {
        hint.innerHTML = rt.share && rt.share.label
          ? '这棵树属于 <b>' + esc(rt.share.label) + '</b>，你的信会挂上去'
          : '这棵树属于你的好友，你的信会挂上去';
      } else {
        hint.innerHTML = '树上挂着 <b>' + shown.length + '</b> 封信' +
          (db.letters.length > shown.length ? '（还有 ' + (db.letters.length - shown.length) + ' 封在下面的列表里）' : '');
      }
    }
  }

  /* ------------------------------ 面板 ------------------------------ */

  function renderPanel() {
    var panel = $('#panel');
    if (!panel) return;
    var html = '';
    if (db.owner) html += receiveCard();
    else html += guestCard();
    html += writeCard();
    html += sentCard();
    if (db.owner) {
      html += listCard();
      html += accountCard();
    }
    panel.innerHTML = html;
    setTimeout(function () {
      if (!rt.share && ($('#shareInput') || {}).value) readShareInput();
      else renderShareStatus();
    }, 0);
  }

  /** 访客：还没建信箱时，顶部给一个入口 */
  function guestCard() {
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">🎄</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">你也想要一棵树？</h2>' +
      '      <p class="card-desc">创建信箱后会给你一把钥匙，好友就能往你的树上挂信。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="card-foot" style="margin-top:0">' +
      '      <button type="button" class="btn btn-gold btn-sm" data-act="create-mailbox">创建信箱</button>' +
      '      <button type="button" class="btn btn-sm" data-act="goto-import">从文本导入</button>' +
      '    </div>' +
      '  </div>' +
      '</article>';
  }

  function writeCard() {
    var d = rt.draft || {};
    var shareVal = rt.share ? (rt.shareCodeText || '') : (rt.pendingShare || d.shareInput || '');
    var nickVal = d.nick || '';
    var contactVal = d.contact || '';
    var msgVal = d.msg || '';
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">💌</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">写一封信</h2>' +
      '      <p class="card-desc">把好友发来的邀请粘贴进来，写下留言；署名和正文都会锁给收信人。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>收信人</span><span class="opt">粘贴好友发来的邀请</span></div>' +
      '      <input class="input mono" id="shareInput" placeholder="粘贴好友发来的链接或邀请码" value="' + esc(shareVal) + '" autocomplete="off" spellcheck="false">' +
      '      <div class="status" id="shareStatus"></div>' +
      '    </div>' +
      '    <div class="field">' +
      '      <div class="field-label"><span>署名</span><span class="opt">只有收信人能看</span></div>' +
      '      <input class="input" id="nickInput2" maxlength="16" placeholder="你的昵称" value="' + esc(nickVal) + '" autocomplete="off">' +
      '    </div>' +
      '    <div class="field">' +
      '      <div class="field-label"><span>联系方式</span><span class="opt">选填，方便 TA 找到你</span></div>' +
      '      <input class="input" id="contactInput" maxlength="32" placeholder="手机号 / 邮箱 / 其他，选填" value="' + esc(contactVal) + '" autocomplete="off">' +
      '    </div>' +
      styleField() +
      '    <div class="field">' +
      '      <div class="field-label"><span>留言正文</span><span class="counter" id="msgCounter">' + msgVal.length + ' / ' + MAX_MSG + '</span></div>' +
      '      <textarea class="textarea letter-input" id="msgInput" maxlength="' + MAX_MSG + '" placeholder="写下想对 TA 说的话……&#10;只有收信人，在圣诞夜，才能打开。">' + esc(msgVal) + '</textarea>' +
      '    </div>' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="do-seal">🔒 封存这封信</button>' +
      '    <div class="status" id="sealStatus"></div>' +
      '    <p class="draft-hint" id="draftHint">' + draftHintText() + '</p>' +
      '  </div>' +
      '</article>';
  }

  /* ------------------------------ 草稿（写信记录） ------------------------------ */

  var DRAFT_KEY = 'cmb.draft.v1';

  function loadDraft() {
    try {
      var raw = localStorage.getItem(DRAFT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function draftHintText() {
    var d = rt.draft;
    if (!d || (!d.msg && !d.nick && !d.shareInput)) return '';
    return '草稿已自动保存到本机' + (d.at ? ' · ' + fmtDate(d.at) : '') + '，关掉页面也不会丢';
  }

  function saveDraft() {
    var share = ($('#shareInput') || {}).value || '';
    var nick = ($('#nickInput2') || {}).value || '';
    var contact = ($('#contactInput') || {}).value || '';
    var msg = ($('#msgInput') || {}).value || '';
    if (!share.trim() && !nick.trim() && !contact.trim() && !msg.trim()) {
      rt.draft = null;
      try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
      var h0 = $('#draftHint');
      if (h0) h0.textContent = '';
      return;
    }
    rt.draft = {
      shareInput: share,
      nick: nick,
      contact: contact,
      msg: msg,
      style: rt.letterStyle || 'plain',
      at: Date.now(),
    };
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(rt.draft)); } catch (e) { /* ignore */ }
    var h = $('#draftHint');
    if (h) h.textContent = draftHintText();
  }

  function clearDraft() {
    rt.draft = null;
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
  }

  function scheduleDraft() {
    clearTimeout(rt.draftTimer);
    rt.draftTimer = setTimeout(saveDraft, 350);
  }

  /* ------------------------------ 信封样式 ------------------------------ */

  var STYLES = [
    { id: 'plain', name: '素白', icon: '✉️' },
    { id: 'tree', name: '圣诞树', icon: '🎄' },
    { id: 'snow', name: '初雪', icon: '❄️' },
    { id: 'gift', name: '礼物', icon: '🎁' },
    { id: 'reindeer', name: '驯鹿', icon: '🦌' },
    { id: 'bell', name: '铃铛', icon: '🔔' },
  ];

  function styleById(id) {
    for (var i = 0; i < STYLES.length; i++) if (STYLES[i].id === id) return STYLES[i];
    return STYLES[0];
  }

  function styleField() {
    var cur = rt.letterStyle || 'plain';
    return '' +
      '    <div class="field">' +
      '      <div class="field-label"><span>信封样式</span><span class="opt">收信人打开时看到</span></div>' +
      '      <div class="style-grid" id="styleGrid">' +
      STYLES.map(function (s) {
        return '' +
          '<button type="button" class="style-chip' + (s.id === cur ? ' is-on' : '') + '"' +
          ' data-act="pick-style" data-style="' + s.id + '" aria-pressed="' + (s.id === cur) + '">' +
          '  <span class="sc-prev sc-' + s.id + '"><i>' + s.icon + '</i></span>' +
          '  <span class="sc-name">' + s.name + '</span>' +
          '</button>';
      }).join('') +
      '      </div>' +
      '    </div>' +
      '';
  }

  function pickStyle(id) {
    rt.letterStyle = id;
    scheduleDraft();
    var grid = $('#styleGrid');
    if (!grid) return;
    $$('.style-chip', grid).forEach(function (el) {
      var on = el.getAttribute('data-style') === id;
      el.classList.toggle('is-on', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function receiveCard() {
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">📮</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">收信</h2>' +
      '      <p class="card-desc">导出一张带二维码的海报发给好友，TA 扫码就能写给你；收到转发来的文字，粘贴到下面挂上树。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="make-poster">🎄 导出分享海报</button>' +
      '    <p class="gate-hint" style="margin-top:10px">海报里有二维码，保存后发微信即可。' +
      '      <button type="button" class="linkbtn" data-act="copy-share-link">复制链接</button></p>' +
      '    <div class="qr-sep"></div>' +
      '    <div class="field">' +
      '      <div class="field-label"><span>好友转发来的信件</span></div>' +
      '      <textarea class="textarea mono" id="receiveInput" placeholder="把好友发来的整段文字粘贴到这里……" style="min-height:120px"></textarea>' +
      '    </div>' +
      '    <button type="button" class="btn btn-green btn-block" data-act="do-receive">检验并挂上圣诞树</button>' +
      '    <div class="status" id="receiveStatus"></div>' +
      '  </div>' +
      '</article>';
  }

  /** 生成分享海报，弹层里预览 + 保存 */
  function openPoster() {
    if (!db.owner) return;
    if (!window.CMB_Poster) { toast('海报组件没加载出来，刷新试试', 'err'); return; }
    var url = K.buildShareLink(C.shareBaseUrl || location.href, db.owner.shareCode);
    var canvas = window.CMB_Poster.render({
      name: db.owner.name,
      fp: fmtFp(db.owner.fp),
      url: url,
    });
    if (!canvas) { toast('链接太长，二维码放不下，请用「复制链接」', 'err'); return; }

    var dataUrl;
    try {
      dataUrl = canvas.toDataURL('image/png');
    } catch (e) {
      toast('导出失败，可能是浏览器限制', 'err');
      return;
    }
    rt.posterData = dataUrl;

    openModal(
      '<div class="poster-wrap"><img id="posterImg" src="' + dataUrl + '" alt="分享海报"></div>' +
      '<div class="card-foot" style="margin-top:16px">' +
      '  <button type="button" class="btn btn-gold" data-act="download-poster">保存图片</button>' +
      '  <button type="button" class="btn" data-act="copy-share-link">复制链接</button>' +
      '</div>' +
      '<p style="margin:14px 0 0;font-size:12px;color:var(--dim);line-height:1.8;text-align:center">' +
      '手机上可以长按图片保存；电脑上点「保存图片」下载 PNG。</p>',
      { title: '分享海报', autofocus: false }
    );
  }

  function downloadPoster() {
    if (!rt.posterData) return;
    var a = document.createElement('a');
    a.href = rt.posterData;
    a.download = '圣诞树信箱-海报-' + new Date().toISOString().slice(0, 10) + '.png';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast('海报已保存', 'ok');
  }

  function listCard() {
    var items = db.letters.slice().sort(function (a, b) { return b.receivedAt - a.receivedAt; });
    var body;
    if (!items.length) {
      body = '<div class="empty"><span class="big">🎄</span>树上还空着。<br>把上面的海报发给好友，第一封信就会挂在这里。</div>';
    } else {
      body = '<ul class="letter-list">' + items.map(function (l) {
        var m = rt.meta[l.id] || { nick: '好友', contact: '' };
        var p = rt.plain[l.id];
        var opened = p && p.ok;
        var bad = m.ok === false;
        var badge = bad ? '<span class="badge badge-warn">发件人未知</span>'
          : opened ? '<span class="badge badge-open">已开启</span>'
            : '<span class="badge badge-lock">🔒 未开启</span>';
        return '' +
          '<li class="letter-item">' +
          '  <button type="button" class="letter-row" data-act="open-letter" data-id="' + esc(l.id) + '">' +
          '    ' + avatarHTML(m.nick, 'ava-md') +
          '    <span class="letter-main">' +
          '      <span class="letter-name">' + esc(m.nick) + '</span>' +
          '      <span class="letter-style" title="信封样式 ' + esc(styleById(m.style).name) + '">' + styleById(m.style).icon + '</span>' +
          '      <span class="letter-meta">' + esc(fmtDate(l.receivedAt)) + (m.contact ? ' · ' + esc(m.contact) : '') +
            (m.chars ? ' · ' + m.chars + ' 字' : '') + '</span>' +
          '    </span>' +
          '    ' + badge +
          '  </button>' +
          '  <button type="button" class="letter-del" data-act="del-letter" data-id="' + esc(l.id) + '" title="从树上取下">✕</button>' +
          '</li>';
      }).join('') + '</ul>';
    }
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">🌲</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">树上的信</h2>' +
      '      <p class="card-desc">共 ' + db.letters.length + ' 封。点开可以看到是谁写的，正文要等圣诞夜。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' + body + '</div>' +
      '</article>';
  }

  /** 写信记录：封存过的信，自己也能再翻出来看/复制 */
  function sentCard() {
    var items = Array.isArray(db.sent) ? db.sent : [];
    if (!items.length) return '';
    var rows = items.map(function (s, i) {
      var st = styleById(s.style);
      return '' +
        '<li class="sent-item">' +
        '  <button type="button" class="sent-row" data-act="open-sent" data-idx="' + i + '">' +
        '    <span class="sent-ico sc-' + st.id + '">' + st.icon + '</span>' +
        '    <span class="sent-main">' +
        '      <span class="sent-to">' + esc(s.to || '未署名收信人') + '</span>' +
        '      <span class="sent-meta">' + esc(fmtDate(s.at)) + ' · ' + (s.chars || 0) + ' 字</span>' +
        '    </span>' +
        '  </button>' +
        '  <button type="button" class="btn btn-sm" data-act="copy-sent" data-idx="' + i + '">复制</button>' +
        '  <button type="button" class="letter-del" data-act="del-sent" data-idx="' + i + '" title="删除">✕</button>' +
        '</li>';
    }).join('');
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">📝</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">写信记录</h2>' +
      '      <p class="card-desc">你写过什么，在这里都留了一份。点开可以再看一遍，聊天记录丢了也能再复制。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <ul class="sent-list">' + rows + '</ul>' +
      '    <p class="draft-hint">只保存在这台设备上，最多留 30 封。</p>' +
      '  </div>' +
      '</article>';
  }

  function openSent(idx) {
    var s = (db.sent || [])[Number(idx)];
    if (!s) return;
    var st = styleById(s.style);
    var hasPlain = typeof s.plain === 'string' && s.plain.length > 0;
    var paper = hasPlain
      ? '<div class="paper theme-' + st.id + '">' + esc(s.plain) +
        '<div class="seal-stamp">圣诞<br>信箱</div>' +
        '<div class="paper-mark">' + st.icon + '</div>' +
        '</div>'
      : '<div class="note"><span>📦</span><span>这条是更早的记录，只留了密文，点「复制密文」还能拿去发。</span></div>';
    var html = '' +
      '<div class="sender-line" style="margin-bottom:14px">' +
      '  ' + avatarHTML(s.to || '?', 'ava-lg') +
      '  <div style="min-width:0">' +
      '    <div class="nm">写给 ' + esc(s.to || '收信人') + '</div>' +
      '    <div class="sub"><span class="style-tag">' + st.icon + ' ' + st.name + '</span> · ' +
        esc(fmtDate(s.at)) + ' · ' + (s.chars || 0) + ' 字</div>' +
      '  </div>' +
      '</div>' +
      paper +
      '<div class="card-foot" style="margin-top:16px;justify-content:space-between">' +
      (hasPlain ? '  <button type="button" class="btn btn-gold btn-sm" data-act="copy-sent-plain" data-idx="' + Number(idx) + '">复制原文</button>' : '<span></span>') +
      '  <button type="button" class="btn btn-sm" data-act="copy-sent" data-idx="' + Number(idx) + '">复制密文</button>' +
      '  <button type="button" class="btn btn-danger btn-sm" data-act="del-sent" data-idx="' + Number(idx) + '">删除</button>' +
      '</div>' +
      '<p class="draft-hint">原文只存在这台设备上，方便你自己回看；发出去的仍是下面那段密文。</p>';
    openModal(html, { title: '写信记录', autofocus: false });
  }

  function copySent(idx) {
    var s = (db.sent || [])[Number(idx)];
    if (!s) return;
    var text = '🎄 圣诞树信箱 · 一封时光信\n' + s.text + '\n（把上面整段文字转发给收信人，TA 在圣诞夜打开）';
    copyText(text).then(function () { toast('密文已复制，可以发给收信人', 'ok'); }).catch(function (e) { toast(e.message, 'err'); });
  }

  function copySentPlain(idx) {
    var s = (db.sent || [])[Number(idx)];
    if (!s || typeof s.plain !== 'string') return;
    copyText(s.plain).then(function () { toast('原文已复制', 'ok'); }).catch(function (e) { toast(e.message, 'err'); });
  }

  function deleteSent(idx) {
    var i = Number(idx);
    if (!db.sent || !db.sent[i]) return;
    db.sent.splice(i, 1);
    saveDB();
    closeModal();
    renderShell();
    toast('已删除这条记录');
  }

  function accountCard() {
    var o = db.owner || {};
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">🗝️</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">账户与钥匙</h2>' +
      '      <p class="card-desc">钥匙只在这台设备上。换设备、清缓存前，先导出备份文本。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="kv"><span>信箱</span><span>' + esc(o.name || '--') + '</span></div>' +
      '    <div class="kv"><span>创建于</span><span>' + esc(fmtDate(o.createdAt)) + '</span></div>' +
      '    <div class="kv"><span>信件</span><span>' + db.letters.length + ' 封</span></div>' +
      '    <div class="card-foot" style="margin-top:14px">' +
      '      <button type="button" class="btn btn-gold btn-sm" data-act="export-backup">导出备份文本</button>' +
      '      <button type="button" class="btn btn-sm" data-act="show-keycard">查看钥匙卡</button>' +
      '    </div>' +
      '    <details class="sect">' +
      '      <summary>更多设置</summary>' +
      '      <div class="sect-body">' +
      '        <div class="card-foot" style="margin-top:0">' +
      '          <button type="button" class="btn btn-sm" data-act="goto-import">从文本导入</button>' +
      '          <button type="button" class="btn btn-sm" data-act="show-crypto">这是怎么做到的？</button>' +
      '          <button type="button" class="btn btn-sm" data-act="lock-device">锁定本机</button>' +
      '          <button type="button" class="btn btn-danger btn-sm" data-act="reset-owner">清空并重新开始</button>' +
      '        </div>' +
      '      </div>' +
      '    </details>' +
      '  </div>' +
      '</article>';
  }

  /* ------------------------------ 交互：创建 / 导入 ------------------------------ */

  function startCreate() {
    if (db.owner && !rt.priv2) {
      openConfirm({
        title: '这台设备上已有一个信箱',
        body: '「' + db.owner.name + '」在这台设备上被锁定了（没有钥匙）。新建会替换它，旧钥匙仍然能打开旧信箱。',
        okText: '继续创建',
      }).then(function (ok) { if (ok) renderGate('setup'); });
      return;
    }
    renderGate('setup');
  }

  function doSetup() {
    if (rt.busy) return;
    var input = String((($('#setupName') || {}).value) || '').trim();
    if (!input) { toast('给信箱起个名字吧', 'err'); return; }
    // 后面固定接「的信箱」；用户自己打了也不重复
    var base = input.replace(/的信箱$/, '').trim();
    if (!base) { toast('给信箱起个名字吧', 'err'); return; }
    var name = base + '的信箱';
    rt.busy = true;
    var btn = $('[data-act="do-setup"]');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> 正在生成强密钥…'; }

    K.generateEcdhKeyPair()
      .then(function (kp) { return K.exportPrivateJwk(kp.privateKey); })
      .then(function (priv) {
        var pub = { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y };
        return K.fingerprint(pub).then(function (fp) {
          var now = Date.now();
          db.owner = {
            name: name,
            createdAt: now,
            pub: pub,
            fp: fp,
            priv: priv,
            shareCode: K.encodeShareCode(pub, name, now),
            keyAck: false,
          };
          db.mode = 'mailbox';
          rt.priv2 = priv;
          saveDB();
          rt.busy = false;
          render();
          setTimeout(function () { openKeyCard(true); }, 320);
        });
      })
      .catch(function (e) {
        rt.busy = false;
        if (btn) { btn.disabled = false; btn.textContent = '生成我的信箱钥匙'; }
        toast((e && e.message) || '生成失败', 'err');
      });
  }

  /** 解析备份文本 / 钥匙卡，返回 Promise */
  function importPayload(text) {
    var s = String(text || '').trim();
    if (!s) return Promise.reject(new Error('先粘贴备份文本'));

    var i = s.indexOf('CMB2-BACKUP.');
    if (i >= 0) {
      var tok = s.slice(i + 12).match(/^[A-Za-z0-9_-]+/);
      if (!tok) return Promise.reject(new Error('备份文本不完整'));
      var data;
      try {
        data = JSON.parse(K.fromUtf8(K.fromB64u(tok[0])));
      } catch (e) {
        return Promise.reject(new Error('备份文本已损坏'));
      }
      if (!data || !data.priv || !data.pub || !data.priv.d) {
        return Promise.reject(new Error('备份里没有有效的钥匙'));
      }
      db.owner = {
        name: data.name || '我的信箱',
        createdAt: data.createdAt || Date.now(),
        pub: data.pub,
        fp: data.fp || '',
        priv: data.priv,
        shareCode: K.encodeShareCode(data.pub, data.name || '', data.createdAt || Date.now()),
        keyAck: true,
      };
      db.letters = Array.isArray(data.letters) ? data.letters : [];
      db.mode = 'mailbox';
      rt.priv2 = db.owner.priv;
      rt.meta = {};
      rt.plain = {};
      return K.fingerprint(data.pub).then(function (fp) {
        db.owner.fp = fp;
        saveDB();
        return { name: db.owner.name, letters: db.letters.length };
      });
    }

    var jwk;
    try {
      jwk = K.parsePrivateCode(s);
    } catch (e) {
      return Promise.reject(new Error('既不是备份文本，也不是钥匙卡'));
    }
    if (!jwk || !jwk.d) return Promise.reject(new Error('钥匙卡不完整'));
    var pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
    var priv = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d };
    var name = jwk.n || '我的信箱';
    return K.fingerprint(pub).then(function (fp) {
      var same = db.owner && db.owner.fp === fp;
      db.owner = {
        name: same ? db.owner.name : name,
        createdAt: jwk.c || (same ? db.owner.createdAt : Date.now()),
        pub: pub,
        fp: fp,
        priv: priv,
        shareCode: K.encodeShareCode(pub, same ? db.owner.name : name, jwk.c || Date.now()),
        keyAck: true,
      };
      if (!same) db.letters = [];
      db.mode = 'mailbox';
      rt.priv2 = priv;
      rt.meta = {};
      rt.plain = {};
      saveDB();
      return { name: db.owner.name, letters: db.letters.length };
    });
  }

  function doImport() {
    var val = String((($('#importInput') || {}).value) || '');
    var st = $('#importStatus');
    if (st) { st.className = 'status'; st.innerHTML = '<span class="spinner"></span> 正在解析…'; }
    importPayload(val)
      .then(function (res) {
        render();
        refreshAll().then(function () {
          toast('已导入「' + res.name + '」，' + res.letters + ' 封信', 'ok');
          var s2 = $('#importStatus');
          if (s2) { s2.className = 'status ok'; s2.textContent = '✓ 导入成功'; }
        });
      })
      .catch(function (e) {
        if (st) { st.className = 'status err'; st.textContent = '✕ ' + (e.message || '导入失败'); }
      });
  }

  function lockDevice() {
    openConfirm({
      title: '锁定这台设备？',
      body: '会从浏览器里删掉信箱钥匙的副本（信件密文保留）。下次需要粘贴备份文本才能打开。适合共用电脑时使用。',
      okText: '锁定',
      danger: true,
    }).then(function (ok) {
      if (!ok) return;
      if (db.owner) db.owner.priv = null;
      rt.priv2 = null;
      rt.meta = {};
      rt.plain = {};
      saveDB();
      render();
      toast('已锁定，本机不再保存钥匙');
    });
  }

  /* ------------------------------ 交互：钥匙卡 ------------------------------ */

  function keyCardCode() {
    if (!rt.priv2) return '';
    return K.encodePrivateCode(rt.priv2, 2, {
      nickname: db.owner ? db.owner.name : '',
      createdAt: db.owner ? db.owner.createdAt : Date.now(),
    });
  }

  function openKeyCard(force) {
    var code = keyCardCode();
    if (!code) { toast('先导入钥匙卡', 'err'); return; }
    rt.keyCardText = code;
    var html = '' +
      '<div class="keycard">' +
      '  <div class="keycard-head">' +
      '    <div class="keycard-icon">🗝️</div>' +
      '    <div>' +
      '      <b>你的信箱钥匙</b>' +
      '      <span>高强度密钥</span>' +
      '    </div>' +
      '  </div>' +
      '  <pre class="keycard-code" id="keycardCode">' + esc(code) + '</pre>' +
      '  <div class="keycard-foot">' +
      '    <button type="button" class="btn btn-sm" data-act="copy-keycard">复制钥匙</button>' +
      '    <button type="button" class="btn btn-sm" data-act="download-keycard">下载钥匙卡</button>' +
      '  </div>' +
      '</div>' +
      '<div class="note note-warn" style="margin-top:16px"><span>⚠️</span><span>这把钥匙不经过任何口令派生，<b>没有可被爆破的密码</b>；代价是<b>丢了就找不回</b>。请抄在纸上或存进离线文件。</span></div>' +
      (force
        ? '<label class="checkline" style="margin-top:16px"><input type="checkbox" id="keyAck"><span>我已经把钥匙卡保存好了</span></label>' +
          '<div class="card-foot" style="justify-content:flex-end;margin-top:8px">' +
          '  <button type="button" class="btn btn-gold" data-act="key-done" disabled id="keyDoneBtn">进入我的圣诞树</button>' +
          '</div>'
        : '');
    openModal(html, { title: force ? '开户成功 · 请保存钥匙' : '信箱钥匙卡', closable: !force });
    if (force) {
      setTimeout(function () {
        var c = $('#keyAck');
        if (c) c.addEventListener('change', function () {
          var b = $('#keyDoneBtn');
          if (b) b.disabled = !c.checked;
        });
      }, 0);
    }
  }

  function downloadKeyCard() {
    var code = rt.keyCardText || keyCardCode();
    if (!code) return;
    var text = [
      '# 圣诞树信箱 · 信箱钥匙卡（密钥2）',
      '# 生成时间：' + new Date().toISOString(),
      '# 用途：换设备 / 清缓存后，粘贴到「用钥匙卡打开」即可恢复信箱。',
      '# 警告：这把钥匙能解开好友的署名和留言正文，不要发给任何人。',
      '',
      code,
      '',
    ].join('\n');
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '圣诞树信箱-钥匙卡.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
    toast('钥匙卡已下载，请离线保存', 'ok');
  }

  /* ------------------------------ 交互：收信 ------------------------------ */

  function doReceive() {
    var ta = $('#receiveInput');
    var status = $('#receiveStatus');
    var text = ta ? ta.value : '';
    if (!String(text).trim()) { toast('先把好友发来的文字粘贴进来', 'err'); return; }
    if (status) status.innerHTML = '<span class="spinner"></span> 正在检验信件…';

    receiveLetter(text)
      .then(function (letter) {
        if (ta) ta.value = '';
        return refreshAll().then(function () {
          var st = $('#receiveStatus');
          if (st) {
            st.className = 'status ok';
            st.textContent = '✓ 检验通过，已经挂上圣诞树';
          }
          toast('信挂上树了 · 来自 ' + ((rt.meta[letter.id] && rt.meta[letter.id].nick) || '好友'), 'ok');
        });
      })
      .catch(function (e) {
        if (status) {
          status.className = 'status err';
          status.textContent = '✕ ' + ((e && e.message) || '信件无效');
        }
      });
  }

  function receiveLetter(text) {
    return Promise.resolve().then(function () {
      var b = K.decodeLetter(text);
      if (!b || b.v !== 3 || b.t !== 'letter') throw new Error('信件版本不对，可能不是本页面生成的');
      if (!b.id || !b.tree || !b.account || !b.message || !b.sentAt) throw new Error('信件内容不完整');
      return K.fingerprint(db.owner.pub).then(function (fp) {
        if (b.tree !== fp) throw new Error('这封信不是寄给这个信箱的（收信人指纹不符）');
        if (db.letters.some(function (x) { return x.id === b.id; })) throw new Error('这封信已经挂在树上了');
        var verify = b.senderPub && b.sig
          ? K.verify(b.senderPub, K.canonicalForSign(b), b.sig)
          : Promise.resolve(false);
        return verify.then(function (ok) {
          if (b.senderPub && b.sig && !ok) throw new Error('签名校验失败：这封信在途中被改动过');
          var letter = { id: b.id, bundle: b, receivedAt: Date.now(), verified: !!ok };
          db.letters.push(letter);
          saveDB();
          return letter;
        });
      });
    });
  }

  function deleteLetter(id) {
    openConfirm({
      title: '从树上取下这封信？',
      body: '取下后这封信会从本机删除。如果好友还留着转发文本，可以重新粘贴挂上。',
      okText: '取下',
      danger: true,
    }).then(function (ok) {
      if (!ok) return;
      db.letters = db.letters.filter(function (l) { return l.id !== id; });
      delete rt.meta[id];
      delete rt.plain[id];
      saveDB();
      closeModal();
      renderShell();
      toast('已经从树上取下');
    });
  }

  /* ------------------------------ 交互：写信 ------------------------------ */

  function readShareInput() {
    var inp = $('#shareInput');
    if (!inp) return;
    var val = String(inp.value || '').trim();
    if (!val) { rt.share = null; renderShareStatus(); return; }
    try {
      var dec = K.decodeShareCode(val);
      K.fingerprint(dec.pub).then(function (fp) {
        rt.share = {
          pub: dec.pub,
          fp: fp,
          label: dec.label || '',
          createdAt: dec.createdAt || 0,
          raw: val,
        };
        rt.shareCodeText = val;
        renderShareStatus();
      });
    } catch (e) {
      rt.share = null;
      var s = $('#shareStatus');
      if (s) { s.className = 'status err'; s.textContent = '✕ ' + e.message; }
    }
  }

  function renderShareStatus() {
    var s = $('#shareStatus');
    if (!s) return;
    if (!rt.share) { s.className = 'status'; s.textContent = ''; return; }
    s.className = 'status ok';
    s.innerHTML = '✓ 收信人 <b>' + esc(rt.share.label || '（未署名）') + '</b>' +
      (rt.share.createdAt ? ' · 建于 ' + esc(fmtDate(rt.share.createdAt)) : '');
  }

  function doSeal() {
    if (rt.busy) return;
    var status = $('#sealStatus');
    var text = String((($('#msgInput') || {}).value) || '');
    var nick = String((($('#nickInput2') || {}).value) || '').trim();
    var contact = String((($('#contactInput') || {}).value) || '').trim();

    if (!rt.share) { toast('先粘贴好友发来的邀请', 'err'); return; }
    if (!rt.pub1) { toast('这个网页还没配置好，暂时无法写信', 'err'); return; }
    if (!nick) { toast('写个署名吧', 'err'); return; }
    if (!text.trim()) { toast('还没写内容呢', 'err'); return; }
    if (text.length > MAX_MSG) { toast('太长了，最多 ' + MAX_MSG + ' 字', 'err'); return; }

    rt.busy = true;
    if (status) status.innerHTML = '<span class="spinner"></span> 正在用两把钥匙上锁…';
    var btn = $('[data-act="do-seal"]');
    if (btn) btn.disabled = true;

    var id = K.uid();
    var share = rt.share;
    var account = {
      nickname: nick,
      contact: contact,
      style: styleById(rt.letterStyle).id,
      chars: text.length,
      ts: Date.now(),
    };
    var bundle;

    K.fingerprint(share.pub)
      .then(function (treeFp) {
        return K.eciesEncrypt(share.pub, JSON.stringify(account), K.aadAccount(treeFp, id))
          .then(function (accCt) {
            return K.dualEncrypt(rt.pub1, share.pub, text, K.aadMessage(treeFp, id))
              .then(function (msgCt) {
                return { treeFp: treeFp, accCt: accCt, msgCt: msgCt };
              });
          });
      })
      .then(function (r) {
        return ensureSignKey().then(function (signKey) {
          bundle = {
            v: 3,
            t: 'letter',
            id: id,
            tree: r.treeFp,
            sentAt: Date.now(),
            senderPub: db.friend.sign.pub,
            account: r.accCt,
            message: r.msgCt,
          };
          return K.sign(signKey, K.canonicalForSign(bundle));
        });
      })
      .then(function (sig) {
        bundle.sig = sig;
        var body = K.encodeLetter(bundle);
        rt.sealedText = '🎄 圣诞树信箱 · 一封时光信\n' + body + '\n（把上面整段文字转发给收信人，TA 在圣诞夜打开）';
        /* 记一笔「写过什么」，丢了也能从这里再复制一份 */
        db.sent = Array.isArray(db.sent) ? db.sent : [];
        db.sent.unshift({
          id: id,
          at: Date.now(),
          to: share.label || '',
          style: styleById(rt.letterStyle).id,
          chars: text.length,
          plain: text,
          text: body,
        });
        if (db.sent.length > 30) db.sent.length = 30;
        clearDraft();
        saveDB();
        rt.busy = false;
        renderShell();
        setTimeout(openSealedModal, 260);
        copyText(rt.sealedText).then(function () {
          toast('全文已复制，直接粘给 TA 就好', 'ok');
        }).catch(function () {});
      })
      .catch(function (e) {
        rt.busy = false;
        if (status) { status.className = 'status err'; status.textContent = '✕ ' + ((e && e.message) || '封存失败'); }
        var b2 = $('[data-act="do-seal"]');
        if (b2) b2.disabled = false;
      });
  }

  function ensureSignKey() {
    if (!db.friend) db.friend = {};
    if (!db.friend.sign) {
      return K.generateSignKeyPair()
        .then(function (kp) { return K.exportPrivateJwk(kp.privateKey); })
        .then(function (priv) {
          var pub = { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y };
          return K.fingerprint(pub).then(function (fp) {
            db.friend.sign = { priv: priv, pub: pub, fp: fp };
            saveDB();
            return K.importSignPrivateJwk(priv);
          });
        });
    }
    return K.importSignPrivateJwk(db.friend.sign.priv);
  }

  /* ------------------------------ 弹层 ------------------------------ */

  function openModal(html, opts) {
    opts = opts || {};
    var root = $('#modalRoot');
    if (!root) return;
    root.innerHTML = '' +
      '<div class="modal-backdrop" data-act="backdrop">' +
      '  <div class="modal" role="dialog" aria-modal="true">' +
      '    <div class="modal-head">' +
      '      <h3 class="modal-title">' + esc(opts.title || '') + '</h3>' +
      (opts.closable === false
        ? ''
        : '<button type="button" class="modal-close" data-act="close-modal" aria-label="关闭">✕</button>') +
      '    </div>' +
      '    <div class="modal-body">' + html + '</div>' +
      '  </div>' +
      '</div>';
    document.body.style.overflow = 'hidden';
    var first = root.querySelector('input,textarea');
    if (first && opts.autofocus !== false) setTimeout(function () { try { first.focus(); } catch (e) {} }, 60);
  }

  function closeModalDom() {
    var root = $('#modalRoot');
    if (root) root.innerHTML = '';
    document.body.style.overflow = '';
  }

  function settleModal(value) {
    var pending = rt.modalPending;
    rt.modalPending = null;
    closeModalDom();
    if (pending && pending.resolve) {
      try { pending.resolve(value); } catch (e) { /* ignore */ }
    }
  }

  function closeModal() {
    var pending = rt.modalPending;
    rt.modalPending = null;
    closeModalDom();
    if (pending && pending.resolve) {
      try { pending.resolve(pending.cancelValue); } catch (e) { /* ignore */ }
    }
  }

  function openConfirm(opts) {
    return new Promise(function (resolve) {
      rt.modalPending = { resolve: resolve, cancelValue: false };
      var html = '' +
        '<p style="margin:0 0 18px;font-size:13.5px;line-height:1.85;color:var(--muted)">' + esc(opts.body || '') + '</p>' +
        '<div class="card-foot" style="justify-content:flex-end;margin-top:0">' +
        '  <button type="button" class="btn" data-act="confirm-no">取消</button>' +
        '  <button type="button" class="btn ' + (opts.danger ? 'btn-danger' : 'btn-gold') + '" data-act="confirm-yes">' + esc(opts.okText || '确定') + '</button>' +
        '</div>';
      openModal(html, { title: opts.title || '确认', autofocus: false });
    });
  }

  function openPrompt(opts) {
    return new Promise(function (resolve) {
      rt.modalPending = { resolve: resolve, cancelValue: '' };
      var field = opts.multiline
        ? '<textarea class="textarea mono" id="promptInput" placeholder="' + esc(opts.placeholder || '') + '"></textarea>'
        : '<input class="input" id="promptInput" placeholder="' + esc(opts.placeholder || '') + '" value="' + esc(opts.value || '') + '">';
      var html = '' +
        '<div class="field"><div class="field-label"><span>' + esc(opts.label || '') + '</span></div>' + field + '</div>' +
        '<div class="card-foot" style="justify-content:flex-end;margin-top:16px">' +
        '  <button type="button" class="btn" data-act="prompt-no">取消</button>' +
        '  <button type="button" class="btn btn-gold" data-act="prompt-yes">' + esc(opts.okText || '确定') + '</button>' +
        '</div>';
      openModal(html, { title: opts.title || '' });
    });
  }

  function openLetter(id) {
    var letter = db.letters.filter(function (l) { return l.id === id; })[0];
    if (!letter) return;
    var m = rt.meta[id] || { nick: '好友', contact: '' };
    var p = rt.plain[id];
    var opened = p && p.ok;
    var b = letter.bundle;

    var style = styleById(m.style);
    var sender =
      '<div class="sender-line">' +
      '  ' + avatarHTML(m.nick, 'ava-lg') +
      '  <div style="min-width:0">' +
      '    <div class="nm">' + esc(m.nick) + '</div>' +
      '    <div class="sub">' +
      '      <span class="style-tag">' + style.icon + ' ' + style.name + '</span>' +
      (m.contact ? ' · ' + esc(m.contact) : '') +
      ' · ' + esc(fmtDate(b.sentAt)) +
      '    </div>' +
      '  </div>' +
      '</div>';

    var body;
    if (opened) {
      body = sender +
        '<div class="paper theme-' + style.id + '">' + esc(p.text) +
        '  <div class="seal-stamp">圣诞<br>信箱</div>' +
        '  <div class="paper-mark">' + style.icon + '</div>' +
        '</div>' +
        '<div class="paper-footer">' +
        '  <span>签名 ' + esc(String(b.sig || '').slice(0, 12)) + '</span>' +
        '  <span>' + (letter.verified ? '✓ 签名已验证' : '· 无签名') + '</span>' +
        '</div>';
    } else if (p && !p.ok) {
      body = sender +
        '<div class="note note-warn"><span>⚠️</span><span>' + esc(p.err) + '</span></div>';
    } else {
      body = sender +
        '<div class="envelope-closed theme-' + style.id + '">' +
        '  <div class="wax">' + style.icon + '</div>' +
        '  <h3>这封信被时间锁住了</h3>' +
        '  <p class="lv-sub">这封信是写给收信人的，<br>要等到圣诞夜，并且只有 TA 能打开。</p>' +
        '  <div class="cd-inline">' +
        '    <span data-cd="d">--</span> 天 ' +
        '    <span data-cd="h">--</span> : <span data-cd="m">--</span> : <span data-cd="s">--</span>' +
        '  </div>' +
        (m.chars ? '  <p class="lv-chars">这封信有 <b>' + m.chars + '</b> 字</p>' : '') +
        '</div>' +
        '<div class="note" style="margin-top:14px"><span>🔐</span><span>现在能看到的只有<b>发信人的署名和信封样式</b>。</span></div>';
    }

    var foot =
      '<div class="card-foot" style="justify-content:space-between;margin-top:18px">' +
      '  <button type="button" class="btn btn-sm" data-act="show-crypto">这是怎么做到的？</button>' +
      '  <button type="button" class="btn btn-danger btn-sm" data-act="del-letter" data-id="' + esc(id) + '">从树上取下</button>' +
      '</div>';

    openModal('<div class="letter-view">' + body + foot + '</div>', { title: '树上的信', autofocus: false });
    tick();
  }

  function openSealedModal() {
    openModal(
      '<div class="note note-ok" style="margin-bottom:14px"><span>✓</span><span>封好了。把下面这段文字发给收信人，TA 在圣诞夜打开。</span></div>' +
      '<pre class="out-text" id="sealedOutModal">' + esc(rt.sealedText) + '</pre>' +
      '<div class="card-foot" style="margin-top:14px">' +
      '  <button type="button" class="btn btn-gold btn-block" data-act="copy-letter">复制全文</button>' +
      '</div>' +
      '<p style="margin:14px 0 0;font-size:12px;color:var(--dim);line-height:1.8;text-align:center">复制后直接粘贴到聊天窗口发给收信人即可。<br>文字很长是正常的，里面全是密文。</p>',
      { title: '信已封好', autofocus: false }
    );
  }

  function showShareHint() {
    openModal(
      '<div class="note" style="margin-bottom:14px"><span>💡</span><span>邀请链接公开也不会泄露任何内容。但请别发到公开群里，否则陌生人也能给这棵树写信。</span></div>' +
      '<ol style="margin:0;padding-left:20px;font-size:13px;line-height:2;color:var(--muted)">' +
      '<li>点「导出分享海报」，保存图片后发给好友；</li>' +
      '<li>好友扫码（或打开你复制的链接），写下留言；</li>' +
      '<li>好友会得到一段「时光信」文字，转发给你；</li>' +
      '<li>你粘贴到「收信」，信就挂上树了。</li>' +
      '</ol>',
      { title: '怎么发给好友', autofocus: false }
    );
  }

  /* ------------------------------ 技术说明（给好奇的人） ------------------------------ */

  function showCrypto() {
    var h = function (t) { return '<h4 class="crypto-h">' + t + '</h4>'; };
    var p = function (t) { return '<p class="crypto-p">' + t + '</p>'; };
    var code = function (t) { return '<code class="crypto-code">' + esc(t) + '</code>'; };

    openModal(
      '<div class="note" style="margin-bottom:16px"><span>🧩</span><span>这一页是给好奇的人看的。用不到也没关系 —— 点前面那些按钮就够了。</span></div>' +
      '<div class="crypto-body">' +

      h('一句话') +
      p('这个网页没有任何后端。所有加解密都在你的浏览器里用 WebCrypto 完成，信件是一段密文，靠聊天软件转发。') +

      h('1 · 两把钥匙') +
      p('信箱钥匙（密钥2）：创建信箱时由程序生成一对 P-256 密钥，私钥以「钥匙卡」（' + code('CMB2-K2.') + ' 开头）交给你。它同时是账号和收信密钥，没有口令派生，所以也没有可被爆破的密码 —— 代价是丢了找不回。') +
      p('留言密钥（密钥1）：公钥1 写在 ' + code('assets/config.js') + ' 里，只能上锁；私钥1 平时是占位符，圣诞夜才公布（改配置，或访问 ' + code('#k1=CMB2-K1.…') + '）。') +

      h('2 · 为什么两把钥匙缺一不可') +
      p('正文不是「加密两次」，而是一次加密、两把钥匙共同参与：' +
        '<br>· 寄信端：临时密钥 A × 公钥1 → sharedA；临时密钥 B × 公钥2 → sharedB；' +
        '<br>· ' + code('HKDF-SHA256(sharedA‖sharedB)') + ' → 一把 AES-256-GCM 密钥 → 加密正文。' +
        '<br>读信时要重新算出同一段 HKDF 输入，缺私钥1 或私钥2 都算不出来。') +
      p('所以圣诞夜公开私钥1 之后，别人仍然没有收信人的私钥2，读不到信；而收信人两把都有，全部能读。') +

      h('3 · 防篡改') +
      p('密文用 AES-GCM，附带 AAD：' + code('cmb/message/v1|<收信人指纹>|<信件id>') + '。密文被改一个字节、或被塞给另一个信箱，校验直接失败。') +
      p('整封信还会用寄信设备的临时 ECDSA P-256 密钥签名（' + code('CMB2-LETTER.') + ' v3 里的 ' + code('sig') + '），收信人用信里带的公钥离线验签，所以转述、截断、改署名都会被拒收。') +

      h('4 · 几个前缀') +
      p(code('CMB2-PUB1.') + ' 留言公钥　' + code('CMB2-K1.') + ' 留言私钥　' + code('CMB2-K2.') + ' 钥匙卡（信箱私钥）') +
      p(code('CMB2-SHARE.') + ' 分享码（公钥 + 昵称）　' + code('CMB2-LETTER.') + ' 一封信　' + code('CMB2-BACKUP.') + ' 备份（钥匙 + 全部密文）') +
      p('每个信箱还有一个「指纹」：公钥的 SHA-256 前 22 位。名字可以重名，指纹不会；海报上印的就是它，用来防止有人拿一个「名字对、公钥不对」的假分享码冒充收信人。') +

      h('5 · 时间锁有多硬') +
      p('这一版加了一道<b>时间闸门</b>：即使阅读密钥已经写进网页，只要还没到 12 月 25 日 00:00（东八区），页面也不会启用它 —— 提前部署只会看到「钥匙已就位，到点自动启用」。') +
      p('但要诚实：闸门是浏览器端判断时间的，改本机时钟或改代码就能绕过；真正「数学上到点才能解」需要可信时间源（drand / tlock 这类），本页面没有用。所以本质上仍然是<b>私钥1 在圣诞夜才公布</b>。') +

      h('6 · 没有任何网络请求') +
      p('页面只有 ' + code('index.html') + ' + 4 个本地 JS/CSS 文件，打开浏览器开发者工具的 Network 面板可以看到：除了这些静态文件，没有任何请求。二维码、海报都是本机 Canvas 画的，不调用任何在线服务。') +

      '</div>' +
      '<div class="note note-warn" style="margin-top:16px"><span>⚠️</span><span>整页没有第三方库、没有统计脚本、没有 Cookie。想核对就按 F12 看源码 —— 加解密全部在 ' + code('assets/crypto.js') + '（约 600 行）。</span></div>',
      { title: '这是怎么做到的', autofocus: false }
    );
  }

  function showPrivacy() {
    openModal(
      '<div class="note note-ok" style="margin-bottom:16px"><span>🔒</span><span>这里是纯静态网页。没有账号，没有服务器，我们什么都收不到。</span></div>' +
      '<div class="crypto-body">' +
      '<h4 class="crypto-h">我们没有的东西</h4>' +
      '<p class="crypto-p">没有后端、没有数据库、没有注册登录、没有手机号/邮箱、没有 Cookie、没有统计和广告脚本、没有任何第三方请求。</p>' +
      '<h4 class="crypto-h">信在哪里</h4>' +
      '<p class="crypto-p">在你自己浏览器的 localStorage 里：钥匙、信件密文、界面设置。清除浏览器数据就全没了；想搬家就「导出备份文本」。</p>' +
      '<h4 class="crypto-h">别人能不能偷看</h4>' +
      '<p class="crypto-p">看不到。信在离开你之前就已经加密成一段谁也读不懂的文字，它靠微信/QQ 转发，不经过任何服务器。要解开它，必须同时有「圣诞夜才公布的留言私钥」和「只存在收信人设备上的信箱钥匙」—— 缺一个都不行，站长自己也不例外。</p>' +
      '<h4 class="crypto-h">你可能想问</h4>' +
      '<p class="crypto-p">· 换了浏览器信箱就空了？对，数据只在本机，用备份文本搬。<br>· 忘掉钥匙怎么办？找不回，这是没有密码可爆的代价。<br>· 网页会不会偷偷上传？F12 打开 Network 面板，只有几个静态文件。</p>' +
      '</div>' +
      '<div class="card-foot" style="margin-top:16px">' +
      '  <a class="btn btn-sm" href="privacy.html" target="_blank" rel="noopener">完整隐私说明</a>' +
      '</div>',
      { title: '隐私', autofocus: false }
    );
  }

  function openMe() {
    if (!db.owner) return;
    openModal(
      '<div class="sender-line" style="margin-bottom:16px">' +
      '  ' + avatarHTML(db.owner.name, 'ava-lg') +
      '  <div><div class="nm">' + esc(db.owner.name) + '</div>' +
      '  <div class="sub">' + db.letters.length + ' 封信</div></div>' +
      '</div>' +
      '<div class="kv"><span>信件</span><span>' + db.letters.length + ' 封</span></div>' +
      '<div class="kv"><span>创建于</span><span>' + esc(fmtDate(db.owner.createdAt)) + '</span></div>' +
      '<div class="card-foot" style="margin-top:16px">' +
      '  <button type="button" class="btn btn-sm" data-act="export-backup">导出备份文本</button>' +
      '  <button type="button" class="btn btn-sm" data-act="show-keycard">钥匙卡</button>' +
      '</div>' +
      '<div class="card-foot" style="margin-top:10px">' +
      '  <button type="button" class="btn btn-sm" data-act="goto-import">从文本导入</button>' +
      '  <button type="button" class="btn btn-danger btn-sm" data-act="reset-owner">清除本机数据</button>' +
      '</div>',
      { title: '我的信箱', autofocus: false }
    );
  }

  /* ------------------------------ 备份（纯文本） / 重置 ------------------------------ */

  function buildBackupText() {
    var payload = {
      v: 3,
      app: 'cmb-mailbox',
      name: db.owner ? db.owner.name : '',
      createdAt: db.owner ? db.owner.createdAt : 0,
      pub: db.owner ? db.owner.pub : null,
      fp: db.owner ? db.owner.fp : '',
      priv: db.owner ? db.owner.priv : null,
      letters: db.letters,
    };
    return 'CMB2-BACKUP.' + K.b64u(K.utf8(JSON.stringify(payload)));
  }

  function exportBackup() {
    if (!db.owner || !rt.priv2) { toast('先打开信箱', 'err'); return; }
    var text = buildBackupText();
    rt.backupText = text;
    var kb = (text.length / 1024).toFixed(1);
    openModal(
      '<div class="note note-warn" style="margin-bottom:14px"><span>⚠️</span><span>这段文本里有你的<b>信箱钥匙</b>和全部信件密文。存进备忘录或离线文件，别发给别人。</span></div>' +
      '<pre class="out-text" id="backupOut" style="max-height:200px">' + esc(text) + '</pre>' +
      '<div class="card-foot" style="margin-top:14px">' +
      '  <button type="button" class="btn btn-gold" data-act="copy-backup">复制全文</button>' +
      '  <button type="button" class="btn" data-act="download-backup">下载 txt</button>' +
      '</div>' +
      '<p style="margin:14px 0 0;font-size:12px;color:var(--dim);line-height:1.8">' +
      '共 ' + db.letters.length + ' 封信，约 ' + kb + ' KB。<br>' +
      '换设备时，在新页面选「从文本导入信箱」，粘贴这段文字即可全部恢复。</p>',
      { title: '导出备份文本', autofocus: false }
    );
  }

  function downloadBackup() {
    var text = rt.backupText || buildBackupText();
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '圣诞树信箱-备份-' + new Date().toISOString().slice(0, 10) + '.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    toast('已下载备份文本', 'ok');
  }

  function resetOwner() {
    openConfirm({
      title: '清空并重新开始？',
      body: '会删除本站在这台设备上的身份、信箱钥匙和全部信件，且无法恢复。建议先导出备份。',
      okText: '确认清空',
      danger: true,
    }).then(function (ok) {
      if (!ok) return;
      db = blankDB();
      rt.meta = {};
      rt.plain = {};
      rt.priv2 = null;
      rt.share = null;
      rt.sealedText = '';
      saveDB();
      render();
      toast('已经清空');
    });
  }

  /* ------------------------------ 事件 ------------------------------ */

  function onAction(act, node) {
    switch (act) {
      case 'lock-device': lockDevice(); break;
      case 'export-backup': exportBackup(); break;
      case 'copy-backup':
        copyText(rt.backupText || '').then(function () { toast('备份文本已复制', 'ok'); }).catch(function (e) { toast(e.message, 'err'); });
        break;
      case 'download-backup': downloadBackup(); break;
      case 'pick-style': pickStyle(node.getAttribute('data-style')); break;
      case 'open-sent': openSent(node.getAttribute('data-idx')); break;
      case 'copy-sent': copySent(node.getAttribute('data-idx')); break;
      case 'copy-sent-plain': copySentPlain(node.getAttribute('data-idx')); break;
      case 'del-sent': deleteSent(node.getAttribute('data-idx')); break;
      case 'make-poster': openPoster(); break;
      case 'download-poster': downloadPoster(); break;
      case 'create-mailbox': startCreate(); break;
      case 'goto-import': renderGate('import'); break;
      case 'back-mailbox': renderShell(); break;
      case 'do-import': doImport(); break;
      case 'back-start':
        if (db.owner && rt.priv2) renderShell();
        else renderGate('start');
        break;
      case 'guest-mode':
        db.mode = 'guest';
        saveDB();
        render();
        break;
      case 'do-setup': doSetup(); break;
      case 'copy-share': copyShare(); break;
      case 'copy-share-link': copyShareLink(); break;
      case 'share-hint': showShareHint(); break;
      case 'do-receive': doReceive(); break;
      case 'open-letter': openLetter(node.getAttribute('data-id')); break;
      case 'del-letter': deleteLetter(node.getAttribute('data-id')); break;
      case 'do-seal': doSeal(); break;
      case 'copy-letter':
        copyText(rt.sealedText).then(function () { toast('全文已复制', 'ok'); }).catch(function (e) { toast(e.message, 'err'); });
        break;
      case 'again-letter':
        rt.sealedText = '';
        closeModal();
        renderShell();
        break;
      case 'open-me': openMe(); break;
      case 'show-crypto': showCrypto(); break;
      case 'show-privacy': showPrivacy(); break;
      case 'close-modal': closeModal(); break;
      case 'backdrop':
        if (node.classList.contains('modal-backdrop')) closeModal();
        break;
      case 'confirm-yes': settleModal(true); break;
      case 'confirm-no': settleModal(false); break;
      case 'prompt-yes': settleModal(String((($('#promptInput') || {}).value) || '').trim()); break;
      case 'prompt-no': settleModal(''); break;
      case 'show-keycard': openKeyCard(false); break;
      case 'copy-keycard':
        copyText(rt.keyCardText).then(function () { toast('钥匙已复制', 'ok'); }).catch(function (e) { toast(e.message, 'err'); });
        break;
      case 'download-keycard': downloadKeyCard(); break;
      case 'key-done':
        closeModal();
        if (db.owner) { db.owner.keyAck = true; saveDB(); }
        refreshAll();
        toast('信箱已就绪，把海报发给好友吧', 'ok');
        break;
      case 'reset-owner': resetOwner(); break;
      default: break;
    }
  }

  function copyShare() {
    if (!db.owner) return;
    copyText(db.owner.shareCode).then(function () { toast('分享码已复制', 'ok'); }).catch(function (e) { toast(e.message, 'err'); });
  }

  function copyShareLink() {
    if (!db.owner) return;
    var base = C.shareBaseUrl || location.href;
    var link = K.buildShareLink(base, db.owner.shareCode);
    copyText(link).then(function () { toast('分享链接已复制', 'ok'); }).catch(function (e) { toast(e.message, 'err'); });
  }

  function bindEvents() {
    document.addEventListener('click', function (ev) {
      var node = ev.target.closest('[data-act]');
      if (!node) return;
      var act = node.getAttribute('data-act');
      /* 只有点到遮罩本身才算「点外面关闭」，点弹层里面的任何地方都不该关 */
      if (act === 'backdrop' && ev.target !== node) return;
      ev.preventDefault();
      onAction(act, node);
    });

    document.addEventListener('input', function (ev) {
      var t = ev.target;
      if (t.id === 'msgInput') {
        var c = $('#msgCounter');
        if (c) c.textContent = t.value.length + ' / ' + MAX_MSG;
      }
      if (t.id === 'shareInput') {
        clearTimeout(rt.shareTimer);
        rt.shareTimer = setTimeout(readShareInput, 220);
      }
      if (t.id === 'setupName') fitNameWidth(t);
      if (t.id === 'shareInput' || t.id === 'nickInput2' || t.id === 'contactInput' || t.id === 'msgInput') {
        scheduleDraft();
      }
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { closeModal(); return; }
      if (ev.key === 'Enter' && !ev.shiftKey) {
        var t = ev.target;
        if (!t || t.tagName !== 'INPUT') return;
        if (t.id === 'shareInput' || t.id === 'nickInput2') { ev.preventDefault(); readShareInput(); }
      }
    });

    window.addEventListener('hashchange', function () {
      var p = urlParams();
      if (p.get('k1') || p.get('key1')) {
        resolveKey1().then(function () { refreshAll(); });
      }
      if (p.get('s') && !db.owner) {
        rt.pendingShare = p.get('s');
        db.mode = 'guest';
        saveDB();
        render();
        setTimeout(readShareInput, 300);
      }
    });
  }

  function render() {
    if (db.owner && rt.priv2) { renderShell(); return; }
    if (!db.owner && db.mode === 'guest') { renderShell(); return; }
    renderGate('start');
  }

  /* ------------------------------ 启动 ------------------------------ */

  /* ------------------------------ 背景音乐 ------------------------------ */

  var MUSIC_KEY = 'cmb.music';

  function initMusic() {
    var btn = $('#musicBtn');
    var M = window.CMB_Music;
    if (!btn) return;
    if (!M || !M.supported()) { btn.hidden = true; return; }

    var want = 'on';
    try {
      var saved = localStorage.getItem(MUSIC_KEY);
      if (saved === 'off' || saved === 'on') want = saved;
    } catch (e) { /* ignore */ }

    function paint(on) {
      btn.classList.toggle('is-on', !!on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = on ? '关掉音乐' : '播放背景音乐';
    }

    function startMusic() {
      if (M.start()) paint(true);
      else paint(false);
    }

    paint(false);

    /* 浏览器不让自动播放：等第一次点击/按键再起 */
    var armed = want === 'on';
    function onFirst() {
      document.removeEventListener('pointerdown', onFirst, true);
      document.removeEventListener('keydown', onFirst, true);
      if (armed) startMusic();
    }
    if (armed) {
      document.addEventListener('pointerdown', onFirst, true);
      document.addEventListener('keydown', onFirst, true);
    }

    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (M.isOn()) {
        M.stop();
        paint(false);
        armed = false;
        try { localStorage.setItem(MUSIC_KEY, 'off'); } catch (e) { /* ignore */ }
      } else {
        startMusic();
        armed = true;
        try { localStorage.setItem(MUSIC_KEY, 'on'); } catch (e) { /* ignore */ }
      }
    });
  }

  function boot() {
    initMusic();
    if (!storageOK()) {
      setTimeout(function () { toast('浏览器禁用了本地存储，账户和信件将无法保存', 'err'); }, 600);
    }
    if (!K || !K.ready || !K.ready()) {
      var gate = $('#gate');
      if (gate) {
        gate.hidden = false;
        gate.innerHTML = '<div class="gate-card"><div class="gate-art">⚠️</div>' +
          '<h2 class="gate-title">这个浏览器打不开加密功能</h2>' +
          '<p class="gate-sub">请用 https:// 或 http://localhost 打开本页。部分浏览器不允许 file:// 页面使用 WebCrypto。</p></div>';
      }
      return;
    }

    buildStars();
    buildLights();
    initSnow();
    bindEvents();

    db = loadDB();
    rt.draft = loadDraft();
    if (rt.draft && rt.draft.style) rt.letterStyle = rt.draft.style;
    rt.priv2 = db.owner && db.owner.priv ? db.owner.priv : null;

    var p = urlParams();
    if (p.get('s')) {
      rt.pendingShare = p.get('s');
      if (!db.owner) db.mode = 'guest';
    }

    resolveKey1()
      .then(function () {
        return refreshAll().then(function () {
          render();
          startTicker();
          if (rt.pendingShare) setTimeout(readShareInput, 400);
        });
      })
      .catch(function (e) {
        render();
        startTicker();
        toast((e && e.message) || '初始化失败', 'err');
      });
  }

  function startTicker() {
    if (rt.tickTimer) return;
    tick();
    rt.tickTimer = setInterval(tick, 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();


