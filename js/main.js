// STEEL HORIZON — combate mech con estética CRT.
// Dos modos independientes: TÁCTICO (vista cenital) y CABINA (primera persona).
import * as THREE from 'three';
import { createCRT } from './crt.js';
import { buildWorld, heightAt, BOUND, WORLD, waterLevel, ZONES, TIMES, HEAT } from './world.js';
import { buildMech, buildTank, buildTruck, animateMech } from './models.js';
import { buildHangar } from './hangar.js';
import { WEAPONS, CHASSIS, MOUNTS, MOUNT_NAME, SLOT_NAME, HEATSINK_PER_TON, chassisById, optionsFor, usedTons, stats, defaultConfig, defaultGroup } from './data.js';
import { C, txt, frame, drawDamage, drawRadar, drawWeapons, drawHeat, brackets } from './hud.js';
import { initAudio, sfx, setHum } from './audio.js';

// ---------------------------------------------------------------- render
const VH = 480;                       // líneas virtuales del CRT
let VW = 854;
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);
document.getElementById('boot')?.remove();

const rt = new THREE.WebGLRenderTarget(VW, VH, { type: THREE.HalfFloatType, depthBuffer: true });
rt.texture.minFilter = THREE.LinearFilter;
const hudCanvas = document.createElement('canvas');
const g = hudCanvas.getContext('2d');
const hudTex = new THREE.CanvasTexture(hudCanvas);
hudTex.minFilter = THREE.LinearFilter;
hudTex.colorSpace = THREE.NoColorSpace;
const crt = createCRT(renderer);
crt.uniforms.tScene.value = rt.texture;
crt.uniforms.tHud.value = hudTex;

const scene = new THREE.Scene();
const FOV_TOP = 40;
const camera = new THREE.PerspectiveCamera(FOV_TOP, 16 / 9, 0.05, 1400);
scene.add(camera);
// cámara del mapa estratégico: ortográfica y cenital (norte arriba)
const mapCam = new THREE.OrthographicCamera(-100, 100, 100, -100, 1, 2000);
mapCam.up.set(0, 0, -1);
scene.add(mapCam);
let world = buildWorld(scene, 'desierto', 'dusk');
function ensureWorld(zone, time) {
  if (world.zone === zone && world.time === time) return;
  world.dispose();
  world = buildWorld(scene, zone, time);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  VW = Math.round(VH * w / h);
  rt.setSize(VW, VH);
  hudCanvas.width = VW; hudCanvas.height = VH;
  hudTex.dispose();
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  crt.uniforms.uRes.value.set(VW, VH);
  crt.uniforms.uOut.value.set(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
}
window.addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- datos
const SECTIONS = ['LA', 'LT', 'CT', 'RT', 'RA', 'LEGS'];
const SEC_NAME = { LA: 'BRAZO IZQ', LT: 'TORSO IZQ', CT: 'TORSO CEN', RT: 'TORSO DER', RA: 'BRAZO DER', LEGS: 'PIERNAS' };

// ---------------------------------------------------------------- estado
const state = {
  screen: 'menu',     // menu | hangar | play | pause | dead
  mode: 'top',        // vista táctica (única)
  palette: 0,
  wave: 0, score: 0, kills: 0,
  waveTimer: 0, time: 0,
  shake: 0, flash: 0, staticN: 0,
  msgs: [],
  zoom: 260,          // altura fija de la cámara táctica (apertura máxima)
  input: 'mouse',     // keys | mouse (último dispositivo usado para apuntar)
  track: false,       // seguimiento automático del blanco (R); por defecto apunta el ratón
  aimDist: 120,
  menuSel: 0,
  training: false, trainArmed: false, showLessons: true, lessons: null, respawns: [],
  target: null,
  aim: new THREE.Vector3(),
  hitDirs: [],
};
let entities = [];
let player = null;
const projectiles = [], beams = [], particles = [];

const keys = {};
const mouse = { x: 0.5, y: 0.5, ndc: new THREE.Vector2(), b: [false, false, false] };

// ---------------------------------------------------------------- utilidades
const V = () => new THREE.Vector3();
const _v1 = V(), _v2 = V(), _v3 = V();
const ray = new THREE.Ray();
const raycaster = new THREE.Raycaster();
const wrap = (a) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
const clamp = THREE.MathUtils.clamp;
const yawTo = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z));
const fwd = (yaw, out = V()) => out.set(-Math.sin(yaw), 0, -Math.cos(yaw));
const center = (e, out = V()) => out.set(e.pos.x, e.pos.y + e.centerH, e.pos.z);
// oyente: el mech pilotado o, en el mapa estratégico, el centro de la vista
const listener = () => (mapView() ? _vL.set(state.strat.cam.x, 0, state.strat.cam.z) : player ? player.pos : null);
const _vL = V();
const volAt = (p) => { const l = listener(); return l ? clamp(1 - Math.hypot(p.x - l.x, p.z - l.z) / (mapView() ? 380 : 420), 0, 1) : 0.5; };
const mapView = () => !!state.strat && state.strat.view === 'map' && state.screen !== 'menu' && state.screen !== 'hangar';
function msg(text, color = C.main, dur = 3) {
  state.msgs.push({ text, color, t: dur, dur });
  // como máximo 4 mensajes temporales en pantalla
  const temp = state.msgs.filter(m => m.dur < 99);
  if (temp.length > 4) state.msgs.splice(state.msgs.indexOf(temp[0]), 1);
}

// ---------------------------------------------------------------- entidades
function createMech(o) {
  const sc = o.scale ?? 1;
  const model = buildMech(o.colors, { loadout: o.loadout, scale: sc });
  scene.add(model.root);
  return {
    kind: 'mech', name: o.name, model, isPlayer: !!o.isPlayer, scale: sc, team: o.team ?? (o.isPlayer ? 'A' : 'B'),
    pos: V(), heading: 0, torsoYaw: 0, pitch: 0, throttle: 0, speed: 0,
    maxSpeed: o.maxSpeed, baseSpeed: o.maxSpeed, turnRate: o.turnRate, heat: 0, dissip: o.dissip ?? 6,
    armor: { ...o.armor }, maxArmor: { ...o.armor },
    weapons: o.weapons.map(w => ({ ...w, def: WEAPONS[w.def], cd: Math.random() })),
    alive: true, phase: 0, lastStep: 0, radius: 4 * sc, centerH: 7.2 * sc, hitR: 4.6 * sc, shutdown: 0, deadT: 0,
    // propulsores: jump = potencia relativa del chasis (0 = sin propulsores)
    jump: o.jump ?? 0, jumpFuel: 1, jumpBurn: 1 / (1.4 + 0.8 * (o.jump ?? 0)), jumpThrust: 30 + 10 * (o.jump ?? 0),
    airborne: false, vy: 0, jetting: false,
    ai: o.ai ? { range: o.ai.range, skill: o.ai.skill, t: 2, strafe: Math.random() < 0.5 ? 1 : -1, fireT: 1.5, stuck: 0, avoid: 0 } : null,
    value: o.value ?? 100, chId: o.chId,
  };
}

// Construye un mech a partir de un chasis y su configuración de armas
function mechFromChassis(ch, cfg, o = {}) {
  const loadout = {};
  for (const m of MOUNTS) loadout[m] = cfg[m]?.w ?? null;
  const st = stats(ch, cfg);
  const armor = {};
  for (const k in ch.armor) armor[k] = Math.round(ch.armor[k] * (o.armorMult ?? 1));
  return createMech({
    isPlayer: o.isPlayer, team: o.team, name: o.name ?? ch.name, jump: ch.jump, colors: o.colors ?? ch.colors, scale: ch.scale, loadout,
    maxSpeed: ch.maxSpeed * (o.speedMult ?? 1), turnRate: ch.turnRate, dissip: st.dissip, armor,
    weapons: MOUNTS.filter(m => cfg[m]?.w).map(m => ({ def: cfg[m].w, mount: m, sec: m, group: cfg[m].g })),
    ai: o.ai, value: o.value, chId: ch.id,
  });
}
const quickCfg = (obj) => Object.fromEntries(MOUNTS.map(m => [m, { w: obj[m] ?? null, g: defaultGroup(obj[m]) }]));

function createTank(o) {
  const model = buildTank(o.colors);
  scene.add(model.root);
  return {
    kind: 'tank', name: 'TANQUE', model, isPlayer: false, team: 'B',
    pos: V(), heading: 0, torsoYaw: 0, pitch: 0, throttle: 0, speed: 0,
    maxSpeed: 9, turnRate: 0.9, heat: 0, dissip: 10,
    armor: { CT: o.armor ?? 22 }, maxArmor: { CT: o.armor ?? 22 },
    weapons: [{ def: WEAPONS.cannon, mount: 'main', sec: 'CT', group: 0, cd: 1 + Math.random() * 2 }],
    alive: true, radius: 3.6, centerH: 2.2, shutdown: 0, deadT: 0,
    ai: { range: 140, skill: 0.6, t: 2, strafe: 1, fireT: 2, stuck: 0, avoid: 0 },
    value: 40,
  };
}

function newPlayer() {
  const ch = chassisById(hangar.chassis);
  return mechFromChassis(ch, cfgFor(ch), { isPlayer: true });
}
const ENEMY_COLORS = [
  { base: 0x8a3a2a, dark: 0x2a1c18, accent: 0xd0c040, glass: 0xff6040 },
  { base: 0x4a5a6a, dark: 0x1c2228, accent: 0xd04040, glass: 0xff6040 },
  { base: 0x3a3a3e, dark: 0x141416, accent: 0xff5020, glass: 0xff3020 },
];
const ENEMY_TYPES = {
  light: { ch: 'halcon', name: 'CHACAL', colors: 0, armorMult: 0.66, speedMult: 0.86, value: 100,
    cfg: { LA: 'laserS', RT: 'laser' }, ai: { range: 90, skill: 0.55 } },
  medium: { ch: 'centinela', name: 'MERODEADOR', colors: 1, armorMult: 0.72, speedMult: 0.72, value: 160,
    cfg: { LA: 'laser', LT: 'lrm6', RA: 'ppc' }, ai: { range: 170, skill: 0.75 } },
  heavy: { ch: 'titan', name: 'COLOSO', colors: 2, armorMult: 0.6, speedMult: 0.9, value: 250,
    cfg: { LA: 'laserL', LT: 'lrm6', RT: 'srm4', RA: 'ac5' }, ai: { range: 140, skill: 0.7 } },
};
function enemyMech(type) {
  const t = ENEMY_TYPES[type];
  return mechFromChassis(chassisById(t.ch), quickCfg(t.cfg), {
    name: t.name, colors: ENEMY_COLORS[t.colors], armorMult: t.armorMult, speedMult: t.speedMult, value: t.value, ai: t.ai,
  });
}

function placeFree(e, x, z) {
  for (let tries = 0; tries < 60; tries++) {
    const dry = heightAt(x, z) > waterLevel() + 0.8;
    const free = dry && !world.obstacles.some(o => o.alive &&
      x > o.box.min.x - e.radius - 2 && x < o.box.max.x + e.radius + 2 &&
      z > o.box.min.z - e.radius - 2 && z < o.box.max.z + e.radius + 2);
    if (free) break;
    const r = 20 + tries * 4;
    x += (Math.random() - 0.5) * r; z += (Math.random() - 0.5) * r;
  }
  e.pos.set(clamp(x, -BOUND, BOUND), 0, clamp(z, -BOUND, BOUND));
  e.pos.y = heightAt(e.pos.x, e.pos.z);
}

function clearWorld() {
  for (const p of pods) scene.remove(p.mesh);
  pods.length = 0;
  if (state.battle) {
    for (const p of state.battle.points || []) scene.remove(p.beacon.group);
    if (state.battle.extractBeacon) scene.remove(state.battle.extractBeacon.group);
  }
  state.battle = null; state.ejected = false; state.ejectHold = 0; state.strat = null;
  if (state.headlight) { scene.remove(state.headlight, state.headlight.target); state.headlight.dispose(); state.headlight = null; }
  for (const e of entities) scene.remove(e.model.root);
  entities = [];
  for (const arr of [projectiles, beams, particles]) { for (const p of arr) scene.remove(p.mesh); arr.length = 0; }
}

function startGame(mode) {
  initAudio();
  sfx.powerup();
  clearWorld();
  state.mode = 'top';
  state.score = 0; state.kills = 0; state.msgs = [];
  state.target = null; state.hitDirs = [];
  ensureWorld(hangar.zone, hangar.time);
  player = newPlayer();
  if (world.headlights) {
    // focos del mech para la noche (se colocan cada frame en la cabina)
    const sl = new THREE.SpotLight(0xfff0d0, 900, 220, 0.45, 0.55, 1.3);
    scene.add(sl, sl.target);
    state.headlight = sl;
  }
  placeFree(player, 0, 0);
  entities.push(player);
  state.screen = 'play';
  applyMode();
  state.thermal = false;
  if (world.time === 'night') setTimeout(() => msg('VISIBILIDAD NOCTURNA — PULSE V PARA VISIÓN TÉRMICA', C.warn, 5), 1200);
  state.battle = null;
  if (state.training) startTraining();
  else startBattle();
  state.track = false; state.input = 'mouse'; state.aimDist = 120; state.fireState = 'NOTARGET';
}

function applyMode() {
  if (player) player.model.root.visible = true;
  camera.fov = FOV_TOP;
  camera.near = 1;
  camera.updateProjectionMatrix();
  setHum(0.015);
}

// ---------------------------------------------------------------- trazado y daño
function traceSegment(from, dir, maxDist, ignore) {
  let best = maxDist, ent = null, obs = null;
  // terreno (marcha)
  for (let t = 1; t < maxDist; t += 2) {
    const x = from.x + dir.x * t, y = from.y + dir.y * t, z = from.z + dir.z * t;
    if (y < heightAt(x, z)) { best = t; break; }
  }
  ray.set(from, dir);
  for (const o of world.obstacles) {
    if (!o.alive) continue;
    if (ray.intersectBox(o.box, _v3)) {
      const d = _v3.distanceTo(from);
      if (d < best) { best = d; obs = o; ent = null; }
    }
  }
  const sph = new THREE.Sphere();
  for (const e of entities) {
    if (!e.alive || e === ignore) continue;
    center(e, sph.center); sph.radius = e.kind === 'tank' ? 3.4 : e.hitR;
    if (ray.intersectSphere(sph, _v3)) {
      const d = _v3.distanceTo(from);
      if (d < best) { best = d; ent = e; obs = null; }
    }
  }
  return { dist: best, ent, obs, point: from.clone().addScaledVector(dir, best) };
}

function pickGround(r) {
  for (let t = 0; t < 1500; t += 2) {
    const p = r.at(t, _v3);
    if (p.y < heightAt(p.x, p.z)) {
      let a = Math.max(0, t - 2), b = t;
      for (let i = 0; i < 8; i++) { const m = (a + b) / 2; const q = r.at(m, _v3); if (q.y < heightAt(q.x, q.z)) b = m; else a = m; }
      return r.at(b, V());
    }
  }
  return r.at(200, V());
}

function hitSection(e, p) {
  if (e.kind === 'tank') return 'CT';
  const k = e.scale ?? 1;
  const y = p.y - e.pos.y;
  if (y < 5.6 * k) return 'LEGS';
  const ty = e.heading + e.torsoYaw;
  const x = (p.x - e.pos.x) * Math.cos(ty) - (p.z - e.pos.z) * Math.sin(ty);
  let s = x < -2.9 * k ? 'LA' : x < -1.3 * k ? 'LT' : x < 1.3 * k ? 'CT' : x < 2.9 * k ? 'RT' : 'RA';
  if (e.armor[s] <= 0) s = (s === 'LA' ? 'LT' : s === 'RA' ? 'RT' : 'CT');
  if (e.armor[s] <= 0) s = 'CT';
  return s;
}

function damage(e, amount, point, src) {
  if (!e.alive || e.arrived) return;
  if (src) { e.lastHitBy = src; e.lastHitT = state.time; }
  const sec = hitSection(e, point);
  const before = e.armor[sec];
  e.armor[sec] -= amount;
  if (e.armor[sec] < 0) {
    const over = -e.armor[sec];
    e.armor[sec] = 0;
    if (sec !== 'CT' && sec !== 'LEGS') e.armor.CT = Math.max(0, e.armor.CT - over * 0.6);
  }
  if (before > 0 && e.armor[sec] <= 0 && e.kind === 'mech' && sec !== 'CT') {
    if (sec === 'LA' || sec === 'RA') e.model.sections[sec].visible = false;
    if (sec === 'LT') e.model.sideL.visible = false;
    if (sec === 'RT') e.model.sideR.visible = false;
    explosion(point, 0.8);
    if (e.isPlayer) msg(`${SEC_NAME[sec]} DESTRUIDO`, C.bad, 3);
    else if (sec === 'LEGS') e.maxSpeed *= 0.4;
  }
  if (e.isPlayer) {
    state.shake = Math.min(1, state.shake + amount * 0.04);
    state.flash = Math.min(0.25, state.flash + amount * 0.01);
    sfx.hit(0.9);
    if (src) state.hitDirs.push({ yaw: yawTo(e.pos, src.pos), t: 1.2 });
    if (e.armor.LEGS <= e.maxArmor.LEGS * 0.5) e.maxSpeed = e.baseSpeed * (0.45 + e.armor.LEGS / e.maxArmor.LEGS);
  } else if (src === player) {
    sfx.hit(0.3);
  }
  const dead = e.armor.CT <= 0 || (e.armor.LEGS !== undefined && e.armor.LEGS <= 0);
  if (dead && e.isPlayer && state.training) { repairPlayer(1); msg('MECH DESTRUIDO — REPARADO (ENTRENAMIENTO)', C.warn, 3); return; }
  if (dead) kill(e);
}

function damageObs(o, amount, point) {
  if (!o.alive) return;
  o.hp -= amount;
  spark(point, 0xffaa60, 4);
  if (o.hp <= 0) {
    o.alive = false;
    const m = o.mesh;
    if (o.shared) { m.material = m.material.clone(); o.shared = false; }   // material propio antes de oscurecerlo
    m.scale.y = 0.25;
    m.position.y = o.y0 + o.h * 0.125;
    m.material.emissiveIntensity = 0;
    m.userData.heat = HEAT.ruin;
    m.material.color.multiplyScalar(0.35);
    const c = m.position.clone(); c.y = o.y0 + o.h * 0.4;
    explosion(c, 1.6);
    for (let i = 0; i < 12; i++) smoke(c.clone().add(V().set((Math.random() - 0.5) * 8, Math.random() * 6, (Math.random() - 0.5) * 8)), 3 + Math.random() * 3);
    if (player) state.score += 10;
  }
}

function kill(e) {
  // estrategia: si cae el mech pilotado, el mando vuelve al mapa
  if (state.strategy && e.isPlayer) { e.isPlayer = false; leavePilot(); }
  if (state.strategy && e.team === 'A' && e.kind === 'mech' && state.battle && !state.battle.over) state.deaths++;
  e.alive = false;
  e.throttle = 0; e.speed = 0;
  const c = center(e);
  explosion(c, e.kind === 'tank' ? 1.4 : 2.4);
  for (const m of e.model.mats) m.color.multiplyScalar(0.3);
  if (state.battleMode) battleKill(e);
  if (e.isPlayer && state.battleMode) {
    state.ejected = true; state.deaths++;
    state.flash = 0.6; state.target = null;
    msg('MECH PERDIDO — ¡EYECCIÓN!', C.bad, 3);
    player.model.root.visible = true;
  } else if (e.isPlayer) {
    state.screen = 'dead';
    state.flash = 0.8;
    msg('MECH DESTRUIDO', C.bad, 99);
    player.model.root.visible = true;
  } else if (state.battleMode && e.kind === 'convoy') {
    msg(`¡${e.name} DEL CONVOY DESTRUIDO!`, C.bad, 3);
    sfx.beep(0.8, 300);
  } else if (state.battleMode && e.team === 'A') {
    if (state.target === e) state.target = null;
    msg(`${e.name} DERRIBADO — PILOTO EYECTADO`, C.ally, 2.5);
  } else {
    const mine = state.strategy ? e.lastHitBy?.team === 'A' : !state.battleMode || e.lastHitBy === player;
    if (mine) { state.score += e.value; state.kills++; }
    else state.score += Math.round(e.value * 0.25);
    if (state.training) { lesson('kill'); state.respawns.push({ type: e.trainType ?? 'static', t: 4 }); }
    if (state.target === e) state.target = null;
    msg(mine ? `${e.name} ELIMINADO +${e.value}` : `${e.name} ELIMINADO POR LA ESCUADRA`, C.main, 2);
  }
}

// ---------------------------------------------------------------- efectos
const sphereGeo = new THREE.IcosahedronGeometry(1, 0);
const boxGeo = new THREE.BoxGeometry(1, 1, 1);
const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
function particle(pos, vel, color, life, size, grow, additive = true, gravity = 0, geo = sphereGeo) {
  if (particles.length > 500) return;
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(pos); mesh.scale.setScalar(size);
  mesh.rotation.set(Math.random() * 3, Math.random() * 3, 0);
  scene.add(mesh);
  particles.push({ mesh, vel, life, max: life, size, grow, gravity });
}
function smoke(pos, size = 2) {
  particle(pos, V().set((Math.random() - 0.5) * 2, 3 + Math.random() * 3, (Math.random() - 0.5) * 2), 0x2a2420, 2.5 + Math.random() * 2, size, 1.2, false);
}
function spark(pos, color, n = 6) {
  for (let i = 0; i < n; i++)
    particle(pos, V().set(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).multiplyScalar(30), color, 0.3 + Math.random() * 0.3, 0.3, -0.5, true, 40);
}
function splash(pos, n = 8, vol = 0) {
  for (let i = 0; i < n; i++)
    particle(pos, V().set(Math.random() - 0.5, 1.2 + Math.random(), Math.random() - 0.5).multiplyScalar(8), 0xb8d0e0, 0.6 + Math.random() * 0.4, 0.4, 0.6, false, 25);
  if (vol) sfx.splash(vol);
}
function explosion(pos, scale = 1) {
  const n = Math.round(10 * scale + 4);
  for (let i = 0; i < n; i++) {
    const v = V().set(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).multiplyScalar(14 * scale);
    particle(pos.clone().addScaledVector(v, 0.05), v, i % 3 ? 0xff8a20 : 0xffe080, 0.5 + Math.random() * 0.5, 1.2 * scale, 2.5, true);
  }
  for (let i = 0; i < n / 2; i++) smoke(pos.clone().add(V().set((Math.random() - 0.5) * 4 * scale, 0, (Math.random() - 0.5) * 4 * scale)), 2 * scale);
  for (let i = 0; i < n / 2; i++) {
    const v = V().set(Math.random() - 0.5, 0.6 + Math.random(), Math.random() - 0.5).multiplyScalar(22 * scale);
    particle(pos, v, 0x222018, 1.5 + Math.random(), 0.4 + Math.random() * 0.4 * scale, 0, false, 30, boxGeo);
  }
  const v = volAt(pos);
  sfx.explosion(v, scale > 1.5);
  if (player) {
    const d = pos.distanceTo(player.pos);
    state.shake = Math.min(1, state.shake + scale * clamp(1 - d / 120, 0, 1) * 0.6);
    if (d < 60) state.flash = Math.min(0.5, state.flash + scale * 0.1 * (1 - d / 60));
  }
}
function beam(from, to, color, width = 0.35) {
  const len = from.distanceTo(to);
  const dir = _v1.copy(to).sub(from).normalize();
  const make = (c, w) => {
    const mat = new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    const mesh = new THREE.Mesh(cylGeo, mat);
    mesh.position.copy(from).addScaledVector(dir, len / 2);
    mesh.quaternion.setFromUnitVectors(_v2.set(0, 1, 0), dir);
    mesh.scale.set(w, len, w);
    scene.add(mesh);
    beams.push({ mesh, life: 0.16, max: 0.16 });
  };
  make(color, width);
  make(0xffffff, width * 0.35);
}
function projectile(o) {
  let mesh;
  if (o.type === 'missile') {
    mesh = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({ color: 0xcfc8b0 }));
    mesh.scale.set(0.35, 0.35, 1.2);
  } else {
    mesh = new THREE.Mesh(sphereGeo, new THREE.MeshBasicMaterial({ color: o.color, blending: THREE.AdditiveBlending, transparent: true }));
    const r = o.type === 'bolt' ? 0.9 : (o.size ?? 0.4);
    mesh.scale.set(r, r, o.type === 'bolt' ? 2.6 : r * 2.5);
  }
  mesh.position.copy(o.pos);
  scene.add(mesh);
  projectiles.push({ ...o, mesh });
}

