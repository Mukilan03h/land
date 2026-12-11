// Realistic interactive 3D site map for Aadhithya Elite Farm House.
// Two renderers share one scene: a fast raster view while you move, and a progressive
// GPU path tracer (three-gpu-pathtracer) that refines the frame to render quality
// whenever the camera comes to rest.
// Image-based lighting from a real HDRI sky, CC0 scanned PBR textures (Poly Haven),
// photo-scanned trees baked into billboard impostors, architectural houses with
// framed glazing, and screen-space ambient occlusion.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { WebGLPathTracer } from 'three-gpu-pathtracer';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PLOTS, SITE, PX_TO_M, CENTER, PRICE_PER_SQFT } from './plots.js';

export const STYLES = {
  modern: 'Contemporary 2-storey',
  farmhouse: 'Classic farmhouse',
  courtyard: 'Courtyard pool villa',
};
const STYLE_KEYS = Object.keys(STYLES);
const A = 'assets/3d/';
const PLOT_Y = 0.1; // top of plot soil

/* ================================================================ helpers */
const toXZ = ([px, py]) => [(px - CENTER[0]) * PX_TO_M, (py - CENTER[1]) * PX_TO_M];
const rand = mulberry32(11);
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ease = {
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
};
function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}
function centroid(pts) {
  let x = 0, z = 0; pts.forEach((p) => { x += p[0]; z += p[1]; });
  return [x / pts.length, z / pts.length];
}
function offsetPolygon(pts, d) { // inward by d (negative = outward)
  const n = pts.length, s = signedArea(pts) > 0 ? 1 : -1;
  const L = pts.map((a, i) => {
    const b = pts[(i + 1) % n]; let dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz); dx /= len; dz /= len;
    return { p: [a[0] - dz * s * d, a[1] + dx * s * d], r: [dx, dz] };
  });
  return L.map((l, i) => {
    const P = L[(i - 1 + n) % n], cr = P.r[0] * l.r[1] - P.r[1] * l.r[0];
    if (Math.abs(cr) < 1e-6) return l.p;
    const t = ((l.p[0] - P.p[0]) * l.r[1] - (l.p[1] - P.p[1]) * l.r[0]) / cr;
    return [P.p[0] + P.r[0] * t, P.p[1] + P.r[1] * t];
  });
}
function pointInPolygon([x, z], pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function distToPolyline([x, z], pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}
// flat extruded slab, UVs in metres (shape coordinates)
function slab(ptsXZ, depth, mat) {
  const shape = new THREE.Shape(ptsXZ.map((p) => new THREE.Vector2(p[0], -p[1])));
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 6 });
  geo.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(geo, mat);
  m.receiveShadow = true;
  return m;
}
// box-projected UVs in metres for any geometry built from boxes
function boxUV(geo, scale = 1) {
  const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i)), nz = Math.abs(nor.getZ(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (ny >= nx && ny >= nz) uv.setXY(i, x / scale, z / scale);
    else if (nx >= nz) uv.setXY(i, z / scale, y / scale);
    else uv.setXY(i, x / scale, y / scale);
  }
  uv.needsUpdate = true;
  return geo;
}

