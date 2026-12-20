"use strict";
/* ============================================================
   ねむりツボ（仮）3D版 — 寝てる女の子のツボ押し＋マッサージ
   描画：Three.js（自作ジオメトリのみ）＋2Dオーバーレイ（HUD/演出）
   操作：光るツボをタップで押す／コリの線をなぞってほぐす
   目的：艶ゲージ満タンで大満足→次の人へ。起こしたら終了
   ============================================================ */
import * as THREE from 'three';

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
let camBase = null, camLook = null;
function resize(){
  const r = stage.getBoundingClientRect();
  DPR = Math.min(window.devicePixelRatio || 1, 1.5);
  W = r.width; H = r.height;
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  if (renderer){
    renderer.setPixelRatio(DPR);
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    const pull = camera.aspect < 0.75 ? (0.75 - camera.aspect) * 2.4 : 0;
    camBase = new THREE.Vector3(0, 2.50 + pull * 0.35, 3.12 + pull);
    camLook = new THREE.Vector3(0, 0.32, -0.22);
    camera.position.copy(camBase);
    camera.lookAt(camLook);
    camera.updateProjectionMatrix();
  }
}
window.addEventListener('resize', resize);

/* 全体グレイン：生成ノイズを敷くだけ（毎フレーム再描画しない） */
(function makeGrain(){
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  const img = g.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4){
    const v = 110 + Math.random() * 70;
    img.data[i] = img.data[i+1] = img.data[i+2] = v; img.data[i+3] = 255;
  }
  g.putImageData(img, 0, 0);
  const el = document.getElementById('grain');
  if (el) el.style.backgroundImage = 'url(' + c.toDataURL() + ')';
})();

/* ============================================================
   Three.js シーン（部屋・布団・女の子は全部プリミティブ自作）
   ============================================================ */
const FT = 0.32;                 // 布団の上面の高さ
const TORSO = { x:0, y:0.435, z:-0.13, rx:0.385, ry:0.178, rz:0.98 };
let renderer = null, scene = null, camera = null;
let girl = null;                 // { group, torso, hairParts, headGroup, hands, feet, ... }

function pajamaTexture(hex){
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = hex; g.fillRect(0, 0, 128, 128);
  g.fillStyle = 'rgba(255,255,255,0.22)';
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++){
    g.beginPath(); g.arc(x * 32 + (y % 2 ? 24 : 8), y * 32 + 16, 3.2, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 3);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function wrinkleTexture(){
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#808080'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 46; i++){
    const x = Math.random() * 256, y = Math.random() * 256;
    const len = 30 + Math.random() * 70, a = (Math.random() - 0.5) * 1.1;
    g.strokeStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)';
    g.lineWidth = 2 + Math.random() * 5;
    g.lineCap = 'round';
    g.beginPath(); g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(a) * len * 0.5, y + Math.sin(a) * len * 0.5 + 6, x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2);
  return t;
}
let _wrinkleTex = null;
function stdMat(color, opts){
  return new THREE.MeshStandardMaterial(Object.assign({ color, roughness: 0.88, metalness: 0.0 }, opts || {}));
}
/* アニメフィギュア調：階調を整理するトゥーン用グラデーションマップ（4段） */
let _gradMap = null;
function gradientMap(){
  if (_gradMap) return _gradMap;
  const steps = [100, 155, 208, 255];
  const data = new Uint8Array(steps.length * 4);
  steps.forEach((v, i) => { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; });
  const tex = new THREE.DataTexture(data, steps.length, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  _gradMap = tex;
  return tex;
}
/* リムライト：輪郭側がほんのり暖色に光るフィギュア風の縁取り（発光項へ加算） */
function addRim(mat, colorHex, strength){
  const col = new THREE.Color(colorHex);
  mat.onBeforeCompile = sh => {
    sh.uniforms.uRimColor = { value: col };
    sh.uniforms.uRimStrength = { value: strength };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uRimColor;\nuniform float uRimStrength;')
      .replace('#include <emissivemap_fragment>', [
        '#include <emissivemap_fragment>',
        'float rimF = pow(1.0 - saturate(dot(normalize(normal), normalize(vViewPosition))), 3.0);',
        'totalEmissiveRadiance += uRimColor * rimF * uRimStrength;',
      ].join('\n'));
  };
  mat.customProgramCacheKey = () => 'rim' + strength;
  return mat;
}
function capsuleBetween(a, b, r, mat){
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.01, len - r * 0.6), 3, 10), mat);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  m.castShadow = true;
  return m;
}
function ball(sx, sy, sz, mat){
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 18), mat);
  m.scale.set(sx, sy, sz);
  m.castShadow = true;
  return m;
}
/* 疑似SSS：光源が固定なので、明暗の境界と影側の頂点をほんのり赤く染めておく
   （ラップライティングの頂点カラー版。シェーダ改造なしで「血の通った肌」に見える） */
const LIGHT_DIR = new THREE.Vector3(-0.55, 0.80, -0.13).normalize();
function warmTint(geo){
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const cols = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++){
    const d = nor.getX(i) * LIGHT_DIR.x + nor.getY(i) * LIGHT_DIR.y + nor.getZ(i) * LIGHT_DIR.z;
    const band = Math.exp(-Math.pow(d / 0.42, 2));            // 明暗境界＝一番赤みが差す
    const shade = Math.exp(-Math.pow((d + 0.62) / 0.34, 2));  // 影側もほんのり温かく
    cols[i * 3]     = 1 + 0.10 * band + 0.055 * shade;
    cols[i * 3 + 1] = 1 + 0.015 * band - 0.008 * shade;
    cols[i * 3 + 2] = 1 - 0.045 * band - 0.030 * shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return geo;
}
/* 布団の表面をゆるく波打たせて柔らかく見せる */
function rumple(geo, amp){
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++){
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > 0) pos.setY(i, y + amp * (Math.sin(x * 5.1 + z * 1.7) * 0.5 + Math.sin(z * 4.3 + x * 2.1) * 0.5));
  }
  geo.computeVertexNormals();
  return geo;
}

/* [t, 値] のキー列を滑らかにつなぐプロファイル関数を作る */
function profFn(pts){
  return function(t){
    if (t <= pts[0][0]) return pts[0][1];
    for (let i = 1; i < pts.length; i++){
      if (t <= pts[i][0]){
        const x0 = pts[i-1][0], y0 = pts[i-1][1], x1 = pts[i][0], y1 = pts[i][1];
        const s = (t - x0) / (x1 - x0);
        return y0 + (y1 - y0) * (s * s * (3 - 2 * s));
      }
    }
    return pts[pts.length - 1][1];
  };
}
/* 点列に沿って太さが変わる一体チューブ（関節球のない手足用）。
   始点をピボットにしてジオメトリを作るので、mesh.position が始点になる */
