// 《万物皆可借》BORROWED WONDERS — 程序化毛绒精灵角色（小取 P1 / 小予 P2）
// 角色面向 +X 建模；root.rotation.y = -yaw，使 yaw=0 时面向 +X（与 sim/相机约定一致）。
import * as THREE from '../vendor/three/three.module.min.js';
import { GEO, GeoBatch, createGlowMaterial, PROP_HEX, PROP_GLOW_HEX, PAL, clamp, lerp, damp, dampAngle } from './materials.js';

let _shared = null;
function shared() {
  if (!_shared) {
    _shared = {
      matte: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
      eye: new THREE.MeshBasicMaterial({ vertexColors: true }),
      auraRingGeo: new THREE.RingGeometry(0.45, 0.6, 36),
      blobGeo: new THREE.CircleGeometry(0.46, 22),
    };
  }
  return _shared;
}

const STYLE = {
  0: {
    body: 0xff8298, bodyDark: 0xe8667f, belly: 0xffe9d2, inner: 0xffc2d0, earIn: 0xffb3c4, paw: 0xffecd8,
    eye: 0x2a1c3e, blush: 0xff9fb3, scarf: 0xffd166, scarfTip: 0xfff1d6, scarfBand: 0xff7f96,
    bag: 0xa65f42, bagFlap: 0xd58a5e, buckle: 0xffd166, badge: 0xff8fa3, glow: 0xffd166,
  },
  1: {
    body: 0x4fd6e6, bodyDark: 0x2aafc6, belly: 0xeafcff, inner: 0xa9f0f8, earIn: 0xb8f4fa, paw: 0xeafcff,
    eye: 0x1c2444, blush: 0xffa8bc, apron: 0xfff4e0, apronTrim: 0xff8a76, star: 0xffd166, pen: 0xffd166,
    penStar: 0xb8f6ff, badge: 0x5fe3f5, glow: 0x7fe9ff,
  },
};

export class Character {
  /**
   * @param {number} slot 0|1
   * @param {object} textures createTextures()
   * @param {'high'|'low'} quality
   */
  constructor(slot, textures, quality = 'high') {
    this.slot = slot;
    this.textures = textures;
    this.quality = quality;
    this.style = STYLE[slot === 1 ? 1 : 0];
    this.seed = slot === 0 ? 1.37 : 4.21;
    this.baseScale = 0.92;

    this.root = new THREE.Group();
    this.root.name = `player-${slot}`;
    this.squash = new THREE.Group();
    this.root.add(this.squash);

    // 动画状态
    this.yaw = 0;
    this.runPhase = Math.random() * 6.28;
    this.runBlend = 0;
    this.airBlend = 0;
    this.cheerBlend = 0;
    this.cheerHold = 0;
    this.wasOnGround = false;
    this.prevVy = 0;
    this.landT = 0;
    this.landPower = 0;
    this.stretchT = 0;
    this.cast = null;
    this.blinkWait = 1.2 + Math.random() * 2.4;
    this.blinkT = 0;
    this.shakeT = 0;
    this.hopT = 0;
    this.hopH = 0;
    this.effect = null;
    this.visScale = this.baseScale;
    this.wasRespawning = false;
    this.popT = 0;
    this.spinT = 0;
    this.time = 0;

    this._buildBody();
    this._buildHead();
    this._buildAura();
    this._buildBadge(quality);
  }

  _mesh(batch, mat, parent, { cast = true, receive = false } = {}) {
    const m = batch.build(mat, { castShadow: cast, receiveShadow: receive });
    m.frustumCulled = false;
    parent.add(m);
    return m;
  }

