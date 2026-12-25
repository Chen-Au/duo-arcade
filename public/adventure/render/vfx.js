// 《万物皆可借》BORROWED WONDERS — 粒子 / 光环 / 闪光 VFX 池
// 所有粒子共用一个 Points 缓冲（1 次 draw call），爆发、星屑、拖尾都由这里出。
import * as THREE from '../vendor/three/three.module.min.js';
import { createGlowMaterial, clamp, lerp } from './materials.js';

const _c = new THREE.Color();
const TAU = Math.PI * 2;

function toRgb(hex, out) {
  _c.set(hex);
  out[0] = _c.r;
  out[1] = _c.g;
  out[2] = _c.b;
}

/**
 * @param {object} textures createTextures() 的返回对象
 * @param {'high'|'low'} quality
 */
export class VfxSystem {
  constructor(textures, quality = 'high') {
    this.quality = quality === 'low' ? 'low' : 'high';
    this.max = this.quality === 'low' ? 420 : 1500;
    this.ratio = this.quality === 'low' ? 0.45 : 1;
    this.parts = [];
    this.cursor = 0;
    this.group = new THREE.Group();
    this.group.name = 'vfx';

    // ---- 粒子 Points ----
    this.pPos = new Float32Array(this.max * 3);
    this.pCol = new Float32Array(this.max * 3);
    this.pSize = new Float32Array(this.max);
    this.pAlpha = new Float32Array(this.max);
    this.pPhase = new Float32Array(this.max);
    this.pTwinkle = new Float32Array(this.max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.pAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(this.pPhase, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aTwinkle', new THREE.BufferAttribute(this.pTwinkle, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.mat = createGlowMaterial(textures.spark);
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 8;
    this.group.add(this.points);

    // ---- 光环池 ----
    this.rings = [];
    const ringGeo = new THREE.RingGeometry(0.8, 1.0, 40);
    for (let i = 0; i < 18; i++) {
      const m = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
        depthWrite: false, side: THREE.DoubleSide, fog: false,
      });
      const mesh = new THREE.Mesh(ringGeo, m);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      mesh.renderOrder = 7;
      this.group.add(mesh);
      this.rings.push({ mesh, mat: m, life: 0, maxLife: 1, r0: 0.3, r1: 3, a0: 1, active: false });
    }

    // ---- 闪光池 ----
    this.flashes = [];
    for (let i = 0; i < 8; i++) {
      const m = new THREE.SpriteMaterial({
        map: textures.glow, color: 0xffffff, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      });
      const sp = new THREE.Sprite(m);
      sp.visible = false;
      sp.renderOrder = 9;
      this.group.add(sp);
      this.flashes.push({ sp, mat: m, life: 0, maxLife: 1, s0: 1, s1: 3, a0: 1, active: false });
    }
  }

  setHeight(px) {
    this.mat.uniforms.uHeight.value = px;
  }

  setTime(t) {
    this.mat.uniforms.uTime.value = t;
  }

  /** 单个粒子 */
  spawn(o) {
    const p = {
      x: o.x, y: o.y, z: o.z,
      vx: o.vx || 0, vy: o.vy || 0, vz: o.vz || 0,
      life: o.life || 0.8, max: o.life || 0.8,
      s0: o.size || 0.3, s1: o.sizeEnd ?? (o.size || 0.3) * 0.15,
      a0: o.alpha ?? 1,
      r: 1, g: 1, b: 1,
      grav: o.grav ? -Math.abs(o.grav) : 0,
      drag: o.drag || 0,
      tw: o.twinkle ? 1 : 0,
    };
    toRgb(o.color ?? 0xffffff, [p.r, p.g, p.b]);
    if (o.r !== undefined) {
      p.r = o.r;
      p.g = o.g;
      p.b = o.b;
    }
    if (this.parts.length >= this.max) {
      // 覆盖最旧的环位，避免爆量
      this.parts[this.cursor % this.max] = p;
      this.cursor++;
    } else {
      this.parts.push(p);
    }
    return p;
  }

