/* ==========================================================================
   圣诞树信箱 · 应用逻辑
   --------------------------------------------------------------------------
   · 登录：微信网页授权（服务端 /api/wechat 换 openid 并签名身份）
   · 信箱密钥（密钥2）：程序生成的高强度 P-256 密钥，以「钥匙卡」交给用户
   · 留言正文：用公钥1 + 公钥2 双密钥上锁，缺任何一把都解不开
   · 信件：一段可复制的文本，人工通过微信转发
   ========================================================================== */
(function () {
  'use strict';

  var C = window.CMB_CONFIG || {};
  var K = window.CMB_Crypto;
  var WX = C.wechat || {};

  var STORE_KEY = 'cmb.mailbox.v2';
  var WX_STATE_KEY = 'cmb.wx.state';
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

  /* 头像：微信头像 URL 直接显示；加载失败就退回昵称首字 */
  function avatarHTML(src, name, cls) {
    var initial = String(name || '?').trim().slice(0, 1) || '?';
    var img = src && /^https?:\/\//i.test(src)
      ? '<img src="' + esc(src) + '" alt="" referrerpolicy="no-referrer" loading="lazy" ' +
        'onerror="this.remove()">'
      : '';
    return '<span class="ava ' + (cls || '') + '"><b>' + esc(initial) + '</b>' + img + '</span>';
  }

  /* ------------------------------ 本地存储 ------------------------------ */

  function blankDB() {
    return {
      v: 2,
      createdAt: Date.now(),
      identity: null,
      role: null,
      owner: null,
      friend: null,
      letters: [],
    };
  }

  function loadDB() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return blankDB();
      var d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return blankDB();
      d.letters = Array.isArray(d.letters) ? d.letters : [];
      return d;
    } catch (e) {
      return blankDB();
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
    wxPub: null,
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
    authError: '',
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

  function verifyWx(id) {
    if (!id || !rt.wxPub) return Promise.resolve(false);
    return K.verifyIdentity(rt.wxPub, id);
  }

  function refreshMeta() {
    if (!rt.priv2) return Promise.resolve();
    var jobs = db.letters.map(function (l) {
      var cur = rt.meta[l.id];
      if (cur && (cur.ok || cur.fatal)) return null;
      return K.eciesDecrypt(rt.priv2, l.bundle.account, K.aadAccount(l.bundle.tree, l.id))
        .then(function (txt) {
          var acc = JSON.parse(txt);
          return verifyWx(acc.wx).then(function (wxOk) {
            rt.meta[l.id] = {
              ok: true,
              nick: acc.nickname || '微信好友',
              wechatId: acc.wechatId || '',
              avatar: acc.avatar || '',
              wx: acc.wx || null,
              wxOk: wxOk,
              ts: acc.ts || l.bundle.sentAt,
            };
          });
        })
        .catch(function () {
          rt.meta[l.id] = {
            ok: false, fatal: true, nick: '未知发件人', avatar: '', wechatId: '',
            wx: null, wxOk: false, err: '无法解密发件人信息',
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
    $$('[data-cd]').forEach(function (n) {
      var k = n.getAttribute('data-cd');
      n.textContent = k === 'd' ? String(p.d) : k === 'h' ? pad2(p.h) : k === 'm' ? pad2(p.m) : pad2(p.s);
    });
    $$('[data-cd-text]').forEach(function (n) { n.textContent = leftText(); });

    var clock = $('#clockText');
    if (clock) {
      if (rt.key1State === 'valid') clock.textContent = '信箱已开启';
      else if (p.total > 0) clock.textContent = p.d + ' 天 ' + pad2(p.h) + ':' + pad2(p.m) + ':' + pad2(p.s);
      else clock.textContent = '等待公布密钥';
    }
  }

  /* ------------------------------ 顶部 / 身份 ------------------------------ */

  function setTopbar() {
    var chip = $('#userChip');
    if (chip) {
      chip.hidden = !db.identity;
      if (db.identity) {
        $('#userChipAvatar').innerHTML = avatarHTML(db.identity.avatar, db.identity.displayName, 'ava-xs');
        $('#userChipName').textContent = db.identity.displayName || '我的';
      }
    }
    var brand = $('#brandName');
    if (brand && C.siteName) brand.textContent = C.siteName;
  }

  /* ------------------------------ 微信登录 ------------------------------ */

  function wxConfigured() {
    return !!(WX.enabled !== false && WX.appId);
  }

  function wxMode() {
    if (WX.mode && WX.mode !== 'auto') return WX.mode;
    return /MicroMessenger/i.test(navigator.userAgent) ? 'mp' : 'qr';
  }

  function startWechatLogin() {
    if (!wxConfigured()) { toast('还没有配置微信 AppID', 'err'); return; }
    var state = K.uid();
    try { sessionStorage.setItem(WX_STATE_KEY, state); } catch (e) { /* ignore */ }
    var mode = wxMode();
    var base = mode === 'mp'
      ? 'https://open.weixin.qq.com/connect/oauth2/authorize'
      : 'https://open.weixin.qq.com/connect/qrconnect';
    var scope = mode === 'mp' ? 'snsapi_userinfo' : 'snsapi_login';
    var redirect = location.origin + location.pathname;
    var url = base +
      '?appid=' + encodeURIComponent(WX.appId) +
      '&redirect_uri=' + encodeURIComponent(redirect) +
      '&response_type=code&scope=' + scope +
      '&state=' + encodeURIComponent(state) +
      '#wechat_redirect';
    location.href = url;
  }

  function cleanUrl() {
    try {
      history.replaceState(null, '', location.pathname + (location.hash || ''));
    } catch (e) {
      /* ignore */
    }
  }

  function handleWechatCallback() {
    var q = new URLSearchParams(location.search);
    var code = q.get('code');
    if (!code) return Promise.resolve(false);

    var state = q.get('state');
    var expect = '';
    try { expect = sessionStorage.getItem(WX_STATE_KEY) || ''; } catch (e) { expect = ''; }
    cleanUrl();

    if (expect && state !== expect) {
      rt.authError = '授权状态校验失败（state 不匹配），请重新登录。';
      return Promise.resolve(true);
    }
    try { sessionStorage.removeItem(WX_STATE_KEY); } catch (e) { /* ignore */ }

    var endpoint = WX.authEndpoint || '/api/wechat';
    return fetch(endpoint + '?code=' + encodeURIComponent(code), { credentials: 'omit' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok) {
          throw new Error((d && d.message) || '微信授权失败');
        }
        return verifyWx(d).then(function (ok) {
          db.identity = {
            displayName: d.nickname || '微信好友',
            avatar: d.avatar || '',
            wx: { v: 1, openid: d.openid, nickname: d.nickname, avatar: d.avatar, ts: d.ts, nonce: d.nonce, sig: d.sig },
            local: false,
            verified: ok,
            ts: Date.now(),
          };
          saveDB();
          if (!ok) toast('身份签名校验失败：服务器公钥可能不匹配', 'err');
          return true;
        });
      })
      .catch(function (e) {
        rt.authError = (e && e.message) || '微信授权失败';
        return true;
      });
  }

  /* ------------------------------ 门槛页 ------------------------------ */

  function renderGate(kind) {
    var gate = $('#gate');
    var shell = $('#shell');
    if (!gate || !shell) return;
    shell.hidden = true;
    gate.hidden = false;
    gate.innerHTML = gateHTML(kind);
    setTopbar();
  }

  function gateHTML(kind) {
    if (kind === 'start') return gateStart();
    if (kind === 'key-login') return gateKeyLogin();
    if (kind === 'setup') return gateSetup();
    if (kind === 'import-key') return gateImportKey();
    return '';
  }

  /** 没有登录墙：进来直接选「布置圣诞树 / 写信 / 钥匙卡登录」 */
  function gateStart() {
    var configured = wxConfigured();
    var who = db.identity && db.identity.displayName ? db.identity.displayName : '';
    var greet = who && who !== '好友'
      ? who + '，今天想做点什么？'
      : '一棵只属于你们的圣诞树。写下的信会被两把钥匙锁住，圣诞夜才能打开。';

    var wxRow = '';
    if (rt.authError) {
      wxRow = '<div class="note note-warn" style="margin-top:14px"><span>⚠️</span><span>' + esc(rt.authError) + '</span></div>';
    } else if (configured) {
      wxRow = '<p class="gate-hint" style="margin-top:16px">' +
        '<button type="button" class="linkbtn" data-act="wx-login">用微信填入昵称和头像（可选）</button></p>';
    }

    return '' +
      '<div class="gate-card">' +
      '  <div class="gate-art">🎄</div>' +
      '  <h2 class="gate-title">' + esc(C.siteName || '圣诞树信箱') + '</h2>' +
      '  <p class="gate-sub">' + esc(greet) + '</p>' +
      '  <div class="gate-body">' +
      '    <div class="role-grid">' +
      '      <button type="button" class="role-opt" data-act="pick-role" data-role="owner">' +
      '        <span class="emoji">🌲</span>' +
      '        <span class="role-text"><span class="t">布置我的圣诞树</span><span class="d">生成一把只属于你的钥匙，把分享码发给好友，收下他们的时光信。</span></span>' +
      '        <span class="arrow">›</span>' +
      '      </button>' +
      '      <button type="button" class="role-opt" data-act="pick-role" data-role="friend">' +
      '        <span class="emoji">💌</span>' +
      '        <span class="role-text"><span class="t">给好友写一封信</span><span class="d">用好友发来的分享码写信，内容只有圣诞夜、且只有 TA 能打开。</span></span>' +
      '        <span class="arrow">›</span>' +
      '      </button>' +
      '    </div>' +
      '    <div class="gate-or">或者</div>' +
      '    <button type="button" class="btn btn-ghost btn-block" data-act="goto-key-login">🗝️ 用钥匙卡登录</button>' +
      '    <p class="gate-hint">创建过信箱？钥匙卡就是你的账号，粘贴即可进入。</p>' +
      wxRow +
      '  </div>' +
      '  <p class="gate-foot">不用注册。账户、密钥、信件全部保存在本机浏览器，不会上传到任何地方。</p>' +
      '</div>';
  }

  /** 没有身份时补一个「好友」占位身份（写信时用署名覆盖） */
  function ensureIdentity(name) {
    if (db.identity) return;
    db.identity = {
      displayName: name || '好友',
      avatar: '',
      wx: null,
      local: true,
      verified: false,
      ts: Date.now(),
    };
    saveDB();
  }

  function gateKeyLogin() {
    return '' +
      '<div class="gate-card">' +
      '  <div class="gate-art">🗝️</div>' +
      '  <h2 class="gate-title">用钥匙卡登录</h2>' +
      '  <p class="gate-sub">粘贴创建信箱时保存的钥匙卡（<code>CMB2-K2.</code> 开头）。<br>钥匙卡就是你的账号 —— 不用微信，也不用口令。</p>' +
      '  <div class="gate-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>钥匙卡</span><span class="opt">只在本机校验</span></div>' +
      '      <textarea class="textarea mono" id="keyLoginInput" placeholder="CMB2-K2.……" style="min-height:110px"></textarea>' +
      '    </div>' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="do-key-login">进入我的信箱</button>' +
      '    <div class="status" id="keyLoginStatus"></div>' +
      '    <div class="gate-or">或者</div>' +
      '    <button type="button" class="btn btn-ghost btn-block" data-act="back-start">返回上一步</button>' +
      '  </div>' +
      '  <p class="gate-foot">钥匙卡丢了就进不来了，请像保管家门钥匙一样保管它。</p>' +
      '</div>';
  }

  function gateSetup() {
    var def = (db.identity ? db.identity.displayName : '') + '的信箱';
    return '' +
      '<div class="gate-card">' +
      '  <div class="gate-art">🌲</div>' +
      '  <h2 class="gate-title">种下你的圣诞树</h2>' +
      '  <p class="gate-sub">程序会生成一把 256 位高强度信箱钥匙，<br>直接交给你保管 —— 没有口令，也就没法被爆破。</p>' +
      '  <div class="gate-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>信箱名称</span><span class="opt">本机显示用</span></div>' +
      '      <input class="input" id="setupName" maxlength="20" value="' + esc(rt.gate.nick || def) + '">' +
      '    </div>' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="do-setup">生成我的信箱钥匙</button>' +
      '    <div class="status" id="setupStatus"></div>' +
      '  </div>' +
      '  <p class="gate-foot">下一步会把钥匙卡交给你：抄下来 / 存文件，换设备时用它恢复。<br>这把钥匙同时负责解开好友的署名和留言正文。</p>' +
      '</div>';
  }

  function gateImportKey() {
    return '' +
      '<div class="gate-card">' +
      '  <div class="gate-art">🗝️</div>' +
      '  <h2 class="gate-title">这个设备上没有信箱钥匙</h2>' +
      '  <p class="gate-sub">粘贴创建信箱时保存的钥匙卡（<code>CMB2-K2.</code> 开头），<br>就能重新打开「' + esc(db.owner ? db.owner.name : '你的信箱') + '」。</p>' +
      '  <div class="gate-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>钥匙卡</span><span class="opt">只在本机校验</span></div>' +
      '      <textarea class="textarea mono" id="keyInput" placeholder="CMB2-K2.……" style="min-height:96px"></textarea>' +
      '    </div>' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="import-key">用钥匙卡打开</button>' +
      '    <div class="status" id="keyStatus"></div>' +
      '    <div class="gate-or">或</div>' +
      '    <button type="button" class="btn btn-ghost btn-block" data-act="switch-role">换个身份</button>' +
      '  </div>' +
      '  <p class="gate-foot">钥匙卡在创建信箱时生成，页面里也能随时再看一次。</p>' +
      '</div>';
  }

  /* ------------------------------ 主界面 ------------------------------ */

  function renderShell() {
    var gate = $('#gate');
    var shell = $('#shell');
    if (!gate || !shell) return;
    if (!db.identity || !db.role) return;
    if (db.role === 'owner' && (!db.owner || !rt.priv2)) return;

    gate.hidden = true;
    gate.innerHTML = '';
    shell.hidden = false;

    setTopbar();

    var unlocked = rt.key1State === 'valid';
    document.body.classList.toggle('is-unlocked', unlocked);

    var yy = unlockDate().getFullYear();
    var eyebrow = $('.hero-eyebrow');
    if (eyebrow) {
      eyebrow.textContent = db.role === 'friend'
        ? yy + ' · 冬 · 写给好友的时光信'
        : yy + ' · 冬 · 已收 ' + db.letters.length + ' 封时光信';
    }

    var cd = $('#countdown');
    if (cd) cd.hidden = unlocked || leftMs() <= 0;
    var note = $('#unlockNote');
    if (note) {
      note.className = 'unlock-note';
      if (unlocked) {
        note.innerHTML = '🎄 信箱已开启：阅读密钥 + 你的信箱钥匙同时在场，树上的信才能读。' +
          (rt.key1FromUrl
            ? '<br><span style="color:var(--gold-deep)">提醒：阅读密钥在地址栏里，分享网页时请用「复制分享链接」。</span>'
            : '');
        note.classList.add('is-open');
      } else if (rt.key1State === 'invalid') {
        note.textContent = '⚠️ 阅读密钥有问题：' + rt.key1Error;
      } else if (leftMs() > 0) {
        note.innerHTML = db.role === 'friend'
          ? '收信人会在圣诞夜公布阅读密钥。<span data-cd-text></span>后，你写的信就能被拆开。'
          : '阅读密钥会在圣诞夜公布。<span data-cd-text></span>后，树上的信就能拆开。';
      } else {
        note.textContent = '⏳ 时间已经到了，但树主还没把阅读密钥挂上树 —— 再等等。';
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
        tag.textContent = '⏳ 等待公布阅读密钥';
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
    if (db.role === 'friend') {
      sub.textContent = '写完这封信，把它交给收信人，TA 会挂到自己的圣诞树上。';
    } else if (db.role === 'owner' && db.letters.length === 0) {
      sub.textContent = '树已经种好了。把分享码发给好友，等第一封信挂上来。';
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
      var m = rt.meta[l.id] || { avatar: '', nick: '好友', wxOk: false };
      var opened = rt.key1 && rt.plain[l.id] && rt.plain[l.id].ok;
      return '' +
        '<button type="button" class="ornament ' + (opened ? 'is-open' : 'is-sealed') + '"' +
        ' data-act="open-letter" data-id="' + esc(l.id) + '"' +
        ' style="left:' + pos[0] + '%;top:' + pos[1] + '%;--in-delay:' + (i * 0.07) + 's;--swing-delay:' + (i * 0.4) + 's"' +
        ' title="' + esc(m.nick) + ' 的信">' +
        '  <span class="ornament-thread"></span>' +
        '  <span class="ornament-body">' +
        '    <span class="ornament-photo">' + avatarHTML(m.avatar, m.nick, 'ava-fill') + '</span>' +
        '    <span class="ornament-badge">' + (opened ? '✉️' : '🔒') + '</span>' +
        '  </span>' +
        '</button>';
    }).join('');

    if (hint) {
      if (db.role === 'friend') {
        hint.innerHTML = db.letters.length ? '' : '这棵树属于 <b>' + esc(friendTargetName()) + '</b>，你的信会挂在这里';
      } else {
        hint.innerHTML = '树上挂着 <b>' + shown.length + '</b> 封信' +
          (db.letters.length > shown.length ? '（还有 ' + (db.letters.length - shown.length) + ' 封在下面的列表里）' : '');
      }
    }
  }

  function friendTargetName() {
    if (rt.share && rt.share.label) return rt.share.label;
    return '收信人';
  }

  /* ------------------------------ 面板 ------------------------------ */

  function renderPanel() {
    var panel = $('#panel');
    if (!panel) return;
    panel.innerHTML = db.role === 'owner' ? ownerPanelHTML() : friendPanelHTML();
    if (db.role === 'friend') {
      setTimeout(function () {
        var inp = $('#shareInput');
        if (!rt.share && inp && String(inp.value).trim()) readShareInput();
        else renderShareStatus();
      }, 0);
    }
  }

  function ownerPanelHTML() {
    return ownerShareCard() + ownerReceiveCard() + ownerListCard() + ownerAccountCard();
  }

  function wxBadge(ok) {
    return ok
      ? '<span class="badge badge-verified">✓ 微信认证</span>'
      : '<span class="badge badge-unverified">未认证</span>';
  }

  function ownerShareCard() {
    var code = db.owner ? db.owner.shareCode : '';
    var fp = db.owner ? db.owner.fp : '';
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">🔑</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">我的分享码</h2>' +
      '      <p class="card-desc">发给好友，好友就能给你写信。分享码只是公钥，谁拿到都无法偷看内容。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="share-code"><span>' + esc(code) + '</span></div>' +
      '    <div class="fp" style="margin-top:10px"><b>信箱指纹</b> ' + esc(fmtFp(fp)) + '</div>' +
      '    <div class="card-foot">' +
      '      <button type="button" class="btn btn-gold btn-sm" data-act="copy-share">复制分享码</button>' +
      '      <button type="button" class="btn btn-sm" data-act="copy-share-link">复制分享链接</button>' +
      '      <button type="button" class="btn btn-sm" data-act="share-hint">怎么发给好友？</button>' +
      '    </div>' +
      '  </div>' +
      '</article>';
  }

  function ownerReceiveCard() {
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">📮</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">收信</h2>' +
      '      <p class="card-desc">把好友发给你的整段文字粘贴进来，检验通过后就会挂上圣诞树。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>转发的信件文本</span><span class="opt">含 CMB2-LETTER</span></div>' +
      '      <textarea class="textarea mono" id="receiveInput" placeholder="把好友发来的整段文字粘贴到这里……" style="min-height:120px"></textarea>' +
      '    </div>' +
      '    <button type="button" class="btn btn-green btn-block" data-act="do-receive">检验并挂上圣诞树</button>' +
      '    <div class="status" id="receiveStatus"></div>' +
      '  </div>' +
      '</article>';
  }

  function ownerListCard() {
    var items = db.letters.slice().sort(function (a, b) { return b.receivedAt - a.receivedAt; });
    var body;
    if (!items.length) {
      body = '<div class="empty"><span class="big">🎄</span>树上还空着。<br>把上面的分享码发给好友，第一封信就会挂在这里。</div>';
    } else {
      body = '<ul class="letter-list">' + items.map(function (l) {
        var m = rt.meta[l.id] || { avatar: '', nick: '好友', wechatId: '', wxOk: false };
        var p = rt.plain[l.id];
        var opened = p && p.ok;
        var bad = m.ok === false;
        var badge = bad ? '<span class="badge badge-warn">发件人未知</span>'
          : opened ? '<span class="badge badge-open">已开启</span>'
            : '<span class="badge badge-lock">🔒 未开启</span>';
        return '' +
          '<li class="letter-item">' +
          '  <button type="button" class="letter-row" data-act="open-letter" data-id="' + esc(l.id) + '">' +
          '    ' + avatarHTML(m.avatar, m.nick, 'ava-md') +
          '    <span class="letter-main">' +
          '      <span class="letter-name">' + esc(m.nick) + (m.wxOk ? ' <i class="tick" title="微信认证">✓</i>' : ' <em class="mini-tag">未认证</em>') + '</span>' +
          '      <span class="letter-meta">' + esc(fmtDate(l.receivedAt)) + (m.wechatId ? ' · 微信 ' + esc(m.wechatId) : '') + '</span>' +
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

  function ownerAccountCard() {
    var o = db.owner || {};
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">🗝️</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">账户与钥匙</h2>' +
      '      <p class="card-desc">信箱钥匙只存在这台设备上。换手机、清缓存前，务必先备份钥匙卡。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="kv"><span>信箱</span><span>' + esc(o.name || '--') + '</span></div>' +
      '    <div class="kv"><span>创建于</span><span>' + esc(fmtDate(o.createdAt)) + '</span></div>' +
      '    <div class="kv"><span>指纹</span><span class="mono">' + esc(fmtFp(o.fp)) + '</span></div>' +
      '    <div class="card-foot" style="margin-top:14px">' +
      '      <button type="button" class="btn btn-sm" data-act="show-keycard">查看钥匙卡</button>' +
      '      <button type="button" class="btn btn-sm" data-act="export-backup">导出备份</button>' +
      '      <button type="button" class="btn btn-sm" data-act="import-backup">导入备份</button>' +
      '    </div>' +
      '    <details class="sect">' +
      '      <summary>更多设置</summary>' +
      '      <div class="sect-body">' +
      '        <div class="card-foot" style="margin-top:0">' +
      '          <button type="button" class="btn btn-sm" data-act="show-crypto">加密原理</button>' +
      '          <button type="button" class="btn btn-sm" data-act="lock-device">锁定本机</button>' +
      '          <button type="button" class="btn btn-sm" data-act="switch-role">切换身份</button>' +
      '          <button type="button" class="btn btn-danger btn-sm" data-act="reset-owner">清空并重新开始</button>' +
      '        </div>' +
      '      </div>' +
      '    </details>' +
      '  </div>' +
      '</article>';
  }

  function friendPanelHTML() {
    if (rt.sealedText) return friendResultCard();
    return friendWriteCard() + friendIdentityCard();
  }

  function friendWriteCard() {
    var shareVal = rt.share ? (rt.shareCodeText || '') : (rt.pendingShare || '');
    var nick = (db.identity && db.identity.displayName && db.identity.displayName !== '好友') ? db.identity.displayName : '';
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">💌</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">写一封时光信</h2>' +
      '      <p class="card-desc">信会被两把锁同时锁住：署名只有收信人能看，正文要等圣诞夜、且收信人拿自己的钥匙才能打开。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="field">' +
      '      <div class="field-label"><span>收信人的分享码</span><span class="opt">CMB2-SHARE 开头</span></div>' +
      '      <input class="input mono" id="shareInput" placeholder="粘贴好友发来的分享码" value="' + esc(shareVal) + '" autocomplete="off" spellcheck="false">' +
      '      <div class="status" id="shareStatus"></div>' +
      '    </div>' +
      '    <div class="field">' +
      '      <div class="field-label"><span>署名</span><span class="opt">会随微信身份一起加密给收信人</span></div>' +
      '      <div style="display:flex;gap:10px;align-items:center">' +
      '        ' + avatarHTML(db.identity ? db.identity.avatar : '', nick, 'ava-lg') +
      '        <input class="input" id="nickInput2" maxlength="16" placeholder="你的昵称" value="' + esc(nick) + '">' +
      '      </div>' +
      '      <div class="status" id="identityStatus">' + identityHint() + '</div>' +
      '    </div>' +
      '    <div class="field">' +
      '      <div class="field-label"><span>微信号</span><span class="opt">选填，方便 TA 找到你</span></div>' +
      '      <input class="input" id="wechatInput" maxlength="32" placeholder="例如：xiaoxue_2026" autocomplete="off">' +
      '    </div>' +
      '    <div class="field">' +
      '      <div class="field-label"><span>留言正文</span><span class="counter" id="msgCounter">0 / ' + MAX_MSG + '</span></div>' +
      '      <textarea class="textarea letter-input" id="msgInput" maxlength="' + MAX_MSG + '" placeholder="写下想对 TA 说的话……&#10;正文会用「公钥1 + 公钥2」一起上锁，我和网页都读不到。"></textarea>' +
      '    </div>' +
      '    <button type="button" class="btn btn-gold btn-block" data-act="do-seal">🔒 封存这封信</button>' +
      '    <div class="status" id="sealStatus"></div>' +
      '  </div>' +
      '</article>';
  }

  function identityHint() {
    if (!db.identity) return '';
    if (db.identity.wx && db.identity.verified) {
      return '✓ 微信身份已验证，收信人能看到你的微信昵称和头像';
    }
    if (db.identity.wx && !db.identity.verified) {
      return '⚠️ 微信身份签名校验失败，收信人那边会显示「未认证」';
    }
    return '本地测试身份，收信人那边会显示「未认证」';
  }

  function friendResultCard() {
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    <div class="card-icon">🎁</div>' +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">信已经封好了</h2>' +
      '      <p class="card-desc">把下面整段文字发给收信人。TA 粘贴进去，信就会挂到圣诞树上。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <pre class="out-text" id="sealedOut">' + esc(rt.sealedText) + '</pre>' +
      '    <div class="card-foot">' +
      '      <button type="button" class="btn btn-gold" data-act="copy-letter">复制全文</button>' +
      '      <button type="button" class="btn" data-act="again-letter">再写一封</button>' +
      '    </div>' +
      '    <div class="note" style="margin-top:14px">' +
      '      <span>🔐</span><span>这段文字里全是密文，任何人转发途中看到也读不懂。但请只发给收信人本人。</span>' +
      '    </div>' +
      '  </div>' +
      '</article>';
  }

  function friendIdentityCard() {
    var id = db.identity || {};
    return '' +
      '<article class="card">' +
      '  <div class="card-head">' +
      '    ' + avatarHTML(id.avatar, id.displayName, 'ava-lg') +
      '    <div class="card-title-wrap">' +
      '      <h2 class="card-title">' + esc(id.displayName || '我的身份') + ' ' + wxBadge(!!id.verified) + '</h2>' +
      '      <p class="card-desc">这是收信人看到的样子。</p>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card-body">' +
      '    <div class="kv"><span>微信昵称</span><span>' + esc(id.wx ? id.wx.nickname : '—') + '</span></div>' +
      '    <div class="kv"><span>openid</span><span class="mono">' + esc(id.wx ? shortId(id.wx.openid) : '—') + '</span></div>' +
      '    <div class="card-foot" style="margin-top:12px">' +
      '      <button type="button" class="btn btn-sm" data-act="edit-nick">改显示昵称</button>' +
      '      <button type="button" class="btn btn-sm" data-act="show-crypto">加密原理</button>' +
      '      <button type="button" class="btn btn-sm" data-act="switch-role">切换身份</button>' +
      '    </div>' +
      '  </div>' +
      '</article>';
  }

  function shortId(id) {
    var s = String(id || '');
    return s.length > 12 ? s.slice(0, 6) + '…' + s.slice(-4) : s;
  }

  /* ------------------------------ 交互：登录 / 角色 ------------------------------ */

  function localLogin() {
    var nick = String((($('#nickInput') || {}).value) || rt.gate.nick || WX.fallbackNickname || '').trim();
    if (!nick) { toast('先写个昵称吧', 'err'); return; }
    db.identity = {
      displayName: nick.slice(0, 16),
      avatar: '',
      wx: null,
      local: true,
      verified: false,
      ts: Date.now(),
    };
    saveDB();
    rt.authError = '';
    render();
  }

  function pickRole(role) {
    db.role = role;
    saveDB();
    render();
  }

  /** 用钥匙卡登录：钥匙卡就是账号，不需要微信，也没有口令 */
  function doKeyLogin() {
    var val = String((($('#keyLoginInput') || {}).value) || '').trim();
    var st = $('#keyLoginStatus');
    var jwk;
    try {
      jwk = K.parsePrivateCode(val);
      if (!jwk || !jwk.d) throw new Error('钥匙卡不完整');
    } catch (e) {
      if (st) { st.className = 'status err'; st.textContent = '✕ ' + (e.message || '钥匙卡格式不对'); }
      return;
    }
    var pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
    if (st) { st.className = 'status'; st.innerHTML = '<span class="spinner"></span> 正在验证钥匙…'; }

    K.fingerprint(pub)
      .then(function (fp) {
        var same = db.owner && db.owner.fp === fp;
        var nick = jwk.n || (same ? db.owner.name : '我的信箱');
        var hidden = 0;
        if (db.owner && !same) {
          hidden = db.letters.filter(function (l) { return l.bundle.tree !== fp; }).length;
          db.letters = db.letters.filter(function (l) { return l.bundle.tree === fp; });
        }
        db.owner = {
          name: nick,
          createdAt: jwk.c || (same ? db.owner.createdAt : Date.now()),
          pub: pub,
          fp: fp,
          priv: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d },
          shareCode: K.encodeShareCode(pub, same && db.identity ? db.identity.displayName : nick),
          keyAck: true,
        };
        db.identity = {
          displayName: same && db.identity ? db.identity.displayName : nick,
          avatar: same && db.identity ? db.identity.avatar : '',
          wx: same && db.identity ? db.identity.wx : null,
          local: true,
          verified: false,
          ts: Date.now(),
        };
        db.role = 'owner';
        rt.priv2 = db.owner.priv;
        rt.meta = {};
        rt.plain = {};
        saveDB();
        render();
        return refreshAll().then(function () {
          toast('已用钥匙卡登录' + (hidden ? '（' + hidden + ' 封不属于这个信箱的信已隐藏）' : ''), 'ok');
        });
      })
      .catch(function (e) {
        if (st) { st.className = 'status err'; st.textContent = '✕ ' + (e.message || '登录失败'); }
      });
  }

  function switchRole() {
    openConfirm({
      title: '切换身份',
      body: '切换后回到身份选择。本地数据不会删除，随时可以切回来。',
      okText: '去切换',
    }).then(function (ok) {
      if (!ok) return;
      db.role = null;
      rt.sealedText = '';
      rt.share = null;
      saveDB();
      render();
    });
  }

  function doSetup() {
    if (rt.busy) return;
    var name = String((($('#setupName') || {}).value) || '').trim();
    if (!name) { toast('给信箱起个名字吧', 'err'); return; }
    rt.busy = true;
    var btn = $('[data-act="do-setup"]');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> 正在生成强密钥…'; }

    K.generateEcdhKeyPair()
      .then(function (kp) { return K.exportPrivateJwk(kp.privateKey); })
      .then(function (priv) {
        var pub = { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y };
        return K.fingerprint(pub).then(function (fp) {
          db.owner = {
            name: name,
            createdAt: Date.now(),
            pub: pub,
            fp: fp,
            priv: priv,
            shareCode: K.encodeShareCode(pub, name),
            keyAck: false,
          };
          if (!db.identity || db.identity.displayName === '好友') {
            db.identity = {
              displayName: name,
              avatar: '',
              wx: null,
              local: true,
              verified: false,
              ts: Date.now(),
            };
          }
          db.role = 'owner';
          rt.priv2 = priv;
          rt.gate.nick = '';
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

  function importKeyCard(val) {
    var jwk;
    try { jwk = K.parsePrivateCode(val); } catch (e) {
      throw new Error('钥匙卡格式不对（应以 CMB2-K2. 开头）');
    }
    if (!jwk.d) throw new Error('钥匙卡不完整');
    if (db.owner && (jwk.x !== db.owner.pub.x || jwk.y !== db.owner.pub.y)) {
      throw new Error('这张钥匙卡不属于当前信箱');
    }
    db.owner = db.owner || {};
    db.owner.priv = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d };
    rt.priv2 = db.owner.priv;
    saveDB();
  }

  function doImportKey() {
    var val = String((($('#keyInput') || {}).value) || '').trim();
    var st = $('#keyStatus');
    try {
      importKeyCard(val);
      render();
      refreshAll().then(function () { toast('信箱已打开', 'ok'); });
    } catch (e) {
      if (st) { st.className = 'status err'; st.textContent = '✕ ' + e.message; }
    }
  }

  function lockDevice() {
    openConfirm({
      title: '锁定这台设备？',
      body: '会从浏览器里删掉信箱钥匙的副本（信件密文保留）。下次需要粘贴钥匙卡才能打开。适合共用电脑时使用。',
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
      nickname: db.owner ? db.owner.name : (db.identity ? db.identity.displayName : ''),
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
      '      <span>CMB2-K2 · P-256 · 256 位</span>' +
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
            st.textContent = '✓ 检验通过，已经挂上圣诞树' +
              ((rt.meta[letter.id] && rt.meta[letter.id].wxOk) ? ' · 微信身份已验证' : '');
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
        rt.share = { pub: dec.pub, fp: fp, label: dec.label || '', raw: val };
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
    s.innerHTML = '✓ 收信人 <b>' + esc(rt.share.label || '（未署名）') + '</b> · 信箱指纹 <b class="mono">' +
      esc(fmtFp(rt.share.fp)) + '</b>';
  }

  function doSeal() {
    if (rt.busy) return;
    var status = $('#sealStatus');
    var text = String((($('#msgInput') || {}).value) || '');
    var nick = String((($('#nickInput2') || {}).value) || '').trim();
    var wechat = String((($('#wechatInput') || {}).value) || '').trim();

    if (!rt.share) { toast('先填一个有效的分享码', 'err'); return; }
    if (!rt.pub1) { toast('这个网页还没有配置公钥1，暂时无法写信', 'err'); return; }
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
      wechatId: wechat,
      avatar: db.identity ? db.identity.avatar : '',
      wx: db.identity ? db.identity.wx : null,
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
        rt.busy = false;
        if (db.identity && !db.identity.wx) {
          db.identity.displayName = nick;
          saveDB();
        }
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
    var m = rt.meta[id] || { avatar: '', nick: '好友', wechatId: '', wx: null, wxOk: false };
    var p = rt.plain[id];
    var opened = p && p.ok;
    var b = letter.bundle;

    var sender =
      '<div class="sender-line">' +
      '  ' + avatarHTML(m.avatar, m.nick, 'ava-lg') +
      '  <div style="min-width:0">' +
      '    <div class="nm">' + esc(m.nick) + ' ' + wxBadge(m.wxOk) + '</div>' +
      '    <div class="sub">' +
      (m.wx ? '微信昵称 ' + esc(m.wx.nickname || '—') + ' · ' : '') +
      (m.wechatId ? '微信 ' + esc(m.wechatId) + ' · ' : '') +
      esc(fmtDate(b.sentAt)) +
      '    </div>' +
      '  </div>' +
      '</div>';

    var body;
    if (opened) {
      body = sender +
        '<div class="paper">' + esc(p.text) + '<div class="seal-stamp">圣诞<br>信箱</div></div>' +
        '<div class="paper-footer">' +
        '  <span>签名 ' + esc(String(b.sig || '').slice(0, 12)) + '</span>' +
        '  <span>' + (letter.verified ? '✓ 签名已验证' : '· 无签名') + '</span>' +
        '</div>';
    } else if (p && !p.ok) {
      body = sender +
        '<div class="note note-warn"><span>⚠️</span><span>' + esc(p.err) + '</span></div>';
    } else {
      body = sender +
        '<div class="envelope-closed">' +
        '  <div class="wax">🔒</div>' +
        '  <h3>这封信被时间锁住了</h3>' +
        '  <p class="lv-sub">正文用「公钥1 + 公钥2」一起上锁，<br>要等圣诞夜公布阅读密钥，同时用你的信箱钥匙才能打开。</p>' +
        '  <div class="cd-inline">' +
        '    <span data-cd="d">--</span> 天 ' +
        '    <span data-cd="h">--</span> : <span data-cd="m">--</span> : <span data-cd="s">--</span>' +
        '  </div>' +
        '</div>' +
        '<div class="note" style="margin-top:14px"><span>🔐</span><span>现在能看到的只有<b>发信人的署名和头像</b>。</span></div>';
    }

    var foot =
      '<div class="card-foot" style="justify-content:space-between;margin-top:18px">' +
      '  <button type="button" class="btn btn-sm" data-act="show-crypto">这封信怎么加密的</button>' +
      '  <button type="button" class="btn btn-danger btn-sm" data-act="del-letter" data-id="' + esc(id) + '">从树上取下</button>' +
      '</div>';

    openModal('<div class="letter-view">' + body + foot + '</div>', { title: '树上的信', autofocus: false });
    tick();
  }

  function openSealedModal() {
    openModal(
      '<div class="note note-ok" style="margin-bottom:14px"><span>✓</span><span>已用两把锁封好：署名锁给收信人，正文锁给「阅读密钥 + 收信人的信箱钥匙」。</span></div>' +
      '<pre class="out-text" id="sealedOutModal">' + esc(rt.sealedText) + '</pre>' +
      '<div class="card-foot" style="margin-top:14px">' +
      '  <button type="button" class="btn btn-gold btn-block" data-act="copy-letter">复制全文</button>' +
      '</div>' +
      '<p style="margin:14px 0 0;font-size:12px;color:var(--dim);line-height:1.8;text-align:center">复制后直接粘贴到微信发给收信人即可。<br>文字很长是正常的，里面全是密文。</p>',
      { title: '信已封好', autofocus: false }
    );
  }

  function showShareHint() {
    openModal(
      '<div class="note" style="margin-bottom:14px"><span>💡</span><span>分享码只是一串公钥，公开也不会泄露任何内容。但请别发到公开群里，否则陌生人也能给这棵树写信。</span></div>' +
      '<ol style="margin:0;padding-left:20px;font-size:13px;line-height:2;color:var(--muted)">' +
      '<li>点「复制分享链接」，链接里已经带上分享码；</li>' +
      '<li>把链接或分享码直接发给好友；</li>' +
      '<li>好友打开链接、微信授权、写下留言，得到一段「时光信」文本；</li>' +
      '<li>好友把那一段文本转发给你；</li>' +
      '<li>你粘贴到「收信」，信就挂上树了。</li>' +
      '</ol>',
      { title: '怎么发给好友', autofocus: false }
    );
  }

  function showCrypto() {
    openModal(
      '<div class="note" style="margin-bottom:16px"><span>🧩</span><span>所有加解密都在你的浏览器里完成。服务器只在登录时换一次 openid，从来看不到信件内容。</span></div>' +
      '<div style="font-size:13px;line-height:1.95;color:var(--ink-soft)">' +
      '<p style="margin:0 0 10px"><b style="color:var(--gold)">1 · 微信登录</b><br>浏览器把 <code>code</code> 交给 <code>/api/wechat</code>，服务端用 AppSecret 换 openid、昵称、头像，再用服务器私钥签个名。AppSecret 永远不下发。</span></p>' +
      '<p style="margin:0 0 10px"><b style="color:var(--gold)">2 · 好友验证</b><br>那份签名可以用网页里的公钥离线验证 —— 所以收信人看到「✓ 微信认证」，就说明这个昵称和头像确实来自微信授权，而不是寄信人自己编的。</p>' +
      '<p style="margin:0 0 10px"><b style="color:var(--gold)">3 · 信箱钥匙（密钥2）</b><br>程序生成一把 256 位 P-256 私钥，以「钥匙卡」交给你。没有口令，也就没有可被爆破的密码；代价是丢了找不回。</p>' +
      '<p style="margin:0 0 10px"><b style="color:var(--gold)">4 · 留言密钥（密钥1）</b><br>公钥1 写在网页里，只能上锁；私钥1 平时是占位符，圣诞夜才公布。</p>' +
      '<p style="margin:0 0 10px"><b style="color:var(--gold)">5 · 双密钥上锁</b><br>正文同时用公钥1 和公钥2 做 ECDH，两段共享密钥拼起来才推导出 AES 密钥。<b>少任何一把私钥都解不开</b> —— 所以即使圣诞夜公开了私钥1，别人也读不到你的信。</p>' +
      '<p style="margin:0"><b style="color:var(--gold)">6 · 署名</b><br>昵称/头像用公钥2 加密（只有你能解），整封信再用寄信设备的临时密钥签名，防止途中被改。</p>' +
      '</div>' +
      '<div class="note note-warn" style="margin-top:16px"><span>⚠️</span><span>要诚实地说：<b>「不到圣诞读不了」靠的是私钥1 还没公布</b>，而不是数学上的时间锁。真正的定时公开需要可信时间服务器。</span></div>',
      { title: '这把锁是怎么工作的', autofocus: false }
    );
  }

  function openMe() {
    var id = db.identity || {};
    var html = '' +
      '<div class="sender-line" style="margin-bottom:16px">' +
      '  ' + avatarHTML(id.avatar, id.displayName, 'ava-lg') +
      '  <div><div class="nm">' + esc(id.displayName || '我') + ' ' + wxBadge(!!id.verified) + '</div>' +
      '  <div class="sub">' + (db.role === 'owner' ? '收信人 · 树主' : '寄信人') + '</div></div>' +
      '</div>' +
      (db.role === 'owner'
        ? '<div class="kv"><span>信箱</span><span>' + esc(db.owner ? db.owner.name : '--') + '</span></div>' +
          '<div class="kv"><span>指纹</span><span class="mono">' + esc(fmtFp(db.owner && db.owner.fp)) + '</span></div>' +
          '<div class="kv"><span>信件</span><span>' + db.letters.length + ' 封</span></div>' +
          '<div class="card-foot" style="margin-top:16px">' +
          '  <button type="button" class="btn btn-sm" data-act="show-keycard">钥匙卡</button>' +
          '  <button type="button" class="btn btn-sm" data-act="export-backup">导出备份</button>' +
          '</div>'
        : '') +
      '<div class="card-foot" style="margin-top:14px">' +
      '  <button type="button" class="btn btn-sm" data-act="edit-nick">改显示昵称</button>' +
      '  <button type="button" class="btn btn-sm" data-act="switch-role">切换身份</button>' +
      '  <button type="button" class="btn btn-danger btn-sm" data-act="reset-owner">清除本机数据</button>' +
      '</div>';
    openModal(html, { title: '我的', autofocus: false });
  }

  function editNick() {
    openPrompt({
      title: '显示昵称',
      label: '好友看到的名字（微信昵称会作为认证信息一起发出）',
      value: db.identity ? db.identity.displayName : '',
      okText: '保存',
    }).then(function (v) {
      var name = String(v || '').trim().slice(0, 16);
      if (!name) return;
      if (!db.identity) db.identity = { wx: null, avatar: '', verified: false, local: true };
      db.identity.displayName = name;
      if (db.role === 'owner' && db.owner) {
        db.owner.shareCode = K.encodeShareCode(db.owner.pub, name);
      }
      saveDB();
      render();
      toast('已更新昵称');
    });
  }

  /* ------------------------------ 备份 / 重置 ------------------------------ */

  function exportBackup() {
    var data = {
      app: 'christmas-tree-mailbox',
      v: 2,
      exportedAt: Date.now(),
      owner: db.owner ? {
        name: db.owner.name,
        createdAt: db.owner.createdAt,
        pub: db.owner.pub,
        fp: db.owner.fp,
        shareCode: db.owner.shareCode,
        priv: db.owner.priv || null,
      } : null,
      letters: db.letters,
      identity: db.identity,
      role: db.role,
    };
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '圣诞树信箱-备份-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    toast('备份已导出（含钥匙，属于敏感文件）', 'ok');
  }

  function importBackup() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.onchange = function () {
      var f = input.files && input.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var d = JSON.parse(String(reader.result));
          if (!d || d.app !== 'christmas-tree-mailbox' || !d.owner) throw new Error('不是本应用的备份文件');
          var existing = db.letters.map(function (l) { return l.id; });
          var added = 0;
          (d.letters || []).forEach(function (l) {
            if (l && l.id && existing.indexOf(l.id) < 0) { db.letters.push(l); added++; }
          });
          if (!db.owner) {
            db.owner = d.owner;
            db.role = 'owner';
            db.owner.shareCode = db.owner.shareCode || K.encodeShareCode(db.owner.pub, '');
            if (db.owner.priv) rt.priv2 = db.owner.priv;
          }
          saveDB();
          render();
          refreshAll();
          toast('已导入 ' + added + ' 封信', 'ok');
        } catch (e) {
          toast(e.message || '备份文件无法识别', 'err');
        }
      };
      reader.readAsText(f, 'utf-8');
    };
    input.click();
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
      rt.gate = { nick: '' };
      render();
      toast('已经清空');
    });
  }

  /* ------------------------------ 事件 ------------------------------ */

  function onAction(act, node) {
    switch (act) {
      case 'wx-login': startWechatLogin(); break;
      case 'local-login': localLogin(); break;
      case 'goto-key-login': renderGate('key-login'); break;
      case 'back-start': renderGate('start'); break;
      case 'do-key-login': doKeyLogin(); break;
      case 'pick-role': pickRole(node.getAttribute('data-role')); break;
      case 'do-setup': doSetup(); break;
      case 'import-key': doImportKey(); break;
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
        toast('信箱已就绪，把分享码发给好友吧', 'ok');
        break;
      case 'lock-device': lockDevice(); break;
      case 'edit-nick': editNick(); break;
      case 'export-backup': exportBackup(); break;
      case 'import-backup': importBackup(); break;
      case 'switch-role': switchRole(); break;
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
      if (act === 'backdrop' && !node.classList.contains('modal-backdrop')) return;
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
      if (t.id === 'nickInput') rt.gate.nick = t.value;
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { closeModal(); return; }
      if (ev.key === 'Enter' && !ev.shiftKey) {
        var t = ev.target;
        if (!t || t.tagName !== 'INPUT') return;
        if (t.id === 'nickInput') { ev.preventDefault(); localLogin(); }
        if (t.id === 'shareInput' || t.id === 'nickInput2') { ev.preventDefault(); readShareInput(); }
      }
    });

    window.addEventListener('hashchange', function () {
      var p = urlParams();
      if (p.get('k1') || p.get('key1')) {
        resolveKey1().then(function () { refreshAll(); });
      }
    });
  }

  function render() {
    if (!db.role) { renderGate('start'); return; }
    if (db.role === 'owner' && !db.owner) { renderGate('setup'); return; }
    if (db.role === 'owner' && !rt.priv2) { renderGate('import-key'); return; }
    ensureIdentity();
    renderShell();
  }

  /* ------------------------------ 启动 ------------------------------ */

  function boot() {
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
    rt.wxPub = K.parseIdentityKey(WX.identityPublicKey);
    rt.priv2 = db.owner && db.owner.priv ? db.owner.priv : null;

    var p = urlParams();
    if (!db.role && p.get('s')) { db.role = 'friend'; saveDB(); }
    if (p.get('s')) rt.pendingShare = p.get('s');

    resolveKey1()
      .then(function () { return handleWechatCallback(); })
      .then(function () {
        if (!db.identity) {
          render();
          startTicker();
          return;
        }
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