// ---------------------------------------------------------------- armas
function fireGroup(e, group, aimPoint, target) {
  if (e.shutdown > 0 || !e.alive) return false;
  let fired = false;
  const dist = Math.hypot(aimPoint.x - e.pos.x, aimPoint.z - e.pos.z);
  for (const w of e.weapons) {
    if (w.group !== group || w.cd > 0 || e.armor[w.sec] <= 0) continue;
    if (e.isPlayer && target && dist > w.def.range) continue;     // blanco fuera de alcance: no se gasta calor
    fireWeapon(e, w, aimPoint, target);
    fired = true;
  }
  if (fired && e.isPlayer) lesson('g' + group);
  return fired;
}

function fireWeapon(e, w, aimPoint, target) {
  const d = w.def;
  const M = e.model.muzzles[w.mount].getWorldPosition(V());
  w.cd = d.cd * (e.isPlayer ? 1 : 1.6);
  e.heat += d.heat;
  const dir = aimPoint.clone().sub(M).normalize();
  const vol = volAt(M);
  if (d.type === 'beam') {
    const tr = traceSegment(M, dir, d.range, e);
    beam(M, tr.point, d.color, d.width ?? 0.32);
    if (tr.ent) damage(tr.ent, d.dmg, tr.point, e);
    else if (tr.obs) damageObs(tr.obs, d.dmg, tr.point);
    else if (tr.dist < d.range) { if (tr.point.y < waterLevel()) splash(tr.point, 6, vol); else spark(tr.point, 0xff6030, 4); }
    sfx.laser(vol * (e.isPlayer ? 0.8 : 0.6));
  } else if (d.type === 'bolt' || d.type === 'shell') {
    projectile({ type: d.type, pos: M, vel: dir.multiplyScalar(d.speed), dmg: d.dmg, owner: e, color: d.color, size: d.size, life: d.range / d.speed + 0.3 });
    (d.type === 'bolt' ? sfx.ppc : sfx.cannon)(vol * 0.8);
    spark(M, d.color, 3);
  } else if (d.type === 'missile') {
    for (let i = 0; i < d.count; i++) {
      const arc = d.guided ? 0.55 + Math.random() * 0.3 : 0.05 + Math.random() * 0.08;
      const spr = d.guided ? 0.5 : 0.12;
      const v = dir.clone().add(V().set((Math.random() - 0.5) * spr, arc, (Math.random() - 0.5) * spr)).normalize().multiplyScalar(d.speed * (d.guided ? 0.5 : 0.8));
      projectile({ type: 'missile', pos: M.clone().add(V().set((Math.random() - 0.5), (Math.random() - 0.5), 0)), vel: v, dmg: d.dmg, owner: e, target: d.guided ? target : null, aim: aimPoint.clone(), speed: d.speed, life: d.guided ? 6 : d.range / d.speed + 0.5, delay: i * (d.guided ? 0.07 : 0.05) });
    }
    sfx.missile(vol);
  }
}

// ---------------------------------------------------------------- movimiento
// ---- propulsores de salto (iguales para todos los mechs)
const JUMP = { gravity: 24, heat: 14, regen: 0.3, regenDelay: 0.8, hardLanding: 26 };
// altura del suelo bajo el mech: terreno o azotea si está encima de un edificio
function groundAt(e) {
  let h = heightAt(e.pos.x, e.pos.z);
  for (const o of world.obstacles) {
    if (!o.alive || e.pos.y < o.box.max.y - 1.2) continue;
    if (e.pos.x > o.box.min.x && e.pos.x < o.box.max.x && e.pos.z > o.box.min.z && e.pos.z < o.box.max.z) h = Math.max(h, o.box.max.y);
  }
  return h;
}

function moveEntity(e, dt) {
  const target = e.throttle * e.maxSpeed * (e.shutdown > 0 ? 0 : 1) * (e.inWater ? 0.6 : 1);
  // en el aire se conserva el impulso horizontal
  if (!e.airborne) e.speed += clamp(target - e.speed, -12 * dt, 7 * dt);
  const f = fwd(e.heading, _v1);
  const px = e.pos.x, pz = e.pos.z;
  e.pos.x += f.x * e.speed * dt;
  e.pos.z += f.z * e.speed * dt;
  // obstáculos (círculo vs AABB en XZ); por encima del tejado no chocan
  for (const o of world.obstacles) {
    if (!o.alive || e.pos.y >= o.box.max.y - 0.5) continue;
    const cx = clamp(e.pos.x, o.box.min.x, o.box.max.x), cz = clamp(e.pos.z, o.box.min.z, o.box.max.z);
    const dx = e.pos.x - cx, dz = e.pos.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 < e.radius * e.radius) {
      const d = Math.sqrt(d2) || 0.001;
      e.pos.x = cx + dx / d * e.radius; e.pos.z = cz + dz / d * e.radius;
    }
  }
  for (const o of entities) {
    if (o === e || !o.alive || Math.abs(o.pos.y - e.pos.y) > 6) continue;
    const dx = e.pos.x - o.pos.x, dz = e.pos.z - o.pos.z;
    const r = e.radius + o.radius, d2 = dx * dx + dz * dz;
    if (d2 < r * r) { const d = Math.sqrt(d2) || 0.01; const push = (r - d) * 0.5; e.pos.x += dx / d * push; e.pos.z += dz / d * push; }
  }
  e.pos.x = clamp(e.pos.x, -BOUND, BOUND); e.pos.z = clamp(e.pos.z, -BOUND, BOUND);
  // vertical: propulsores, caída y aterrizaje
  const ground = groundAt(e);
  const jetOn = e.kind === 'mech' && e.jetting && e.jumpFuel > 0 && e.shutdown <= 0 && e.jump > 0;
  if (jetOn) {
    if (!e.airborne) {                                   // despegue: impulso hacia delante
      e.airborne = true; e.vy = 4;
      e.speed += 6 * e.jump * (e.speed >= -0.5 ? 1 : -1);
      if (e.isPlayer) lesson('jump');
    }
    e.jumpFuel = Math.max(0, e.jumpFuel - dt * e.jumpBurn);
    e.vy = Math.min(15, e.vy + (e.jumpThrust - JUMP.gravity) * dt);
    e.heat += JUMP.heat * dt;
    e.jetT = (e.jetT ?? 0) - dt;
    if (e.jetT <= 0) { e.jetT = 0.12; sfx.jet(e.isPlayer ? 0.5 : volAt(e.pos) * 0.4); }
    for (let i = 0; i < 2; i++) {
      const fx = (i ? 1 : -1) * 1.6 * e.scale;
      const c = Math.cos(e.heading), sn = Math.sin(e.heading);
      const p = _v3.set(e.pos.x + c * fx, e.pos.y + 0.5, e.pos.z - sn * fx);
      particle(p, V().set((Math.random() - 0.5) * 3, -18, (Math.random() - 0.5) * 3), 0xffa040, 0.18, 0.7 * e.scale, -0.5, true);
      if (Math.random() < 0.5) particle(p, V().set((Math.random() - 0.5) * 4, -6, (Math.random() - 0.5) * 4), 0x5a5550, 1.0, 0.8, 1.6, false);
    }
  } else if (e.airborne) e.vy -= JUMP.gravity * dt;
  if (!e.airborne && e.pos.y > ground + 0.6 && e.kind === 'mech') { e.airborne = true; e.vy = 0; }  // se cae de una azotea
  if (e.airborne) {
    e.pos.y += e.vy * dt;
    if (e.pos.y <= ground && e.vy <= 0) {
      const impact = -e.vy;
      e.pos.y = ground; e.vy = 0; e.airborne = false; e.landT = 0;
      for (let i = 0; i < 10; i++) particle(_v3.set(e.pos.x, ground + 0.5, e.pos.z), V().set(Math.random() - 0.5, 0.15, Math.random() - 0.5).multiplyScalar(22), 0x6a5a48, 0.9, 1.2, 1.5, false);
      sfx.step(e.isPlayer ? 0.9 : volAt(e.pos) * 0.7);
      if (e.isPlayer) state.shake = Math.min(1, state.shake + impact * 0.03);
      if (impact > JUMP.hardLanding) {                  // aterrizaje brusco: daño en piernas
        damage(e, (impact - JUMP.hardLanding) * 0.6, V().set(e.pos.x, e.pos.y + 1, e.pos.z), null);
        if (e.isPlayer) msg('¡ATERRIZAJE BRUSCO! PIERNAS DAÑADAS', C.warn, 2);
      }
    }
  } else {
    e.pos.y = ground;
    e.landT = (e.landT ?? 1) + dt;
    if (e.jump > 0 && e.landT > JUMP.regenDelay) e.jumpFuel = Math.min(1, (e.jumpFuel ?? 1) + JUMP.regen * dt);
  }
  e.inWater = !e.airborne && waterLevel() - e.pos.y > 0.6;
  // derribar árboles al pasar
  if (Math.abs(e.speed) > 1.5 && !e.airborne) {
    const sg = Math.sign(e.speed);
    const n = world.trample(e.pos.x, e.pos.z, e.radius * 0.85, f.x * sg, f.z * sg);
    if (n) {
      sfx.tree(e.isPlayer ? 0.7 : volAt(e.pos) * 0.6);
      for (let i = 0; i < n * 4; i++) particle(_v3.set(e.pos.x, e.pos.y + 5 + Math.random() * 4, e.pos.z), V().set(Math.random() - 0.5, Math.random(), Math.random() - 0.5).multiplyScalar(6), 0x3a5a2a, 1.2, 0.35, 0, false, 12, boxGeo);
      if (e.isPlayer) state.shake = Math.min(1, state.shake + 0.15);
    }
  }
  e.realSpeed = Math.hypot(e.pos.x - px, e.pos.z - pz) / Math.max(dt, 1e-4);

  // calor
  e.heat = Math.max(0, e.heat - e.dissip * dt * (e.shutdown > 0 ? 2.5 : 1) * (e.speed > e.maxSpeed * 0.7 ? 0.8 : 1) * (e.inWater ? 1.7 : 1));
  e.model.root.userData.heat = (e.kind === 'mech' ? 0.72 : 0.66) + e.heat / 100 * 0.28;
  if (e.shutdown > 0) {
    e.shutdown -= dt;
    if (e.shutdown <= 0 && e.isPlayer) { sfx.powerup(); msg('REACTOR EN LÍNEA', C.main, 2); }
  } else if (e.heat >= 100) {
    e.shutdown = 4;
    if (e.isPlayer) { sfx.shutdown(); msg('¡APAGADO POR SOBRECALENTAMIENTO!', C.bad, 4); }
  }
  for (const w of e.weapons) w.cd -= dt;

  // modelo
  const m = e.model;
  m.root.position.copy(e.pos);
  m.root.rotation.y = e.heading;
  if (e.kind === 'mech') {
    m.torso.rotation.y = e.torsoYaw;
    const amt = e.airborne ? 0 : clamp(Math.abs(e.speed) / (12 * e.scale), 0, 1);
    if (!e.airborne) e.phase += e.speed * dt * 0.33 / e.scale;
    animateMech(m, e.phase, amt, e.pitch);
    const step = Math.floor(e.phase / Math.PI);
    if (step !== e.lastStep) {
      e.lastStep = step;
      if (amt > 0.15) {
        const v = e.isPlayer ? 0.45 : volAt(e.pos) * 0.5;
        sfx.step(v * amt);
        if (e.inWater) splash(_v3.set(e.pos.x, waterLevel(), e.pos.z), 6, v);
      }
    }
  } else {
    m.turret.rotation.y = e.torsoYaw;
    // inclinación según pendiente
    const fx = fwd(e.heading, _v2);
    const hF = heightAt(e.pos.x + fx.x * 3, e.pos.z + fx.z * 3), hB = heightAt(e.pos.x - fx.x * 3, e.pos.z - fx.z * 3);
    m.root.rotation.x = Math.atan2(hF - hB, 6);
  }
}

// ---------------------------------------------------------------- visibilidad
// Reglas comunes a TODOS los mechs (jugador, aliados y enemigos): un mech ve a
// otro si está dentro de su alcance visual (niebla / noche; la térmica del
// jugador ve más lejos y a través del follaje), no está oculto en un bosque a
// más de 150 m y hay línea de visión desde su cabina. Al jugador se le exige
// además que el enemigo esté en pantalla. Un blanco visto se mantiene 0,6 s.
const VIS_GRACE = 0.6;
let visTimer = 0;
function visRange(o = player) { return o.isPlayer && state.thermal ? 650 : world.T.fogFar * 0.85; }
const eyeOf = (o) => _v1.set(o.pos.x, o.pos.y + o.centerH + 1.2 * (o.scale ?? 1), o.pos.z).clone();
function canSee(o, t, eye = eyeOf(o)) {
  if (!t.alive) return false;
  const c = center(t);
  const d = Math.hypot(c.x - eye.x, c.z - eye.z);
  if (d > visRange(o)) return false;
  const thermal = o.isPlayer && state.thermal;
  if (!thermal && d > 150 && world.forestCover(t.pos.x, t.pos.z) >= 4) return false;
  const dir = c.clone().sub(eye);
  const len = dir.length(); dir.normalize();
  return traceSegment(eye, dir, len + 2, o).ent === t;
}
function updateVisibility(dt) {
  visTimer -= dt;
  if (visTimer > 0 || !player || !player.alive) return;
  visTimer = 0.1;
  player.model.root.updateMatrixWorld(true);
  const eye = player.model.cockpit.getWorldPosition(V());
  for (const e of entities) {
    if (!e.alive || !hostile(e, player)) continue;
    const c = center(e);
    const p = c.clone().project(camera);
    if (p.z > 1 || Math.abs(p.x) > 1.02 || Math.abs(p.y) > 1.02) continue;
    if (canSee(player, e, eye)) e.seenT = state.time;
  }
}
const isVisible = (e) => e.alive && e.seenT !== undefined && state.time - e.seenT < VIS_GRACE;

// ---------------------------------------------------------------- jugador
// Apuntado. Por defecto (state.track) el blanco es siempre el enemigo visible
// más cercano y el torso lo sigue solo; Q/Tab o ←/→ pasan al siguiente o al
// anterior. R cambia a apuntado manual (flechas o ratón).
// Sólo se dispara con un blanco visible y el torso encarado hacia él.
const visibleHostiles = () => entities.filter(e => e.alive && hostile(e, player) && isVisible(e))
  .sort((a, b) => a.pos.distanceTo(player.pos) - b.pos.distanceTo(player.pos));
function cycleTarget(dir = 1) {
  const list = visibleHostiles();
  if (!list.length) { msg('SIN BLANCOS VISIBLES', C.dim, 1.2); return; }
  const i = list.indexOf(state.target);
  state.target = list[i < 0 ? 0 : (i + dir + list.length) % list.length];
  lesson('target');
  state.track = true;          // fijar un blanco activa el seguimiento; mover el ratón lo suelta
  sfx.beep(0.7, 1320);
}
const FIRE_ARC = 0.12;          // error máximo del torso (rad) para poder disparar
const TORSO_LIMIT = 1.9;

// gira el torso hacia una guiñada mundial con velocidad limitada
function turnTorsoTo(p, worldYaw, rate, dt) {
  const diff = wrap(worldYaw - (p.heading + p.torsoYaw));
  p.torsoYaw = clamp(wrap(p.torsoYaw + clamp(diff, -rate * dt, rate * dt)), -1.9, 1.9);
}

function updatePlayer(dt) {
  const p = player;
  const powered = p.shutdown <= 0;
  // movimiento de shooter cenital: WASD en los ejes de la pantalla (W = arriba);
  // las piernas giran solas hacia la dirección pedida
  const mx = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
  const mz = (keys.KeyS ? 1 : 0) - (keys.KeyW ? 1 : 0);
  const moving = powered && (mx || mz);
  if (moving) {
    const want = Math.atan2(-mx, -mz);
    const err = wrap(want - p.heading);
    const rate = p.turnRate * 1.8;
    p.heading = wrap(p.heading + clamp(err, -rate * dt, rate * dt));
    // muy desviado: gira casi en el sitio antes de avanzar
    p.throttle = Math.abs(err) < 1.3 ? Math.max(0.25, Math.cos(err)) : 0.1;
  } else p.throttle = 0;
  p.jetting = !!(keys.ShiftLeft || keys.ShiftRight);

  if (state.target && !isVisible(state.target)) {
    if (state.target.alive) msg('BLANCO PERDIDO — SIN LÍNEA DE VISIÓN', C.warn, 1.5);
    state.target = null;
  }

  // apuntado: el ratón (o las flechas) mandan; R activa el seguimiento automático
  let aim = null, tgt = state.target;
  if (state.track) {
    if (!tgt) {
      tgt = visibleHostiles()[0] ?? null;
      if (tgt) sfx.beep(0.5, 1320);
    }
    aim = tgt ? center(tgt) : null;
  } else if (state.input === 'mouse') {
    // el torso sigue al cursor; blanco = enemigo visible bajo el cursor
    raycaster.setFromCamera(mouse.ndc, camera);
    let ground = pickGround(raycaster.ray);
    const hits = raycaster.intersectObjects(world.obstacles.filter(o => o.alive).map(o => o.mesh), false);
    if (hits.length && hits[0].distance < ground.distanceTo(raycaster.ray.origin)) ground = hits[0].point.clone();
    let best = 12;
    tgt = null;
    for (const e of entities) {
      if (!e.alive || !hostile(e, p) || !isVisible(e)) continue;
      const d = Math.hypot(e.pos.x - ground.x, e.pos.z - ground.z);
      const score = raycaster.ray.intersectsSphere(new THREE.Sphere(center(e), 5.5)) ? 0 : d;
      if (score < best) { best = score; tgt = e; }
    }
    aim = tgt ? center(tgt) : ground.clone().setY(Math.max(ground.y, heightAt(ground.x, ground.z) + 4));
  } else {
    // flechas: apuntan en los ejes de la pantalla (y disparan el grupo 1)
    const ax = (keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0);
    const az = (keys.ArrowDown ? 1 : 0) - (keys.ArrowUp ? 1 : 0);
    if (ax || az) state.keyAim = Math.atan2(-ax, -az);
    const ky = state.keyAim ?? p.heading + p.torsoYaw;
    let best = 0.2;
    tgt = null;
    for (const e of entities) {
      if (!e.alive || !hostile(e, p) || !isVisible(e)) continue;
      const ang = Math.abs(wrap(yawTo(p.pos, e.pos) - ky));
      if (ang < best) { best = ang; tgt = e; }
    }
    if (tgt) aim = center(tgt);
    else {
      const f = fwd(ky, _v2);
      aim = V().set(p.pos.x + f.x * state.aimDist, 0, p.pos.z + f.z * state.aimDist);
      aim.y = heightAt(aim.x, aim.z) + 4;
    }
  }
  if (!aim) {
    const f = fwd(p.heading + p.torsoYaw, _v2);
    aim = V().set(p.pos.x + f.x * state.aimDist, 0, p.pos.z + f.z * state.aimDist);
    aim.y = heightAt(aim.x, aim.z) + 4;
  }
  const want = yawTo(p.pos, aim);
  const hasAim = state.track ? !!tgt : true;
  if (powered && hasAim) {
    turnTorsoTo(p, want, 2.6, dt);
    // parado y apuntando fuera del arco del torso: las piernas giran hacia la mira
    if (!moving && Math.abs(wrap(want - p.heading)) > TORSO_LIMIT * 0.85) {
      const r = p.turnRate * 1.8 * dt;
      p.heading = wrap(p.heading + clamp(wrap(want - p.heading), -r, r));
    }
  }
  state.target = tgt;
  state.aim.copy(aim);
  p.pitch = 0;

  // estado de tiro: con blanco, el de siempre; sin blanco, fuego libre hacia la mira
  let fire = 'NOTARGET';
  if (hasAim) {
    const err = Math.abs(wrap(want - (p.heading + p.torsoYaw)));
    const outOfArc = Math.abs(wrap(want - p.heading)) > TORSO_LIMIT + FIRE_ARC * 0.5;
    fire = err < FIRE_ARC ? (tgt ? 'READY' : 'FREE') : outOfArc ? 'ARC' : 'TURNING';
  }
  state.fireState = fire;
  state.targetDist = tgt ? Math.hypot(tgt.pos.x - p.pos.x, tgt.pos.z - p.pos.z) : 0;

  const arrows = !state.track && state.input === 'keys' && (keys.ArrowLeft || keys.ArrowRight || keys.ArrowUp || keys.ArrowDown);
  const pressed = [mouse.b[0] || keys.Space || keys.KeyJ || arrows, mouse.b[2] || keys.KeyF || keys.KeyK, keys.KeyE || keys.KeyL];
  if (fire === 'READY' || fire === 'FREE') {
    pressed.forEach((on, grp) => { if (on) fireGroup(p, grp, state.aim, tgt); });
  } else if (pressed.some(Boolean) && fire === 'NOTARGET') {
    state.dryT = (state.dryT ?? 0) - dt;
    if (state.dryT <= 0) { sfx.beep(0.35, 220); state.dryT = 0.5; }   // "clic" sin disparo
  }
}

