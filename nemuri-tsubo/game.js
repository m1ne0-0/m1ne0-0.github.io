"use strict";
/* ============================================================
   ねむりツボ（仮）絵版 — 寝てる女の子のツボ押し＋マッサージ
   描画：ベース絵＋状態差分イラスト（呼吸in/out・反応強）のクロスフェード
         ＋カメラの微移動・寄り＋2Dオーバーレイ（HUD/演出）
   ※絵自体は一切変形しない（メッシュ変形は「歪んで見える」ため廃止）
   操作：光るツボをタップで押す／コリの線をなぞってほぐす
   目的：艶ゲージ満タンで大満足→次の人へ。起こしたら終了
   ============================================================ */

const CONFIG = {
  relaxNeed: 100,
  perfect: { relax: 12, score: 100 },
  good:    { relax: 6,  score: 50  },
  lineReward: { relax: 16, score: 150 },
  clearBonus: 300,
  expireWake: 1,
  difficulty(idx){
    return {
      spotLife:  Math.max(1.6, 2.6 - idx * 0.16),
      spawnMin:  Math.max(0.75, 1.15 - idx * 0.08),
      spawnMax:  Math.max(1.2, 1.9 - idx * 0.12),
      goodWake:  1.2 + idx * 0.35,
      missWake:  2.2 + idx * 0.30,
      wakeDecay: Math.max(1.1, 2.4 - idx * 0.18),
      lineTime:  8,
      lineBins:  14,
      lineNeed:  0.85,
    };
  }
};

/* ---------- 画面・Canvas ---------- */
const stage = document.getElementById('stage');
const cv = document.getElementById('game');
const ctx = cv.getContext('2d');
const glcv = document.getElementById('gl');
const muteBtn = document.getElementById('btn-mute');
let W = 0, H = 0, DPR = 1;
/* 上部セーフエリア／アプリ内ブラウザのクロームで隠れる量（CSS px）と、
   それを加味したキャンバスHUDの上端。HTML側ボタンは env(safe-area-inset-top)
   で避けているが、キャンバス描画は生座標のため同じ量だけ潜って切れていた */
let safeTop = 0;
let HUD_TOP = 14;

/* ---------- イラストとカバーフィット ---------- */
const artImg = new Image();
let artReady = false;
let ART_W = 768, ART_H = 1360;   /* 読み込み前の仮値（実ファイルと同寸） */
const cover = { dw: 0, dh: 0, ox: 0, oy: 0 };
function computeCover(){
  const scale = Math.max(W / ART_W, H / ART_H);
  cover.dw = ART_W * scale;
  cover.dh = ART_H * scale;
  cover.ox = (W - cover.dw) / 2;
  cover.oy = H - cover.dh;       /* 足元が切れないよう下端アンカー */
  if (cover.oy < H - cover.dh) cover.oy = H - cover.dh;
  if (cover.dh <= H) cover.oy = (H - cover.dh) / 2;
}
function artToScreen(ax, ay){
  return { x: cover.ox + ax * cover.dw, y: cover.oy + ay * cover.dh };
}
artImg.onload = () => {
  ART_W = artImg.naturalWidth; ART_H = artImg.naturalHeight;
  artReady = true;
  computeCover();
};
if (window.ART_DATA) artImg.src = window.ART_DATA;

/* 状態差分イラスト（ベースと同一構図・編集で作成。読み込み失敗時はベースのみで動く） */
const varImgs = { in: null, out: null, react: null };
const varReady = { in: false, out: false, react: false };
if (window.ART_VARIANTS){
  for (const key of ['in', 'out', 'react']){
    const im = new Image();
    im.onload = () => { varReady[key] = true; };
    im.src = window.ART_VARIANTS[key];
    varImgs[key] = im;
  }
}

/* ---------- カメラ（絵は変形しない。画面側の寄り・微移動だけで生命感を出す） ---------- */
const cam = { s: 1, tx: 0, ty: 0, fx: 0.47, fy: 0.42 };
function camApply(x, y){
  return {
    x: cam.fx * W + (x - cam.fx * W) * cam.s + cam.tx,
    y: cam.fy * H + (y - cam.fy * H) * cam.s + cam.ty,
  };
}
function camPoint(ax, ay){
  const b = artToScreen(ax, ay);
  return camApply(b.x, b.y);
}
function updateCam(now){
  const p = person;
  let sT = 1, txT = 0, tyT = 0;
  if (p){
    const s = Math.sin(p.breath), d = p.breathDepth || 1;
    sT += 0.006 * s * d;                       /* 呼吸に合わせた、ごく小さな寄り／引き */
    tyT += -1.1 * s * d;
    const pe = p.camPush * p.camPush * (3 - 2 * p.camPush);
    sT += 0.045 * pe;                          /* 反応時はそっと寄る */
    txT += Math.sin(now * 0.00021) * 1.3;       /* ゆっくりした漂い */
    tyT += Math.cos(now * 0.00017) * 1.1;
  }
  const k = 0.08;
  cam.s += (sT - cam.s) * k;
  cam.tx += (txT - cam.tx) * k;
  cam.ty += (tyT - cam.ty) * k;
}

/* ---------- 差分ブレンド量（状態→見た目） ---------- */
function blendWeights(){
  const p = person;
  let inW = 0, outW = 0, reactW = 0;
  if (p){
    const s = Math.sin(p.breath);
    const d = Math.min(1.35, p.breathDepth || 1);
    inW = Math.pow(Math.max(0, s), 1.35) * 0.88 * Math.min(1, d);
    outW = Math.pow(Math.max(0, -s), 1.35) * 0.88 * Math.min(1, d);
    if (p.react){
      const e = Math.sin(Math.PI * Math.min(1, p.react.t / p.react.dur));
      reactW = e * (0.30 + 0.70 * (p.react.power || 0.6));
    }
    const rf = p.relax / CONFIG.relaxNeed;
    if (rf > 0.7) reactW = Math.max(reactW, (rf - 0.7) * 1.1);   /* 艶めき後半はほんのり反応差分 */
    if (p.mode === 'clear') reactW = Math.max(reactW, 0.6);
  }
  return { inW, outW, reactW };
}

/* 人ごとの色味差分（#gl キャンバス要素へのCSSフィルタで適用する） */
const FILTER_PRESETS = [
  { hue: 0.00, sat: 1.00, bri: 1.00 },
  { hue: -0.16, sat: 1.05, bri: 0.99 },
  { hue: 0.21, sat: 0.96, bri: 1.01 },
  { hue: 0.38, sat: 1.00, bri: 0.98 },
  { hue: -0.38, sat: 1.03, bri: 1.00 },
  { hue: 0.10, sat: 0.93, bri: 1.02 },
];
let filterCur = { hue: 0, sat: 1, bri: 1 };
let filterTarget = { hue: 0, sat: 1, bri: 1 };

/* ---------- アート描画（#gl キャンバスへ2Dで。絵自体は一切歪ませない） ---------- */
const artCtx = glcv.getContext('2d');
function renderArt(now){
  if (!artReady || !artCtx) return;
  artCtx.setTransform(DPR, 0, 0, DPR, 0, 0);
  artCtx.fillStyle = '#1d1626';
  artCtx.fillRect(0, 0, W, H);
  const tl = camApply(cover.ox, cover.oy);
  const dw = cover.dw * cam.s, dh = cover.dh * cam.s;
  const bw = blendWeights();
  artCtx.globalAlpha = 1;
  artCtx.drawImage(artImg, tl.x, tl.y, dw, dh);
  if (varReady.in && bw.inW > 0.004){ artCtx.globalAlpha = bw.inW; artCtx.drawImage(varImgs.in, tl.x, tl.y, dw, dh); }
  if (varReady.out && bw.outW > 0.004){ artCtx.globalAlpha = bw.outW; artCtx.drawImage(varImgs.out, tl.x, tl.y, dw, dh); }
  if (varReady.react && bw.reactW > 0.004){ artCtx.globalAlpha = Math.min(1, bw.reactW); artCtx.drawImage(varImgs.react, tl.x, tl.y, dw, dh); }
  artCtx.globalAlpha = 1;
}

