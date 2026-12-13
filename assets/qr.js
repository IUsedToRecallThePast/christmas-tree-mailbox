/* ==========================================================================
   圣诞树信箱 · 二维码生成（纯 JS，无依赖）
   --------------------------------------------------------------------------
   只做一件：把一段文本（分享链接）变成 SVG 二维码。
   · Byte 模式，纠错等级 L，版本 1–12（最多 370 字节）
   · 全 8 种掩码 + 标准惩罚评分，选最优
   ========================================================================== */
(function (global) {
  'use strict';

  /* ---------- GF(256) ---------- */
  var EXP = new Uint8Array(512);
  var LOG = new Uint8Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGen(deg) {
    var poly = [1];
    for (var i = 0; i < deg; i++) {
      var next = new Array(poly.length + 1);
      for (var k = 0; k < next.length; k++) next[k] = 0;
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsEcc(data, eccLen) {
    var gen = rsGen(eccLen);
    var res = new Uint8Array(eccLen);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ res[0];
      res.copyWithin(0, 1);
      res[eccLen - 1] = 0;
      if (factor !== 0) {
        for (var j = 0; j < eccLen; j++) res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return res;
  }

  /* ---------- 版本表（纠错等级 L） ---------- */
  /* [总码字, 每块 ecc, [[块数, 每块数据码字], ...]] */
  var VERSIONS = [
    null,
    [26, 7, [[1, 19]]],
    [44, 10, [[1, 34]]],
    [70, 15, [[1, 55]]],
    [100, 20, [[1, 80]]],
    [134, 26, [[1, 108]]],
    [172, 18, [[2, 68]]],
    [196, 20, [[2, 78]]],
    [242, 24, [[2, 97]]],
    [292, 30, [[2, 116]]],
    [346, 18, [[2, 68], [2, 69]]],
    [404, 20, [[4, 81]]],
    [466, 24, [[2, 92], [2, 93]]],
  ];

  var ALIGN = [
    null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58],
  ];

  var MAX_VERSION = 12;

  function dataCodewords(v) {
    var blocks = VERSIONS[v][2];
    var n = 0;
    for (var i = 0; i < blocks.length; i++) n += blocks[i][0] * blocks[i][1];
    return n;
  }

  function capacityBytes(v) {
    var bits = dataCodewords(v) * 8 - 4 - (v < 10 ? 8 : 16);
    return Math.floor(bits / 8);
  }

  function pickVersion(byteLen) {
    for (var v = 1; v <= MAX_VERSION; v++) {
      if (capacityBytes(v) >= byteLen) return v;
    }
    return -1;
  }

  /* ---------- 数据编码 ---------- */
  function buildCodewords(bytes, version) {
    var bits = [];
    function push(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }
    push(4, 4); // byte mode
    push(bytes.length, version < 10 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) push(bytes[i], 8);

    var cap = dataCodewords(version) * 8;
    var term = Math.min(4, cap - bits.length);
    push(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    var data = [];
    for (var b = 0; b < bits.length; b += 8) {
      var byte = 0;
      for (var k = 0; k < 8; k++) byte = (byte << 1) | bits[b + k];
      data.push(byte);
    }
    var pads = [0xec, 0x11];
    var pi = 0;
    while (data.length < dataCodewords(version)) data.push(pads[pi++ % 2]);

    /* 分块 + RS + 交织 */
    var blocks = VERSIONS[version][2];
    var eccLen = VERSIONS[version][1];
    var dataBlocks = [];
    var eccBlocks = [];
    var offset = 0;
    for (var bi = 0; bi < blocks.length; bi++) {
      for (var c = 0; c < blocks[bi][0]; c++) {
        var chunk = data.slice(offset, offset + blocks[bi][1]);
        offset += blocks[bi][1];
        dataBlocks.push(chunk);
        eccBlocks.push(rsEcc(chunk, eccLen));
      }
    }
    var out = [];
    var maxLen = 0;
    for (var d = 0; d < dataBlocks.length; d++) maxLen = Math.max(maxLen, dataBlocks[d].length);
    for (var col = 0; col < maxLen; col++) {
      for (var db = 0; db < dataBlocks.length; db++) {
        if (col < dataBlocks[db].length) out.push(dataBlocks[db][col]);
      }
    }
    for (var e = 0; e < eccLen; e++) {
      for (var eb = 0; eb < eccBlocks.length; eb++) out.push(eccBlocks[eb][e]);
    }
    return out;
  }

  /* ---------- 矩阵 ---------- */
  function Matrix(version) {
    this.version = version;
    this.size = version * 4 + 17;
    this.modules = [];
    this.func = [];
    for (var y = 0; y < this.size; y++) {
      this.modules.push(new Array(this.size).fill(0));
      this.func.push(new Array(this.size).fill(false));
    }
  }

  Matrix.prototype.set = function (x, y, dark, isFunc) {
    this.modules[y][x] = dark ? 1 : 0;
    if (isFunc) this.func[y][x] = true;
  };

  Matrix.prototype.drawFinder = function (cx, cy) {
    for (var dy = -4; dy <= 4; dy++) {
      for (var dx = -4; dx <= 4; dx++) {
        var x = cx + dx;
        var y = cy + dy;
        if (x < 0 || y < 0 || x >= this.size || y >= this.size) continue;
        var adx = Math.abs(dx);
        var ady = Math.abs(dy);
        var dist = Math.max(adx, ady);
        this.set(x, y, dist !== 2 && dist !== 4, true);
      }
    }
  };

  Matrix.prototype.drawAlignment = function (cx, cy) {
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1, true);
      }
    }
  };

  Matrix.prototype.drawFunctionPatterns = function () {
    var size = this.size;
    for (var i = 0; i < size; i++) {
      this.set(6, i, i % 2 === 0, true);
      this.set(i, 6, i % 2 === 0, true);
    }
    this.drawFinder(3, 3);
    this.drawFinder(size - 4, 3);
    this.drawFinder(3, size - 4);

    var pos = ALIGN[this.version];
    for (var a = 0; a < pos.length; a++) {
      for (var b = 0; b < pos.length; b++) {
        var x = pos[a];
        var y = pos[b];
        if (
          (x === 6 && y === 6) ||
          (x === 6 && y === size - 7) ||
          (x === size - 7 && y === 6)
        ) continue;
        this.drawAlignment(x, y);
      }
    }

    this.set(8, size - 8, 1, true);

    /* 预留格式信息区 */
    for (var k = 0; k < 9; k++) {
      if (!this.func[8][k]) this.set(k, 8, 0, true);
      if (!this.func[k][8]) this.set(8, k, 0, true);
    }
    for (var m = 0; m < 8; m++) {
      this.set(size - 1 - m, 8, 0, true);
      this.set(8, size - 1 - m, 0, true);
    }

    /* 版本信息（v>=7） */
    if (this.version >= 7) {
      for (var v = 0; v < 6; v++) {
        for (var w = 0; w < 3; w++) {
          this.set(size - 11 + w, v, 0, true);
          this.set(v, size - 11 + w, 0, true);
        }
      }
    }
  };

  Matrix.prototype.drawCodewords = function (codewords) {
    var size = this.size;
    var bitIndex = 0;
    var total = codewords.length * 8;
    var upward = true;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var y = upward ? size - 1 - vert : vert;
          if (this.func[y][x]) continue;
          var bit = 0;
          if (bitIndex < total) {
            bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
            bitIndex++;
          }
          this.modules[y][x] = bit;
        }
      }
      upward = !upward;
    }
  };

  Matrix.prototype.applyMask = function (mask) {
    var size = this.size;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (this.func[y][x]) continue;
        var invert;
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break;
          case 1: invert = y % 2 === 0; break;
          case 2: invert = x % 3 === 0; break;
          case 3: invert = (x + y) % 3 === 0; break;
          case 4: invert = (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0; break;
          case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
          case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
          default: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        }
        if (invert) this.modules[y][x] ^= 1;
      }
    }
  };

  Matrix.prototype.drawFormat = function (mask) {
    var size = this.size;
    var data = (1 << 3) | mask; /* L = 01 */
    var rem = data;
    for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    var bits = ((data << 10) | rem) ^ 0x5412;

    function bit(n) { return (bits >>> n) & 1; }

    for (var a = 0; a <= 5; a++) this.set(8, a, bit(a), true);
    this.set(8, 7, bit(6), true);
    this.set(8, 8, bit(7), true);
    this.set(7, 8, bit(8), true);
    for (var b = 9; b < 15; b++) this.set(14 - b, 8, bit(b), true);

    for (var c = 0; c < 8; c++) this.set(size - 1 - c, 8, bit(c), true);
    for (var d = 8; d < 15; d++) this.set(8, size - 15 + d, bit(d), true);
    this.set(8, size - 8, 1, true);
  };

  Matrix.prototype.drawVersion = function () {
    if (this.version < 7) return;
    var rem = this.version;
    for (var i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    var bits = (this.version << 12) | rem;
    for (var k = 0; k < 18; k++) {
      var bit = (bits >>> k) & 1;
      var a = this.size - 11 + (k % 3);
      var b = Math.floor(k / 3);
      this.set(a, b, bit, true);
      this.set(b, a, bit, true);
    }
  };

  /* ---------- 掩码评分 ---------- */
  function penalty(m) {
    var size = m.length;
    var score = 0;
    var x, y, run, dark;

    for (y = 0; y < size; y++) {
      run = 1;
      for (x = 1; x < size; x++) {
        if (m[y][x] === m[y][x - 1]) {
          run++;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (x = 0; x < size; x++) {
      run = 1;
      for (y = 1; y < size; y++) {
        if (m[y][x] === m[y - 1][x]) {
          run++;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }

    for (y = 0; y < size - 1; y++) {
      for (x = 0; x < size - 1; x++) {
        var v = m[y][x];
        if (v === m[y][x + 1] && v === m[y + 1][x] && v === m[y + 1][x + 1]) score += 3;
      }
    }

    var pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    var pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    function match(get) {
      var s = 0;
      for (var i = 0; i + 11 <= size; i++) {
        var ok1 = true;
        var ok2 = true;
        for (var j = 0; j < 11; j++) {
          var bit = get(i + j);
          if (bit !== pat1[j]) ok1 = false;
          if (bit !== pat2[j]) ok2 = false;
        }
        if (ok1) s += 40;
        if (ok2) s += 40;
      }
      return s;
    }
    for (y = 0; y < size; y++) {
      (function (yy) { score += match(function (i) { return m[yy][i]; }); })(y);
    }
    for (x = 0; x < size; x++) {
      (function (xx) { score += match(function (i) { return m[i][xx]; }); })(x);
    }

    dark = 0;
    for (y = 0; y < size; y++) for (x = 0; x < size; x++) dark += m[y][x];
    var ratio = Math.abs((dark * 100) / (size * size) - 50);
    score += Math.floor(ratio / 5) * 10;
    return score;
  }

  /* ---------- 生成 ---------- */
  function encode(text) {
    var bytes = new TextEncoder().encode(String(text));
    var version = pickVersion(bytes.length);
    if (version < 0) return null;

    var codewords = buildCodewords(Array.from(bytes), version);
    var best = null;
    for (var mask = 0; mask < 8; mask++) {
      var m = new Matrix(version);
      m.drawFunctionPatterns();
      m.drawCodewords(codewords);
      m.applyMask(mask);
      m.drawFormat(mask);
      m.drawVersion();
      var p = penalty(m.modules);
      if (!best || p < best.p) best = { p: p, m: m };
    }
    return best.m;
  }

  function toSVG(matrix, px, opts) {
    opts = opts || {};
    var quiet = 4;
    var size = matrix.size;
    var total = size + quiet * 2;
    var path = '';
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (matrix.modules[y][x]) path += 'M' + (x + quiet) + ' ' + (y + quiet) + 'h1v1h-1z';
      }
    }
    var dark = opts.dark || '#0b1020';
    var light = opts.light || '#ffffff';
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total + '" ' +
      'width="' + (px || 240) + '" height="' + (px || 240) + '" shape-rendering="crispEdges" role="img" aria-label="二维码">' +
      '<rect width="' + total + '" height="' + total + '" fill="' + light + '"/>' +
      '<path d="' + path + '" fill="' + dark + '"/>' +
      '</svg>'
    );
  }

  global.CMB_QR = {
    /** 把文本编码成 SVG；超过容量返回 null */
    svg: function (text, px, opts) {
      try {
        var m = encode(text);
        if (!m) return null;
        return toSVG(m, px, opts);
      } catch (e) {
        return null;
      }
    },
    /** 只取矩阵，测试用 */
    matrix: function (text) {
      var m = encode(text);
      return m ? m.modules : null;
    },
    /** 当前最多能编码多少字节 */
    capacity: function () {
      return capacityBytes(MAX_VERSION);
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