// ---------------------------------------------------------------- IA
// Cada IA elige como blanco al enemigo (de otro equipo) más cercano. Con
// ai.goal (batalla) los atacantes van al punto y los defensores lo vigilan;
// el torso dispara mientras las piernas se mueven hacia el objetivo.
const hostile = (a, b) => a.team !== b.team;
function updateAI(e, dt) {
  const ai = e.ai;
  if (e.shutdown > 0) { e.throttle = 0; return; }
  ai.t -= dt; ai.fireT -= dt; ai.scan = (ai.scan ?? 0) - dt;
  // orden de escuadra (sólo aliados del jugador en batalla)
  const ord = state.battleMode && state.battle && e.team === 'A' && !state.strategy ? state.battle.order : null;
  // estrategia: orden individual de la unidad (mover · mantener · atacar; null = libre)
  const cmd = state.strategy ? e.cmd : null;
  if (cmd && cmd.type === 'attack' && !cmd.target.alive) e.cmd = { type: 'hold', pos: e.pos.clone() };
  const ordType = e.cmd && state.strategy ? e.cmd.type : ord ? ord.type : 'free';
  const ordTarget = e.cmd && state.strategy ? e.cmd.target : ord?.target;
  // ¿sigue viendo a su blanco? (mismas reglas que el jugador)
  ai.visT = (ai.visT ?? 0) - dt;
  if (ai.target && ai.visT <= 0) {
    ai.visT = 0.25;
    if (canSee(e, ai.target)) ai.seenT = state.time;
  }
  const seesTarget = () => ai.target && ai.target.alive && ai.seenT !== undefined && state.time - ai.seenT < VIS_GRACE;
  if (ordType === 'attack' && ordTarget.alive) {
    if (ai.target !== ordTarget) { ai.target = ordTarget; ai.seenT = undefined; ai.visT = 0; }
  } else if (!seesTarget() && ai.scan <= 0) {
    // nuevo blanco: el enemigo visible más cercano (los camiones del convoy pesan más)
    ai.scan = 0.6 + Math.random() * 0.6;
    const eye = eyeOf(e);
    const cands = entities.filter(o => o.alive && hostile(e, o))
      .map(o => [o, Math.hypot(o.pos.x - e.pos.x, o.pos.z - e.pos.z)])
      .filter(([, d]) => d < visRange(e))
      .sort((a, b) => a[1] * (a[0].kind === 'convoy' ? 0.55 : 1) - b[1] * (b[0].kind === 'convoy' ? 0.55 : 1))
      .slice(0, 4);
    const seen = cands.find(([o]) => canSee(e, o, eye));
    if (seen) { ai.target = seen[0]; ai.seenT = state.time; ai.visT = 0.25; }
    else if (ai.target && !ai.target.alive) ai.target = null;
  }
  // contacto de radar: el enemigo más cercano aunque no se vea (sólo para moverse)
  ai.contactT = (ai.contactT ?? 0) - dt;
  if (ai.contactT <= 0) {
    ai.contactT = 1.5;
    let best = null, bd = ai.sense ?? Infinity;
    for (const o of entities) {
      if (!o.alive || !hostile(e, o)) continue;
      const d = Math.hypot(o.pos.x - e.pos.x, o.pos.z - e.pos.z);
      if (d < bd) { bd = d; best = o; }
    }
    ai.contact = best;
  }
  const tgt = ai.target && ai.target.alive ? ai.target : null;
  const visibleTgt = seesTarget();
  let desired = e.heading;
  e.throttle = 0;
  const goal = ordType === 'point' && ord.point ? ord.point.pos : ai.goal;
  const sc = state.strategy ? e.cmd : null;
  const dGoal = goal ? Math.hypot(goal.x - e.pos.x, goal.z - e.pos.z) : 0;
  const dT = tgt ? Math.hypot(tgt.pos.x - e.pos.x, tgt.pos.z - e.pos.z) : Infinity;
  const R = state.battle ? state.battle.radius : 0;
  if (sc && sc.type === 'move') {
    // ir por los puntos de ruta; al llegar al último, mantener la posición
    const wp = sc.path[0];
    const d = Math.hypot(wp.x - e.pos.x, wp.z - e.pos.z);
    if (d < 7) {
      sc.path.shift();
      if (!sc.path.length) { e.cmd = { type: 'hold', pos: wp.clone() }; ai.status = 'EN POSICIÓN'; }
    }
    if (e.cmd === sc) { desired = yawTo(e.pos, sc.path[0]); e.throttle = d > 30 ? 1 : 0.35 + d / 30 * 0.65; ai.status = 'MOVIENDO'; }
  } else if (sc && sc.type === 'hold') {
    const d = Math.hypot(sc.pos.x - e.pos.x, sc.pos.z - e.pos.z);
    if (d > 12) { desired = yawTo(e.pos, sc.pos); e.throttle = d > 30 ? 1 : 0.5; ai.status = 'REAGRUPANDO'; }
    else {
      ai.status = tgt && visibleTgt ? 'FUEGO EN POSICIÓN' : 'EN POSICIÓN';
      // si el blanco queda fuera del arco del torso, girar las piernas sin moverse
      if (tgt && visibleTgt && Math.abs(wrap(yawTo(e.pos, tgt.pos) - e.heading)) > TORSO_LIMIT * 0.8) desired = yawTo(e.pos, tgt.pos);
    }
  } else if (ordType === 'follow' && player.alive) {
    // formación en cuña detrás del jugador
    const slot = followSlot(e);
    const d = Math.hypot(slot.x - e.pos.x, slot.z - e.pos.z);
    if (d > 10) { desired = yawTo(e.pos, slot); e.throttle = d > 30 ? 1 : 0.35 + (d - 10) / 20 * 0.65; }
    else { desired = player.heading; e.throttle = clamp(player.speed / e.maxSpeed, -0.3, 1); }
    ai.status = 'SIGUIENDO';
  } else if (ordType === 'attack' && tgt && tgt.alive) {
    const toYaw = yawTo(e.pos, tgt.pos);
    if (dT > ai.range) { desired = toYaw; e.throttle = 1; }
    else { desired = toYaw + Math.PI / 2 * ai.strafe; e.throttle = 0.75; }
    ai.status = 'ATACANDO';
  } else if (ordType === 'point' && goal) {
    if (dGoal > (state.battle.mode === 'escort' ? 28 : R * 0.5)) { desired = yawTo(e.pos, goal); e.throttle = 1; ai.status = state.battle.mode === 'escort' ? 'AL CONVOY' : 'AL PUNTO'; }
    else { desired = yawTo(e.pos, goal) + Math.PI / 2 * ai.strafe; e.throttle = 0.35; ai.status = state.battle.mode === 'escort' ? 'ESCOLTANDO' : 'EN EL PUNTO'; }
  } else if (goal && ai.role === 'attack' && dGoal > R * 0.6) {
    desired = yawTo(e.pos, goal); e.throttle = 1;                   // avanzar hacia el punto
    ai.status = 'AVANZANDO';
  } else if (goal && ai.role === 'defend' && dGoal > ai.leash) {
    desired = yawTo(e.pos, goal); e.throttle = 1;                   // volver a la zona
    ai.status = 'REPLEGANDO';
  } else if (tgt && visibleTgt && dT < (goal ? 320 : Infinity)) {
    ai.status = 'COMBATE';
    const toYaw = yawTo(e.pos, tgt.pos);
    if (dT > ai.range + 40) { desired = toYaw; e.throttle = 1; }
    else if (dT < ai.range - 40) { desired = toYaw + Math.PI * 0.75 * ai.strafe; e.throttle = 0.7; }
    else { desired = toYaw + Math.PI / 2 * ai.strafe; e.throttle = 0.75; }
  } else if (!goal && ai.contact) {
    desired = yawTo(e.pos, ai.contact.pos); e.throttle = 0.8;                // buscar el contacto de radar
    ai.status = 'BUSCANDO';
  } else if (goal) {
    desired = yawTo(e.pos, goal) + Math.PI / 2 * ai.strafe; e.throttle = 0.4;  // patrullar el punto
    ai.status = 'PATRULLANDO';
  }
  if (ai.t < 0) { ai.t = 3 + Math.random() * 4; if (Math.random() < 0.6) ai.strafe *= -1; }
  // atasco -> rodeo
  if (e.throttle > 0.5 && (e.realSpeed ?? 1) < e.maxSpeed * 0.15) ai.stuck += dt; else ai.stuck = Math.max(0, ai.stuck - dt);
  if (ai.stuck > 0.8) {
    ai.stuck = 0;
    if (e.jump > 0 && e.jumpFuel > 0.6) { ai.jumpT = 1.1; e.throttle = 1; }      // saltar el obstáculo
    else { ai.avoid = 1.5; ai.strafe *= -1; }
  }
  ai.jumpT = (ai.jumpT ?? 0) - dt;
  if (e.lastHitBy && e.lastHitT !== e.lastHitSeen) {
    e.lastHitSeen = e.lastHitT;
    if (e.jump > 0 && e.jumpFuel > 0.8 && Math.random() < 0.15) ai.jumpT = 0.7;    // salto evasivo
  }
  e.jetting = ai.jumpT > 0;
  if (ai.avoid > 0) { ai.avoid -= dt; desired = e.heading + 1.2 * ai.strafe; if (!e.throttle) e.throttle = 0.6; }
  if (ai.static) e.throttle = 0;   // diana fija: sólo gira el torso
  else e.heading = wrap(e.heading + clamp(wrap(desired - e.heading), -e.turnRate * dt, e.turnRate * dt));
  // torso / torreta
  // mismas reglas que el jugador: torso ±109°, disparo sólo con el blanco
  // visible, el torso encarado (±7°) y armas a su alcance
  const lim = e.kind === 'tank' ? Math.PI : TORSO_LIMIT;
  if (!tgt || !visibleTgt) { e.torsoYaw += clamp(-e.torsoYaw, -2 * dt, 2 * dt); return; }
  const toYaw = yawTo(e.pos, tgt.pos);
  const tDes = clamp(wrap(toYaw - e.heading), -lim, lim);
  e.torsoYaw += clamp(wrap(tDes - e.torsoYaw), -2.6 * dt, 2.6 * dt);
  const aligned = Math.abs(wrap(toYaw - e.heading - e.torsoYaw)) < FIRE_ARC;
  if (!aligned || ai.fireT > 0 || e.heat > 70) return;
  if (state.training && !state.trainArmed) return;   // dianas sin munición
  // la línea de tiro debe estar libre (no disparar a través de un compañero)
  const eye = center(e);
  const pc = center(tgt);
  const dir = pc.clone().sub(eye);
  const d3 = dir.length(); dir.normalize();
  const tr = traceSegment(eye, dir, d3 + 2, e);
  if (tr.ent !== tgt) { ai.fireT = 0.5; return; }
  const cover = world.forestCover(tgt.pos.x, tgt.pos.z) >= 4;
  const usable = e.weapons.filter(w => w.cd <= 0 && e.armor[w.sec] > 0 && d3 <= w.def.range);
  if (!usable.length) return;
  const w = usable[Math.floor(Math.random() * usable.length)];
  const spread = ((1 - ai.skill) * (d3 * 0.05 + tgt.speed * 0.25) + 0.8) * (cover ? 1.8 : 1);
  const aim = pc.add(V().set((Math.random() - 0.5) * spread, (Math.random() - 0.5) * spread * 0.6, (Math.random() - 0.5) * spread));
  fireWeapon(e, w, aim, tgt);
  ai.fireT = 0.35 + Math.random() * 0.9;
}

// ---------------------------------------------------------------- proyectiles
function updateProjectiles(dt) {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    if (p.delay > 0) { p.delay -= dt; p.mesh.visible = false; continue; }
    p.mesh.visible = true;
    p.life -= dt;
    if (p.type === 'missile') {
      const goal = p.target && p.target.alive ? center(p.target) : p.aim;
      const desired = goal.clone().sub(p.mesh.position).normalize();
      const sp = Math.min(p.speed, p.vel.length() + 70 * dt);
      p.vel.lerp(desired.multiplyScalar(sp), Math.min(1, dt * (p.target ? 2.2 : 1.6))).setLength(sp);
      if (Math.random() < 0.7) particle(p.mesh.position.clone(), V().set(0, 1, 0), 0x6a625a, 1.0, 0.5, 1.5, false);
      particle(p.mesh.position.clone(), V(), 0xffa040, 0.08, 0.5, 0, true);
    } else if (p.type === 'bolt') {
      particle(p.mesh.position.clone(), V(), 0x80c0ff, 0.15, 0.7, -2, true);
    }
    const step = p.vel.length() * dt;
    const dir = p.vel.clone().normalize();
    const tr = traceSegment(p.mesh.position, dir, step + 0.5, p.owner);
    p.mesh.quaternion.setFromUnitVectors(_v2.set(0, 0, 1), dir);
    let done = p.life <= 0;
    if (tr.dist < step + 0.5) {
      if (tr.ent) damage(tr.ent, p.dmg, tr.point, p.owner);
      else if (tr.obs) damageObs(tr.obs, p.dmg, tr.point);
      const sc = p.type === 'bolt' ? 0.7 : p.type === 'shell' ? 0.45 : 0.35;
      if (!tr.ent && !tr.obs && tr.point.y < waterLevel()) splash(_v3.copy(tr.point).setY(waterLevel()), 14, volAt(tr.point));
      else explosion(tr.point, sc);
      if (p.type === 'bolt') spark(tr.point, 0x80d0ff, 10);
      done = true;
    } else p.mesh.position.addScaledVector(p.vel, dt);
    if (done) { scene.remove(p.mesh); p.mesh.material.dispose(); projectiles.splice(i, 1); }
  }
}

function updateEffects(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { scene.remove(p.mesh); p.mesh.material.dispose(); particles.splice(i, 1); continue; }
    p.vel.y -= p.gravity * dt;
    p.mesh.position.addScaledVector(p.vel, dt);
    p.vel.multiplyScalar(1 - Math.min(1, dt * 1.5));
    const k = p.life / p.max;
    p.mesh.scale.setScalar(Math.max(0.01, p.size * (1 + p.grow * (1 - k))));
    p.mesh.material.opacity = Math.min(1, k * 1.5);
    if (p.gravity && p.mesh.position.y < heightAt(p.mesh.position.x, p.mesh.position.z)) { p.vel.set(0, 0, 0); p.gravity = 0; }
  }
  for (let i = beams.length - 1; i >= 0; i--) {
    const b = beams[i];
    b.life -= dt;
    if (b.life <= 0) { scene.remove(b.mesh); b.mesh.material.dispose(); beams.splice(i, 1); continue; }
    b.mesh.material.opacity = b.life / b.max;
  }
}

function updateDead(e, dt) {
  e.deadT += dt;
  e.model.root.userData.heat = Math.max(0.5, 0.95 - e.deadT * 0.03);
  const m = e.model;
  if (e.kind === 'mech') {
    const k = Math.min(1, e.deadT / 1.6);
    m.root.rotation.x = -k * k * 1.35;
    m.root.position.y = e.pos.y - k * 2;
  } else m.root.position.y = e.pos.y - Math.min(1, e.deadT) * 0.6;
  if (Math.random() < dt * 6) smoke(center(e).add(V().set((Math.random() - 0.5) * 3, -2, (Math.random() - 0.5) * 3)), 2.2);
  if (Math.random() < dt * 2) particle(center(e), V().set(0, 3, 0), 0xff7020, 0.4, 1.2, 1, true);
  return e.deadT > 14 && !e.isPlayer;
}

// ---------------------------------------------------------------- cámara
const camLook = V();
function updateCamera(dt) {
  if (state.screen === 'menu' || state.screen === 'hangar') {
    const t = state.time * 0.12;
    const c = player ? player.pos : V();
    camera.position.set(c.x + Math.sin(t) * 26, c.y + 9, c.z + Math.cos(t) * 26);
    camera.lookAt(c.x, c.y + 6, c.z);
    return;
  }
  if (mapView()) { updateMapCamera(); return; }
  const p = player;
  const shake = state.shake;
  const pod = state.ejected ? playerPod() : null;
  const focus = pod ? pod.mesh.position : p.pos;
  {
    const z = state.zoom;
    // anticipación: la cámara se adelanta hacia donde apunta el torso
    const ahead = pod || !p.alive ? 0 : 45;
    const fy = p.heading + p.torsoYaw;
    camLook.lerp(_v1.set(focus.x - Math.sin(fy) * ahead, focus.y, focus.z - Math.cos(fy) * ahead), Math.min(1, dt * 2.5));
    camera.position.set(camLook.x, camLook.y + z, camLook.z + z * 0.42);
    camera.lookAt(camLook);
    if (shake > 0) camera.position.add(_v1.set((Math.random() - 0.5) * shake * 2, 0, (Math.random() - 0.5) * shake * 2));
  }
}

// ---------------------------------------------------------------- HUD
const proj = (v) => { const p = v.clone().project(camera); return { x: (p.x + 1) / 2 * VW, y: (1 - p.y) / 2 * VH, ok: p.z < 1 && p.z > -1 }; };

function radarBlips() {
  const list = [];
  for (const e of entities) {
    if (!e.alive || e === player) continue;
    const ally = !hostile(e, player);
    list.push({ x: e.pos.x, z: e.pos.z, type: e.kind === 'convoy' ? 'tank' : e.kind, targeted: e === state.target, color: e.kind === 'convoy' ? C.white : ally ? C.ally : isVisible(e) ? undefined : 'rgba(255,90,64,0.35)' });
  }
  const b = state.battleMode && state.battle;
  if (b) {
    for (const p of b.points) list.push({ x: p.pos.x, z: p.pos.z, type: 'obj', r: BATTLE.radius, color: p.contested ? C.warn : cssOwner(b.mode === 'conquest' ? p.owner : p.prog > 0 ? b.attackers : null) });
    if (b.extract) list.push({ x: b.extract.x, z: b.extract.z, type: 'obj', r: 20, color: '#40ff80' });
  }
  return list;
}

function drawMessages() {
  let y = VH * 0.3;
  for (let i = state.msgs.length - 1; i >= 0; i--) {
    const m = state.msgs[i];
    if (m.t <= 0) { state.msgs.splice(i, 1); continue; }
    const a = Math.min(1, m.t * 2);
    g.globalAlpha = a;
    txt(g, m.text, VW / 2, y, { size: 14, align: 'center', color: m.color, glow: 10 });
    g.globalAlpha = 1;
    y += 18;
  }
}

const isSquadTarget = (e) => state.battleMode && state.battle?.order.type === 'attack' && state.battle.order.target === e;
function squadTag(x, y) {
  g.strokeStyle = C.ally; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.closePath(); g.stroke();
  g.lineWidth = 1;
  txt(g, 'ESCUADRA', x + 8, y + 3, { size: 7, color: C.ally, glow: 2 });
}

// aliado: chevrón azul y nombre
function allyMarker(e, x, y, label) {
  g.fillStyle = C.ally; g.shadowColor = C.ally; g.shadowBlur = 4;
  g.beginPath(); g.moveTo(x - 5, y - 4); g.lineTo(x, y + 2); g.lineTo(x + 5, y - 4); g.lineTo(x, y - 1); g.closePath(); g.fill();
  g.shadowBlur = 0;
  if (label) txt(g, e.name, x, y - 7, { size: 8, align: 'center', color: C.ally, glow: 2 });
}

function drawTopHud() {
  const p = player;
  // marcadores de enemigos
  for (const e of entities) {
    if (!e.alive || e.isPlayer) continue;
    const s = proj(center(e));
    if (!s.ok) continue;
    if (!hostile(e, p)) { allyMarker(e, s.x, s.y - 14, true); continue; }
    if (!isVisible(e)) {
      // en pantalla pero sin línea de visión / fuera de alcance visual: no fijable
      g.setLineDash([2, 3]);
      brackets(g, s.x - 8, s.y - 8, 16, 16, 'rgba(255,90,64,0.35)', 4);
      g.setLineDash([]);
      continue;
    }
    const isT = e === state.target;
    const w = e.kind === 'tank' ? 14 : 20;
    brackets(g, s.x - w / 2, s.y - w / 2, w, w, isT ? C.white : 'rgba(255,90,64,0.8)', 4);
    if (isSquadTarget(e)) squadTag(s.x, s.y - w / 2 - 12);
    const r = e.armor.CT / e.maxArmor.CT;
    g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(s.x - 10, s.y - w / 2 - 6, 20, 3);
    g.fillStyle = r > 0.5 ? C.main : r > 0.25 ? C.warn : C.bad; g.fillRect(s.x - 10, s.y - w / 2 - 6, 20 * r, 3);
    if (isT) txt(g, `${e.name} ${Math.round(e.pos.distanceTo(p.pos))}m`, s.x, s.y + w / 2 + 10, { size: 9, align: 'center', color: C.white, glow: 3 });
  }
  // dirección de piernas y torso
  const ps = proj(_v3.set(p.pos.x, p.pos.y + 1, p.pos.z));
  if (p.alive && p.airborne) {
    // en vuelo: línea vertical hasta el suelo para leer la altura
    const gp = proj(_v1.set(p.pos.x, groundAt(p) + 0.2, p.pos.z)), tp = proj(center(p));
    g.strokeStyle = C.cyan; g.globalAlpha = 0.6; g.setLineDash([2, 3]);
    g.beginPath(); g.moveTo(tp.x, tp.y); g.lineTo(gp.x, gp.y); g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
    g.strokeStyle = C.cyan; g.beginPath(); g.ellipse(gp.x, gp.y, 9, 4, 0, 0, Math.PI * 2); g.stroke();
  }
  if (p.alive) {
    const pc = proj(center(p));
    g.strokeStyle = 'rgba(134,255,156,0.7)'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(pc.x, pc.y, 13, 0, Math.PI * 2); g.stroke(); g.lineWidth = 1;
  }
  const lf = proj(_v3.copy(p.pos).addScaledVector(fwd(p.heading, _v2), 14));
  g.strokeStyle = 'rgba(134,255,156,0.45)'; g.setLineDash([3, 3]);
  g.beginPath(); g.moveTo(ps.x, ps.y); g.lineTo(lf.x, lf.y); g.stroke(); g.setLineDash([]);
  // cursor / retícula
  let mx = mouse.x * VW, my = mouse.y * VH;
  if (state.track || state.input === 'keys') { const a = proj(state.aim); mx = a.x; my = a.y; }
  const FS = {
    READY: [C.main, 'FUEGO'], TURNING: [C.warn, 'GIRANDO TORSO'],
    FREE: [C.main, 'FUEGO'], ARC: [C.bad, 'FUERA DE ARCO DEL TORSO'], NOTARGET: ['rgba(134,255,156,0.45)', 'SIN BLANCO VISIBLE'],
  }[state.fireState ?? 'NOTARGET'];
  const col = FS[0];
  if (p.alive) txt(g, FS[1], mx, my + 24, { size: 8, align: 'center', color: col, glow: 2 });
  // hacia dónde apunta el torso (las armas sólo disparan si coincide con el blanco)
  if (p.alive) {
    const tf = fwd(p.heading + p.torsoYaw, _v2);
    const reach = state.target ? Math.min(state.targetDist, 260) : 60;
    const tp = proj(_v1.set(p.pos.x + tf.x * reach, p.pos.y + 7, p.pos.z + tf.z * reach));
    g.strokeStyle = col; g.globalAlpha = 0.5; g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(ps.x, ps.y); g.lineTo(tp.x, tp.y); g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
  }
  g.strokeStyle = col; g.lineWidth = 1.5;
  g.beginPath(); g.arc(mx, my, 7, 0, Math.PI * 2); g.stroke();
  g.beginPath();
  g.moveTo(mx - 13, my); g.lineTo(mx - 4, my); g.moveTo(mx + 4, my); g.lineTo(mx + 13, my);
  g.moveTo(mx, my - 13); g.lineTo(mx, my - 4); g.moveTo(mx, my + 4); g.lineTo(mx, my + 13);
  g.stroke(); g.lineWidth = 1;

  // paneles
  txt(g, state.training ? 'ENTRENAMIENTO' : `BATALLA · ${OBJ_NAME[state.battle?.mode] ?? ''}`, 12, 20, { size: 13, color: state.training ? C.cyan : C.main });
  txt(g, `PUNTOS ${String(state.score).padStart(6, '0')}`, 12, 36, { size: 11 });
  txt(g, `HOSTILES ${entities.filter(e => e.alive && hostile(e, player)).length}`, 12, 50, { size: 11, color: C.enemy });
  if (state.track) txt(g, 'SEGUIMIENTO AUTOMÁTICO [R]', 12, 66, { size: 10, color: C.cyan });
  else txt(g, state.input === 'keys' ? 'APUNTADO CON FLECHAS [R]' : 'APUNTADO CON RATÓN [R]', 12, 66, { size: 10, color: C.main });

  const R = 58;
  frame(g, VW - R * 2 - 18, 8, R * 2 + 10, R * 2 + 10, C.dim, 'RADAR 300m');
  drawRadar(g, VW - R - 13, 13 + R, R, p.pos, 0, radarBlips(), 300, state.time);

  const py = VH - 100;
  frame(g, 8, py, 110, 92, C.dim, 'DAÑOS');
  drawDamage(g, 25, py + 5, 7.5, p.armor, p.maxArmor, state.time);

  frame(g, 126, py, 176, 92, C.dim, 'ARMAS');
  drawWeapons(g, 132, py + 8, 164, p.weapons, p.armor, 15, 10, state.target ? state.targetDist : 0);
  txt(g, 'ESP/J G1 · F/K G2 · E/L G3', 132, py + 86, { size: 8, color: C.dim, glow: 0 });

  frame(g, VW - 160, py, 152, 92, C.dim, 'SISTEMAS');
  txt(g, 'CALOR', VW - 152, py + 13, { size: 9 });
  drawHeat(g, VW - 152, py + 16, 136, 10, p.heat, false, state.time);
  // propulsores de salto
  const jf = p.jumpFuel ?? 0;
  const jcol = p.jetting && jf > 0 ? C.warn : jf > 0.3 ? C.cyan : C.bad;
  txt(g, p.airborne ? 'SALTO · EN VUELO' : 'SALTO [SHIFT]', VW - 152, py + 37, { size: 9, color: jcol });
  txt(g, `${Math.round(p.pos.y - heightAt(p.pos.x, p.pos.z))}m`, VW - 16, py + 37, { size: 9, align: 'right', color: p.airborne ? C.white : C.dim, glow: 0 });
  g.strokeStyle = C.dim; g.strokeRect(VW - 151.5, py + 40.5, 135, 7);
  g.fillStyle = jcol; g.fillRect(VW - 150, py + 42, 132 * jf, 4);
  txt(g, 'ACELERADOR', VW - 152, py + 59, { size: 9 });
  const tx = VW - 152, tw = 136;
  g.strokeStyle = C.dim; g.strokeRect(tx + 0.5, py + 62.5, tw - 1, 9);
  const zero = tx + tw * 0.4 / 1.4;
  g.fillStyle = p.throttle < 0 ? C.warn : C.main;
  const tv = p.throttle / 1.4 * tw;
  g.fillRect(Math.min(zero, zero + tv), py + 64, Math.abs(tv), 6);
  g.strokeStyle = C.white; g.beginPath(); g.moveTo(zero, py + 60); g.lineTo(zero, py + 74); g.stroke();
  txt(g, `${Math.round(p.speed * 4.5)} KPH`, VW - 152, py + 87, { size: 12 });
  txt(g, `TORSO ${Math.round(THREE.MathUtils.radToDeg(p.torsoYaw))}°`, VW - 16, py + 87, { size: 9, align: 'right' });
}

