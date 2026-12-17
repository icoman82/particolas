// Diabinho explodido: carrega as 7 peças e controla o quanto elas se separam.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const HEAD = new Set(['cabeca', 'preto_cabeca', 'branco_cabeca']);

export async function mountDiabinho(canvas, opt = {}) {
  const o = { url: './landing/assets/diabinho-partes.glb', explode: 0, follow: true, yaw: -0.35, lift: 26, turn: Math.PI * 0.3, spread: 9, light: 'dark', ...opt };
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 1, 2000);
  scene.add(new THREE.HemisphereLight(o.light === 'dark' ? 0xbfc6d6 : 0xffffff, o.light === 'dark' ? 0x1a1d24 : 0xb9bcc4, o.light === 'dark' ? 1.4 : 1.8));
  const key = new THREE.DirectionalLight(0xffffff, 2.6); key.position.set(-120, 220, 180); scene.add(key);
  const rim = new THREE.DirectionalLight(0x9db4ff, o.light === 'dark' ? 1.6 : 0.6); rim.position.set(160, 80, -200); scene.add(rim);

  const gltf = await new GLTFLoader().loadAsync(o.url);
  const root = gltf.scene;
  const box = new THREE.Box3().setFromObject(root);
  const c = box.getCenter(new THREE.Vector3());
  root.position.sub(c); // centraliza na origem
  const pivot = new THREE.Group(); pivot.add(root); scene.add(pivot);
  const head = new THREE.Group(); root.add(head);
  const parts = [];
  const neckY = 36 - c.y;
  const meshes = []; root.traverse((x) => x.isMesh && meshes.push(x));
  for (const m of meshes) {
    root.attach(m);
    m.geometry.computeBoundingBox();
    const pc = m.geometry.boundingBox.getCenter(new THREE.Vector3());
    const isHead = HEAD.has(m.name);
    if (isHead) head.attach(m);
    const inlay = !['corpo', 'cabeca'].includes(m.name);
    // incrustações saem para fora, a partir do eixo do boneco
    const dir = new THREE.Vector3(pc.x, 0, pc.z); if (dir.lengthSq() < 1) dir.set(0, 0, 1); dir.normalize();
    if (m.name === 'cinza') dir.set(0, -0.2, 1).normalize();
    parts.push({ m, base: m.position.clone(), dir, inlay, isHead });
    m.material.roughness = 0.5;
  }
  head.userData.base = head.position.clone();

  const size = box.getSize(new THREE.Vector3());
  const fit = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const dist = (size.y * (o.zoom ?? 1.45)) / (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.min(1, camera.aspect * 0.9);
    camera.position.set(0, size.y * 0.2, dist);
    camera.lookAt(0, size.y * 0.14, 0);
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(fit).observe(canvas); fit();

  const state = { explode: o.explode, target: o.explode, mx: 0, my: 0, sx: 0, sy: 0 };
  if (o.follow) addEventListener('pointermove', (e) => { state.mx = (e.clientX / innerWidth) * 2 - 1; state.my = (e.clientY / innerHeight) * 2 - 1; });
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function apply(e) {
    const s = e * e * (3 - 2 * e);
    head.position.set(0, o.lift * s, 0);
    head.rotation.y = o.turn * s; // desrosqueia
    for (const p of parts) if (p.inlay) p.m.position.copy(p.base).addScaledVector(p.dir, o.spread * s);
  }
  const anchors = { neck: new THREE.Vector3(0, neckY, 0), top: new THREE.Vector3(0, box.max.y - c.y, 0) };
  function project(v) {
    const w = v.clone(); root.localToWorld(w); w.project(camera);
    return { x: (w.x * 0.5 + 0.5) * canvas.clientWidth, y: (-w.y * 0.5 + 0.5) * canvas.clientHeight };
  }
  let raf;
  function frame() {
    const k = reduce ? 1 : 0.08;
    state.explode += (state.target - state.explode) * k;
    state.sx += (state.mx - state.sx) * 0.06; state.sy += (state.my - state.sy) * 0.06;
    pivot.rotation.y = o.yaw + state.sx * 0.45;
    pivot.rotation.x = state.sy * 0.12;
    apply(state.explode);
    renderer.render(scene, camera);
    o.onFrame?.(state, project, anchors, head);
    raf = requestAnimationFrame(frame);
  }
  frame();
  return {
    set explode(v) { state.target = Math.max(0, Math.min(1, v)); },
    get explode() { return state.explode; },
    head, project, anchors, stop: () => cancelAnimationFrame(raf),
  };
}