function sweepMesh(pts, radiusKeys, mat, radialSegs, segs){
  const pivot = pts[0].clone();
  const local = pts.map(p => p.clone().sub(pivot));
  const curve = new THREE.CatmullRomCurve3(local);
  const R = radialSegs || 12, S = segs || 22;
  const geo = new THREE.TubeGeometry(curve, S, 1, R, false);
  const radiusAt = profFn(radiusKeys);
  const pos = geo.attributes.position, ring = R + 1;
  const uv = geo.attributes.uv;
  for (let i = 0; i <= S; i++){
    const t = i / S, c = curve.getPointAt(t), r = radiusAt(t);
    for (let j = 0; j < ring; j++){
      const idx = i * ring + j;
      pos.setXYZ(idx,
        c.x + (pos.getX(idx) - c.x) * r,
        c.y + (pos.getY(idx) - c.y) * r,
        c.z + (pos.getZ(idx) - c.z) * r);
      uv.setXY(idx, j / R * 2, t * 3);
    }
  }
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.position.copy(pivot);
  m.castShadow = true;
  return m;
}
/* 髪の毛流れ（グレースケールの streak。色はマテリアル側で付く） */
let _strandTex = null;
function strandTexture(){
  if (_strandTex) return _strandTex;
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#cfcfcf'; g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++){
    const x = Math.random() * 256, dark = Math.random() < 0.62;
    g.strokeStyle = dark ? 'rgba(70,50,40,' + (0.10 + Math.random() * 0.16) + ')'
                         : 'rgba(255,255,255,' + (0.10 + Math.random() * 0.14) + ')';
    g.lineWidth = 1 + Math.random() * 2.4;
    g.beginPath(); g.moveTo(x, -6);
    g.bezierCurveTo(x + (Math.random() - 0.5) * 14, 80, x + (Math.random() - 0.5) * 14, 170, x + (Math.random() - 0.5) * 10, 262);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  _strandTex = t;
  return t;
}
/* 後頭部の髪：分け目の溝＋裾の波打ちを持たせた形 */
function hairCapGeometry(){
  const geo = new THREE.SphereGeometry(1, 28, 20);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++){
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (y > 0.30) y -= 0.034 * Math.exp(-Math.pow(x / 0.05, 2)) * ((y - 0.30) / 0.70);   // 分け目
    if (y < -0.08){
      const az = Math.atan2(x, z);
      const f = Math.min(1, (-0.08 - y) / 0.55);
      y += f * 0.17 + f * 0.038 * Math.sin(az * 3 + 1.2);                                // 裾の持ち上げと波
      const pinch = 1 - 0.10 * f;
      x *= pinch; z *= pinch;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}
/* 背中に流れる髪のシート：先端が波打ち、中央に浅い溝 */
function hairSheetGeometry(){
  const geo = new THREE.SphereGeometry(1, 26, 16);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++){
    let x = pos.getX(i), y = pos.getY(i); const z = pos.getZ(i);
    if (z > 0.25){
      const f = (z - 0.25) / 0.75;
      x *= 1 - 0.22 * f;
      y += 0.30 * f * Math.sin(x * 7.0 + 0.6) * (y > 0 ? 1 : 0.4);
    }
    if (y > 0) y -= 0.16 * Math.exp(-Math.pow(x / 0.055, 2));
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}
/* ロングヘアの背中シート：胴の表面に沿わせて作るパッチ（胴の子要素として使う）。
   表面からの浮き量を決めて生成するので、背中へめり込まない。SHEET_PIVOT が回転の支点 */
function hairSheetPatchGeometry(){
  const NZ = 26, NX = 16;
  const UZ0 = -0.96, UZ1 = -0.14;
  const pivot = { x: 0, y: 0.74, z: -0.56 };
  function surfY(ux, uz){
    const wp = widthProfile(uz);
    const uy = Math.sqrt(Math.max(0.0012, 1 - ux * ux - uz * uz));
    let y = heightProfile(uz) * uy;
    y -= 0.050 * Math.exp(-Math.pow((ux * wp) / 0.115, 2)) * (1 - Math.abs(uz) * 0.35);
    return y;
  }
  function smooth(a, b, x){ const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
  function halfW(uz){
    let w = 0.80 * Math.sqrt(Math.max(0.02, 1 - uz * uz));
    w *= 1 - 0.22 * smooth(-0.32, -0.14, uz);   // 尾側は少し細く
    return w;
  }
  function thick(s, uz){
    const across = Math.pow(Math.max(0, Math.cos(s * Math.PI / 2)), 0.6);
    const ends = (0.25 + 0.75 * smooth(UZ0, UZ0 + 0.14, uz)) * (1 - 0.55 * smooth(-0.30, UZ1, uz));
    return 0.17 * across * ends;
  }
  const topPts = [], botPts = [], uvs = [];
  for (let iz = 0; iz <= NZ; iz++){
    const t = iz / NZ;
    for (let ix = 0; ix <= NX; ix++){
      const s = -1 + 2 * ix / NX;
      const uz = UZ0 + (UZ1 - UZ0) * t + 0.030 * Math.pow(t, 8) * Math.sin(s * 4.5 + 0.4);  // 先端の波打ち
      const ux = s * halfW(uz);
      const sy = surfY(ux, uz);
      topPts.push(ux - pivot.x, sy + 0.020 + thick(s, uz) - pivot.y, uz - pivot.z);
      botPts.push(ux - pivot.x, sy + 0.010 - pivot.y, uz - pivot.z);
      uvs.push(s * 0.5 + 0.5, t * 1.7);
    }
  }
  const W = NX + 1, idx = [];
  for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++){
    const a = iz * W + ix, b = a + 1, c = a + W, d = c + 1;
    idx.push(a, c, b, b, c, d);                       // 上面
    const a2 = a + topPts.length / 3, b2 = b + topPts.length / 3, c2 = c + topPts.length / 3, d2 = d + topPts.length / 3;
    idx.push(a2, b2, c2, b2, d2, c2);                 // 下面（裏向き）
  }
  const off = topPts.length / 3;
  for (let ix = 0; ix < NX; ix++){ const a = ix, b = ix + 1; idx.push(a, b, a + off, b, b + off, a + off); }                    // 頭側の縁
  for (let ix = 0; ix < NX; ix++){ const a = NZ * W + ix, b = a + 1; idx.push(a, a + off, b, b, a + off, b + off); }            // 尾側の縁
  for (let iz = 0; iz < NZ; iz++){ const a = iz * W, c = a + W; idx.push(a, a + off, c, c, a + off, c + off); }                 // 左の縁
  for (let iz = 0; iz < NZ; iz++){ const a = iz * W + NX, c = a + W; idx.push(a, c, a + off, c, c + off, a + off); }            // 右の縁
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(topPts.concat(botPts), 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs.concat(uvs), 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.userData.pivot = pivot;
  return geo;
}
/* 手：指先へなめらかに細くなり、先端寄りに指の溝が入る雫型 */
function handGeometry(){
  const geo = new THREE.SphereGeometry(1, 22, 16);
  const pos = geo.attributes.position;
  const grooves = [-0.38, -0.13, 0.13, 0.38];
  for (let i = 0; i < pos.count; i++){
    let x = pos.getX(i), y = pos.getY(i); const z = pos.getZ(i);
    const f = (z + 1) / 2;
    x *= 1 - 0.30 * f * f;
    y *= 1 - 0.16 * f;
    if (y > 0){
      let gsum = 0;
      for (const gx of grooves) gsum += Math.exp(-Math.pow((x - gx) / 0.075, 2));
      const gf = Math.min(1, Math.max(0, (z - 0.10) / 0.85));
      y -= 0.085 * gsum * gf * (0.35 + 0.65 * y);   // 指の境目の浅い溝
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}
/* 足：足首から爪先へ細くなり、先端に指の凹凸がにじむ形 */
function footGeometry(){
  const geo = new THREE.SphereGeometry(1, 22, 16);
  const pos = geo.attributes.position;
  const toes = [-0.40, -0.14, 0.13, 0.38];
  for (let i = 0; i < pos.count; i++){
    let x = pos.getX(i), y = pos.getY(i); let z = pos.getZ(i);
    const t = Math.min(1, Math.max(0, -y));
    x *= 1 - 0.26 * t * t;
    z *= 1 - 0.08 * t;
    z += 0.16 * t * t;
    if (t > 0.80){
      let b = 0;
      for (const bx of toes) b += Math.exp(-Math.pow((x - bx) / 0.15, 2));
      const bf = Math.exp(-Math.pow((t - 0.96) / 0.09, 2));
      y -= 0.055 * b * bf;   // 爪先の指の隆起
      z += 0.030 * b * bf;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

function initThree(){
  renderer = new THREE.WebGLRenderer({ canvas: glcv, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x191221);
  scene.fog = new THREE.Fog(0x191221, 8, 14);
  camera = new THREE.PerspectiveCamera(40, 1, 0.1, 40);

  /* 夜の部屋：暖色キー＋弱い紫のフィルでコントラスト */
  scene.add(new THREE.HemisphereLight(0xffd9b0, 0x2a1e40, 0.52));
  const key = new THREE.DirectionalLight(0xffbe78, 1.85);
  key.position.set(-2.6, 4.2, -0.6);
  key.castShadow = true;
  key.shadow.mapSize.set(512, 512);
  key.shadow.camera.left = -2.4; key.shadow.camera.right = 2.4;
  key.shadow.camera.top = 2.8; key.shadow.camera.bottom = -2.8;
  key.shadow.camera.far = 12;
  key.shadow.bias = -0.0004;
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x9a86ff, 0.32);
  fill.position.set(2.2, 1.6, 2.4);
  scene.add(fill);
  /* 顔起こし：横顔側から弱い暖色を当て、顔が暗い円盤に潰れないようにする */
  const faceFill = new THREE.DirectionalLight(0xffd9c0, 0.42);
  faceFill.position.set(-2.4, 1.1, -2.8);
  scene.add(faceFill);

  /* 部屋 */
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), stdMat(0x2b1d33, { roughness: 1 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -0.02; floor.receiveShadow = true;
  scene.add(floor);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(16, 7), stdMat(0x271c36, { roughness: 1 }));
  wall.position.set(0, 3.4, -3.4); wall.receiveShadow = true;
  scene.add(wall);

  /* フロアランプ（暖かい光源の置き場所） */
  const lamp = new THREE.Group();
  const lampMetal = stdMat(0x3a2a20, { roughness: 0.55 });
  const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.19, 0.03, 18), lampMetal);
  lampBase.position.y = 0.015;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.032, 1.5, 10), lampMetal);
  pole.position.y = 0.78; pole.castShadow = true;
  const shade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.125, 0.20, 0.27, 20, 1, true),
    new THREE.MeshStandardMaterial({ color: 0xffc98a, emissive: 0xff9e50, emissiveIntensity: 1.5, side: THREE.DoubleSide, roughness: 0.9 }));
  shade.position.y = 1.58;
  lamp.add(lampBase, pole, shade);
  /* ランプの光だまり（加算スプライト） */
  const gc = document.createElement('canvas'); gc.width = gc.height = 128;
  const gg = gc.getContext('2d');
  const grad = gg.createRadialGradient(64, 64, 2, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,180,100,0.85)');
  grad.addColorStop(0.4, 'rgba(255,150,70,0.28)');
  grad.addColorStop(1, 'rgba(255,140,60,0)');
  gg.fillStyle = grad; gg.fillRect(0, 0, 128, 128);
  const glowTex = new THREE.CanvasTexture(gc);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.8 }));
  glow.scale.set(1.15, 1.15, 1);
  glow.position.y = 1.58;
  lamp.add(glow);
  lamp.position.set(-1.08, 0, -2.25);
  scene.add(lamp);
  const lampLight = new THREE.PointLight(0xffa050, 7, 10, 1.8);
  lampLight.position.set(-1.08, 1.52, -2.25);
  scene.add(lampLight);

  /* 布団 */
  const futon = new THREE.Group();
  const fBase = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.26, 3.85), stdMat(0x453058));
  fBase.position.y = 0.13; fBase.receiveShadow = true; fBase.castShadow = true;
  const fTopGeo = rumple(new THREE.BoxGeometry(1.52, 0.07, 3.75, 12, 1, 26), 0.006);
  const fTop = new THREE.Mesh(fTopGeo, stdMat(0x594273, { roughness: 0.96 }));
  fTop.position.y = 0.285; fTop.receiveShadow = true;
  futon.add(fBase, fTop);
  futon.position.z = -0.1;
  scene.add(futon);
  /* 足元の畳んだ毛布 */
  const blanket = new THREE.Mesh(
    rumple(new THREE.BoxGeometry(0.44, 0.07, 0.30, 6, 1, 4), 0.012),
    stdMat(0xd9c8e8, { roughness: 0.95 }));
  blanket.position.set(0.55, FT + 0.035, 1.66);
  blanket.rotation.y = 0.16;
  blanket.castShadow = true; blanket.receiveShadow = true;
  scene.add(blanket);
  /* 枕（つぶした球で柔らかく） */
  const pillow = ball(0.52, 0.105, 0.33, stdMat(0xf3ecfa, { roughness: 0.95 }));
  pillow.position.set(0, 0.365, -1.52);
  pillow.rotation.y = 0.05;
  pillow.receiveShadow = true;
  scene.add(pillow);
}

