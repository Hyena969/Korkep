/* Körkép – körbeforgatható nézet, több összekapcsolt állóponttal. Önállóan is működik (megosztott HTML-fájlban). */
(function (root) {
'use strict';
const D2R = Math.PI/180, clamp = (x, a, b) => Math.max(a, Math.min(b, x)), wrap = a => ((a+180)%360+360)%360-180;

/* A telefon helyzete -> kamera-világ forgatás. Világ: x kelet, y észak, z fel; yaw: jobbra nő. */
function deviceMatrix(e, screenAngle) {
  const a = e.alpha*D2R, b = e.beta*D2R, g = e.gamma*D2R, cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
  const m = [cA*cG-sA*sB*sG, -cB*sA, cG*sA*sB+cA*sG, cG*sA+cA*sB*sG, cA*cB, sA*sG-cA*cG*sB, -cB*sG, sB, cB*cG];
  const t = -(screenAngle||0)*D2R, c = Math.cos(t), s = Math.sin(t);
  return [m[0]*c+m[1]*s, -m[0]*s+m[1]*c, m[2], m[3]*c+m[4]*s, -m[3]*s+m[4]*c, m[5], m[6]*c+m[7]*s, -m[6]*s+m[7]*c, m[8]];
}
function rotZ(R, deg) {                  // jobbra forgatás a függőleges tengely körül
  const t = -deg*D2R, c = Math.cos(t), s = Math.sin(t);
  return [c*R[0]-s*R[3], c*R[1]-s*R[4], c*R[2]-s*R[5], s*R[0]+c*R[3], s*R[1]+c*R[4], s*R[2]+c*R[5], R[6], R[7], R[8]];
}
function fromAngles(yaw, pitch) {
  const y = yaw*D2R, p = pitch*D2R, cy = Math.cos(y), sy = Math.sin(y), cp = Math.cos(p), sp = Math.sin(p);
  return [cy, -sy*sp, -sy*cp, -sy, -cy*sp, -cy*cp, 0, cp, -sp];
}
const yawOf = R => Math.atan2(-R[2], -R[5])/D2R, pitchOf = R => Math.asin(clamp(-R[8], -1, 1))/D2R;
const dirOf = (yaw, pitch) => { const y = yaw*D2R, p = pitch*D2R; return [Math.cos(p)*Math.sin(y), Math.cos(p)*Math.cos(y), Math.sin(p)]; };
const toCam = (R, d) => [R[0]*d[0]+R[3]*d[1]+R[6]*d[2], R[1]*d[0]+R[4]*d[1]+R[7]*d[2], R[2]*d[0]+R[5]*d[1]+R[8]*d[2]];

const VS = `#version 300 es
in vec2 p; out vec2 t; void main(){ t = p; gl_Position = vec4(p,0.,1.); }`;
const FS = `#version 300 es
precision highp float; in vec2 t; out vec4 o;
uniform sampler2D A, B; uniform mat3 R; uniform vec2 sc; uniform float d, yb, mx; uniform vec2 lod;
const float PI = 3.14159265358979;
vec3 look(sampler2D s, vec3 w, float off, float l){
  float a = atan(w.x, w.y) + off; return textureLod(s, vec2(fract(a/(2.*PI)+.5), .5-asin(clamp(w.z,-1.,1.))/PI), l).rgb; }
void main(){
  vec2 q = t*sc; float K = dot(q,q)/((d+1.)*(d+1.)), D = K*K*d*d-(K+1.)*(K*d*d-1.);
  if (D < 0.) { o = vec4(0.,0.,0.,1.); return; }
  float c = (-K*d+sqrt(D))/(K+1.), S = (d+c)/(d+1.);
  vec3 w = normalize(R*vec3(q*S, -c));
  vec3 a = look(A, w, 0., lod.x); if (mx > 0.) a = mix(a, look(B, w, yb, lod.y), mx);
  o = vec4(a, 1.); }`;

class PanoViewer {
  constructor(box, opt) {
    this.box = box; this.opt = opt||{}; this.points = []; this.yaw = 0; this.pitch = 0; this.fov = 75; this.vy = this.vp = 0; this.off = 0;
    this.gyro = false; this.spin = false; this.mix = 0; this.dead = false;
    box.classList.add('pv');
    this.cv = document.createElement('canvas'); this.layer = document.createElement('div'); this.layer.className = 'pv-links';
    box.append(this.cv, this.layer);
    const gl = this.gl = this.cv.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) throw new Error('A böngésző nem támogatja a 3D megjelenítést (WebGL2).');
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
    const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p); gl.useProgram(p);
    this.u = {}; for (const n of ['A', 'B', 'R', 'sc', 'd', 'yb', 'mx', 'lod']) this.u[n] = gl.getUniformLocation(p, n);
    gl.uniform1i(this.u.A, 0); gl.uniform1i(this.u.B, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.maxW = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), (navigator.deviceMemory||8) <= 4 ? 4096 : 8192);
    this.input(); this.onori = e => { if (e.alpha == null) return; this.Rd = deviceMatrix(e, (screen.orientation||{}).angle||0); };
    this.frame = this.frame.bind(this); this.raf = requestAnimationFrame(this.frame);
  }
  input() {
    const ps = new Map(); let last = 0, pinch = 0, moved = 0, tapT = 0; const c = this.cv; c.style.touchAction = 'none';
    c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); ps.set(e.pointerId, [e.clientX, e.clientY]); this.vy = this.vp = 0; this.spin = false; moved = 0; last = e.timeStamp; this.anim = null;
      if (ps.size === 2) { const [a, b] = [...ps.values()]; pinch = Math.hypot(a[0]-b[0], a[1]-b[1]); } });
    c.addEventListener('pointermove', e => {
      const q = ps.get(e.pointerId); if (!q) return; const dx = e.clientX-q[0], dy = e.clientY-q[1]; ps.set(e.pointerId, [e.clientX, e.clientY]);
      if (ps.size === 2) { const [a, b] = [...ps.values()], n = Math.hypot(a[0]-b[0], a[1]-b[1]); if (pinch > 0) this.fov = clamp(this.fov*pinch/n, 25, 300); pinch = n; return; }
      const k = Math.min(this.fov, 120)/this.cv.clientHeight, dt = Math.max(1, e.timeStamp-last); last = e.timeStamp; moved += Math.abs(dx)+Math.abs(dy);
      if (this.gyro) { this.off -= dx*k; return; }
      const ky = k/Math.max(.35, Math.cos(this.pitch*D2R)); this.yaw -= dx*ky; this.pitch = clamp(this.pitch+dy*k, -90, 90);
      this.vy = -dx*ky/dt*.7+this.vy*.3; this.vp = dy*k/dt*.7+this.vp*.3; });
    const up = e => { ps.delete(e.pointerId); pinch = 0; if (e.timeStamp-last > 60) this.vy = this.vp = 0;
      if (moved < 8 && e.type === 'pointerup') { if (e.timeStamp-tapT < 320) { this.go({ fov: this.fov > 55 ? 38 : 75 }); tapT = 0; } else tapT = e.timeStamp; } };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => { e.preventDefault(); this.anim = null; this.fov = clamp(this.fov*Math.exp(e.deltaY*.0012), 25, 300); }, { passive: false });
    this.onkey = e => { if (/INPUT|TEXTAREA|SELECT/.test((e.target||{}).tagName||'') || !this.box.isConnected || this.box.hidden) return; const k = e.key, s = this.fov*.06; this.spin = this.spin && !/^Arrow/.test(k);
      if (k === 'ArrowLeft') this.yaw -= s; else if (k === 'ArrowRight') this.yaw += s; else if (k === 'ArrowUp') this.pitch = clamp(this.pitch+s, -90, 90); else if (k === 'ArrowDown') this.pitch = clamp(this.pitch-s, -90, 90); else if (k === '+') this.fov = clamp(this.fov*.9, 25, 300); else if (k === '-') this.fov = clamp(this.fov*1.1, 25, 300); };
    addEventListener('keydown', this.onkey);
  }
  async texture(src) {
    const blob = src instanceof Blob ? src : await (await fetch(src)).blob();
    let b = await createImageBitmap(blob); if (b.width > this.maxW) { const s = await createImageBitmap(b, { resizeWidth: this.maxW, resizeHeight: this.maxW/2, resizeQuality: 'high' }); b.close(); b = s; }
    const gl = this.gl, t = gl.createTexture(); gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const r = { t, w: b.width }; b.close(); return r;
  }
  async open(points, id) {
    this.points = points; const p = points.find(x => x.id === id)||points[0]; this.cur = null; this.drawLinks();
    const tx = await this.texture(p.pano); if (this.dead) return; if (this.tA) this.gl.deleteTexture(this.tA.t);
    this.tA = tx; this.cur = p; this.yaw = p.yaw0||0; this.pitch = -4; this.fov = 80; this.drawLinks(); if (this.opt.onpoint) this.opt.onpoint(p);
  }
  async travel(link) {                   // átlépés a következő állópontra: ráközelít, közben átúszik
    if (this.busy) return; const to = this.points.find(p => p.id === link.to); if (!to) return; this.busy = true; this.spin = false;
    try {
      const back = (to.links||[]).find(l => l.to === this.cur.id), turn = back ? wrap(back.yaw+180-link.yaw) : 0;
      const tx = await this.texture(to.pano); if (this.dead) return; this.tB = tx; this.yb = turn*D2R;
      if (!this.gyro) this.go({ yaw: this.yaw+wrap(link.yaw-this.yaw)*.85, pitch: this.pitch*.4, fov: 50 }, 650);
      this.layer.replaceChildren(); const t0 = performance.now();
      await new Promise(r => { const f = () => { const k = clamp((performance.now()-t0-150)/600, 0, 1); this.mix = k*k*(3-2*k); if (k < 1 && !this.dead) requestAnimationFrame(f); else r(); }; f(); });
      if (this.dead) return; this.gl.deleteTexture(this.tA.t); this.tA = this.tB; this.tB = null; this.mix = 0; this.cur = to; this.anim = null;
      if (this.gyro) this.off += turn; else this.yaw += turn; this.go({ fov: 80 }, 500); this.drawLinks(); if (this.opt.onpoint) this.opt.onpoint(to);
    } finally { this.busy = false; }
  }
  async jump(id) { const p = this.points.find(x => x.id === id); if (!p || this.busy || this.cur === p) return; const l = (this.cur.links||[]).find(x => x.to === id); if (l) return this.travel(l); return this.open(this.points, id); }
  drawLinks() {
    this.layer.replaceChildren(); if (!this.cur) return;
    this.marks = (this.cur.links||[]).map(l => { const to = this.points.find(p => p.id === l.to); if (!to) return null;
      const b = document.createElement('button'); b.className = 'pv-go'; b.type = 'button'; b.innerHTML = '<svg viewBox="0 0 64 40" aria-hidden="true"><path d="M4 34 32 8l28 26-8 4-20-17-20 17z"/></svg>';
      const s = document.createElement('span'); s.textContent = to.name; b.append(s); b.setAttribute('aria-label', 'Átlépés ide: '+to.name); b.onclick = () => { if (b.classList.contains('edge') && !this.gyro) return this.go({ yaw: this.yaw+wrap(l.yaw-this.yaw), pitch: -8 }, 600); if (this.opt.editing && this.opt.editing()) this.opt.onlink(l); else this.travel(l); }; this.layer.append(b); return { b, l }; }).filter(Boolean);
  }
  go(to, ms) { const from = { yaw: this.yaw, pitch: this.pitch, fov: this.fov }; this.anim = { from, to, t0: performance.now(), ms: ms||420 }; this.vy = this.vp = 0; }
  planet() { this.setGyro(false); if (this.fov > 150) this.go({ pitch: -4, fov: 80 }, 900); else { this.spin = true; const k = Math.max(1, this.box.clientHeight/this.box.clientWidth); this.go({ pitch: -90, fov: Math.min(300, 4*Math.atan(Math.tan(56*D2R)*k)/D2R) }, 1100); } }
  async setGyro(on) {
    if (on && !this.gyro) {
      const O = root.DeviceOrientationEvent; if (O && O.requestPermission) { try { if (await O.requestPermission() === 'denied') return false; } catch (e) { /* lejjebb kiderül, jön-e adat */ } }
      this.Rd = null; addEventListener('deviceorientation', this.onori); const t = Date.now(); while (!this.Rd && Date.now()-t < 1500) await new Promise(r => setTimeout(r, 50));
      if (!this.Rd) { removeEventListener('deviceorientation', this.onori); return false; }
      this.off = wrap(this.yaw-yawOf(this.Rd)); this.gyro = true; this.anim = null; this.spin = false; if (this.fov > 110) this.fov = 80;
    } else if (!on && this.gyro) { removeEventListener('deviceorientation', this.onori); const R = rotZ(this.Rd, this.off); this.yaw = yawOf(R); this.pitch = pitchOf(R); this.gyro = false; }
    return this.gyro;
  }
  matrix() { return this.gyro && this.Rd ? rotZ(this.Rd, this.off) : fromAngles(this.yaw, this.pitch); }
  heading() { return yawOf(this.matrix()); }
  frame(t) {
    if (this.dead) return; this.raf = requestAnimationFrame(this.frame); const dt = Math.min(50, t-(this.pt||t)); this.pt = t;
    if (this.anim) { const a = this.anim, k = clamp((performance.now()-a.t0)/a.ms, 0, 1), s = k*k*(3-2*k); for (const n in a.to) this[n] = a.from[n]+(a.to[n]-a.from[n])*s; if (k >= 1) this.anim = null; }
    else if (!this.gyro) { this.yaw += this.vy*dt; this.pitch = clamp(this.pitch+this.vp*dt, -90, 90); const f = Math.exp(-dt/260); this.vy *= f; this.vp *= f; }
    if (this.spin) this.yaw += dt*.005;
    this.render();
  }
  render() {
    const c = this.cv, W = this.box.clientWidth, H = this.box.clientHeight, dpr = Math.min(2, root.devicePixelRatio||1), gl = this.gl; if (!W || !this.tA) return;
    if (c.width !== Math.round(W*dpr) || c.height !== Math.round(H*dpr)) { c.width = Math.round(W*dpr); c.height = Math.round(H*dpr); }
    const d = clamp((this.fov-85)/60, 0, 1), h = this.fov/2*D2R, ry = (d+1)*Math.sin(h)/(d+Math.cos(h)), rx = ry*W/H, R = this.matrix(), lod = w => Math.max(0, Math.log2(w/(2*Math.PI)*2*ry/c.height)-.2);
    gl.viewport(0, 0, c.width, c.height); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tA.t); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, (this.tB||this.tA).t);
    gl.uniformMatrix3fv(this.u.R, true, R); gl.uniform2f(this.u.sc, rx, ry); gl.uniform1f(this.u.d, d); gl.uniform1f(this.u.yb, this.yb||0); gl.uniform1f(this.u.mx, this.mix); gl.uniform2f(this.u.lod, lod(this.tA.w), lod((this.tB||this.tA).w));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._p = { R, rx, ry, d, W, H }; if (this.opt.onframe) this.opt.onframe(this);
    let nl = 0, nr = 0;
    for (const m of this.marks||[]) {    // a nyilak a padlón „fekszenek” az irányukban; ami nem látszik, a kép szélén jelzi, merre kell fordulni
      const p = toCam(R, dirOf(m.l.yaw, -20)), th = -p[2], s = (d+1)/(d+th), b = m.b; b.hidden = this.busy||this.fov > 150||!!this.opt.onframe; if (b.hidden) continue;
      const x = W/2+p[0]*s/rx*W/2, y = H/2-p[1]*s/ry*H/2, on = d+th > .15 && x > 20 && x < W-20 && y > 50 && y < H-30; b.classList.toggle('edge', !on);
      if (on) { b.style.transform = `translate(-50%,-50%) translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${clamp(75/this.fov, .6, 1.25).toFixed(3)})`; continue; }
      const left = p[0] < 0; b.classList.toggle('left', left); b.style.transform = `translate(${left ? 0 : W}px,${(H*.42+(left ? nl++ : nr++)*58).toFixed(0)}px) translate(${left ? 8 : -8}px,-50%)${left ? '' : ' translateX(-100%)'}`;
    }
  }
  screen(w) { const s = this._p; if (!s) return null; const p = toCam(s.R, w), th = -p[2], k = (s.d+1)/(s.d+th); return s.d+th > .12 ? [s.W/2+p[0]*k/s.rx*s.W/2, s.H/2-p[1]*k/s.ry*s.H/2] : null; }   // világirány -> képernyőpont
  destroy() { this.dead = true; cancelAnimationFrame(this.raf); removeEventListener('keydown', this.onkey); removeEventListener('deviceorientation', this.onori); const x = this.gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); this.box.replaceChildren(); }
}
PanoViewer.css = `.pv{position:relative;overflow:hidden;background:#0c1512}.pv canvas{position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab}.pv canvas:active{cursor:grabbing}
.pv-links{position:absolute;inset:0;pointer-events:none;overflow:hidden}.pv-go{position:absolute;left:0;top:0;pointer-events:auto;border:0;background:none;padding:8px;min-width:88px;display:grid;justify-items:center;gap:2px;cursor:pointer;font:600 15px/1.2 system-ui,sans-serif;color:#fff}
.pv-go[hidden]{display:none}.pv-go svg{width:74px;height:46px;transform:perspective(160px) rotateX(38deg);filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))}.pv-go path{fill:#ff5a1c;stroke:#fff;stroke-width:2.5;stroke-linejoin:round}
.pv-go span{background:rgba(10,20,16,.78);padding:4px 10px;border-radius:6px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pv-go.edge{grid-auto-flow:column;align-items:center;min-width:0;padding:0 12px;min-height:48px;background:rgba(10,20,16,.78);border-radius:12px}.pv-go.edge svg{width:26px;height:20px;transform:rotate(90deg);filter:none;order:2}.pv-go.edge.left svg{transform:rotate(-90deg);order:0}.pv-go.edge span{background:none;padding:0;max-width:120px;order:1}.pv-go:focus-visible{outline:3px solid #fff;border-radius:8px}`;
root.PanoViewer = PanoViewer; root.PanoMath = { deviceMatrix, rotZ, fromAngles, yawOf, pitchOf, dirOf, toCam, wrap, clamp, D2R };
})(window);
