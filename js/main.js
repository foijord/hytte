import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import {
  ASSUMPTIONS, REPLACED_IDS, computeGroundwork, designRecords, makeGround,
} from './groundwork.js?v=30';
import {
  buildGrid, buildTerrainGeometry, cellOf, createTerrainMaterial, gridHeight, gridIndices, gridNormals,
  loadBarePatch, spacingAt,
} from './terrain.js?v=29';
import { createSky, daylight } from './sky.js?v=29';

// Scene axes: x = east, y = up (meters, NN2000), z = south.
// Origin = address point (E 71428.47, N 6458099.03), see data/README.md.
//
// Buildings are parametric groups: walls (pentagon prism with gable ends,
// inset by the roof overhang — footprints trace the roof edge) + saddle-roof
// planes. rec fields: w, d (roof rect), eave, ridge (heights above base),
// ridgeAxis 'w'|'d', overhang, flat.

const status = document.getElementById('status');
const selInfo = document.getElementById('selinfo');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;   // keeps the photo's colours, softens highlights
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
// haze toward the horizon colour, so the far sea melts into the sky
scene.fog = new THREE.Fog(0xc4d8ea, 300, 4500);
const sky = createSky();
scene.add(sky.mesh);

const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.5, 5000);
camera.position.set(16, 13, -62);   // from the sea, north-east of the cabin

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(-2, 5, 0);
controls.maxPolarAngle = Math.PI / 2 - 0.02;
controls.enableDamping = true;

// optional overrides: ?cam=x,y,z&tgt=x,y,z&labels=off&cut=off
const q = new URLSearchParams(location.search);
if (q.has('cam')) camera.position.fromArray(q.get('cam').split(',').map(Number));
if (q.has('tgt')) controls.target.fromArray(q.get('tgt').split(',').map(Number));

const hemi = new THREE.HemisphereLight(0xbfd7ff, 0x5c4f3d, 0.9);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1da, 1.8);
sun.position.set(-150, 260, 180);
scene.add(sun);
scene.add(sun.target);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.camera.left = -90; sun.shadow.camera.right = 90;
sun.shadow.camera.top = 90; sun.shadow.camera.bottom = -90;
sun.shadow.camera.near = 150; sun.shadow.camera.far = 700;
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 1.2;
sun.shadow.radius = 2;

// ------------------------------------------------ sun simulation (58.056N)
// solar-time position for the property; month is fractional, 1.0 = 1 Jan,
// 6.5 = mid-June, 12.75 = 25 Dec
const LAT = THREE.MathUtils.degToRad(58.056);
const LON = 7.729;

const dayOfYear = month => Math.min(365, Math.max(1, Math.round((month - 1) * 30.44 + 1)));

// local clock time for a solar time: longitude offset from the zone
// meridian, the equation of time, and Norwegian DST (CEST from the last
// Sunday of March to the last Sunday of October, ~day 88..298)
function localClock(month, solarHour) {
  const n = dayOfYear(month);
  const B = 2 * Math.PI * (n - 81) / 364;
  const eot = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);   // minutes
  const dst = n >= 88 && n <= 298;
  return { hour: solarHour + (dst ? 2 : 1) - LON / 15 - eot / 60, zone: dst ? 'CEST' : 'CET' };
}

function sunDirection(month, hour) {
  const n = dayOfYear(month);
  const decl = THREE.MathUtils.degToRad(23.45) * Math.sin(2 * Math.PI * (284 + n) / 365);
  const H = THREE.MathUtils.degToRad((hour - 12) * 15);
  const el = Math.asin(Math.sin(LAT) * Math.sin(decl) + Math.cos(LAT) * Math.cos(decl) * Math.cos(H));
  const azS = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(LAT) - Math.tan(decl) * Math.cos(LAT));
  const azN = azS + Math.PI;              // from north, clockwise (east = 90)
  return { el, x: Math.sin(azN) * Math.cos(el), y: Math.sin(el), z: -Math.cos(azN) * Math.cos(el) };
}

let sunSimOn = true, sunMonth = 6.5, sunHour = 11.5;

// sky, haze and light colours for a sun elevation (degrees); the sun's
// light fades in over the first degrees above the horizon
function applyDaylight(elDeg, dir) {
  const p = daylight(elDeg);
  sky.set(p, dir);
  scene.fog.color.copy(p.horizon);
  renderer.setClearColor(p.horizon);
  hemi.color.copy(p.hemiSky);
  hemi.groundColor.copy(p.hemiGround);
  hemi.intensity = p.hemi;
  sun.color.copy(p.sun);
  sun.intensity = p.sunI;
}

function updateSun() {
  if (!sunSimOn) {                      // fixed afternoon light, no shadows
    sun.position.set(-150, 260, 180);
    applyDaylight(40, sun.position);
    sun.castShadow = false;
  } else {
    const d = sunDirection(sunMonth, sunHour);
    sun.position.set(d.x * 400, Math.max(d.y, 0.02) * 400, d.z * 400);
    applyDaylight(THREE.MathUtils.radToDeg(d.el), new THREE.Vector3(d.x, d.y, d.z));
    sun.castShadow = d.el > 0;
    const date = new Date(Date.UTC(2026, 0, dayOfYear(sunMonth)));
    const day = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const local = localClock(sunMonth, sunHour);
    const hm = h => {
      const mins = Math.round((((h % 24) + 24) % 24) * 60);
      return `${Math.floor(mins / 60) % 24}:${String(mins % 60).padStart(2, '0')}`;
    };
    document.getElementById('sunlabel').textContent =
      `${day} · ${hm(sunHour)} solar (${hm(local.hour)} ${local.zone})` +
      (d.el > 0 ? ` · sun ${THREE.MathUtils.radToDeg(d.el).toFixed(0)}°` : ' · below horizon');
  }
}

let terrainMeta = null;
let terrainMesh = null;
let heightAt = null;        // (E, N) -> original terrain height (parcel line, pads)
let terrainGeo = null;
let terrainGrid = null;     // graded vertex grid, see js/terrain.js
let terrainMat = null;
let originalHeights = null;
let carveSrc = null;        // per vertex: 0 untouched, 1 excavation/fill, 2 model fit
let carveBox = null;        // [i0, i1, j0, j1] the last carve touched
let excavateOn = true;
let labelsOn = false;
let contoursOn = q.get('contours') === 'on';
// stage of the site: 'today' (existing buildings), 'ground' (groundwork
// done: today's cabin, deck and outdoor wing gone, only the selected
// design's slabs and bunker cast) or 'cabin' (the design built). The design
// comes from the list in web/newbuild.json (records tagged variant/variantLabel).
let stage = 'cabin';
let ghostOn = q.get('ghost') === '1';   // groundwork: show the cabin see-through
let newVariant = null;       // chosen design key; defaults to the first found
let variantList = [];        // [{key, label}] discovered from newbuild.json
const STAGES = ['today', 'ground', 'cabin'];
if (STAGES.includes(q.get('stage'))) stage = q.get('stage');
const qNew = q.get('new');
if (qNew === 'off') stage = 'today';                        // links from before stages
else if (qNew && qNew !== '1') newVariant = qNew.toUpperCase();
if (q.get('labels') === 'on') {
  labelsOn = true;
  document.getElementById('labels').textContent = 'labels: on';
}
if (contoursOn) document.getElementById('contours').textContent = 'contours: on';
if (q.get('cut') === 'off') {
  excavateOn = false;
  document.getElementById('excav').textContent = 'terrain cut: off';
}
const qSun = q.get('sun');          // ?sun=month,hour (solar time) or ?sun=off
if (qSun === 'off') {
  sunSimOn = false;
  document.getElementById('sun').textContent = 'sun: off';
  document.getElementById('sunctl').style.display = 'none';
} else if (qSun) {
  const [m, h] = qSun.split(',').map(Number);
  if (Number.isFinite(m)) sunMonth = m;
  if (Number.isFinite(h)) sunHour = h;
  document.getElementById('sunmonth').value = sunMonth;
  document.getElementById('sunhour').value = sunHour;
}
updateSun();

async function buildTerrain() {
  const meta = await (await fetch('web/meta.json')).json();
  const [buf, siteBuf] = await Promise.all([
    fetch('web/heights.bin').then(r => r.arrayBuffer()),
    meta.site ? fetch('web/heights_site.bin').then(r => (r.ok ? r.arrayBuffer() : null)) : null,
  ]);
  terrainMeta = meta;
  heightAt = makeGround(meta, new Float32Array(buf), siteBuf && new Float32Array(siteBuf));
  if (!siteBuf) delete meta.site;       // mesh the 0.5 m grid only

  terrainGrid = buildGrid(meta);
  status.textContent = `building mesh ${terrainGrid.nx}×${terrainGrid.nz}…`;
  await new Promise(r => setTimeout(r));
  const geo = buildTerrainGeometry(terrainGrid, heightAt);
  terrainGeo = geo;
  const pos = geo.attributes.position.array;
  originalHeights = new Float32Array(pos.length / 3);
  for (let k = 0; k < originalHeights.length; k++) originalHeights[k] = pos[k * 3 + 1];
  carveSrc = new Uint8Array(originalHeights.length);

  let tex = null;
  for (let attempt = 0; attempt < 3 && !tex; attempt++) {
    try {
      tex = await new THREE.TextureLoader().loadAsync('data/ortho_16cm.jpg');
    } catch {
      await new Promise(r => setTimeout(r, 400));
    }
  }
  if (tex) {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  } else {
    console.warn('orthophoto failed to load, rendering untextured');
  }
  terrainMat = createTerrainMaterial(tex);
  terrainMat.userData.uniforms.uContours.value = contoursOn ? 1 : 0;
  try {
    await loadBarePatch(terrainMat, meta);
  } catch (err) {
    console.warn('painted-out orthophoto patch failed to load', err);
  }
  terrainMesh = new THREE.Mesh(geo, terrainMat);
  terrainMesh.castShadow = true;
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);
}

function addWater() {
  const geo = new THREE.PlaneGeometry(12000, 12000);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x18456b, roughness: 0.25, metalness: 0.0,
    transparent: true, opacity: 0.62,
  });
  const water = new THREE.Mesh(geo, mat);
  water.position.y = -0.45;
  scene.add(water);
}