  _buildBody() {
    const S = this.style;
    const M = shared();
    // ---- 躯干 ----
    const torso = new THREE.Group();
    torso.position.set(0, 0.34, 0);
    this.squash.add(torso);
    this.torso = torso;

    const b = new GeoBatch();
    // 主体
    b.add(GEO.sphere, S.body, 0, 0.16, 0, 0.27, 0.30, 0.31);
    b.add(GEO.sphere, S.bodyDark, 0, 0.05, 0, 0.252, 0.19, 0.292);
    // 奶油色肚皮
    b.add(GEO.sphere, S.belly, 0.085, 0.14, 0, 0.21, 0.235, 0.24);

    if (this.slot === 0) {
      // 腰带 + 小挎包
      b.add(GEO.torus, S.bag, 0, 0.115, 0, 0.276, 0.30, 0.16, Math.PI / 2, 0, 0);
      b.add(GEO.box, S.bag, -0.09, 0.07, 0.32, 0.30, 0.25, 0.13, 0, -0.42, 0.06);
      b.add(GEO.box, S.bagFlap, -0.075, 0.175, 0.345, 0.31, 0.11, 0.14, 0, -0.42, 0.06);
      b.add(GEO.box, S.buckle, -0.085, 0.135, 0.418, 0.075, 0.08, 0.045, 0, -0.42, 0.06);
    } else {
      // 围裙 + 星星徽章
      b.add(GEO.sphere, S.apron, 0.225, 0.10, 0, 0.08, 0.215, 0.205);
      b.add(GEO.sphere, S.apron, 0.185, 0.255, 0, 0.065, 0.125, 0.15);
      b.add(GEO.torus, S.apronTrim, 0, 0.125, 0, 0.277, 0.30, 0.13, Math.PI / 2, 0, 0);
      b.add(GEO.star4, S.star, 0.31, 0.155, 0, 0.075, 0.075, 0.04, 0, Math.PI / 2, 0);
    }
    this.bodyMesh = this._mesh(b, M.matte, torso);

    // ---- 挎包带 / 围裙系带（背后蝴蝶结） ----
    if (this.slot === 1) {
      const bb = new GeoBatch();
      bb.add(GEO.sphere, S.apronTrim, -0.27, 0.14, 0.10, 0.055, 0.075, 0.095);
      bb.add(GEO.sphere, S.apronTrim, -0.27, 0.14, -0.10, 0.055, 0.075, 0.095);
      bb.add(GEO.sphere, S.apronTrim, -0.28, 0.14, 0, 0.05, 0.06, 0.06);
      this._mesh(bb, M.matte, torso, { cast: false });
    }

    // ---- 腿 ----
    const legGeo = new GeoBatch();
    legGeo.add(GEO.sphere, S.body, 0.03, -0.205, 0, 0.115, 0.095, 0.10);
    legGeo.add(GEO.sphere, S.paw, 0.095, -0.22, 0, 0.05, 0.06, 0.075);
    this.legL = new THREE.Group();
    this.legL.position.set(0.02, 0.30, -0.135);
    this.legR = new THREE.Group();
    this.legR.position.set(0.02, 0.30, 0.135);
    this.squash.add(this.legL, this.legR);
    this._mesh(legGeo, M.matte, this.legL);
    this._mesh(legGeo, M.matte, this.legR);

    // ---- 尾巴 ----
    this.tail = new THREE.Group();
    this.tail.position.set(-0.25, 0.10, 0);
    torso.add(this.tail);
    const tail = new GeoBatch();
    if (this.slot === 0) {
      // 长耳朵… 不，长尾巴：一串绒球向上卷
      tail.add(GEO.sphere, S.body, -0.10, 0.02, 0, 0.115, 0.12, 0.115);
      tail.add(GEO.sphere, S.body, -0.22, 0.11, 0, 0.105, 0.11, 0.105);
      tail.add(GEO.sphere, S.body, -0.30, 0.24, 0, 0.09, 0.095, 0.09);
      tail.add(GEO.sphere, S.belly, -0.31, 0.36, 0, 0.075, 0.08, 0.075);
    } else {
      // 圆绒球尾
      tail.add(GEO.sphere, S.body, -0.08, 0.05, 0, 0.135, 0.13, 0.135);
      tail.add(GEO.sphere, S.belly, -0.19, 0.12, 0, 0.095, 0.095, 0.095);
    }
    this._mesh(tail, M.matte, this.tail);

    // ---- 手臂 ----
    const armGeo = new GeoBatch();
    armGeo.add(GEO.sphere, S.body, 0, -0.115, 0.015, 0.088, 0.165, 0.082);
    armGeo.add(GEO.sphere, S.paw, 0.012, -0.235, 0.028, 0.062, 0.062, 0.06);
    this.armL = new THREE.Group();
    this.armL.position.set(0.03, 0.265, -0.285);
    this.armR = new THREE.Group();
    this.armR.position.set(0.03, 0.265, 0.285);
    torso.add(this.armL, this.armR);
    this._mesh(armGeo, M.matte, this.armL);
    this._mesh(armGeo, M.matte, this.armR);

    // ---- 围巾（P1） ----
    if (this.slot === 0) {
      const sc = new GeoBatch();
      sc.add(GEO.torus, S.scarf, 0.0, 0.415, 0, 0.245, 0.255, 0.22, Math.PI / 2, 0, 0);
      sc.add(GEO.torus, S.scarfBand, 0.02, 0.40, 0, 0.252, 0.262, 0.075, Math.PI / 2, 0, 0);
      sc.add(GEO.sphere, S.scarf, 0.245, 0.375, 0.10, 0.062, 0.062, 0.062);
      this._mesh(sc, M.matte, torso, { cast: false });

      this.scarfTail = new THREE.Group();
      this.scarfTail.position.set(-0.20, 0.415, -0.09);
      torso.add(this.scarfTail);
      const st = new GeoBatch();
      st.add(GEO.box, S.scarf, -0.15, -0.055, 0, 0.32, 0.105, 0.05, 0, 0.15, 0.36);
      st.add(GEO.box, S.scarfBand, -0.15, -0.032, 0, 0.075, 0.108, 0.054, 0, 0.15, 0.36);
      st.add(GEO.box, S.scarfTip, -0.30, -0.11, 0.01, 0.085, 0.108, 0.055, 0, 0.15, 0.36);
      this._mesh(st, M.matte, this.scarfTail, { cast: false });
    }

    // ---- 星形笔（P2） ----
    if (this.slot === 1) {
      this.pen = new THREE.Group();
      this.pen.position.set(0.02, -0.235, 0.035);
      this.armR.add(this.pen);
      const pb = new GeoBatch();
      pb.add(GEO.cyl, S.pen, 0.20, 0, 0, 0.022, 0.46, 0.022, 0, 0, Math.PI / 2);
      pb.add(GEO.sphere, S.pen, 0.015, 0, 0, 0.04, 0.04, 0.04);
      pb.add(GEO.torus, S.apronTrim, 0.36, 0, 0, 0.045, 0.045, 0.12, 0, Math.PI / 2, 0);
      pb.add(GEO.star5, S.penStar, 0.50, 0, 0, 0.105, 0.105, 0.075);
      pb.add(GEO.sphere, S.pen, 0.50, 0, 0, 0.04, 0.04, 0.04);
      this._mesh(pb, M.matte, this.pen, { cast: false });
      const glowMat = new THREE.SpriteMaterial({
        map: this.textures.glow, color: S.glow, transparent: true, opacity: 0.6,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      });
      this.penGlow = new THREE.Sprite(glowMat);
      this.penGlow.position.set(0.50, 0, 0);
      this.penGlow.scale.setScalar(0.62);
      this.pen.add(this.penGlow);
    }

    // ---- 借/予 手部光晕 ----
    {
      const gm = new THREE.SpriteMaterial({
        map: this.textures.glow, color: this.style.glow, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      });
      this.handGlow = new THREE.Sprite(gm);
      this.handGlow.position.set(0.03, -0.27, 0.03);
      this.handGlow.scale.setScalar(0.56);
      this.armR.add(this.handGlow);
    }
  }