function measureSafeTop(r){
  let v = 0;
  const n = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat'));
  if (!isNaN(n)) v = n;
  if (muteBtn){
    /* ボタンは top: calc(env(safe-area-inset-top) + 10px) で置かれ実表示位置が正。
       キャンバス座標系でのボタン上端から逆算し、CSS変数の読みと相互確認する */
    const fromBtn = muteBtn.getBoundingClientRect().top - r.top - 10;
    if (!isNaN(fromBtn)) v = Math.max(v, fromBtn);
  }
  safeTop = Math.max(0, Math.min(v, H * 0.35));
  HUD_TOP = 14 + safeTop;
}
function resize(){
  const r = stage.getBoundingClientRect();
  DPR = Math.min(window.devicePixelRatio || 1, 1.5);
  W = r.width; H = r.height;
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  glcv.width = Math.round(W * DPR);
  glcv.height = Math.round(H * DPR);
  measureSafeTop(r);
  computeCover();
}
window.addEventListener('resize', resize);
if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);


/* 全体グレイン：生成ノイズを敷くだけ（毎フレーム再描画しない） */
(function makeGrain(){
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4){
    const v = 110 + Math.random() * 70;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const el = document.getElementById('grain');
  if (el) el.style.backgroundImage = 'url(' + c.toDataURL() + ')';
})();
/* ---------- 状態管理 ---------- */
const STATE = { TITLE:'title', PLAY:'play', END:'end' };
let state = STATE.TITLE;
const el = id => document.getElementById(id);
function showScreen(name){
  el('screen-title').classList.toggle('hidden', name !== STATE.TITLE);
  el('screen-end').classList.toggle('hidden', name !== STATE.END);
}
function setState(next){
  state = next;
  showScreen(next === STATE.PLAY ? null : next);
}
function showBanner(text){
  const b = el('banner');
  b.textContent = text;
  b.classList.remove('show');
  void b.offsetWidth;
  b.classList.add('show');
}

/* ---------- 音（Web Audio・自作合成のみ） ---------- */
let AC = null, master = null, muted = false;
function ensureAudio(){
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return;
  AC = new Ctor();
  master = AC.createGain();
  master.gain.value = muted ? 0 : 0.9;
  master.connect(AC.destination);
}
function noiseBuffer(){
  const len = AC.sampleRate * 0.3;
  const buf = AC.createBuffer(1, len, AC.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}
let _noiseBuf = null;
function breathNoise(dur, vol, freq){
  if (!AC || muted) return;
  if (!_noiseBuf) _noiseBuf = noiseBuffer();
  const t = AC.currentTime;
  const src = AC.createBufferSource(); src.buffer = _noiseBuf; src.loop = true;
  const f = AC.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 700; f.Q.value = 0.8;
  const g = AC.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.4);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f); f.connect(g); g.connect(master);
  src.start(t); src.stop(t + dur + 0.05);
}
/* 声：フォルマント2本＋ビブラート＋息成分で「声らしさ」を作る自作合成。
   type: perfect / happy / wake / soft / sigh（声まじりの吐息）/ hum（なぞり中の小さな声）/ murmur（寝言） */