const parcelPaths = [];        // boundary rings at terrain height, for snapping

async function addParcel() {
  const gj = await (await fetch('data/property_437_109.geojson')).json();
  const m = terrainMeta;
  for (const f of gj.features) {
    for (const ring of f.geometry.coordinates) {
      // resample each edge so the line drapes onto the terrain between
      // the polygon vertices instead of cutting through knolls and dips
      const pts = [];
      for (let i = 0; i < ring.length - 1; i++) {
        const [e0, n0] = ring[i], [e1, n1] = ring[i + 1];
        const steps = Math.max(1, Math.ceil(Math.hypot(e1 - e0, n1 - n0) / 0.75));
        for (let s = 0; s < steps; s++) {
          const e = e0 + (e1 - e0) * s / steps;
          const n = n0 + (n1 - n0) * s / steps;
          pts.push(new THREE.Vector3(e - m.originE, heightAt(e, n), m.originN - n));
        }
      }
      pts.push(pts[0].clone());
      parcelPaths.push(pts.map(v => v.clone()));
      // the drawn line floats 0.35 m so it stays visible over the terrain;
      // parcelPaths keeps the on-ground copy so snapped boundary points are
      // real ground points
      const geo = new THREE.BufferGeometry().setFromPoints(
        pts.map(v => new THREE.Vector3(v.x, v.y + 0.35, v.z)));
      scene.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffe95c })));
    }
  }
}

// ---------------------------------------------------------------- buildings

const buildingsGroup = new THREE.Group();
scene.add(buildingsGroup);
let buildingsSource = 'generated';

function normalizeRec(b) {
  const rec = {
    overhang: 0, open: false, backWall: null, variant: null, mono: false,
    eave2: null, ridgeOff: 0, noCut: false, faceTex: null, ...b,
  };
  if (!Array.isArray(rec.cutExt) || rec.cutExt.length !== 4) rec.cutExt = [0, 0, 0, 0];
  if (rec.ridge == null || rec.flat == null) {   // legacy plain-box record
    rec.flat = true;
    rec.ridge = rec.height ?? 2.5;
    rec.eave = rec.ridge;
    rec.ridgeAxis = 'w';
    rec.overhang = 0;
  }
  rec.footprint = rec.footprint ?? [];
  return rec;
}

function wallColor(rec) {
  if (rec.type === 'slab') return 0xaeb2b5;   // concrete
  if (rec.type === 'glass') return 0x223743;  // glazing
  if (rec.type === 'door') return 0x5d4531;   // wood door
  if (rec.type === 'facade') return 0xd8d2c8; // elevation-crop panel
  return rec.type === 'deck' ? 0xb5885e : (rec.onParcel ? 0xe8913a : 0x9fb2c4);
}

// material textures: tiled cladding (2 m tiles, meter UVs => repeat 0.5)
// or clamped facade crops (stretched over the panel, repeat 1)
const texCache = new Map();
function getTex(path, clamp = false) {
  const key = `${path}|${clamp}`;
  if (!texCache.has(key)) {
    const t = new THREE.TextureLoader().load(path);
    t.colorSpace = THREE.SRGBColorSpace;
    if (clamp) {
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    } else {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(0.5, 0.5);
    }
    texCache.set(key, t);
  }
  return texCache.get(key);
}

// planar meter-space UVs so tiled textures work on roofs and boxes;
// 'wall' uses face normals so box tops get plan-projected planks
function meterUV(geo, mode) {
  const p = geo.attributes.position;
  const n = geo.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (mode === 'roof' || (n && Math.abs(n.getY(i)) > 0.5)) {
      uv[i * 2] = x;
      uv[i * 2 + 1] = z;
    } else {
      uv[i * 2] = x + z;
      uv[i * 2 + 1] = y;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

function pitchDeg(rec, sy = 1, sx = 1, sz = 1) {
  if (rec.flat) return 0;
  if (rec.mono) return THREE.MathUtils.radToDeg(Math.atan((rec.ridge - rec.eave) * sy / (rec.w * sx)));
  const span = (rec.ridgeAxis === 'd' ? rec.w * sx : rec.d * sz) / 2;
  return THREE.MathUtils.radToDeg(Math.atan((rec.ridge - rec.eave) * sy / span));
}

function wallsGeometry(rec) {
  if (rec.flat) {
    const g = new THREE.BoxGeometry(rec.w, rec.ridge, rec.d);
    g.translate(0, rec.ridge / 2, 0);
    return g;
  }
  if (rec.mono) {
    // pulttak: high roof edge at local w- (ridge), low at w+ (eave);
    // wall tops follow the roof plane, inset by the overhang
    const ov = rec.overhang;
    const hw = Math.max(rec.w / 2 - ov, 0.2);
    const hd = Math.max(rec.d / 2 - ov, 0.2);
    // wall top 2 cm under the roof plane so they don't z-fight
    const slope = (rec.ridge - rec.eave) / rec.w;
    const hHigh = Math.max(rec.ridge - slope * ov - 0.02, 0.3);
    const hLow = Math.max(rec.eave + slope * ov - 0.02, 0.3);
    const shape = new THREE.Shape([
      new THREE.Vector2(-hw, 0),
      new THREE.Vector2(hw, 0),
      new THREE.Vector2(hw, hLow),
      new THREE.Vector2(-hw, hHigh),
    ]);
    const g = new THREE.ExtrudeGeometry(shape, { depth: 2 * hd, bevelEnabled: false });
    g.translate(0, 0, -hd);
    return g;
  }
  // build with ridge along local x; W = extent along ridge, D across.
  // eave2 (far side) and ridgeOff support asymmetric saddles.
  const [W, D] = rec.ridgeAxis === 'd' ? [rec.d, rec.w] : [rec.w, rec.d];
  const ov = rec.overhang;
  const hw = Math.max(W / 2 - ov, 0.2);
  const hd = Math.max(D / 2 - ov, 0.2);
  const e1 = rec.eave;
  const e2 = rec.eave2 ?? rec.eave;
  const off = THREE.MathUtils.clamp(rec.ridgeOff ?? 0, -hd + 0.1, hd - 0.1);
  const s1 = (rec.ridge - e1) / Math.max(D / 2 - off, 0.1);
  const s2 = (rec.ridge - e2) / Math.max(D / 2 + off, 0.1);
  const t1 = Math.max(e1 + s1 * ov, 0.3);
  const t2 = Math.max(e2 + s2 * ov, 0.3);
  const shape = new THREE.Shape([
    new THREE.Vector2(-hd, 0),
    new THREE.Vector2(hd, 0),
    new THREE.Vector2(hd, t1),
    new THREE.Vector2(off, Math.max(rec.ridge - 0.02, Math.max(t1, t2))),
    new THREE.Vector2(-hd, t2),
  ]);
  const g = new THREE.ExtrudeGeometry(shape, { depth: 2 * hw, bevelEnabled: false });
  g.translate(0, 0, -hw);
  if (rec.ridgeAxis !== 'd') g.rotateY(Math.PI / 2);  // profile to (z,y), extrusion to x
  return g;
}

function roofGeometry(rec) {
  if (rec.mono) {
    const W = rec.w, D = rec.d, e = rec.eave, r = rec.ridge;
    const verts = new Float32Array([
      -W / 2, r, -D / 2,   W / 2, e, -D / 2,   W / 2, e, D / 2,
      -W / 2, r, -D / 2,   W / 2, e, D / 2,   -W / 2, r, D / 2,
    ]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    g.computeVertexNormals();
    return g;
  }
  const [W, D] = rec.ridgeAxis === 'd' ? [rec.d, rec.w] : [rec.w, rec.d];
  const e = rec.eave, r = rec.ridge;
  const e2 = rec.eave2 ?? e;
  const off = THREE.MathUtils.clamp(rec.ridgeOff ?? 0, -D / 2 + 0.1, D / 2 - 0.1);
  const verts = new Float32Array([
    // plane on the + side (eave)
    -W / 2, e, D / 2,   W / 2, e, D / 2,   W / 2, r, off,
    -W / 2, e, D / 2,   W / 2, r, off,    -W / 2, r, off,
    // plane on the - side (eave2)
    -W / 2, r, off,     W / 2, r, off,     W / 2, e2, -D / 2,
    -W / 2, r, off,     W / 2, e2, -D / 2, -W / 2, e2, -D / 2,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  g.computeVertexNormals();
  if (rec.ridgeAxis === 'd') g.rotateY(Math.PI / 2);
  return g;
}

function rebuildBuilding(group) {
  const rec = group.userData.rec;
  snapCache.delete(group);            // corners/edges change with the geometry
  for (const child of [...group.children]) {
    if (!child.userData.part) continue;
    group.remove(child);
    child.geometry?.dispose();
    child.material?.dispose();
  }
  const color = wallColor(rec);
  const emissive = group.userData.selected ? 0x2a4d10 : 0x000000;

  if (rec.type === 'pad') {
    // terraform pad: translucent marker; its base elevation terraforms
    // the ground (cut AND fill) in applyExcavation
    const h = Math.max(rec.ridge, 0.05);
    const g = new THREE.BoxGeometry(rec.w, h, rec.d);
    g.translate(0, h / 2, 0);
    const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
      color: 0x58c470, roughness: 0.9, transparent: true, opacity: 0.35,
      depthWrite: false, emissive,
    }));
    mesh.userData.part = true;
    group.add(mesh);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g),
      new THREE.LineBasicMaterial({ color: 0x2e7d44 }));
    edges.userData.part = true;
    group.add(edges);
    return;                              // pads cast no shadows
  }

  if (rec.open && rec.flat) {
    // flat roof on posts (e.g. the uterom): w x d is the roof edge, posts are
    // inset by the overhang, no walls
    const ROOF_T = 0.2;
    const postH = Math.max(rec.ridge - ROOF_T, 0.3);
    const hw = Math.max(rec.w / 2 - rec.overhang, 0.2);
    const hd = Math.max(rec.d / 2 - rec.overhang, 0.2);
    const postMat = new THREE.MeshStandardMaterial({
      color, roughness: 0.85, metalness: 0.0, emissive,
    });
    for (const [px, pz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.15, postH, 0.15), postMat);
      post.position.set(px, postH / 2, pz);
      post.userData.part = true;
      group.add(post);
    }
    const roofGeo = new THREE.BoxGeometry(rec.w, ROOF_T, rec.d);
    roofGeo.translate(0, postH + ROOF_T / 2, 0);
    const roofMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color).multiplyScalar(0.72), roughness: 0.9, metalness: 0.0, emissive,
    });
    if (rec.roofTex) {
      meterUV(roofGeo, 'wall');
      roofMat.map = getTex(rec.roofTex);
      roofMat.color.setHex(0xffffff);
    }
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.userData.part = true;
    group.add(roof);
    const roofEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(roofGeo), new THREE.LineBasicMaterial({ color: 0x1c2733 }));
    roofEdges.userData.part = true;
    group.add(roofEdges);
  } else if (rec.open && !rec.flat) {
    // outdoor roofed wing: corner posts instead of walls
    const [W, D] = rec.ridgeAxis === 'd' ? [rec.d, rec.w] : [rec.w, rec.d];
    const ov = rec.overhang;
    const hw = Math.max(W / 2 - ov, 0.2);
    const hd = Math.max(D / 2 - ov, 0.2);
    const slope = (rec.ridge - rec.eave) / (D / 2);
    const wallTop = Math.max(rec.eave + slope * ov, 0.3);
    const postMat = new THREE.MeshStandardMaterial({
      color, roughness: 0.85, metalness: 0.0, emissive,
    });
    for (const [px, pz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.15, wallTop, 0.15), postMat);
      const x = rec.ridgeAxis === 'd' ? pz : px;
      const z = rec.ridgeAxis === 'd' ? -px : pz;
      post.position.set(x, wallTop / 2, z);
      post.userData.part = true;
      group.add(post);
    }
    if (rec.backWall === 'ridge-' || rec.backWall === 'ridge+') {
      // gable-end wall (full pentagon profile, thin slab)
      const shape = new THREE.Shape([
        new THREE.Vector2(-hd, 0),
        new THREE.Vector2(hd, 0),
        new THREE.Vector2(hd, wallTop),
        new THREE.Vector2(0, Math.max(rec.ridge - 0.02, wallTop)),
        new THREE.Vector2(-hd, wallTop),
      ]);
      const g = new THREE.ExtrudeGeometry(shape, { depth: 0.15, bevelEnabled: false });
      if (rec.ridgeAxis !== 'd') g.rotateY(Math.PI / 2);   // slab thickness along the ridge axis
      const off = rec.backWall === 'ridge-' ? -hw : hw - 0.15;
      if (rec.ridgeAxis !== 'd') g.translate(off, 0, 0);
      else g.translate(0, 0, off);
      const wall = new THREE.Mesh(g, postMat.clone());
      wall.userData.part = true;
      group.add(wall);
      const we = new THREE.LineSegments(
        new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: 0x1c2733 }));
      we.userData.part = true;
      group.add(we);
    }
  } else {
    const geo = wallsGeometry(rec);
    const glassy = rec.type === 'glass';
    const mat = new THREE.MeshStandardMaterial({
      color, roughness: glassy ? 0.15 : 0.85, metalness: glassy ? 0.4 : 0.0, emissive,
    });
    if (rec.faceTex) {                 // elevation crop stretched on the panel
      mat.map = getTex(rec.faceTex, true);
      mat.color.setHex(0xffffff);
    } else if (rec.wallTex) {
      if (rec.flat) meterUV(geo, 'wall');
      mat.map = getTex(rec.wallTex);
      mat.color.setHex(0xffffff);
    }
    const walls = new THREE.Mesh(geo, mat);
    walls.userData.part = true;
    group.add(walls);
    const wallEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(walls.geometry),
      new THREE.LineBasicMaterial({ color: 0x1c2733 }));
    wallEdges.userData.part = true;
    group.add(wallEdges);
  }

  if (!rec.flat) {
    const roofColor = new THREE.Color(color).multiplyScalar(0.72);
    const roofGeo = roofGeometry(rec);
    const roofMat = new THREE.MeshStandardMaterial({
      color: roofColor, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide, emissive,
    });
    if (rec.roofTex) {
      meterUV(roofGeo, 'roof');
      roofMat.map = getTex(rec.roofTex);
      roofMat.color.setHex(0xffffff);
    }
    const roof = new THREE.Mesh(roofGeo, roofMat);
    roof.userData.part = true;
    group.add(roof);
    const roofEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(roof.geometry, 10),
      new THREE.LineBasicMaterial({ color: 0x1c2733 }));
    roofEdges.userData.part = true;
    group.add(roofEdges);
  }
  for (const child of group.children) {
    if (child.isMesh && child.userData.part) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  }
  if (group.userData.ghost) {          // groundwork stage: the cabin to come, see-through
    for (const child of group.children) {
      if (!child.userData.part) continue;
      child.material.transparent = true;
      child.material.opacity = child.isMesh ? 0.18 : 0.45;
      child.material.depthWrite = false;
      child.castShadow = child.receiveShadow = false;
    }
  }
}