  /**
   * 爆发粒子
   * @param {{x:number,y:number,z:number}} pos
   * @param {object} o
   */
  burst(pos, o = {}) {
    const colors = o.colors || [o.color ?? 0xffffff];
    let count = Math.max(1, Math.round((o.count ?? 18) * this.ratio));
    const speed = o.speed ?? 3.2;
    const speedVar = o.speedVar ?? 0.55;
    const up = o.up ?? 0;
    const gravity = o.gravity ?? 2.2;
    const life = o.life ?? 0.75;
    const lifeVar = o.lifeVar ?? 0.35;
    const size = o.size ?? 0.34;
    const sizeVar = o.sizeVar ?? 0.4;
    const alpha = o.alpha ?? 1;
    const shape = o.shape || 'sphere';
    const dir = o.dir || null;
    const spread = o.spread ?? 1;
    const drag = o.drag ?? 1.2;
    const twinkle = o.twinkle ?? 0.25;
    for (let i = 0; i < count; i++) {
      const color = colors[i % colors.length];
      let vx, vy, vz;
      if (shape === 'ring') {
        const a = (i / count) * TAU + (o.phase || 0);
        const s = speed * (0.75 + Math.random() * speedVar);
        vx = Math.cos(a) * s;
        vz = Math.sin(a) * s;
        vy = up * (0.3 + Math.random() * 0.7);
      } else if (shape === 'up') {
        const a = Math.random() * TAU;
        const rr = Math.sqrt(Math.random()) * spread;
        const s = speed * (0.4 + Math.random() * speedVar);
        vx = Math.cos(a) * rr * s;
        vz = Math.sin(a) * rr * s;
        vy = speed * (0.65 + Math.random() * speedVar) * (up || 1);
      } else if (shape === 'fountain') {
        const a = Math.random() * TAU;
        const s = speed * (0.15 + Math.random() * speedVar) * spread;
        vx = Math.cos(a) * s;
        vz = Math.sin(a) * s;
        vy = speed * (0.8 + Math.random() * speedVar) * (up || 1);
      } else if (shape === 'dir' && dir) {
        const s = speed * (0.6 + Math.random() * speedVar);
        vx = dir.x * s + (Math.random() - 0.5) * spread * s;
        vy = dir.y * s + (Math.random() - 0.5) * spread * s;
        vz = dir.z * s + (Math.random() - 0.5) * spread * s;
      } else {
        // sphere
        const u = Math.random() * 2 - 1;
        const th = Math.random() * TAU;
        const rr = Math.sqrt(1 - u * u);
        const s = speed * (0.45 + Math.random() * speedVar);
        vx = rr * Math.cos(th) * s * spread;
        vy = (u * 0.8 + (up || 0)) * s;
        vz = rr * Math.sin(th) * s * spread;
      }
      this.spawn({
        x: pos.x + (o.jitter ? (Math.random() - 0.5) * o.jitter : 0),
        y: pos.y + (o.jitterY ? (Math.random() - 0.5) * o.jitterY : 0),
        z: pos.z + (o.jitter ? (Math.random() - 0.5) * o.jitter : 0),
        vx, vy, vz,
        life: life * (1 - lifeVar * 0.5 + Math.random() * lifeVar),
        size: size * (1 - sizeVar * 0.5 + Math.random() * sizeVar),
        sizeEnd: o.sizeEnd ?? size * 0.12,
        alpha,
        color,
        grav: gravity,
        drag,
        twinkle: Math.random() < twinkle,
      });
    }
  }

  /** 地面/平面扩散光环 */
  ring(pos, o = {}) {
    const slot = this.rings.find((r) => !r.active);
    if (!slot) return;
    const c = new THREE.Color(o.color ?? 0xffffff);
    slot.mat.color.copy(c);
    slot.mesh.position.set(pos.x, pos.y + 0.06, pos.z);
    slot.mesh.rotation.set(-Math.PI / 2, 0, 0);
    if (o.vertical) slot.mesh.rotation.set(0, o.yaw || 0, 0);
    slot.active = true;
    slot.life = 0;
    slot.maxLife = o.life ?? 0.55;
    slot.r0 = o.r0 ?? 0.25;
    slot.r1 = o.r1 ?? 3.2;
    slot.a0 = o.alpha ?? 0.9;
    slot.mesh.scale.setScalar(slot.r0);
    slot.mesh.visible = true;
  }

