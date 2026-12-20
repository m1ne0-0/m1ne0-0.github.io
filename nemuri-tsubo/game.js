"use strict";
/* ============================================================
   ねむりツボ（仮）絵版 — 寝てる女の子のツボ押し＋マッサージ
   描画：1枚イラストをWebGLグリッドメッシュで変形（Live2D風）
         ＋2Dオーバーレイ（HUD/演出）
   変形：呼吸（背中〜肩）／髪の揺れ／押した場所の局所的な沈み／
         身じろぎの波打ち を部位ごとのウェイトで合成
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
let W = 0, H = 0, DPR = 1;

/* ---------- イラストとカバーフィット ---------- */
const artImg = new Image();
let artReady = false;
let ART_W = 768, ART_H = 1359;   /* 読み込み前の仮値（実ファイルと同寸） */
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
  buildMeshBase();
  initTexture();
};
if (window.ART_DATA) artImg.src = window.ART_DATA;

/* ---------- WebGLメッシュ変形 ---------- */
const COLS = 34, ROWS = 54;
const NV = (COLS + 1) * (ROWS + 1);
let gl = null, glProg = null, glTex = null, posBuf = null, uvBuf = null, idxBuf = null;
let meshBase = null;   /* {x,y,u,v} × NV（変形前の画面座標と絵座標） */
let posArr = new Float32Array(NV * 2);
let useGL = false, ctx2dFallback = null;

function buildMeshBase(){
  meshBase = new Float32Array(NV * 4);
  const uvArr = new Float32Array(NV * 2);
  let i = 0, j = 0;
  for (let iy = 0; iy <= ROWS; iy++){
    for (let ix = 0; ix <= COLS; ix++, i += 4, j += 2){
      const x = (ix / COLS) * W, y = (iy / ROWS) * H;
      const u = (x - cover.ox) / cover.dw, v = (y - cover.oy) / cover.dh;
      meshBase[i] = x; meshBase[i + 1] = y; meshBase[i + 2] = u; meshBase[i + 3] = v;
      uvArr[j] = u; uvArr[j + 1] = v;
    }
  }
  if (gl && uvBuf){
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, uvArr, gl.STATIC_DRAW);
  }
  meshUV = uvArr;
}
let meshUV = null;

