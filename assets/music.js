/* ==========================================================================
   圣诞树信箱 · 背景音乐
   --------------------------------------------------------------------------
   用 Web Audio 实时合成的一段轻柔圣诞音乐盒（3/4 拍，72 BPM）。
   · 没有任何音频文件，也不请求网络
   · 音乐盒音色 + 柔和铺底 + 稀疏分解和弦，循环无缝
   · 浏览器要求先有用户操作才允许出声，所以由第一次点击／按键启动
   ========================================================================== */
(function (global) {
  'use strict';

  var BPM = 72;
  var BEATS = 3;                       // 3/4 拍
  var BEAT_SEC = 60 / BPM;
  var BAR_SEC = BEAT_SEC * BEATS;

  var SEMI = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };

  function freq(name) {
    var m = /^([A-G]#?)(-?\d)$/.exec(name);
    if (!m) return 0;
    var midi = SEMI[m[1]] + (parseInt(m[2], 10) + 1) * 12;
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  /* ---------------- 曲式 ----------------
     16 小节 = 40 秒左右一循环。
     chord：铺底和弦；mel：[拍位, 音名, 时值(拍)]；arp：是否加分解和弦
  */
  var SONG = [
    { chord: ['C3', 'E4', 'G4'], mel: [[0, 'E5', 2], [2, 'G5', 1]], arp: true },
    { chord: ['A2', 'C4', 'E4'], mel: [[0, 'A5', 2], [2, 'E5', 1]], arp: true },
    { chord: ['F2', 'A3', 'C4'], mel: [[0, 'F5', 2], [2, 'C5', 1]], arp: true },
    { chord: ['G2', 'B3', 'D4'], mel: [[0, 'D5', 1], [1, 'B4', 1], [2, 'G4', 1]], arp: true },

    { chord: ['C3', 'E4', 'G4'], mel: [[0, 'C5', 2], [2, 'E5', 1]], arp: true },
    { chord: ['A2', 'C4', 'E4'], mel: [[0, 'A4', 2], [2, 'C5', 1]], arp: true },
    { chord: ['F2', 'A3', 'C4'], mel: [[0, 'F5', 1], [1, 'E5', 1], [2, 'D5', 1]], arp: true },
    { chord: ['G2', 'B3', 'D4'], mel: [[0, 'B4', 2], [2, 'G4', 1]], arp: true },

    { chord: ['F2', 'A3', 'C4'], mel: [[0, 'A5', 2], [2, 'G5', 1]], arp: true },
    { chord: ['C3', 'E4', 'G4'], mel: [[0, 'E5', 2], [2, 'C5', 1]], arp: true },
    { chord: ['G2', 'B3', 'D4'], mel: [[0, 'D5', 2], [2, 'B4', 1]], arp: true },
    { chord: ['A2', 'C4', 'E4'], mel: [[0, 'C5', 2], [2, 'A4', 1]], arp: true },

    { chord: ['F2', 'A3', 'C4'], mel: [[0, 'A4', 1], [1, 'C5', 1], [2, 'F5', 1]], arp: true },
    { chord: ['G2', 'B3', 'D4'], mel: [[0, 'B4', 2], [2, 'D5', 1]], arp: true },
    { chord: ['C3', 'E4', 'G4'], mel: [[0, 'C5', 3]], arp: true },
    { chord: ['C3', 'E4', 'G4'], mel: [[0, 'G4', 3]], arp: false },
  ];

  /* ---------------- 状态 ---------------- */
  var ctx = null;
  var master = null;
  var analyser = null;
  var padBus = null;
  var bellBus = null;
  var timer = null;
  var barIndex = 0;
  var startAt = 0;
  var on = false;

  function makeImpulse(seconds, decay) {
    var rate = ctx.sampleRate;
    var len = Math.floor(rate * seconds);
    var buf = ctx.createBuffer(2, len, rate);
    for (var ch = 0; ch < 2; ch++) {
      var data = buf.getChannelData(ch);
      for (var i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  function build() {
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return false;
    if (ctx) return true;
    try {
      ctx = new AC();
    } catch (e) {
      return false;
    }

    master = ctx.createGain();
    master.gain.value = 0;

    var tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 4800;
    tone.Q.value = 0.4;

    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;

    var verb = ctx.createConvolver();
    verb.buffer = makeImpulse(2.8, 2.4);
    var wet = ctx.createGain();
    wet.gain.value = 0.34;

    bellBus = ctx.createGain();
    bellBus.gain.value = 0.9;
    padBus = ctx.createGain();
    padBus.gain.value = 0.5;

    var padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 1100;

    bellBus.connect(master);
    padBus.connect(padFilter);
    padFilter.connect(master);

    master.connect(tone);
    tone.connect(analyser);
    analyser.connect(ctx.destination);

    master.connect(verb);
    verb.connect(wet);
    wet.connect(ctx.destination);

    return true;
  }

  /* ---------------- 音色 ---------------- */
  function bell(t, f, dur, gain) {
    var o1 = ctx.createOscillator();
    o1.type = 'sine';
    o1.frequency.value = f;

    var o2 = ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.value = f * 2.002;

    var g2 = ctx.createGain();
    g2.gain.value = 0.24;

    var env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(gain, t + 0.014);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    o1.connect(env);
    o2.connect(g2);
    g2.connect(env);
    env.connect(bellBus);

    o1.start(t);
    o2.start(t);
    o1.stop(t + dur + 0.05);
    o2.stop(t + dur + 0.05);
  }

  function pad(t, freqs, dur, gain) {
    for (var i = 0; i < freqs.length; i++) {
      var o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = freqs[i];
      var det = ctx.createOscillator();
      det.type = 'sine';
      det.frequency.value = freqs[i] * 1.005;

      var g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain, t + dur * 0.45);
      g.gain.linearRampToValueAtTime(0, t + dur);

      var gd = ctx.createGain();
      gd.gain.setValueAtTime(0, t);
      gd.gain.linearRampToValueAtTime(gain * 0.5, t + dur * 0.45);
      gd.gain.linearRampToValueAtTime(0, t + dur);

      o.connect(g);
      det.connect(gd);
      g.connect(padBus);
      gd.connect(padBus);

      o.start(t);
      det.start(t);
      o.stop(t + dur + 0.1);
      det.stop(t + dur + 0.1);
    }
  }

  function playBar(bar, t) {
    /* 铺底：整小节 */
    pad(t, bar.chord.map(freq), BAR_SEC * 1.02, 0.05);

    /* 分解和弦：六个八分音符 */
    if (bar.arp) {
      var tones = [bar.chord[0], bar.chord[2], bar.chord[1], bar.chord[2], bar.chord[1], bar.chord[2]];
      for (var i = 0; i < 6; i++) {
        bell(t + i * (BEAT_SEC / 2), freq(tones[i]) * 2, 1.1, 0.028);
      }
    }

    /* 旋律 */
    for (var m = 0; m < bar.mel.length; m++) {
      var note = bar.mel[m];
      bell(t + note[0] * BEAT_SEC, freq(note[1]), Math.min(2.4, note[2] * BEAT_SEC * 1.6), 0.14);
    }
  }

  function tick() {
    if (!ctx || !on) return;
    var now = ctx.currentTime;
    while (startAt + barIndex * BAR_SEC < now + 1.2) {
      playBar(SONG[barIndex % SONG.length], startAt + barIndex * BAR_SEC);
      barIndex++;
    }
  }

  /* ---------------- 对外 ---------------- */
  function start() {
    if (!build()) return false;
    if (ctx.state === 'suspended') ctx.resume();
    if (on) return true;
    on = true;
    startAt = ctx.currentTime + 0.25;
    barIndex = 0;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setValueAtTime(0.0001, ctx.currentTime);
    master.gain.linearRampToValueAtTime(0.5, ctx.currentTime + 2.2);
    tick();
    clearInterval(timer);
    timer = setInterval(tick, 200);
    return true;
  }

  function stop() {
    on = false;
    clearInterval(timer);
    timer = null;
    if (!ctx || !master) return;
    var t = ctx.currentTime;
    master.gain.cancelScheduledValues(t);
    master.gain.setValueAtTime(master.gain.value, t);
    master.gain.linearRampToValueAtTime(0.0001, t + 1.2);
  }

  function level() {
    if (!analyser) return 0;
    var buf = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buf);
    var sum = 0;
    for (var i = 0; i < buf.length; i++) {
      var v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / buf.length);
  }

  /* 切到后台就暂停，省电 */
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', function () {
      if (!ctx) return;
      if (document.hidden) {
        if (ctx.state === 'running') ctx.suspend();
      } else if (on && ctx.state === 'suspended') {
        ctx.resume();
      }
    });
  }

  global.CMB_Music = {
    start: start,
    stop: stop,
    isOn: function () { return on; },
    level: level,
    supported: function () {
      return !!(global.AudioContext || global.webkitAudioContext);
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