function makeBuildingGroup(rec) {
  const m = terrainMeta;
  const group = new THREE.Group();
  group.userData = { rec, isBuilding: true, label: null, selected: false };
  group.position.set(rec.cE - m.originE, rec.base, m.originN - rec.cN);
  group.rotation.y = THREE.MathUtils.degToRad(rec.angleDeg);
  rebuildBuilding(group);
  buildingsGroup.add(group);
  return group;
}

async function addBuildings() {
  const bust = `?t=${Date.now()}`;      // building data must never be stale
  let list = null;
  const edited = await fetch(`web/buildings_edited.json${bust}`);
  if (edited.ok) {
    list = await edited.json();
    buildingsSource = 'edited';
  } else {
    list = await (await fetch(`web/buildings.json${bust}`)).json();
  }
  try {
    // new-build concept records; skip ids already present (saved edits)
    const have = new Set(list.map(b => String(b.id)));
    const nb = await fetch(`web/newbuild.json${bust}`);
    if (nb.ok) for (const b of await nb.json()) {
      if (b.variant && !variantList.some(v => v.key === b.variant)) {
        variantList.push({ key: b.variant, label: b.variantLabel ?? b.variant });
      }
      if (!have.has(String(b.id))) list.push(b);
    }
  } catch { /* optional */ }
  if (!variantList.some(v => v.key === newVariant)) newVariant = variantList[0]?.key ?? null;
  const sel = document.getElementById('nbsel');
  sel.innerHTML = '';
  for (const v of variantList) {
    const o = document.createElement('option');
    o.value = v.key;
    o.textContent = v.label;
    sel.appendChild(o);
  }
  if (newVariant) sel.value = newVariant;
  for (const b of list) makeBuildingGroup(normalizeRec(b));
  applyStage();
  return list.length;
}

// show the site at the current stage: today's buildings, the groundwork
// (concrete only, the cabin optionally as a ghost) or the selected design
function applyStage() {
  for (const group of buildingsGroup.children) {
    const rec = group.userData.rec;
    const id = String(rec.id);
    let ghost = false;
    if (REPLACED_IDS.has(id)) group.visible = stage === 'today';
    else if (id.startsWith('newbuild:')) {
      const inDesign = newVariant !== null && (rec.variant == null || rec.variant === newVariant);
      if (stage === 'today' || !inDesign) group.visible = false;
      else if (stage === 'cabin' || rec.type === 'slab') group.visible = true;
      else { group.visible = ghostOn; ghost = true; }
    }
    if (Boolean(group.userData.ghost) !== ghost) {
      group.userData.ghost = ghost;
      rebuildBuilding(group);
    }
  }
  if (selected && (!selected.visible || selected.userData.ghost)) select(null);
  for (const b of document.querySelectorAll('#stagebtns button')) {
    b.style.background = b.dataset.stage === stage ? '#3c6ea5' : '';
  }
  document.getElementById('gwpanel').style.display = stage === 'ground' ? '' : 'none';
  if (terrainMat) terrainMat.userData.uniforms.uBare.value = stage === 'today' ? 0 : 1;
  document.body.classList.toggle('ground', stage === 'ground');
  // reflect the view in the URL so it can be linked
  const url = new URL(location);
  url.searchParams.set('new', newVariant ?? 'off');
  url.searchParams.set('stage', stage);
  if (stage === 'ground' && ghostOn) url.searchParams.set('ghost', '1');
  else url.searchParams.delete('ghost');
  history.replaceState(null, '', url);
}

// ------------------------------------------------------- groundwork panel
// blasting and material quantities for the visible design's concrete, live
// from the scene so moved or resized slabs update the numbers

function liveRec(group) {
  const m = terrainMeta, rec = group.userData.rec;
  return {
    ...rec,
    cE: group.position.x + m.originE, cN: m.originN - group.position.z,
    w: rec.w * group.scale.x, d: rec.d * group.scale.z,
    base: group.position.y, ridge: rec.ridge * group.scale.y,
    angleDeg: THREE.MathUtils.radToDeg(group.rotation.y),
  };
}

const fmt = (x, dp = 0) => x.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const lvl = y => `${y >= 0 ? '+' : '−'}${Math.abs(y).toFixed(2)}`;

