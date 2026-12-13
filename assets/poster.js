/* ==========================================================================
   圣诞树信箱 · 分享海报
   --------------------------------------------------------------------------
   用 Canvas 画一张 1080×1600 的海报：
   圣诞树 + 「扫码给 XXX 写信」 + 二维码 + 信箱指纹。
   二维码由 assets/qr.js 生成，全部在本机完成，不请求任何外部服务。
   ========================================================================== */
(function (global) {
  'use strict';

  var W = 1080;
  var H = 1600;

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawStar(ctx, cx, cy, outer, inner, fill) {
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var r = i % 2 === 0 ? outer : inner;
      var a = (Math.PI / 5) * i - Math.PI / 2;
      var x = cx + Math.cos(a) * r;
      var y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  function drawTree(ctx, cx, apexY, height, baseW) {
    /* 树干（先画，被树冠压住） */
    var trunkTop = apexY + height * 0.86;
    ctx.fillStyle = '#5b3a22';
    roundRect(ctx, cx - 24, trunkTop, 48, height * 0.2, 10);
    ctx.fill();

    var tiers = 4;
    for (var i = 0; i < tiers; i++) {
      var tw = baseW * (0.52 + 0.16 * i);
      var th = height * 0.42;
      var ty = apexY + (height - th) * (i / (tiers - 1)) * 0.78;
      var g = ctx.createLinearGradient(cx - tw / 2, ty, cx + tw / 2, ty + th);
      g.addColorStop(0, '#2f9668');
      g.addColorStop(0.55, '#17704f');
      g.addColorStop(1, '#0a3a2b');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(cx, ty);
      ctx.quadraticCurveTo(cx - tw * 0.34, ty + th * 0.5, cx - tw / 2, ty + th);
      ctx.quadraticCurveTo(cx, ty + th - 34, cx + tw / 2, ty + th);
      ctx.quadraticCurveTo(cx + tw * 0.34, ty + th * 0.5, cx, ty);
      ctx.closePath();
      ctx.fill();
    }

    /* 树干 */
    ctx.fillStyle = '#5b3a22';
    ctx.fillRect(cx - 26, apexY + height * 0.9, 52, height * 0.16);

    /* 彩灯 */
    var palette = ['#ffd98a', '#ff8a7a', '#8ef0c4', '#9fc6ff', '#fff6d8'];
    for (var k = 0; k < 46; k++) {
      var t = k / 46;
      var yy = apexY + height * (0.05 + 0.88 * t);
      var spread = baseW * (0.12 + 0.42 * t);
      var xx = cx + Math.sin(k * 2.4) * spread;
      ctx.beginPath();
      ctx.arc(xx, yy, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = palette[k % palette.length];
      ctx.globalAlpha = 0.9;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    /* 顶星 */
    var glow = ctx.createRadialGradient(cx, apexY - 26, 4, cx, apexY - 26, 110);
    glow.addColorStop(0, 'rgba(255,231,168,0.85)');
    glow.addColorStop(1, 'rgba(255,201,95,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, apexY - 26, 110, 0, Math.PI * 2);
    ctx.fill();
    drawStar(ctx, cx, apexY - 26, 46, 19, '#ffe08a');
  }

  function drawQR(ctx, matrix, x, y, size) {
    var n = matrix.length;
    var cell = Math.floor(size / n);
    var real = cell * n;
    var ox = x + (size - real) / 2;
    var oy = y + (size - real) / 2;
    ctx.fillStyle = '#0b1020';
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        if (matrix[r][c]) ctx.fillRect(ox + c * cell, oy + r * cell, cell, cell);
      }
    }
  }

  /**
   * @param {{name:string, fp:string, url:string}} opt
   * @returns {HTMLCanvasElement|null}
   */
  function render(opt) {
    if (!global.CMB_QR) return null;
    var matrix = global.CMB_QR.matrix(opt.url);
    if (!matrix) return null;

    var canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext('2d');

    /* 背景 */
    var bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0a1430');
    bg.addColorStop(0.45, '#081226');
    bg.addColorStop(1, '#050a16');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    var halo = ctx.createRadialGradient(W / 2, 320, 60, W / 2, 320, 520);
    halo.addColorStop(0, 'rgba(47,150,104,0.35)');
    halo.addColorStop(1, 'rgba(10,20,40,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, W, 900);

    /* 星星（固定种子，每张一样） */
    var seed = 20261225;
    function rnd() {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    }
    for (var i = 0; i < 90; i++) {
      var x = rnd() * W;
      var y = rnd() * 820;
      var r = rnd() * 2.2 + 0.8;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,' + (0.25 + rnd() * 0.55) + ')';
      ctx.fill();
    }

    /* 雪地 */
    var snow = ctx.createRadialGradient(W / 2, 830, 40, W / 2, 830, 420);
    snow.addColorStop(0, 'rgba(226,238,255,0.95)');
    snow.addColorStop(1, 'rgba(160,182,214,0.35)');
    ctx.fillStyle = snow;
    ctx.beginPath();
    ctx.ellipse(W / 2, 838, 380, 56, 0, 0, Math.PI * 2);
    ctx.fill();

    /* 标题 */
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f2c66d';
    ctx.font = '600 86px "Songti SC","Noto Serif SC","Source Han Serif SC","STSong","SimSun",serif';
    ctx.fillText('圣诞树信箱', W / 2, 168);
    ctx.fillStyle = 'rgba(200,211,232,0.8)';
    ctx.font = '30px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif';
    ctx.fillText('把想说的话，挂在圣诞树上', W / 2, 226);

    /* 树 */
    drawTree(ctx, W / 2, 300, 520, 560);

    /* 卡片 */
    var cardX = 250;
    var cardY = 850;
    var cardW = 580;
    var cardH = 600;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 50;
    ctx.shadowOffsetY = 18;
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, cardX, cardY, cardW, cardH, 36);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = '#0b1020';
    ctx.font = '600 40px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('给「' + opt.name + '」写信', W / 2, cardY + 72);

    ctx.fillStyle = '#6b7891';
    ctx.font = '24px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('手机扫一扫，直接打开写信页面', W / 2, cardY + 114);

    drawQR(ctx, matrix, cardX + 95, cardY + 146, 390);

    ctx.fillStyle = '#8a94a8';
    ctx.font = '22px ui-monospace,Menlo,Consolas,monospace';
    ctx.fillText('信箱指纹 ' + opt.fp, W / 2, cardY + cardH - 34);

    /* 底部 */
    ctx.fillStyle = 'rgba(240,195,104,0.9)';
    ctx.font = '30px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('信会用两把钥匙锁住，圣诞夜才打开', W / 2, 1524);
    ctx.fillStyle = 'rgba(140,155,182,0.75)';
    ctx.font = '22px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('端到端加密 · 双密钥 · 纯静态', W / 2, 1566);

    return canvas;
  }

  global.CMB_Poster = { render: render, width: W, height: H };
})(typeof window !== 'undefined' ? window : globalThis);