function voiceSound(type, combo){
  if (!AC || muted) return;
  const t = AC.currentTime;
  let base = 300 + Math.random() * 45;
  if (combo) base *= 1 + Math.min(combo, 10) * 0.018;
  let P;
  if (type === 'perfect') P = { contour: [[0,1.05],[0.07,1.27],[0.15,1.33],[0.24,1.13],[0.37,0.94]], dur: 0.40, vol: 0.155, breath: 0.5, f1: [780, 980], f2: [1180, 1420] };
  else if (type === 'happy') P = { contour: [[0,1.09],[0.06,1.30],[0.13,1.21],[0.21,1.43],[0.31,1.28],[0.46,0.97]], dur: 0.50, vol: 0.175, breath: 0.55, f1: [820, 1020], f2: [1240, 1500] };
  else if (type === 'wake') P = { base: 255, contour: [[0,0.92],[0.09,1.17],[0.20,1.04],[0.31,0.78]], dur: 0.34, vol: 0.18, breath: 0.35, f1: [700, 900], f2: [1050, 1250] };
  else if (type === 'sigh') P = { contour: [[0,1.14],[0.16,1.03],[0.34,0.90],[0.52,0.80]], dur: 0.56, vol: 0.105, breath: 1.25, f1: [760, 640], f2: [1100, 920] };
  else if (type === 'hum') P = { base: 275, contour: [[0,1.0],[0.14,1.05],[0.30,0.96]], dur: 0.34, vol: 0.065, breath: 0.3, f1: [720, 800], f2: [1080, 1180] };
  else if (type === 'murmur') P = { base: 205, contour: [[0,1.0],[0.10,1.07],[0.22,0.96],[0.36,1.04],[0.50,0.92]], dur: 0.55, vol: 0.05, breath: 0.4, f1: [620, 700], f2: [950, 1020] };
  else P = { contour: [[0,1.0],[0.08,1.13],[0.18,1.07],[0.31,0.90]], dur: 0.34, vol: 0.125, breath: 0.4, f1: [740, 900], f2: [1100, 1300] };
  if (P.base) base = P.base + Math.random() * 25;
  const dur = P.dur;
  /* 声帯：基本波＋2倍音（輪郭は両方に同じカーブ） */
  const o = AC.createOscillator(); o.type = 'sine';
  const o2 = AC.createOscillator(); o2.type = 'triangle';
  const o2g = AC.createGain(); o2g.gain.value = 0.32;
  o.frequency.setValueAtTime(base * P.contour[0][1], t);
  P.contour.forEach(c => o.frequency.linearRampToValueAtTime(base * c[1], t + c[0]));
  o2.frequency.setValueAtTime(base * 2.01 * P.contour[0][1], t);
  P.contour.forEach(c => o2.frequency.linearRampToValueAtTime(base * 2.01 * c[1], t + c[0]));
  /* ビブラート：少し遅れて立ち上がる小さな揺れ */
  const lfo = AC.createOscillator(); lfo.frequency.value = 5.6;
  const lfoG = AC.createGain();
  lfoG.gain.setValueAtTime(0.0001, t);
  lfoG.gain.exponentialRampToValueAtTime(base * 0.013, t + Math.min(0.22, dur * 0.55));
  lfo.connect(lfoG); lfoG.connect(o.frequency); lfoG.connect(o2.frequency);
  /* フォルマント2本を並列に（母音が途中で動く） */
  const bus = AC.createGain();
  const fA = AC.createBiquadFilter(); fA.type = 'bandpass'; fA.Q.value = 1.6;
  const fB = AC.createBiquadFilter(); fB.type = 'bandpass'; fB.Q.value = 2.2;
  const gA = AC.createGain(); gA.gain.value = 0.95;
  const gB = AC.createGain(); gB.gain.value = 0.55;
  fA.frequency.setValueAtTime(P.f1[0], t);
  fA.frequency.linearRampToValueAtTime(P.f1[1], t + dur * 0.45);
  fA.frequency.linearRampToValueAtTime(P.f1[0] * 0.92, t + dur);
  fB.frequency.setValueAtTime(P.f2[0], t);
  fB.frequency.linearRampToValueAtTime(P.f2[1], t + dur * 0.45);
  fB.frequency.linearRampToValueAtTime(P.f2[0] * 0.92, t + dur);
  o.connect(bus); o2.connect(o2g); o2g.connect(bus);
  bus.connect(fA); bus.connect(fB);
  const g = AC.createGain();
  fA.connect(gA); fB.connect(gB);
  gA.connect(g); gB.connect(g); g.connect(master);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(P.vol, t + 0.05);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  /* 息の成分：フォルマントを通したノイズを声に重ねる */
  if (!_noiseBuf) _noiseBuf = noiseBuffer();
  const nsrc = AC.createBufferSource(); nsrc.buffer = _noiseBuf; nsrc.loop = true;
  const nf = AC.createBiquadFilter(); nf.type = 'bandpass'; nf.Q.value = 1.1;
  nf.frequency.setValueAtTime(P.f2[0], t);
  nf.frequency.linearRampToValueAtTime(P.f2[1], t + dur * 0.5);
  const ng = AC.createGain();
  ng.gain.setValueAtTime(0.0001, t);
  ng.gain.exponentialRampToValueAtTime(Math.max(0.0011, P.vol * 0.30 * P.breath), t + 0.06);
  ng.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  nsrc.connect(nf); nf.connect(ng); ng.connect(master);
  const stopT = t + dur + 0.05;
  o.start(t); o2.start(t); lfo.start(t); nsrc.start(t);
  o.stop(stopT); o2.stop(stopT); lfo.stop(stopT); nsrc.stop(stopT);
  breathNoise(0.12, 0.02);
}
/* 短い発声「んっ」「あっ」：短いフォルマントのピッという声。strengthで高さ・大きさ・長さが変わる */
function voiceBlip(strength){
  if (!AC || muted) return;
  const s = Math.max(0, Math.min(1, strength || 0.4));
  const t = AC.currentTime;
  const base = 315 + 110 * s + Math.random() * 30;
  const dur = 0.13 + 0.11 * s;
  const vol = 0.05 + 0.085 * s;
  const o = AC.createOscillator(); o.type = 'sine';
  const o2 = AC.createOscillator(); o2.type = 'triangle';
  const o2g = AC.createGain(); o2g.gain.value = 0.3;
  o.frequency.setValueAtTime(base * 1.06, t);
  o.frequency.exponentialRampToValueAtTime(base * (1.22 + 0.13 * s), t + dur * 0.35);
  o.frequency.exponentialRampToValueAtTime(base * 0.88, t + dur);
  o2.frequency.setValueAtTime(base * 2.02 * 1.06, t);
  o2.frequency.exponentialRampToValueAtTime(base * 2.02 * 0.9, t + dur);
  const fA = AC.createBiquadFilter(); fA.type = 'bandpass'; fA.Q.value = 1.7;
  fA.frequency.setValueAtTime(760 + 260 * s, t);
  fA.frequency.linearRampToValueAtTime(980 + 320 * s, t + dur * 0.5);
  const fB = AC.createBiquadFilter(); fB.type = 'bandpass'; fB.Q.value = 2.3;
  fB.frequency.setValueAtTime(1150 + 300 * s, t);
  const bus = AC.createGain();
  o.connect(bus); o2.connect(o2g); o2g.connect(bus);
  bus.connect(fA); bus.connect(fB);
  const g = AC.createGain();
  fA.connect(g); fB.connect(g); g.connect(master);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  if (!_noiseBuf) _noiseBuf = noiseBuffer();
  const nsrc = AC.createBufferSource(); nsrc.buffer = _noiseBuf; nsrc.loop = true;
  const nf = AC.createBiquadFilter(); nf.type = 'bandpass'; nf.Q.value = 1.1;
  nf.frequency.value = 1200 + 300 * s;
  const ng = AC.createGain();
  ng.gain.setValueAtTime(0.0001, t);
  ng.gain.exponentialRampToValueAtTime(vol * 0.35, t + 0.03);
  ng.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  nsrc.connect(nf); nf.connect(ng); ng.connect(master);
  const stopT = t + dur + 0.05;
  o.start(t); o2.start(t); nsrc.start(t);
  o.stop(stopT); o2.stop(stopT); nsrc.stop(stopT);
}
function popSound(){
  if (!AC || muted) return;
  const t = AC.currentTime;
  const o = AC.createOscillator(); o.type = 'sine';
  const g = AC.createGain();
  o.frequency.setValueAtTime(620, t);
  o.frequency.exponentialRampToValueAtTime(280, t + 0.09);
  g.gain.setValueAtTime(0.12, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.10);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + 0.12);
}
function rubSound(){ breathNoise(0.10, 0.05); }
function sighSound(){ breathNoise(0.55, 0.045, 520); }
function jingleSound(){
  if (!AC || muted) return;
  [523, 659, 784, 1046].forEach((fr, i) => {
    const t = AC.currentTime + i * 0.09;
    const o = AC.createOscillator(); o.type = 'triangle';
    const g = AC.createGain();
    o.frequency.value = fr;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.14, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.34);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + 0.4);
  });
}
function wakeSound(){
  if (!AC || muted) return;
  [660, 520, 390].forEach((fr, i) => {
    const t = AC.currentTime + i * 0.11;
    const o = AC.createOscillator(); o.type = 'square';
    const g = AC.createGain();
    o.frequency.value = fr;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.05, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + 0.2);
  });
}

/* ---------- ベスト（localStorageのみ・入力は保存しない） ---------- */
const BEST_KEY = 'nemuri-tsubo-best';
function loadBest(){ try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch(e){ return 0; } }
function saveBest(v){ try { localStorage.setItem(BEST_KEY, String(v)); } catch(e){} }

/* ---------- ボタン反応：リップル＋二度押し防止 ---------- */
function addRipple(btn, x, y){
  const r = btn.getBoundingClientRect();
  const s = document.createElement('span');
  s.className = 'ripple';
  const d = Math.max(r.width, r.height);
  s.style.width = s.style.height = d + 'px';
  s.style.left = (x - r.left) + 'px';
  s.style.top = (y - r.top) + 'px';
  btn.appendChild(s);
  setTimeout(() => s.remove(), 500);
}
function guardButton(btn, fn){
  let locked = false;
  btn.addEventListener('pointerdown', e => { addRipple(btn, e.clientX, e.clientY); });
  btn.addEventListener('click', e => {
    if (locked) return;
    locked = true;
    btn.classList.add('locked');
    try { fn(e); } finally {
      setTimeout(() => { locked = false; btn.classList.remove('locked'); }, 350);
    }
  });
}

/* ---------- ヒットストップ・画面シェイク ---------- */
let hitstopUntil = 0;
function hitstop(ms){ hitstopUntil = Math.max(hitstopUntil, performance.now() + ms); }
function inHitstop(now){ return now < hitstopUntil; }
let shakeT = 0, shakeAmp = 0;
function shake(amp, dur){ shakeAmp = Math.max(shakeAmp, amp); shakeT = Math.max(shakeT, dur); }


/* ============================================================
   ゲーム本体
   ============================================================ */
const NAMES   = ['ゆき','あかり','ほのか','みお','さくら','りん','なな','ここな','ひまり','つむぎ'];
const LINES = {
  perfect: ['んっ…そこ…','あぁ…きくぅ…','んんっ…いい…','そこ、ツボ…','ふぁ…とける…','んっ…あまい…','はぁ…とろける…'],
  good:    ['んっ…','あ…','ふぅ…','んん…','はぁ…','んふ…'],
  /* 短い感嘆ポップ（節目で頻繁に出す小さい反応） */
  popPerfect: ['んっ…！','あっ…！','んんっ…！','はぁっ…！','あぁっ…！'],
  popGood:    ['んっ','あっ','ん…','ふっ','はっ','んふっ'],
  popStroke:  ['んっ','あ…','んん…','ふぅ…','はぁ…','んっ…'],
  line:    ['あぁ〜…ほぐれる…','んっ…そこそこ…','ふぁあ…きもちいい…','はぁぁ…とける…'],
  clear:   ['大満足…♡','とろけた…','ぐっすり…ありがとう…','ふぁ…しあわせ…'],
  wake:    ['ん…？ なに…？','はっ！ 起きちゃった'],
  sleep:   ['すー…すー…','むにゃ…','あと5ふん…','ケーキ…たべたい…','ぷに…','むにゃ…あまい…'],
};
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const rand = (a, b) => a + Math.random() * (b - a);