  /** 大的柔光闪 */
  flash(pos, o = {}) {
    const slot = this.flashes.find((f) => !f.active);
    if (!slot) return;
    slot.mat.color.set(o.color ?? 0xffffff);
    slot.sp.position.set(pos.x, pos.y, pos.z);
    slot.active = true;
    slot.life = 0;
    slot.maxLife = o.life ?? 0.35;
    slot.s0 = o.size ?? 1.5;
    slot.s1 = o.sizeEnd ?? (o.size ?? 1.5) * 2.2;
    slot.a0 = o.alpha ?? 0.85;
    slot.sp.scale.setScalar(slot.s0);
    slot.sp.material.rotation = Math.random() * TAU;
    slot.sp.visible = true;
  }

  /** 一条拖尾小星（给飞行的球/笔/角色） */
  mote(pos, color, size = 0.26, life = 0.45, alpha = 0.7) {
    this.spawn({
      x: pos.x + (Math.random() - 0.5) * 0.18, y: pos.y + (Math.random() - 0.5) * 0.18, z: pos.z + (Math.random() - 0.5) * 0.18,
      vx: (Math.random() - 0.5) * 0.5, vy: 0.3 + Math.random() * 0.5, vz: (Math.random() - 0.5) * 0.5,
      life, size, sizeEnd: size * 0.1, alpha, color, grav: 0.4, drag: 1.5, twinkle: true,
    });
  }

  update(dt) {
    const parts = this.parts;
    let n = 0;
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        parts[i] = parts[parts.length - 1];
        parts.pop();
        continue;
      }
      p.vy -= p.grav * dt;
      if (p.drag) {
        const d = Math.exp(-p.drag * dt);
        p.vx *= d;
        p.vz *= d;
        p.vy *= d;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
    n = Math.min(parts.length, this.max);
    for (let i = 0; i < n; i++) {
      const p = parts[i];
      const t = 1 - p.life / p.max;
      const i3 = i * 3;
      this.pPos[i3] = p.x;
      this.pPos[i3 + 1] = p.y;
      this.pPos[i3 + 2] = p.z;
      this.pCol[i3] = p.r;
      this.pCol[i3 + 1] = p.g;
      this.pCol[i3 + 2] = p.b;
      this.pSize[i] = lerp(p.s0, p.s1, t * t) * (p.tw ? 0.85 + 0.15 * Math.sin(t * 18) : 1);
      this.pAlpha[i] = p.a0 * Math.pow(1 - t, 1.35) * Math.min(1, t * 14 + 0.25);
      this.pPhase[i] = i * 0.7;
      this.pTwinkle[i] = 0;
    }
    const geo = this.points.geometry;
    geo.setDrawRange(0, n);
    geo.attributes.position.needsUpdate = true;
    geo.attributes.aColor.needsUpdate = true;
    geo.attributes.aSize.needsUpdate = true;
    geo.attributes.aAlpha.needsUpdate = true;

    for (const r of this.rings) {
      if (!r.active) continue;
      r.life += dt;
      const t = clamp(r.life / r.maxLife, 0, 1);
      const e = 1 - Math.pow(1 - t, 3);
      r.mesh.scale.setScalar(lerp(r.r0, r.r1, e));
      r.mat.opacity = r.a0 * Math.pow(1 - t, 1.6);
      if (t >= 1) {
        r.active = false;
        r.mesh.visible = false;
      }
    }
    for (const f of this.flashes) {
      if (!f.active) continue;
      f.life += dt;
      const t = clamp(f.life / f.maxLife, 0, 1);
      f.sp.scale.setScalar(lerp(f.s0, f.s1, 1 - Math.pow(1 - t, 2)));
      f.mat.opacity = f.a0 * Math.pow(1 - t, 2);
      if (t >= 1) {
        f.active = false;
        f.sp.visible = false;
      }
    }
  }

  clear() {
    this.parts.length = 0;
    this.points.geometry.setDrawRange(0, 0);
    for (const r of this.rings) {
      r.active = false;
      r.mesh.visible = false;
    }
    for (const f of this.flashes) {
      f.active = false;
      f.sp.visible = false;
    }
  }
}