/* 背中の幅プロファイル（肩→腰→尻の曲線）。t=-1:肩側, 1:腰側
   肩は絞り、腰でしっかりくびれ、尻でふっくら戻す */
function widthProfile(t){
  const pts = [[-1,0.40],[-0.82,0.74],[-0.55,0.85],[-0.20,0.80],[0.15,0.58],[0.42,0.76],[0.68,0.92],[0.88,0.86],[1,0.44]];
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++){
    if (t <= pts[i][0]){
      const x0 = pts[i-1][0], y0 = pts[i-1][1], x1 = pts[i][0], y1 = pts[i][1];
      const s = (t - x0) / (x1 - x0);
      const sm = s * s * (3 - 2 * s);
      return y0 + (y1 - y0) * sm;
    }
  }
  return pts[pts.length - 1][1];
}
/* 背中の高さプロファイル：肩甲骨と尻はふっくら、腰は少し沈む */
function heightProfile(t){
  return 1
    + 0.045 * Math.exp(-Math.pow((t + 0.55) / 0.30, 2))
    - 0.050 * Math.exp(-Math.pow((t - 0.15) / 0.20, 2))
    + 0.105 * Math.exp(-Math.pow((t - 0.70) / 0.26, 2));
}
function makeTorsoGeometry(){
  const geo = new THREE.SphereGeometry(1, 56, 40);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++){
    let x = pos.getX(i), y = pos.getY(i); const z = pos.getZ(i);
    x *= widthProfile(z);
    if (y < 0) y *= 0.80;   // 下側は布団に沈む
    else {
      y *= heightProfile(z);
      y -= 0.050 * Math.exp(-Math.pow(x / 0.115, 2)) * (1 - Math.abs(z) * 0.35);  // 背中の溝（幅広く浅く＝縫い目でなく肌のくぼみに）
      y += 0.003 * Math.sin(z * 13 + x * 4) * Math.exp(-Math.pow((z - 0.55) / 0.45, 2));  // 腰〜尻のパジャマの寄りジワ
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildGirl(p){
  if (girl){
    scene.remove(girl.group);
    girl.group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
  }
  const g = new THREE.Group();
  /* アニメフィギュア調シェーディング：トゥーン階調＋リムライト（キャラ分のみ。部屋・布団は従来） */
  const skinM = addRim(new THREE.MeshToonMaterial({
    color: new THREE.Color(p.skin), vertexColors: true, gradientMap: gradientMap(),
  }), 0xff9a7a, 0.38);
  const hairM = addRim(new THREE.MeshToonMaterial({
    color: new THREE.Color(p.hair),
    map: strandTexture(), bumpMap: strandTexture(), bumpScale: 0.05,
    gradientMap: gradientMap(),
  }), 0xffc490, 0.55);
  if (!_wrinkleTex) _wrinkleTex = wrinkleTexture();
  const pajTex = pajamaTexture(p.pajama);
  const pajM = addRim(new THREE.MeshToonMaterial({
    map: pajTex, bumpMap: _wrinkleTex, bumpScale: 0.18, gradientMap: gradientMap(),
  }), 0xff9a7a, 0.15);
  const pajPlainM = new THREE.MeshToonMaterial({ color: new THREE.Color(p.pajama), gradientMap: gradientMap() });
  const collarM = new THREE.MeshToonMaterial({ color: new THREE.Color(p.pajama).multiplyScalar(0.72), gradientMap: gradientMap() });

  /* 胴体（肩〜腰〜尻を1つの曲面で） */
  const torso = new THREE.Mesh(makeTorsoGeometry(), pajM);
  torso.scale.set(TORSO.rx, TORSO.ry, TORSO.rz);
  torso.position.set(TORSO.x, TORSO.y, TORSO.z);
  torso.castShadow = true; torso.receiveShadow = true;
  g.add(torso);
  /* パジャマ上着の裾ライン：胴の表面に沿う細いバンドを子要素で重ね、
     「一色の塊」ではなく「服を着た体」に読ませる（胴の変形・呼吸に自動で追随） */
  (function addHem(){
    const z0 = 0.40, rc = Math.sqrt(1 - z0 * z0), pts = [];
    for (let i = 0; i < 28; i++){
      const a = (i / 28) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      let x = rc * ca * widthProfile(z0);
      let y = rc * sa * (sa >= 0 ? heightProfile(z0) : 0.80);
      if (sa > 0) y -= 0.050 * Math.exp(-Math.pow(x / 0.115, 2)) * (1 - Math.abs(z0) * 0.35);
      const push = 1.012;
      pts.push(new THREE.Vector3(x * push, y * push, z0));
    }
    const curve = new THREE.CatmullRomCurve3(pts, true);
    const hem = new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.013, 6, true), collarM);
    torso.add(hem);
  })();

  /* 首とうなじ（髪とパジャマの間に肌をのぞかせる） */
  const neck = capsuleBetween(
    new THREE.Vector3(0, FT + 0.20, -1.38),
    new THREE.Vector3(0, FT + 0.148, -1.14), 0.060, skinM);
  g.add(neck);
  const nape = ball(0.092, 0.062, 0.078, skinM);
  nape.position.set(0, FT + 0.222, -1.25);
  g.add(nape);
  /* パジャマの襟（大きすぎると横から浮いた輪に見えるので、首元に寄せて小さく） */
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.090, 0.015, 10, 22), collarM);
  collar.position.set(0, FT + 0.140, -1.135);
  collar.rotation.x = 1.22;
  collar.castShadow = true;
  g.add(collar);

  /* 頭（フィギュア寄り：少し大きめ＋枕への沈みを浅くして髪の刺さりを減らす） */
  const headGroup = new THREE.Group();
  headGroup.position.set(0, FT + 0.188, -1.44);
  headGroup.rotation.y = 0.30;
  headGroup.rotation.z = -0.06;
  const skull = ball(0.204, 0.193, 0.209, skinM);
  headGroup.add(skull);
  /* 頬（左を向いて寝ている）：ふくらみを足して丸みを出す */
  const cheek = ball(0.120, 0.108, 0.122, skinM);
  cheek.position.set(-0.106, -0.028, 0.080);
  headGroup.add(cheek);
  /* 耳（上を向いた側）：髪の表面に半分出す。上から見る構図で一番「人」に見えるパーツ */
  const ear = ball(0.048, 0.032, 0.058, skinM);
  ear.position.set(0.018, 0.170, -0.136);
  ear.rotation.set(-0.45, 0, 0.30);
  headGroup.add(ear);
  const earIn = ball(0.027, 0.014, 0.033, stdMat(0xe39b78, { roughness: 0.7 }));
  earIn.position.set(0.022, 0.184, -0.136);
  earIn.rotation.set(-0.45, 0, 0.30);
  headGroup.add(earIn);
  /* 鼻（小さな隆起だけ。作り込みすぎないのがアニメ寄りの顔） */
  const nose = ball(0.022, 0.018, 0.026, skinM);
  nose.position.set(-0.216, -0.044, 0.121);
  headGroup.add(nose);
  /* 髪（後頭部）：分け目と裾の波のある専用形状 */
  const hairMain = new THREE.Mesh(hairCapGeometry(), hairM);
  hairMain.scale.set(0.217, 0.209, 0.228);
  hairMain.position.set(0.021, 0.036, -0.031);
  hairMain.castShadow = true;
  headGroup.add(hairMain);
  const hairParts = [hairMain];
  /* 前髪の毛束（生え際に平たい塊を並べて、ヘルメット状の輪郭を崩す。
     球のままだと団子に見えるので、平たく・少し沈めて波状の生え際にする） */
  [[-0.148, 0.098, -0.055], [-0.168, 0.086, 0.027], [-0.150, 0.094, 0.104]].forEach((pt, i) => {
    const clump = ball(0.072 - i * 0.003, 0.040, 0.055, hairM);
    clump.position.set(pt[0], pt[1], pt[2]);
    clump.rotation.z = 0.30 - i * 0.18;
    clump.castShadow = true;
    headGroup.add(clump);
    hairParts.push(clump);
  });
  /* サイドロック：頬の横から外へ流れ、枕の斜面に沿って寝かせる（枕へ刺さない形） */
  [-1, 1].forEach(s => {
    const lock = sweepMesh([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(s * 0.062, -0.062, 0.0),
      new THREE.Vector3(s * 0.138, -0.112, -0.016),
      new THREE.Vector3(s * 0.188, -0.128, -0.036),
    ], [[0, 0.036], [0.4, 0.028], [0.75, 0.020], [1, 0.011]], hairM, 10, 16);
    lock.position.set(s * 0.182, 0.058, 0.062);
    headGroup.add(lock);
    hairParts.push(lock);
  });
  /* 閉じ目（カーブ）：フィギュア風に少し大きく太く */
  const eyeClosed = new THREE.Mesh(
    new THREE.TorusGeometry(0.034, 0.0075, 8, 18, Math.PI),
    stdMat(0x5a4034, { roughness: 0.6 }));
  eyeClosed.position.set(-0.209, -0.005, 0.078);
  eyeClosed.rotation.set(0, -Math.PI / 2, Math.PI);
  headGroup.add(eyeClosed);
  /* まつ毛ライン（閉じ目の下に重ねる濃いライン＋目尻の二重の跳ね） */
  const lash = new THREE.Mesh(
    new THREE.TorusGeometry(0.0355, 0.0042, 6, 18, Math.PI * 0.92),
    stdMat(0x33231e, { roughness: 0.55 }));
  lash.position.set(-0.211, -0.011, 0.078);
  lash.rotation.set(0, -Math.PI / 2, Math.PI);
  headGroup.add(lash);
  const lashFlick = ball(0.006, 0.014, 0.005, stdMat(0x33231e, { roughness: 0.55 }));
  lashFlick.position.set(-0.207, -0.016, 0.112);
  lashFlick.rotation.z = 0.5;
  headGroup.add(lashFlick);
  const lashFlick2 = ball(0.005, 0.011, 0.0045, stdMat(0x33231e, { roughness: 0.55 }));
  lashFlick2.position.set(-0.208, -0.013, 0.090);
  lashFlick2.rotation.z = 0.35;
  headGroup.add(lashFlick2);
  /* 眉 */
  const brow = new THREE.Mesh(
    new THREE.TorusGeometry(0.023, 0.0048, 8, 14, Math.PI),
    stdMat(0x4a3428, { roughness: 0.6 }));
  brow.position.set(-0.207, 0.040, 0.075);
  brow.rotation.set(0, -Math.PI / 2, Math.PI);
  headGroup.add(brow);
  /* 開き目（ドット） */
  const eyeOpen = ball(0.017, 0.021, 0.010, stdMat(0x4a3428, { roughness: 0.5 }));
  eyeOpen.position.set(-0.214, -0.005, 0.078);
  eyeOpen.visible = false;
  headGroup.add(eyeOpen);
  /* ほっぺ（二重：外は薄く広く、内は少し濃く） */
  const blush = new THREE.Mesh(new THREE.CircleGeometry(0.042, 16),
    new THREE.MeshBasicMaterial({ color: 0xff7ba0, transparent: true, opacity: 0.34 }));
  blush.position.set(-0.207, -0.057, 0.120);
  blush.rotation.y = -Math.PI / 2 + 0.35;
  headGroup.add(blush);
  const blushIn = new THREE.Mesh(new THREE.CircleGeometry(0.021, 14),
    new THREE.MeshBasicMaterial({ color: 0xff6f9c, transparent: true, opacity: 0.32 }));
  blushIn.position.set(-0.2095, -0.058, 0.121);
  blushIn.rotation.y = -Math.PI / 2 + 0.35;
  headGroup.add(blushIn);
  /* 口（小さなカーブ） */
  const mouth = new THREE.Mesh(
    new THREE.TorusGeometry(0.019, 0.0055, 8, 16, Math.PI),
    stdMat(0x8a5a4a, { roughness: 0.6 }));
  mouth.position.set(-0.209, -0.078, 0.104);
  mouth.rotation.set(0, -Math.PI / 2, Math.PI);
  headGroup.add(mouth);

  /* 髪型バリエーション */
  if (p.hairStyle === 'long'){
    /* 背中シートは胴の子要素：表面に沿って生成したパッチなので沈み込まない。
       呼吸のスケール・位置も胴と一緒に動く */
    const sheetGeo = hairSheetPatchGeometry();
    const sheet = new THREE.Mesh(sheetGeo, hairM);
    sheet.position.set(sheetGeo.userData.pivot.x, sheetGeo.userData.pivot.y, sheetGeo.userData.pivot.z);
    sheet.castShadow = true; sheet.receiveShadow = true;
    torso.add(sheet); hairParts.push(sheet);
  } else if (p.hairStyle === 'pony'){
    /* 枕の表面に沿って寝かせる（先端が枕へ刺さらない高さ） */
    const tail = sweepMesh([
      new THREE.Vector3(0.158, FT + 0.300, -1.477),
      new THREE.Vector3(0.250, FT + 0.220, -1.460),
      new THREE.Vector3(0.298, FT + 0.162, -1.380),
      new THREE.Vector3(0.300, FT + 0.106, -1.274),
    ], [[0, 0.054], [0.45, 0.044], [0.8, 0.032], [1, 0.024]], hairM, 12, 20);
    const tie = ball(0.045, 0.042, 0.045, stdMat(0xff9ec4, { roughness: 0.6 }));
    tie.position.set(0.158, FT + 0.300, -1.477);
    g.add(tail, tie); hairParts.push(tail);
  } else if (p.hairStyle === 'twin'){
    [-1, 1].forEach(s => {
      const b = ball(0.088, 0.082, 0.088, hairM);
      b.position.set(s * 0.208, 0.598, -1.472);
      /* テールは枕の表面に沿って寝かせる（下へ潜らせない） */
      const tail = sweepMesh([
        new THREE.Vector3(s * 0.208, 0.578, -1.468),
        new THREE.Vector3(s * 0.222, 0.512, -1.448),
        new THREE.Vector3(s * 0.228, 0.480, -1.415),
        new THREE.Vector3(s * 0.230, 0.466, -1.382),
      ], [[0, 0.042], [0.45, 0.034], [0.8, 0.026], [1, 0.018]], hairM, 10, 16);
      g.add(b, tail); hairParts.push(b, tail);
    });
  } else if (p.hairStyle === 'bob'){
    [-1, 1].forEach(s => {
      /* サイドは頭の横から枕の斜面へ寝かせるパネル（真下へ垂らすと枕を貫通する） */
      const side = sweepMesh([
        new THREE.Vector3(s * 0.185, 0.600, -1.440),
        new THREE.Vector3(s * 0.205, 0.520, -1.435),
        new THREE.Vector3(s * 0.235, 0.475, -1.420),
        new THREE.Vector3(s * 0.270, 0.462, -1.400),
      ], [[0, 0.052], [0.45, 0.048], [0.8, 0.040], [1, 0.028]], hairM, 12, 16);
      side.scale.set(1, 1, 1.45);
      g.add(side); hairParts.push(side);
    });
    const backGeo = hairSheetGeometry(); backGeo.rotateX(0.36);
    const back = new THREE.Mesh(backGeo, hairM);
    back.scale.set(0.20, 0.027, 0.15);
    back.position.set(0.02, 0.580, -1.218);
    back.castShadow = true;
    g.add(back); hairParts.push(back);
  }
  g.add(headGroup);

  /* 腕（体の側面に沿わせる：袖→袖口→前腕（肘で少し曲がる）→手。継ぎ目のないテーパー形状） */
  const hands = [];
  [-1, 1].forEach(s => {
    const sleeve = sweepMesh([
      new THREE.Vector3(s * 0.330, FT + 0.128, -0.84),
      new THREE.Vector3(s * 0.368, FT + 0.090, -0.62),
      new THREE.Vector3(s * 0.378, FT + 0.076, -0.40),
    ], [[0, 0.058], [0.6, 0.050], [1, 0.046]], pajM, 14, 18);
    const cuff = sweepMesh([
      new THREE.Vector3(s * 0.377, FT + 0.077, -0.465),
      new THREE.Vector3(s * 0.378, FT + 0.076, -0.415),
      new THREE.Vector3(s * 0.378, FT + 0.075, -0.365),
    ], [[0, 0.0495], [1, 0.0475]], collarM, 14, 8);
    const fore = sweepMesh([
      new THREE.Vector3(s * 0.376, FT + 0.074, -0.44),
      new THREE.Vector3(s * 0.379, FT + 0.067, -0.30),
      new THREE.Vector3(s * 0.371, FT + 0.060, -0.16),
      new THREE.Vector3(s * 0.365, FT + 0.055, -0.055),
    ], [[0, 0.041], [0.42, 0.032], [0.78, 0.027], [1, 0.024]], skinM, 14, 20);
    const hand = new THREE.Mesh(handGeometry(), skinM);
    hand.scale.set(0.048, 0.024, 0.070);
    hand.position.set(s * 0.362, FT + 0.046, 0.012);
    hand.rotation.y = s * -0.12;
    hand.castShadow = true;
    hand.userData.y = hand.position.y;
    const thumb = new THREE.Mesh(handGeometry(), skinM);
    thumb.scale.set(0.019, 0.012, 0.033);
    thumb.position.set(s * 0.330, FT + 0.048, -0.018);
    thumb.rotation.y = s * 0.55;
    thumb.castShadow = true;
    g.add(sleeve, cuff, fore, hand, thumb);
    hands.push(hand);
  });

  /* 脚（太もも→膝→ふくらはぎ→足首を一体で。パジャマのパンツを上から重ねる） */
  const feet = [];
  [-1, 1].forEach(s => {
    const leg = sweepMesh([
      new THREE.Vector3(s * 0.148, FT + 0.092, 0.50),
      new THREE.Vector3(s * 0.162, FT + 0.082, 0.78),
      new THREE.Vector3(s * 0.175, FT + 0.075, 1.06),
      new THREE.Vector3(s * 0.188, FT + 0.080, 1.32),
      new THREE.Vector3(s * 0.20, FT + 0.085, 1.56),
    ], [[0, 0.086], [0.25, 0.074], [0.5, 0.056], [0.68, 0.060], [0.88, 0.047], [1, 0.036]], skinM, 16, 30);
    const pants = sweepMesh([
      new THREE.Vector3(s * 0.146, FT + 0.094, 0.46),
      new THREE.Vector3(s * 0.158, FT + 0.086, 0.68),
      new THREE.Vector3(s * 0.170, FT + 0.079, 0.90),
    ], [[0, 0.094], [0.7, 0.082], [1, 0.080]], pajM, 14, 16);
    const pantsHem = sweepMesh([
      new THREE.Vector3(s * 0.164, FT + 0.0825, 0.80),
      new THREE.Vector3(s * 0.170, FT + 0.079, 0.90),
      new THREE.Vector3(s * 0.173, FT + 0.0775, 0.965),
    ], [[0, 0.0855], [1, 0.0805]], collarM, 14, 8);
    g.add(pantsHem);
    const foot = new THREE.Mesh(footGeometry(), skinM);
    foot.scale.set(0.047, 0.098, 0.054);
    foot.position.set(s * 0.202, FT + 0.105, 1.55);
    foot.rotation.x = -0.30;
    foot.castShadow = true;
    foot.userData.rx = -0.30;
    g.add(leg, pants, foot);
    feet.push(foot);
  });

  /* 肌パーツ全部に疑似SSSの頂点ティントを焼く（法線が確定した最終形で） */
  g.traverse(o => { if (o.isMesh && o.material === skinM) warmTint(o.geometry); });

  scene.add(g);
  girl = { group: g, torso, hairParts, headGroup, eyeClosed, eyeOpen, blush, mouth, hands, feet,
           headBaseY: headGroup.position.y, dentActive: false };
}