function drawMenu() {
  g.fillStyle = 'rgba(0,8,3,0.55)';
  g.fillRect(0, 0, VW, VH);
  const cx = VW / 2;
  txt(g, 'STEEL HORIZON', cx, 110, { size: 46, align: 'center', glow: 18 });
  txt(g, 'SIMULADOR DE COMBATE MECH  ·  CLASE BATTLETECH', cx, 136, { size: 12, align: 'center', color: C.warn });
  const opts = [
    ['1', 'ENTRENAMIENTO', 'práctica libre · dianas · lecciones de control'],
    ['2', 'BATALLA 5 VS 5', 'asalto · defensa · conquista · escolta de convoy'],
    ['3', 'ESTRATEGIA 6 VS 6', 'mapa cenital · despliega y dirige tu compañía · pilota cualquier mech'],
  ];
  menuRects = [];
  opts.forEach(([k, a, b], i) => {
    const y = 160 + i * 60, w = 440, x = cx - w / 2;
    const hover = state.menuSel === i;
    frame(g, x, y, w, 50, hover ? C.main : C.dim);
    if (hover) { g.fillStyle = 'rgba(134,255,156,0.08)'; g.fillRect(x, y, w, 50); }
    txt(g, `[${k}] ${a}`, x + 16, y + 22, { size: 17, color: [C.cyan, C.warn, C.ally][i] });
    txt(g, b, x + 16, y + 40, { size: 10, color: C.dim, glow: 0 });
    menuRects.push({ x, y, w, h: 50, sel: i });
  });
  const lines = [
    'WASD MOVERSE · EL RATÓN APUNTA EL TORSO',
    'CLIC IZQ GRUPO 1 · CLIC DER GRUPO 2 · E GRUPO 3 (ESPACIO/F TAMBIÉN)',
    'SIN RATÓN: LAS FLECHAS APUNTAN Y DISPARAN · Q/TAB FIJAR BLANCO · R SEGUIMIENTO',
    'SHIFT PROPULSORES DE SALTO · V VISIÓN TÉRMICA · T PALETA CRT · ESC PAUSA',
  ];
  lines.forEach((l, i) => txt(g, l, cx, 360 + i * 15, { size: 10, align: 'center', color: C.main, glow: 2 }));
  if (Math.sin(state.time * 4) > 0) txt(g, '↑↓ + ENTER  ·  O PULSE 1 / 2 / 3', cx, 442, { size: 12, align: 'center', color: C.white });
  txt(g, `PALETA: ${['COLOR', 'ÁMBAR', 'FÓSFORO VERDE'][state.palette]}`, 10, VH - 10, { size: 9, color: C.dim, glow: 0 });
}
let menuRects = [];

function drawHud() {
  g.clearRect(0, 0, VW, VH);
  if (state.screen === 'menu') { drawMenu(); return; }
  if (state.screen === 'hangar') { drawHangar(); return; }
  if (mapView()) drawStrategyMap(); else drawTopHud();
  if (state.battleMode) { drawBattleHud(); if (state.battle && state.screen !== 'result') drawSquadPanel(); }
  if (state.training && state.screen === 'play') drawLessons();
  if (state.thermal) txt(g, '◉ TÉRMICO [V]', VW / 2, state.battleMode ? 68 : 16, { size: 10, align: 'center', color: C.warn });
  drawMessages();
  if (mapView()) { /* sin avisos del mech pilotado */ } else if (player.shutdown > 0 && state.screen === 'play') {
    txt(g, `APAGADO — REINICIO EN ${player.shutdown.toFixed(1)}s`, VW / 2, VH * 0.6, { size: 14, align: 'center', color: C.bad });
  } else if (player.heat > 80 && state.screen === 'play' && Math.sin(state.time * 10) > 0) {
    txt(g, '¡PELIGRO: CALOR CRÍTICO!', VW / 2, VH * 0.6, { size: 13, align: 'center', color: C.bad });
  }
  if (state.screen === 'pause') {
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillRect(0, 0, VW, VH);
    txt(g, 'PAUSA', VW / 2, VH / 2 - 20, { size: 30, align: 'center' });
    txt(g, 'ENTER / CLIC CONTINUAR  ·  H HANGAR  ·  M MENÚ', VW / 2, VH / 2 + 10, { size: 11, align: 'center', color: C.dim });
  }
  if (state.screen === 'result') drawResult();
  if (state.screen === 'dead') {
    g.fillStyle = 'rgba(30,0,0,0.35)'; g.fillRect(0, 0, VW, VH);
    txt(g, `${state.kills} DERRIBOS · ${state.score} PUNTOS`, VW / 2, VH / 2 + 30, { size: 13, align: 'center', color: C.white });
    txt(g, 'ENTER HANGAR  ·  M MENÚ PRINCIPAL', VW / 2, VH / 2 + 52, { size: 11, align: 'center', color: C.dim });
  }
}

// ---------------------------------------------------------------- batalla 5 vs 5
// Dos escuadras de 5 mechs con refuerzos limitados; al caer, el piloto se
// eyecta y reaparece en su base. Cuatro objetivos:
//   ASALTO    — tu escuadra captura el punto ALFA
//   DEFENSA   — tu escuadra impide que el enemigo lo capture
//   CONQUISTA — tres puntos (ALFA, BRAVO, CHARLIE); cada punto propio suma
//               puntuación; gana quien llegue antes a la meta
//   ESCOLTA   — tres camiones deben llegar a la extracción; el enemigo embosca
const ALLY_COLORS = { base: 0x56667c, dark: 0x20252c, accent: 0x3a80d0, glass: 0x60c0ff };
const ROSTER = { A: ['medium', 'light', 'heavy', 'medium'], B: ['light', 'medium', 'heavy', 'medium', 'light'] };
const BATTLE = { radius: 32, tickets: 10, respawnAI: 10, respawnPlayer: 8, conquestGoal: 250 };
const OBJ_TIME = { assault: 360, defense: 360, conquest: 420, escort: 480 };
const OBJECTIVES = ['assault', 'defense', 'conquest', 'escort'];
const OBJ_NAME = { assault: 'ASALTO', defense: 'DEFENSA', conquest: 'CONQUISTA', escort: 'ESCOLTA' };
const POINT_NAMES = ['ALFA', 'BRAVO', 'CHARLIE'];
const other = (t) => (t === 'A' ? 'B' : 'A');
const pods = [];
const lim = (v) => { v.x = clamp(v.x, -BOUND + 30, BOUND - 30); v.z = clamp(v.z, -BOUND + 30, BOUND - 30); return v; };

function battleMech(type, team, idx) {
  let e;
  if (type === 'cmd') {
    // estrategia: el mech configurado en el hangar es la unidad 1 de la compañía
    const ch = chassisById(hangar.chassis), cfg = cfgFor(ch), st = stats(ch, cfg);
    e = mechFromChassis(ch, cfg, { team, name: `LANZA-${idx}`, value: 200, ai: { range: clamp(st.maxRange * 0.55, 90, 220), skill: 0.8 } });
  } else {
    const t = ENEMY_TYPES[type];
    e = mechFromChassis(chassisById(t.ch), quickCfg(t.cfg), {
      team, name: team === 'A' ? `LANZA-${idx}` : `${t.name}-${idx}`,
      colors: team === 'A' ? ALLY_COLORS : ENEMY_COLORS[t.colors],
      armorMult: 0.9, speedMult: t.speedMult, value: t.value, ai: t.ai,
    });
  }
  e.btype = type;
  if (team === 'A') e.slot = (idx - 2) % 4;
  if (state.strategy && team === 'A') e.sid = idx;          // nº de unidad (teclas 1-6)
  e.ai.sense = 420;
  assignRole(e);
  return e;
}

// papel de la IA según el objetivo
function assignRole(e) {
  const b = state.battle, ai = e.ai;
  if (b.mode === 'assault' || b.mode === 'defense') {
    ai.goal = b.points[0].pos;
    ai.role = e.team === b.attackers ? 'attack' : 'defend';
    ai.leash = 40 + Math.random() * 50;
  } else if (b.mode === 'conquest') {
    ai.role = 'attack';
    chooseConquestGoal(e);
  } else {                                   // escolta
    const lead = convoyLead();
    ai.goal = lead ? lead.pos : b.extract;
    ai.role = 'defend';
    ai.leash = e.team === 'A' ? 30 + Math.random() * 15 : 90 + Math.random() * 50;
  }
}

function chooseConquestGoal(e) {
  const b = state.battle;
  const mine = (p) => p.owner === e.team && !p.contested;
  let cands = b.points.filter(p => !mine(p));
  if (!cands.length || Math.random() < 0.2) cands = b.points;           // a veces vigila uno propio
  let best = cands[0], bs = Infinity;
  for (const p of cands) {
    const d = Math.hypot(p.pos.x - e.pos.x, p.pos.z - e.pos.z) + Math.random() * 140;
    if (d < bs) { bs = d; best = p; }
  }
  e.ai.goal = best.pos; e.ai.goalPoint = best;
  e.ai.goalT = 8 + Math.random() * 8;
}

function spawnAtBase(e, team) {
  const base = state.battle.base[team];
  placeFree(e, base.x + (Math.random() - 0.5) * 50, base.z + (Math.random() - 0.5) * 50);
  e.heading = yawTo(e.pos, state.battle.focus);
  entities.push(e);
  moveEntity(e, 0.016);
  if (e.ai) assignRole(e);
  if (state.strategy && team === 'A' && e.ai) e.cmd = { type: 'hold', pos: e.pos.clone() };
  return e;
}

function buildBeacon(p, r, posts = 28) {
  const group = new THREE.Group();
  group.userData.keep = true;
  const capMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const postMat = new THREE.MeshLambertMaterial({ color: 0x2a2a28, flatShading: true });
  for (let i = 0; i < posts; i++) {
    const a = i / posts * Math.PI * 2;
    const x = p.x + Math.sin(a) * r, z = p.z + Math.cos(a) * r, y = heightAt(x, z);
    const post = new THREE.Mesh(boxGeo, postMat);
    post.scale.set(0.5, 2.6, 0.5); post.position.set(x, y + 1.3, z);
    const cap = new THREE.Mesh(boxGeo, capMat);
    cap.scale.set(0.8, 0.45, 0.8); cap.position.set(x, y + 2.8, z);
    group.add(post, cap);
  }
  const beamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false });
  const beamMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 220, 10, 1, true), beamMat);
  beamMesh.position.set(p.x, p.y + 110, p.z);
  group.add(beamMesh);
  scene.add(group);
  return { group, capMat, beamMat };
}

// punto libre (seco y sin edificios); en la ciudad, la plaza más cercana
function findSpot(x, z, used = []) {
  const spots = world.openSpots.filter(s => !used.some(u => u.distanceTo(s) < 60));
  if (spots.length) {
    let best = spots[0], bd = Infinity;
    for (const s of spots) { const d = Math.hypot(s.x - x, s.z - z); if (d < bd) { bd = d; best = s; } }
    return best.clone();
  }
  const tmp = { radius: 14, pos: V() };
  placeFree(tmp, x, z);
  return tmp.pos.clone();
}

function makePoint(name, pos) {
  return { name, pos, prog: 0, owner: null, contested: false, inside: { A: 0, B: 0 }, beacon: buildBeacon(pos, BATTLE.radius), milestone: 0 };
}

// ---- convoy
function createConvoyTruck(i) {
  const model = buildTruck();
  scene.add(model.root);
  return {
    kind: 'convoy', name: `CAMIÓN-${i + 1}`, model, isPlayer: false, team: 'A',
    pos: V(), heading: 0, torsoYaw: 0, pitch: 0, throttle: 0, speed: 0,
    maxSpeed: 6.5, baseSpeed: 6.5, turnRate: 0.8, heat: 0, dissip: 10,
    armor: { CT: 80 }, maxArmor: { CT: 80 }, weapons: [], alive: true,
    radius: 4, centerH: 2.6, hitR: 4.2, shutdown: 0, deadT: 0, ai: null, value: 0,
    wp: 1, arrived: false, stuck: 0,
  };
}
const convoyLead = () => {
  const b = state.battle;
  return b && b.convoy ? b.convoy.filter(c => c.alive && !c.arrived).sort((a, c) => c.wp - a.wp)[0] : null;
};
function routeProgress(t) {
  const r = state.battle.route;
  let d = 0;
  for (let i = 1; i < t.wp && i < r.length; i++) d += r[i].distanceTo(r[i - 1]);
  if (t.wp < r.length) d += Math.max(0, r[t.wp].distanceTo(r[t.wp - 1]) - Math.hypot(r[t.wp].x - t.pos.x, r[t.wp].z - t.pos.z));
  return t.arrived ? state.battle.routeLen : d;
}
// abre un pasillo para el convoy (fuera de la ciudad, las calles ya están libres)
function clearCorridor(route, w) {
  for (const o of world.obstacles) {
    if (!o.alive) continue;
    const half = Math.max(o.box.max.x - o.box.min.x, o.box.max.z - o.box.min.z) / 2;
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1], c = route[i];
      const ab = _v1.copy(c).sub(a).setY(0), ap = _v2.set(o.cx - a.x, 0, o.cz - a.z);
      const t = clamp(ap.dot(ab) / ab.lengthSq(), 0, 1);
      const d = Math.hypot(o.cx - (a.x + ab.x * t), o.cz - (a.z + ab.z * t));
      if (d < w + half) { o.alive = false; o.mesh.visible = false; break; }
    }
  }
}
function updateConvoy(dt) {
  const b = state.battle;
  b.convoyDelay -= dt;
  for (let i = 0; i < b.convoy.length; i++) {
    const t = b.convoy[i];
    if (!t.alive || t.arrived) { t.throttle = 0; continue; }
    if (b.convoyDelay > 0) { t.throttle = 0; continue; }
    const target = b.route[t.wp];
    if (Math.hypot(target.x - t.pos.x, target.z - t.pos.z) < 9) {
      t.wp++;
      if (t.wp >= b.route.length) {
        t.arrived = true; t.throttle = 0; b.arrived++;
        msg(`${t.name} EN LA EXTRACCIÓN (${b.arrived}/3)`, C.ally, 3); sfx.beep(0.8, 1320);
        continue;
      }
    }
    const goal = b.route[t.wp];
    t.heading = wrap(t.heading + clamp(wrap(yawTo(t.pos, goal) - t.heading), -t.turnRate * dt, t.turnRate * dt));
    // mantener la distancia con el camión de delante
    const ahead = b.convoy.slice(0, i).reverse().find(c => c.alive && !c.arrived);
    t.throttle = ahead && Math.hypot(ahead.pos.x - t.pos.x, ahead.pos.z - t.pos.z) < 15 ? 0.15 : 1;
    if ((t.realSpeed ?? 1) < 0.4 && t.throttle > 0.5) t.stuck += dt; else t.stuck = 0;
    if (t.stuck > 2.5) { t.heading += (Math.random() - 0.5) * 1.5; t.stuck = 0; }
  }
  const lead = convoyLead();
  b.progress = Math.max(0, ...b.convoy.filter(c => c.alive || c.arrived).map(routeProgress)) / b.routeLen;
  if (lead) for (const e of entities) if (e.alive && e.ai) e.ai.goal = lead.pos;
}

// ---- inicio
function startBattle() {
  const mode = hangar.objective;
  const b = state.battle = {
    mode, attackers: mode === 'defense' ? 'B' : 'A', radius: BATTLE.radius, timer: OBJ_TIME[mode],
    tickets: { A: BATTLE.tickets, B: BATTLE.tickets }, respawns: [], over: false,
    counter: { A: 5, B: 5 }, order: { type: 'free' }, points: [], score: { A: 0, B: 0 },
  };
  const a = Math.random() * Math.PI * 2;
  const dir = V().set(Math.sin(a), 0, Math.cos(a)), perp = V().set(dir.z, 0, -dir.x);
  if (mode === 'assault' || mode === 'defense') {
    const p = findSpot((Math.random() - 0.5) * 140, (Math.random() - 0.5) * 140);
    b.points.push(makePoint('ALFA', p));
    b.focus = p;
    b.base = { [b.attackers]: lim(p.clone().addScaledVector(dir, 290)), [other(b.attackers)]: lim(p.clone().addScaledVector(dir, -95)) };
  } else if (mode === 'conquest') {
    const c = findSpot((Math.random() - 0.5) * 60, (Math.random() - 0.5) * 60);
    const used = [c];
    const p1 = findSpot(...[c.clone().addScaledVector(dir, 190).addScaledVector(perp, 50)].map(v => lim(v)).flatMap(v => [v.x, v.z]), used); used.push(p1);
    const p2 = findSpot(...[c.clone().addScaledVector(dir, -190).addScaledVector(perp, -50)].map(v => lim(v)).flatMap(v => [v.x, v.z]), used);
    [p1, c, p2].forEach((p, i) => b.points.push(makePoint(POINT_NAMES[i], p)));
    b.focus = c;
    b.base = { A: lim(c.clone().addScaledVector(perp, -300)), B: lim(c.clone().addScaledVector(perp, 300)) };
  } else {
    // ruta del convoy: en la ciudad, por una calle recta; fuera, una línea quebrada
    let route;
    if (world.Z.city) {
      const pitch = world.Z.city.block + world.Z.city.street;
      const sz = world.Z.city.block + world.Z.city.street / 2;
      const horiz = Math.random() < 0.5, sg = Math.random() < 0.5 ? 1 : -1;
      route = [-320, -110, 110, 320].map(u => horiz ? V().set(u * sg, 0, sz) : V().set(sz - pitch, 0, u * sg));
    } else {
      const S = dir.clone().multiplyScalar(-310), E = dir.clone().multiplyScalar(310);
      route = [S, S.clone().lerp(E, 0.33).addScaledVector(perp, 60), S.clone().lerp(E, 0.66).addScaledVector(perp, -60), E].map(lim);
      clearCorridor(route, 10);
    }
    route.forEach(p => { p.y = heightAt(p.x, p.z); });
    b.route = route;
    b.routeLen = route.reduce((s, p, i) => s + (i ? p.distanceTo(route[i - 1]) : 0), 0);
    b.extract = route[route.length - 1].clone();
    b.extractBeacon = buildBeacon(b.extract, 20, 18);
    b.extractBeacon.capMat.color.setHex(0x40ff80); b.extractBeacon.beamMat.color.setHex(0x40ff80);
    b.focus = route[1];
    b.convoy = []; b.arrived = 0; b.progress = 0; b.convoyDelay = 8;
    const d0 = route[1].clone().sub(route[0]).setY(0).normalize();
    for (let i = 0; i < 3; i++) {
      const t = createConvoyTruck(i);
      t.pos.copy(route[0]).addScaledVector(d0, -i * 16);
      t.pos.y = heightAt(t.pos.x, t.pos.z);
      t.heading = yawTo(t.pos, route[1]);
      entities.push(t); moveEntity(t, 0.016);
      b.convoy.push(t);
    }
    const amb = route[0].clone().lerp(route[route.length - 1], 0.6);
    const side = world.Z.city ? V().set(d0.z, 0, -d0.x) : perp;
    b.base = { A: lim(route[0].clone().addScaledVector(d0, -45)), B: lim(amb.addScaledVector(side, 170)) };
  }
  // escuadras
  state.ejected = false; state.ejectHold = 0; state.deaths = 0;
  if (state.strategy) { startStrategy(); return; }
  player.name = 'LANZA-1';
  entities.splice(entities.indexOf(player), 1);
  spawnAtBase(player, 'A');
  ROSTER.A.forEach((t, i) => spawnAtBase(battleMech(t, 'A', i + 2), 'A'));
  ROSTER.B.forEach((t, i) => spawnAtBase(battleMech(t, 'B', i + 1), 'B'));
  const intro = {
    assault: 'ASALTO — CAPTURAD EL PUNTO ALFA', defense: 'DEFENSA — PROTEGED EL PUNTO ALFA',
    conquest: `CONQUISTA — CONTROLAD LOS PUNTOS · META ${BATTLE.conquestGoal}`, escort: 'ESCOLTA — LLEVAD EL CONVOY A LA EXTRACCIÓN',
  }[mode];
  msg(intro, C.warn, 5);
  msg('1-4 ÓRDENES A LA ESCUADRA · Z MANTENIDO: EYECCIÓN · B VISTA', C.dim, 6);
}

// ---- eyección
function eject(e, isPlayer) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(boxGeo, new THREE.MeshLambertMaterial({ color: 0x8a8a80, flatShading: true }));
  body.scale.set(1.4, 1.1, 1.8);
  const glass = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({ color: e.team === 'A' ? 0x60c0ff : 0xff6040 }));
  glass.scale.set(1.0, 0.4, 0.1); glass.position.set(0, 0.2, -0.92);
  const chute = new THREE.Mesh(new THREE.ConeGeometry(4.5, 2.4, 8, 1, true),
    new THREE.MeshLambertMaterial({ color: e.team === 'A' ? 0x3a70c0 : 0xd06020, side: THREE.DoubleSide, flatShading: true }));
  chute.position.y = 7; chute.visible = false;
  const cable = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({ color: 0x222222 }));
  cable.scale.set(0.08, 5.5, 0.08); cable.position.y = 3.6; cable.visible = false;
  g.add(body, glass, chute, cable);
  e.model.root.updateMatrixWorld(true);
  e.model.cockpit.getWorldPosition(g.position);
  g.rotation.y = e.heading + (e.torsoYaw || 0);
  g.userData.heat = 0.85;
  scene.add(g);
  pods.push({ mesh: g, chute, cable, vel: V().set((Math.random() - 0.5) * 6, 34, (Math.random() - 0.5) * 6), t: 0, landed: false, player: isPlayer });
  sfx.missile(volAt(g.position));
  return pods[pods.length - 1];
}

function updatePods(dt) {
  for (let i = pods.length - 1; i >= 0; i--) {
    const p = pods[i];
    p.t += dt;
    if (!p.landed) {
      p.vel.y -= 20 * dt;
      if (p.vel.y < 3 && !p.chute.visible) { p.chute.visible = p.cable.visible = true; }
      if (p.chute.visible) { p.vel.y = Math.max(p.vel.y, -5); p.vel.x *= 1 - dt * 0.3; p.vel.z *= 1 - dt * 0.3; p.mesh.rotation.z = Math.sin(p.t * 1.7) * 0.12; }
      else if (Math.random() < 0.8) { particle(p.mesh.position.clone(), V().set(0, -4, 0), 0x6a625a, 1.2, 0.7, 1.4, false); particle(p.mesh.position.clone(), V(), 0xffa040, 0.1, 0.8, 0, true); }
      p.mesh.position.addScaledVector(p.vel, dt);
      const gy = heightAt(p.mesh.position.x, p.mesh.position.z) + 0.6;
      if (p.mesh.position.y <= gy && p.vel.y < 0) {
        p.landed = true; p.mesh.position.y = gy; p.mesh.rotation.z = 0.25;
        p.chute.scale.set(1.2, 0.15, 1.2); p.chute.position.set(3, -0.4, 0); p.cable.visible = false;
      }
    }
    if (!p.player && p.t > 20) { scene.remove(p.mesh); pods.splice(i, 1); }
  }
}
const playerPod = () => pods.find(p => p.player);

function respawnPlayer() {
  const old = player;
  old.isPlayer = false;                      // el resto se limpia solo
  const pp = pods.findIndex(p => p.player);
  if (pp >= 0) { scene.remove(pods[pp].mesh); pods.splice(pp, 1); }
  player = newPlayer();
  player.name = 'LANZA-1';
  spawnAtBase(player, 'A');
  state.ejected = false;
  state.target = null;
  applyMode();
  sfx.powerup();
  msg('NUEVO MECH DESPLEGADO EN LA BASE', C.cyan, 3);
}

// ---- actualización
const ownerColor = (t) => (t === 'A' ? 0x4090ff : t === 'B' ? 0xff4020 : 0xffffff);
function paintBeacon(p, col) {
  if (p.contested && Math.sin(state.time * 10) > 0) col.setHex(0xffb020);
  p.beacon.capMat.color.copy(col);
  p.beacon.beamMat.color.copy(col);
  p.beacon.beamMat.opacity = 0.22 + 0.1 * Math.sin(state.time * 3);
}
function countInside(p) {
  const ins = { A: 0, B: 0 };
  for (const e of entities) if (e.alive && e.kind !== 'convoy' && Math.hypot(e.pos.x - p.pos.x, e.pos.z - p.pos.z) < BATTLE.radius) ins[e.team]++;
  p.inside = ins;
  p.contested = ins.A > 0 && ins.B > 0;
  return ins;
}