function updateGroundPanel() {
  const panel = document.getElementById('gwpanel');
  if (stage !== 'ground' || !terrainMeta) return;
  const live = buildingsGroup.children.filter(g => g.visible && !g.userData.ghost);
  const recs = designRecords(live.map(liveRec), newVariant);
  const old = buildingsGroup.children
    .filter(g => REPLACED_IDS.has(String(g.userData.rec.id))).map(liveRec);
  const gw = computeGroundwork(recs, heightAt, old);
  const label = variantList.find(v => v.key === newVariant)?.label ?? newVariant;
  if (!gw) { panel.innerHTML = `<b>Groundwork</b> · ${label}<br>no concrete records`; return; }
  const T = gw.total;
  const rows = gw.elements.map(e => {
    const level = e.role === 'bunker' ? `floor ${lvl(e.floor)}`
      : e.role === 'level' ? `level ${lvl(e.top)}` : `top ${lvl(e.top)}`;
    return `<tr><td>${e.name}</td><td class="nw">${e.w.toFixed(2)} × ${e.d.toFixed(2)}</td>` +
      `<td class="nw">${level}</td><td class="n">${fmt(e.cut)} m³</td></tr>`;
  }).join('');
  const bunker = gw.elements.find(e => e.role === 'bunker');
  panel.innerHTML =
    `<div class="gwhead" title="collapse / expand"><b>Groundwork</b> · ${label}</div>` +
    `<div class="gwsum">${fmt(T.cut)} m³ rock out · concrete ~${fmt(T.concrete)} m³</div>` +
    `<table><tr><th></th><th>m</th><th>NN2000</th><th class="n">rock out</th></tr>${rows}` +
    `<tr class="tot"><td>Total rock out (solid)</td><td></td><td></td><td class="n">${fmt(T.cut)} m³</td></tr></table>` +
    `<div>≈ ${fmt(T.loose)} m³ blasted · ${fmt(T.tonnes)} t · ~${T.loads} truck loads · deepest cut ${T.maxDepth.toFixed(1)} m</div>` +
    `<div class="warn">${fmt(T.cutUnmeasured)} m³ of it lies under today's cabin and deck, ` +
    `where the LiDAR saw no ground: estimated, not measured.</div>` +
    `<div>Back in: concrete ~${fmt(T.concrete)} m³ · EPS ${fmt(T.insulation)} m³ · ` +
    `crushed stone ${fmt(T.levelling + T.fill)} m³ · drainage stone ${fmt(T.backfill)} m³</div>` +
    (bunker ? `<div>Bunker clear headroom ${bunker.headroom.toFixed(2)} m (floor ${lvl(bunker.floor)}, ` +
      `terrace ${lvl(bunker.terrace)}, ${bunker.roofT} m roof slab)</div>` : '') +
    `<div class="gwfoot"><button id="ghost">ghost cabin: ${ghostOn ? 'on' : 'off'}</button> ` +
    `<a href="groundwork.html?design=${encodeURIComponent(newVariant)}" target="_blank">spec sheet ↗</a> · ` +
    `<a href="groundwork.html" target="_blank">all designs</a></div>`;
  panel.querySelector('.gwhead').addEventListener('click', () => panel.classList.toggle('collapsed'));
  document.getElementById('ghost').addEventListener('click', () => {
    ghostOn = !ghostOn;
    applyStage();
    updateGroundPanel();
    refreshAllLabels();
  });
}

// -------------------------------------------------- terrain excavation

// Carve the terrain down to each building's base inside its wall footprint,
// with a smoothstep-graded falloff outward so the cut blends into the
// slope instead of a vertical cliff. Two kinds of carving: excavation (the
// new build's concrete, terraform pads) is real and is drawn as blasted rock
// or fill; the rest only seats today's buildings on the terrain model (the
// LiDAR ground under a roof is interpolated) and stays photo-textured.
const EXC_FALLOFF = 1.5;    // m, graded transition beyond building cuts
const SLAB_FALLOFF = 0.6;   // m, concrete slabs/rooms cut nearly vertical
const PAD_FALLOFF = 6.0;    // m, wide smooth auto-leveling around terraform pads
// flush sides (rec.flush, per side [w+, w-, d+, d-]): no working space and no
// falloff outside the wall - the cut ramps up over this width inside the wall
// line, hidden under the concrete, so the rock meets the wall
const FLUSH_IN = 0.3;
// existing buildings that sit on natural ground - never carve under them
const NO_CUT_IDS = new Set(['936839961', '936840733']);   // boathouse, annex
function applyExcavation() {
  if (!terrainGeo) return;
  const G = terrainGrid, nx = G.nx;
  const pos = terrainGeo.attributes.position;
  const arr = pos.array;
  const gwAttr = terrainGeo.attributes.aGw;
  const gw = gwAttr.array;
  const prev = carveBox;
  if (prev) {                           // back to the original terrain
    for (let i = prev[0]; i <= prev[1]; i++) {
      for (let k = i * nx + prev[2]; k <= i * nx + prev[3]; k++) {
        arr[k * 3 + 1] = originalHeights[k];
        gw[k * 2] = gw[k * 2 + 1] = 0;
        carveSrc[k] = 0;
      }
    }
  }
  let box = null;
  if (excavateOn) {
    // terraform pads first (they raise AND lower), buildings cut afterwards
    const ordered = [...buildingsGroup.children].sort((a, b) =>
      (a.userData.rec.type === 'pad' ? 0 : 1) - (b.userData.rec.type === 'pad' ? 0 : 1));
    for (const group of ordered) {
      const rec = group.userData.rec;
      const isPad = rec.type === 'pad';
      const R = isPad ? PAD_FALLOFF : (rec.type === 'slab' ? SLAB_FALLOFF : EXC_FALLOFF);
      if (!group.visible) continue;     // hidden variant (old/new build toggle)
      if (group.userData.ghost) continue;   // the cabin to come sits on its slab
      if (rec.open) continue;           // outdoor roofs keep the natural ground
      if (rec.noCut) continue;          // e.g. stepped cabins: their slabs cut
      if (NO_CUT_IDS.has(String(rec.id))) continue;   // sits on natural ground
      const real = isPad || String(rec.id).startsWith('newbuild:');
      const ov = rec.flat ? 0 : rec.overhang;
      const cx = group.position.x, cz = group.position.z;
      // concrete is blasted out to the working space beyond its edges, as
      // the groundwork quantities assume (js/groundwork.js); half a grid
      // cell more so the edge vertices are inside
      const ws = rec.type === 'slab' ? ASSUMPTIONS.workingSpace : 0;
      const half = Math.max(spacingAt(G.xs, cx), spacingAt(G.zs, cz)) / 2;
      const sw = Math.max((rec.w * group.scale.x) / 2 - ov, 0.2);
      const sd = Math.max((rec.d * group.scale.z) / 2 - ov, 0.2);
      const base = group.position.y;
      const top = base + rec.ridge * group.scale.y;
      const cos = Math.cos(group.rotation.y), sin = Math.sin(group.rotation.y);
      const ce = rec.cutExt;            // extra cut extent per local side [w+, w-, d+, d-]
      const fl = Array.isArray(rec.flush) ? rec.flush : [0, 0, 0, 0];
      const flush = fl.some(Boolean);
      // per side: where the full-depth cut ends, and the falloff beyond it
      const ext = [0, 1, 2, 3].map(k => Math.max(0.1, fl[k] ? (k < 2 ? sw : sd) - FLUSH_IN
                                                     : (k < 2 ? sw : sd) + ws + half + ce[k]));
      const fall = fl.map(f => (f ? FLUSH_IN : R));
      const [up, um, vp, vm] = ext;
      const r = Math.hypot(Math.max(up, um) + R, Math.max(vp, vm) + R);
      const j0 = cellOf(G.xs, cx - r), j1 = Math.min(nx - 1, cellOf(G.xs, cx + r) + 1);
      const i0 = cellOf(G.zs, cz - r), i1 = Math.min(G.nz - 1, cellOf(G.zs, cz + r) + 1);
      box = box ? [Math.min(box[0], i0), Math.max(box[1], i1), Math.min(box[2], j0), Math.max(box[3], j1)]
                : [i0, i1, j0, j1];
      for (let i = i0; i <= i1; i++) {
        const dz = G.zs[i] - cz;
        for (let j = j0; j <= j1; j++) {
          const dx = G.xs[j] - cx;
          const u = dx * cos - dz * sin;
          const v = dx * sin + dz * cos;
          const du = u > up ? (u - up) / fall[0] : u < -um ? (-um - u) / fall[1] : 0;
          const dv = v > vp ? (v - vp) / fall[2] : v < -vm ? (-vm - v) / fall[3] : 0;
          const t = Math.hypot(du, dv);
          if (t > 1) continue;
          const kk = i * nx + j;
          const s = t * t * (3 - 2 * t);                 // smoothstep
          let target = base + (originalHeights[kk] - base) * s;
          // under the concrete next to a flush side, never above its top
          if (flush && Math.abs(u) < sw && Math.abs(v) < sd) target = Math.min(target, top);
          if (isPad) {                                    // cut and fill
            arr[kk * 3 + 1] = target;
            carveSrc[kk] = 1;
          } else if (arr[kk * 3 + 1] > target) {
            arr[kk * 3 + 1] = target;
            carveSrc[kk] = real ? 1 : 2;
          }
        }
      }
    }
    if (box) {                          // rock out / fill in, for the shader
      for (let i = box[0]; i <= box[1]; i++) {
        for (let k = i * nx + box[2]; k <= i * nx + box[3]; k++) {
          if (carveSrc[k] !== 1) continue;
          const d = originalHeights[k] - arr[k * 3 + 1];
          if (d > 0) gw[k * 2] = d; else gw[k * 2 + 1] = -d;
        }
      }
    }
  }
  carveBox = box;
  // normals and GPU upload only for the rows the old and new carve touched
  const dirty = prev && box ? [Math.min(prev[0], box[0]), Math.max(prev[1], box[1]),
                               Math.min(prev[2], box[2]), Math.max(prev[3], box[3])] : (prev ?? box);
  if (dirty) {
    const i0 = Math.max(0, dirty[0] - 1), i1 = Math.min(G.nz - 1, dirty[1] + 1);
    gridNormals(G, arr, terrainGeo.attributes.normal.array, i0, i1, dirty[2] - 1, dirty[3] + 1);
    for (const [attr, size] of [[pos, 3], [terrainGeo.attributes.normal, 3], [gwAttr, 2]]) {
      attr.addUpdateRange(i0 * nx * size, (i1 - i0 + 1) * nx * size);
      attr.needsUpdate = true;
    }
    const index = terrainGeo.index;           // re-split the squares to the new heights
    gridIndices(G, arr, index.array, i0, i1 - 1, dirty[2] - 1, dirty[3]);
    index.addUpdateRange(i0 * (nx - 1) * 6, (i1 - i0) * (nx - 1) * 6);
    index.needsUpdate = true;
  }
  updateGroundPanel();
}

// -------------------------------------------------- dimension labels

const labelGroup = new THREE.Group();
scene.add(labelGroup);