function initGL(){
  try {
    gl = glcv.getContext('webgl', { antialias: false, alpha: false })
      || glcv.getContext('experimental-webgl', { antialias: false, alpha: false });
  } catch(e){ gl = null; }
  if (!gl){
    ctx2dFallback = glcv.getContext('2d');
    return;
  }
  const vs = `
    attribute vec2 aPos; attribute vec2 aUv;
    varying vec2 vUv;
    void main(){ vUv = aUv; gl_Position = vec4(aPos, 0.0, 1.0); }`;
  const fs = `
    precision mediump float;
    varying vec2 vUv;
    uniform sampler2D uTex;
    uniform mat3 uMat;
    uniform vec3 uOff;
    void main(){
      vec3 c = texture2D(uTex, vUv).rgb;
      gl_FragColor = vec4(uMat * c + uOff, 1.0);
    }`;
  function sh(type, src){
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    return s;
  }
  glProg = gl.createProgram();
  gl.attachShader(glProg, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(glProg, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(glProg);
  if (!gl.getProgramParameter(glProg, gl.LINK_STATUS)){ gl = null; ctx2dFallback = glcv.getContext('2d'); return; }
  gl.useProgram(glProg);
  posBuf = gl.createBuffer();
  uvBuf = gl.createBuffer();
  idxBuf = gl.createBuffer();
  const idx = [];
  for (let iy = 0; iy < ROWS; iy++){
    for (let ix = 0; ix < COLS; ix++){
      const a = iy * (COLS + 1) + ix, b = a + 1, c = a + COLS + 1, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(glProg, 'aPos');
  const aUv = gl.getAttribLocation(glProg, 'aUv');
  gl.enableVertexAttribArray(aPos);
  gl.enableVertexAttribArray(aUv);
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
  gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
  gl.uniform1i(gl.getUniformLocation(glProg, 'uTex'), 0);
  useGL = true;
  if (meshBase && meshUV){
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, meshUV, gl.STATIC_DRAW);
  }
  initTexture();
}
function initTexture(){
  if (!gl || !artReady || glTex) return;
  glTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, glTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, artImg);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
}

/* 人ごとの色味差分（色相・彩度・明度のカラーマトリクスをCPUで合成） */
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
function colorMatrix(f){
  const c = Math.cos(f.hue), s = Math.sin(f.hue);
  const H = [
    [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
    [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283],
    [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072],
  ];
  const q = f.sat;
  const S = [
    [0.213 + 0.787 * q, 0.715 - 0.715 * q, 0.072 - 0.072 * q],
    [0.213 - 0.213 * q, 0.715 + 0.285 * q, 0.072 - 0.072 * q],
    [0.213 - 0.213 * q, 0.715 - 0.715 * q, 0.072 + 0.928 * q],
  ];
  const M = [[0,0,0],[0,0,0],[0,0,0]];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      M[i][j] = f.bri * (S[i][0] * H[0][j] + S[i][1] * H[1][j] + S[i][2] * H[2][j]);
  /* GLSL mat3 は列優先：arr[j*3+i] = M[i][j] */
  return new Float32Array([
    M[0][0], M[1][0], M[2][0],
    M[0][1], M[1][1], M[2][1],
    M[0][2], M[1][2], M[2][2],
  ]);
}

/* ---------- 変形（部位ウェイト） ---------- */
function ellipseW(u, v, cx, cy, rx, ry){
  const dx = (u - cx) / rx, dy = (v - cy) / ry;
  const q = dx * dx + dy * dy;
  if (q >= 1) return 0;
  const w = 1 - q;
  return w * w * (3 - 2 * w);
}
function hairW(u, v){
  let w = ellipseW(u, v, 0.56, 0.27, 0.40, 0.185);
  w = Math.max(w, ellipseW(u, v, 0.63, 0.415, 0.27, 0.095));
  w = Math.max(w, ellipseW(u, v, 0.225, 0.315, 0.115, 0.15));
  w = Math.max(w, ellipseW(u, v, 0.30, 0.135, 0.16, 0.085));
  return w;
}
function gauss2(x, y, cx, cy, sig){
  const dx = x - cx, dy = y - cy;
  return Math.exp(-(dx * dx + dy * dy) / (2 * sig * sig));
}
function microEnv(p){
  if (!p.micro) return 0;
  return Math.sin(Math.PI * Math.min(1, p.micro.t / p.micro.dur));
}
const _dOut = { x: 0, y: 0 };
function deformAt(x, y, u, v, now){
  let dx = 0, dy = 0;
  const p = person;
  if (p){
    const t = now * 0.001;
    const s = Math.sin(p.breath), d = p.breathDepth || 1;
    /* 呼吸：背中〜肩がふくらむ（背骨軸から外へ＋わずかに持ち上がる） */
    const bw = ellipseW(u, v, 0.46, 0.32, 0.30, 0.22);
    if (bw > 0){
      dx += (u - 0.465) * cover.dw * 0.075 * bw * s * d;
      dy += -2.4 * bw * s * d;
    }
    /* 髪：毛束の範囲でゆらゆら */
    const hw = hairW(u, v);
    if (hw > 0){
      dx += hw * 1.7 * Math.sin(t * 1.15 + v * 7.0 + u * 3.0) * (0.65 + 0.35 * s);
      if (p.micro && p.micro.type === 'hair')
        dx += hw * 3.0 * microEnv(p) * Math.sin(v * 18 - t * 9);
    }
    /* 微動作 */
    if (p.micro){
      const e = microEnv(p);
      if (p.micro.type === 'stir'){
        const band = (v > 0.14 && v < 0.97) ? 1 : 0;
        dx += 2.3 * e * band * Math.sin(v * 9 - t * 7);
        dy += 1.3 * e * band * Math.sin(u * 8 - t * 6);
      } else if (p.micro.type === 'shoulder'){
        dy -= 2.6 * e * ellipseW(u, v, 0.38, 0.225, 0.17, 0.10);
      } else if (p.micro.type === 'finger'){
        const hp = artToScreen(0.155, 0.46);
        dy += 1.3 * e * Math.sin(t * 14) * gauss2(x, y, hp.x, hp.y, 26);
      } else if (p.micro.type === 'toe'){
        const fp = artToScreen(0.50, 0.945);
        dx += 1.6 * e * Math.sin(t * 11) * gauss2(x, y, fp.x, fp.y, 30);
      }
    }
    /* 押した反応：局所的に沈む＋全体の小さな身じろぎ */
    if (p.react){
      const e = Math.sin(Math.PI * Math.min(1, p.react.t / p.react.dur));
      const cpt = p.react.dentPt;
      if (cpt){
        const R = 56;
        const ddx = x - cpt.x, ddy = y - cpt.y;
        const dist = Math.hypot(ddx, ddy);
        if (dist < R){
          let f = 1 - dist / R;
          f = f * f * (3 - 2 * f);
          const k = 0.17 * f * e * p.react.power;
          dx += (cpt.x - x) * k;
          dy += (cpt.y - y) * k + 3.0 * f * e * p.react.power;
        }
      }
      dx += 1.6 * e * p.react.power * Math.sin(p.react.t * 22);
    }
    /* カメラがそっと寄る（反応時） */
    const pe = p.camPush * p.camPush * (3 - 2 * p.camPush);
    if (pe > 0){
      dx += (x - W * 0.47) * 0.04 * pe;
      dy += (y - H * 0.42) * 0.04 * pe;
    }
  }
  _dOut.x = x + dx; _dOut.y = y + dy;
  return _dOut;
}
function deformPoint(x, y, u, v, now){
  const o = deformAt(x, y, u, v, now);
  return { x: o.x, y: o.y };
}

function renderArt(now){
  if (!artReady) return;
  if (!useGL || !gl || !glTex){
    if (ctx2dFallback){
      const g = ctx2dFallback;
      g.setTransform(DPR, 0, 0, DPR, 0, 0);
      g.fillStyle = '#1d1626';
      g.fillRect(0, 0, W, H);
      const p = person;
      const s = p ? Math.sin(p.breath) * 0.004 * (p.breathDepth || 1) : 0;
      const dw = cover.dw * (1 + s), dh = cover.dh * (1 + s);
      g.drawImage(artImg, cover.ox - (dw - cover.dw) / 2, cover.oy - (dh - cover.dh) / 2, dw, dh);
    }
    return;
  }
  for (let i = 0, j = 0; i < NV; i++, j += 2){
    const bx = meshBase[i * 4], by = meshBase[i * 4 + 1];
    const u = meshBase[i * 4 + 2], v = meshBase[i * 4 + 3];
    const o = deformAt(bx, by, u, v, now);
    posArr[j] = (o.x / W) * 2 - 1;
    posArr[j + 1] = 1 - (o.y / H) * 2;
  }
  gl.viewport(0, 0, glcv.width, glcv.height);
  gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
  gl.bufferData(gl.ARRAY_BUFFER, posArr, gl.DYNAMIC_DRAW);
  gl.uniformMatrix3fv(gl.getUniformLocation(glProg, 'uMat'), false, colorMatrix(filterCur));
  gl.uniform3f(gl.getUniformLocation(glProg, 'uOff'), 0, 0, 0);
  gl.drawElements(gl.TRIANGLES, COLS * ROWS * 6, gl.UNSIGNED_SHORT, 0);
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
  computeCover();
  buildMeshBase();
}
window.addEventListener('resize', resize);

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
let stroking = false, strokePt = null, lastRubSnd = 0, lastHumSnd = 0;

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
    micro: null, microT: rand(2.5, 5),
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
  particles = []; floaters = [];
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

/* ---------- アンカー（絵座標→変形込みの画面座標） ---------- */
function spotPos(def, p){
  const b = artToScreen(def.ax, def.ay);
  return deformPoint(b.x, b.y, def.ax, def.ay, performance.now());
}
function headScreen(){
  const b = artToScreen(0.315, 0.135);
  const d = deformPoint(b.x, b.y, 0.315, 0.135, performance.now());
  return { x: d.x, y: d.y, r: Math.max(18, cover.dw * 0.085) };
}
function centerScreen(p){
  const b = artToScreen(0.47, 0.36);
  return deformPoint(b.x, b.y, 0.47, 0.36, performance.now());
}
const LINE_SAMPLES = 28;
function linePts(p){
  const now = performance.now();
  const pts = [];
  for (let i = 0; i <= LINE_SAMPLES; i++){
    const a = quadArt(p.line.def, i / LINE_SAMPLES);
    const b = artToScreen(a.ax, a.ay);
    pts.push(deformPoint(b.x, b.y, a.ax, a.ay, now));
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
  const b = artToScreen(m.ax, m.ay);
  return deformPoint(b.x, b.y, m.ax, m.ay, performance.now());
}

/* 押した時の体の反応（局所的な沈み＋身じろぎ）をしかける */
function triggerReact(p, def, perfect, power){
  let dentPt = null;
  if (def) dentPt = spotPos(def, p);
  p.react = { t: 0, dur: perfect ? 0.6 : 0.5, dentPt, power };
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
    say(p, pick(LINES.good), 1.0);
    voiceSound('soft', p.combo);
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

  /* 寝ている間の小さな動き（指先・肩・足先・髪・寝返りの予兆） */
  if (p.mode === 'play'){
    p.microT -= dt;
    if (p.microT <= 0 && !p.micro){
      const types = p.wake > 35
        ? ['finger','shoulder','toe','hair','stir','finger','toe']
        : ['finger','shoulder','toe','hair'];
      const type = pick(types);
      p.micro = { type, t: 0, dur: type === 'stir' ? rand(1.2, 1.7) : rand(0.8, 1.4) };
      p.microT = rand(3.2, 6.5);
    }
    if (p.micro){ p.micro.t += dt; if (p.micro.t >= p.micro.dur) p.micro = null; }
  }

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
    if (now - lastHumSnd > 850 && Math.random() < 0.55){ voiceSound('hum', p.combo); lastHumSnd = now; }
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
  const b = artToScreen(0.295, 0.168);
  const pos = deformPoint(b.x, b.y, 0.295, 0.168, performance.now());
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
  const topY = 14;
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
    ctx.fillText('癒した ' + run.persons + '人', W - 12, 74);
    ctx.font = '600 12px "Hiragino Maru Gothic ProN", sans-serif';
    ctx.globalAlpha = 0.85;
    ctx.fillText('スコア ' + run.score, W - 12, 92);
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
  const bx = Math.max(8, Math.min(W - tw - 8, hs.x - tw * 0.3));
  const by = Math.max(52, hs.y - hs.r - 52);
  ctx.fillStyle = 'rgba(255,251,244,0.96)';
  rr(bx, by, tw, 30, 14); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(hs.x - 4, by + 29);
  ctx.lineTo(hs.x + 8, by + 29);
  ctx.lineTo(hs.x - 1, by + 40);
  ctx.closePath(); ctx.fill();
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
      ctx.fillText('Z', q.x, q.y);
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
    drawBubble(person);
    if (state === STATE.PLAY){
      drawGauges(person);
      if (person.combo >= 2){
        const sc = 1 + Math.max(0, person.comboPop) * 1.6;
        ctx.save();
        ctx.translate(W - 16, 118); ctx.scale(sc, sc);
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
  /* 人ごとの色味へなめらかに寄せる */
  const k = 1 - Math.exp(-dtReal / 0.35);
  filterCur.hue += (filterTarget.hue - filterCur.hue) * k;
  filterCur.sat += (filterTarget.sat - filterCur.sat) * k;
  filterCur.bri += (filterTarget.bri - filterCur.bri) * k;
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
initGL();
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
};