function updateAssault(dt) {
  const b = state.battle, p = b.points[0];
  const ins = countInside(p);
  const att = b.attackers, def = other(att), ours = att === 'A';
  if (ins[att] > 0 && ins[def] === 0) p.prog = Math.min(100, p.prog + (1.4 + 0.6 * Math.min(ins[att], 3)) * dt);
  else if (ins[def] > 0 && ins[att] === 0) p.prog = Math.max(0, p.prog - 1.5 * dt);
  for (const m of [25, 50, 75]) if (p.prog >= m && p.milestone < m) {
    p.milestone = m;
    msg(ours ? `CAPTURA AL ${m}%` : `¡EL ENEMIGO CAPTURA EL PUNTO: ${m}%!`, ours ? C.ally : C.bad, 2.5);
    sfx.beep(0.7, ours ? 1100 : 500);
  }
  if (p.prog < p.milestone - 25) p.milestone -= 25;
  if (p.contested && !p.wasContested) msg('PUNTO ALFA DISPUTADO', C.warn, 2);
  p.wasContested = p.contested;
  paintBeacon(p, new THREE.Color(0xffffff).lerp(new THREE.Color(ownerColor(att)), p.prog / 100));
  if (p.prog >= 100) return endBattle(att, ours ? 'PUNTO ALFA CAPTURADO' : 'EL ENEMIGO HA CAPTURADO EL PUNTO ALFA');
  if (b.timer <= 0) return endBattle(def, ours ? 'TIEMPO AGOTADO — NO SE CAPTURÓ EL PUNTO' : 'PUNTO ALFA DEFENDIDO HASTA EL FINAL');
}

function updateConquest(dt) {
  const b = state.battle;
  for (const p of b.points) {
    const ins = countInside(p);
    const rate = (n) => 4 + 1.5 * Math.min(n, 3);
    if (ins.A > 0 && ins.B === 0) p.prog = Math.min(100, p.prog + rate(ins.A) * dt);
    else if (ins.B > 0 && ins.A === 0) p.prog = Math.max(-100, p.prog - rate(ins.B) * dt);
    const owner = p.prog >= 100 ? 'A' : p.prog <= -100 ? 'B' : p.owner === 'A' && p.prog > 0 ? 'A' : p.owner === 'B' && p.prog < 0 ? 'B' : null;
    if (owner !== p.owner) {
      if (owner === 'A') { msg(`${p.name} CAPTURADO`, C.ally, 2.5); sfx.beep(0.8, 1200); }
      else if (owner === 'B') { msg(`¡EL ENEMIGO HA TOMADO ${p.name}!`, C.bad, 2.5); sfx.beep(0.8, 450); }
      else msg(`${p.name} NEUTRALIZADO`, C.warn, 2);
      p.owner = owner;
    }
    if (p.contested && !p.wasContested) msg(`${p.name} DISPUTADO`, C.warn, 1.5);
    p.wasContested = p.contested;
    if (p.owner) b.score[p.owner] += dt;
    const k = Math.abs(p.prog) / 100;
    paintBeacon(p, new THREE.Color(0xffffff).lerp(new THREE.Color(ownerColor(p.prog >= 0 ? 'A' : 'B')), k));
  }
  // la IA reparte sus objetivos
  for (const e of entities) {
    if (!e.alive || !e.ai) continue;
    e.ai.goalT = (e.ai.goalT ?? 0) - dt;
    const gp = e.ai.goalPoint;
    if (e.ai.goalT <= 0 || (gp && gp.owner === e.team && !gp.contested && Math.random() < dt * 0.3)) chooseConquestGoal(e);
  }
  const G = BATTLE.conquestGoal;
  if (b.score.A >= G) return endBattle('A', 'META DE CONQUISTA ALCANZADA');
  if (b.score.B >= G) return endBattle('B', 'EL ENEMIGO HA ALCANZADO LA META');
  if (b.timer <= 0) {
    if (Math.floor(b.score.A) === Math.floor(b.score.B)) return endBattle(null, 'TIEMPO AGOTADO — EMPATE');
    return endBattle(b.score.A > b.score.B ? 'A' : 'B', 'TIEMPO AGOTADO — GANA QUIEN MÁS PUNTOS SUMA');
  }
}

function updateEscort(dt) {
  const b = state.battle;
  updateConvoy(dt);
  const lost = b.convoy.filter(c => !c.alive).length;
  if (b.arrived >= 2) return endBattle('A', `CONVOY A SALVO (${b.arrived}/3 CAMIONES)`);
  if (lost >= 2) return endBattle('B', 'CONVOY DESTRUIDO');
  if (b.timer <= 0) return endBattle('B', 'EL CONVOY NO LLEGÓ A TIEMPO');
}

function updateBattle(dt) {
  const b = state.battle;
  if (!b || b.over) return;
  b.timer -= dt;
  // refuerzos
  for (let i = b.respawns.length - 1; i >= 0; i--) {
    const r = b.respawns[i];
    r.t -= dt;
    if (r.t > 0) continue;
    b.respawns.splice(i, 1);
    if (r.player) respawnPlayer();
    else {
      const e = spawnAtBase(battleMech(r.type, r.team, r.sid ?? ++b.counter[r.team]), r.team);
      if (state.strategy && r.team === 'A') { msg(`${e.name} REINCORPORADO EN LA BASE`, C.ally, 2.5); sfx.radio(); }
    }
  }
  if (b.order.type === 'attack' && !b.order.target.alive) {
    b.order = { type: 'free' };
    msg('BLANCO DE LA ESCUADRA ELIMINADO — LIBRE ACCIÓN', C.ally, 2.5);
    sfx.radio();
  }
  // eyección manual (mantener Z)
  if (player.alive && keys.KeyZ && (!state.strategy || state.strat.view === 'pilot')) {
    state.ejectHold += dt;
    if (state.ejectHold > 1.2) { state.ejectHold = 0; player.lastHitBy = null; kill(player); }
  } else state.ejectHold = 0;
  // objetivo
  if (b.mode === 'conquest') updateConquest(dt);
  else if (b.mode === 'escort') updateEscort(dt);
  else updateAssault(dt);
  if (b.over) return;
  for (const t of ['A', 'B']) {
    if (b.tickets[t] <= 0 && !entities.some(e => e.alive && e.team === t && e.kind === 'mech') && !b.respawns.some(r => r.team === t))
      return endBattle(other(t), t === 'A' ? 'ESCUADRA ANIQUILADA — SIN REFUERZOS' : 'FUERZAS ENEMIGAS ANIQUILADAS');
  }
}

function endBattle(winner, reason) {
  const b = state.battle;
  b.over = true;
  state.screen = 'result';
  state.result = { win: winner === 'A', draw: winner === null, reason };
  player.model.root.visible = true;
  camera.fov = FOV_TOP; camera.near = 1; camera.updateProjectionMatrix();
  if (state.result.win) sfx.powerup(); else sfx.shutdown();
}

function battleKill(e) {
  const b = state.battle;
  if (!b || b.over || e.kind === 'convoy') return;
  if (e.kind === 'mech') eject(e, e.isPlayer);
  if (b.tickets[e.team] > 0) {
    b.tickets[e.team]--;
    b.respawns.push({ team: e.team, type: e.btype, sid: e.sid, player: e.isPlayer, t: e.isPlayer ? BATTLE.respawnPlayer : BATTLE.respawnAI });
  }
}

// ---- HUD
// marcador de un lugar (se pega al borde de la pantalla si queda fuera)
function drawPlaceMarker(pos, label, col, inside) {
  const focus = state.ejected && playerPod() ? playerPod().mesh.position : player.pos;
  const d = Math.round(Math.hypot(pos.x - focus.x, pos.z - focus.z));
  const wp = pos.clone(); wp.y += 14;
  const pr = wp.project(camera);
  let x = (pr.x + 1) / 2 * VW, y = (1 - pr.y) / 2 * VH;
  if (pr.z > 1) { x = VW - x; y = VH - 10; }
  const m = 30, top = 60, bottom = VH - 140;
  const off = x < m || x > VW - m || y < top || y > bottom || pr.z > 1;
  x = clamp(x, m, VW - m); y = clamp(y, top, bottom);
  g.strokeStyle = col; g.lineWidth = 2;
  g.beginPath(); g.moveTo(x, y - 8); g.lineTo(x + 8, y); g.lineTo(x, y + 8); g.lineTo(x - 8, y); g.closePath(); g.stroke();
  g.lineWidth = 1;
  txt(g, `${label} ${d}m${off ? ' ►' : ''}`, x, y + 20, { size: 9, align: 'center', color: col, glow: 3 });
}
const cssOwner = (t) => (t === 'A' ? C.ally : t === 'B' ? C.enemy : C.white);

function drawBattleHud() {
  const b = state.battle;
  if (!b) return;
  // marcadores (en el mapa estratégico se dibujan sobre el propio mapa)
  if (mapView()) { /* nada */ } else if (b.mode === 'escort') {
    drawPlaceMarker(b.extract, 'EXTRACCIÓN', '#40ff80', 0);
    const lead = convoyLead();
    if (lead) drawPlaceMarker(lead.pos, 'CONVOY', C.white, 0);
  } else for (const p of b.points) {
    const col = p.contested ? C.warn : b.mode === 'conquest' ? cssOwner(p.owner) : p.prog > 0 ? cssOwner(b.attackers) : C.white;
    drawPlaceMarker(p.pos, p.name, col, BATTLE.radius);
  }
  const cx = VW / 2, y = 8;
  const w = 220, x = cx - w / 2, by = y + 15;
  const title = {
    assault: 'ASALTO · CAPTURA EL PUNTO ALFA', defense: 'DEFENSA · PROTEGE EL PUNTO ALFA',
    conquest: `CONQUISTA · META ${BATTLE.conquestGoal}`, escort: 'ESCOLTA · LLEVA EL CONVOY A LA EXTRACCIÓN',
  }[b.mode];
  txt(g, title, cx, y + 10, { size: 10, align: 'center', color: C.white, glow: 3 });
  let status = '';
  if (b.mode === 'conquest') {
    const bw = 64;
    b.points.forEach((p, i) => {
      const px = x + i * (bw + 14);
      g.fillStyle = 'rgba(0,10,4,0.6)'; g.fillRect(px, by, bw, 12);
      g.strokeStyle = p.contested && Math.sin(state.time * 8) > 0 ? C.warn : cssOwner(p.owner); g.strokeRect(px + 0.5, by + 0.5, bw - 1, 11);
      const f = Math.abs(p.prog) / 100;
      g.fillStyle = p.prog >= 0 ? C.ally : C.enemy; g.globalAlpha = p.owner ? 0.9 : 0.5;
      g.fillRect(px + 2, by + 2, (bw - 4) * f, 8); g.globalAlpha = 1;
      txt(g, p.name[0], px + bw / 2, by + 10, { size: 9, align: 'center', color: C.white, glow: 2 });
    });
    status = `${Math.floor(b.score.A)} — ${Math.floor(b.score.B)}`;
  } else {
    const f = b.mode === 'escort' ? b.progress : b.points[0].prog / 100;
    g.fillStyle = 'rgba(0,10,4,0.6)'; g.fillRect(x, by, w, 10);
    g.strokeStyle = C.dim; g.strokeRect(x + 0.5, by + 0.5, w - 1, 10);
    g.fillStyle = b.mode === 'escort' ? '#40ff80' : cssOwner(b.attackers);
    g.fillRect(x + 2, by + 2, (w - 4) * f, 6);
    if (b.mode === 'escort') {
      const alive = b.convoy.filter(c => c.alive && !c.arrived).length;
      status = b.convoyDelay > 0 ? `SALIDA EN ${Math.ceil(b.convoyDelay)}s` : `RUTA ${Math.floor(f * 100)}% · A SALVO ${b.arrived}/3 · EN RUTA ${alive}`;
    } else {
      const p = b.points[0];
      const st = p.contested ? (Math.sin(state.time * 8) > 0 ? 'DISPUTADO' : '') : p.inside[b.attackers] > 0 ? `CAPTURANDO ×${p.inside[b.attackers]}` : p.inside[other(b.attackers)] > 0 ? 'RECUPERANDO' : '';
      status = `${Math.floor(p.prog)}%  ${st}`;
    }
  }
  txt(g, status, cx, by + 22, { size: 9, align: 'center', color: C.white, glow: 2 });
  const mm = Math.max(0, Math.ceil(b.timer)), tt = `${Math.floor(mm / 60)}:${String(mm % 60).padStart(2, '0')}`;
  txt(g, `AZUL ${b.tickets.A}`, x - 8, by + 10, { size: 10, align: 'right', color: C.ally });
  txt(g, `ROJO ${b.tickets.B}`, x + w + 8, by + 10, { size: 10, color: C.enemy });
  txt(g, tt, cx, by + 34, { size: 11, align: 'center', color: b.timer < 60 ? C.bad : C.white });
  // mechs vivos por equipo (y camiones en escolta)
  const alive = (t) => entities.filter(e => e.alive && e.team === t && e.kind === 'mech').length;
  for (let i = 0; i < (b.size ?? 5); i++) {
    g.fillStyle = i < alive('A') ? C.ally : 'rgba(95,168,255,0.2)'; g.fillRect(x + i * 8, by + 28, 6, 4);
    g.fillStyle = i < alive('B') ? C.enemy : 'rgba(255,90,64,0.2)'; g.fillRect(x + w - 6 - i * 8, by + 28, 6, 4);
  }
  if (b.mode === 'escort') b.convoy.forEach((c, i) => {
    const r = c.alive ? c.armor.CT / c.maxArmor.CT : 0;
    g.strokeStyle = c.arrived ? '#40ff80' : c.alive ? C.white : C.bad;
    g.strokeRect(x + 50 + i * 42 + 0.5, by + 40.5, 36, 5);
    g.fillStyle = c.arrived ? '#40ff80' : r > 0.5 ? C.main : C.warn; g.fillRect(x + 52 + i * 42, by + 42, 32 * r, 2);
  });
  // eyección
  if (state.ejected && state.screen === 'play') {
    txt(g, 'EYECTADO', cx, VH * 0.56, { size: 26, align: 'center', color: C.warn, glow: 14 });
    const r = b.respawns.find(r => r.player);
    txt(g, r ? `REAPARICIÓN EN LA BASE EN ${Math.ceil(r.t)}s` : 'SIN REFUERZOS — ESPERA EL FINAL DE LA BATALLA', cx, VH * 0.56 + 22, { size: 12, align: 'center', color: C.white });
  } else if (state.ejectHold > 0) {
    const f = state.ejectHold / 1.2;
    txt(g, 'EYECCIÓN…', cx, VH * 0.62, { size: 12, align: 'center', color: C.bad });
    g.strokeStyle = C.bad; g.strokeRect(cx - 60.5, VH * 0.62 + 6.5, 120, 8);
    g.fillStyle = C.bad; g.fillRect(cx - 58, VH * 0.62 + 9, 116 * f, 4);
  }
}

function drawResult() {
  const r = state.result, b = state.battle;
  g.fillStyle = r.draw ? 'rgba(20,20,0,0.45)' : r.win ? 'rgba(0,20,40,0.45)' : 'rgba(40,0,0,0.45)'; g.fillRect(0, 0, VW, VH);
  txt(g, r.draw ? 'EMPATE' : r.win ? 'VICTORIA' : 'DERROTA', VW / 2, VH / 2 - 30, { size: 40, align: 'center', color: r.draw ? C.warn : r.win ? C.ally : C.bad, glow: 18 });
  txt(g, r.reason, VW / 2, VH / 2, { size: 13, align: 'center', color: C.white });
  txt(g, `DERRIBOS ${state.kills} · MECHS PERDIDOS ${state.deaths} · PUNTOS ${state.score}`, VW / 2, VH / 2 + 24, { size: 11, align: 'center', color: C.main });
  const extra = b.mode === 'conquest' ? ` · MARCADOR ${Math.floor(b.score.A)}–${Math.floor(b.score.B)}` : '';
  txt(g, `${OBJ_NAME[b.mode]} · REFUERZOS AZUL ${b.tickets.A} · ROJO ${b.tickets.B}${extra}`, VW / 2, VH / 2 + 42, { size: 10, align: 'center', color: C.dim, glow: 0 });
  txt(g, 'ENTER HANGAR  ·  M MENÚ PRINCIPAL', VW / 2, VH / 2 + 68, { size: 11, align: 'center', color: C.dim });
}

// ---------------------------------------------------------------- órdenes de escuadra
// 1 SEGUIDME · 2 ATACAD MI BLANCO · 3 OBJETIVO · 4 LIBRE ACCIÓN
const SLOTS = [[-14, 12], [14, 12], [-26, 24], [26, 24]];   // [derecha, atrás] relativo al jugador
function followSlot(e) {
  const [ox, oz] = SLOTS[(e.slot ?? 0) % SLOTS.length];
  const h = player.heading, c = Math.cos(h), sn = Math.sin(h);
  // derecha = (cos, -sin) · atrás = (sin, cos)
  return _v3.set(player.pos.x + c * ox + sn * oz, 0, player.pos.z - sn * ox + c * oz).clone();
}
const ORDER_KEYS = { Digit1: 'follow', Numpad1: 'follow', Digit2: 'attack', Numpad2: 'attack', Digit3: 'point', Numpad3: 'point', Digit4: 'free', Numpad4: 'free' };
function orderName(o) {
  const b = state.battle;
  if (o.type === 'follow') return 'SEGUIDME';
  if (o.type === 'attack') return `ATACAD A ${o.target.name}`;
  if (o.type === 'point') {
    if (b.mode === 'escort') return 'PROTEGED EL CONVOY';
    if (b.mode === 'conquest') return `TOMAD ${o.point.name}`;
    return b.attackers === 'A' ? 'TOMAD EL PUNTO ALFA' : 'DEFENDED EL PUNTO ALFA';
  }
  return 'LIBRE ACCIÓN';
}
function issueOrder(type) {
  const b = state.battle;
  if (!b || b.over) return;
  if (type === 'attack') {
    if (!state.target || !state.target.alive || !hostile(state.target, player)) { msg('SIN BLANCO FIJADO — PULSA Q PRIMERO', C.warn, 2); sfx.beep(0.5, 300); return; }
    b.order = { type, target: state.target };
  } else if (type === 'point' && b.mode === 'conquest') {
    // el punto más cercano al jugador que aún no sea nuestro
    const cands = b.points.filter(p => p.owner !== 'A' || p.contested);
    const list = cands.length ? cands : b.points;
    const pp = player.pos;
    const point = list.reduce((a, c) => (Math.hypot(c.pos.x - pp.x, c.pos.z - pp.z) < Math.hypot(a.pos.x - pp.x, a.pos.z - pp.z) ? c : a));
    b.order = { type, point };
  } else b.order = { type };
  msg(`ORDEN: ${orderName(b.order)}`, C.ally, 2.5);
  sfx.radio();
  for (const e of entities) if (e.alive && e.ai && e.team === 'A') e.ai.scan = 0;
  const allies = entities.filter(e => e.alive && e.ai && e.team === 'A');
  if (allies.length) {
    const a = allies[Math.floor(Math.random() * allies.length)];
    const reply = ['RECIBIDO', 'ENTENDIDO', 'EN MARCHA', 'AFIRMATIVO', 'A LA ORDEN'][Math.floor(Math.random() * 5)];
    setTimeout(() => { if (state.battle === b) { msg(`${a.name}: ${reply}`, C.ally, 2); sfx.radio(); } }, 450);
  } else msg('NO QUEDAN ALIADOS EN COMBATE', C.dim, 2);
}

// panel de estado de la escuadra
function drawSquadPanel() {
  if (state.strategy) { if (!mapView()) drawPilotPanel(); return; }
  const b = state.battle;
  const allies = entities.filter(e => e.team === 'A' && !e.isPlayer && e.ai && (e.alive || e.deadT < 6))
    .sort((a, c) => (a.slot ?? 0) - (c.slot ?? 0)).slice(0, 4);
  const w = 176, x = VW - w - 8, y = 140;
  const h = 36 + allies.length * 12 + 14;
  g.fillStyle = 'rgba(0,8,20,0.6)'; g.fillRect(x, y, w, h);
  g.strokeStyle = 'rgba(95,168,255,0.45)'; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  txt(g, 'ESCUADRA', x + 6, y + 11, { size: 9, color: C.ally, glow: 2 });
  txt(g, `ORDEN: ${orderName(b.order)}`, x + 6, y + 23, { size: 8, color: C.white, glow: 2 });
  allies.forEach((e, i) => {
    const yy = y + 36 + i * 12;
    const r = e.alive ? e.armor.CT / e.maxArmor.CT : 0;
    txt(g, e.name, x + 6, yy, { size: 8, color: e.alive ? C.ally : 'rgba(95,168,255,0.35)', glow: 0 });
    g.fillStyle = 'rgba(95,168,255,0.15)'; g.fillRect(x + 58, yy - 6, 40, 4);
    g.fillStyle = r > 0.5 ? C.main : r > 0.25 ? C.warn : C.bad; g.fillRect(x + 58, yy - 6, 40 * r, 4);
    txt(g, e.alive ? (e.ai.status ?? '—') : 'EYECTADO', x + w - 6, yy, { size: 7, align: 'right', color: e.alive ? C.dim : C.bad, glow: 0 });
  });
  txt(g, '1 SEGUIR 2 ATACAR 3 OBJETIVO 4 LIBRE', x + 6, y + h - 4, { size: 7, color: C.dim, glow: 0 });
}

// ---------------------------------------------------------------- estrategia
// Modo ESTRATEGIA (6 vs 6): la batalla se dirige desde un mapa cenital 2D.
//   DESPLIEGUE — la simulación está detenida; colocas tus mechs dentro de la
//                zona de despliegue (arrastrándolos o con clic derecho).
//   COMBATE    — órdenes por unidad: mover (con ruta), atacar, mantener o
//                libre acción. ESPACIO pausa táctica. ENTER pilota la unidad
//                seleccionada con los controles normales; ENTER vuelve al mapa.
// Niebla de guerra: sólo se ven los enemigos que alguna unidad propia tiene
// en línea de visión (mismas reglas de visibilidad que el resto del juego).
const MAP_CAM_H = 700;
const STRAT_ROSTER = { A: ['cmd', 'medium', 'light', 'heavy', 'medium', 'light'], B: ['light', 'medium', 'heavy', 'medium', 'light', 'heavy'] };
const DEPLOY_R = 100;
const INTEL_GRACE = 0.8, GHOST_TIME = 20;
const ZOOM_MIN = 50, ZOOM_MAX = 300;
const hasIntel = (e) => e.alive && e.intelT !== undefined && state.time - e.intelT < INTEL_GRACE;
const myUnits = () => entities.filter(e => e.alive && e.team === 'A' && e.kind === 'mech').sort((a, b) => (a.sid ?? 99) - (b.sid ?? 99));
const shiftHeld = () => !!(keys.ShiftLeft || keys.ShiftRight);
const CLS_LETTER = { halcon: 'L', centinela: 'M', titan: 'P', goliat: 'A' };
const clsOf = (e) => CLS_LETTER[e.chId] ?? '?';

// conversión mapa <-> pantalla (cámara ortográfica cenital, norte arriba)
const halfW = () => state.strat.zoom * VW / VH;
const m2s = (x, z) => { const S = state.strat; return { x: (x - S.cam.x) / halfW() * VW / 2 + VW / 2, y: (z - S.cam.z) / S.zoom * VH / 2 + VH / 2 }; };
const s2m = (sx, sy) => { const S = state.strat; return V().set(S.cam.x + (sx - VW / 2) / (VW / 2) * halfW(), 0, S.cam.z + (sy - VH / 2) / (VH / 2) * S.zoom); };
const mpx = (m) => m / state.strat.zoom * VH / 2;
const cursorPx = () => ({ x: mouse.x * VW, y: mouse.y * VH });

function startStrategy() {
  const b = state.battle;
  b.size = 6; b.counter = { A: 6, B: 6 };
  // el mech del hangar se reconstruye como unidad 1 (con IA cuando no lo pilotas)
  scene.remove(player.model.root);
  entities.splice(entities.indexOf(player), 1);
  STRAT_ROSTER.A.forEach((t, i) => spawnAtBase(battleMech(t, 'A', i + 1), 'A'));
  STRAT_ROSTER.B.forEach((t, i) => spawnAtBase(battleMech(t, 'B', i + 1), 'B'));
  player = entities.find(e => e.sid === 1);
  const base = b.base.A;
  state.strat = {
    phase: 'deploy', view: 'map', paused: false, sel: [], cam: { x: base.x, z: base.z }, zoom: 150,
    drag: null, pan: null, pings: [], click: { t: -9, e: null }, key: { t: -9, c: null }, cards: [], mini: null,
  };
  deployFormation(myUnits(), base, yawTo(base, b.focus));
  state.strat.sel = myUnits();
  msg('FASE DE DESPLIEGUE — COLOCA TU COMPAÑÍA', C.warn, 6);
  msg('ARRASTRA LOS MECHS · ENTER: COMENZAR', C.dim, 6);
}