/* 3Dアンカー → 画面座標 */
const _v = new THREE.Vector3();
function project(x, y, z){
  _v.set(x, y, z).project(camera);
  return { x: (_v.x * 0.5 + 0.5) * W, y: (-_v.y * 0.5 + 0.5) * H };
}
function torsoTopY(x, z, p){
  const uz = THREE.MathUtils.clamp((z - TORSO.z) / TORSO.rz, -1, 1);
  const prof = widthProfile(uz);
  const ux = x / (TORSO.rx * prof);
  const uy = Math.sqrt(Math.max(0.03, 1 - ux * ux - uz * uz));
  const s = Math.sin(p.breath), d = p.breathDepth || 1;
  return (TORSO.y + 0.006 * d * s) + TORSO.ry * (1 + 0.05 * d * s) * heightProfile(uz) * uy + 0.015;
}
function bodyAnchor(u, v, p){
  const x = v * 0.80, z = TORSO.z + u * 1.55;
  return { x, y: torsoTopY(x, z, p), z };
}
const LEG_PTS = s => ([
  new THREE.Vector3(s * 0.148, FT + 0.092, 0.50),
  new THREE.Vector3(s * 0.175, FT + 0.075, 1.06),
  new THREE.Vector3(s * 0.20, FT + 0.085, 1.56),
]);
function legAnchor(side, t){
  const pts = LEG_PTS(side);
  let a, b, lt;
  if (t < 0.52){ a = pts[0]; b = pts[1]; lt = t / 0.52; }
  else { a = pts[1]; b = pts[2]; lt = (t - 0.52) / 0.48; }
  return {
    x: a.x + (b.x - a.x) * lt,
    y: a.y + (b.y - a.y) * lt + (t < 0.52 ? 0.080 : 0.056),
    z: a.z + (b.z - a.z) * lt,
  };
}
function spotAnchor(def, p){
  return def.zone === 'body' ? bodyAnchor(def.u, def.v, p) : legAnchor(def.side, def.t);
}
function spotPos(def, p){
  const a = spotAnchor(def, p);
  return project(a.x, a.y, a.z);
}
function headScreen(){
  const c = project(0, FT + 0.17, -1.44);
  const e = project(0.21, FT + 0.17, -1.44);
  return { x: c.x, y: c.y, r: Math.max(18, Math.abs(e.x - c.x)) };
}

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
const SKINS   = ['#ffd9bd','#f7c9a3','#eebd93'];
const HAIRCOL = ['#4a3226','#2e2320','#6b4a2f','#3a3f52','#7a4a56'];
const HAIRSTY = ['long','bob','twin','pony'];
const PAJAMAS = ['#8fb4dd','#e79fb4','#93cba6','#c3a6dd','#eccd8a'];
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