/* ツボ位置：絵の座標（0..1）。パジャマ→施術着で見える範囲を中心に配置 */
const SPOT_DEFS = [
  { ax: 0.375, ay: 0.185 },  /* うなじ */
  { ax: 0.455, ay: 0.265 },  /* 肩甲骨の間（素肌） */
  { ax: 0.345, ay: 0.225 },  /* 左肩 */
  { ax: 0.275, ay: 0.415 },  /* 左腕 */
  { ax: 0.465, ay: 0.355 },  /* 背中 */
  { ax: 0.405, ay: 0.430 },  /* 左腰 */
  { ax: 0.565, ay: 0.425 },  /* 右腰 */
  { ax: 0.445, ay: 0.495 },  /* 尻・左 */
  { ax: 0.550, ay: 0.500 },  /* 尻・右 */
  { ax: 0.425, ay: 0.600 },  /* 左太もも */
  { ax: 0.555, ay: 0.605 },  /* 右太もも */
  { ax: 0.445, ay: 0.765 },  /* 左ふくらはぎ */
  { ax: 0.550, ay: 0.775 },  /* 右ふくらはぎ */
  { ax: 0.475, ay: 0.945 },  /* 左足裏 */
  { ax: 0.525, ay: 0.950 },  /* 右足裏 */
];
/* コリの線：2次ベジェ（始点・制御点・終点、絵座標） */
const LINE_DEFS = [
  { p0: { ax: 0.455, ay: 0.295 }, pc: { ax: 0.470, ay: 0.400 }, p1: { ax: 0.495, ay: 0.505 } },  /* 背骨沿い */
  { p0: { ax: 0.425, ay: 0.555 }, pc: { ax: 0.430, ay: 0.670 }, p1: { ax: 0.445, ay: 0.790 } },  /* 左脚 */
  { p0: { ax: 0.555, ay: 0.560 }, pc: { ax: 0.555, ay: 0.680 }, p1: { ax: 0.545, ay: 0.800 } },  /* 右脚 */
  { p0: { ax: 0.390, ay: 0.440 }, pc: { ax: 0.485, ay: 0.420 }, p1: { ax: 0.580, ay: 0.435 } },  /* 腰 */
];
function quadArt(def, t){
  const a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
  return {
    ax: a * def.p0.ax + b * def.pc.ax + c * def.p1.ax,
    ay: a * def.p0.ay + b * def.pc.ay + c * def.p1.ay,
  };
}

let run = null;
let person = null;
let particles = [];
let floaters = [];
let stroking = false, strokePt = null, lastRubSnd = 0, lastHumSnd = 0, lastPopT = 0;

function makePerson(idx){
  const f = FILTER_PRESETS[Math.floor(Math.random() * FILTER_PRESETS.length)];
  return {
    idx,
    name: pick(NAMES),
    filter: f,
    relax: 0, wake: 0,
    breath: rand(0, 6), breathRate: 1.5, breathDepth: 1,
    sigh: null, sighT: rand(11, 18),
    react: null,
    camPush: 0, clearVoiceT: -1,
    spots: [], spotTimer: 0.35, nextSpawn: 0.5,
    line: null, lineTimer: 2.4,
    msg: null, msgT: 0, sleepTalkT: rand(4, 7),
    combo: 0, comboPop: 0,
    marks: [],
    mode: 'play', modeT: 0,
    zzzT: 0,
    face: 'sleep',
  };
}

function startGame(){
  run = { score: 0, persons: 0, guides: { tap: true, line: true } };
  particles = []; floaters = []; pops = [];
  person = makePerson(0);
  filterTarget = person.filter;
  showBanner('1人目　' + person.name + 'ちゃん');
  setState(STATE.PLAY);
}
function nextPerson(){
  run.persons++;
  person = makePerson(person.idx + 1);
  filterTarget = person.filter;
  showBanner((person.idx + 1) + '人目　' + person.name + 'ちゃん');
}
const END_TITLES = [[6,'妖艶の指先'],[4,'艶めく手つき'],[2,'癒しの手'],[1,'あたたかい手'],[0,'見習い']];
function endGame(){
  const best = loadBest();
  if (run.persons > best) saveBest(run.persons);
  const title = END_TITLES.find(t => run.persons >= t[0])[1];
  el('end-detail').innerHTML =
    run.persons + '人 癒せた！<br>称号「' + title + '」<br>スコア ' + run.score + '<br>ベスト ' + Math.max(best, run.persons) + '人';
  setState(STATE.END);
}

function say(p, text, dur){
  p.msg = text; p.msgT = dur || 1.4;
}

function spawnSpot(p){
  const d = CONFIG.difficulty(p.idx);
  const used = new Set(p.spots.map(s => s.def));
  const free = SPOT_DEFS.filter(def => !used.has(def));
  if (!free.length) return;
  const def = pick(free);
  p.spots.push({ def, age: 0, life: d.spotLife });
  p.nextSpawn = rand(d.spawnMin, d.spawnMax);
}
function spawnLine(p){
  const d = CONFIG.difficulty(p.idx);
  const def = pick(LINE_DEFS);
  p.line = { def, age: 0, life: d.lineTime, bins: new Array(d.lineBins).fill(false), done: 0 };
}

function burst(x, y, n, colors, type){
  for (let i = 0; i < n; i++){
    const a = rand(0, Math.PI * 2), sp = rand(20, 95);
    particles.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 34,
      life: 0, max: rand(0.45, 0.85),
      size: rand(3, 6.5), color: pick(colors), type: type || 'star', rot: rand(0, 6),
    });
  }
}
function ringFx(x, y, color){
  particles.push({ x, y, vx: 0, vy: 0, life: 0, max: 0.35, size: 12, color, type: 'ring', rot: 0 });
}
function floatText(x, y, text, color, size){
  floaters.push({ x, y, vy: -42, life: 0, max: 0.9, text, color, size: size || 15 });
}

/* 短い感嘆ポップ：押した／なぞった場所の近くに小さな吹き出しを一瞬出す */
let pops = [];
function spawnPop(x, y, text, strength){
  pops.push({ x: x + rand(-6, 6), y: y - 16, text, life: 0,
    max: 0.62 + 0.25 * (strength || 0.5), size: 12.5 + 3.5 * (strength || 0.5) });
  if (pops.length > 5) pops.shift();
}
function updatePops(dt){
  for (let i = pops.length - 1; i >= 0; i--){
    pops[i].life += dt;
    pops[i].y -= 13 * dt;
    if (pops[i].life >= pops[i].max) pops.splice(i, 1);
  }
}
function drawPops(){
  pops.forEach(q => {
    const t = q.life / q.max;
    const a = t < 0.15 ? t / 0.15 : 1 - Math.max(0, (t - 0.55) / 0.45);
    const sc = 0.8 + 0.25 * Math.min(1, t / 0.18);
    ctx.save();
    ctx.globalAlpha = Math.max(0, a);
    ctx.translate(q.x, q.y); ctx.scale(sc, sc);
    ctx.font = '700 ' + q.size + 'px "Hiragino Maru Gothic ProN", sans-serif';
    const tw = ctx.measureText(q.text).width + 16;
    /* 白い枕・布団の上でも枠が埋没しないよう、吹き出しと同じ影＋縁取りで分離する */
    ctx.shadowColor = 'rgba(59,24,44,0.35)';
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = 'rgba(255,251,244,0.95)';
    rr(-tw / 2, -13, tw, 24, 12); ctx.fill();
    ctx.shadowColor = 'rgba(0,0,0,0)';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = 'rgba(166,110,138,0.5)';
    ctx.lineWidth = 1;
    rr(-tw / 2 + 0.5, -12.5, tw - 1, 23, 11.5); ctx.stroke();
    ctx.fillStyle = '#8a4a63';
    ctx.textAlign = 'center';
    ctx.fillText(q.text, 0, 4.5);
    ctx.restore();
  });
}
/* 気持ちよさの強さ（0..1）：艶めきの進み・コンボ・判定で変わる */
function feelStrength(p, bonus){
  return Math.max(0, Math.min(1, 0.22 + (p.relax / CONFIG.relaxNeed) * 0.45 + p.combo * 0.03 + (bonus || 0)));
}