// puestos en formación: filas perpendiculares a la dirección de avance
function formationSlots(n, center, yaw, spacing = 17) {
  const cols = n <= 3 ? n : Math.ceil(n / 2), rows = Math.ceil(n / cols);
  const c = Math.cos(yaw), sn = Math.sin(yaw);
  const out = [];
  for (let i = 0; i < n; i++) {
    const ox = (i % cols - (cols - 1) / 2) * spacing, oz = (Math.floor(i / cols) - (rows - 1) / 2) * spacing;
    out.push({ ox, p: V().set(center.x + c * ox + sn * oz, 0, center.z - sn * ox + c * oz) });
  }
  return out;
}
// reparte los puestos sin que las unidades se crucen (orden lateral)
function assignSlots(units, center, yaw) {
  const slots = formationSlots(units.length, center, yaw);
  const c = Math.cos(yaw), sn = Math.sin(yaw);
  const lat = (e) => e.pos.x * c - e.pos.z * sn;
  const us = [...units].sort((a, b) => lat(a) - lat(b));
  const ss = slots.map((s, i) => ({ ...s, row: Math.floor(i / (units.length <= 3 ? units.length : Math.ceil(units.length / 2))) }))
    .sort((a, b) => a.row - b.row || a.ox - b.ox);
  // fila a fila, de izquierda a derecha
  const pairs = [];
  let k = 0;
  const rows = [...new Set(ss.map(s => s.row))];
  for (const r of rows) {
    const rs = ss.filter(s => s.row === r);
    const ru = us.slice(k, k + rs.length).sort((a, b) => lat(a) - lat(b));
    rs.forEach((s, i) => pairs.push([ru[i], s.p]));
    k += rs.length;
  }
  return pairs;
}

const inZone = (p) => { const base = state.battle.base.A; return Math.hypot(p.x - base.x, p.z - base.z) <= DEPLOY_R; };
function clampToZone(p) {
  const base = state.battle.base.A;
  const dx = p.x - base.x, dz = p.z - base.z, d = Math.hypot(dx, dz), r = DEPLOY_R - 10;
  if (d > r) { p.x = base.x + dx / d * r; p.z = base.z + dz / d * r; }
  return lim(p);
}
function placeUnit(e, p, yaw) {
  const q = clampToZone(p.clone());
  placeFree(e, q.x, q.z);
  e.heading = yaw; e.torsoYaw = 0; e.throttle = 0; e.speed = 0;
  e.cmd = { type: 'hold', pos: e.pos.clone() };
  moveEntity(e, 1e-4);
}
function deployFormation(units, center, yaw) {
  if (!units.length) return;
  const c = clampToZone(center.clone());
  for (const [e, p] of assignSlots(units, c, yaw)) placeUnit(e, p, yaw);
}

function beginCombat() {
  const S = state.strat;
  S.phase = 'battle';
  for (const e of myUnits()) e.cmd = { type: 'hold', pos: e.pos.clone() };
  sfx.powerup();
  const intro = {
    assault: 'CAPTURAD EL PUNTO ALFA', defense: 'DEFENDED EL PUNTO ALFA',
    conquest: `CONTROLAD LOS PUNTOS · META ${BATTLE.conquestGoal}`, escort: 'LLEVAD EL CONVOY A LA EXTRACCIÓN',
  }[state.battle.mode];
  msg(`¡COMBATE! ${intro}`, C.warn, 4);
}

// ---- órdenes
function ack(units, text) {
  const a = units[Math.floor(Math.random() * units.length)];
  const reply = ['RECIBIDO', 'ENTENDIDO', 'EN MARCHA', 'AFIRMATIVO', 'A LA ORDEN'][Math.floor(Math.random() * 5)];
  msg(`${units.length > 1 ? `${units.length} UNIDADES` : a.name}: ${text} — ${reply}`, C.ally, 2);
  sfx.radio();
}
const ping = (p, col) => state.strat.pings.push({ x: p.x, z: p.z, col, t: 0.8 });
function orderMove(units, target, append) {
  if (!units.length) return;
  const cx = units.reduce((s, e) => s + e.pos.x, 0) / units.length, cz = units.reduce((s, e) => s + e.pos.z, 0) / units.length;
  const yaw = Math.hypot(target.x - cx, target.z - cz) > 1 ? yawTo(_v1.set(cx, 0, cz), target) : units[0].heading;
  for (const [e, p] of assignSlots(units, target, yaw)) {
    lim(p);
    if (append && e.cmd?.type === 'move') e.cmd.path.push(p);
    else e.cmd = { type: 'move', path: [p] };
    e.ai.scan = 0;
  }
  ping(target, C.main);
  ack(units, append ? 'PUNTO DE RUTA' : 'MOVIENDO');
}
function orderAttack(units, target) {
  for (const e of units) { e.cmd = { type: 'attack', target }; e.ai.scan = 0; }
  ping(target.pos, C.enemy);
  ack(units, `ATACANDO A ${target.name}`);
}
function orderHold(units) {
  if (!units.length) return;
  for (const e of units) e.cmd = { type: 'hold', pos: e.pos.clone() };
  ack(units, 'MANTENIENDO POSICIÓN');
}
function orderFree(units) {
  if (!units.length) return;
  for (const e of units) { e.cmd = null; e.ai.scan = 0; }
  ack(units, 'LIBRE ACCIÓN');
}
function cmdName(e) {
  const c = e.cmd;
  if (e.isPlayer) return 'PILOTADO';
  if (!c) return 'LIBRE';
  if (c.type === 'move') return c.path.length > 1 ? `RUTA ×${c.path.length}` : 'MOVER';
  if (c.type === 'attack') return `ATACAR ${c.target.name}`;
  return 'MANTENER';
}

// ---- pilotar una unidad
function pilot(u) {
  const S = state.strat;
  if (!u || !u.alive || S.phase !== 'battle') return;
  if (player && player !== u) player.isPlayer = false;
  player = u; u.isPlayer = true; u.cmd = null; u.throttle = 0; u.jetting = false;
  S.view = 'pilot'; S.paused = false; S.sel = [u]; S.drag = null; S.pan = null;
  state.target = null; state.track = false; state.input = 'mouse'; state.fireState = 'NOTARGET';
  camLook.copy(u.pos);
  for (const k in keys) keys[k] = false;
  mouse.b = [false, false, false];
  sfx.powerup();
  msg(`PILOTANDO ${u.name} · ENTER: VOLVER AL MAPA`, C.cyan, 3);
}
function leavePilot() {
  const S = state.strat;
  if (!S || S.view !== 'pilot') return;
  const u = player;
  if (u.isPlayer) { u.isPlayer = false; u.jetting = false; if (u.alive) u.cmd = { type: 'hold', pos: u.pos.clone() }; }
  S.view = 'map';
  S.cam.x = u.pos.x; S.cam.z = u.pos.z;
  state.target = null;
  mouse.b = [false, false, false];
  msg('MAPA TÁCTICO', C.cyan, 1.5);
}

// ---- inteligencia compartida: lo que ve cualquier unidad propia
let intelTimer = 0;
function updateIntel(dt) {
  intelTimer -= dt;
  if (intelTimer > 0) return;
  intelTimer = 0.25;
  const mine = entities.filter(e => e.alive && e.team === 'A' && e.kind === 'mech');
  const eyes = mine.map(e => eyeOf(e));
  for (const t of entities) {
    if (!t.alive || t.team !== 'B') continue;
    let seen = mine.some(a => a.ai && !a.isPlayer && a.ai.target === t && a.ai.seenT !== undefined && state.time - a.ai.seenT < VIS_GRACE);
    for (let i = 0; !seen && i < mine.length; i++) seen = canSee(mine[i], t, eyes[i]);
    if (seen) { t.intelT = state.time; (t.lastKnown ??= V()).copy(t.pos); t.lastKnownT = state.time; }
  }
}

// ---- cámara y entrada continua
function clampCam() {
  const S = state.strat, half = WORLD / 2;
  S.zoom = clamp(S.zoom, ZOOM_MIN, ZOOM_MAX);
  const hw = halfW(), hh = S.zoom;
  S.cam.x = hw >= half ? 0 : clamp(S.cam.x, -half + hw, half - hw);
  S.cam.z = hh >= half ? 0 : clamp(S.cam.z, -half + hh, half - hh);
}
function zoomAt(factor, sx, sy) {
  const S = state.strat;
  const before = s2m(sx, sy);
  S.zoom = clamp(S.zoom * factor, ZOOM_MIN, ZOOM_MAX);
  const after = s2m(sx, sy);
  S.cam.x += before.x - after.x; S.cam.z += before.z - after.z;
  clampCam();
}
function updateMapCamera() {
  const S = state.strat, hh = S.zoom, hw = halfW();
  mapCam.left = -hw; mapCam.right = hw; mapCam.top = hh; mapCam.bottom = -hh;
  mapCam.updateProjectionMatrix();
  mapCam.position.set(S.cam.x, MAP_CAM_H, S.cam.z);
  mapCam.lookAt(S.cam.x, 0, S.cam.z);
}
function updateStrategy(dt) {
  const S = state.strat;
  for (let i = S.pings.length - 1; i >= 0; i--) if ((S.pings[i].t -= dt) <= 0) S.pings.splice(i, 1);
  S.sel = S.sel.filter(e => e.alive && e.team === 'A');
  if (S.view !== 'map') return;
  const sp = S.zoom * 1.6 * dt;
  const kx = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const kz = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0);
  S.cam.x += kx * sp; S.cam.z += kz * sp;
  if (S.pan) {
    const c = cursorPx();
    S.cam.x = S.pan.x - (c.x - S.pan.sx) / (VW / 2) * halfW();
    S.cam.z = S.pan.z - (c.y - S.pan.sy) / (VH / 2) * S.zoom;
  }
  clampCam();
}
function centerOnSelection() {
  const S = state.strat, list = S.sel.length ? S.sel : myUnits();
  if (!list.length) return;
  S.cam.x = list.reduce((s, e) => s + e.pos.x, 0) / list.length;
  S.cam.z = list.reduce((s, e) => s + e.pos.z, 0) / list.length;
  clampCam();
}