/* ================================================================ textures */
const texLoader = new THREE.TextureLoader();
const texCache = new Map();
const texClones = new WeakMap();
function tex(name, { srgb = false, repeat = 1, rot = 0 } = {}) {
  const key = `${name}|${repeat}|${rot}`;
  if (texCache.has(key)) return texCache.get(key);
  let base = texCache.get(name);
  if (!base) {
    const clones = [];
    base = texLoader.load(A + 'tex/' + name, () => { for (const c of clones) c.needsUpdate = true; });
    texClones.set(base, clones);
    texCache.set(name, base);
  }
  const t = base.clone();
  if (!base.image) { t.version = 0; texClones.get(base).push(t); } // clone() flags an upload; wait for the image
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.rotation = rot;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (base.image) t.needsUpdate = true;
  texCache.set(key, t);
  return t;
}
function pbr(name, { repeat = 1, color = '#ffffff', roughness = 0.9, normal = 1, rot = 0, extra = {} } = {}) {
  return new THREE.MeshStandardMaterial({
    map: tex(`${name}_col.jpg`, { srgb: true, repeat, rot }),
    normalMap: tex(`${name}_nor.jpg`, { repeat, rot }),
    normalScale: new THREE.Vector2(normal, normal),
    color, roughness, metalness: 0, ...extra,
  });
}
// break up visible tiling over large areas with a second, larger-scale sample
function antiTile(mat, macro = 0.071, strength = 0.55) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
      vec4 sampledDiffuseColor = texture2D( map, vMapUv );
      vec3 macroC = texture2D( map, vMapUv * ${macro} + vec2(0.31, 0.67) ).rgb;
      vec3 macroD = texture2D( map, vMapUv * ${(macro * 0.37).toFixed(4)} + vec2(0.13, 0.41) ).rgb;
      vec3 avgC = textureLod( map, vec2(0.5), 12.0 ).rgb;
      vec3 ratio = ( macroC + macroD ) * 0.5 / max( avgC, vec3(0.02) );
      sampledDiffuseColor.rgb *= mix( vec3(1.0), clamp( ratio, 0.55, 1.6 ), ${strength} );
      diffuseColor *= sampledDiffuseColor;`);
  };
  mat.customProgramCacheKey = () => 'antitile' + macro + strength;
  return mat;
}

/* ================================================================ billboard trees */
// Camera-facing impostors baked from Poly Haven scanned trees (CC0).
function billboardify(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `
      vec4 mvPosition = vec4( 0.0, 0.0, 0.0, 1.0 );
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
        float bbScale = length( instanceMatrix[1].xyz );
      #else
        float bbScale = length( modelMatrix[1].xyz );
      #endif
      mvPosition = modelViewMatrix * mvPosition;
      mvPosition.xy += transformed.xy * bbScale;
      gl_Position = projectionMatrix * mvPosition;`);
  };
  mat.customProgramCacheKey = () => 'billboard';
  return mat;
}
let TREE_META = null;
const treeVariants = {}; // name -> { geo:{low,high}, mat:{low,high}, depth:{low,high}, h }
function makeTreeVariant(name) {
  if (treeVariants[name]) return treeVariants[name];
  const v = { geo: {}, mat: {}, depth: {} };
  for (const [k, e] of [['low', 'e12'], ['high', 'e55']]) {
    const m = TREE_META[`${name}_${e}`];
    const g = new THREE.PlaneGeometry(m.w, m.h);
    g.translate((0.5 - m.pivotU) * m.w, (0.5 - m.pivotV) * m.h, 0);
    const map = texLoader.load(`${A}trees/${name}_${e}.webp`);
    map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
    v.geo[k] = g;
    v.mat[k] = billboardify(new THREE.MeshBasicMaterial({ map, alphaTest: 0.45, side: THREE.DoubleSide, color: '#ffffff' }));
    v.depth[k] = billboardify(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: 0.45 }));
    v.h = m.realH * (m.h / m.realH); // image height ~ tree height
    v.realH = m.realH;
  }
  treeVariants[name] = v;
  return v;
}
const billboardMeshes = [];
function treeForest(scene, items) { // items: [{x,y,z,h,variant,tint}]
  const groups = {};
  items.forEach((t) => (groups[t.variant] ||= []).push(t));
  for (const [name, list] of Object.entries(groups)) {
    const v = makeTreeVariant(name);
    for (const k of ['low', 'high']) {
      const im = new THREE.InstancedMesh(v.geo[k], v.mat[k], list.length);
      im.customDepthMaterial = v.depth[k];
      const o = new THREE.Object3D();
      list.forEach((t, i) => {
        o.position.set(t.x, t.y ?? 0, t.z);
        o.scale.setScalar(t.h / v.realH);
        o.updateMatrix();
        im.setMatrixAt(i, o.matrix);
        im.setColorAt(i, t.tint);
      });
      im.castShadow = true;
      im.frustumCulled = false;
      im.userData.noAO = true;
      im.userData.bb = k;
      im.userData.variant = v;
      scene.add(im);
      billboardMeshes.push(im);
    }
  }
}
const TINTS = ['#ffffff', '#e9f4dc', '#f4f8e6', '#dcebc8', '#fffbe9'].map((c) => new THREE.Color(c));
const tint = () => TINTS[Math.floor(rand() * TINTS.length)].clone().multiplyScalar(0.92 + rand() * 0.14);

/* ================================================================ palms (procedural, leaflet alpha cards) */
function frondTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 512;
  const g = c.getContext('2d');
  g.strokeStyle = '#6d7f3a'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(64, 512); g.lineTo(64, 0); g.stroke();
  for (let y = 500; y > 10; y -= 9) {
    const t = 1 - y / 512, len = 58 * Math.sin(Math.min(1, (1 - t) * 1.25) * Math.PI * 0.55 + 0.25);
    for (const s of [-1, 1]) {
      const hue = 85 + Math.random() * 18, l = 26 + Math.random() * 12;
      g.fillStyle = `hsl(${hue}, ${45 + Math.random() * 15}%, ${l}%)`;
      g.beginPath();
      g.moveTo(64, y);
      g.quadraticCurveTo(64 + s * len * 0.5, y - 10, 64 + s * len, y - 22);
      g.quadraticCurveTo(64 + s * len * 0.5, y - 4, 64, y + 3);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function trunkTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#8a7a63'; g.fillRect(0, 0, 64, 256);
  for (let y = 0; y < 256; y += 6 + Math.random() * 5) {
    g.fillStyle = `rgba(60,48,36,${0.25 + Math.random() * 0.3})`; g.fillRect(0, y, 64, 2);
    g.fillStyle = `rgba(200,190,170,${0.15 + Math.random() * 0.15})`; g.fillRect(0, y + 2, 64, 1);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
function palmGroves(scene, palms) { // palms: [{x,z,h,kind}] kind: 'areca' | 'coconut'
  const fronds = [], trunks = [];
  palms.forEach((p) => {
    const stems = p.kind === 'areca' ? 3 + Math.floor(rand() * 3) : 1;
    for (let s = 0; s < stems; s++) {
      const ox = p.kind === 'areca' ? (rand() - 0.5) * 0.9 : 0, oz = p.kind === 'areca' ? (rand() - 0.5) * 0.9 : 0;
      const h = p.h * (p.kind === 'areca' ? 0.55 + rand() * 0.45 : 0.9 + rand() * 0.2);
      const lean = new THREE.Vector3((rand() - 0.5) * 0.25, 1, (rand() - 0.5) * 0.25).normalize();
      const top = new THREE.Vector3(p.x + ox, 0, p.z + oz).addScaledVector(lean, h);
      trunks.push({ x: p.x + ox, z: p.z + oz, h, lean, r: p.kind === 'areca' ? 0.07 : 0.17 });
      const n = p.kind === 'areca' ? 7 : 13, flen = p.kind === 'areca' ? 2.2 : 4.2;
      for (let k = 0; k < n; k++) fronds.push({ top, yaw: (k / n) * Math.PI * 2 + rand() * 0.5, droop: 0.25 + rand() * 0.6, len: flen * (0.8 + rand() * 0.35) });
    }
  });
  // frond: bent strip
  const fg = new THREE.PlaneGeometry(1, 1, 1, 8);
  const pos = fg.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getY(i) + 0.5; // 0 at base, 1 at tip
    pos.setXYZ(i, pos.getX(i) * 0.9 * Math.sin(Math.PI * Math.min(1, u * 1.1 + 0.1)), 0.35 * u - 0.9 * u * u, u);
  }
  fg.computeVertexNormals();
  const frondMat = new THREE.MeshStandardMaterial({ map: frondTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75 });
  const fm = new THREE.InstancedMesh(fg, frondMat, fronds.length);
  const o = new THREE.Object3D();
  fronds.forEach((f, i) => {
    o.position.copy(f.top); o.rotation.set(0, f.yaw, 0, 'YXZ'); o.rotateX(-f.droop * 0.6);
    o.scale.set(f.len * 0.55, f.len * (0.7 + f.droop * 0.6), f.len); o.updateMatrix();
    fm.setMatrixAt(i, o.matrix);
  });
  fm.castShadow = true; fm.receiveShadow = true; fm.userData.noAO = true;
  const tg = new THREE.CylinderGeometry(0.75, 1, 1, 8, 1, true).translate(0, 0.5, 0);
  const tm = new THREE.InstancedMesh(tg, new THREE.MeshStandardMaterial({ map: trunkTexture(), roughness: 0.95 }), trunks.length);
  const up = new THREE.Vector3(0, 1, 0);
  trunks.forEach((t, i) => {
    o.position.set(t.x, 0, t.z); o.quaternion.setFromUnitVectors(up, t.lean); o.scale.set(t.r, t.h, t.r); o.updateMatrix();
    tm.setMatrixAt(i, o.matrix);
  });
  tm.castShadow = true;
  scene.add(fm, tm);
}

/* ================================================================ the app */
export async function initSiteMap(root, { onEnquire } = {}) {
  const wrap = root.querySelector('.map3d-stage');
  const panel = root.querySelector('.plot-panel');
  const loading = root.querySelector('.map-loading');
  const test = document.createElement('canvas');
  if (!test.getContext('webgl2')) {
    root.classList.add('no-webgl');
    loading.innerHTML = '<p>The 3D view needs a WebGL2 browser. Here is the approved 2D layout instead.</p><img src="assets/img/brochure/page-4.jpg" alt="Site layout">';
    return;
  }
  const isMobile = matchMedia('(max-width: 760px)').matches || navigator.hardwareConcurrency <= 4;
  TREE_META = await fetch(A + 'trees/trees.json').then((r) => r.json());

  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, isMobile ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  wrap.appendChild(renderer.domElement);
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'map-labels';
  wrap.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 5000);
  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.07, maxPolarAngle: Math.PI * 0.495, minDistance: 6, maxDistance: 900, screenSpacePanning: false, zoomToCursor: true });

  /* ---------------- sky & light (real HDRI) */
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rgbe = new HDRLoader();
  const [envDayHdr, skyDay] = await Promise.all([rgbe.loadAsync(A + 'sky/env_day.hdr'), texLoader.loadAsync(A + 'sky/sky_day.jpg')]);
  envDayHdr.mapping = THREE.EquirectangularReflectionMapping;
  const envDay = pmrem.fromEquirectangular(envDayHdr).texture;
  skyDay.mapping = THREE.EquirectangularReflectionMapping; skyDay.colorSpace = THREE.SRGBColorSpace;
  // Turn the sky so its sun sits south-south-east (Hosur, low latitude) and lights the faces the
  // default cameras look at. Raster, path tracer and the shadow-casting sun all share this rotation.
  const SKY_ROT = new THREE.Euler(0, -0.73, 0);
  scene.environmentRotation.copy(SKY_ROT);
  scene.backgroundRotation.copy(SKY_ROT);
  scene.environment = envDay;
  scene.environmentIntensity = 1.0;
  scene.background = skyDay;
  scene.backgroundIntensity = 1.15;
  const fogDay = new THREE.Color('#c3cfdc');
  scene.fog = new THREE.Fog(fogDay.clone(), 260, 1500);
  let envDusk = null, skyDusk = null, envDuskHdr = null;

  // the sun's position in the HDRI (measured offline: 48° up), turned with the sky
  const SUN_DIR = new THREE.Vector3(0.553, 0.743, 0.377).normalize().applyEuler(SKY_ROT);
  const sun = new THREE.DirectionalLight('#fff3df', 3.4);
  sun.castShadow = true;
  const SM = isMobile ? 2048 : 4096;
  sun.shadow.mapSize.set(SM, SM);
  sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.03; sun.shadow.radius = 3;
  scene.add(sun, sun.target);
  const setShadowArea = (cx, cz, half) => {
    sun.target.position.set(cx, 0, cz);
    sun.position.set(cx, 0, cz).addScaledVector(SUN_DIR, 220);
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 20, far: 450 });
    sun.shadow.camera.updateProjectionMatrix();
  };
  const hemi = new THREE.HemisphereLight('#dfeaff', '#6d6a48', 0.15);
  scene.add(hemi);

  /* ---------------- materials */
  const M = {
    grass: antiTile(pbr('grass_aerial', { repeat: 1 / 7, roughness: 1 })),
    farm: antiTile(pbr('farm', { repeat: 1 / 6, roughness: 1 }), 0.09, 0.4),
    soil: antiTile(pbr('soil', { repeat: 1 / 4.5, roughness: 1, normal: 1.2 }), 0.13, 0.45),
    asphalt: antiTile(pbr('asphalt', { repeat: 1 / 5, roughness: 0.9 }), 0.11, 0.35),
    lawn: pbr('lawn', { repeat: 1 / 2.2, roughness: 1 }),
    parkLawn: antiTile(pbr('lawn', { repeat: 1 / 2.5, roughness: 1, color: '#e4efd6' }), 0.1, 0.4),
    plaster: pbr('plaster', { repeat: 1 / 2.5, roughness: 0.9, normal: 0.5 }),
    plasterWarm: pbr('plaster', { repeat: 1 / 2.5, roughness: 0.9, color: '#f4e6cf', normal: 0.5 }),
    plasterGrey: pbr('plaster', { repeat: 1 / 2.5, roughness: 0.9, color: '#8e8c86', normal: 0.5 }),
    wall: pbr('plaster', { repeat: 1 / 3, roughness: 0.95, color: '#ecebe6', normal: 0.9 }),
    wood: pbr('wood', { repeat: 1 / 1.6, roughness: 0.55, rot: Math.PI / 2 }),
    deck: pbr('wood', { repeat: 1 / 1.6, roughness: 0.7, color: '#d8c0a6' }),
    stone: pbr('stone', { repeat: 1 / 1.4, roughness: 0.85 }),
    pavers: pbr('pavers', { repeat: 1 / 1.6, roughness: 0.9 }),
    roof: pbr('roof', { repeat: 1 / 1.8, roughness: 0.7 }),
    kerb: new THREE.MeshStandardMaterial({ color: '#c9c6be', roughness: 0.85 }),
    kerbPaint: new THREE.MeshStandardMaterial({ color: '#2d2d2d', roughness: 0.8 }),
    line: new THREE.MeshStandardMaterial({ color: '#f2f0ea', roughness: 0.7 }),
    lime: new THREE.MeshStandardMaterial({ color: '#efece4', roughness: 1 }),
    frame: new THREE.MeshStandardMaterial({ color: '#2a2b2e', roughness: 0.38, metalness: 0.65 }),
    steel: new THREE.MeshStandardMaterial({ color: '#3a3b3f', roughness: 0.45, metalness: 0.6 }),
    coping: new THREE.MeshStandardMaterial({ color: '#d8d6d0', roughness: 0.8 }),
    fascia: new THREE.MeshStandardMaterial({ color: '#3b3a3a', roughness: 0.6 }),
    glass: new THREE.MeshPhysicalMaterial({ color: '#3d4f58', roughness: 0.02, metalness: 0.0, ior: 1.5, envMapIntensity: 1.4, emissive: '#ffd49a', emissiveIntensity: 0 }),
    rail: new THREE.MeshPhysicalMaterial({ color: '#d8ecf2', roughness: 0.04, transparent: true, opacity: 0.32, envMapIntensity: 1.4 }),
    water: new THREE.MeshPhysicalMaterial({ color: '#3ab0cf', roughness: 0.02, transparent: true, opacity: 0.88, envMapIntensity: 1.4, clearcoat: 1, emissive: '#1a9fd0', emissiveIntensity: 0.08 }),
    poolTile: new THREE.MeshStandardMaterial({ color: '#8fd3e6', roughness: 0.4 }),
    lampHead: new THREE.MeshStandardMaterial({ color: '#f5f1e8', roughness: 0.4, emissive: '#ffcf86', emissiveIntensity: 0 }),
    concretePole: new THREE.MeshStandardMaterial({ color: '#bdb9b0', roughness: 0.9 }),
    gateRed: new THREE.MeshStandardMaterial({ color: '#a6402a', roughness: 0.6 }),
    gateWood: pbr('wood', { repeat: 1 / 1.2, roughness: 0.55, color: '#e0b48a' }),
  };

  /* ---------------- ground & surroundings */
  const boundaryPlots = PLOTS.flatMap((p) => p.pts.map(toXZ));
  const bb = new THREE.Box2().setFromPoints([...boundaryPlots, ...SITE.wall.map(toXZ)].map((p) => new THREE.Vector2(p[0], p[1])));
  const siteCenter = bb.getCenter(new THREE.Vector2());
  const groundGeo = new THREE.CircleGeometry(9000, 96).rotateX(-Math.PI / 2);
  { const gp = groundGeo.attributes.position, gu = groundGeo.attributes.uv; for (let i = 0; i < gp.count; i++) gu.setXY(i, gp.getX(i), -gp.getZ(i)); }
  const ground = new THREE.Mesh(groundGeo, M.grass);
  ground.receiveShadow = true;
  scene.add(ground);
  const wallXZ = SITE.wall.map(toXZ);
  const sitePoly = [...wallXZ];
  // farmland patches around the site
  const fields = [];
  for (let i = 0; i < 70; i++) {
    const ang = rand() * Math.PI * 2, r = 150 + rand() * 650;
    const cx = siteCenter.x + Math.cos(ang) * r * 1.1, cz = siteCenter.y + Math.sin(ang) * r;
    const w = 40 + rand() * 90, d = 30 + rand() * 70, rot = (rand() - 0.5) * 0.5;
    if (Math.abs(cx - toXZ([258, 0])[0]) < 30 && cz > toXZ([0, 1100])[1]) continue; // keep approach road clear
    const pts = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([x, z]) => [cx + x * Math.cos(rot) - z * Math.sin(rot), cz + x * Math.sin(rot) + z * Math.cos(rot)]);
    if (fields.some((f) => Math.hypot(f.cx - cx, f.cz - cz) < (f.r + Math.max(w, d) / 2) * 0.9)) continue;
    fields.push({ cx, cz, r: Math.max(w, d) / 2, pts });
    const m = slab(pts, 0.04, rand() < 0.65 ? M.farm : M.grass);
    m.position.y = 0.0; scene.add(m);
  }
  // country road continuing from the gate
  {
    const [g1, g2] = SITE.gate.map(toXZ);
    const m = slab([[g1[0], toXZ([0, 1188])[1]], [g2[0], toXZ([0, 1188])[1]], [g2[0] + 3, 900], [g1[0] - 3, 900]], 0.05, M.asphalt);
    m.position.y = 0.0; scene.add(m);
  }

  /* ---------------- roads, kerbs and edge lines */
  SITE.roads.forEach((r) => { const m = slab(r.map(toXZ), 0.06, M.asphalt); scene.add(m); });
  {
    const kerbs = [], lines = [];
    SITE.kerbs.forEach((pl) => {
      const P = pl.map(toXZ);
      for (let i = 0; i < P.length - 1; i++) {
        const [ax, az] = P[i], [bx, bz] = P[i + 1];
        const len = Math.hypot(bx - ax, bz - az), rot = Math.atan2(-(bz - az), bx - ax);
        kerbs.push({ x: (ax + bx) / 2, z: (az + bz) / 2, len, rot });
        lines.push({ ax, az, bx, bz, len, rot });
      }
    });
    const kg = new THREE.BoxGeometry(1, 0.18, 0.28).translate(0, 0.09, 0);
    const km = new THREE.InstancedMesh(kg, M.kerb, kerbs.length);
    const o = new THREE.Object3D();
    kerbs.forEach((k, i) => { o.position.set(k.x, 0, k.z); o.rotation.set(0, k.rot, 0); o.scale.set(k.len, 1, 1); o.updateMatrix(); km.setMatrixAt(i, o.matrix); });
    km.castShadow = km.receiveShadow = true; scene.add(km);
    // white edge line 0.5 m inside each kerb, on the road side
    const lg = new THREE.PlaneGeometry(1, 0.12).rotateX(-Math.PI / 2);
    const roadPolys = SITE.roads.map((r) => r.map(toXZ));
    const segs = [];
    lines.forEach((l) => {
      const dx = (l.bx - l.ax) / l.len, dz = (l.bz - l.az) / l.len;
      for (const s of [1, -1]) {
        const nx = -dz * s * 0.55, nz = dx * s * 0.55;
        const mx = (l.ax + l.bx) / 2 + nx, mz = (l.az + l.bz) / 2 + nz;
        if (roadPolys.some((rp) => pointInPolygon([mx, mz], rp))) segs.push({ x: mx, z: mz, len: l.len - 1, rot: l.rot });
      }
    });
    const lm = new THREE.InstancedMesh(lg, M.line, segs.length);
    segs.forEach((k, i) => { o.position.set(k.x, 0.065, k.z); o.rotation.set(0, k.rot, 0); o.scale.set(k.len, 1, 1); o.updateMatrix(); lm.setMatrixAt(i, o.matrix); });
    lm.receiveShadow = true; scene.add(lm);
  }

  /* ---------------- compound wall (12 ft, plastered, with pillars) */
  {
    const H = 3.66, segs = [], pillars = [];
    for (let i = 0; i < wallXZ.length - 1; i++) {
      const [ax, az] = wallXZ[i], [bx, bz] = wallXZ[i + 1];
      const len = Math.hypot(bx - ax, bz - az), rot = Math.atan2(-(bz - az), bx - ax);
      segs.push({ x: (ax + bx) / 2, z: (az + bz) / 2, len, rot });
      const n = Math.max(1, Math.round(len / 3.2));
      for (let k = 0; k <= n; k++) pillars.push({ x: ax + ((bx - ax) * k) / n, z: az + ((bz - az) * k) / n, rot });
    }
    const wg = boxUV(new THREE.BoxGeometry(1, H, 0.23).translate(0, H / 2, 0), 1);
    const o = new THREE.Object3D();
    const wm = new THREE.InstancedMesh(wg, M.wall, segs.length);
    segs.forEach((s, i) => { o.position.set(s.x, 0, s.z); o.rotation.set(0, s.rot, 0); o.scale.set(s.len, 1, 1); o.updateMatrix(); wm.setMatrixAt(i, o.matrix); });
    const pg = boxUV(new THREE.BoxGeometry(0.42, H + 0.12, 0.42).translate(0, (H + 0.12) / 2, 0), 1);
    const pm = new THREE.InstancedMesh(pg, M.wall, pillars.length);
    pillars.forEach((s, i) => { o.position.set(s.x, 0, s.z); o.rotation.set(0, s.rot, 0); o.scale.set(1, 1, 1); o.updateMatrix(); pm.setMatrixAt(i, o.matrix); });
    wm.castShadow = wm.receiveShadow = pm.castShadow = pm.receiveShadow = true;
    // the boundary wall carries barbed-wire posts, as in the site photos
    scene.add(wm, pm);
  }

  /* ---------------- park */
  const parkXZ = SITE.park.map(toXZ);
  { const m = slab(parkXZ, 0.08, M.parkLawn); scene.add(m);
    // walking path loop
    const ring = offsetPolygon(parkXZ, 4), inner = offsetPolygon(parkXZ, 5.6);
    const shape = new THREE.Shape(ring.map((p) => new THREE.Vector2(p[0], -p[1])));
    shape.holes.push(new THREE.Path(inner.map((p) => new THREE.Vector2(p[0], -p[1]))));
    const g = new THREE.ExtrudeGeometry(shape, { depth: 0.1, bevelEnabled: false }); g.rotateX(-Math.PI / 2);
    const path = new THREE.Mesh(g, M.pavers); path.receiveShadow = true; scene.add(path);
  }

  /* ---------------- plots: red laterite soil + lime boundary marking */
  const plotMeshes = [];
  const plots = PLOTS.map((p) => {
    const xz = p.pts.map(toXZ);
    const mesh = slab(xz, PLOT_Y, M.soil);
    mesh.userData.plotId = p.id;
    scene.add(mesh); plotMeshes.push(mesh);
    // lime-powder boundary marking
    const lime = [];
    xz.forEach((a, i) => {
      const b = xz[(i + 1) % xz.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.14).rotateX(-Math.PI / 2), M.lime);
      m.position.set((a[0] + b[0]) / 2, PLOT_Y + 0.012, (a[1] + b[1]) / 2);
      m.rotation.y = Math.atan2(-(b[1] - a[1]), b[0] - a[0]);
      scene.add(m); lime.push(m);
    });
    // highlight overlay (hover / selection)
    const hl = new THREE.Mesh(
      new THREE.ShapeGeometry(new THREE.Shape(offsetPolygon(xz, 0.25).map((q) => new THREE.Vector2(q[0], -q[1])))).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffd77a', transparent: true, opacity: 0, depthWrite: false }),
    );
    hl.position.y = PLOT_Y + 0.02; hl.userData.noAO = true; hl.renderOrder = 2;
    scene.add(hl);

    const a = xz[0], b = xz[1];
    const frontLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u = new THREE.Vector2(b[0] - a[0], b[1] - a[1]).normalize();
    const c = centroid(xz);
    const mid = new THREE.Vector2((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    const n = new THREE.Vector2(-u.y, u.x);
    if (n.dot(new THREE.Vector2(c[0] - mid.x, c[1] - mid.y)) < 0) n.negate();
    const back = xz.slice(2);
    const depth = Math.min(...back.map((q) => (q[0] - mid.x) * n.x + (q[1] - mid.y) * n.y));
    const us = back.map((q) => (q[0] - mid.x) * u.x + (q[1] - mid.y) * u.y);
    const width = Math.min(frontLen, Math.max(...us) - Math.min(...us));

    const el = document.createElement('button');
    el.type = 'button'; el.className = 'pin';
    el.innerHTML = `<span class="pin-no">${String(p.id).padStart(2, '0')}</span><span class="pin-area">${Math.round(p.area).toLocaleString('en-IN')} sq.ft</span>`;
    el.setAttribute('aria-label', `Plot ${p.id}, ${Math.round(p.area)} square feet`);
    const label = new CSS2DObject(el);
    label.position.set(c[0], 1.2, c[1]);
    scene.add(label);
    const plot = { ...p, xz, mesh, hl, label, el, center: new THREE.Vector3(c[0], PLOT_Y, c[1]), frame: { mid, u, n, width, depth }, house: null, style: null, labelY: 1.2, hlTarget: 0 };
    el.addEventListener('click', (e) => { e.stopPropagation(); select(plot.id); });
    el.addEventListener('pointerenter', () => setHover(plot));
    el.addEventListener('pointerleave', () => setHover(null));
    return plot;
  });
  const byId = (id) => plots.find((p) => p.id === id);

  /* ---------------- vegetation */
  {
    const trees = [], palms = [];
    const roadPolys = SITE.roads.map((r) => r.map(toXZ));
    const onRoad = (x, z, pad = 1.5) => roadPolys.some((rp) => pointInPolygon([x, z], rp)) || SITE.kerbs.some((k) => distToPolyline([x, z], k.map(toXZ)) < pad);
    const onPlot = (x, z) => plots.some((p) => pointInPolygon([x, z], p.xz));
    // tree belt inside the compound wall (the brochure's "1000 trees")
    const belt = offsetPolygon(sitePoly, 2.6);
    for (let i = 0; i < belt.length; i++) {
      const a = belt[i], b = belt[(i + 1) % belt.length];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = 0; s < L; s += 4.2 + rand() * 2) {
        const x = a[0] + ((b[0] - a[0]) * s) / L, z = a[1] + ((b[1] - a[1]) * s) / L;
        if (onRoad(x, z, 2.5) || onPlot(x, z)) continue;
        if (rand() < 0.35) palms.push({ x, z, h: 8 + rand() * 4, kind: 'coconut' });
        else trees.push({ x, z, h: 7 + rand() * 5, variant: rand() < 0.6 ? 'jacaranda_0' : 'jacaranda_120', tint: tint() });
      }
    }
    // park grove
    const parkIn = offsetPolygon(parkXZ, 7);
    for (let i = 0; i < 60; i++) {
      const x = siteCenter.x + (rand() - 0.5) * 200, z = siteCenter.y + rand() * 160;
      if (!pointInPolygon([x, z], parkIn)) continue;
      trees.push({ x, z, y: 0.08, h: 6 + rand() * 5, variant: rand() < 0.5 ? 'jacaranda_0' : 'island_140', tint: tint() });
    }
    // areca palms + shrubs lining the internal roads, as in the site photos
    SITE.kerbs.slice(0, 5).forEach((pl) => {
      const P = pl.map(toXZ);
      for (let i = 0; i < P.length - 1; i++) {
        const [ax, az] = P[i], [bx, bz] = P[i + 1];
        const L = Math.hypot(bx - ax, bz - az), dx = (bx - ax) / L, dz = (bz - az) / L;
        for (let s = 3; s < L - 2; s += 7 + rand() * 2) {
          for (const side of [1, -1]) {
            const x = ax + dx * s - dz * side * 1.0, z = az + dz * s + dx * side * 1.0;
            if (roadPolys.some((rp) => pointInPolygon([x, z], rp))) continue;
            if (!pointInPolygon([x, z], sitePoly)) continue;
            palms.push({ x, z, h: 4 + rand() * 2.5, kind: 'areca' });
            const sx = x + dx * 3.2, sz = z + dz * 3.2;
            trees.push({ x: sx, z: sz, h: 1.2 + rand() * 0.6, variant: rand() < 0.5 ? 'island_0' : 'island_140', tint: tint().multiplyScalar(1.05) });
          }
        }
      }
    });
    // countryside: tree lines along field edges and scattered groves
    fields.forEach((f) => {
      if (rand() < 0.5) return;
      const [a, b] = [f.pts[0], f.pts[1]];
      for (let s = 0; s <= 1; s += 0.12 + rand() * 0.1) {
        const x = a[0] + (b[0] - a[0]) * s, z = a[1] + (b[1] - a[1]) * s;
        if (rand() < 0.3) palms.push({ x, z, h: 9 + rand() * 5, kind: 'coconut' });
        else trees.push({ x, z, h: 8 + rand() * 7, variant: ['jacaranda_0', 'jacaranda_120', 'island_0'][Math.floor(rand() * 3)], tint: tint() });
      }
    });
    const siteOut = offsetPolygon(sitePoly, -4);
    for (let i = 0; i < 2200 && trees.length < 1400; i++) {
      const ang = rand() * Math.PI * 2, r = 70 + Math.pow(rand(), 0.8) * 900;
      const x = siteCenter.x + Math.cos(ang) * r, z = siteCenter.y + Math.sin(ang) * r * 1.1;
      if (pointInPolygon([x, z], siteOut)) continue;
      if (fields.some((f) => pointInPolygon([x, z], f.pts))) continue;
      if (Math.abs(x - toXZ([258, 0])[0]) < 9 && z > toXZ([0, 1080])[1]) continue;
      const cluster = 1 + Math.floor(rand() * 4);
      for (let c = 0; c < cluster; c++) trees.push({ x: x + (rand() - 0.5) * 12, z: z + (rand() - 0.5) * 12, h: 7 + rand() * 8, variant: ['jacaranda_0', 'jacaranda_120', 'island_0', 'island_140'][Math.floor(rand() * 4)], tint: tint() });
    }
    treeForest(scene, trees);
    palmGroves(scene, palms);
  }

  /* ---------------- electric poles & street lights (as seen in the site photos) */
  {
    const poles = [], lamps = [];
    let nVertical = 0;
    for (let y = 400; y < 1060; y += 110) poles.push(toXZ([268, y]));
    nVertical = poles.length;
    for (let x = 150; x < 520; x += 110) poles.push(toXZ([x, 357 - 0.054 * (x - 120) - 39]));
    const pg = new THREE.CylinderGeometry(0.1, 0.16, 9, 6).translate(0, 4.5, 0);
    const cg = new THREE.BoxGeometry(1.4, 0.1, 0.1).translate(0, 8.4, 0);
    const pm = new THREE.InstancedMesh(pg, M.concretePole, poles.length), cm = new THREE.InstancedMesh(cg, M.steel, poles.length);
    const o = new THREE.Object3D();
    poles.forEach(([x, z], i) => { o.position.set(x, 0, z); o.updateMatrix(); pm.setMatrixAt(i, o.matrix); cm.setMatrixAt(i, o.matrix); });
    pm.castShadow = cm.castShadow = true;
    scene.add(pm, cm);
    // sagging overhead wires
    const wireMat = new THREE.LineBasicMaterial({ color: '#2a2a2a', transparent: true, opacity: 0.7 });
    const runs = [poles.slice(0, nVertical), poles.slice(nVertical)];
    runs.forEach((run) => {
      for (const off of [-0.6, 0, 0.6]) {
        const pts = [];
        for (let i = 0; i < run.length - 1; i++) {
          const [ax, az] = run[i], [bx, bz] = run[i + 1];
          for (let t = 0; t <= 1; t += 0.1) pts.push(new THREE.Vector3(ax + (bx - ax) * t + off * 0.5, 8.4 - Math.sin(Math.PI * t) * 0.7, az + (bz - az) * t));
        }
        scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), wireMat));
      }
    });
    for (let y = 380; y < 1070; y += 55) lamps.push({ p: toXZ([225.5, y]), rot: 0 });
    for (let x = 140; x < 520; x += 60) lamps.push({ p: toXZ([x, 357 - 0.054 * (x - 120) - 1.5]), rot: Math.PI / 2 });
    const lg = new THREE.CylinderGeometry(0.06, 0.09, 6, 8).translate(0, 3, 0);
    const ag = new THREE.BoxGeometry(1.3, 0.08, 0.08).translate(0.62, 6, 0);
    const hg = new THREE.BoxGeometry(0.55, 0.12, 0.25).translate(1.2, 5.95, 0);
    const lm = new THREE.InstancedMesh(lg, M.steel, lamps.length), am = new THREE.InstancedMesh(ag, M.steel, lamps.length), hm = new THREE.InstancedMesh(hg, M.lampHead, lamps.length);
    lamps.forEach((l, i) => { o.position.set(l.p[0], 0, l.p[1]); o.rotation.set(0, l.rot, 0); o.updateMatrix(); lm.setMatrixAt(i, o.matrix); am.setMatrixAt(i, o.matrix); hm.setMatrixAt(i, o.matrix); });
    lm.castShadow = am.castShadow = true;
    scene.add(lm, am, hm);
  }

  /* ---------------- entrance gate (modelled on the site video) */
  {
    const [g1, g2] = SITE.gate.map(toXZ);
    const gw = Math.abs(g2[0] - g1[0]), gx = (g1[0] + g2[0]) / 2, gz = g1[1];
    const G = new THREE.Group(); G.position.set(gx, 0, gz);
    const b = (w, h, d, mat, x, y, z, s = 1) => { const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), s), mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; G.add(m); return m; };
    b(1.6, 7.2, 1.6, M.plaster, -gw / 2 - 0.8, 0, 0);
    b(1.6, 7.2, 1.6, M.plaster, gw / 2 + 0.8, 0, 0);
    b(gw + 3.2, 1.6, 1.7, M.plaster, 0, 7.2, 0);
    // red slatted panel with the project name
    b(gw * 0.42, 3.2, 0.3, M.gateRed, -gw * 0.22, 4.0, 0.9);
    for (let i = 0; i < 14; i++) b(0.12, 3.2, 0.12, M.gateRed, -gw * 0.42 + i * (gw * 0.4 / 13), 4.0, 1.1);
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 128;
    const ctx = cv.getContext('2d'); const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace;
    const draw = () => { ctx.clearRect(0, 0, 1024, 128); ctx.fillStyle = '#e8c27a'; ctx.font = '700 70px Manrope, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('AADHITHYA ELITE FARM HOUSE', 512, 66); tx.needsUpdate = true; };
    draw(); document.fonts?.ready.then(draw);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(gw * 0.42, gw * 0.42 / 8), new THREE.MeshStandardMaterial({ map: tx, transparent: true, roughness: 0.4, metalness: 0.5 }));
    sign.position.set(-gw * 0.22, 6.2, 1.18); G.add(sign);
    // sliding gates: steel frame with timber infill
    for (const s of [-1, 1]) {
      b(gw / 2 - 0.3, 2.1, 0.12, M.gateWood, s * gw / 4, 0.1, 0.2);
      b(gw / 2 - 0.3, 0.12, 0.16, M.steel, s * gw / 4, 2.2, 0.2);
      b(gw / 2 - 0.3, 0.12, 0.16, M.steel, s * gw / 4, 0.05, 0.2);
    }
    // security cabin
    b(3.4, 3.0, 3.0, M.plaster, -gw / 2 - 3.6, 0, -2.2);
    b(3.9, 0.22, 3.5, M.coping, -gw / 2 - 3.6, 3.0, -2.2);
    b(1.1, 1.1, 0.06, M.glass, -gw / 2 - 3.6, 1.2, -0.68);
    b(0.9, 2.1, 0.06, M.frame, -gw / 2 - 2.0, 0, -0.68);
    scene.add(G);
  }

  /* ================================================================ house kit */
  // All parts are built in a local frame: x across the frontage, z into the plot (road at z = 0), y up.
  function kit(L, parts) {
    const box = (w, h, d, mat, x, y, z, uv = 1) => {
      const g = boxUV(new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), uv);
      const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true;
      L.add(m); parts.push(m); return m;
    };
    // framed window / glazed door facing -z (rotated by ry about its centre)
    const glazing = (w, h, x, y, z, ry = 0, { mull = 1.3, sill = false, transom = 0 } = {}) => {
      const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; L.add(g); parts.push(g);
      const add = (bw, bh, bd, mat, bx, by, bz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd).translate(0, bh / 2, 0), mat); m.position.set(bx, by, bz); m.castShadow = true; m.receiveShadow = true; g.add(m); };
      const f = 0.07;
      add(w, h, 0.03, M.glass, 0, 0, 0.04);
      add(w + f * 2, f, 0.14, M.frame, 0, -f, 0); add(w + f * 2, f, 0.14, M.frame, 0, h, 0);
      add(f, h, 0.14, M.frame, -w / 2 - f / 2, 0, 0); add(f, h, 0.14, M.frame, w / 2 + f / 2, 0, 0);
      const n = Math.max(0, Math.round(w / mull) - 1);
      for (let i = 1; i <= n; i++) add(0.05, h, 0.1, M.frame, -w / 2 + (w * i) / (n + 1), 0, 0.01);
      if (transom) add(w, 0.05, 0.1, M.frame, 0, h - transom, 0.01);
      if (sill) add(w + 0.3, 0.06, 0.28, M.coping, 0, -0.1, -0.08);
      return g;
    };
    const railing = (len, x, y, z, ry = 0) => {
      const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; L.add(g); parts.push(g);
      const p = new THREE.Mesh(new THREE.BoxGeometry(len, 1.0, 0.025).translate(0, 0.5, 0), M.rail); p.userData.noAO = true; g.add(p);
      const t = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.07).translate(0, 1.0, 0), M.steel); t.castShadow = true; g.add(t);
    };
    const parapet = (w, d, x, y, z, h = 0.9, mat = M.plaster) => {
      box(w, h, 0.2, mat, x, y, z - d / 2 + 0.1); box(w, h, 0.2, mat, x, y, z + d / 2 - 0.1);
      box(0.2, h, d - 0.4, mat, x - w / 2 + 0.1, y, z); box(0.2, h, d - 0.4, mat, x + w / 2 - 0.1, y, z);
      box(w + 0.06, 0.06, 0.3, M.coping, x, y + h, z - d / 2 + 0.1); box(w + 0.06, 0.06, 0.3, M.coping, x, y + h, z + d / 2 - 0.1);
    };
    const pool = (pw, pd, x, z) => {
      box(pw + 2.4, 0.12, pd + 2.4, M.pavers, x, 0, z);
      box(pw, 0.13, pd, M.poolTile, x, 0, z);
      const w = box(pw - 0.1, 0.14, pd - 0.1, M.water, x, 0, z); w.castShadow = false; w.userData.noAO = true;
      box(pw + 0.3, 0.06, 0.25, M.coping, x, 0.12, z - pd / 2 - 0.08); box(pw + 0.3, 0.06, 0.25, M.coping, x, 0.12, z + pd / 2 + 0.08);
      box(0.25, 0.06, pd, M.coping, x - pw / 2 - 0.08, 0.12, z); box(0.25, 0.06, pd, M.coping, x + pw / 2 + 0.08, 0.12, z);
    };
    const pergola = (w, d, x, z, y = 0, h = 2.7) => {
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, c]) => box(0.16, h, 0.16, M.steel, x + a * (w / 2 - 0.1), y, z + c * (d / 2 - 0.1)));
      box(w, 0.2, 0.12, M.wood, x, y + h, z - d / 2 + 0.06); box(w, 0.2, 0.12, M.wood, x, y + h, z + d / 2 - 0.06);
      for (let i = 0; i <= Math.floor(w / 0.45); i++) box(0.07, 0.16, d + 0.3, M.wood, x - w / 2 + i * 0.45, y + h + 0.2, z);
    };
    const hipRoof = (w, d, h, x, y, z, over = 0.7) => {
      const W = w / 2 + over, D = d / 2 + over, r = Math.max(0, W - D);
      const v = [[-W, 0, -D], [W, 0, -D], [W, 0, D], [-W, 0, D], [-r, h, 0], [r, h, 0]];
      const tri = [[0, 1, 5], [0, 5, 4], [1, 2, 5], [2, 3, 4], [2, 4, 5], [3, 0, 4]];
      const pos = [], uv = [];
      tri.forEach((t) => t.forEach((i) => { pos.push(...v[i]); }));
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.computeVertexNormals();
      const p = g.attributes.position, nrm = g.attributes.normal;
      for (let i = 0; i < p.count; i++) { // project along slope so tiles run downhill
        const nx = nrm.getX(i), nz = nrm.getZ(i), ax = Math.abs(nx) > Math.abs(nz);
        uv.push(ax ? p.getZ(i) : p.getX(i), (ax ? p.getX(i) * Math.sign(nx) : p.getZ(i) * Math.sign(nz)) * 1.1 + p.getY(i));
      }
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      const m = new THREE.Mesh(g, M.roof); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true;
      L.add(m); parts.push(m);
      box(2 * W, 0.22, 0.06, M.fascia, x, y - 0.18, z - D); box(2 * W, 0.22, 0.06, M.fascia, x, y - 0.18, z + D);
      box(0.06, 0.22, 2 * D, M.fascia, x - W, y - 0.18, z); box(0.06, 0.22, 2 * D, M.fascia, x + W, y - 0.18, z);
      box(2 * W, 0.08, 2 * D, M.coping, x, y - 0.08, z); // soffit
    };
    const shrub = (x, z, h = 1.4) => {
      const v = makeTreeVariant(rand() < 0.5 ? 'island_0' : 'island_140');
      const m = new THREE.Mesh(v.geo.low, v.mat.low); m.customDepthMaterial = v.depth.low;
      m.position.set(x, 0.05, z); m.scale.setScalar(h / v.realH); m.castShadow = true; m.userData.noAO = true; m.userData.bb = 'low';
      m.userData.variant = v;
      L.add(m); parts.push(m); billboardMeshes.push(m);
    };
    const tree = (x, z, h = 6) => {
      const v = makeTreeVariant(rand() < 0.5 ? 'jacaranda_0' : 'jacaranda_120');
      const m = new THREE.Mesh(v.geo.low, v.mat.low); m.customDepthMaterial = v.depth.low;
      m.position.set(x, 0.05, z); m.scale.setScalar(h / v.realH); m.castShadow = true; m.userData.noAO = true; m.userData.bb = 'low';
      m.userData.variant = v;
      L.add(m); parts.push(m); billboardMeshes.push(m);
    };
    const light = (x, y, z) => box(0.14, 0.3, 0.1, M.lampHead, x, y, z);
    return { box, glazing, railing, parapet, pool, pergola, hipRoof, shrub, tree, light };
  }

  function buildHouse(plot, style) {
    const world = new THREE.Group();
    const parts = [];
    const { mid, n, width: W, depth: D } = plot.frame;

    // lawn and plot compound wall, in world space
    const lawn = slab(offsetPolygon(plot.xz, 0.3), 0.04, M.lawn);
    lawn.position.y = PLOT_Y; world.add(lawn); parts.push(lawn);
    const wp = offsetPolygon(plot.xz, 0.2);
    const wallSeg = (a, b) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 0.4) return;
      const g = boxUV(new THREE.BoxGeometry(len, 1.5, 0.2).translate(0, 0.75, 0), 1);
      const m = new THREE.Mesh(g, M.plaster); m.position.set((a[0] + b[0]) / 2, PLOT_Y, (a[1] + b[1]) / 2);
      m.rotation.y = Math.atan2(-(b[1] - a[1]), b[0] - a[0]); m.castShadow = m.receiveShadow = true;
      world.add(m); parts.push(m);
      const c = new THREE.Mesh(new THREE.BoxGeometry(len + 0.05, 0.06, 0.3).translate(0, 1.53, 0), M.coping);
      c.position.copy(m.position); c.rotation.y = m.rotation.y; c.castShadow = true; world.add(c); parts.push(c);
    };
    wp.forEach((a, i) => {
      const b = wp[(i + 1) % wp.length];
      if (i === 0) { // front: opening for gate + walkway
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const P = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const g0 = (len / 2 - 4.6) / len, g1 = (len / 2 + 0.2) / len;
        wallSeg(a, P(g0)); wallSeg(P(g1), b);
      } else wallSeg(a, b);
    });

    const L = new THREE.Group();
    L.position.set(mid.x, PLOT_Y + 0.04, mid.y);
    L.rotation.y = Math.atan2(n.x, n.y);
    world.add(L);
    const k = kit(L, parts);
    // the wall opening sits between local x = -2.4 .. +2.4 (sign depends on edge orientation), so centre drive at 0
    const hw = THREE.MathUtils.clamp(W - 5, 9, 17.5);
    const hd = THREE.MathUtils.clamp(D * 0.42, 8.5, 13.5);
    const z0 = THREE.MathUtils.clamp(D * 0.2, 5, 7.5);
    const rear = D - z0 - hd - 1.2;
    const zc = z0 + hd / 2;
    // gate leaves in the wall opening (opening centre sits 2.2 m from the frontage midpoint)
    const lx = new THREE.Vector2(n.y, -n.x), gx = -2.2 * lx.dot(plot.frame.u);
    k.box(4.6, 1.6, 0.08, M.steel, gx, 0, 0.25);
    k.box(3.2, 0.06, z0 - 0.4, M.pavers, gx + 0.6, 0, z0 / 2 + 0.2);

    if (style === 'modern') {
      k.box(hw + 0.4, 0.45, hd + 0.4, M.stone, 0, 0, zc, 1);
      k.box(hw, 3.2, hd, M.plaster, 0, 0.45, zc);
      // ground floor front: stone feature wall, wood door, sliding glazing
      k.box(hw * 0.28, 3.2, 0.12, M.stone, -hw / 2 + hw * 0.14, 0.45, z0 - 0.06);
      k.box(1.15, 2.6, 0.1, M.wood, -hw * 0.12, 0.45, z0 - 0.05);
      k.box(2.2, 0.15, 1.6, M.plaster, -hw * 0.12, 3.15, z0 - 0.8);
      k.light(-hw * 0.12 - 0.85, 2.2, z0 - 0.1); k.light(-hw * 0.12 + 0.85, 2.2, z0 - 0.1);
      k.glazing(hw * 0.4, 2.55, hw * 0.24, 0.55, z0 - 0.02, 0, { mull: 1.6, transom: 0.4 });
      k.glazing(hd * 0.45, 1.6, hw / 2 + 0.02, 1.4, zc, -Math.PI / 2, { sill: true });
      k.glazing(hd * 0.3, 1.6, -hw / 2 - 0.02, 1.4, zc + hd * 0.15, Math.PI / 2, { sill: true });
      k.glazing(hw * 0.55, 2.55, hw * 0.1, 0.55, z0 + hd + 0.02, Math.PI, { mull: 1.6 });
      // first-floor slab
      k.box(hw + 0.5, 0.28, hd + 0.5, M.plaster, 0, 3.65, zc);
      k.box(hw + 0.55, 0.06, hd + 0.55, M.coping, 0, 3.93, zc);
      // first floor: cantilevered volume, wood-clad
      const f1w = hw * 0.66, f1d = hd * 0.8, fx = (hw - f1w) / 2, fz = z0 - 1.3 + f1d / 2;
      k.box(f1w, 3.1, f1d, M.plaster, fx, 3.95, fz);
      k.box(f1w * 0.38, 3.1, 0.1, M.wood, fx + f1w * 0.31, 3.95, z0 - 1.3 - 0.05, 1.6);
      k.glazing(f1w * 0.5, 2.2, fx - f1w * 0.2, 4.35, z0 - 1.32, 0, { mull: 1.2 });
      k.glazing(f1d * 0.4, 1.5, fx + f1w / 2 + 0.02, 4.9, fz, -Math.PI / 2, { sill: true });
      k.glazing(f1w * 0.45, 1.5, fx, 4.9, fz + f1d / 2 + 0.02, Math.PI, { sill: true });
      k.box(f1w + 0.3, 0.25, f1d + 0.3, M.plaster, fx, 7.05, fz);
      k.parapet(f1w + 0.3, f1d + 0.3, fx, 7.3, fz, 0.6);
      k.box(1.8, 0.9, 1.0, M.plasterGrey, fx + f1w * 0.25, 7.3, fz + f1d * 0.2); // water tank enclosure
      // open terrace on the ground-floor roof with glass balustrade and pergola
      const tw = hw - f1w; const tx = -hw / 2 + tw / 2;
      k.railing(tw - 0.2, tx, 3.95, z0 - 0.15);
      k.railing(hd - 0.4, -hw / 2 + 0.1, 3.95, zc, Math.PI / 2);
      if (tw > 3) k.pergola(tw - 0.6, Math.min(hd * 0.55, 5), tx, z0 + 3.2, 3.95, 2.5);
      if (rear > 6) { const pd = Math.min(rear - 2.6, 4.5); k.pool(Math.min(hw * 0.6, 9), pd, hw * 0.12, z0 + hd + 1.3 + pd / 2); }
      k.tree(hw / 2 + 1.7, z0 * 0.55, 5.5); k.tree(-hw / 2 - 1.2, D - 2.2, 6.5);
      for (let i = 0; i < 4; i++) k.shrub(-hw / 2 + 0.8 + i * 1.3, z0 - 1.1, 1.0 + rand() * 0.5);
    } else if (style === 'farmhouse') {
      k.box(hw + 0.4, 0.55, hd + 0.4, M.stone, 0, 0, zc, 1);
      k.box(hw, 3.4, hd, M.plasterWarm, 0, 0.55, zc);
      k.hipRoof(hw, hd, Math.min(hd * 0.38, 3.8), 0, 3.95, zc, 0.75);
      k.box(0.9, 2.4, 0.9, M.stone, hw * 0.25, 5.0, zc + hd * 0.18, 1);
      // verandah
      k.box(hw * 0.86, 0.5, 2.8, M.stone, 0, 0, z0 - 1.4, 1);
      k.box(hw * 0.88, 0.04, 2.8, M.pavers, 0, 0.5, z0 - 1.4);
      [-0.41, -0.14, 0.14, 0.41].forEach((t) => { k.box(0.26, 2.9, 0.26, M.wood, hw * t, 0.54, z0 - 2.6); k.box(0.42, 0.25, 0.42, M.stone, hw * t, 0.5, z0 - 2.6); });
      k.box(hw * 0.92, 0.22, 3.1, M.wood, 0, 3.44, z0 - 1.4);
      k.box(hw * 0.92, 0.08, 3.1, M.roof, 0, 3.66, z0 - 1.4);
      k.box(1.3, 2.5, 0.1, M.gateWood, 0, 0.55, z0 - 0.05);
      [-0.3, 0.3].forEach((t) => { k.glazing(1.6, 1.7, hw * t, 1.25, z0 - 0.02, 0, { sill: true, mull: 0.8, transom: 0.45 }); k.box(0.45, 1.8, 0.05, M.gateWood, hw * t - 1.05, 1.2, z0 - 0.08); k.box(0.45, 1.8, 0.05, M.gateWood, hw * t + 1.05, 1.2, z0 - 0.08); });
      [0.25, 0.7].forEach((t) => { k.glazing(1.4, 1.6, hw / 2 + 0.02, 1.3, z0 + hd * t, -Math.PI / 2, { sill: true, mull: 0.7 }); k.glazing(1.4, 1.6, -hw / 2 - 0.02, 1.3, z0 + hd * t, Math.PI / 2, { sill: true, mull: 0.7 }); });
      k.glazing(hw * 0.4, 2.4, 0, 0.6, z0 + hd + 0.02, Math.PI, { mull: 1.0 });
      k.light(-0.9, 2.4, z0 - 0.08); k.light(0.9, 2.4, z0 - 0.08);
      if (rear > 6) {
        const pd = Math.min(rear - 2.6, 5), pz = z0 + hd + 1.3 + pd / 2;
        k.pool(Math.min(hw * 0.5, 8.5), pd, -hw * 0.14, pz);
        k.pergola(3.4, 3.4, hw * 0.32, pz);
        k.box(3.2, 0.1, 3.2, M.deck, hw * 0.32, 0, pz);
      }
      k.tree(-hw / 2 - 1.5, z0 * 0.45, 6); k.tree(hw / 2 + 1.6, D - 2.6, 7.5); k.tree(hw / 2 + 1.4, z0 * 0.5, 4.5);
      for (let i = 0; i < 5; i++) k.shrub(-hw / 2 + 1 + i * 1.6, z0 - 3.4, 0.9 + rand() * 0.5);
    } else { // courtyard pool villa
      const aD = hd * 0.42, bW = hw * 0.38, bD = hd - aD;
      k.box(hw + 0.4, 0.4, aD + 0.4, M.stone, 0, 0, z0 + aD / 2, 1);
      k.box(hw, 3.5, aD, M.plaster, 0, 0.4, z0 + aD / 2);
      k.box(hw + 1.6, 0.32, aD + 1.8, M.fascia, 0, 3.9, z0 + aD / 2);
      k.box(bW + 0.4, 0.4, bD + 0.4, M.stone, -hw / 2 + bW / 2, 0, z0 + aD + bD / 2, 1);
      k.box(bW, 3.5, bD, M.plaster, -hw / 2 + bW / 2, 0.4, z0 + aD + bD / 2);
      k.box(bW + 1.6, 0.32, bD + 1.2, M.fascia, -hw / 2 + bW / 2, 3.9, z0 + aD + bD / 2);
      // street facade: timber fins over stone, recessed entry
      k.box(hw * 0.46, 3.5, 0.12, M.stone, -hw * 0.27, 0.4, z0 - 0.06, 1);
      for (let i = 0; i < 12; i++) k.box(0.09, 3.3, 0.32, M.wood, -hw * 0.48 + i * (hw * 0.42 / 11), 0.5, z0 - 0.35, 1.6);
      k.box(1.2, 2.7, 0.1, M.wood, hw * 0.02, 0.4, z0 - 0.05);
      k.glazing(hw * 0.36, 2.6, hw * 0.29, 0.55, z0 - 0.02, 0, { mull: 1.5 });
      // courtyard: full-height glazing on both wings
      k.glazing(hw - bW - 0.6, 2.8, bW / 2 + 0.1, 0.45, z0 + aD + 0.02, Math.PI, { mull: 1.6 });
      k.glazing(bD * 0.8, 2.8, -hw / 2 + bW + 0.02, 0.45, z0 + aD + bD / 2, -Math.PI / 2, { mull: 1.6 });
      k.glazing(bD * 0.5, 1.6, -hw / 2 - 0.02, 1.4, z0 + aD + bD / 2, Math.PI / 2, { sill: true });
      const pw = Math.min(hw - bW - 3.2, 8.5), pd = Math.min(bD - 1.5 + Math.max(0, rear - 2), 6);
      k.pool(pw, pd, bW / 2 + 0.5, z0 + aD + 1.5 + pd / 2);
      k.box(hw - bW - 1, 0.1, 2.2, M.deck, bW / 2 + 0.3, 0, z0 + aD + 1.1);
      k.pergola(3, 2.6, hw / 2 - 2, z0 + aD + pd + 3.2);
      k.light(hw * 0.02 - 0.8, 2.3, z0 - 0.1);
      k.tree(hw / 2 + 1.4, z0 * 0.5, 5); k.tree(hw / 2 - 0.6, D - 1.8, 7); k.tree(-hw / 2 - 1.2, D - 2.0, 6);
      for (let i = 0; i < 4; i++) k.shrub(hw * 0.1 + i * 1.3, z0 - 1.2, 0.9 + rand() * 0.4);
    }

    // assemble animation: rise from the ground, staggered
    const items = parts.filter((p) => p !== lawn);
    items.forEach((o, i) => {
      o.userData.baseScale = o.scale.clone();
      o.scale.y = 0.0001; o.visible = false;
      tween({ delay: i * 0.012, dur: 0.5, update: (t) => { o.visible = true; o.scale.y = Math.max(0.0001, o.userData.baseScale.y * ease.outCubic(t)); } });
    });
    world.userData.mergeAt = clock.getElapsed() + items.length * 0.012 + 0.6;
    scene.add(world);
    return world;
  }

  // once a house has assembled, merge its static parts per material to keep draw calls low
  function mergeHouse(world) {
    world.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(world.matrixWorld).invert();
    const byMat = new Map(), remove = [];
    world.traverse((o) => {
      if (!o.isMesh || o.userData.bb || o.material === M.water || o.material === M.rail) return;
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      for (const a of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(a)) g.deleteAttribute(a);
      if (!g.attributes.uv) return;
      g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      if (!byMat.has(o.material)) byMat.set(o.material, []);
      byMat.get(o.material).push(g); remove.push(o);
    });
    remove.forEach((o) => { o.parent.remove(o); o.geometry.dispose(); });
    byMat.forEach((geos, mat) => {
      const g = mergeGeometries(geos, false); geos.forEach((x) => x.dispose());
      if (!g) return;
      const m = new THREE.Mesh(g, mat); m.castShadow = m.receiveShadow = true; world.add(m);
    });
    const empty = []; world.traverse((o) => { if (o.isGroup && o !== world && !o.children.length) empty.push(o); });
    empty.forEach((o) => o.parent?.remove(o));
  }

  function disposeHouse(h) {
    scene.remove(h);
    h.traverse((o) => { if (o.isMesh && !o.userData.bb) o.geometry.dispose(); });
    for (let i = billboardMeshes.length - 1; i >= 0; i--) { let p = billboardMeshes[i]; while (p && p !== h) p = p.parent; if (p === h) billboardMeshes.splice(i, 1); }
  }
  function removeHouse(plot) {
    const h = plot.house; if (!h) return;
    plot.house = null; plot.style = null; plot.labelY = 1.2;
    tween({ dur: 0.3, update: (t) => h.scale.set(1, 1 - ease.outCubic(t) * 0.999, 1), done: () => { disposeHouse(h); markPT(); } });
  }
  function placeHouse(plot, style) {
    if (plot.house && plot.style === style) return;
    if (plot.house) disposeHouse(plot.house);
    plot.style = style;
    plot.house = buildHouse(plot, style);
    plot.labelY = 10.5;
    markPT();
  }

  /* ================================================================ tweens & camera */
  const clock = new THREE.Timer();
  clock.connect(document);
  const tweens = [];
  function tween({ delay = 0, dur, update, done }) { const t = { start: clock.getElapsed() + delay, dur, update, done }; tweens.push(t); return t; }
  function runTweens(now) {
    for (let i = tweens.length - 1; i >= 0; i--) {
      const t = tweens[i], k = (now - t.start) / t.dur;
      if (k < 0) continue;
      t.update(Math.min(1, k));
      if (k >= 1) { tweens.splice(i, 1); t.done?.(); }
    }
  }
  let camTween = null;
  function flyTo(pos, target, dur = 1.6) {
    const p0 = camera.position.clone(), t0 = controls.target.clone();
    if (camTween) tweens.splice(tweens.indexOf(camTween), 1);
    camTween = tween({ dur, update: (t) => { const e = ease.inOutCubic(t); camera.position.lerpVectors(p0, pos, e); controls.target.lerpVectors(t0, target, e); }, done: () => { camTween = null; } });
  }
  const aspect = () => wrap.clientWidth / Math.max(1, wrap.clientHeight);
  function shiftForPanel(pos, target, amount) {
    const right = new THREE.Vector3().subVectors(target, pos).cross(new THREE.Vector3(0, 1, 0)).normalize();
    target.add(right.clone().multiplyScalar(amount)); pos.add(right.multiplyScalar(amount));
  }
  function overview() {
    const a = aspect(), k = a < 1 ? 1.5 / a : 1;
    const target = new THREE.Vector3(siteCenter.x, 0, siteCenter.y + 6);
    const pos = target.clone().add(new THREE.Vector3(-120, 92, 165).multiplyScalar(k));
    if (a > 1.1) shiftForPanel(pos, target, 24);
    return { pos, target };
  }
  function topView() {
    const target = new THREE.Vector3(siteCenter.x, 0, siteCenter.y + 10);
    return { pos: target.clone().add(new THREE.Vector3(0, aspect() < 1 ? 520 : 330, 2)), target };
  }
  function plotView(plot) {
    const { u, n } = plot.frame;
    const target = new THREE.Vector3(plot.center.x, 3, plot.center.z);
    const front = new THREE.Vector3(-n.x, 0, -n.y), side = new THREE.Vector3(u.x, 0, u.y);
    const dist = aspect() < 1 ? 80 : 52;
    const pos = target.clone().addScaledVector(front, dist * 0.75).addScaledVector(side, dist * 0.35).add(new THREE.Vector3(0, dist * 0.5, 0));
    if (aspect() > 1.1) shiftForPanel(pos, target, 10);
    return { pos, target };
  }
  function streetView(plot) {
    const { mid, u, n, depth } = plot.frame;
    const target = new THREE.Vector3(mid.x + n.x * depth * 0.45, 3.2, mid.y + n.y * depth * 0.45);
    const pos = new THREE.Vector3(mid.x - n.x * 7.5 + u.x * 8, 1.7, mid.y - n.y * 7.5 + u.y * 8);
    return { pos, target };
  }

  /* ================================================================ interaction */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let hovered = null, selected = null, allHomes = false, currentStyle = 'modern', street = false;
  function pick(ev) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(plotMeshes, false)[0];
    return hit ? byId(hit.object.userData.plotId) : null;
  }
  function setHover(p) {
    if (hovered === p) return;
    hovered?.el.classList.remove('is-hover');
    hovered = p; p?.el.classList.add('is-hover');
    if (!ptRunning) hoverChanged = true;
    renderer.domElement.style.cursor = p ? 'pointer' : '';
  }
  renderer.domElement.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') setHover(pick(e)); });
  renderer.domElement.addEventListener('pointerleave', () => setHover(null));
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    const p = pick(e); if (p) select(p.id);
  });

  function select(id) {
    const p = byId(id); if (!p) return;
    const prev = selected; selected = p; setStreet(false, true);
    plots.forEach((q) => q.el.classList.toggle('is-selected', q === p));
    if (prev && prev !== p && !allHomes) removeHouse(prev);
    placeHouse(p, p.style || currentStyle);
    syncStyleButtons(p.style);
    setShadowArea(p.center.x, p.center.z, 45);
    const v = plotView(p); flyTo(v.pos, v.target);
    renderPanel(p);
  }
  function deselect() {
    if (selected && !allHomes) removeHouse(selected);
    selected = null; setStreet(false, true);
    plots.forEach((q) => q.el.classList.remove('is-selected'));
    renderPanel(null);
    setShadowArea(siteCenter.x, siteCenter.y, 150);
    const v = overview(); flyTo(v.pos, v.target);
  }
  function setStyle(style) { currentStyle = style; if (selected) placeHouse(selected, style); syncStyleButtons(style); }
  function toggleAllHomes(on) {
    allHomes = on;
    if (on) plots.forEach((p, i) => { if (!p.house) setTimeout(() => placeHouse(p, STYLE_KEYS[i % 3]), i * 120); });
    else plots.forEach((p) => { if (p !== selected) removeHouse(p); });
    if (on && !selected) { setShadowArea(siteCenter.x, siteCenter.y, 150); }
  }
  function setStreet(on, silent) {
    street = on;
    root.classList.toggle('is-street', on);
    panel.querySelector('[data-act="street"]')?.setAttribute('aria-pressed', String(on));
    if (silent || !selected) return;
    const v = on ? streetView(selected) : plotView(selected);
    flyTo(v.pos, v.target, 1.8);
  }
  let dusk = false;
  async function setDusk(on) {
    dusk = on; root.classList.toggle('is-dusk', on);
    if (on && !envDusk) {
      const [h, s] = await Promise.all([rgbe.loadAsync(A + 'sky/env_dusk.hdr'), texLoader.loadAsync(A + 'sky/sky_dusk.jpg')]);
      h.mapping = THREE.EquirectangularReflectionMapping; envDuskHdr = h;
      envDusk = pmrem.fromEquirectangular(h).texture; s.mapping = THREE.EquirectangularReflectionMapping; s.colorSpace = THREE.SRGBColorSpace; skyDusk = s;
    }
    scene.environment = on ? envDusk : envDay;
    scene.background = on ? skyDusk : skyDay;
    markPT();
    tween({
      dur: 1.2,
      update: (t) => {
        const e = on ? t : 1 - t;
        sun.intensity = THREE.MathUtils.lerp(3.2, 0.35, e);
        sun.color.lerpColors(new THREE.Color('#fff1d8'), new THREE.Color('#ff9a5c'), e);
        scene.environmentIntensity = THREE.MathUtils.lerp(0.85, 0.5, e);
        scene.backgroundIntensity = THREE.MathUtils.lerp(1.25, 0.9, e);
        scene.fog.color.lerpColors(fogDay, new THREE.Color('#8c86a6'), e);
        M.glass.emissiveIntensity = 1.3 * e;
        M.lampHead.emissiveIntensity = 6 * e;
        M.water.emissiveIntensity = 0.08 + 0.7 * e;
        Object.values(treeVariants).forEach((v) => { v.mat.low.color.setScalar(1 - 0.5 * e); v.mat.high.color.setScalar(1 - 0.5 * e); });
      },
    });
  }

  /* ================================================================ panel UI */
  const $ = (s) => panel.querySelector(s);
  const fmtINR = (v) => (v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : `₹${(v / 1e5).toFixed(1)} L`);
  function renderPanel(p) {
    panel.classList.toggle('has-plot', !!p); root.classList.toggle('has-plot', !!p);
    if (!p) return;
    $('[data-f="no"]').textContent = String(p.id).padStart(2, '0');
    $('[data-f="facing"]').textContent = p.facing;
    $('[data-f="area"]').textContent = p.area.toLocaleString('en-IN', { minimumFractionDigits: 2 });
    $('[data-f="sqm"]').textContent = (p.area * 0.092903).toLocaleString('en-IN', { maximumFractionDigits: 0 });
    $('[data-f="cents"]').textContent = (p.area / 435.6).toFixed(2);
    $('[data-f="price"]').textContent = fmtINR(p.area * PRICE_PER_SQFT);
    const r = [...PLOTS].sort((a, b) => b.area - a.area).findIndex((q) => q.id === p.id) + 1;
    $('[data-f="rank"]').textContent = r <= 3 ? `One of the 3 largest plots (#${r} of 20)` : p.corner ? 'Corner plot with two road frontages' : `#${r} of 20 by size`;
  }
  function syncStyleButtons(style) { panel.querySelectorAll('[data-style]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.style === style))); }
  panel.querySelectorAll('[data-style]').forEach((b) => b.addEventListener('click', () => setStyle(b.dataset.style)));
  $('[data-act="close"]').addEventListener('click', deselect);
  $('[data-act="prev"]').addEventListener('click', () => select(selected ? ((selected.id + 18) % 20) + 1 : 20));
  $('[data-act="next"]').addEventListener('click', () => select(selected ? (selected.id % 20) + 1 : 1));
  $('[data-act="street"]').addEventListener('click', () => setStreet(!street));
  $('[data-act="enquire"]').addEventListener('click', () => selected && onEnquire?.(selected.id, STYLES[selected.style]));
  const chips = $('.plot-chips');
  PLOTS.forEach((p) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip';
    b.innerHTML = `<b>${String(p.id).padStart(2, '0')}</b><span>${Math.round(p.area).toLocaleString('en-IN')}</span>`;
    b.title = `Plot ${p.id} · ${p.area} sq.ft · ${p.facing}`;
    b.addEventListener('click', () => select(p.id));
    b.addEventListener('pointerenter', () => setHover(byId(p.id)));
    b.addEventListener('pointerleave', () => setHover(null));
    chips.appendChild(b);
  });
  root.querySelector('[data-act="reset"]').addEventListener('click', () => { setStreet(false, true); const v = overview(); flyTo(v.pos, v.target); });
  root.querySelector('[data-act="top"]').addEventListener('click', () => { setStreet(false, true); const v = topView(); flyTo(v.pos, v.target); });
  const allBtn = root.querySelector('[data-act="all"]');
  allBtn.addEventListener('click', () => { toggleAllHomes(!allHomes); allBtn.setAttribute('aria-pressed', String(allHomes)); });
  const duskBtn = root.querySelector('[data-act="dusk"]');
  duskBtn.addEventListener('click', () => { setDusk(!dusk); duskBtn.setAttribute('aria-pressed', String(dusk)); });
  addEventListener('keydown', (e) => {
    if (!visible || !selected || /input|textarea|select/i.test(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowRight') $('[data-act="next"]').click();
    if (e.key === 'ArrowLeft') $('[data-act="prev"]').click();
    if (e.key === 'Escape') deselect();
  });

  /* ================================================================ render loop */
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: isMobile ? 0 : 4 }));
  composer.addPass(new RenderPass(scene, camera));
  let gtao = null;
  if (!isMobile) {
    gtao = new GTAOPass(scene, camera, 1, 1);
    gtao.updateGtaoMaterial({ radius: 1.6, distanceExponent: 1.5, thickness: 1.5, scale: 1.1, samples: 12 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    gtao.blendIntensity = 0.85;
    composer.addPass(gtao);
  }
  composer.addPass(new OutputPass());
  /* ================================================================ photoreal mode: progressive path tracing */
  // While the camera moves, the raster view above is shown. When it rests, a GPU path tracer
  // takes over and refines the same view with real global illumination, soft sky shadows and
  // reflections, converging to render quality over a few seconds.
  const badge = root.querySelector('.pt-badge');
  const ptBtn = root.querySelector('[data-act="pt"]');
  let pt = null, ptDirty = true, ptBuilding = false, ptRunning = false, ptEnabled = !isMobile, lastMove = -1;
  ptBtn?.setAttribute('aria-pressed', String(ptEnabled));
  const ptMats = new Map();
  const ptCardMaterial = (v) => {
    if (!ptMats.has(v)) ptMats.set(v, new THREE.MeshStandardMaterial({ map: v.mat.low.map, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.9, color: '#d0d0d0' }));
    return ptMats.get(v);
  };
  const shown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible && !(p === o && p.userData.bb)) return false; return true; };
  function buildPTScene() {
    const s = new THREE.Scene();
    s.environment = dusk ? envDuskHdr : envDayHdr;
    s.environmentIntensity = dusk ? 0.6 : 1.0;
    s.background = scene.background;
    s.backgroundIntensity = scene.backgroundIntensity;
    s.environmentRotation.copy(SKY_ROT);
    s.backgroundRotation.copy(SKY_ROT);
    scene.updateMatrixWorld(true);
    const m4 = new THREE.Matrix4(), rot = new THREE.Matrix4();
    const add = (geo, mat, matrix) => { const m = new THREE.Mesh(geo, mat); m.matrixAutoUpdate = false; m.matrix.copy(matrix); s.add(m); };
    const card = (v, base) => { // two crossed photo cards per tree
      const mat = ptCardMaterial(v), yaw = Math.abs(base.elements[12] * 0.37 + base.elements[14] * 0.71) % Math.PI;
      for (const a of [0, Math.PI / 2]) add(v.geo.low, mat, base.clone().multiply(rot.makeRotationY(yaw + a)));
    };
    scene.traverse((o) => {
      if (!o.isMesh || !shown(o)) return;
      if (o.userData.bb) {
        const v = o.userData.variant;
        if (!v || (o.isInstancedMesh && o.userData.bb !== 'low')) return;
        if (o.isInstancedMesh) for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m4); card(v, m4.clone().premultiply(o.matrixWorld)); }
        else card(v, o.matrixWorld);
        return;
      }
      if (!o.material || o.material.isMeshBasicMaterial || o.material.isShaderMaterial) return;
      if (o.isInstancedMesh) for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m4); add(o.geometry, o.material, m4.clone().premultiply(o.matrixWorld)); }
      else add(o.geometry, o.material, o.matrixWorld);
    });
    return s;
  }
  async function preparePT() {
    if (ptBuilding) return;
    ptBuilding = true;
    badge.textContent = 'Preparing photoreal render…'; badge.hidden = false;
    await new Promise((r) => setTimeout(r, 40));
    if (!pt) {
      pt = new WebGLPathTracer(renderer);
      pt.tiles.set(2, 2);
      pt.bounces = 5;
      pt.filterGlossyFactor = 0.5;
      pt.minSamples = 2;
      pt.renderDelay = 0;
      pt.fadeDuration = 800;
      pt.textureSize.set(1024, 1024);
      pt.renderScale = renderer.getPixelRatio() > 1.25 ? 0.75 : 1;
      pt.rasterizeSceneCallback = () => composer.render();
    }
    pt.setScene(buildPTScene(), camera);
    ptDirty = false; ptBuilding = false; ptRunning = false;
  }
  const markPT = () => { ptDirty = true; ptRunning = false; };
  controls.addEventListener('change', () => { lastMove = clock.getElapsed(); });
  ptBtn?.addEventListener('click', () => { ptEnabled = !ptEnabled; ptBtn.setAttribute('aria-pressed', String(ptEnabled)); ptRunning = false; badge.hidden = true; });

  function resize() {
    const w = wrap.clientWidth, h = wrap.clientHeight;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + 'px'; renderer.domElement.style.height = h + 'px';
    composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h);
    labelRenderer.setSize(w, h);
    camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix();
    lastMove = clock.getElapsed(); ptRunning = false;
  }
  new ResizeObserver(resize).observe(wrap);
  resize();
  setShadowArea(siteCenter.x, siteCenter.y, 150);
  const ov = overview();
  camera.position.copy(ov.pos).add(new THREE.Vector3(60, 90, 120));
  controls.target.copy(ov.target);
  flyTo(ov.pos, ov.target, 2.4);

  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { rootMargin: '100px' }).observe(root);
  const tmpV = new THREE.Vector3();
  let hoverChanged = false;
  renderer.setAnimationLoop(() => {
    if (!visible) return;
    clock.update();
    const now = clock.getElapsed();
    runTweens(now);
    for (const p of plots) {
      p.hlTarget = p === selected ? 0.22 : p === hovered ? 0.32 : 0;
      p.hl.material.opacity += (p.hlTarget - p.hl.material.opacity) * 0.15;
      p.label.position.y += (p.labelY - p.label.position.y) * 0.12;
      if (p.house?.userData.mergeAt && now > p.house.userData.mergeAt) { p.house.userData.mergeAt = 0; mergeHouse(p.house); markPT(); }
    }
    // choose the tree impostor baked closest to the current viewing angle
    camera.getWorldDirection(tmpV);
    const high = -tmpV.y > Math.sin(THREE.MathUtils.degToRad(32));
    for (const m of billboardMeshes) {
      if (m.isInstancedMesh) m.visible = (m.userData.bb === 'high') === high;
      else if (m.userData.variant) { const v = m.userData.variant, k = high ? 'high' : 'low'; m.geometry = v.geo[k]; m.material = v.mat[k]; m.customDepthMaterial = v.depth[k]; }
    }
    controls.update();
    const still = !camTween && tweens.length === 0 && now - lastMove > 0.6 && !hoverChanged;
    hoverChanged = false;
    if (ptEnabled && still) {
      if (ptDirty) { composer.render(); preparePT(); }
      else if (!ptBuilding) {
        if (!ptRunning) { pt.updateCamera(); ptRunning = true; }
        if (pt.samples < 1500) pt.renderSample();
        badge.hidden = false;
        badge.textContent = pt.samples < 1500 ? `Ray-tracing · ${Math.floor(pt.samples)} samples` : 'Photoreal render complete';
      }
    } else {
      if (ptRunning) { ptRunning = false; badge.hidden = true; }
      composer.render();
    }
    labelRenderer.render(scene, camera);
  });
  loading.classList.add('is-done');
  return { select, deselect, setStyle };
}