/* ---------- アンカー（絵座標→カメラ変換込みの画面座標。絵は静止画として成立） ---------- */
function spotPos(def, p){
  return camPoint(def.ax, def.ay);
}
function headScreen(){
  const d = camPoint(0.315, 0.135);
  return { x: d.x, y: d.y, r: Math.max(18, cover.dw * 0.085) };
}
function centerScreen(p){
  return camPoint(0.47, 0.36);
}
const LINE_SAMPLES = 28;
function linePts(p){
  const now = performance.now();
  const pts = [];
  for (let i = 0; i <= LINE_SAMPLES; i++){
    const a = quadArt(p.line.def, i / LINE_SAMPLES);
    pts.push(camPoint(a.ax, a.ay));
  }
  return pts;
}
function lineEnds(p){
  const pts = linePts(p);
  return { a: pts[0], b: pts[pts.length - 1] };
}
function distToLine(pts, x, y){
  let best = { dist: 1e9, t: 0, cx: x, cy: y };
  for (let i = 0; i < pts.length - 1; i++){
    const r = distToSeg(x, y, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
    if (r.dist < best.dist)
      best = { dist: r.dist, t: (i + r.t) / (pts.length - 1), cx: r.cx, cy: r.cy };
  }
  return best;
}

/* 押した跡：押した場所がほんのり赤くなる */
function addMark(p, def, ax, ay){
  if (def) p.marks.push({ ax: def.ax, ay: def.ay, age: 0 });
  else p.marks.push({ ax, ay, age: 0 });
  if (p.marks.length > 14) p.marks.shift();
}
function markPos(m, p){
  return camPoint(m.ax, m.ay);
}

/* 押した時の体の反応：反応差分のフェード＋カメラの寄りで表す（絵は歪ませない） */
function triggerReact(p, def, perfect, power){
  p.react = { t: 0, dur: perfect ? 0.6 : 0.5, power };
  p.camPush = Math.min(1, p.camPush + (perfect ? 0.5 : 0.18));
}

/* ---------- 判定 ---------- */
function pressSpot(p, s, x, y){
  const frac = s.age / s.life;
  const d = CONFIG.difficulty(p.idx);
  const perfect = frac >= 0.35 && frac <= 0.78;
  p.spots.splice(p.spots.indexOf(s), 1);
  popSound();
  addMark(p, s.def);
  triggerReact(p, s.def, perfect, perfect ? 1 : 0.6);
  if (perfect){
    p.relax += CONFIG.perfect.relax;
    run.score += CONFIG.perfect.score;
    p.combo++; p.comboPop = 0.25;
    hitstop(90); shake(3, 0.12);
    burst(x, y, 14, ['#ffd76a','#fff3b0','#ffb37a'], 'star');
    burst(x, y, 4, ['#ff9ec4','#ffc7dd'], 'heart');
    ringFx(x, y, '#ffd76a');
    floatText(x, y - 18, 'PERFECT +' + CONFIG.perfect.relax, '#ffd76a', 16);
    spawnPop(x, y, pick(LINES.popPerfect), feelStrength(p, 0.3));
    say(p, pick(LINES.perfect));
    voiceSound('perfect', p.combo);
    if (run.guides) run.guides.tap = false;
  } else {
    p.relax += CONFIG.good.relax;
    run.score += CONFIG.good.score;
    p.combo++; p.comboPop = 0.25;
    p.wake += d.goodWake;
    burst(x, y, 7, ['#ffc7dd','#ffffff'], 'star');
    ringFx(x, y, '#ff9ec4');
    floatText(x, y - 18, '+' + CONFIG.good.relax, '#ffc7dd', 14);
    spawnPop(x, y, pick(LINES.popGood), feelStrength(p, 0.05));
    say(p, pick(LINES.good), 1.0);
    if (Math.random() < 0.55) voiceBlip(feelStrength(p, 0.05)); else voiceSound('soft', p.combo);
    if (run.guides) run.guides.tap = false;
  }
}
function completeLine(p, x, y){
  p.relax += CONFIG.lineReward.relax;
  run.score += CONFIG.lineReward.score;
  p.combo += 2; p.comboPop = 0.3;
  const mid = quadArt(p.line.def, 0.5);
  const midDef = { ax: mid.ax, ay: mid.ay };
  triggerReact(p, midDef, false, 0.8);
  p.react.dur = 0.7;
  hitstop(120); shake(4, 0.14);
  burst(x, y, 16, ['#c9a7ff','#ffd76a','#ffffff'], 'star');
  burst(x, y, 5, ['#ff9ec4','#ffc7dd'], 'heart');
  floatText(x, y - 22, 'ほぐれた！ +' + CONFIG.lineReward.relax, '#c9a7ff', 16);
  spawnPop(x, y, pick(LINES.popPerfect), feelStrength(p, 0.25));
  say(p, pick(LINES.line), 1.6);
  voiceSound('perfect', p.combo);
  p.line = null; p.lineTimer = rand(2.6, 4.2);
  if (run.guides) run.guides.line = false;
}

/* ---------- 更新 ---------- */
function update(dt){
  const p = person;
  if (!p) return;
  if (p.msgT > 0) p.msgT -= dt;
  if (p.comboPop > 0) p.comboPop -= dt;
  if (p.react){ p.react.t += dt; if (p.react.t >= p.react.dur) p.react = null; }

  /* 呼吸：状態で速さと深さが変わる（癒えるほど深くゆっくり、起きそうになると浅く速く） */
  const relaxFrac = p.relax / CONFIG.relaxNeed, wakeFrac = p.wake / 100;
  const stirF = Math.max(0, (wakeFrac - 0.35) / 0.65);
  const rateT = 1.5 - 0.55 * relaxFrac + 1.2 * stirF;
  let depthT = 1 + 0.5 * relaxFrac - 0.45 * Math.max(0, (wakeFrac - 0.3) / 0.7);
  p.sighT -= dt;
  if (p.sighT <= 0 && p.mode === 'play' && !p.sigh){
    p.sigh = { t: 0, dur: 3.4 };
    p.sighT = rand(13, 22);
    if (Math.random() < 0.55) voiceSound('sigh', 0); else sighSound();
    if (Math.random() < 0.35) say(p, 'ふぅ…', 1.5);
  }
  if (p.sigh){
    p.sigh.t += dt;
    depthT *= 1 + 1.15 * Math.sin(Math.PI * Math.min(1, p.sigh.t / p.sigh.dur));
    if (p.sigh.t >= p.sigh.dur) p.sigh = null;
  }
  const bk = 1 - Math.exp(-dt / 1.3);
  p.breathRate += (rateT - p.breathRate) * bk;
  p.breathDepth += (depthT - p.breathDepth) * bk;
  p.breath += dt * p.breathRate;

  if (p.mode === 'clear'){
    p.modeT -= dt;
    if (p.clearVoiceT > 0){
      p.clearVoiceT -= dt;
      if (p.clearVoiceT <= 0){ say(p, pick(LINES.clear), 2.2); voiceSound('happy', 0); }
    }
    if (Math.random() < dt * 6) {
      const hp = centerScreen(p);
      burst(hp.x + rand(-50, 50), hp.y - 20, 2, ['#ff9ec4','#ffc7dd'], 'heart');
    }
    if (p.modeT <= 0) nextPerson();
    updateFx(dt);
    return;
  }
  if (p.mode === 'wake'){
    p.modeT -= dt;
    if (p.modeT <= 0){ endGame(); }
    updateFx(dt);
    return;
  }

  const d = CONFIG.difficulty(p.idx);

  p.spotTimer += dt;
  if (p.spotTimer >= p.nextSpawn && p.spots.length < 3){
    spawnSpot(p); p.spotTimer = 0;
  }
  for (let i = p.spots.length - 1; i >= 0; i--){
    const s = p.spots[i];
    s.age += dt;
    if (s.age >= s.life){
      p.spots.splice(i, 1);
      p.wake += CONFIG.expireWake;
      p.combo = 0;
    }
  }
  if (!p.line){
    p.lineTimer -= dt;
    if (p.lineTimer <= 0) spawnLine(p);
  } else {
    p.line.age += dt;
    if (p.line.age >= p.line.life){ p.line = null; p.lineTimer = rand(2.2, 3.6); stroking = false; }
  }
  p.wake = Math.max(0, p.wake - d.wakeDecay * dt);
  p.sleepTalkT -= dt;
  if (p.sleepTalkT <= 0){
    say(p, pick(LINES.sleep), 1.6);
    if (Math.random() < 0.45) voiceSound('murmur', 0);
    p.sleepTalkT = rand(5, 9);
  }

  if (p.relax >= CONFIG.relaxNeed){
    p.mode = 'clear'; p.modeT = 2.4; p.face = 'happy';
    p.clearVoiceT = 0.45;   /* ひと呼吸おいてから声が出る */
    run.score += CONFIG.clearBonus;
    jingleSound();
    hitstop(140); shake(4, 0.16);
    p.camPush = 1;
    const hp = centerScreen(p);
    burst(hp.x, hp.y - 30, 22, ['#ff9ec4','#ffd76a','#ffffff'], 'heart');
    floatText(hp.x, hp.y - 14, '艶、満タン！', '#ffd76a', 26);
  } else if (p.wake >= 100){
    p.mode = 'wake'; p.modeT = 1.7; p.face = 'wake';
    say(p, pick(LINES.wake), 1.6);
    voiceSound('wake', 0);
    wakeSound();
    shake(6, 0.25);
  }
  updateFx(dt);
}
function updateFx(dt){
  updatePops(dt);
  const p = person;
  if (p && p.marks){
    for (let i = p.marks.length - 1; i >= 0; i--){
      p.marks[i].age += dt;
      if (p.marks[i].age > 2.2) p.marks.splice(i, 1);
    }
  }
  if (p){
    p.zzzT -= dt;
    if (p.zzzT <= 0 && p.face === 'sleep'){
      const hs = headScreen();
      particles.push({ x: hs.x - hs.r * 0.4, y: hs.y - hs.r * 0.7,
        vx: -8, vy: -22, life: 0, max: 1.6, size: rand(10, 15), color: '#cfd8ff', type: 'zzz', rot: 0 });
      p.zzzT = 1.4;
    }
  }
  for (let i = particles.length - 1; i >= 0; i--){
    const q = particles[i];
    q.life += dt;
    if (q.life >= q.max){ particles.splice(i, 1); continue; }
    q.x += q.vx * dt; q.y += q.vy * dt;
    if (q.type === 'star' || q.type === 'heart') q.vy += 130 * dt;
  }
  for (let i = floaters.length - 1; i >= 0; i--){
    const f = floaters[i];
    f.life += dt; f.y += f.vy * dt;
    if (f.life >= f.max) floaters.splice(i, 1);
  }
}
function idleUpdate(dt){
  const p = person;
  if (!p) return;
  /* タイトル画面でも呼吸は状態なりに続く */
  p.breath += dt * p.breathRate;
  if (p.react){ p.react.t += dt; if (p.react.t >= p.react.dur) p.react = null; }
  updateFx(dt);
}

/* ---------- 入力 ---------- */
function canvasPoint(e){
  const r = cv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function distToSeg(px, py, ax, ay, bx, by){
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + dx * t, cy = ay + dy * t;
  return { dist: Math.hypot(px - cx, py - cy), t, cx, cy };
}
cv.addEventListener('pointerdown', e => {
  ensureAudio();
  if (state !== STATE.PLAY || !person || person.mode !== 'play') return;
  const pt = canvasPoint(e);
  const p = person;
  for (let i = p.spots.length - 1; i >= 0; i--){
    const s = p.spots[i];
    const sp = spotPos(s.def, p);
    if (Math.hypot(pt.x - sp.x, pt.y - sp.y) < 24 + 14){
      pressSpot(p, s, sp.x, sp.y);
      return;
    }
  }
  if (p.line){
    const pts = linePts(p);
    if (distToLine(pts, pt.x, pt.y).dist < 32){
      stroking = true; strokePt = pt;
      strokeStep(pt);
      return;
    }
  }
  p.wake += CONFIG.difficulty(p.idx).missWake;
  p.combo = 0;
  ringFx(pt.x, pt.y, 'rgba(200,200,220,0.7)');
});
cv.addEventListener('pointermove', e => {
  if (!stroking || state !== STATE.PLAY || !person || !person.line) return;
  strokeStep(canvasPoint(e));
});
function endStroke(){ stroking = false; strokePt = null; }
cv.addEventListener('pointerup', endStroke);
cv.addEventListener('pointercancel', endStroke);
cv.addEventListener('pointerleave', endStroke);

function strokeStep(pt){
  const p = person, ln = p.line;
  if (!ln) { endStroke(); return; }
  const pts = linePts(p);
  const r = distToLine(pts, pt.x, pt.y);
  if (r.dist > 46){ endStroke(); return; }
  const n = ln.bins.length;
  const bi = Math.min(n - 1, Math.floor(r.t * n));
  let fresh = false;
  for (let k = bi - 1; k <= bi + 1; k++){
    if (k >= 0 && k < n && !ln.bins[k]){ ln.bins[k] = true; fresh = true; }
  }
  if (fresh){
    ln.done = ln.bins.filter(Boolean).length / n;
    if (Math.random() < 0.4){
      const a = quadArt(ln.def, r.t);
      addMark(p, null, a.ax, a.ay);
    }
    if (Math.random() < 0.6) burst(r.cx, r.cy, 1, ['#e6d3ff','#ffffff'], 'star');
    const now = performance.now();
    if (now - lastRubSnd > 110){ rubSound(); lastRubSnd = now; }
    /* なぞりの節目：短い感嘆ポップ＋短い発声（今までより頻繁に、気持ちよさで強さが変わる） */
    if (now - lastPopT > 430 && Math.random() < 0.8){
      spawnPop(r.cx, r.cy, pick(LINES.popStroke), feelStrength(p, ln.done * 0.2));
      lastPopT = now;
    }
    if (now - lastHumSnd > 620 && Math.random() < 0.6){
      if (Math.random() < 0.6) voiceBlip(feelStrength(p, ln.done * 0.2));
      else voiceSound('hum', p.combo);
      lastHumSnd = now;
    }
    if (ln.done >= CONFIG.difficulty(p.idx).lineNeed){
      endStroke();
      completeLine(p, r.cx, r.cy);
    }
  }
}

/* ============================================================
   2Dオーバーレイ描画（ツボ・コリ線・跡・赤み・演出・HUD）
   ============================================================ */
function rr(x, y, w, h, r){
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y, h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawHeart(x, y, s, color, alpha){
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y); ctx.scale(s / 10, s / 10);
  ctx.beginPath();
  ctx.moveTo(0, 3);
  ctx.bezierCurveTo(-6, -3, -3, -8, 0, -4.5);
  ctx.bezierCurveTo(3, -8, 6, -3, 0, 3);
  ctx.fillStyle = color; ctx.fill();
  ctx.restore();
}
function drawStar(x, y, s, color, alpha, rot){
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y); ctx.rotate(rot || 0); ctx.scale(s / 10, s / 10);
  ctx.beginPath();
  ctx.moveTo(0, -6); ctx.quadraticCurveTo(1.2, -1.2, 6, 0);
  ctx.quadraticCurveTo(1.2, 1.2, 0, 6); ctx.quadraticCurveTo(-1.2, 1.2, -6, 0);
  ctx.quadraticCurveTo(-1.2, -1.2, 0, -6);
  ctx.fillStyle = color; ctx.fill();
  ctx.restore();
}

function drawMarks(p){
  p.marks.forEach(m => {
    const pos = markPos(m, p);
    const a = m.age < 1.2 ? 0.26 : 0.26 * (1 - (m.age - 1.2) / 1.0);
    if (a <= 0) return;
    const g = ctx.createRadialGradient(pos.x, pos.y, 1, pos.x, pos.y, 22);
    g.addColorStop(0, 'rgba(255,105,95,' + a.toFixed(3) + ')');
    g.addColorStop(1, 'rgba(255,105,95,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(pos.x, pos.y, 22, 0, Math.PI * 2); ctx.fill();
    if (m.age < 0.7){
      ctx.save();
      ctx.globalAlpha = 0.16 * (1 - m.age / 0.7);
      ctx.fillStyle = '#7a2e22';
      ctx.beginPath(); ctx.ellipse(pos.x, pos.y, 6.5, 8.5, 0.25, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  });
}

/* 頬の赤み（オーバーレイ層で独立に濃淡。反応と幸せで強まる） */
function drawBlush(p){
  const pos = camPoint(0.295, 0.168);
  let a = 0.10 + 0.08 * Math.min(1, p.relax / CONFIG.relaxNeed);
  if (p.react) a += 0.22 * Math.sin(Math.PI * Math.min(1, p.react.t / p.react.dur)) * p.react.power;
  if (p.face === 'happy') a += 0.26;
  const R = cover.dw * 0.052;
  const g = ctx.createRadialGradient(pos.x, pos.y, 1, pos.x, pos.y, R);
  g.addColorStop(0, 'rgba(255,105,125,' + a.toFixed(3) + ')');
  g.addColorStop(1, 'rgba(255,105,125,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(pos.x, pos.y, R, 0, Math.PI * 2); ctx.fill();
}

function drawSpots(p){
  p.spots.forEach(s => {
    const pos = spotPos(s.def, p);
    const frac = s.age / s.life;
    const inWin = frac >= 0.35 && frac <= 0.78;
    const col = inWin ? '#ffd76a' : '#ff9ec4';
    const pulse = 1 + Math.sin(performance.now() / 160) * 0.10;
    const R = 15 * pulse;
    const gl = ctx.createRadialGradient(pos.x, pos.y, 2, pos.x, pos.y, R * 2.1);
    gl.addColorStop(0, inWin ? 'rgba(255,215,106,0.55)' : 'rgba(255,158,196,0.5)');
    gl.addColorStop(1, 'rgba(255,158,196,0)');
    ctx.fillStyle = gl;
    ctx.beginPath(); ctx.arc(pos.x, pos.y, R * 2.1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(pos.x, pos.y, R + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - frac)); ctx.stroke();
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.arc(pos.x, pos.y, R * 0.62, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(120,40,70,0.85)';
    ctx.beginPath(); ctx.arc(pos.x, pos.y, R * 0.24, 0, Math.PI * 2); ctx.fill();
    if (run && run.guides.tap && state === STATE.PLAY && p.mode === 'play'){
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 2;
      const gr = R + 13 + Math.sin(performance.now() / 200) * 3;
      ctx.beginPath(); ctx.arc(pos.x, pos.y, gr, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = '700 13px "Hiragino Maru Gothic ProN", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('タップ！', pos.x, pos.y - gr - 8);
    }
  });
}

function drawLine(p){
  const ln = p.line;
  if (!ln) return;
  const pts = linePts(p);
  const n = ln.bins.length;
  const per = LINE_SAMPLES / n;   /* 1ビンあたりのサンプル数（=2） */
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(178,132,255,0.45)'; ctx.lineWidth = 7;
  ctx.setLineDash([9, 7]);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = '#c9a7ff'; ctx.lineWidth = 5;
  for (let i = 0; i < n; i++){
    if (!ln.bins[i]) continue;
    const i0 = Math.round(i * per), i1 = Math.round((i + 1) * per);
    ctx.beginPath();
    ctx.moveTo(pts[i0].x, pts[i0].y);
    for (let k = i0 + 1; k <= i1; k++) ctx.lineTo(pts[k].x, pts[k].y);
    ctx.stroke();
  }
  ctx.fillStyle = '#e6d3ff';
  ctx.beginPath(); ctx.arc(pts[0].x, pts[0].y, 4, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(pts[pts.length - 1].x, pts[pts.length - 1].y, 4, 0, Math.PI * 2); ctx.fill();
  const mid = pts[Math.floor(pts.length / 2)];
  const mx = mid.x, my = mid.y - 16;
  ctx.font = '700 12px "Hiragino Maru Gothic ProN", sans-serif';
  ctx.textAlign = 'center';
  const label = run && run.guides.line ? 'コリ：なぞってほぐす' : 'コリ';
  const tw = ctx.measureText(label).width + 14;
  ctx.fillStyle = 'rgba(30,20,50,0.75)';
  rr(mx - tw / 2, my - 11, tw, 20, 10); ctx.fill();
  ctx.fillStyle = '#e6d3ff';
  ctx.fillText(label, mx, my + 3.5);
  const remain = 1 - ln.age / ln.life;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.fillRect(mx - 22, my + 13, 44 * remain, 3);
}

function drawGauges(p){
  const x = 12;
  const topY = HUD_TOP;
  const bw = Math.min(W * 0.44, 190);
  ctx.textAlign = 'left';
  drawHeart(x + 7, topY + 7, 13, '#ff7ba9', 1);
  ctx.fillStyle = 'rgba(16,11,24,0.55)';
  rr(x + 18, topY, bw, 13, 7); ctx.fill();
  ctx.fillStyle = '#ff7ba9';
  if (p.relax > 0){ rr(x + 18, topY, Math.max(13, bw * Math.min(1, p.relax / CONFIG.relaxNeed)), 13, 7); ctx.fill(); }
  ctx.fillStyle = '#ffd7e6';
  ctx.font = '700 11px "Hiragino Maru Gothic ProN", sans-serif';
  ctx.fillText('艶めき', x + 24, topY + 10.5);
  const y2 = topY + 20;
  ctx.fillStyle = '#ffd76a';
  ctx.font = '700 12px sans-serif';
  ctx.fillText('！', x + 3, y2 + 11);
  ctx.fillStyle = 'rgba(16,11,24,0.55)';
  rr(x + 18, y2, bw, 13, 7); ctx.fill();
  if (p.wake > 0.5){
    ctx.fillStyle = p.wake > 70 ? '#ff6b5e' : '#ffb37a';
    rr(x + 18, y2, Math.max(13, bw * Math.min(1, p.wake / 100)), 13, 7); ctx.fill();
  }
  ctx.fillStyle = '#ffe3c2';
  ctx.font = '700 11px "Hiragino Maru Gothic ProN", sans-serif';
  ctx.fillText('めざめ', x + 24, y2 + 10.5);
  if (run){
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f5ead9';
    ctx.font = '700 14px "Hiragino Maru Gothic ProN", sans-serif';
    ctx.fillText('癒した ' + run.persons + '人', W - 12, HUD_TOP + 60);
    ctx.font = '600 12px "Hiragino Maru Gothic ProN", sans-serif';
    ctx.globalAlpha = 0.85;
    ctx.fillText('スコア ' + run.score, W - 12, HUD_TOP + 78);
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
  }
}

function drawBubble(p){
  if (!p.msg || p.msgT <= 0) return;
  const hs = headScreen();
  const alpha = Math.min(1, p.msgT / 0.3);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.font = '700 14px "Hiragino Maru Gothic ProN", sans-serif';
  const tw = ctx.measureText(p.msg).width + 22;
  /* 配置：重心を枕側（左）へ寄せ、頭の真上を避ける */
  const bx = Math.max(8, Math.min(W - tw - 8, hs.x - tw * 0.42));
  const by = Math.max(HUD_TOP + 36, hs.y - hs.r - 52);
  /* 尻尾（三角）は廃止。この構図は頭の上に空きがなく、尻尾の先端が必ず
     髪・頭の中に着地して「枠がキャラを貫通」して見えるため。
     代わりに影＋細い縁取りで、絵の上に浮いたカードとして分離して見せる */
  ctx.shadowColor = 'rgba(59,24,44,0.38)';
  ctx.shadowBlur = 9;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = 'rgba(255,251,244,0.97)';
  rr(bx, by, tw, 30, 14); ctx.fill();
  ctx.shadowColor = 'rgba(0,0,0,0)';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = 'rgba(166,110,138,0.55)';
  ctx.lineWidth = 1;
  rr(bx + 0.5, by + 0.5, tw - 1, 29, 13.5); ctx.stroke();
  ctx.fillStyle = '#6b4256';
  ctx.textAlign = 'center';
  ctx.fillText(p.msg, bx + tw / 2, by + 20);
  ctx.restore();
}

function drawFx(){
  particles.forEach(q => {
    const a = 1 - q.life / q.max;
    if (q.type === 'heart') drawHeart(q.x, q.y, q.size * 1.7, q.color, a);
    else if (q.type === 'star') drawStar(q.x, q.y, q.size * 1.6, q.color, a, q.rot);
    else if (q.type === 'ring'){
      ctx.save(); ctx.globalAlpha = a;
      ctx.strokeStyle = q.color; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(q.x, q.y, q.size + q.life * 90, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    } else if (q.type === 'zzz'){
      ctx.save(); ctx.globalAlpha = a * 0.9;
      ctx.fillStyle = q.color;
      ctx.font = '700 ' + q.size + 'px "Hiragino Maru Gothic ProN", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Z', q.x, Math.max(q.y, safeTop + q.size));
      ctx.restore();
    }
  });
  floaters.forEach(f => {
    const a = 1 - f.life / f.max;
    ctx.save(); ctx.globalAlpha = a;
    ctx.fillStyle = f.color;
    ctx.font = '800 ' + f.size + 'px "Hiragino Maru Gothic ProN", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(f.text, f.x, f.y);
    ctx.restore();
  });
}

/* 起きそうなときの緊張感：画面端がほんのり赤く脈打つ */
function drawWakeVignette(p){
  if (state !== STATE.PLAY || !p || p.wake <= 65) return;
  const a = (p.wake - 65) / 35 * (0.13 + 0.05 * Math.sin(performance.now() / 260));
  if (a <= 0) return;
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.max(W, H) * 0.72);
  g.addColorStop(0, 'rgba(80,10,20,0)');
  g.addColorStop(1, 'rgba(80,10,20,' + a.toFixed(3) + ')');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function draw(){
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  if (shakeT > 0){
    ctx.translate(rand(-shakeAmp, shakeAmp), rand(-shakeAmp, shakeAmp));
  }
  if (person){
    drawBlush(person);
    if (state === STATE.PLAY && person.mode === 'play'){
      drawMarks(person);
      drawLine(person);
      drawSpots(person);
    }
    drawFx();
    drawPops();
    drawBubble(person);
    if (state === STATE.PLAY){
      drawGauges(person);
      if (person.combo >= 2){
        const sc = 1 + Math.max(0, person.comboPop) * 1.6;
        ctx.save();
        ctx.translate(W - 16, HUD_TOP + 104); ctx.scale(sc, sc);
        ctx.fillStyle = '#ffd76a';
        ctx.font = '800 16px "Hiragino Maru Gothic ProN", sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(person.combo + ' コンボ', 0, 0);
        ctx.restore();
      }
      ctx.fillStyle = 'rgba(245,234,217,0.75)';
      ctx.font = '600 12px "Hiragino Maru Gothic ProN", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('光るツボはタップ／コリの線はなぞる', W / 2, H - 14);
      ctx.textAlign = 'left';
    }
  }
  ctx.restore();
  drawWakeVignette(person);
}

/* ---------- 見た目まわりの毎フレーム更新 ---------- */
const glowEl = document.getElementById('glow');
function updateVisuals(dtReal, now){
  const p = person;
  if (p){
    p.camPush = Math.max(0, p.camPush - dtReal * 1.3);
  }
  /* 人ごとの色味へなめらかに寄せる（#gl要素のCSSフィルタで適用） */
  const k = 1 - Math.exp(-dtReal / 0.35);
  filterCur.hue += (filterTarget.hue - filterCur.hue) * k;
  filterCur.sat += (filterTarget.sat - filterCur.sat) * k;
  filterCur.bri += (filterTarget.bri - filterCur.bri) * k;
  const hueDeg = (filterCur.hue * 57.2958).toFixed(2);
  glcv.style.filter = 'hue-rotate(' + hueDeg + 'deg) saturate(' + filterCur.sat.toFixed(3) + ') brightness(' + filterCur.bri.toFixed(3) + ')';
  updateCam(now);
  /* ランプの光のゆらぎ（間接照明の空気） */
  if (glowEl) glowEl.style.opacity = (0.88 + 0.08 * Math.sin(now * 0.0016) + 0.04 * Math.sin(now * 0.0047)).toFixed(3);
  renderArt(now);
}

/* ---------- メインループ（固定タイムステップ：低fpsでもゲーム内時間が正しく流れる） ---------- */
let lastNow = 0, acc = 0, fpsFrames = 0, fpsLast = 0;
window.__fps = 0;
function frame(){
  requestAnimationFrame(frame);
  const now = performance.now();
  if (!lastNow){ lastNow = now; fpsLast = now; }
  const ft = Math.min(250, now - lastNow);
  lastNow = now;
  fpsFrames++;
  if (now - fpsLast >= 1000){
    window.__fps = Math.round(fpsFrames * 1000 / (now - fpsLast));
    fpsFrames = 0; fpsLast = now;
  }
  if (shakeT > 0){ shakeT -= ft / 1000; if (shakeT <= 0) shakeAmp = 0; }
  if (!inHitstop(now)){
    acc += ft / 1000;
    const step = 1 / 60;
    let n = 0;
    while (acc >= step && n < 15){
      if (state === STATE.PLAY) update(step);
      else idleUpdate(step);
      acc -= step; n++;
    }
    if (n === 15) acc = 0;
  }
  updateVisuals(Math.min(ft, 100) / 1000, now);
  draw();
}

/* ---------- ボタン配線 ---------- */
guardButton(el('btn-start'), () => { ensureAudio(); startGame(); });
guardButton(el('btn-retry'), () => { ensureAudio(); startGame(); });
el('btn-mute').addEventListener('click', e => {
  muted = !muted;
  e.currentTarget.textContent = muted ? '×' : '♪';
  e.currentTarget.style.opacity = muted ? .55 : 1;
  if (master) master.gain.value = muted ? 0 : 0.9;
});
document.addEventListener('pointerdown', ensureAudio, { once:true });

/* ---------- 初期化 ---------- */
resize();
person = makePerson(0);
filterTarget = person.filter;
filterCur = { hue: person.filter.hue, sat: person.filter.sat, bri: person.filter.bri };
(function(){
  const best = loadBest();
  if (best > 0) el('title-best').textContent = 'ベスト：' + best + '人 癒せた';
})();
showScreen(STATE.TITLE);
requestAnimationFrame(frame);

/* 検証用フック（通常プレイには影響しない） */
window.__game = {
  get state(){ return state; },
  get person(){ return person; },
  get run(){ return run; },
  start: startGame,
  spotPos, lineEnds, linePts,
  spawnPop,
  get variants(){ return varReady; },
  get blend(){ return blendWeights(); },
  get pops(){ return pops; },
};