// unidad bajo el cursor (en píxeles de pantalla)
function unitAt(sx, sy, pred, r = 13) {
  let best = null, bd = r;
  for (const e of entities) {
    if (!e.alive || e.kind !== 'mech' || !pred(e)) continue;
    const s = m2s(e.pos.x, e.pos.z);
    const d = Math.hypot(s.x - sx, s.y - sy);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}
const inRect = (r, x, y) => r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
function selectUnit(u, add) {
  const S = state.strat;
  if (add) S.sel = S.sel.includes(u) ? S.sel.filter(e => e !== u) : [...S.sel, u];
  else S.sel = [u];
  sfx.ui();
  // doble clic sobre la misma unidad: pilotarla
  const dbl = state.time - S.click.t < 0.35 && S.click.e === u;
  S.click = { t: state.time, e: u };
  if (dbl && !add) pilot(u);
}

function stratMouseDown(btn) {
  const S = state.strat, { x, y } = cursorPx();
  if (btn === 1) { S.pan = { sx: x, sy: y, x: S.cam.x, z: S.cam.z }; return; }
  if (btn === 2) { stratRightClick(x, y); return; }
  if (btn !== 0) return;
  const card = S.cards.find(r => inRect(r, x, y));
  if (card) { if (card.e) selectUnit(card.e, shiftHeld()); return; }
  if (inRect(S.mini, x, y)) { S.miniDrag = true; miniMove(x, y); return; }
  const u = unitAt(x, y, e => e.team === 'A');
  if (S.phase === 'deploy' && u) {
    S.drag = { unit: u, sx: x, sy: y };
    if (!S.sel.includes(u)) S.sel = [u];
    return;
  }
  S.drag = { sx: x, sy: y };
}
function miniMove(x, y) {
  const S = state.strat, m = S.mini;
  S.cam.x = ((x - m.x) / m.w - 0.5) * WORLD;
  S.cam.z = ((y - m.y) / m.h - 0.5) * WORLD;
  clampCam();
}
function stratMouseUp(btn) {
  const S = state.strat, { x, y } = cursorPx();
  if (btn === 1) { S.pan = null; return; }
  if (btn !== 0) return;
  S.miniDrag = false;
  const d = S.drag;
  S.drag = null;
  if (!d) return;
  const moved = Math.hypot(x - d.sx, y - d.sy) > 5;
  if (d.unit) {
    if (moved) {
      const p = s2m(x, y);
      if (!inZone(p)) msg('FUERA DE LA ZONA DE DESPLIEGUE', C.warn, 1.5);
      placeUnit(d.unit, p, d.unit.heading);
      sfx.ui();
    } else selectUnit(d.unit, shiftHeld());
    return;
  }
  if (moved) {
    const x0 = Math.min(x, d.sx), x1 = Math.max(x, d.sx), y0 = Math.min(y, d.sy), y1 = Math.max(y, d.sy);
    const inBox = myUnits().filter(e => { const s = m2s(e.pos.x, e.pos.z); return s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1; });
    S.sel = shiftHeld() ? [...new Set([...S.sel, ...inBox])] : inBox;
    if (inBox.length) sfx.ui();
    return;
  }
  const u = unitAt(x, y, e => e.team === 'A');
  if (u) selectUnit(u, shiftHeld());
  else if (!shiftHeld()) S.sel = [];
}
function stratRightClick(x, y) {
  const S = state.strat, sel = S.sel.filter(e => e.alive);
  if (S.cards.some(r => inRect(r, x, y)) || inRect(S.mini, x, y)) return;
  if (!sel.length) { msg('NINGUNA UNIDAD SELECCIONADA', C.dim, 1.2); sfx.beep(0.4, 300); return; }
  const p = s2m(x, y);
  if (S.phase === 'deploy') {
    if (!inZone(p)) msg('FUERA DE LA ZONA DE DESPLIEGUE', C.warn, 1.5);
    deployFormation(sel, p, yawTo(p, state.battle.focus));
    ping(clampToZone(p.clone()), C.cyan);
    sfx.ui();
    return;
  }
  const enemy = unitAt(x, y, e => e.team === 'B' && hasIntel(e), 16);
  if (enemy) orderAttack(sel, enemy);
  else orderMove(sel, p, shiftHeld());
}
function stratWheel(dy) {
  const { x, y } = cursorPx();
  zoomAt(dy > 0 ? 1.15 : 1 / 1.15, x, y);
}

// teclas del modo estrategia; devuelve true si la tecla se ha consumido
function strategyKey(ev) {
  const S = state.strat, c = ev.code;
  if (S.view === 'pilot') {
    if ((c === 'Enter' || c === 'NumpadEnter') && !ev.repeat) { leavePilot(); return true; }
    return false;
  }
  if (['Escape', 'KeyP', 'KeyT', 'KeyV'].includes(c)) return false;
  if (ev.repeat) return true;
  const battle = S.phase === 'battle';
  const digit = /^(Digit|Numpad)([0-9])$/.exec(c);
  if (c === 'Enter' || c === 'NumpadEnter') {
    if (!battle) beginCombat();
    else pilot(S.sel.find(e => e.alive) ?? myUnits()[0]);
  } else if (c === 'Space') {
    if (battle) { S.paused = !S.paused; sfx.beep(0.6, S.paused ? 500 : 900); msg(S.paused ? 'PAUSA TÁCTICA — DA ÓRDENES Y PULSA ESPACIO' : 'REANUDANDO', C.cyan, 1.5); }
  } else if (digit && digit[2] === '0' || c === 'Backquote') {
    S.sel = myUnits(); sfx.ui();
  } else if (digit) {
    const u = myUnits().find(e => e.sid === +digit[2]);
    if (u) {
      if (shiftHeld()) S.sel = S.sel.includes(u) ? S.sel.filter(e => e !== u) : [...S.sel, u];
      else S.sel = [u];
      if (state.time - S.key.t < 0.35 && S.key.c === c) centerOnSelection();     // doble pulsación: centrar
      S.key = { t: state.time, c };
      sfx.ui();
    }
  } else if (c === 'KeyH' && battle) orderHold(S.sel);
  else if (c === 'KeyL' && battle) orderFree(S.sel);
  else if (c === 'KeyC' || c === 'KeyF') centerOnSelection();
  else if (c === 'Equal' || c === 'NumpadAdd') zoomAt(1 / 1.25, VW / 2, VH / 2);
  else if (c === 'Minus' || c === 'NumpadSubtract') zoomAt(1.25, VW / 2, VH / 2);
  return true;
}

// ---- dibujo del mapa
function dashedCircle(x, y, r, col, dash = [4, 4], fill = null) {
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
  if (fill) { g.fillStyle = fill; g.fill(); }
  g.strokeStyle = col; g.setLineDash(dash); g.stroke(); g.setLineDash([]);
}
function armorRatio(e) { return Math.min(e.armor.CT / e.maxArmor.CT, e.armor.LEGS !== undefined ? e.armor.LEGS / e.maxArmor.LEGS : 1); }
function hpBar(x, y, w, r) {
  g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(x - w / 2, y, w, 3);
  g.fillStyle = r > 0.5 ? C.main : r > 0.25 ? C.warn : C.bad; g.fillRect(x - w / 2, y, w * clamp(r, 0, 1), 3);
}
function drawUnitIcon(e, selected) {
  const s = m2s(e.pos.x, e.pos.z);
  const ally = e.team === 'A';
  const col = ally ? C.ally : C.enemy;
  // rumbo de las piernas
  const f = fwd(e.heading, _v2);
  g.strokeStyle = col; g.globalAlpha = 0.8;
  g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(s.x + f.x * 13, s.y + f.z * 13); g.stroke();
  g.globalAlpha = 1;
  g.lineWidth = selected ? 2 : 1.2;
  g.fillStyle = ally ? 'rgba(10,30,70,0.55)' : 'rgba(70,10,0,0.55)';
  g.beginPath();
  if (ally) g.rect(s.x - 8, s.y - 6, 16, 12);                       // amigo: rectángulo
  else { g.moveTo(s.x, s.y - 9); g.lineTo(s.x + 9, s.y); g.lineTo(s.x, s.y + 9); g.lineTo(s.x - 9, s.y); g.closePath(); }  // hostil: rombo
  g.fill(); g.strokeStyle = col; g.stroke();
  g.lineWidth = 1;
  txt(g, clsOf(e), s.x, s.y + 3.5, { size: 9, align: 'center', color: C.white, glow: 2 });
  hpBar(s.x, s.y + 10, 18, armorRatio(e));
  if (ally) txt(g, String(e.sid ?? ''), s.x - 11, s.y - 7, { size: 9, align: 'right', color: col, glow: 2 });
  if (selected) {
    brackets(g, s.x - 13, s.y - 11, 26, 26, C.main, 5);
    txt(g, e.name, s.x, s.y - 14, { size: 8, align: 'center', color: C.main, glow: 2 });
    if (!e.isPlayer && e.ai?.status) txt(g, e.ai.status, s.x, s.y + 23, { size: 7, align: 'center', color: C.dim, glow: 0 });
  }
  if (e.shutdown > 0) txt(g, 'APAGADO', s.x, s.y - (selected ? 22 : 12), { size: 7, align: 'center', color: C.bad, glow: 2 });
}
function drawOrderLines(e, selected) {
  const c = e.cmd;
  if (!c) return;
  const s = m2s(e.pos.x, e.pos.z);
  g.globalAlpha = selected ? 0.9 : 0.35;
  g.setLineDash([4, 4]);
  if (c.type === 'move') {
    g.strokeStyle = C.main;
    g.beginPath(); g.moveTo(s.x, s.y);
    for (const p of c.path) { const q = m2s(p.x, p.z); g.lineTo(q.x, q.y); }
    g.stroke(); g.setLineDash([]);
    for (const p of c.path) { const q = m2s(p.x, p.z); g.strokeRect(q.x - 2.5, q.y - 2.5, 5, 5); }
  } else if (c.type === 'attack' && (hasIntel(c.target) || c.target.lastKnown)) {
    const tp = hasIntel(c.target) ? c.target.pos : c.target.lastKnown;
    const q = m2s(tp.x, tp.z);
    g.strokeStyle = C.enemy;
    g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(q.x, q.y); g.stroke();
  } else if (c.type === 'hold' && selected) {
    const q = m2s(c.pos.x, c.pos.z);
    g.setLineDash([]); g.strokeStyle = C.cyan;
    g.strokeRect(q.x - 3.5, q.y - 3.5, 7, 7);
  }
  g.setLineDash([]);
  g.globalAlpha = 1;
}
function drawObjectives() {
  const b = state.battle;
  for (const p of b.points) {
    const s = m2s(p.pos.x, p.pos.z), r = mpx(BATTLE.radius);
    const owner = b.mode === 'conquest' ? p.owner : p.prog > 0 ? b.attackers : null;
    const col = p.contested && Math.sin(state.time * 8) > 0 ? C.warn : cssOwner(owner);
    g.globalAlpha = 0.18; g.fillStyle = col; g.beginPath(); g.arc(s.x, s.y, r, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
    g.lineWidth = 1.5; dashedCircle(s.x, s.y, r, col, [6, 3]); g.lineWidth = 1;
    const prog = b.mode === 'conquest' ? `${Math.round(Math.abs(p.prog))}%` : `${Math.floor(p.prog)}%`;
    txt(g, p.name, s.x, s.y - 3, { size: 11, align: 'center', color: col, glow: 4 });
    txt(g, prog, s.x, s.y + 10, { size: 8, align: 'center', color: C.white, glow: 2 });
  }
  if (b.mode === 'escort') {
    g.strokeStyle = 'rgba(234,255,234,0.5)'; g.setLineDash([6, 5]);
    g.beginPath();
    b.route.forEach((p, i) => { const q = m2s(p.x, p.z); if (i) g.lineTo(q.x, q.y); else g.moveTo(q.x, q.y); });
    g.stroke(); g.setLineDash([]);
    const ex = m2s(b.extract.x, b.extract.z);
    g.lineWidth = 1.5; dashedCircle(ex.x, ex.y, mpx(20), '#40ff80', [6, 3], 'rgba(64,255,128,0.12)'); g.lineWidth = 1;
    txt(g, 'EXTRACCIÓN', ex.x, ex.y + 3, { size: 9, align: 'center', color: '#40ff80', glow: 3 });
    for (const t of b.convoy) {
      if (!t.alive && !t.arrived) continue;
      const q = m2s(t.pos.x, t.pos.z);
      g.fillStyle = t.arrived ? '#40ff80' : C.white; g.fillRect(q.x - 4, q.y - 3, 8, 6);
      hpBar(q.x, q.y + 5, 12, t.armor.CT / t.maxArmor.CT);
    }
  }
  // bases
  for (const t of ['A', 'B']) {
    const q = m2s(b.base[t].x, b.base[t].z);
    txt(g, t === 'A' ? 'BASE PROPIA' : 'BASE ENEMIGA', q.x, q.y - 26, { size: 8, align: 'center', color: t === 'A' ? C.ally : C.enemy, glow: 0 });
  }
}
function drawGrid() {
  const step = state.strat.zoom > 160 ? 100 : 50;
  const a = s2m(0, 0), c = s2m(VW, VH);
  g.strokeStyle = 'rgba(134,255,156,0.07)';
  g.beginPath();
  for (let x = Math.ceil(a.x / step) * step; x <= c.x; x += step) { const q = m2s(x, 0); g.moveTo(q.x, 0); g.lineTo(q.x, VH); }
  for (let z = Math.ceil(a.z / step) * step; z <= c.z; z += step) { const q = m2s(0, z); g.moveTo(0, q.y); g.lineTo(VW, q.y); }
  g.stroke();
  // borde del mapa jugable
  const p0 = m2s(-BOUND, -BOUND), p1 = m2s(BOUND, BOUND);
  g.strokeStyle = 'rgba(255,176,32,0.35)'; g.strokeRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
}
function drawMinimap() {
  const S = state.strat, b = state.battle;
  const w = 104, h = 104, x = VW - w - 10, y = 74;
  S.mini = { x, y, w, h };
  frame(g, x, y, w, h, C.dim, 'MAPA');
  const k = w / WORLD;
  const at = (p) => [x + (p.x + WORLD / 2) * k, y + (p.z + WORLD / 2) * k];
  for (const p of b.points) {
    const [px, py] = at(p.pos);
    g.strokeStyle = cssOwner(b.mode === 'conquest' ? p.owner : p.prog > 0 ? b.attackers : null);
    g.beginPath(); g.arc(px, py, BATTLE.radius * k, 0, Math.PI * 2); g.stroke();
  }
  if (b.extract) { const [px, py] = at(b.extract); g.strokeStyle = '#40ff80'; g.strokeRect(px - 2, py - 2, 4, 4); }
  for (const e of entities) {
    if (!e.alive) continue;
    if (e.team === 'B' && !hasIntel(e)) continue;
    const [px, py] = at(e.pos);
    g.fillStyle = e.kind === 'convoy' ? C.white : e.team === 'A' ? (S.sel.includes(e) ? C.main : C.ally) : C.enemy;
    g.fillRect(px - 1.5, py - 1.5, 3, 3);
  }
  // rectángulo de la vista
  const hw = halfW(), hh = S.zoom;
  const [vx, vy] = at({ x: S.cam.x - hw, z: S.cam.z - hh });
  g.strokeStyle = C.white; g.globalAlpha = 0.6;
  g.strokeRect(Math.max(x, vx), Math.max(y, vy), Math.min(w, hw * 2 * k), Math.min(h, hh * 2 * k));
  g.globalAlpha = 1;
}
function drawUnitCards() {
  const S = state.strat, b = state.battle;
  const n = b.size, gap = 5;
  const w = Math.min(140, (VW - 16 - gap * (n - 1)) / n), h = 46, y0 = VH - h - 8;
  const x0 = VW / 2 - (w * n + gap * (n - 1)) / 2;
  S.cards = [];
  for (let i = 0; i < n; i++) {
    const sid = i + 1, x = x0 + i * (w + gap);
    const e = entities.find(o => o.alive && o.team === 'A' && o.sid === sid);
    const sel = e && S.sel.includes(e);
    g.fillStyle = sel ? 'rgba(20,60,30,0.75)' : 'rgba(0,10,24,0.65)'; g.fillRect(x, y0, w, h);
    g.strokeStyle = sel ? C.main : 'rgba(95,168,255,0.45)'; g.lineWidth = sel ? 1.5 : 1; g.strokeRect(x + 0.5, y0 + 0.5, w - 1, h - 1); g.lineWidth = 1;
    S.cards.push({ x, y: y0, w, h, e });
    if (!e) {
      const r = b.respawns.find(r => r.team === 'A' && r.sid === sid);
      txt(g, `${sid} LANZA-${sid}`, x + 5, y0 + 12, { size: 9, color: 'rgba(95,168,255,0.4)', glow: 0 });
      txt(g, r ? `EYECTADO · ${Math.ceil(r.t)}s` : 'PERDIDO', x + 5, y0 + 30, { size: 9, color: C.bad, glow: 0 });
      continue;
    }
    txt(g, `${sid} ${e.name}`, x + 5, y0 + 12, { size: 9, color: e.isPlayer ? C.cyan : C.ally, glow: 2 });
    txt(g, chassisById(e.chId)?.name ?? '', x + w - 5, y0 + 12, { size: 7, align: 'right', color: C.dim, glow: 0 });
    const r = armorRatio(e);
    g.fillStyle = 'rgba(95,168,255,0.15)'; g.fillRect(x + 5, y0 + 17, w - 10, 4);
    g.fillStyle = r > 0.5 ? C.main : r > 0.25 ? C.warn : C.bad; g.fillRect(x + 5, y0 + 17, (w - 10) * r, 4);
    const hf = clamp(e.heat / 100, 0, 1);
    g.fillStyle = 'rgba(255,176,32,0.15)'; g.fillRect(x + 5, y0 + 23, w - 10, 2);
    g.fillStyle = hf > 0.7 ? C.bad : C.warn; g.fillRect(x + 5, y0 + 23, (w - 10) * hf, 2);
    txt(g, cmdName(e), x + 5, y0 + 34, { size: 7, color: C.white, glow: 0 });
    txt(g, e.isPlayer ? '' : (e.ai?.status ?? ''), x + 5, y0 + 43, { size: 7, color: C.dim, glow: 0 });
  }
}
function drawStrategyMap() {
  const S = state.strat, b = state.battle;
  if (!b) return;
  const deploy = S.phase === 'deploy';
  drawGrid();
  if (deploy) {
    const base = b.base.A, q = m2s(base.x, base.z);
    g.lineWidth = 1.5; dashedCircle(q.x, q.y, mpx(DEPLOY_R), C.cyan, [8, 5], 'rgba(95,224,255,0.07)'); g.lineWidth = 1;
    txt(g, 'ZONA DE DESPLIEGUE', q.x, q.y - mpx(DEPLOY_R) - 6, { size: 10, align: 'center', color: C.cyan, glow: 4 });
  }
  drawObjectives();
  const mine = myUnits();
  // alcance visual y de armas de la selección
  for (const e of S.sel) {
    const s = m2s(e.pos.x, e.pos.z);
    dashedCircle(s.x, s.y, mpx(visRange(e)), 'rgba(95,168,255,0.18)', [2, 6]);
    const wr = Math.max(0, ...e.weapons.filter(w => e.armor[w.sec] > 0).map(w => w.def.range));
    if (wr) dashedCircle(s.x, s.y, mpx(wr), 'rgba(255,90,64,0.25)', [3, 4]);
  }
  for (const e of mine) drawOrderLines(e, S.sel.includes(e));
  // enemigos: detectados ahora o última posición conocida
  for (const e of entities) {
    if (!e.alive || e.team !== 'B' || e.kind !== 'mech') continue;
    if (hasIntel(e)) { drawUnitIcon(e, false); continue; }
    if (e.lastKnown && state.time - e.lastKnownT < GHOST_TIME) {
      const q = m2s(e.lastKnown.x, e.lastKnown.z);
      g.globalAlpha = 0.45 * (1 - (state.time - e.lastKnownT) / GHOST_TIME);
      g.strokeStyle = C.enemy; g.setLineDash([2, 2]);
      g.beginPath(); g.moveTo(q.x, q.y - 8); g.lineTo(q.x + 8, q.y); g.lineTo(q.x, q.y + 8); g.lineTo(q.x - 8, q.y); g.closePath(); g.stroke();
      g.setLineDash([]);
      txt(g, '?', q.x, q.y + 3.5, { size: 9, align: 'center', color: C.enemy, glow: 0 });
      g.globalAlpha = 1;
    }
  }
  for (const e of mine) drawUnitIcon(e, S.sel.includes(e));
  // señales de órdenes
  for (const p of S.pings) {
    const q = m2s(p.x, p.z), k = 1 - p.t / 0.8;
    g.globalAlpha = 1 - k; g.strokeStyle = p.col; g.lineWidth = 1.5;
    g.beginPath(); g.arc(q.x, q.y, 4 + k * 16, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 1; g.globalAlpha = 1;
  }
  // arrastre: caja de selección o mech que se recoloca
  const cur = cursorPx();
  if (S.drag && Math.hypot(cur.x - S.drag.sx, cur.y - S.drag.sy) > 5) {
    if (S.drag.unit) {
      const ok = inZone(s2m(cur.x, cur.y));
      g.strokeStyle = ok ? C.cyan : C.bad; g.setLineDash([3, 3]);
      g.strokeRect(cur.x - 8, cur.y - 6, 16, 12); g.setLineDash([]);
      txt(g, S.drag.unit.name, cur.x, cur.y - 10, { size: 8, align: 'center', color: ok ? C.cyan : C.bad, glow: 2 });
    } else {
      g.strokeStyle = C.main; g.fillStyle = 'rgba(134,255,156,0.08)';
      const x = Math.min(cur.x, S.drag.sx), y = Math.min(cur.y, S.drag.sy), w = Math.abs(cur.x - S.drag.sx), h = Math.abs(cur.y - S.drag.sy);
      g.fillRect(x, y, w, h); g.strokeRect(x + 0.5, y + 0.5, w, h);
    }
  }
  // paneles
  const lines = deploy ? [
    ['FASE DE DESPLIEGUE', C.warn],
    ['ARRASTRA UN MECH PARA COLOCARLO', C.main],
    ['CLIC DER: COLOCAR LA SELECCIÓN', C.main],
    ['CAJA / 1-6 / 0 SELECCIONAR', C.dim],
    ['ENTER: COMENZAR EL COMBATE', C.white],
  ] : [
    [S.paused ? (Math.sin(state.time * 6) > 0 ? '❚❚ PAUSA TÁCTICA' : '') : 'MAPA TÁCTICO', S.paused ? C.warn : C.cyan],
    ['CLIC / CAJA / 1-6 / 0 SELECCIONAR', C.dim],
    ['CLIC DER: MOVER · SOBRE ENEMIGO: ATACAR', C.main],
    ['MAYÚS+CLIC DER: AÑADIR PUNTO DE RUTA', C.dim],
    ['H MANTENER · L LIBRE · C CENTRAR', C.main],
    ['ENTER / DOBLE CLIC: PILOTAR', C.white],
    ['ESPACIO: PAUSA TÁCTICA', C.white],
  ];
  const px = 8, py = 8, pw = 214, ph = 12 + lines.length * 12 + 14;
  g.fillStyle = 'rgba(0,10,4,0.6)'; g.fillRect(px, py, pw, ph);
  g.strokeStyle = C.dim; g.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
  lines.forEach(([t, col], i) => txt(g, t, px + 6, py + 14 + i * 12, { size: i ? 8 : 10, color: col, glow: i ? 0 : 3 }));
  txt(g, 'WASD/FLECHAS · RUEDA/+- ZOOM · BOTÓN CENTRAL', px + 6, py + ph - 5, { size: 7, color: C.dim, glow: 0 });
  drawMinimap();
  drawUnitCards();
  // cursor
  const S2 = S.sel.length && !deploy ? unitAt(cur.x, cur.y, e => e.team === 'B' && hasIntel(e), 16) : null;
  const col = S2 ? C.bad : deploy && S.sel.length && !inZone(s2m(cur.x, cur.y)) ? C.warn : C.white;
  g.strokeStyle = col; g.lineWidth = 1.5;
  if (S2) {
    g.beginPath(); g.arc(cur.x, cur.y, 7, 0, Math.PI * 2);
    g.moveTo(cur.x - 11, cur.y); g.lineTo(cur.x - 3, cur.y); g.moveTo(cur.x + 3, cur.y); g.lineTo(cur.x + 11, cur.y);
    g.moveTo(cur.x, cur.y - 11); g.lineTo(cur.x, cur.y - 3); g.moveTo(cur.x, cur.y + 3); g.lineTo(cur.x, cur.y + 11);
    g.stroke();
    txt(g, `ATACAR ${S2.name}`, cur.x + 12, cur.y - 8, { size: 8, color: C.bad, glow: 2 });
  } else {
    g.beginPath(); g.moveTo(cur.x, cur.y); g.lineTo(cur.x + 10, cur.y + 4); g.lineTo(cur.x + 4, cur.y + 10); g.closePath(); g.stroke();
  }
  g.lineWidth = 1;
}

// panel de la compañía mientras pilotas una unidad
function drawPilotPanel() {
  const units = entities.filter(e => e.alive && e.team === 'A' && e.kind === 'mech' && !e.isPlayer).sort((a, c) => a.sid - c.sid);
  const w = 176, x = VW - w - 8, y = 140, h = 36 + units.length * 12 + 4;
  g.fillStyle = 'rgba(0,8,20,0.6)'; g.fillRect(x, y, w, h);
  g.strokeStyle = 'rgba(95,168,255,0.45)'; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  txt(g, `COMPAÑÍA · PILOTAS ${player.name}`, x + 6, y + 11, { size: 9, color: C.ally, glow: 2 });
  txt(g, 'ENTER: VOLVER AL MAPA TÁCTICO', x + 6, y + 23, { size: 8, color: C.white, glow: 2 });
  units.forEach((e, i) => {
    const yy = y + 36 + i * 12, r = armorRatio(e);
    txt(g, `${e.sid} ${e.name}`, x + 6, yy, { size: 8, color: C.ally, glow: 0 });
    g.fillStyle = 'rgba(95,168,255,0.15)'; g.fillRect(x + 66, yy - 6, 34, 4);
    g.fillStyle = r > 0.5 ? C.main : r > 0.25 ? C.warn : C.bad; g.fillRect(x + 66, yy - 6, 34 * r, 4);
    txt(g, e.ai?.status ?? cmdName(e), x + w - 6, yy, { size: 7, align: 'right', color: C.dim, glow: 0 });
  });
}

// ---------------------------------------------------------------- entrenamiento
// Práctica libre: dianas que reaparecen, sin muerte, lecciones que se marcan solas
// y cambio de vista en caliente (B).
const LESSONS = [
  ['throttle', 'CAMINA', 'W A S D'],
  ['turn', 'CAMBIA DE DIRECCIÓN', 'A / D'],
  ['torso', 'APUNTA EL TORSO', 'ratón o flechas'],
  ['target', 'FIJA UN BLANCO', 'Q / TAB'],
  ['g0', 'DISPARA GRUPO 1', 'ESPACIO / J'],
  ['g1', 'DISPARA GRUPO 2', 'F / K'],
  ['g2', 'DISPARA GRUPO 3', 'E / L'],
  ['kill', 'DESTRUYE UNA DIANA', ''],
  ['jump', 'SALTA CON PROPULSORES', 'SHIFT'],
  ['heat', 'SUPERA 70% DE CALOR', 'dispara seguido'],
  ['water', 'REFRÍGERATE EN EL AGUA', 'zona con agua'],
  ['trees', 'DERRIBA UN ÁRBOL', 'atraviesa bosque'],
  ['thermal', 'VISIÓN TÉRMICA', 'V'],
];
function lesson(id) {
  if (!state.training || !state.lessons || state.lessons[id] === undefined || state.lessons[id]) return;
  state.lessons[id] = true;
  sfx.beep(0.6, 1760);
  const all = Object.values(state.lessons).every(Boolean);
  if (all) msg('¡ENTRENAMIENTO COMPLETADO! SIGUE PRACTICANDO O ESC → M MENÚ', C.cyan, 6);
}

function repairPlayer(frac) {
  for (const k of Object.keys(player.armor)) player.armor[k] = Math.min(player.maxArmor[k], player.armor[k] + player.maxArmor[k] * frac);
  for (const k of ['LA', 'RA']) if (player.armor[k] > 0) player.model.sections[k].visible = true;
  if (player.armor.LT > 0) player.model.sideL.visible = true;
  if (player.armor.RT > 0) player.model.sideR.visible = true;
  player.maxSpeed = player.baseSpeed;
}

function spawnTrainingTarget(type, near = false) {
  let e;
  if (type === 'tank') e = createTank({ armor: 25 });
  else e = enemyMech(type === 'mover' ? 'medium' : 'light');
  e.trainType = type;
  e.name = type === 'static' ? 'DIANA' : type === 'mover' ? 'DIANA MÓVIL' : 'TANQUE DIANA';
  e.value = type === 'mover' ? 150 : 50;
  if (type === 'static') e.ai.static = true;
  const fy = player.heading + (Math.random() - 0.5) * (near ? 0.9 : 3.2);
  const r = type === 'static' ? 60 + Math.random() * 70 : 130 + Math.random() * 60;
  placeFree(e, player.pos.x - Math.sin(fy) * r, player.pos.z - Math.cos(fy) * r);
  e.heading = yawTo(e.pos, player.pos);
  entities.push(e);
  moveEntity(e, 0.016);
  return e;
}

function startTraining() {
  state.trainArmed = false;
  state.showLessons = true;
  state.respawns = [];
  state.lessons = {};
  for (const [id] of LESSONS) state.lessons[id] = false;
  if (world.Z.waterY === null) delete state.lessons.water;
  if (!world.trees.length) delete state.lessons.trees;
  for (let i = 0; i < 3; i++) spawnTrainingTarget('static', true);
  for (let i = 0; i < 2; i++) spawnTrainingTarget('mover');
  spawnTrainingTarget('tank');
  msg('ENTRENAMIENTO — SIGUE LAS LECCIONES DE LA IZQUIERDA', C.cyan, 5);
}

function updateTraining(dt) {
  const p = player;
  if (p.throttle > 0.5) lesson('throttle');
  if (keys.KeyA || keys.KeyD) lesson('turn');
  if (Math.abs(p.torsoYaw) > 0.5) lesson('torso');
  if (p.heat > 70) lesson('heat');
  if (p.inWater && p.heat > 0) lesson('water');
  if (world.trees.some(t => t.fallen)) lesson('trees');
  for (let i = state.respawns.length - 1; i >= 0; i--) {
    const r = state.respawns[i];
    r.t -= dt;
    if (r.t <= 0) { spawnTrainingTarget(r.type); state.respawns.splice(i, 1); }
  }
  // reparación lenta para no tener que salir nunca
  for (const k of Object.keys(p.armor)) if (p.armor[k] > 0) p.armor[k] = Math.min(p.maxArmor[k], p.armor[k] + p.maxArmor[k] * 0.02 * dt);
}

function drawLessons() {
  const x = 10, y0 = 76;
  if (!state.showLessons) { txt(g, 'I LECCIONES', x, y0 + 10, { size: 9, color: C.dim, glow: 0 }); return; }
  const list = LESSONS.filter(([id]) => state.lessons[id] !== undefined);
  const done = list.filter(([id]) => state.lessons[id]).length;
  const w = 206, h = 22 + list.length * 12 + 26;
  g.fillStyle = 'rgba(0,10,4,0.6)'; g.fillRect(x, y0, w, h);
  g.strokeStyle = C.dim; g.strokeRect(x + 0.5, y0 + 0.5, w - 1, h - 1);
  txt(g, `LECCIONES ${done}/${list.length}`, x + 6, y0 + 13, { size: 10, color: C.cyan });
  list.forEach(([id, name, keyTxt], i) => {
    const yy = y0 + 27 + i * 12;
    const ok = state.lessons[id];
    txt(g, ok ? '■' : '□', x + 6, yy, { size: 9, color: ok ? C.main : C.dim, glow: ok ? 4 : 0 });
    txt(g, name, x + 18, yy, { size: 8, color: ok ? C.dim : C.white, glow: 0 });
    if (keyTxt) txt(g, keyTxt, x + w - 6, yy, { size: 8, align: 'right', color: ok ? C.faint : C.warn, glow: 0 });
  });
  const yb = y0 + 27 + list.length * 12 + 4;
  txt(g, `N DIANA · I OCULTAR`, x + 6, yb, { size: 8, color: C.dim, glow: 0 });
  txt(g, `O BLANCOS ARMADOS: ${state.trainArmed ? 'SÍ' : 'NO'}`, x + 6, yb + 11, { size: 8, color: state.trainArmed ? C.bad : C.dim, glow: 0 });
}

function menuStart(i) {
  enterHangar('top', ['training', 'battle', 'strategy'][i]);
}
const gameKind = () => (state.training ? 'training' : state.strategy ? 'strategy' : 'battle');

// ---------------------------------------------------------------- visión térmica
// Cada objeto con userData.heat (0..1) se dibuja con un material gris según su
// calor; el shader CRT convierte después la luminancia a la paleta térmica.
const thermalMats = new Map();
function thermalMat(h) {
  const k = Math.round(clamp(h, 0, 1) * 40);
  let m = thermalMats.get(k);
  if (!m) {
    const v = Math.pow(k / 40, 2.2);
    m = new THREE.MeshLambertMaterial({ color: new THREE.Color(v * 0.45, v * 0.45, v * 0.45), emissive: new THREE.Color(v * 0.8, v * 0.8, v * 0.8), flatShading: true });
    thermalMats.set(k, m);
  }
  return m;
}
const swapped = [];
const fogSave = new THREE.Color();
function swapThermal(o, h) {
  if (o.userData.keep || o.userData.sky) return;
  if (o.userData.heat !== undefined) h = o.userData.heat;
  if (h !== undefined && o.isMesh) { swapped.push(o, o.material); o.material = thermalMat(h); }
  for (const c of o.children) swapThermal(c, h);
}
function beginThermal() {
  swapped.length = 0;
  swapThermal(scene, undefined);
  world.sky.visible = false;
  fogSave.copy(scene.fog.color);
  scene.fog.color.setRGB(0, 0, 0);
}
function endThermal() {
  for (let i = 0; i < swapped.length; i += 2) swapped[i].material = swapped[i + 1];
  swapped.length = 0;
  world.sky.visible = true;
  scene.fog.color.copy(fogSave);
}
function toggleThermal() {
  state.thermal = !state.thermal;
  lesson('thermal');
  sfx.beep(0.7, state.thermal ? 1500 : 700);
  msg(state.thermal ? 'VISIÓN TÉRMICA ACTIVA' : 'VISIÓN NORMAL', C.cyan, 1.5);
}

// ---------------------------------------------------------------- hangar
const SAVE_KEY = 'steelhorizon.hangar.v1';
const hangar = { chassis: 'centinela', cfgs: {}, row: 0, zone: 'desierto', time: 'dusk', objective: 'assault' };
// filas: chasis · monturas · zona · hora · [objetivo · vista en batalla] · desplegar
const missionRows = () => (state.battleMode ? ['zone', 'time', 'obj'] : ['zone', 'time']);
const ROW = (k) => { const i = missionRows().indexOf(k); return i < 0 ? -1 : MOUNTS.length + 1 + i; };
const hrows = () => MOUNTS.length + 1 + missionRows().length + 1;
const ZONE_IDS = Object.keys(ZONES), TIME_IDS = Object.keys(TIMES);
try {
  const saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
  if (saved && saved.cfgs) { hangar.chassis = saved.chassis; hangar.cfgs = saved.cfgs; }
  if (saved && ZONES[saved.zone]) hangar.zone = saved.zone;
  if (saved && TIMES[saved.time]) hangar.time = saved.time;
  if (saved && OBJECTIVES.includes(saved.objective)) hangar.objective = saved.objective;
} catch (_) { /* sin almacenamiento */ }

function cfgFor(ch) {
  let cfg = hangar.cfgs[ch.id];
  const valid = cfg && MOUNTS.every(m => cfg[m] && (cfg[m].w === null || optionsFor(ch, m).includes(cfg[m].w)))
    && usedTons(cfg) <= ch.weaponTons;
  if (!valid) cfg = hangar.cfgs[ch.id] = defaultConfig(ch);
  return cfg;
}
function saveHangar() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify({ chassis: hangar.chassis, cfgs: hangar.cfgs, zone: hangar.zone, time: hangar.time, objective: hangar.objective })); } catch (_) { /* ignorar */ }
}

const hangar3d = buildHangar();
function refreshHangarModel() {
  const ch = chassisById(hangar.chassis);
  const cfg = cfgFor(ch);
  const loadout = {};
  for (const m of MOUNTS) loadout[m] = cfg[m].w;
  hangar3d.setMech(ch.colors, loadout, ch.scale);
}

function enterHangar(mode, kind = 'battle') {
  initAudio();
  state.training = kind === 'training';
  state.battleMode = kind === 'battle' || kind === 'strategy';
  state.strategy = kind === 'strategy';
  state.screen = 'hangar';
  state.msgs = [];
  hangar.row = 0;
  refreshHangarModel();
  sfx.ui();
}

function hangarChange(dir) {
  const ch = chassisById(hangar.chassis);
  if (hangar.row === 0) {
    const i = CHASSIS.indexOf(ch);
    hangar.chassis = CHASSIS[(i + dir + CHASSIS.length) % CHASSIS.length].id;
  } else if (hangar.row === ROW('zone')) {
    hangar.zone = ZONE_IDS[(ZONE_IDS.indexOf(hangar.zone) + dir + ZONE_IDS.length) % ZONE_IDS.length];
    sfx.ui(); saveHangar(); return;
  } else if (hangar.row === ROW('time')) {
    hangar.time = TIME_IDS[(TIME_IDS.indexOf(hangar.time) + dir + TIME_IDS.length) % TIME_IDS.length];
    sfx.ui(); saveHangar(); return;
  } else if (state.battleMode && hangar.row === ROW('obj')) {
    hangar.objective = OBJECTIVES[(OBJECTIVES.indexOf(hangar.objective) + dir + OBJECTIVES.length) % OBJECTIVES.length];
    sfx.ui(); saveHangar(); return;
  } else if (hangar.row <= MOUNTS.length) {
    const m = MOUNTS[hangar.row - 1];
    const cfg = cfgFor(ch);
    const opts = optionsFor(ch, m);
    const cur = opts.indexOf(cfg[m].w);
    const curT = cfg[m].w ? WEAPONS[cfg[m].w].tons : 0;
    for (let k = 1; k <= opts.length; k++) {
      const cand = opts[((cur + dir * k) % opts.length + opts.length) % opts.length];
      const t = cand ? WEAPONS[cand].tons : 0;
      if (usedTons(cfg) - curT + t <= ch.weaponTons) { cfg[m] = { w: cand, g: defaultGroup(cand) }; break; }
    }
  } else return;
  sfx.ui();
  refreshHangarModel();
  saveHangar();
}
function hangarGroup() {
  const m = MOUNTS[hangar.row - 1];
  if (!m) return;
  const cfg = cfgFor(chassisById(hangar.chassis));
  if (!cfg[m].w) return;
  cfg[m].g = (cfg[m].g + 1) % 3;
  sfx.ui(); saveHangar();
}
function hangarReset() {
  const ch = chassisById(hangar.chassis);
  hangar.cfgs[ch.id] = defaultConfig(ch);
  sfx.beep(0.6, 520); refreshHangarModel(); saveHangar();
}
function deploy() {
  saveHangar();
  startGame('top');
}