const SPOT_DEFS = [
  { zone:'body', u:-0.44, v:-0.19 }, { zone:'body', u:-0.44, v:0.19 },
  { zone:'body', u:-0.16, v:-0.24 }, { zone:'body', u:-0.16, v:0.24 },
  { zone:'body', u: 0.06, v: 0.00 },
  { zone:'body', u: 0.30, v:-0.20 }, { zone:'body', u: 0.30, v:0.20 },
  { zone:'leg', side:-1, t:0.40 }, { zone:'leg', side:1, t:0.40 },
  { zone:'leg', side:-1, t:0.74 }, { zone:'leg', side:1, t:0.74 },
  { zone:'leg', side:-1, t:0.97 }, { zone:'leg', side:1, t:0.97 },
];
const LINE_DEFS = [
  { u1:-0.40, v1:-0.10, u2:0.10, v2:-0.15 },
  { u1:-0.40, v1: 0.10, u2:0.10, v2: 0.15 },
  { u1:-0.14, v1:-0.26, u2:0.30, v2:-0.04 },
  { u1:-0.14, v1: 0.26, u2:0.30, v2: 0.04 },
];

let run = null;
let person = null;
let particles = [];
let floaters = [];
let stroking = false, strokePt = null, lastRubSnd = 0, lastHumSnd = 0;

