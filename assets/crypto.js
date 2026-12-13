/* ==========================================================================
   圣诞树信箱 · 密码学内核
   --------------------------------------------------------------------------
   全部使用浏览器原生 WebCrypto（无任何第三方库、不联网、不上传）。
     · 曲线        ECDH / ECDSA  P-256
     · 混合加密    ECIES = 临时 ECDH + HKDF-SHA256 + AES-256-GCM
     · 口令保护    PBKDF2-HMAC-SHA256 (600,000 次) + AES-256-GCM
   ========================================================================== */
(function (global) {
  'use strict';

  var CRYPTO = global.crypto || null;
  var SUBTLE = CRYPTO && CRYPTO.subtle ? CRYPTO.subtle : null;
  var ENC = new TextEncoder();
  var DEC = new TextDecoder();

  var EC_ALG = { name: 'ECDH', namedCurve: 'P-256' };

  function needSubtle() {
    if (!SUBTLE) {
      throw new Error(
        '当前环境不支持 WebCrypto。请通过 https:// 或 http://localhost 打开本页（部分浏览器不允许 file:// 使用加密接口）。'
      );
    }
  }

  /* ---------------------------- 编码工具 ---------------------------- */

  function bytesToB64u(bytes) {
    var b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var s = '';
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64uToBytes(str) {
    var s = String(str).replace(/-/g, '+').replace(/_/g, '/').replace(/[\s\u200b\ufeff]+/g, '');
    while (s.length % 4) s += '=';
    var bin = atob(s);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function utf8(s) {
    return ENC.encode(String(s));
  }

  function fromUtf8(bytes) {
    return DEC.decode(bytes);
  }

  function rand(n) {
    var a = new Uint8Array(n);
    CRYPTO.getRandomValues(a);
    return a;
  }

  function concat() {
    var total = 0;
    var i;
    for (i = 0; i < arguments.length; i++) total += arguments[i].length;
    var out = new Uint8Array(total);
    var off = 0;
    for (i = 0; i < arguments.length; i++) {
      out.set(arguments[i], off);
      off += arguments[i].length;
    }
    return out;
  }

  function toHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += ('0' + bytes[i].toString(16)).slice(-2);
    return s;
  }

  function uid() {
    if (CRYPTO && CRYPTO.randomUUID) return CRYPTO.randomUUID();
    return toHex(rand(16));
  }

  /* ---------------------------- 摘要 / 指纹 ---------------------------- */

  function sha256(data) {
    needSubtle();
    return SUBTLE.digest('SHA-256', data).then(function (buf) {
      return new Uint8Array(buf);
    });
  }

  /** 公钥指纹：SHA-256(curve point) 的前 132 bit，用作「信箱 ID」 */
  function fingerprint(pubJwk) {
    needSubtle();
    var point = concat(b64uToBytes(pubJwk.x), b64uToBytes(pubJwk.y));
    return sha256(concat(utf8('cmb-fingerprint-v1|'), point)).then(function (d) {
      return bytesToB64u(d).slice(0, 22);
    });
  }

  /* ---------------------------- ECDH 密钥 ---------------------------- */

  function generateEcdhKeyPair() {
    needSubtle();
    return SUBTLE.generateKey(EC_ALG, true, ['deriveBits']);
  }

  function exportPublicJwk(key) {
    return SUBTLE.exportKey('jwk', key).then(function (j) {
      return { kty: 'EC', crv: 'P-256', x: j.x, y: j.y };
    });
  }

  function exportPrivateJwk(key) {
    return SUBTLE.exportKey('jwk', key).then(function (j) {
      return { kty: 'EC', crv: 'P-256', x: j.x, y: j.y, d: j.d };
    });
  }

  function importPublicJwk(jwk) {
    needSubtle();
    return SUBTLE.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
      EC_ALG,
      true,
      []
    );
  }

  function importPrivateJwk(jwk) {
    needSubtle();
    return SUBTLE.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d },
      EC_ALG,
      false,
      ['deriveBits']
    );
  }

  /* ---------------------------- ECIES ---------------------------- */

  function deriveAesKey(sharedBits, salt, info) {
    return SUBTLE.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']).then(function (base) {
      return SUBTLE.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: salt, info: info },
        base,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    });
  }

  /**
   * 用对方公钥加密一段文本。
   * @param {object} pubJwk  对方 P-256 公钥
   * @param {string} text    明文
   * @param {string} aad     上下文标签（防密文搬运）
   * @returns {{e:{x:string,y:string}, i:string, c:string}}
   */
  function eciesEncrypt(pubJwk, text, aad) {
    needSubtle();
    aad = String(aad || '');
    var eph, target, shared, epk, salt, iv, key;
    return generateEcdhKeyPair()
      .then(function (kp) {
        eph = kp;
        return importPublicJwk(pubJwk);
      })
      .then(function (pub) {
        target = pub;
        return SUBTLE.deriveBits({ name: 'ECDH', public: target }, eph.privateKey, 256);
      })
      .then(function (bits) {
        shared = new Uint8Array(bits);
        return exportPublicJwk(eph.publicKey);
      })
      .then(function (p) {
        epk = p;
        salt = sha256(concat(utf8('cmb-salt-v1|'), b64uToBytes(epk.x), b64uToBytes(epk.y)));
        return salt;
      })
      .then(function (s) {
        return deriveAesKey(shared, s, utf8('cmb-ecies-v2|' + aad));
      })
      .then(function (k) {
        key = k;
        iv = rand(12);
        return SUBTLE.encrypt(
          { name: 'AES-GCM', iv: iv, additionalData: utf8(aad), tagLength: 128 },
          key,
          utf8(text)
        );
      })
      .then(function (ct) {
        return { e: { x: epk.x, y: epk.y }, i: bytesToB64u(iv), c: bytesToB64u(ct) };
      });
  }

  /**
   * 用自己私钥解密。
   * @param {object} privJwk 自己 P-256 私钥
   * @param {{e:{x,y},i,c}} payload
   * @param {string} aad     必须与加密时一致
   */
  function eciesDecrypt(privJwk, payload, aad) {
    needSubtle();
    aad = String(aad || '');
    if (!payload || !payload.e || !payload.i || !payload.c) {
      return Promise.reject(new Error('密文结构不完整'));
    }
    var priv, shared, salt, key, iv;
    return importPrivateJwk(privJwk)
      .then(function (k) {
        priv = k;
        return importPublicJwk(payload.e);
      })
      .then(function (pub) {
        return SUBTLE.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
      })
      .then(function (bits) {
        shared = new Uint8Array(bits);
        salt = sha256(
          concat(utf8('cmb-salt-v1|'), b64uToBytes(payload.e.x), b64uToBytes(payload.e.y))
        );
        return salt;
      })
      .then(function (s) {
        return deriveAesKey(shared, s, utf8('cmb-ecies-v2|' + aad));
      })
      .then(function (k) {
        key = k;
        iv = b64uToBytes(payload.i);
        return SUBTLE.decrypt(
          { name: 'AES-GCM', iv: iv, additionalData: utf8(aad), tagLength: 128 },
          key,
          b64uToBytes(payload.c)
        );
      })
      .then(fromUtf8);
  }

  /* ---------------------------- 签名（寄信人指纹） ---------------------------- */

  function generateSignKeyPair() {
    needSubtle();
    return SUBTLE.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  }

  function importSignPrivateJwk(jwk) {
    needSubtle();
    return SUBTLE.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign']
    );
  }

  function sign(privKey, text) {
    return SUBTLE.sign({ name: 'ECDSA', hash: 'SHA-256' }, privKey, utf8(text)).then(function (sig) {
      return bytesToB64u(sig);
    });
  }

  function verify(pubJwk, text, sigB64u) {
    needSubtle();
    return SUBTLE.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: pubJwk.x, y: pubJwk.y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    )
      .then(function (vkey) {
        return SUBTLE.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          vkey,
          b64uToBytes(sigB64u),
          utf8(text)
        );
      })
      .then(function (ok) {
        return !!ok;
      })
      .catch(function () {
        return false;
      });
  }

  /* ---------------------------- 双密钥加密（密钥1 + 密钥2） ---------------------------- */

  /**
   * 用「两把公钥」一起加密：需要私钥1 和私钥2 同时在场才能解开。
   * 做法：两路独立 ECDH 的共享密钥拼起来喂给 HKDF，再 AES-GCM。
   * 少任何一把私钥，HKDF 的输入就不完整，密文不可解。
   */
  function dualEncrypt(pubA, pubB, text, aad) {
    needSubtle();
    aad = String(aad || '');
    var kpA, kpB, sA, sB, epkA, epkB, iv;
    return Promise.all([generateEcdhKeyPair(), generateEcdhKeyPair()])
      .then(function (kps) {
        kpA = kps[0];
        kpB = kps[1];
        return Promise.all([importPublicJwk(pubA), importPublicJwk(pubB)]);
      })
      .then(function (pubs) {
        return Promise.all([
          SUBTLE.deriveBits({ name: 'ECDH', public: pubs[0] }, kpA.privateKey, 256),
          SUBTLE.deriveBits({ name: 'ECDH', public: pubs[1] }, kpB.privateKey, 256),
        ]);
      })
      .then(function (bits) {
        sA = new Uint8Array(bits[0]);
        sB = new Uint8Array(bits[1]);
        return Promise.all([exportPublicJwk(kpA.publicKey), exportPublicJwk(kpB.publicKey)]);
      })
      .then(function (eps) {
        epkA = eps[0];
        epkB = eps[1];
        return sha256(
          concat(
            utf8('cmb-dual-salt-v1|'),
            b64uToBytes(epkA.x),
            b64uToBytes(epkA.y),
            b64uToBytes(epkB.x),
            b64uToBytes(epkB.y)
          )
        );
      })
      .then(function (salt) {
        var ikm = concat(sA, sB);
        return SUBTLE.importKey('raw', ikm, 'HKDF', false, ['deriveKey']).then(function (base) {
          return SUBTLE.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: salt, info: utf8('cmb-dual-v1|' + aad) },
            base,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
          );
        });
      })
      .then(function (key) {
        iv = rand(12);
        return SUBTLE.encrypt(
          { name: 'AES-GCM', iv: iv, additionalData: utf8(aad), tagLength: 128 },
          key,
          utf8(text)
        );
      })
      .then(function (ct) {
        return {
          a: { x: epkA.x, y: epkA.y },
          b: { x: epkB.x, y: epkB.y },
          i: bytesToB64u(iv),
          c: bytesToB64u(ct),
        };
      });
  }

  function dualDecrypt(privA, privB, payload, aad) {
    needSubtle();
    aad = String(aad || '');
    if (!payload || !payload.a || !payload.b || !payload.i || !payload.c) {
      return Promise.reject(new Error('密文结构不完整'));
    }
    var keyA, keyB, sA, sB, iv;
    return Promise.all([importPrivateJwk(privA), importPrivateJwk(privB)])
      .then(function (ks) {
        keyA = ks[0];
        keyB = ks[1];
        return Promise.all([importPublicJwk(payload.a), importPublicJwk(payload.b)]);
      })
      .then(function (pubs) {
        return Promise.all([
          SUBTLE.deriveBits({ name: 'ECDH', public: pubs[0] }, keyA, 256),
          SUBTLE.deriveBits({ name: 'ECDH', public: pubs[1] }, keyB, 256),
        ]);
      })
      .then(function (bits) {
        sA = new Uint8Array(bits[0]);
        sB = new Uint8Array(bits[1]);
        return sha256(
          concat(
            utf8('cmb-dual-salt-v1|'),
            b64uToBytes(payload.a.x),
            b64uToBytes(payload.a.y),
            b64uToBytes(payload.b.x),
            b64uToBytes(payload.b.y)
          )
        );
      })
      .then(function (salt) {
        var ikm = concat(sA, sB);
        return SUBTLE.importKey('raw', ikm, 'HKDF', false, ['deriveKey']).then(function (base) {
          return SUBTLE.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: salt, info: utf8('cmb-dual-v1|' + aad) },
            base,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt', 'decrypt']
          );
        });
      })
      .then(function (key) {
        iv = b64uToBytes(payload.i);
        return SUBTLE.decrypt(
          { name: 'AES-GCM', iv: iv, additionalData: utf8(aad), tagLength: 128 },
          key,
          b64uToBytes(payload.c)
        );
      })
      .then(fromUtf8);
  }

  /* ---------------------------- 微信身份验签 ---------------------------- */

  function canonicalIdentity(id) {
    return ['cmb-wx-v1', id.openid, id.nickname, id.avatar, id.ts, id.nonce].join('|');
  }

  function parseIdentityKey(v) {
    if (!v) return null;
    if (typeof v === 'object' && v.x && v.y) return { kty: 'EC', crv: 'P-256', x: v.x, y: v.y };
    var s = String(v).trim();
    var i = s.indexOf('CMB2-WXID.');
    if (i < 0) return null;
    var tok = s.slice(i + 10).match(/^[A-Za-z0-9_-]+/);
    if (!tok) return null;
    try {
      var j = JSON.parse(fromUtf8(b64uToBytes(tok[0])));
      return j && j.x && j.y ? { kty: 'EC', crv: 'P-256', x: j.x, y: j.y } : null;
    } catch (e) {
      return null;
    }
  }

  /** 用服务器公钥离线验证「这份微信身份确实是授权接口签发的」 */
  function verifyIdentity(pubJwk, id) {
    needSubtle();
    if (!pubJwk || !id || !id.sig || !id.openid) return Promise.resolve(false);
    return SUBTLE.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: pubJwk.x, y: pubJwk.y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    )
      .then(function (key) {
        return SUBTLE.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          key,
          b64uToBytes(id.sig),
          utf8(canonicalIdentity(id))
        );
      })
      .then(function (ok) { return !!ok; })
      .catch(function () { return false; });
  }

  /* ---------------------------- 编码：分享码 / 信件 ---------------------------- */

  /**
   * 解析一段「私钥码」：CMB2-K1.（留言密钥）或 CMB2-K2.（信箱密钥），也接受裸 JWK JSON。
   */
  function parsePrivateCode(input) {
    var s = String(input == null ? '' : input).trim();
    if (!s) throw new Error('密钥是空的');
    var m = s.match(/CMB2-K[12]\.([A-Za-z0-9_-]+)/);
    if (m) {
      var j = JSON.parse(fromUtf8(b64uToBytes(m[1])));
      if (!j || !j.d || !j.x || !j.y) throw new Error('密钥缺少参数');
      return j;
    }
    if (s.charAt(0) === '{') {
      var jj = JSON.parse(s);
      if (!jj.d || !jj.x || !jj.y) throw new Error('密钥缺少参数');
      return jj;
    }
    throw new Error('密钥格式不正确');
  }

  function encodePrivateCode(jwk, tag, meta) {
    var body = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d };
    if (meta && meta.nickname) body.n = String(meta.nickname).slice(0, 24);
    if (meta && meta.createdAt) body.c = Number(meta.createdAt);
    return 'CMB2-K' + (tag === 1 ? 1 : 2) + '.' + bytesToB64u(utf8(JSON.stringify(body)));
  }


  function encodeShareCode(pubJwk, label) {
    var body = { v: 2, t: 'share', p: { x: pubJwk.x, y: pubJwk.y } };
    if (label) body.n = String(label).slice(0, 24);
    return 'CMB2-SHARE.' + bytesToB64u(utf8(JSON.stringify(body)));
  }

  function decodeShareCode(input) {
    var s = String(input == null ? '' : input).trim();
    if (!s) throw new Error('分享码是空的');
    // 允许直接粘贴分享链接
    var m = s.match(/[#?&]s=([A-Za-z0-9_.-]+)/);
    if (m) s = decodeURIComponent(m[1]);
    // 允许直接粘贴公钥 JSON
    if (s.charAt(0) === '{') {
      try {
        var j = JSON.parse(s);
        if (j && j.x && j.y) return { pub: { kty: 'EC', crv: 'P-256', x: j.x, y: j.y }, label: '' };
      } catch (e) {
        /* ignore */
      }
    }
    var flat = s.replace(/[\s\u200b\ufeff]+/g, '');
    var i = flat.indexOf('CMB2-SHARE.');
    if (i < 0) throw new Error('分享码格式不对，应以 CMB2-SHARE. 开头');
    var token = flat.slice(i + 'CMB2-SHARE.'.length).match(/^[A-Za-z0-9_-]+/);
    if (!token) throw new Error('分享码内容不完整');
    var body;
    try {
      body = JSON.parse(fromUtf8(b64uToBytes(token[0])));
    } catch (e) {
      throw new Error('分享码已损坏，请让好友重新复制');
    }
    if (!body || !body.p || !body.p.x || !body.p.y) throw new Error('分享码里没有有效的公钥');
    return { pub: { kty: 'EC', crv: 'P-256', x: body.p.x, y: body.p.y }, label: body.n || '' };
  }

  /** 「分享链接」：带上分享码，好友点开自动填好 */
  function buildShareLink(baseUrl, code) {
    var u = String(baseUrl || '').replace(/[#?].*$/, '');
    return u + '#s=' + encodeURIComponent(code);
  }

  var LETTER_PREFIX = 'CMB2-LETTER.';

  function encodeLetter(bundle) {
    return LETTER_PREFIX + bytesToB64u(utf8(JSON.stringify(bundle)));
  }

  function decodeLetter(input) {
    var flat = String(input == null ? '' : input).replace(/[\s\u200b\ufeff]+/g, '');
    var i = flat.indexOf(LETTER_PREFIX);
    if (i < 0) throw new Error('没有找到信件内容：请确认复制了完整的一段文字');
    var token = flat.slice(i + LETTER_PREFIX.length).match(/^[A-Za-z0-9_-]+/);
    if (!token) throw new Error('信件内容不完整，可能只复制了一半');
    var body;
    try {
      body = JSON.parse(fromUtf8(b64uToBytes(token[0])));
    } catch (e) {
      throw new Error('信件内容已损坏，请让好友重新发送');
    }
    if (!body || body.t !== 'letter') throw new Error('这不是一封有效的信件');
    return body;
  }

  /* ---------------------------- 上下文标签（AAD） ---------------------------- */

  function aadAccount(treeFp, letterId) {
    return 'cmb/account/v1|' + treeFp + '|' + letterId;
  }
  function aadMessage(treeFp, letterId) {
    return 'cmb/message/v1|' + treeFp + '|' + letterId;
  }

  /** 签名覆盖的规范化字符串（任何字段被改都会验签失败） */
  function canonicalForSign(b) {
    var a = b.account || {};
    var m = b.message || {};
    var sp = b.senderPub || {};
    var ae = a.e || {};
    var ma = m.a || {};
    var mb = m.b || {};
    var me = m.e || {};
    return [
      'cmb-sig-v3',
      b.v,
      b.t,
      b.id,
      b.tree,
      b.sentAt,
      sp.x || '',
      sp.y || '',
      ae.x || '',
      ae.y || '',
      a.i || '',
      a.c || '',
      ma.x || '',
      ma.y || '',
      mb.x || '',
      mb.y || '',
      me.x || '',
      me.y || '',
      m.i || '',
      m.c || '',
    ].join('|');
  }

  global.CMB_Crypto = {
    ready: function () {
      return !!SUBTLE;
    },
    uid: uid,
    b64u: bytesToB64u,
    fromB64u: b64uToBytes,
    utf8: utf8,
    fromUtf8: fromUtf8,
    sha256: sha256,
    fingerprint: fingerprint,
    generateEcdhKeyPair: generateEcdhKeyPair,
    exportPublicJwk: exportPublicJwk,
    exportPrivateJwk: exportPrivateJwk,
    importPublicJwk: importPublicJwk,
    importPrivateJwk: importPrivateJwk,
    eciesEncrypt: eciesEncrypt,
    eciesDecrypt: eciesDecrypt,
    dualEncrypt: dualEncrypt,
    dualDecrypt: dualDecrypt,
    canonicalIdentity: canonicalIdentity,
    parseIdentityKey: parseIdentityKey,
    verifyIdentity: verifyIdentity,
    generateSignKeyPair: generateSignKeyPair,
    importSignPrivateJwk: importSignPrivateJwk,
    sign: sign,
    verify: verify,
    encodeShareCode: encodeShareCode,
    decodeShareCode: decodeShareCode,
    parsePrivateCode: parsePrivateCode,
    encodePrivateCode: encodePrivateCode,
    buildShareLink: buildShareLink,
    encodeLetter: encodeLetter,
    decodeLetter: decodeLetter,
    aadAccount: aadAccount,
    aadMessage: aadMessage,
    canonicalForSign: canonicalForSign,
  };
})(typeof window !== 'undefined' ? window : globalThis);