  _buildHead() {
    const S = this.style;
    const M = shared();
    const head = new THREE.Group();
    head.position.set(0, 0.42, 0);
    this.torso.add(head);
    this.head = head;

    const h = new GeoBatch();
    // 头
    h.add(GEO.sphere, S.body, 0.01, 0.16, 0, 0.33, 0.31, 0.345);
    // 奶油色口鼻
    h.add(GEO.sphere, S.belly, 0.24, 0.075, 0, 0.105, 0.10, 0.16);
    // 腮红
    h.add(GEO.sphere, S.blush, 0.292, 0.10, 0.205, 0.028, 0.05, 0.056);
    h.add(GEO.sphere, S.blush, 0.292, 0.10, -0.205, 0.028, 0.05, 0.056);
    // 嘴
    h.add(GEO.sphere, 0x4a2b45, 0.342, 0.062, 0, 0.02, 0.026, 0.042);
    if (this.slot === 0) {
      // 头顶小卷毛
      h.add(GEO.sphere, S.bodyDark, 0.02, 0.455, 0, 0.095, 0.075, 0.095);
      h.add(GEO.sphere, S.body, 0.085, 0.495, 0.02, 0.055, 0.05, 0.055);
    } else {
      // 星星发卡
      h.add(GEO.star4, S.star, 0.085, 0.40, 0.215, 0.07, 0.07, 0.04, 0.4, 0.5, 0.2);
      h.add(GEO.star4, S.penStar, 0.12, 0.345, 0.27, 0.042, 0.042, 0.03, 0.2, 0.9, 0.5);
    }
    this.headMesh = this._mesh(h, M.matte, head);

    // 眼睛
    const eyeGeo = new GeoBatch();
    eyeGeo.add(GEO.sphere, 0x241736, 0, 0, 0, 0.044, 0.068, 0.054);
    eyeGeo.add(GEO.sphere, 0xffffff, 0.038, 0.026, -0.014, 0.02, 0.024, 0.018);
    eyeGeo.add(GEO.sphere, 0xdff6ff, 0.036, -0.022, 0.018, 0.011, 0.013, 0.011);
    this.eyeL = new THREE.Group();
    this.eyeL.position.set(0.302, 0.20, -0.118);
    this.eyeR = new THREE.Group();
    this.eyeR.position.set(0.302, 0.20, 0.118);
    head.add(this.eyeL, this.eyeR);
    this._mesh(eyeGeo, M.eye, this.eyeL, { cast: false });
    this._mesh(eyeGeo, M.eye, this.eyeR, { cast: false });

    // 耳朵
    this.ears = [];
    if (this.slot === 0) {
      // 长耳
      const eg = new GeoBatch();
      eg.add(GEO.sphere, S.body, 0, 0.22, 0, 0.064, 0.24, 0.09);
      eg.add(GEO.sphere, S.earIn, 0.022, 0.225, 0, 0.036, 0.185, 0.06);
      eg.add(GEO.sphere, S.belly, 0, 0.425, 0, 0.048, 0.07, 0.058);
      for (const side of [-1, 1]) {
        const g = new THREE.Group();
        g.position.set(-0.01, 0.355, 0.165 * side);
        g.rotation.set(0.24 * side, 0, 0.10);
        g.userData.baseX = 0.24 * side;
        g.userData.baseZ = 0.10;
        head.add(g);
        this._mesh(eg, M.matte, g);
        this.ears.push(g);
      }
    } else {
      // 圆耳
      const eg = new GeoBatch();
      eg.add(GEO.sphere, S.body, 0, 0.06, 0, 0.085, 0.15, 0.155);
      eg.add(GEO.sphere, S.earIn, 0.045, 0.06, 0, 0.045, 0.105, 0.108);
      for (const side of [-1, 1]) {
        const g = new THREE.Group();
        g.position.set(-0.01, 0.33, 0.235 * side);
        g.rotation.set(0.32 * side, 0, 0.05);
        g.userData.baseX = 0.32 * side;
        g.userData.baseZ = 0.05;
        head.add(g);
        this._mesh(eg, M.matte, g);
        this.ears.push(g);
      }
    }
  }