function labelText(group) {
  const rec = group.userData.rec;
  const w = rec.w * group.scale.x;
  const d = rec.d * group.scale.z;
  if (rec.flat) return `${w.toFixed(1)} × ${d.toFixed(1)} m · h ${(rec.ridge * group.scale.y).toFixed(1)}`;
  const pitch = pitchDeg(rec, group.scale.y, group.scale.x, group.scale.z);
  return `${w.toFixed(1)} × ${d.toFixed(1)} m · ridge ${(rec.ridge * group.scale.y).toFixed(1)}` +
         ` · eave ${(rec.eave * group.scale.y).toFixed(1)} · ${pitch.toFixed(0)}°`;
}

function positionLabel(group) {
  const s = group.userData.label;
  if (s) {
    s.position.set(group.position.x,
      group.position.y + group.userData.rec.ridge * group.scale.y + 1.2,
      group.position.z);
  }
}

function textSprite(text, color, h = 1.3) {
  const c = document.createElement('canvas');
  let ctx = c.getContext('2d');
  ctx.font = '600 30px system-ui, sans-serif';
  c.width = Math.ceil(ctx.measureText(text).width) + 28;
  c.height = 48;
  ctx = c.getContext('2d');
  ctx.font = '600 30px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(8, 18, 30, 0.78)';
  ctx.beginPath();
  ctx.roundRect(0, 0, c.width, c.height, 10);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 14, c.height / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, depthTest: false, transparent: true,
  }));
  sprite.renderOrder = 10;
  sprite.scale.set(h * c.width / c.height, h, 1);
  return sprite;
}

function refreshLabel(group) {
  const old = group.userData.label;
  if (old) {
    labelGroup.remove(old);
    old.material.map.dispose();
    old.material.dispose();
    group.userData.label = null;
  }
  if (!labelsOn || !group.userData.rec.onParcel || !group.visible) return;
  const sprite = textSprite(labelText(group), '#ffe95c');
  group.userData.label = sprite;
  labelGroup.add(sprite);
  positionLabel(group);
}

function refreshAllLabels() {
  for (const g of buildingsGroup.children) refreshLabel(g);
}

// ------------------------------------------------------- selection / editing

const tc = new TransformControls(camera, renderer.domElement);
tc.setSize(0.8);
tc.setSpace('local');     // gizmo axes follow the building's rotation
scene.add(tc);

// ridge handle: the roof-angle gizmo — drag vertically to change the pitch
const ridgeHandle = new THREE.Mesh(
  new THREE.SphereGeometry(0.35, 20, 14),
  new THREE.MeshBasicMaterial({ color: 0xffe95c, depthTest: false, transparent: true, opacity: 0.95 }));
ridgeHandle.renderOrder = 11;
ridgeHandle.userData.isHandle = true;
const tcRoof = new TransformControls(camera, renderer.domElement);
tcRoof.setSize(0.55);
tcRoof.showX = false;
tcRoof.showZ = false;
scene.add(tcRoof);

let selected = null;
const raycaster = new THREE.Raycaster();
const downPos = new THREE.Vector2();

function setEmissive(group, on) {
  group.userData.selected = on;
  for (const child of group.children) {
    if (child.isMesh && child.userData.part) child.material.emissive.setHex(on ? 0x2a4d10 : 0x000000);
  }
}

function attachRoofGizmo(group) {
  const rec = group.userData.rec;
  if (rec.flat) {
    tcRoof.detach();
    ridgeHandle.removeFromParent();
    return;
  }
  ridgeHandle.position.set(rec.mono ? -(rec.w / 2 - rec.overhang) : 0, rec.ridge, 0);
  group.add(ridgeHandle);
  tcRoof.attach(ridgeHandle);
}

function select(group) {
  if (selected) setEmissive(selected, false);
  selected = group;
  if (group) {
    setEmissive(group, true);
    tc.attach(group);
    attachRoofGizmo(group);
  } else {
    tc.detach();
    tcRoof.detach();
    ridgeHandle.removeFromParent();
  }
  updateSelInfo();
}

function updateSelInfo() {
  document.getElementById('editrow').style.display = selected ? '' : 'none';
  if (!selected) {
    selInfo.textContent = 'click a building to select · m: measure (snaps to corners) · t/r/s: mode · g: gable · e/E: eave · o/O: overhang · d: duplicate · del: remove';
    return;
  }
  const r = selected.userData.rec;
  document.getElementById('in_w').value = (r.w * selected.scale.x).toFixed(2);
  document.getElementById('in_d').value = (r.d * selected.scale.z).toFixed(2);
  document.getElementById('in_eave').value = (r.eave * selected.scale.y).toFixed(2);
  document.getElementById('in_ridge').value = (r.ridge * selected.scale.y).toFixed(2);
  document.getElementById('in_ang').value = THREE.MathUtils.radToDeg(selected.rotation.y).toFixed(1);
  for (let i = 0; i < 4; i++) {
    document.getElementById(`in_ce${i}`).value = r.cutExt[i].toFixed(1);
  }
  const m = terrainMeta;
  const rec = selected.userData.rec;
  const e = (selected.position.x + m.originE).toFixed(1);
  const n = (m.originN - selected.position.z).toFixed(1);
  const dims = labelText(selected);
  const roof = rec.flat ? '' : ` · overhang ${rec.overhang.toFixed(2)}`;
  selInfo.textContent =
    `#${rec.id} ${rec.type}${rec.onParcel ? ' (on parcel)' : ''} · ${dims}${roof} · ` +
    `E ${e} N ${n} · ${THREE.MathUtils.radToDeg(selected.rotation.y).toFixed(0)}°`;
}

function setMode(mode) {
  tc.setMode(mode);
  const rot = mode === 'rotate';        // buildings only rotate about the vertical axis
  tc.showX = !rot;
  tc.showZ = !rot;
  tc.showY = true;
  for (const [id, m] of [['mode_t', 'translate'], ['mode_r', 'rotate'], ['mode_s', 'scale']]) {
    document.getElementById(id).style.background = m === mode ? '#3c6ea5' : '';
  }
}
setMode('translate');
document.getElementById('mode_t').addEventListener('click', () => setMode('translate'));
document.getElementById('mode_r').addEventListener('click', () => setMode('rotate'));
document.getElementById('mode_s').addEventListener('click', () => setMode('scale'));
document.getElementById('in_ang').addEventListener('change', e => {
  if (!selected) return;
  const v = parseFloat(e.target.value);
  if (!Number.isFinite(v)) { updateSelInfo(); return; }
  selected.rotation.y = THREE.MathUtils.degToRad(v);
  applyExcavation();
  refreshLabel(selected);
  updateSelInfo();
  markDirty();
});

tc.addEventListener('dragging-changed', e => {
  controls.enabled = !e.value;
  if (!e.value) {                       // drag finished
    if (tc.mode === 'scale' && selected) {   // bake scale into the parameters
      const rec = selected.userData.rec;
      rec.w = Math.max(rec.w * selected.scale.x, 0.5);
      rec.d = Math.max(rec.d * selected.scale.z, 0.5);
      rec.eave = Math.max(rec.eave * selected.scale.y, 0.3);
      rec.ridge = Math.max(rec.ridge * selected.scale.y, rec.eave + (rec.flat ? 0 : 0.1));
      selected.scale.set(1, 1, 1);
      rebuildBuilding(selected);
      attachRoofGizmo(selected);
    }
    applyExcavation();
    if (selected) refreshLabel(selected);
  }
});
tc.addEventListener('objectChange', () => {
  markDirty();
  updateSelInfo();
  if (selected) {
    refreshLabel(selected);             // live measurements while adjusting
  }
});

tcRoof.addEventListener('dragging-changed', e => { controls.enabled = !e.value; });
tcRoof.addEventListener('objectChange', () => {
  if (!selected) return;
  const rec = selected.userData.rec;
  const span = rec.mono ? rec.w : (rec.ridgeAxis === 'd' ? rec.w : rec.d) / 2;
  rec.ridge = THREE.MathUtils.clamp(ridgeHandle.position.y, rec.eave + 0.1, rec.eave + span * 1.8);
  ridgeHandle.position.set(rec.mono ? -(rec.w / 2 - rec.overhang) : 0, rec.ridge, 0);
  rebuildBuilding(selected);
  refreshLabel(selected);
  updateSelInfo();
  markDirty();
});

// ------------------------------------------------------------- measure tool
// point-to-point ruler: click two points to read the true 3D distance,
// independent of the stored w/d parameters. Clicks SNAP to the nearest
// building corner, building edge or parcel-boundary point within SNAP_PX of
// the cursor, falling back to the raw surface hit, so facade-to-facade and
// corner-to-boundary readings are exact instead of eyeballed. Hold Shift to
// take a free surface point.
const SNAP_PX = 16;              // snap radius in screen pixels
const SNAP_BONUS = { corner: 10, boundary: 5, edge: 0, surface: 0 };  // priority
const measure = {
  on: false, pts: [], kinds: [], markers: new THREE.Group(),
  line: null, hover: null, hoverLine: null, label: null, snapOff: false,
};
scene.add(measure.markers);
const snapCache = new WeakMap();   // group -> {corners, edges, center, radius}

