/* ==========================================================================
   圣诞树信箱 · 站点配置
   --------------------------------------------------------------------------
   这是整个网页唯一需要你手动改的文件。改完刷新即可生效（纯静态，不需要编译）。
   ========================================================================== */
window.CMB_CONFIG = {
  /* 站点名称（显示在标题和分享卡片上） */
  siteName: '圣诞树信箱',

  /* 一句话副标题 */
  tagline: '把想说的话，挂在圣诞树上，等圣诞夜再打开',

  /* ------------------------------------------------------------------
     公钥 1 —— 用来加密「留言正文」
     · 可以公开：写在网页里、发给任何人都没关系。
     · 拿到它只能「上锁」，解不开任何东西。
     · 想换一套新的：运行 `node tools/gen-key1.mjs`，
       或打开 setup.html 在浏览器里生成，然后把新的公钥贴到这里。
     ------------------------------------------------------------------ */
  publicKey1:
    'CMB2-PUB1.eyJrdHkiOiJFQyIsImNydiI6IlAtMjU2IiwieCI6IlFCQ2hnYXBDWS1vR0ktQTRTcnFDMS1EMmhXY0IyTFdzX3BqV1BpcG91ck0iLCJ5IjoiZ1FqYl9ENzRvbFBKY210OUZlcjFWWHpnQjhXVnVPODE4a05qMXhndWF2SSJ9',

  /* ------------------------------------------------------------------
     私钥 1 —— 用来解开「留言正文」（阅读密钥）
     · 平时必须是占位符：页面会显示倒计时，任何人都打不开正文。
     · 圣诞节当天，把 ../ChristmasTreeMailbox-keys/key1-secret.txt 里那串
       `CMB2-K1.xxxxx` 替换到下面，保存并刷新，全树的信同时打开。
     · 也可以不改这个文件，直接访问 index.html#k1=CMB2-K1.xxxxx
     · ⚠️ 千万不要把私钥写进公开的网页 / 仓库 —— 那就等于提前公开了。
     ------------------------------------------------------------------ */
  privateKey1: 'CMB2-K1.eyJrdHkiOiJFQyIsImNydiI6IlAtMjU2IiwieCI6IlFCQ2hnYXBDWS1vR0ktQTRTcnFDMS1EMmhXY0IyTFdzX3BqV1BpcG91ck0iLCJ5IjoiZ1FqYl9ENzRvbFBKY210OUZlcjFWWHpnQjhXVnVPODE4a05qMXhndWF2SSIsImQiOiJINGFSY2lYRFZQLW1KUksxUERUd1c5UUQ5TXNadjdJT3A2QjdXTUp2RDhNIn0',

  /* ------------------------------------------------------------------
     开启时间（东八区）。
     · 留空 = 自动取「最近的 12 月 25 日 00:00」；
     · 想提前/延后，写成 '2026-12-25T00:00:00+08:00' 这种格式。
     ------------------------------------------------------------------ */
  unlockAt: '',

  /* 是否允许用 URL 参数临时覆盖私钥（#k1=...），方便你自己验收 */
  allowUrlKey: true,

  /* 分享链接的站点地址。留空 = 自动使用当前网页地址 */
  shareBaseUrl: '',

  /* 单条留言最大字数 */
  maxMessageLength: 600,
};