function makePerson(idx){
  return {
    idx,
    name: pick(NAMES),
    skin: pick(SKINS),
    hair: pick(HAIRCOL),
    hairStyle: pick(HAIRSTY),
    pajama: pick(PAJAMAS),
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
  buildGirl(person);
  showBanner('1人目　' + person.name + 'ちゃん');
  setState(STATE.PLAY);
}
function nextPerson(){
  run.persons++;
  person = makePerson(person.idx + 1);
  buildGirl(person);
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

/* 押した跡：押した場所がほんのり赤くなる */
function addMark(p, def, u, v){
  if (def && def.zone === 'leg') p.marks.push({ zone:'leg', side:def.side, t:def.t, age:0 });
  else if (def) p.marks.push({ zone:'body', u:def.u, v:def.v, age:0 });
  else p.marks.push({ zone:'body', u:u, v:v, age:0 });
  if (p.marks.length > 14) p.marks.shift();
}
function markPos(m, p){
  const a = m.zone === 'leg' ? legAnchor(m.side, m.t) : bodyAnchor(m.u, m.v, p);
  return project(a.x, a.y, a.z);
}

/* 押した時の体の反応（沈み＋身じろぎ）をしかける */
function triggerReact(p, def, perfect, power){
  let dent = null;
  if (def && def.zone === 'body'){
    const a = bodyAnchor(def.u, def.v, p);
    dent = { lx: a.x / TORSO.rx, lz: (a.z - TORSO.z) / TORSO.rz, depth: perfect ? 0.11 : 0.065 };
  }
  p.react = { t: 0, dur: perfect ? 0.6 : 0.5, dent, power: power };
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
  const midDef = { zone:'body', u: (p.line.def.u1 + p.line.def.u2) / 2, v: (p.line.def.v1 + p.line.def.v2) / 2 };
  triggerReact(p, midDef, false, 0.8);
  p.react.dur = 0.7; p.react.dent.depth = 0.07;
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
function centerScreen(p){
  const a = bodyAnchor(0, 0, p);
  return project(a.x, a.y, a.z);
}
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
function lineEnds(p){
  const a3 = bodyAnchor(p.line.def.u1, p.line.def.v1, p);
  const b3 = bodyAnchor(p.line.def.u2, p.line.def.v2, p);
  return { a: project(a3.x, a3.y, a3.z), b: project(b3.x, b3.y, b3.z) };
}
cv.addEventListener('pointerdown', e => {
  ensureAudio();
  if (state !== STATE.PLAY || !person || person.mode !== 'play') return;
  const pt = canvasPoint(e);
  const p = person;
  for (let i = p.spots.length - 1; i >= 0; i--){
    const s = p.spots[i];
    const sp = spotPos(s.def, p);
    const rr2 = s.def.zone === 'leg' && s.def.t > 0.9 ? 26 : 24;
    if (Math.hypot(pt.x - sp.x, pt.y - sp.y) < rr2 + 14){
      pressSpot(p, s, sp.x, sp.y);
      return;
    }
  }
  if (p.line){
    const { a, b } = lineEnds(p);
    if (distToSeg(pt.x, pt.y, a.x, a.y, b.x, b.y).dist < 32){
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
  const { a, b } = lineEnds(p);
  const r = distToSeg(pt.x, pt.y, a.x, a.y, b.x, b.y);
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
      addMark(p, null, ln.def.u1 + (ln.def.u2 - ln.def.u1) * r.t, ln.def.v1 + (ln.def.v2 - ln.def.v1) * r.t);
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
   2Dオーバーレイ描画（ツボ・コリ線・跡・演出・HUD）
   ============================================================ */
function rr(x, y, w, h, r){
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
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
    /* 指の跡（小さな楕円が一瞬残る） */
    if (m.age < 0.7){
      ctx.save();
      ctx.globalAlpha = 0.16 * (1 - m.age / 0.7);
      ctx.fillStyle = '#7a2e22';
      ctx.beginPath(); ctx.ellipse(pos.x, pos.y, 6.5, 8.5, 0.25, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  });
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
  const { a, b } = lineEnds(p);
  const n = ln.bins.length;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(178,132,255,0.45)'; ctx.lineWidth = 7;
  ctx.setLineDash([9, 7]);
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = '#c9a7ff'; ctx.lineWidth = 5;
  for (let i = 0; i < n; i++){
    if (!ln.bins[i]) continue;
    const t0 = i / n, t1 = (i + 1) / n;
    ctx.beginPath();
    ctx.moveTo(a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0);
    ctx.lineTo(a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1);
    ctx.stroke();
  }
  ctx.fillStyle = '#e6d3ff';
  ctx.beginPath(); ctx.arc(a.x, a.y, 4, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(b.x, b.y, 4, 0, Math.PI * 2); ctx.fill();
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - 16;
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

/* 3D側の毎フレーム更新（呼吸・沈み・身じろぎ・微動作・顔・カメラ） */
function updateThree(dt){
  if (!girl || !person || !camBase) return;
  const p = person;
  const s = Math.sin(p.breath), d = p.breathDepth || 1;

  /* 押した反応のエンベロープ */
  let rEnv = 0, rPow = 0;
  if (p.react){
    rEnv = Math.sin(Math.PI * Math.min(1, p.react.t / p.react.dur));
    rPow = p.react.power;
  }
  /* 微動作のエンベロープ */
  let mEnv = 0, mType = null, mT = 0, mDur = 1;
  if (p.micro){ mType = p.micro.type; mT = p.micro.t; mDur = p.micro.dur; mEnv = Math.sin(Math.PI * Math.min(1, mT / mDur)); }

  /* 胴体：呼吸＋押し沈み（頂点変形）＋つぶれ */
  const squash = 1 - 0.05 * rEnv * rPow;
  girl.torso.scale.set(TORSO.rx, TORSO.ry * (1 + 0.05 * d * s) * squash, TORSO.rz);
  girl.torso.position.y = TORSO.y + 0.006 * d * s;
  const geo = girl.torso.geometry;
  if (!geo.userData.base) geo.userData.base = Float32Array.from(geo.attributes.position.array);
  if (p.react || girl.dentActive){
    const base = geo.userData.base;
    const pos = geo.attributes.position;
    const dent = p.react ? p.react.dent : null;
    const depth = dent ? dent.depth * rEnv : 0;
    for (let i = 0; i < pos.count; i++){
      let bx = base[i * 3], by = base[i * 3 + 1], bz = base[i * 3 + 2];
      if (dent && depth > 0.0005 && by > -0.2){
        const dx = bx - dent.lx, dz = bz - dent.lz;
        const dd = depth * Math.exp(-(dx * dx + dz * dz) / 0.16);
        by -= dd;
        bx += (dent.lx - bx) * dd * 0.55;   /* 周りの肉が少し寄る */
        bz += (dent.lz - bz) * dd * 0.55;
      }
      pos.setXYZ(i, bx, by, bz);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    girl.dentActive = !!p.react;
  }

  /* 体全体の身じろぎ／寝返りの予兆 */
  let rotZ = 0.016 * rEnv * rPow * Math.sin((p.react ? p.react.t : 0) * 9);
  let posX = 0.012 * rEnv * rPow;
  if (mType === 'stir'){ rotZ += 0.030 * mEnv; posX += 0.020 * mEnv; }
  girl.group.rotation.z = rotZ;
  girl.group.position.x = posX;

  /* 頭：呼吸の上下＋肩の微動作＋起きた時の持ち上がり */
  let headY = girl.headBaseY + 0.004 * d * s;
  if (mType === 'shoulder') headY += 0.008 * mEnv;
  girl.headGroup.position.y = headY;
  girl.headGroup.rotation.y = 0.30 + (mType === 'stir' ? 0.07 * mEnv : 0);
  const targetLift = p.face === 'wake' ? -0.38 : 0;
  girl.headGroup.rotation.x += (targetLift - girl.headGroup.rotation.x) * Math.min(1, dt * 6);
  girl.eyeClosed.visible = p.face !== 'wake';
  girl.mouth.visible = p.face !== 'wake';
  girl.eyeOpen.visible = p.face === 'wake';
  girl.blush.material.opacity = p.face === 'happy' ? 0.55 : 0.34 + 0.22 * rEnv * rPow;

  /* 髪：呼吸で揺れる＋微動作 */
  girl.hairParts.forEach((h, i) => {
    h.rotation.z = 0.02 * (0.7 + 0.3 * d) * Math.sin(p.breath * 0.6 + i * 1.3);
    h.rotation.x = mType === 'hair' ? 0.05 * mEnv * Math.sin(mT * 3 + i) : 0;
  });
  /* 指先・足先の微動作 */
  girl.hands.forEach((h, i) => {
    h.position.y = h.userData.y + (mType === 'finger' ? 0.006 * mEnv * Math.sin(mT * 14 + i * 2) : 0);
  });
  girl.feet.forEach((f, i) => {
    f.rotation.x = f.userData.rx + (mType === 'toe' ? 0.16 * mEnv * Math.sin(mT * 11 + i * 1.7) : 0);
  });

  /* カメラ：反応に合わせてそっと寄る */
  p.camPush = Math.max(0, p.camPush - dt * 1.3);
  const pushEnv = p.camPush * p.camPush * (3 - 2 * p.camPush);
  camera.position.copy(camBase).lerp(camLook, 0.055 * pushEnv);
  camera.lookAt(camLook);
}

function draw(){
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  if (shakeT > 0){
    ctx.translate(rand(-shakeAmp, shakeAmp), rand(-shakeAmp, shakeAmp));
  }
  if (person){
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
  if (renderer) renderer.render(scene, camera);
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
  updateThree(Math.min(ft, 100) / 1000);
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
initThree();
resize();
person = makePerson(0);
buildGirl(person);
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
  spotPos, lineEnds,
};
