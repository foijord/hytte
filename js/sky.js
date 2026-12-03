import * as THREE from 'three';

// Daylight that follows the simulated sun: a sky dome (zenith-to-horizon
// gradient, sun disc and glow), the haze/fog colour (= the horizon, so the
// far sea melts into the sky) and the colour and strength of the sun and
// ambient light, all keyed by the sun's elevation.

// sun elevation (deg) -> colours (sRGB hex) and light intensities
const KEYS = [
  [-12, { zenith: 0x0a1220, horizon: 0x151f30, sun: 0x000000, hemiSky: 0x2a3a58, hemiGround: 0x14161c, hemi: 0.5, sunI: 0 }],
  [-5, { zenith: 0x17233d, horizon: 0x4a4a64, sun: 0x000000, hemiSky: 0x46557a, hemiGround: 0x22232a, hemi: 0.8, sunI: 0 }],
  [-1, { zenith: 0x2a3f68, horizon: 0xc98a6a, sun: 0xff7a3a, hemiSky: 0x7782a6, hemiGround: 0x3e352d, hemi: 1.2, sunI: 0 }],
  [3, { zenith: 0x35558c, horizon: 0xe8b48a, sun: 0xffa060, hemiSky: 0x93a5c8, hemiGround: 0x5c4e3e, hemi: 1.6, sunI: 1.3 }],
  [10, { zenith: 0x3d66a6, horizon: 0xe6cdb0, sun: 0xffd2a0, hemiSky: 0xafc4e0, hemiGround: 0x74644f, hemi: 1.8, sunI: 2.1 }],
  [25, { zenith: 0x4677bb, horizon: 0xc4d8ea, sun: 0xfff0dc, hemiSky: 0xc2d7f0, hemiGround: 0x837160, hemi: 1.9, sunI: 2.5 }],
  [60, { zenith: 0x3d70b8, horizon: 0xc8dcee, sun: 0xfff6ea, hemiSky: 0xc6daf2, hemiGround: 0x857364, hemi: 2.0, sunI: 2.6 }],
];

const COLOR_KEYS = ['zenith', 'horizon', 'sun', 'hemiSky', 'hemiGround'];
const toLinear = KEYS.map(([el, k]) => [el, {
  ...k, ...Object.fromEntries(COLOR_KEYS.map(c => [c, new THREE.Color(k[c])])),
}]);

// palette at a sun elevation in degrees (linear colours, fresh objects)
export function daylight(elDeg) {
  let a = toLinear[0], b = toLinear[toLinear.length - 1];
  for (let i = 0; i < toLinear.length - 1; i++) {
    if (elDeg >= toLinear[i][0] && elDeg <= toLinear[i + 1][0]) { a = toLinear[i]; b = toLinear[i + 1]; break; }
  }
  const t = b[0] === a[0] ? 0 : THREE.MathUtils.clamp((elDeg - a[0]) / (b[0] - a[0]), 0, 1);
  const out = {};
  for (const c of COLOR_KEYS) out[c] = a[1][c].clone().lerp(b[1][c], t);
  out.hemi = THREE.MathUtils.lerp(a[1].hemi, b[1].hemi, t);
  out.sunI = THREE.MathUtils.lerp(a[1].sunI, b[1].sunI, t);
  return out;
}

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const FRAG = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSun;
uniform vec3 uSunDir;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(h, 0.5));
  float s = max(dot(d, uSunDir), 0.0);
  float above = smoothstep(-0.02, 0.01, uSunDir.y);
  col += uSun * (smoothstep(0.99985, 0.99996, s) * 12.0 * above
               + pow(s, 10.0) * 0.45 * (1.0 - 0.6 * h)
               + pow(s, 2.0) * 0.08);
  if (d.y < 0.0) col = uHorizon;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// the dome is drawn first, untouched by depth; the render loop keeps it
// centred on the camera
export function createSky() {
  const uniforms = {
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uSun: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  };
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(100, 48, 24),
    new THREE.ShaderMaterial({
      uniforms, vertexShader: VERT, fragmentShader: FRAG,
      side: THREE.BackSide, depthTest: false, depthWrite: false, fog: false,
    }),
  );
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;
  return {
    mesh,
    // palette from daylight(); sunDir: unit vector toward the sun
    set(p, sunDir) {
      uniforms.uZenith.value.copy(p.zenith);
      uniforms.uHorizon.value.copy(p.horizon);
      uniforms.uSun.value.copy(p.sun);
      uniforms.uSunDir.value.copy(sunDir).normalize();
    },
  };
}