let hangarRects = [];
function bar(x, y, w, h, f, col = C.main) {
  g.strokeStyle = C.dim; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  g.fillStyle = col; g.fillRect(x + 2, y + 2, Math.max(0, (w - 4) * clamp(f, 0, 1)), h - 4);
}
function drawHangar() {
  const ch = chassisById(hangar.chassis);
  const cfg = cfgFor(ch);
  const st = stats(ch, cfg);
  const t = state.time;
  hangarRects = [];
  const sel = (r) => hangar.row === r;

  txt(g, `HANGAR · ${state.training ? 'ENTRENAMIENTO' : state.strategy ? 'ESTRATEGIA 6 VS 6' : 'BATALLA 5 VS 5'}`, VW / 2, 24, { size: 15, align: 'center' });
  txt(g, state.strategy ? 'CONFIGURACIÓN DE LANZA-1 (TU MECH DE MANDO)' : 'CONFIGURACIÓN DEL MECH', VW / 2, 38, { size: 9, align: 'center', color: C.dim, glow: 0 });

  // ---- panel izquierdo: chasis
  const PW = 236, lx = 12, ly = 52;
  frame(g, lx, ly, PW, 242, C.dim, 'CHASIS');
  if (sel(0)) { g.fillStyle = 'rgba(134,255,156,0.10)'; g.fillRect(lx + 2, ly + 4, PW - 4, 44); }
  const arrowCol = sel(0) ? C.white : C.dim;
  txt(g, '◄', lx + 12, ly + 26, { size: 16, color: arrowCol });
  txt(g, '►', lx + PW - 12, ly + 26, { size: 16, align: 'right', color: arrowCol });
  txt(g, ch.name, lx + PW / 2, ly + 26, { size: 18, align: 'center', color: sel(0) ? C.white : C.main });
  txt(g, `${ch.cls} · ${ch.tons} t · ${CHASSIS.indexOf(ch) + 1}/${CHASSIS.length}`, lx + PW / 2, ly + 41, { size: 9, align: 'center', color: C.warn, glow: 2 });
  hangarRects.push({ x: lx, y: ly, w: PW, h: 48, row: 0, arrows: true });

  const rows = [
    ['VELOCIDAD', `${st.kph} KPH`, st.kph / 95],
    ['BLINDAJE', `${st.armor}`, st.armor / 515],
    ['DISIPACIÓN', `${st.dissip.toFixed(1)}/s`, st.dissip / 18],
    ['DAÑO ALFA', `${st.alpha.toFixed(0)}`, st.alpha / 80],
    ['DAÑO/SEG', `${st.dps.toFixed(1)}`, st.dps / 30],
    ['CALOR ALFA', `${st.heat.toFixed(0)}`, st.heat / 40],
    ['SALTO', `≈${st.jumpH} m`, st.jumpH / 60],
  ];
  rows.forEach(([k, v, f], i) => {
    const y = ly + 60 + i * 21;
    txt(g, k, lx + 10, y, { size: 9, glow: 2 });
    txt(g, v, lx + PW - 10, y, { size: 10, align: 'right', color: C.white, glow: 2 });
    bar(lx + 10, y + 4, PW - 20, 8, f, k === 'CALOR ALFA' && st.heat > st.dissip * 3 ? C.warn : C.main);
  });
  const secs = st.heat / st.dissip;
  txt(g, `ALFA COMPLETA → ${secs.toFixed(1)} s PARA DISIPAR`, lx + 10, ly + 220, { size: 9, color: secs > 4 ? C.warn : C.dim, glow: 0 });
  txt(g, `ALCANCE MÁX ${st.maxRange} m`, lx + 10, ly + 234, { size: 9, color: C.dim, glow: 0 });

  // ---- panel de misión: zona y hora
  const my = ly + 252;
  const mrows = [[ROW('zone'), 'MAPA', ZONES[hangar.zone].name], [ROW('time'), 'HORA', TIMES[hangar.time].name]];
  if (state.battleMode) mrows.push([ROW('obj'), 'OBJET.', OBJ_NAME[hangar.objective]]);
  frame(g, lx, my, PW, 6 + mrows.length * 30, C.dim, 'MISIÓN');
  mrows.forEach(([r, k, v], i) => {
    const y = my + 3 + i * 30;
    if (sel(r)) { g.fillStyle = 'rgba(134,255,156,0.10)'; g.fillRect(lx + 2, y, PW - 4, 28); }
    txt(g, k, lx + 10, y + 18, { size: 9, color: C.dim, glow: 0 });
    txt(g, '◄', lx + 52, y + 19, { size: 12, color: sel(r) ? C.white : C.faint });
    txt(g, v, lx + 52 + (PW - 72) / 2, y + 19, { size: 12, align: 'center', color: sel(r) ? C.white : C.main });
    txt(g, '►', lx + PW - 10, y + 19, { size: 12, align: 'right', color: sel(r) ? C.white : C.faint });
    hangarRects.push({ x: lx, y, w: PW, h: 28, row: r, arrows: true });
  });

  // ---- panel derecho: armamento
  const rx = VW - PW - 12, ry = 52;
  frame(g, rx, ry, PW, 262, C.dim, 'ARMAMENTO');
  MOUNTS.forEach((m, i) => {
    const r = i + 1, y = ry + 6 + i * 44;
    const w = cfg[m].w ? WEAPONS[cfg[m].w] : null;
    if (sel(r)) { g.fillStyle = 'rgba(134,255,156,0.10)'; g.fillRect(rx + 2, y, PW - 4, 40); }
    const slots = ch.hard[m].split('').map(c => c).join('/');
    txt(g, `${MOUNT_NAME[m]}`, rx + 10, y + 12, { size: 9, color: C.dim, glow: 0 });
    txt(g, `[${slots}]`, rx + PW - 10, y + 12, { size: 9, align: 'right', color: C.cyan, glow: 2 });
    const col = sel(r) ? C.white : w ? C.main : C.dim;
    txt(g, '◄', rx + 10, y + 31, { size: 12, color: sel(r) ? C.white : C.faint });
    txt(g, w ? w.name : '— VACÍO —', rx + 26, y + 31, { size: 13, color: col });
    if (w) txt(g, `${w.tons}t G${cfg[m].g + 1}`, rx + PW - 26, y + 31, { size: 10, align: 'right', color: C.warn, glow: 2 });
    txt(g, '►', rx + PW - 10, y + 31, { size: 12, align: 'right', color: sel(r) ? C.white : C.faint });
    hangarRects.push({ x: rx, y, w: PW, h: 40, row: r, arrows: true });
  });
  // detalle del arma seleccionada
  const sm = MOUNTS[hangar.row - 1];
  const sw = sm && cfg[sm].w ? WEAPONS[cfg[sm].w] : null;
  const dy = ry + 186;
  g.strokeStyle = C.faint; g.beginPath(); g.moveTo(rx + 8, dy - 6); g.lineTo(rx + PW - 8, dy - 6); g.stroke();
  if (sw) {
    const dmg = sw.count ? `${sw.dmg}×${sw.count}` : `${sw.dmg}`;
    txt(g, `${sw.name} · ${SLOT_NAME[sw.slot]}${sw.guided ? ' · GUIADO' : ''}`, rx + 10, dy + 8, { size: 10, color: C.white, glow: 2 });
    txt(g, `DAÑO ${dmg}   CALOR ${sw.heat}   RECARGA ${sw.cd}s`, rx + 10, dy + 24, { size: 9, glow: 1 });
    txt(g, `ALCANCE ${sw.range}m   PESO ${sw.tons}t`, rx + 10, dy + 38, { size: 9, glow: 1 });
    txt(g, 'G CAMBIA GRUPO DE DISPARO', rx + 10, dy + 56, { size: 8, color: C.dim, glow: 0 });
  } else if (hangar.row === ROW('zone')) {
    const zz = ZONES[hangar.zone];
    txt(g, `${zz.name}: ${zz.desc}`.toUpperCase(), rx + 10, dy + 8, { size: 9, color: C.white, glow: 1 });
    if (zz.waterY !== null) txt(g, 'AGUA: −40% VELOCIDAD, +70% REFRIGERACIÓN', rx + 10, dy + 24, { size: 8, color: C.cyan, glow: 0 });
    if (zz.forest > 0.3) txt(g, 'BOSQUE: COBERTURA, LOS ÁRBOLES CAEN', rx + 10, dy + 38, { size: 8, color: C.main, glow: 0 });
    if (zz.city) txt(g, 'CALLES ESTRECHAS: EDIFICIOS COMO COBERTURA', rx + 10, dy + 24, { size: 8, color: C.main, glow: 0 });
  } else if (state.battleMode && hangar.row === ROW('obj')) {
    const D = {
      assault: ['ASALTO: CAPTURA EL PUNTO ALFA', 'QUÉDATE EN LA ZONA HASTA EL 100%'],
      defense: ['DEFENSA: PROTEGE EL PUNTO ALFA', 'AGUANTA HASTA QUE ACABE EL TIEMPO'],
      conquest: ['CONQUISTA: ALFA, BRAVO Y CHARLIE', `CADA PUNTO PROPIO SUMA · META ${BATTLE.conquestGoal}`],
      escort: ['ESCOLTA: 3 CAMIONES A LA EXTRACCIÓN', 'DEBEN LLEGAR 2 · EL ENEMIGO EMBOSCA'],
    }[hangar.objective];
    txt(g, D[0], rx + 10, dy + 8, { size: 9, color: C.white, glow: 1 });
    txt(g, D[1], rx + 10, dy + 24, { size: 8, color: C.cyan, glow: 0 });
    txt(g, state.strategy ? '6 VS 6 · DESPLIEGUE · ÓRDENES POR UNIDAD' : '5 VS 5 · REFUERZOS LIMITADOS · EYECCIÓN', rx + 10, dy + 38, { size: 8, color: C.dim, glow: 0 });
  } else if (hangar.row === ROW('time')) {
    txt(g, TIMES[hangar.time].name, rx + 10, dy + 8, { size: 10, color: C.white, glow: 1 });
    if (hangar.time === 'night') {
      txt(g, 'VISIBILIDAD REDUCIDA · FOCOS ENCENDIDOS', rx + 10, dy + 24, { size: 8, color: C.warn, glow: 0 });
      txt(g, 'V ACTIVA LA VISIÓN TÉRMICA', rx + 10, dy + 38, { size: 8, color: C.cyan, glow: 0 });
    } else txt(g, 'V VISIÓN TÉRMICA DISPONIBLE', rx + 10, dy + 24, { size: 8, color: C.dim, glow: 0 });
  } else if (sm) {
    txt(g, `MONTURA ${ch.hard[sm].split('').map(c => SLOT_NAME[c]).join(' / ')}`, rx + 10, dy + 8, { size: 9, color: C.dim, glow: 0 });
  } else {
    txt(g, 'E ENERGÍA · B BALÍSTICA · M MISILES', rx + 10, dy + 8, { size: 9, color: C.dim, glow: 0 });
    txt(g, 'TONELAJE LIBRE = DISIPADORES EXTRA', rx + 10, dy + 24, { size: 9, color: C.dim, glow: 0 });
  }

  // ---- carga de armas
  const bw = Math.max(200, Math.min(380, VW - 2 * PW - 64)), bx = VW / 2 - bw / 2, by = VH - 112;
  txt(g, `CARGA DE ARMAS  ${st.tons} / ${ch.weaponTons} t`, bx, by - 6, { size: 11 });
  txt(g, st.free > 0 ? `${st.free} t LIBRES → +${(st.free * HEATSINK_PER_TON).toFixed(1)} DISIPACIÓN` : 'CARGA COMPLETA', VW / 2, by + 24, { size: 9, align: 'center', color: st.free > 0 ? C.cyan : C.warn, glow: 2 });
  const seg = bw / ch.weaponTons;
  for (let i = 0; i < ch.weaponTons; i++) {
    g.fillStyle = i < st.tons ? C.main : 'rgba(95,224,255,0.25)';
    g.fillRect(bx + i * seg + 1, by, Math.max(1, seg - 2), 12);
  }

  // ---- botón desplegar
  const dr = hrows() - 1, dw = 240, dx = VW / 2 - dw / 2, dyb = VH - 82;
  const on = sel(dr);
  frame(g, dx, dyb, dw, 34, on ? C.main : C.dim);
  if (on && Math.sin(t * 6) > -0.2) { g.fillStyle = 'rgba(134,255,156,0.16)'; g.fillRect(dx, dyb, dw, 34); }
  txt(g, '▶ DESPLEGAR  [ENTER]', VW / 2, dyb + 22, { size: 14, align: 'center', color: on ? C.white : C.main });
  hangarRects.push({ x: dx, y: dyb, w: dw, h: 34, row: dr, deploy: true });

  txt(g, '↑↓ ELEGIR · ←→ CAMBIAR · G GRUPO · R RESTABLECER · ENTER DESPLEGAR · ESC MENÚ', VW / 2, VH - 22, { size: 9, align: 'center', color: C.dim, glow: 0 });
}

function hangarKey(code) {
  if (code === 'ArrowUp' || code === 'KeyW') { hangar.row = (hangar.row - 1 + hrows()) % hrows(); sfx.ui(); }
  else if (code === 'ArrowDown' || code === 'KeyS' || code === 'Tab') { hangar.row = (hangar.row + 1) % hrows(); sfx.ui(); }
  else if (code === 'ArrowLeft' || code === 'KeyA') hangarChange(-1);
  else if (code === 'ArrowRight' || code === 'KeyD') hangarChange(1);
  else if (code === 'KeyG') hangarGroup();
  else if (code === 'KeyR') hangarReset();
  else if (code === 'Enter' || (code === 'Space' && hangar.row === hrows() - 1)) deploy();
  else if (code === 'Escape' || code === 'Backspace') toMenu();
}
function hangarClick(x, y) {
  for (const r of hangarRects) {
    if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) continue;
    hangar.row = r.row;
    if (r.deploy) { deploy(); return; }
    if (r.arrows) {
      if (x < r.x + r.w * 0.3) hangarChange(-1);
      else if (x > r.x + r.w * 0.7) hangarChange(1);
      else sfx.ui();
    }
    return;
  }
}

// ---------------------------------------------------------------- bucle
let last = performance.now();
function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  state.time += dt;

  // estrategia: la simulación se detiene durante el despliegue y la pausa táctica
  const S = state.strategy ? state.strat : null;
  const simOn = !S || (S.phase === 'battle' && !(S.paused && S.view === 'map'));
  const piloting = !S || S.view === 'pilot';
  if (S && state.screen === 'play') updateStrategy(dt, simOn);
  if (state.screen === 'play' && simOn) {
    if (piloting) updateVisibility(dt);
    if (piloting && player.alive) updatePlayer(dt);
    for (const e of entities) if (e.alive && e.ai && !e.isPlayer) updateAI(e, dt);
    for (let i = entities.length - 1; i >= 0; i--) {
      const e = entities[i];
      if (e.alive) moveEntity(e, dt);
      else if (updateDead(e, dt)) { scene.remove(e.model.root); entities.splice(i, 1); }
    }
    updateProjectiles(dt);
    // dianas (entrenamiento) u objetivo de la batalla
    if (state.training) updateTraining(dt);
    else if (state.battleMode) updateBattle(dt);
    if (S) updateIntel(dt);
    if (piloting && player.heat > 80 && Math.floor(state.time * 3) !== Math.floor((state.time - dt) * 3)) sfx.beep(0.6, 1200);
  } else if (state.screen === 'dead' || state.screen === 'result') {
    for (let i = entities.length - 1; i >= 0; i--) { const e = entities[i]; if (!e.alive) updateDead(e, dt); else if (e.ai) { e.throttle = 0; moveEntity(e, dt); } }
    updateProjectiles(dt);
  }
  const frozen = state.screen === 'pause' || (state.screen === 'play' && !simOn);
  if (!frozen) { updateEffects(dt); updatePods(dt); }
  for (const m of state.msgs) if (m.dur < 99) m.t -= dt;
  for (let i = state.hitDirs.length - 1; i >= 0; i--) { state.hitDirs[i].t -= dt; if (state.hitDirs[i].t <= 0) state.hitDirs.splice(i, 1); }

  updateCamera(dt);
  camera.updateMatrixWorld();
  const topView = state.screen !== 'menu' && state.screen !== 'hangar';
  const onMap = mapView();
  const view = onMap ? mapCam : camera;
  world.setView(onMap ? MAP_CAM_H : topView ? state.zoom : 0);
  world.update(onMap ? _v2.set(S.cam.x, 0, S.cam.z) : topView ? camLook : (player ? player.pos : V()), view, frozen ? 0 : dt, state.time);
  // niebla de guerra: en el mapa sólo se ven los enemigos que detecta la compañía
  if (S) for (const e of entities) if (e.team === 'B') e.model.root.visible = !onMap || !e.alive || hasIntel(e);


  drawHud();
  hudTex.needsUpdate = true;

  state.shake = Math.max(0, state.shake - dt * 2.5);
  state.flash = Math.max(0, state.flash - dt * 2);
  const u = crt.uniforms;
  u.uTime.value = state.time;
  u.uShake.value = state.shake;
  u.uFlash.value = state.flash;
  u.uPalette.value = state.palette;
  u.uThermal.value = state.thermal && state.screen !== 'menu' && state.screen !== 'hangar' ? 1 : 0;
  u.uStatic.value = player && piloting && player.shutdown > 0 && state.screen === 'play' ? 0.25 : (state.screen === 'dead' ? 0.12 : 0);

  renderer.setRenderTarget(rt);
  if (state.screen === 'hangar') {
    hangar3d.update(dt, camera.aspect, chassisById(hangar.chassis).scale);
    renderer.render(hangar3d.scene, hangar3d.camera);
  } else {
    if (state.headlight && player) {
      const hl = state.headlight;
      hl.visible = player.alive && !onMap;
      player.model.cockpit.getWorldPosition(hl.position);
      const y = player.heading + player.torsoYaw, pt = player.pitch;
      // por delante y por debajo de la cabina para no iluminar el interior
      hl.position.x -= Math.sin(y) * 4; hl.position.z -= Math.cos(y) * 4; hl.position.y -= 1.5;
      hl.target.position.set(hl.position.x - Math.sin(y) * Math.cos(pt) * 40, hl.position.y + Math.sin(pt) * 40 - 5, hl.position.z - Math.cos(y) * Math.cos(pt) * 40);
    }
    const thermal = state.thermal && state.screen !== 'menu';
    if (thermal) beginThermal();
    renderer.render(scene, view);
    if (thermal) endThermal();
  }
  crt.render();
}

// ---------------------------------------------------------------- menú de fondo
function setupMenuScene() {
  player = newPlayer();
  placeFree(player, 0, 0);
  player.heading = 0.6;
  moveEntity(player, 0.016);
  entities.push(player);
  applyMode();
}

// ---------------------------------------------------------------- entrada
window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
  if (e.code.startsWith('Arrow') && !state.track) state.input = 'keys';
  if (e.code === 'KeyT') { state.palette = (state.palette + 1) % 3; sfx.ui(); }
  if (state.screen === 'menu') {
    if (e.code === 'Digit1' || e.code === 'Numpad1') menuStart(0);
    if (e.code === 'Digit2' || e.code === 'Numpad2') menuStart(1);
    if (e.code === 'Digit3' || e.code === 'Numpad3') menuStart(2);
    if (['ArrowUp', 'KeyW'].includes(e.code)) { state.menuSel = (state.menuSel + 2) % 3; sfx.ui(); }
    if (['ArrowDown', 'KeyS'].includes(e.code)) { state.menuSel = (state.menuSel + 1) % 3; sfx.ui(); }
    if (e.code === 'Enter' || e.code === 'Space') menuStart(state.menuSel);
  } else if (state.screen === 'hangar') {
    if (!e.repeat || e.code.startsWith('Arrow')) hangarKey(e.code);
  } else if (state.screen === 'play') {
    if (state.strategy && state.strat && strategyKey(e)) return;
    if ((e.code === 'KeyQ' || e.code === 'Tab') && !e.repeat) cycleTarget(1);
    // con seguimiento automático, ←/→ eligen el blanco anterior / siguiente
    if (state.track && !e.repeat && e.code === 'ArrowRight') cycleTarget(1);
    if (state.track && !e.repeat && e.code === 'ArrowLeft') cycleTarget(-1);
    if (e.code === 'KeyV' && !e.repeat) toggleThermal();
    if (state.battleMode && !state.strategy && !e.repeat && ORDER_KEYS[e.code]) issueOrder(ORDER_KEYS[e.code]);
    if (state.training && !e.repeat) {
      if (e.code === 'KeyO') { state.trainArmed = !state.trainArmed; sfx.beep(0.7, state.trainArmed ? 400 : 900); msg(state.trainArmed ? 'BLANCOS ARMADOS: DISPARAN' : 'BLANCOS DESARMADOS', state.trainArmed ? C.bad : C.main, 2); }
      if (e.code === 'KeyI') state.showLessons = !state.showLessons;
      if (e.code === 'KeyN') { spawnTrainingTarget('static'); sfx.ui(); }
    }
    if (e.code === 'KeyR' && !e.repeat) {
      state.track = !state.track;
      msg(state.track ? 'SEGUIMIENTO AUTOMÁTICO' : 'APUNTADO CON RATÓN / FLECHAS', C.cyan, 1.5);
      sfx.ui();
    }
    if (e.code === 'Escape' || e.code === 'KeyP') state.screen = 'pause';
  } else if (state.screen === 'pause') {
    if (e.code === 'Enter' || e.code === 'KeyP') resume();
    if (e.code === 'KeyM') toMenu();
    if (e.code === 'KeyH') { clearWorld(); setupMenuScene(); enterHangar(state.mode, gameKind()); }
  } else if (state.screen === 'dead' || state.screen === 'result') {
    if (e.code === 'Enter') { clearWorld(); setupMenuScene(); enterHangar(state.mode, gameKind()); }
    if (e.code === 'KeyM') toMenu();
  }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; mouse.b = [false, false, false]; });

function resume() {
  state.screen = 'play';
}
function toMenu() {
  clearWorld();
  state.screen = 'menu';
  state.msgs = [];
  setupMenuScene();
}

const cv = renderer.domElement;
cv.addEventListener('mousemove', (e) => {
  mouse.x = e.clientX / window.innerWidth;
  mouse.y = e.clientY / window.innerHeight;
  mouse.ndc.set(mouse.x * 2 - 1, -(mouse.y * 2 - 1));
  // el ratón manda: moverlo vuelve al apuntado con ratón (suelta el seguimiento)
  if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) { state.input = 'mouse'; if (state.screen === 'play' && !mapView()) state.track = false; }
  else if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2 && !state.track) state.input = 'mouse';
  if (state.screen === 'play' && mapView() && state.strat.miniDrag) miniMove(mouse.x * VW, mouse.y * VH);
  if (state.screen === 'menu') menuRects.forEach((r, i) => {
    const x = mouse.x * VW, y = mouse.y * VH;
    if (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) state.menuSel = i;
  });
});
cv.addEventListener('mousedown', (e) => {
  initAudio();
  if (state.screen === 'menu') {
    const x = mouse.x * VW, y = mouse.y * VH;
    for (const r of menuRects) if (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) menuStart(r.sel);
    return;
  }
  if (state.screen === 'hangar') { hangarClick(mouse.x * VW, mouse.y * VH); return; }
  if (state.screen === 'pause') { resume(); return; }
  if (state.screen === 'play' && mapView()) { e.preventDefault(); stratMouseDown(e.button); return; }
  mouse.b[e.button] = true;
});
window.addEventListener('mouseup', (e) => {
  mouse.b[e.button] = false;
  if (state.screen === 'play' && mapView()) stratMouseUp(e.button);
});
cv.addEventListener('wheel', (e) => {
  if (state.screen === 'play' && mapView()) { e.preventDefault(); stratWheel(e.deltaY); }
}, { passive: false });
cv.addEventListener('contextmenu', (e) => e.preventDefault());

setupMenuScene();
requestAnimationFrame(frameLoop);
// acceso para depuración
window.__game = { state, hangar, heightAt, get world() { return world; }, get player() { return player; }, get entities() { return entities; }, startGame, enterHangar };