  _buildAura() {
    const M = shared();
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide, fog: false,
    });
    this.auraRing = new THREE.Mesh(M.auraRingGeo, ringMat);
    this.auraRing.rotation.x = -Math.PI / 2;
    this.auraRing.position.y = 0.07;
    this.auraRing.visible = false;
    this.auraRing.renderOrder = 6;
    this.root.add(this.auraRing);

    // 环绕光点
    const N = this.quality === 'low' ? 8 : 14;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const size = new Float32Array(N);
    const alpha = new Float32Array(N);
    const phase = new Float32Array(N);
    const tw = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const r = 0.55 + (i % 3) * 0.07;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = 0.10 + ((i * 5) % 9) * 0.09;
      pos[i * 3 + 2] = Math.sin(a) * r;
      size[i] = 0.16 + (i % 4) * 0.045;
      alpha[i] = 0.62;
      phase[i] = i * 0.9;
      tw[i] = 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    geo.setAttribute('aTwinkle', new THREE.BufferAttribute(tw, 1));
    this._auraTex = (this.textures && this.textures.spark) || this._auraTexture();
    this.auraMat = createGlowMaterial(this._auraTex, {});
    this.auraPts = new THREE.Points(geo, this.auraMat);
    this.auraPts.frustumCulled = false;
    this.auraPts.visible = false;
    this.auraPts.renderOrder = 6;
    this.root.add(this.auraPts);
    this.auraBlend = 0;
  }

  _auraTexture() {
    // 由 renderer 注入（构造后立即 setAuraTexture 也可）；默认先用内置小 canvas 防 NPE
    if (!this._auraTex) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 64;
      const ctx = cv.getContext('2d');
      const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.35, 'rgba(255,255,255,0.6)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 64, 64);
      this._auraTex = new THREE.CanvasTexture(cv);
    }
    return this._auraTex;
  }

  setAuraTexture(tex) {
    this._auraTex = tex;
    this.auraMat.uniforms.uMap.value = tex;
  }

  _buildBadge(quality) {
    const S = this.style;
    const mat = new THREE.MeshBasicMaterial({ color: S.badge, fog: false });
    this.badge = new THREE.Mesh(GEO.star4, mat);
    this.badge.scale.setScalar(0.105);
    this.badge.position.set(0, 1.92, 0);
    this.root.add(this.badge);

    if (quality === 'low') {
      const M = shared();
      const sm = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false, fog: false });
      this.blob = new THREE.Mesh(M.blobGeo, sm);
      this.blob.rotation.x = -Math.PI / 2;
      this.blob.position.y = 0.02;
      this.root.add(this.blob);
    }
  }

  /** 触发一次性的动作反馈 */
  trigger(kind, opts = {}) {
    switch (kind) {
      case 'borrow':
        this.cast = { type: 'borrow', t: 0.44, dur: 0.44 };
        break;
      case 'apply':
        this.cast = { type: 'apply', t: 0.5, dur: 0.5 };
        break;
      case 'clear':
        this.cast = { type: 'clear', t: 0.34, dur: 0.34 };
        break;
      case 'fizzle':
        this.cast = { type: 'fizzle', t: 0.3, dur: 0.3 };
        break;
      case 'jump':
        this.stretchT = 0.22;
        break;
      case 'land':
        this.landT = 0.26;
        this.landPower = clamp(opts.power ?? 0.6, 0.25, 1.25);
        break;
      case 'bounce':
        this.landT = 0.3;
        this.landPower = 1.25;
        this.stretchT = 0.24;
        break;
      case 'star':
        this.hopT = 0.34;
        this.hopH = 0.3;
        break;
      case 'hurt':
        this.shakeT = 0.4;
        break;
      case 'cheer':
        this.cheerHold = Math.max(this.cheerHold, opts.duration ?? 2.2);
        break;
      case 'cheer-off':
        this.cheerHold = 0;
        break;
      default:
        break;
    }
  }

  setCheer(on) {
    if (!on) this.cheerHold = 0;
    this.forceCheer = Boolean(on);
  }

  _setEffect(prop) {
    if (this.effect === prop) return;
    this.effect = prop;
    const active = Boolean(prop);
    this.auraRing.visible = active;
    this.auraPts.visible = active;
    if (active) {
      const col = new THREE.Color(PROP_HEX[prop] || 0xffffff);
      this.auraRing.material.color.copy(col);
      const attr = this.auraPts.geometry.attributes.aColor;
      const glow = new THREE.Color(PROP_GLOW_HEX[prop] || 0xffffff);
      for (let i = 0; i < attr.count; i++) attr.setXYZ(i, glow.r, glow.g, glow.b);
      attr.needsUpdate = true;
    }
  }

  /** 当前渲染位置（脚底） */
  getPosition(out) {
    return out.setFromMatrixPosition(this.root.matrixWorld);
  }

  update(dt, time, p, ctx = {}) {
    if (!p || typeof p.x !== 'number') return;
    this.time = time;
    const S = this.style;
    const speed = Math.hypot(p.vx || 0, p.vz || 0);
    const onGround = Boolean(p.onGround);
    const vy = p.vy || 0;

    // ---- 状态迁移 ----
    if (this.wasOnGround && !onGround && vy > 1.2) this.stretchT = Math.max(this.stretchT, 0.2);
    if (!this.wasOnGround && onGround && this.prevVy < -2.2) {
      this.landT = 0.26;
      this.landPower = clamp(-this.prevVy / 12, 0.3, 1.25);
    }
    if (onGround) this.prevVy = 0;
    else this.prevVy = vy;
    this.wasOnGround = onGround;

    // 计时器
    this.landT = Math.max(0, this.landT - dt);
    this.stretchT = Math.max(0, this.stretchT - dt);
    this.shakeT = Math.max(0, this.shakeT - dt);
    this.hopT = Math.max(0, this.hopT - dt);
    this.popT = Math.max(0, this.popT - dt);
    this.cheerHold = Math.max(0, this.cheerHold - dt);
    if (this.cast) {
      this.cast.t -= dt;
      if (this.cast.t <= 0) this.cast = null;
    }

    // ---- 位置 / 朝向 ----
    const respawning = Boolean(p.respawning);
    if (this.wasRespawning && !respawning) {
      this.popT = 0.55;
      this.yaw = p.yaw || 0;
    }
    this.wasRespawning = respawning;
    this.root.position.set(p.x, p.y, p.z);
    this.yaw = dampAngle(this.yaw, p.yaw || 0, 16, dt);
    let spinOff = 0;
    if (respawning) {
      this.spinT += dt * 22;
      spinOff = this.spinT;
    } else {
      this.spinT = 0;
    }
    this.root.rotation.y = -this.yaw + spinOff;

    // 出现/重生缩放
    let scale = this.baseScale;
    if (respawning) {
      this.visScale = damp(this.visScale, 0.02, 16, dt);
    } else if (this.popT > 0) {
      const k = 1 - this.popT / 0.55;
      const pop = 1 + Math.sin(k * Math.PI) * 0.28 * (1 - k) + Math.sin(k * Math.PI * 2) * 0.08;
      this.visScale = this.baseScale * (0.25 + 0.75 * k) * pop;
    } else {
      this.visScale = damp(this.visScale, this.baseScale, 10, dt);
    }
    // 欢呼跳
    const forcedCheer = Boolean(ctx.ending) || this.forceCheer || this.cheerHold > 0;
    this.cheerBlend = damp(this.cheerBlend, forcedCheer ? 1 : 0, 8, dt);
    const cheer = this.cheerBlend;
    const globalScale = this.visScale * (1 + 0.05 * Math.sin(time * 5.2 + this.seed) * cheer);
    this.root.scale.setScalar(Math.max(0.001, globalScale));
    this.root.visible = this.visScale > 0.03;

    // 效果光环
    this._setEffect(p.effect && p.effect.prop ? p.effect.prop : null);
    if (this.effect) {
      const pulse = 1 + 0.07 * Math.sin(time * 4.2 + this.seed);
      this.auraRing.scale.setScalar(pulse);
      this.auraRing.rotation.z = time * 0.7;
      this.auraRing.material.opacity = 0.55 + 0.18 * Math.sin(time * 4.2 + this.seed + 1);
      this.auraPts.rotation.y = time * 1.35 + this.seed;
      const fade = p.effect && p.effect.remainingMs < 1500 ? clamp(p.effect.remainingMs / 1500, 0.15, 1) : 1;
      this.auraPts.material.uniforms.uTime.value = time;
      this.auraPts.scale.setScalar(1 + 0.03 * Math.sin(time * 3.1));
      this.auraRing.material.opacity *= fade;
    }

    // ---- 运动混合 ----
    const running = onGround && speed > 0.55;
    this.runBlend = damp(this.runBlend, running ? 1 : 0, 11, dt);
    if (speed > 0.35) this.runPhase += dt * (3.4 + Math.min(speed, 9) * 1.55);
    this.airBlend = damp(this.airBlend, !onGround && !respawning ? 1 : 0, 12, dt);
    const run = this.runBlend;
    const air = this.airBlend;

    // ---- 躯干 ----
    const idle = Math.sin(time * 2.3 + this.seed);
    const runBob = Math.abs(Math.sin(this.runPhase)) * 0.05 * run;
    const cheerHop = Math.abs(Math.sin(time * 5.2 + this.seed)) * 0.3 * cheer;
    const hop = this.hopT > 0 ? Math.sin((1 - this.hopT / 0.34) * Math.PI) * this.hopH * 0.35 : 0;
    this.torso.position.y = 0.34 + idle * 0.012 * (1 - run * 0.6) + runBob + cheerHop + hop;
    let lean = -0.02 - 0.15 * run + (onGround ? 0 : clamp(-vy * 0.012, -0.1, 0.14)) + 0.06 * cheer;
    let roll = Math.sin(this.runPhase) * 0.06 * run + Math.sin(time * 1.3 + this.seed) * 0.015 * (1 - run);
    // 施法前倾
    let castEnv = 0;
    if (this.cast) {
      const k = 1 - this.cast.t / this.cast.dur;
      castEnv = Math.sin(Math.min(1, k * 1.15) * Math.PI);
      if (this.cast.type === 'borrow' || this.cast.type === 'clear') lean -= 0.12 * castEnv;
      else if (this.cast.type === 'apply') lean += 0.04 * castEnv;
      else if (this.cast.type === 'fizzle') roll += 0.08 * castEnv;
    }
    this.torso.rotation.z = lean;
    this.torso.rotation.x = roll;

    // 受击抖动
    if (this.shakeT > 0) {
      const k = this.shakeT / 0.4;
      this.torso.rotation.z += Math.sin(time * 48) * 0.12 * k;
      this.torso.position.x = Math.sin(time * 43) * 0.035 * k;
    } else {
      this.torso.position.x = 0;
    }

    // ---- 挤压拉伸 ----
    let sx = 1 + 0.014 * idle * (1 - run) + 0.0;
    let sy = 1 - 0.012 * idle * (1 - run);
    let sz = sx;
    const landK = this.landT > 0 ? Math.pow(this.landT / 0.26, 1.6) * this.landPower : 0;
    sy -= 0.24 * landK;
    sx += 0.17 * landK;
    sz += 0.17 * landK;
    const stretchK = this.stretchT > 0 ? this.stretchT / 0.22 : 0;
    sy += 0.13 * stretchK;
    sx -= 0.06 * stretchK;
    sz -= 0.06 * stretchK;
    if (!onGround) {
      sy += clamp(vy * 0.006, -0.035, 0.05);
      sx -= clamp(vy * 0.003, -0.025, 0.022);
      sz -= clamp(vy * 0.003, -0.025, 0.022);
    }
    // 欢呼节奏律动
    sy += Math.sin(time * 10.4 + this.seed) * 0.035 * cheer;
    this.squash.scale.set(sx, sy, sz);

    // ---- 腿 ----
    const swing = Math.sin(this.runPhase) * 0.95 * run;
    let legLz = swing;
    let legRz = -swing;
    let legLx = 0;
    let legRx = 0;
    if (air > 0.01) {
      const up = clamp(vy / 7, -1, 1);
      legLz = lerp(legLz, 0.5 - up * 0.25, air);
      legRz = lerp(legRz, -0.35 + up * 0.25, air);
      legLx = lerp(legLx, 0.18, air);
      legRx = lerp(legRx, -0.18, air);
    }
    if (cheer > 0.01) {
      const kick = Math.sin(time * 10.4 + this.seed) * 0.35;
      legLz = lerp(legLz, kick, cheer);
      legRz = lerp(legRz, -kick, cheer);
    }
    this.legL.rotation.set(legLx, 0, legLz);
    this.legR.rotation.set(legRx, 0, legRz);

    // ---- 手臂 ----
    let armLz = -swing * 0.85;
    let armRz = swing * 0.85;
    let armLx = 0.28 + Math.sin(time * 2.3 + this.seed) * 0.05;
    let armRx = -0.28 - Math.sin(time * 2.3 + this.seed + 0.6) * 0.05;
    if (air > 0.01) {
      const tLz = 2.1 + clamp(vy * 0.04, -0.25, 0.35);
      armLz = lerp(armLz, tLz, air);
      armRz = lerp(armRz, tLz, air);
      armLx = lerp(armLx, 0.62, air);
      armRx = lerp(armRx, -0.62, air);
    }
    if (cheer > 0.01) {
      const wave = Math.sin(time * 10.4 + this.seed) * 0.22;
      armLz = lerp(armLz, 2.5 + wave, cheer);
      armRz = lerp(armRz, 2.5 - wave, cheer);
      armLx = lerp(armLx, 0.55, cheer);
      armRx = lerp(armRx, -0.55, cheer);
    }
    // 施法 override（右手）
    let castType = null;
    if (this.cast) castType = this.cast.type;
    if (castType === 'borrow') {
      armRz = lerp(armRz, 2.05, castEnv);
      armRx = lerp(armRx, -0.15, castEnv);
    } else if (castType === 'apply') {
      armRz = lerp(armRz, 2.85, castEnv);
      armRx = lerp(armRx, -0.12, castEnv);
    } else if (castType === 'clear') {
      armRz = lerp(armRz, 1.6, castEnv);
      armLz = lerp(armLz, 1.6, castEnv);
    } else if (castType === 'fizzle') {
      armRz = lerp(armRz, 1.2, castEnv);
    }
    this.armL.rotation.set(armLx, 0, armLz);
    this.armR.rotation.set(armRx, 0, armRz);

    // 手部光晕
    const glowOn = castType && (castType === 'borrow' || castType === 'apply' || castType === 'fizzle' || castType === 'clear');
    this.handGlow.material.opacity = glowOn ? 0.85 * castEnv : Math.max(0, this.handGlow.material.opacity - dt * 5);
    this.handGlow.material.color.set(castType === 'fizzle' ? 0xff7a7a : S.glow);
    this.handGlow.scale.setScalar(0.5 + 0.25 * castEnv + 0.05 * Math.sin(time * 20));

    // ---- 头 ----
    let headZ = 0.10 * run + 0.04 * idle * (1 - run) - lean * 0.35 + 0.02 * cheer;
    let headY = Math.sin(time * 0.9 + this.seed) * 0.10 * (1 - run) + 0.02 * run;
    let headX = Math.sin(time * 1.4 + this.seed * 2) * 0.035 + 0.12 * air;
    if (castType === 'borrow') headY += 0.12 * castEnv;
    if (castType === 'fizzle') headZ -= 0.15 * castEnv;
    this.head.rotation.set(headX, headY, headZ);

    // 眨眼
    this.blinkWait -= dt;
    if (this.blinkWait <= 0) {
      this.blinkWait = 2.0 + Math.random() * 2.8;
      this.blinkT = 0.13;
    }
    let eyeY = 1;
    if (respawning) eyeY = 0.12;
    else if (this.blinkT > 0) {
      this.blinkT -= dt;
      eyeY = 0.14;
    }
    this.eyeL.scale.y = damp(this.eyeL.scale.y, eyeY, 38, dt);
    this.eyeR.scale.y = this.eyeL.scale.y;

    // ---- 耳朵 ----
    const eL = this.ears[0];
    const eR = this.ears[1];
    if (eL && eR) {
      const long = this.slot === 0;
      const wig = long ? 0.075 : 0.05;
      const exL = Math.sin(time * 2.2 + this.seed) * wig + Math.sin(time * 10.4) * 0.16 * cheer;
      const exR = Math.sin(time * 2.2 + this.seed + 0.7) * wig + Math.sin(time * 10.4 + 0.9) * 0.16 * cheer;
      eL.rotation.x = eL.userData.baseX - exL - 0.12 * air;
      eR.rotation.x = eR.userData.baseX + exR + 0.12 * air;
      const back = long ? 0.45 * air + 0.16 * run + 0.05 * cheer : 0.16 * air + 0.06 * run;
      eL.rotation.z = eL.userData.baseZ + back;
      eR.rotation.z = eR.userData.baseZ + back + Math.sin(time * 3.3 + this.seed) * 0.03;
    }

    // ---- 尾巴 ----
    const wag = Math.sin(time * 2.9 + this.seed) * 0.4 * (0.45 + 0.55 * (1 - run));
    this.tail.rotation.y = wag + Math.sin(this.runPhase) * 0.22 * run + Math.sin(time * 10.4 + this.seed) * 0.28 * cheer;
    this.tail.rotation.z = 0.08 + Math.sin(time * 2.1 + this.seed * 1.7) * 0.08 - 0.3 * air + 0.16 * cheer;

    // ---- 围巾 ----
    if (this.scarfTail) {
      const flutter = Math.sin(time * 3.2 + this.seed) * 0.2 * (0.5 + 0.5 * (1 - run));
      this.scarfTail.rotation.z = flutter - 0.55 * run - 0.55 * air - 0.25 * cheer + 0.05;
      this.scarfTail.rotation.y = Math.sin(time * 2.1 + this.seed) * 0.14;
      this.scarfTail.rotation.x = 0.12 + Math.sin(this.runPhase * 2) * 0.1 * run;
    }

    // ---- 星形笔 ----
    if (this.pen) {
      const spin = (2.2 + 16 * castEnv + 7 * cheer + 9 * run) * dt;
      this.pen.rotation.x += spin;
      this.penGlow.material.opacity = 0.5 + 0.35 * castEnv + 0.2 * cheer + 0.12 * Math.sin(time * 5 + 1);
      this.penGlow.scale.setScalar(0.58 + 0.3 * castEnv + 0.1 * Math.sin(time * 7));
    }

    // ---- 徽章 ----
    this.badge.position.y = 1.92 + Math.sin(time * 2.5 + this.seed) * 0.05;
    this.badge.rotation.y = time * 1.7 + this.seed;
    this.badge.rotation.z = Math.sin(time * 1.3 + this.seed) * 0.25;
    if (this.blob) {
      this.blob.visible = onGround && !respawning;
      const k = 1 + 0.12 * Math.sin(time * 2.3 + this.seed);
      this.blob.scale.setScalar(k);
    }
  }

  /** 当前朝向的“手/星笔尖”世界坐标（VFX 发射点） */
  getCastPoint(out) {
    const y = (this.root.position.y || 0) + 0.95;
    const x = (this.root.position.x || 0) + Math.cos(this.yaw) * 0.55;
    const z = (this.root.position.z || 0) + Math.sin(this.yaw) * 0.55;
    return out.set(x, y, z);
  }

  dispose() {
    this.root.traverse((o) => {
      if (o.isMesh && o.geometry && o.geometry !== shared().auraRingGeo && o.geometry !== shared().blobGeo && o.geometry !== GEO.star4) {
        o.geometry.dispose();
      }
      if (o.material && o.material !== shared().matte && o.material !== shared().eye) {
        if (o.material.map && o.material.map !== this._auraTex) { /* 共享纹理不在此释放 */ }
        o.material.dispose();
      }
    });
  }
}