function snapData(group) {
  let d = snapCache.get(group);
  if (d) return d;
  const corners = [], edges = [], seen = new Set();
  const box = new THREE.Box3();
  for (const child of group.children) {
    if (!child.isLineSegments || !child.userData.part) continue;
    const pos = child.geometry.getAttribute('position');
    for (let i = 0; i + 1 < pos.count; i += 2) {
      const a = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(child.matrix);
      const b = new THREE.Vector3().fromBufferAttribute(pos, i + 1).applyMatrix4(child.matrix);
      edges.push([a, b]);
      box.expandByPoint(a); box.expandByPoint(b);
      for (const v of [a, b]) {
        const k = `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
        if (!seen.has(k)) { seen.add(k); corners.push(v); }
      }
    }
  }
  const sphere = box.isEmpty() ? null : box.getBoundingSphere(new THREE.Sphere());
  d = { corners, edges, sphere };
  snapCache.set(group, d);
  return d;
}

function toScreen(v) {
  const p = v.clone().project(camera);
  if (p.z > 1) return null;                       // behind the camera
  return new THREE.Vector2((p.x + 1) / 2 * window.innerWidth,
                           (1 - p.y) / 2 * window.innerHeight);
}

// nearest building corner / edge / boundary point to the cursor, else the
// raw surface hit. Returns {point, kind, id}.
const _segPt = new THREE.Vector3(), _rayPt = new THREE.Vector3();

function snapCandidate(px, fallback) {
  if (measure.snapOff) return fallback;
  const ray = raycaster.ray;
  let best = null;
  const consider = (p, kind, id) => {
    const sp = toScreen(p);
    if (!sp) return;
    const dpx = sp.distanceTo(px);
    if (dpx > SNAP_PX) return;
    const score = dpx - SNAP_BONUS[kind];
    const cam = camera.position.distanceTo(p);
    if (!best || score < best.score - 0.01 ||
        (Math.abs(score - best.score) <= 0.01 && cam < best.cam)) {
      best = { point: p.clone(), kind, id, score, cam };
    }
  };
  for (const g of buildingsGroup.children) {
    if (!g.visible) continue;
    g.updateMatrixWorld();
    const d = snapData(g);
    if (!d.sphere) continue;
    const c = d.sphere.center.clone().applyMatrix4(g.matrixWorld);
    const scl = Math.max(g.scale.x, g.scale.y, g.scale.z);
    if (ray.distanceToPoint(c) > d.sphere.radius * scl + 2) continue;   // cheap reject
    const id = g.userData.rec.id;
    for (const v of d.corners) consider(v.clone().applyMatrix4(g.matrixWorld), 'corner', id);
    for (const [a, b] of d.edges) {
      const p0 = a.clone().applyMatrix4(g.matrixWorld);
      const p1 = b.clone().applyMatrix4(g.matrixWorld);
      ray.distanceSqToSegment(p0, p1, _rayPt, _segPt);
      consider(_segPt, 'edge', id);
    }
  }
  for (const path of parcelPaths) {
    for (let i = 0; i + 1 < path.length; i++) {
      if (ray.distanceSqToSegment(path[i], path[i + 1], _rayPt, _segPt) > 900) continue;
      consider(_segPt, 'boundary', 'parcel 437/109');
    }
  }
  return best ? { point: best.point, kind: best.kind, id: best.id } : fallback;
}

function setMeasure(on) {
  measure.on = on;
  document.getElementById('measure').textContent = `measure: ${on ? 'on' : 'off'}`;
  document.getElementById('measure').style.background = on ? '#3c6ea5' : '';
  clearMeasure();
  if (on) { select(null); showMeasure(); }
  else updateSelInfo();
}

function disposeObj(o, parent) {
  if (!o) return;
  parent.remove(o);
  o.geometry?.dispose();
  o.material?.map?.dispose();
  o.material?.dispose();
}

function clearMeasure() {
  measure.pts.length = 0;
  measure.kinds.length = 0;
  for (const m of [...measure.markers.children]) disposeObj(m, measure.markers);
  disposeObj(measure.line, scene); measure.line = null;
  disposeObj(measure.label, scene); measure.label = null;
  clearHover();
}

function clearHover() {
  disposeObj(measure.hover, scene); measure.hover = null;
  disposeObj(measure.hoverLine, scene); measure.hoverLine = null;
}

const SNAP_COLOR = { corner: 0x5cff8f, edge: 0x5cd6ff, boundary: 0xffe95c, surface: 0xff5c5c };

function marker(p, kind, radius) {
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 16, 12),
    new THREE.MeshBasicMaterial({ color: SNAP_COLOR[kind], depthTest: false }));
  dot.renderOrder = 12;
  dot.position.copy(p);
  return dot;
}

function segment(a, b, color, dashed) {
  const g = new THREE.BufferGeometry().setFromPoints([a, b]);
  const mat = dashed
    ? new THREE.LineDashedMaterial({ color, depthTest: false, dashSize: 0.6, gapSize: 0.4 })
    : new THREE.LineBasicMaterial({ color, depthTest: false });
  const line = new THREE.Line(g, mat);
  if (dashed) line.computeLineDistances();
  line.renderOrder = 12;
  return line;
}

// live preview under the cursor: the snap marker, and while the first point
// is down, the provisional span and its length
function hoverMeasure(px) {
  clearHover();
  if (!measure.on || measure.pts.length >= 2) { showMeasure(); return; }
  const hit = pickPoint(px);
  if (!hit) { showMeasure(); return; }
  measure.hover = marker(hit.point, hit.kind, 0.12);
  scene.add(measure.hover);
  if (measure.pts.length === 1) {
    measure.hoverLine = segment(measure.pts[0], hit.point, 0xff5c5c, true);
    scene.add(measure.hoverLine);
  }
  showMeasure(hit);
}

function measurePoint(hit) {
  if (measure.pts.length === 1 && measure.pts[0].distanceTo(hit.point) < 0.02) return;  // dbl-click echo
  if (measure.pts.length >= 2) clearMeasure();                                          // third click restarts
  measure.pts.push(hit.point.clone());
  measure.kinds.push(hit);
  measure.markers.add(marker(hit.point, hit.kind, 0.14));
  if (measure.pts.length === 2) {
    clearHover();
    measure.line = segment(measure.pts[0], measure.pts[1], 0xff5c5c, false);
    scene.add(measure.line);
    const [a, b] = measure.pts;
    measure.label = textSprite(`${a.distanceTo(b).toFixed(2)} m`, '#ff9c9c', 1.1);
    measure.label.position.lerpVectors(a, b, 0.5).y += 0.8;
    scene.add(measure.label);
  }
  showMeasure();
}

const KIND_TEXT = {
  corner: 'corner', edge: 'edge', boundary: 'parcel boundary', surface: 'surface',
};

function showMeasure(hover) {
  const shift = measure.snapOff ? ' · snap off (shift)' : '';
  if (measure.pts.length === 0) {
    const at = hover ? ` · at ${KIND_TEXT[hover.kind]}${hover.id ? ` of ${hover.id}` : ''}` : '';
    selInfo.textContent = `measure: click the first point${at}${shift}`;
    return;
  }
  if (measure.pts.length === 1) {
    const a = measure.pts[0];
    if (!hover) { selInfo.textContent = `measure: click the second point${shift}`; return; }
    const b = hover.point;
    selInfo.textContent =
      `measure: ${a.distanceTo(b).toFixed(2)} m · horizontal ` +
      `${Math.hypot(a.x - b.x, a.z - b.z).toFixed(2)} · vertical ` +
      `${Math.abs(a.y - b.y).toFixed(2)} · to ${KIND_TEXT[hover.kind]}` +
      `${hover.id ? ` of ${hover.id}` : ''}${shift}`;
    return;
  }
  const [a, b] = measure.pts;
  const from = measure.kinds[0], to = measure.kinds[1];
  selInfo.textContent =
    `measure: ${a.distanceTo(b).toFixed(2)} m · horizontal ` +
    `${Math.hypot(a.x - b.x, a.z - b.z).toFixed(2)} · vertical ` +
    `${Math.abs(a.y - b.y).toFixed(2)} · ${KIND_TEXT[from.kind]} → ${KIND_TEXT[to.kind]}` +
    ' · click to start over';
}

// current (excavated) terrain height in scene coordinates, bilinear over the
// mesh's own vertices - so it follows the carved ground, not the raw DTM
function surfaceY(x, z) {
  if (!terrainGeo) return null;
  return gridHeight(terrainGrid, terrainGeo.attributes.position.array, x, z);
}

// where the cursor ray meets the ground. Marching the heightmap costs a few
// microseconds; raycasting the 1200x1200 terrain mesh would cost ~100 ms and
// the hover preview runs on every pointer move.
const _march = new THREE.Vector3();

function terrainRayPoint(ray) {
  const STEP = 0.5, MAX = 900;
  let prevD = 0, prevAbove = null;
  for (let d = 0.5; d < MAX; d += STEP) {
    _march.copy(ray.origin).addScaledVector(ray.direction, d);
    const y = surfaceY(_march.x, _march.z);
    if (y == null) { prevAbove = null; prevD = d; continue; }
    const above = _march.y > y;
    if (prevAbove === true && !above) {                    // crossed the ground
      let lo = prevD, hi = d;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        _march.copy(ray.origin).addScaledVector(ray.direction, mid);
        const ym = surfaceY(_march.x, _march.z);
        if (ym == null) break;
        if (_march.y > ym) lo = mid; else hi = mid;
      }
      return _march.copy(ray.origin).addScaledVector(ray.direction, (lo + hi) / 2).clone();
    }
    prevAbove = above; prevD = d;
  }
  return null;
}

// surface hit under the cursor, snapped to a corner/edge/boundary if one is
// close enough on screen
function pickPoint(px) {
  const ndc = new THREE.Vector2((px.x / window.innerWidth) * 2 - 1,
                                -(px.y / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  let fallback = null;
  for (const h of raycaster.intersectObjects(buildingsGroup.children, true)) {
    if (h.object.userData.isHandle) continue;
    let o = h.object;
    while (o && !o.userData.isBuilding) o = o.parent;
    if (!o || !o.visible || o.userData.ghost) continue;    // hidden variant / ghost
    fallback = { point: h.point.clone(), kind: 'surface', id: o.userData.rec.id, dist: h.distance };
    break;
  }
  const ground = terrainRayPoint(raycaster.ray);
  if (ground) {
    const gd = raycaster.ray.origin.distanceTo(ground);
    if (!fallback || gd < fallback.dist) {
      fallback = { point: ground, kind: 'surface', id: 'terrain', dist: gd };
    }
  }
  return snapCandidate(px, fallback);
}

renderer.domElement.addEventListener('pointerdown', e => downPos.set(e.clientX, e.clientY));
renderer.domElement.addEventListener('pointermove', e => {
  if (!measure.on || walker.on) return;
  measure.snapOff = e.shiftKey;
  hoverMeasure(new THREE.Vector2(e.clientX, e.clientY));
});
renderer.domElement.addEventListener('pointerleave', () => {
  if (measure.on) { clearHover(); showMeasure(); }
});
renderer.domElement.addEventListener('pointerup', e => {
  if (walker.on) return;                                                  // walking
  if (tc.dragging || tc.axis || tcRoof.dragging || tcRoof.axis) return;   // gizmo interaction
  if (downPos.distanceTo(new THREE.Vector2(e.clientX, e.clientY)) > 5) return; // orbit drag
  const ndc = new THREE.Vector2(
    (e.clientX / window.innerWidth) * 2 - 1,
    -(e.clientY / window.innerHeight) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  if (measure.on) {
    measure.snapOff = e.shiftKey;
    const hit = pickPoint(new THREE.Vector2(e.clientX, e.clientY));
    if (hit) measurePoint(hit);
    return;
  }
  const hits = raycaster.intersectObjects(buildingsGroup.children, true);
  let group = null;
  for (const h of hits) {
    if (h.object.userData.isHandle) return;   // clicked the roof gizmo
    let o = h.object;
    while (o && !o.userData.isBuilding) o = o.parent;
    if (o && o.visible && !o.userData.ghost) { group = o; break; }
  }
  select(group);
});

// double-click terrain or a building to move the orbit point there
renderer.domElement.addEventListener('dblclick', e => {
  if (walker.on || measure.on) return;
  const ndc = new THREE.Vector2(
    (e.clientX / window.innerWidth) * 2 - 1,
    -(e.clientY / window.innerHeight) * 2 + 1,
  );
  raycaster.setFromCamera(ndc, camera);
  let best = terrainRayPoint(raycaster.ray);
  for (const h of raycaster.intersectObjects(buildingsGroup.children, true)) {
    if (h.object.userData.isHandle) continue;
    let o = h.object;
    while (o && !o.userData.isBuilding) o = o.parent;
    if (!o || !o.visible || o.userData.ghost) continue;   // hidden variant / ghost
    if (!best || h.distance < raycaster.ray.origin.distanceTo(best)) best = h.point;
    break;
  }
  if (best) controls.target.copy(best);
});

// ---------------------------------------------------- cursor height readout
// the NN2000 height under the pointer, and for blasted ground how deep the
// cut is; ground only - buildings are measured with the measure tool
const cursorEl = document.getElementById('cursor');
let cursorPx = null;
renderer.domElement.addEventListener('pointermove', e => {
  if (!cursorPx) requestAnimationFrame(updateCursor);
  cursorPx = new THREE.Vector2(e.clientX, e.clientY);
});
renderer.domElement.addEventListener('pointerleave', () => { cursorEl.textContent = ''; });
function updateCursor() {
  const px = cursorPx;
  cursorPx = null;
  if (!px || !terrainGeo || walker.on || gizmoDragging()) return;
  raycaster.setFromCamera(new THREE.Vector2((px.x / window.innerWidth) * 2 - 1,
                                            -(px.y / window.innerHeight) * 2 + 1), camera);
  const p = terrainRayPoint(raycaster.ray);
  if (!p) { cursorEl.textContent = ''; return; }
  const m = terrainMeta;
  const e = p.x + m.originE, n = m.originN - p.z;
  const cut = heightAt(e, n) - p.y;
  cursorEl.textContent = `ground ${lvl(p.y)} NN2000` +
    (cut > 0.05 ? ` · ${cut.toFixed(2)} m below today's terrain` : cut < -0.05 ? ` · ${(-cut).toFixed(2)} m fill` : '') +
    ` · E ${e.toFixed(1)} N ${n.toFixed(1)}`;
}
function gizmoDragging() { return tc.dragging || tcRoof.dragging; }

// ------------------------------------------------------------- walk mode
// first-person view 1.7 m above the feet of a 1.8 m character; the figure
// stays behind as a scale reference when leaving walk mode
const walker = {
  on: false, yaw: 0, pitch: 0, foot: 0,
  pos: new THREE.Vector3(), keys: new Set(),
  movePtr: null, moveStart: null, moveVec: { x: 0, y: 0 },
  lookPtr: null, lastLook: null,
};
const person = new THREE.Group();
{
  const pmat = new THREE.MeshStandardMaterial({ color: 0xd9534f, roughness: 0.7 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 1.4, 12), pmat);
  body.position.y = 0.75;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), pmat);
  head.position.y = 1.63;
  person.add(body, head);
  person.visible = false;
  person.traverse(o => { if (o.isMesh) o.castShadow = true; });
  scene.add(person);
}

function terrainYAt(x, z) {          // like surfaceY, clamped to the grid edge
  if (!terrainGeo) return 0;
  const { xs, zs, nx, nz } = terrainGrid;
  return surfaceY(THREE.MathUtils.clamp(x, xs[0], xs[nx - 1]), THREE.MathUtils.clamp(z, zs[0], zs[nz - 1]));
}

// walkable floor: terrain, plus tops of flat boxes (decks, slabs) that are
// within stepping height of the current feet
function floorAt(x, z, prevFoot) {
  let f = terrainYAt(x, z);
  for (const g of buildingsGroup.children) {
    const rec = g.userData.rec;
    if (!g.visible || !rec.flat || g.userData.ghost) continue;
    const cos = Math.cos(g.rotation.y), sin = Math.sin(g.rotation.y);
    const dx = x - g.position.x, dz = z - g.position.z;
    const u = dx * cos - dz * sin, v = dx * sin + dz * cos;
    if (Math.abs(u) <= (rec.w * g.scale.x) / 2 && Math.abs(v) <= (rec.d * g.scale.z) / 2) {
      const top = g.position.y + rec.ridge * g.scale.y;
      if (top <= prevFoot + 0.55 && top > f) f = top;
    }
  }
  return f;
}

function setWalk(on) {
  walker.on = on;
  document.getElementById('walk').textContent = `walk: ${on ? 'on' : 'off'}`;
  controls.enabled = !on;
  if (on) {
    select(null);
    walker.pos.set(controls.target.x, 0, controls.target.z);
    walker.foot = floorAt(walker.pos.x, walker.pos.z, Infinity);
    const d = new THREE.Vector3();
    camera.getWorldDirection(d);
    walker.yaw = Math.atan2(-d.x, -d.z);
    walker.pitch = 0;
    person.visible = false;
  } else {
    walker.keys.clear();
    walker.moveVec.x = walker.moveVec.y = 0;
    person.position.set(walker.pos.x, walker.foot, walker.pos.z);
    person.visible = true;
    controls.target.set(walker.pos.x, walker.foot + 1.2, walker.pos.z);
    camera.position.set(walker.pos.x + 9, walker.foot + 7, walker.pos.z + 9);
    camera.rotation.set(0, 0, 0);
  }
}

renderer.domElement.addEventListener('pointerdown', e => {
  if (!walker.on) return;
  if (e.pointerType === 'touch' && e.clientX < window.innerWidth * 0.35 && walker.movePtr === null) {
    walker.movePtr = e.pointerId;                 // virtual joystick (left)
    walker.moveStart = { x: e.clientX, y: e.clientY };
  } else if (walker.lookPtr === null) {
    walker.lookPtr = e.pointerId;
    walker.lastLook = { x: e.clientX, y: e.clientY };
  }
});
window.addEventListener('pointermove', e => {
  if (!walker.on) return;
  if (e.pointerId === walker.movePtr) {
    walker.moveVec.x = THREE.MathUtils.clamp((e.clientX - walker.moveStart.x) / 60, -1, 1);
    walker.moveVec.y = THREE.MathUtils.clamp((e.clientY - walker.moveStart.y) / 60, -1, 1);
  } else if (e.pointerId === walker.lookPtr) {
    walker.yaw -= (e.clientX - walker.lastLook.x) * 0.005;
    walker.pitch = THREE.MathUtils.clamp(
      walker.pitch - (e.clientY - walker.lastLook.y) * 0.005, -1.35, 1.35);
    walker.lastLook = { x: e.clientX, y: e.clientY };
  }
});
window.addEventListener('pointerup', e => {
  if (e.pointerId === walker.movePtr) {
    walker.movePtr = null;
    walker.moveVec.x = walker.moveVec.y = 0;
  }
  if (e.pointerId === walker.lookPtr) walker.lookPtr = null;
});
window.addEventListener('keyup', e => {
  walker.keys.delete(e.code);
  if (e.key === 'Shift' && measure.on) { measure.snapOff = false; showMeasure(); }
});

let customCount = 0;
let dirty = false;

function markDirty() {
  dirty = true;
  document.getElementById('save').textContent = 'save*';
}

// every record field is carried through (textures, facade crops, anything a
// generator adds later); only the placement and the edited dimensions are
// taken from the live scene
function serialize() {
  const m = terrainMeta;
  return buildingsGroup.children.map(group => {
    const rec = group.userData.rec;
    return {
      ...rec,
      cE: +(group.position.x + m.originE).toFixed(2),
      cN: +(m.originN - group.position.z).toFixed(2),
      w: +rec.w.toFixed(2),
      d: +rec.d.toFixed(2),
      angleDeg: +THREE.MathUtils.radToDeg(group.rotation.y).toFixed(1),
      base: +group.position.y.toFixed(2),
      height: +rec.ridge.toFixed(2),
      eave: +rec.eave.toFixed(2),
      ridge: +rec.ridge.toFixed(2),
      pitchDeg: +pitchDeg(rec).toFixed(1),
      overhang: +rec.overhang.toFixed(2),
    };
  });
}

async function save() {
  const btn = document.getElementById('save');
  try {
    const res = await fetch('api/save', { method: 'POST', body: JSON.stringify(serialize()) });
    if (!res.ok) throw new Error((await res.json()).error ?? res.status);
    dirty = false;
    buildingsSource = 'edited';
    btn.textContent = 'saved ✓';
    setTimeout(() => { btn.textContent = dirty ? 'save*' : 'save'; }, 1500);
  } catch (err) {
    // no save server (e.g. static hosting) — download the JSON instead
    console.warn('save API unavailable, downloading instead', err);
    const blob = new Blob([JSON.stringify(serialize(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'buildings_edited.json';
    a.click();
    URL.revokeObjectURL(a.href);
    dirty = false;
    btn.textContent = 'downloaded ↓';
    setTimeout(() => { btn.textContent = dirty ? 'save*' : 'save'; }, 2500);
  }
}

function duplicateSelected() {
  if (!selected) return;
  const m = terrainMeta;
  const rec = structuredClone(selected.userData.rec);
  rec.id = `custom:${++customCount}:${rec.id}`;
  rec.footprint = [];
  rec.cE = selected.position.x + m.originE + 3;
  rec.cN = m.originN - selected.position.z - 3;
  rec.base = selected.position.y;
  rec.angleDeg = THREE.MathUtils.radToDeg(selected.rotation.y);
  const group = makeBuildingGroup(rec);
  refreshLabel(group);
  applyExcavation();
  select(group);
  markDirty();
}

function nudgeOverhang(delta) {
  if (!selected || selected.userData.rec.flat) return;
  const rec = selected.userData.rec;
  rec.overhang = THREE.MathUtils.clamp(rec.overhang + delta, 0, 1.5);
  rebuildBuilding(selected);
  applyExcavation();
  refreshLabel(selected);
  updateSelInfo();
  markDirty();
}

function nudgeEave(delta) {
  if (!selected || selected.userData.rec.flat) return;
  const rec = selected.userData.rec;
  rec.eave = THREE.MathUtils.clamp(rec.eave + delta, 0.3, rec.ridge - 0.1);
  rebuildBuilding(selected);
  refreshLabel(selected);
  updateSelInfo();
  markDirty();
}

function toggleGable() {
  if (!selected) return;
  const rec = selected.userData.rec;
  if (rec.type === 'deck' || rec.mono) return;
  if (rec.flat) {
    rec.flat = false;
    rec.ridgeAxis = rec.w >= rec.d ? 'w' : 'd';
    const span = (rec.ridgeAxis === 'd' ? rec.w : rec.d) / 2;
    rec.eave = rec.ridge;                              // old box top becomes the eave
    rec.ridge = rec.eave + span * Math.tan(THREE.MathUtils.degToRad(25));
    if (!rec.overhang) rec.overhang = 0.4;
  } else {
    rec.flat = true;
    rec.eave = rec.ridge;
  }
  rebuildBuilding(selected);
  attachRoofGizmo(selected);
  applyExcavation();
  refreshLabel(selected);
  updateSelInfo();
  markDirty();
}

// numeric editing of the selected building's dimensions
function bindDim(id, apply) {
  document.getElementById(id).addEventListener('change', e => {
    if (!selected) return;
    const v = parseFloat(e.target.value);
    if (!Number.isFinite(v)) { updateSelInfo(); return; }
    selected.scale.set(1, 1, 1);          // typed values are absolute
    apply(selected.userData.rec, v);
    rebuildBuilding(selected);
    attachRoofGizmo(selected);
    applyExcavation();
    refreshLabel(selected);
    updateSelInfo();
    markDirty();
  });
}
bindDim('in_w', (r, v) => { r.w = Math.max(v, 0.5); });
bindDim('in_d', (r, v) => { r.d = Math.max(v, 0.5); });
bindDim('in_eave', (r, v) => {
  if (r.flat) { r.eave = r.ridge = Math.max(v, 0.2); }
  else r.eave = Math.min(Math.max(v, 0.3), r.ridge - 0.1);
});
bindDim('in_ridge', (r, v) => {
  if (r.flat) { r.eave = r.ridge = Math.max(v, 0.2); }
  else r.ridge = Math.max(v, r.eave + 0.1);
});
for (let i = 0; i < 4; i++) {
  bindDim(`in_ce${i}`, (r, v) => { r.cutExt[i] = v; });   // negative shrinks the cut
}

window.addEventListener('keydown', e => {
  // typing in a field, or a focused dropdown (type-to-select would also
  // switch the design: 'm' -> Mjuken, 'd' -> Drømmehytten)
  if (e.target.closest?.('input, select, textarea, [contenteditable]')) return;
  if (walker.on) {
    if (e.key === 'Escape') { setWalk(false); return; }
    walker.keys.add(e.code);
    if (e.code.startsWith('Arrow')) e.preventDefault();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); return; }
  if (e.key === 'Shift' && measure.on) { measure.snapOff = true; showMeasure(); return; }
  if (e.key === 'm') { setMeasure(!measure.on); return; }
  if (e.key === 'Escape' && measure.on) { setMeasure(false); return; }
  if (e.key === 't') setMode('translate');
  if (e.key === 'r') setMode('rotate');
  if (e.key === 's') setMode('scale');
  if (e.key === 'd') duplicateSelected();
  if (e.key === 'g') toggleGable();
  if (e.key === 'o') nudgeOverhang(-0.05);
  if (e.key === 'O') nudgeOverhang(0.05);
  if (e.key === 'e') nudgeEave(-0.1);
  if (e.key === 'E') nudgeEave(0.1);
  if (e.key === 'Escape') select(null);
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
    const dead = selected;
    select(null);
    dead.userData.rec.onParcel = false;   // drop its label
    refreshLabel(dead);
    buildingsGroup.remove(dead);
    applyExcavation();
    markDirty();
  }
});

document.getElementById('save').addEventListener('click', save);
document.getElementById('walk').addEventListener('click', () => setWalk(!walker.on));
document.getElementById('measure').addEventListener('click', () => setMeasure(!measure.on));

// terraform pad: level the ground to the pad's base elevation (cut + fill)
document.getElementById('addpad').addEventListener('click', () => {
  const m = terrainMeta;
  if (!m) return;
  let n = 1;
  const ids = new Set(buildingsGroup.children.map(g => String(g.userData.rec.id)));
  while (ids.has(`custom:pad:${n}`)) n++;
  const x = controls.target.x, z = controls.target.z;
  const rec = normalizeRec({
    id: `custom:pad:${n}`, type: 'pad', onParcel: false,
    cE: +(x + m.originE).toFixed(2), cN: +(m.originN - z).toFixed(2),
    w: 6, d: 6, angleDeg: 0, base: +terrainYAt(x, z).toFixed(2),
    height: 0.05, flat: true, eave: 0.05, ridge: 0.05, ridgeAxis: 'w',
    pitchDeg: 0, overhang: 0,
  });
  const group = makeBuildingGroup(rec);
  applyExcavation();
  select(group);
  setMode('translate');
  markDirty();
});

document.getElementById('reset').addEventListener('click', async () => {
  if (!confirm('Discard all edits and reload the generated buildings?')) return;
  try { await fetch('api/save', { method: 'DELETE' }); } catch { /* static hosting */ }
  location.reload();
});

document.getElementById('excav').addEventListener('click', e => {
  excavateOn = !excavateOn;
  e.target.textContent = `terrain cut: ${excavateOn ? 'on' : 'off'}`;
  applyExcavation();
});

document.getElementById('sun').addEventListener('click', e => {
  sunSimOn = !sunSimOn;
  e.target.textContent = `sun: ${sunSimOn ? 'on' : 'off'}`;
  document.getElementById('sunctl').style.display = sunSimOn ? '' : 'none';
  updateSun();
});
document.getElementById('sunmonth').addEventListener('input', e => {
  sunMonth = +e.target.value;
  updateSun();
});
document.getElementById('sunhour').addEventListener('input', e => {
  sunHour = +e.target.value;
  updateSun();
});

function setStage(s) {
  stage = s;
  applyStage();
  applyExcavation();
  refreshAllLabels();
}
for (const b of document.querySelectorAll('#stagebtns button')) {
  b.addEventListener('click', () => { setStage(b.dataset.stage); b.blur(); });
}
document.getElementById('nbsel').addEventListener('change', e => {
  newVariant = e.target.value;
  e.target.blur();                    // hand the keyboard shortcuts back
  setStage(stage === 'today' ? 'cabin' : stage);   // picking a design shows it
});

document.getElementById('contours').addEventListener('click', e => {
  contoursOn = !contoursOn;
  e.target.textContent = `contours: ${contoursOn ? 'on' : 'off'}`;
  if (terrainMat) terrainMat.userData.uniforms.uContours.value = contoursOn ? 1 : 0;
  const url = new URL(location);
  if (contoursOn) url.searchParams.set('contours', 'on'); else url.searchParams.delete('contours');
  history.replaceState(null, '', url);
  e.target.blur();
});

document.getElementById('labels').addEventListener('click', e => {
  labelsOn = !labelsOn;
  e.target.textContent = `labels: ${labelsOn ? 'on' : 'off'}`;
  refreshAllLabels();
});

window.addEventListener('beforeunload', e => {
  if (dirty) e.preventDefault();
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  if (walker.on && terrainMeta) {
    let f = 0, s = 0;
    const k = walker.keys;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) s -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) s += 1;
    f += -walker.moveVec.y;
    s += walker.moveVec.x;
    if (f || s) {
      const sp = 3.0 * dt / Math.max(1, Math.hypot(f, s));
      const sy = Math.sin(walker.yaw), cy = Math.cos(walker.yaw);
      walker.pos.x += (-sy * f + cy * s) * sp;
      walker.pos.z += (-cy * f - sy * s) * sp;
    }
    const fl = floorAt(walker.pos.x, walker.pos.z, walker.foot);
    walker.foot += (fl - walker.foot) * Math.min(1, dt * 10);
    camera.position.set(walker.pos.x, walker.foot + 1.7, walker.pos.z);
    camera.rotation.set(walker.pitch, walker.yaw, 0, 'YXZ');
  } else {
    controls.update();
  }
  sky.mesh.position.copy(camera.position);
  renderer.render(scene, camera);
});

try {
  await buildTerrain();
  addWater();
  await addParcel();
  const nb = await addBuildings();
  applyExcavation();
  refreshAllLabels();
  updateSelInfo();
  status.textContent =
    (terrainMeta.site ? `terrain 0.25 m on site, ${terrainMeta.res}–1 m around · `
                      : `terrain ${terrainMeta.cols}×${terrainMeta.rows} @ ${terrainMeta.res} m · `) +
    `${nb} buildings (${buildingsSource}, orange = on parcel)`;
  if (q.get('walk') === '1') setWalk(true);
} catch (err) {
  const desc = err?.message ?? `${err?.type ?? 'unknown'} on ${err?.target?.src ?? err?.target?.tagName ?? '?'}`;
  status.textContent = `error: ${desc}`;
  console.error('load failed:', desc, err);
  throw err;
}
