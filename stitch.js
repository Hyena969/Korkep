/* Körkép – képösszefűző motor.
   Háttérszálon (Web Worker) fut, külső könyvtár nélkül.
   Lépések: 1) jellegzetes pontok keresése  2) párosítás a mozgásérzékelő jóslata alapján
            3) közös kiegyenlítés (irányok + látószög)  4) helyi igazítás a közeli tárgyakhoz
            5) fényerő-kiegyenlítés  6) kétsávos összeolvasztás a videókártyán (WebGL2)            */
(function (root) {
'use strict';

/* ---------- mátrixok: 3x3, sorfolytonos; kamera -> világ ---------- */
const mul = (a, b) => [
  a[0]*b[0]+a[1]*b[3]+a[2]*b[6], a[0]*b[1]+a[1]*b[4]+a[2]*b[7], a[0]*b[2]+a[1]*b[5]+a[2]*b[8],
  a[3]*b[0]+a[4]*b[3]+a[5]*b[6], a[3]*b[1]+a[4]*b[4]+a[5]*b[7], a[3]*b[2]+a[4]*b[5]+a[5]*b[8],
  a[6]*b[0]+a[7]*b[3]+a[8]*b[6], a[6]*b[1]+a[7]*b[4]+a[8]*b[7], a[6]*b[2]+a[7]*b[5]+a[8]*b[8]];
const T = a => [a[0],a[3],a[6], a[1],a[4],a[7], a[2],a[5],a[8]];
function expR(x, y, z) {
  const t = Math.hypot(x, y, z);
  if (t < 1e-9) return [1,-z,y, z,1,-x, -y,x,1];
  const s = Math.sin(t)/t, c = (1-Math.cos(t))/(t*t);
  return [1-c*(y*y+z*z), c*x*y-s*z, c*x*z+s*y,
          c*x*y+s*z, 1-c*(x*x+z*z), c*y*z-s*x,
          c*x*z-s*y, c*y*z+s*x, 1-c*(x*x+y*y)];
}
function logR(R) {
  const c = Math.max(-1, Math.min(1, (R[0]+R[4]+R[8]-1)/2)), t = Math.acos(c);
  const k = t < 1e-6 ? .5 : t/(2*Math.sin(t));
  return [k*(R[7]-R[5]), k*(R[2]-R[6]), k*(R[3]-R[1])];
}
function solve(A, b, n) {               // Cholesky, helyben
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i*n+j];
      for (let k = 0; k < j; k++) s -= A[i*n+k]*A[j*n+k];
      if (i === j) { if (s <= 1e-12) return null; A[i*n+i] = Math.sqrt(s); }
      else A[i*n+j] = s/A[j*n+j];
    }
  }
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= A[i*n+k]*x[k]; x[i] = s/A[i*n+i]; }
  for (let i = n-1; i >= 0; i--) { let s = x[i]; for (let k = i+1; k < n; k++) s -= A[k*n+i]*x[k]; x[i] = s/A[i*n+i]; }
  return x;
}
const median = a => { if (!a.length) return 0; const s = Float64Array.from(a).sort(); return s[s.length>>1]; };

/* ---------- képek előkészítése ---------- */
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
function half(L) {
  const w = L.w>>1, h = L.h>>1, d = new Float32Array(w*h), s = L.d, W = L.w;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = 2*y*W+2*x; d[y*w+x] = (s[p]+s[p+1]+s[p+W]+s[p+W+1])*.25;
  }
  return { w, h, d };
}
/* a lencse tengelye nem pont a kép közepén megy át. A Galaxy A54 széles lencséjénél két valódi sorozatból mérve 0,23%-kal balra és 0,42%-kal lejjebb van;
   enélkül minden magassági szög fél fokkal, a távolságok 3%-kal csúsznának */
const axis = (fRel, asp) => fRel > .49 && fRel < .57 && Math.abs(asp-4/3) < .02 ? [-.0023, .0042] : [0, 0];
async function prepare(shot, idx, fRel) {
  const bmp = shot.bitmap || await createImageBitmap(shot.blob);
  const FW = bmp.width, FH = bmp.height, sc = 640/Math.max(FW, FH);
  const w = Math.round(FW*sc/8)*8, h = Math.round(FH*sc/8)*8;
  const cv = makeCanvas(w, h), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.imageSmoothingQuality = 'high'; const pp = axis(fRel||0, FH/FW); cx.drawImage(bmp, 0, 0, w, h); if (pp[0] || pp[1]) cx.drawImage(bmp, -pp[0]*w, -pp[1]*h, w, h);
  const px = cx.getImageData(0, 0, w, h).data, g = new Float32Array(w*h);
  for (let i = 0; i < g.length; i++) g[i] = .299*px[4*i]+.587*px[4*i+1]+.114*px[4*i+2];
  const L0 = { w, h, d: g }, L1 = half(L0), L2 = half(L1);
  // kis színes változat a fényerő-kiegyenlítéshez és az alsó sávhoz
  const sw = Math.max(24, Math.round(w/8)), sh = Math.max(24, Math.round(h/8));
  const sc2 = makeCanvas(sw, sh), sx = sc2.getContext('2d', { willReadFrequently: true });
  sx.imageSmoothingQuality = 'high'; sx.drawImage(cv, 0, 0, sw, sh);
  const small = sx.getImageData(0, 0, sw, sh);
  if (!shot.bitmap) bmp.close();
  return { idx, FW, FH, w, h, pp, L: [L0, L1, L2], small, Rs: shot.R.slice(), R: shot.R.slice(), brk: !!shot.brk };
}
function corners(im, max) {              // Shi–Tomasi sarokpontok, cellánként a legjobb
  const { w, h, d } = im.L[0], n = w*h;
  const xx = new Float32Array(n), yy = new Float32Array(n), xy = new Float32Array(n);
  for (let y = 1; y < h-1; y++) for (let x = 1; x < w-1; x++) {
    const p = y*w+x, gx = d[p+1]-d[p-1], gy = d[p+w]-d[p-w];
    xx[p] = gx*gx; yy[p] = gy*gy; xy[p] = gx*gy;
  }
  const r = 2, blur = a => {
    const t = new Float32Array(n);
    for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) { s += a[y*w+x]; if (x > 2*r) s -= a[y*w+x-2*r-1]; if (x >= 2*r) t[y*w+x-r] = s; } }
    for (let x = 0; x < w; x++) { let s = 0; for (let y = 0; y < h; y++) { s += t[y*w+x]; if (y > 2*r) s -= t[(y-2*r-1)*w+x]; if (y >= 2*r) a[(y-r)*w+x] = s; } }
  };
  blur(xx); blur(yy); blur(xy);
  const cell = 16, best = [], B = 12;
  for (let cy = B; cy < h-B; cy += cell) for (let cx = B; cx < w-B; cx += cell) {
    let bv = 0, bp = -1;
    for (let y = cy; y < Math.min(h-B, cy+cell); y++) for (let x = cx; x < Math.min(w-B, cx+cell); x++) {
      const p = y*w+x, a = xx[p], b = yy[p], c = xy[p];
      const e = (a+b-Math.sqrt((a-b)*(a-b)+4*c*c))*.5;
      if (e > bv) { bv = e; bp = p; }
    }
    if (bv > 700) best.push([bv, bp%w, (bp/w)|0]);
  }
  best.sort((a, b) => b[0]-a[0]);
  return best.slice(0, max).map(b => [b[1], b[2]]);
}

/* ---------- vetítés az L0 méretben ---------- */
function project(M, f, im, x, y, out) {  // x,y: pixelközép a forrásban; M: forrás->cél forgatás
  const cx = (im.w-1)/2, cy = (im.h-1)/2, a = (x-cx)/f, b = -(y-cy)/f;
  const X = M[0]*a+M[1]*b-M[2], Y = M[3]*a+M[4]*b-M[5], Z = M[6]*a+M[7]*b-M[8];
  if (Z > -.12) return false;
  out[0] = cx+f*X/-Z; out[1] = cy-f*Y/-Z; return true;
}
function bil(L, x, y) {
  const x0 = x|0, y0 = y|0, p = y0*L.w+x0, fx = x-x0, fy = y-y0, d = L.d;
  return (d[p]*(1-fx)+d[p+1]*fx)*(1-fy)+(d[p+L.w]*(1-fx)+d[p+L.w+1]*fx)*fy;
}
function overlap(a, b, f) {
  const M = mul(T(b.R), a.R), o = [0, 0]; let n = 0, k = 0;
  for (let j = 0; j < 12; j++) for (let i = 0; i < 9; i++) {
    k++; if (project(M, f, a, (i+.5)/9*a.w, (j+.5)/12*a.h, o) && o[0] > 4 && o[1] > 4 && o[0] < b.w-5 && o[1] < b.h-5) n++;
  }
  return n/k;
}

/* ---------- párosítás: elforgatott minta keresése a jósolt hely körül ---------- */
const LV = [[5, 2], [5, 2], [4, 0]];     // szintenként: fél mintaméret, finomító sugár
function matchPair(a, b, f, S) {
  const M = mul(T(b.R), a.R), o = [0, 0], o1 = [0, 0], o2 = [0, 0], res = [];
  const tpl = new Float32Array(121);
  for (const [px, py] of a.pts) {
    if (!project(M, f, a, px, py, o)) continue;
    if (o[0] < 2 || o[1] < 2 || o[0] > b.w-3 || o[1] > b.h-3) continue;
    if (!project(M, f, a, px+4, py, o1) || !project(M, f, a, px, py+4, o2)) continue;
    const j0 = (o1[0]-o[0])/4, j2 = (o1[1]-o[1])/4, j1 = (o2[0]-o[0])/4, j3 = (o2[1]-o[1])/4;
    const det = j0*j3-j1*j2; if (det < .35 || det > 2.8) continue;
    const i0 = j3/det, i1 = -j1/det, i2 = -j2/det, i3 = j0/det;
    let qx = o[0], qy = o[1], ok = true, score = 0;
    for (let l = 2; l >= 0 && ok; l--) {
      const LA = a.L[l], LB = b.L[l], k = 1<<l, hs = LV[l][0], off = (k-1)/(2*k);
      const ax = px/k-off, ay = py/k-off; let n = 0, m = 0;
      for (let v = -hs; v <= hs && ok; v++) for (let u = -hs; u <= hs; u++) {
        const sx = ax+i0*u+i1*v, sy = ay+i2*u+i3*v;
        if (sx < 0 || sy < 0 || sx >= LA.w-1 || sy >= LA.h-1) { ok = false; break; }
        const t = bil(LA, sx, sy); tpl[n++] = t; m += t;
      }
      if (!ok) break;
      m /= n; let e = 0; for (let i = 0; i < n; i++) { tpl[i] -= m; e += tpl[i]*tpl[i]; }
      if (e < n*6) { ok = false; break; }
      const r = l === 2 ? S : LV[l][1], bx = Math.round(qx/k-off), by = Math.round(qy/k-off);
      const W = 2*r+1, sc = new Float32Array(W*W).fill(-1); let bv = -1, bi = 0, bj = 0;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const x0 = bx+dx-hs, y0 = by+dy-hs; if (x0 < 0 || y0 < 0 || x0+2*hs >= LB.w || y0+2*hs >= LB.h) continue;
        let s = 0, ss = 0, st = 0, q = 0;
        for (let v = 0; v <= 2*hs; v++) { let p = (y0+v)*LB.w+x0; for (let u = 0; u <= 2*hs; u++, p++, q++) { const g = LB.d[p]; s += g; ss += g*g; st += g*tpl[q]; } }
        const va = ss-s*s/n; if (va < n*3) continue;
        const c = st/Math.sqrt(va*e); sc[(dy+r)*W+dx+r] = c; if (c > bv) { bv = c; bi = dx; bj = dy; }
      }
      if (bv < (l === 2 ? .55 : .7)) { ok = false; break; }
      if (l === 2) {                     // egyértelmű-e? (ismétlődő minták kiszűrése)
        let sec = -1; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.abs(dx-bi) > 2 || Math.abs(dy-bj) > 2) sec = Math.max(sec, sc[(dy+r)*W+dx+r]);
        if (sec > bv*.93) { ok = false; break; }
      }
      let fx = 0, fy = 0;
      if (Math.abs(bi) < r && Math.abs(bj) < r) {
        const c = (bj+r)*W+bi+r, dx2 = sc[c-1]-2*bv+sc[c+1], dy2 = sc[c-W]-2*bv+sc[c+W];
        if (dx2 < -1e-6) fx = Math.max(-.5, Math.min(.5, .5*(sc[c-1]-sc[c+1])/dx2));
        if (dy2 < -1e-6) fy = Math.max(-.5, Math.min(.5, .5*(sc[c-W]-sc[c+W])/dy2));
      } else if (l < 2) { ok = false; break; }
      qx = (bx+bi+fx+off)*k; qy = (by+bj+fy+off)*k; score = bv;
    }
    if (ok) res.push({ ax: px, ay: py, bx: qx, by: qy, s: score });
  }
  return res;
}

/* a pár saját kis korrekciója: e = J·w (w = elfordulás), RANSAC-kal */
function ransac(a, b, f, ms, tol) {
  const M = mul(T(b.R), a.R), n = ms.length, J = new Float64Array(n*6), e = new Float64Array(n*2), o = [0, 0];
  const cx = (b.w-1)/2, cy = (b.h-1)/2;
  ms.forEach((m, i) => {
    project(M, f, a, m.ax, m.ay, o);
    const x = (o[0]-cx)/f, y = -(o[1]-cy)/f;      // irány a célképben: (x, y, -1)
    // dX = w × X ; x' = X/-Z
    J[i*6+0] = f*(x*y); J[i*6+1] = -f*(1+x*x); J[i*6+2] = -f*y;
    J[i*6+3] = -f*(1+y*y); J[i*6+4] = f*x*y; J[i*6+5] = -f*x;
    e[2*i] = m.bx-o[0]; e[2*i+1] = m.by-o[1];
  });
  const fit = idx => {
    const A = new Float64Array(9), g = new Float64Array(3);
    for (const i of idx) for (let r = 0; r < 2; r++) { const q = i*6+r*3; for (let u = 0; u < 3; u++) { g[u] += J[q+u]*e[2*i+r]; for (let v = 0; v < 3; v++) A[u*3+v] += J[q+u]*J[q+v]; } }
    for (let u = 0; u < 3; u++) A[u*4] += 1; return solve(A, g, 3);
  };
  const inl = w => { const r = []; for (let i = 0; i < n; i++) { const q = i*6, dx = J[q]*w[0]+J[q+1]*w[1]+J[q+2]*w[2]-e[2*i], dy = J[q+3]*w[0]+J[q+4]*w[1]+J[q+5]*w[2]-e[2*i+1]; if (dx*dx+dy*dy < tol*tol) r.push(i); } return r; };
  let best = []; if (n < 6) return best; let seed = 12345;
  const rnd = () => (seed = (seed*1103515245+12345)&0x7fffffff)%n;
  for (let t = 0; t < 250; t++) { const i = rnd(), j = rnd(); if (i === j) continue; const w = fit([i, j]); if (!w || Math.hypot(w[0], w[1], w[2]) > .14) continue; const s = inl(w); if (s.length > best.length) best = s; }
  for (let t = 0; t < 3 && best.length > 5; t++) { const w = fit(best); if (w) best = inl(w); }
  return best.map(i => ms[i]);
}

/* ---------- látószög becslése: melyik gyújtótávnál simul egymásra két kép ---------- */
function scanFocal(ims, pairs, f0, lo, hi) {
  const cand = []; for (let k = lo; k <= hi; k *= 1.025) cand.push(k);
  const tot = new Float64Array(cand.length); let used = 0;
  for (const [i, j] of pairs) {
    const a = ims[i], b = ims[j], A = a.L[2], B = b.L[2], o = [0, 0], M = mul(T(b.R), a.R), sc = [];
    for (const k of cand) {
      const f = f0*k, P = [];
      for (let y = 2; y < A.h-2; y += 2) for (let x = 2; x < A.w-2; x += 2)
        if (project(M, f, a, x*4+1.5, y*4+1.5, o)) { const u = (o[0]-1.5)/4, v = (o[1]-1.5)/4; if (u > 3 && v > 3 && u < B.w-5 && v < B.h-5) P.push(A.d[y*A.w+x], u, v); }
      let bst = -1; const n = P.length/3;
      if (n > 120) for (let dy = -3; dy <= 3; dy++) for (let dx = -2; dx <= 2; dx++) {
        let s = 0, t = 0, ss = 0, tt = 0, st = 0;
        for (let q = 0; q < P.length; q += 3) { const g = P[q], h = bil(B, P[q+1]+dx, P[q+2]+dy); s += g; t += h; ss += g*g; tt += h*h; st += g*h; }
        const va = ss-s*s/n, vb = tt-t*t/n; if (va < n*8 || vb < n*8) continue;
        bst = Math.max(bst, (st-s*t/n)/Math.sqrt(va*vb));
      }
      sc.push(bst);
    }
    const mx = Math.max(...sc); if (mx < .5) continue;
    used++; sc.forEach((s, q) => tot[q] += Math.max(0, s));
  }
  if (!used) return null;
  let bi = 0; tot.forEach((v, q) => { if (v > tot[bi]) bi = q; });
  return { f: f0*cand[bi], score: tot[bi]/used, used, edge: bi === 0 || bi === cand.length-1 };
}

/* ---------- egész képes illesztés: ha kevés a mintás pont (sima fal, mennyezet), a nagy színhatárok is elárulják a helyes irányt ---------- */
function bands(im) {                      // 160-as méret: a lassú fényváltozás kivonva, az élek megtartva
  if (im.hp) return im.hp; const { w, h, d } = im.L[2], n = w*h, box = (a, r) => { const t = new Float32Array(n), o = new Float32Array(n);
    for (let y = 0; y < h; y++) { let s = 0, c = 0; for (let x = -r; x < w; x++) { if (x+r < w) { s += a[y*w+x+r]; c++; } if (x-r-1 >= 0) { s -= a[y*w+x-r-1]; c--; } if (x >= 0) t[y*w+x] = s/c; } }
    for (let x = 0; x < w; x++) { let s = 0, c = 0; for (let y = -r; y < h; y++) { if (y+r < h) { s += t[(y+r)*w+x]; c++; } if (y-r-1 >= 0) { s -= t[(y-r-1)*w+x]; c--; } if (y >= 0) o[y*w+x] = s/c; } } return o; };
  const b = box(d, 9), q = new Float32Array(n); for (let i = 0; i < n; i++) { const v = d[i]-b[i]; q[i] = v/(12+Math.abs(v)); }
  return im.hp = { w, h, f: { w, h, d: box(q, 1) }, c: { w, h, d: box(q, 3) } };
}
function dense(im, ring, f) {
  const A = bands(im), k = 4, off = (k-1)/(2*k), w = im.w, h = im.h, S = [];
  for (let y = 2; y < A.h-2; y += 2) for (let x = 2; x < A.w-2; x += 2) {
    const a = ((x+off)*k-(w-1)/2)/f, b = -((y+off)*k-(h-1)/2)/f, R = im.R, n = Math.hypot(a, b, 1), d = [(R[0]*a+R[1]*b-R[2])/n, (R[3]*a+R[4]*b-R[5])/n, (R[6]*a+R[7]*b-R[8])/n];
    let g = null, best = .62; for (const r of ring) { const z = -(r.R[2]*d[0]+r.R[5]*d[1]+r.R[8]*d[2]); if (z > best) { best = z; g = r; } } if (!g) continue;
    S.push({ d, g, u: A.f.d[y*A.w+x], v: A.c.d[y*A.w+x], x: (x+off)*k, y: (y+off)*k });
  }
  if (S.length < 250) return null;
  const az = Math.atan2(-im.R[2], -im.R[5]), cs = Math.max(.3, Math.hypot(im.R[2], im.R[5])), X = [Math.cos(az), -Math.sin(az), 0], Y = [-im.R[2], -im.R[5], -im.R[8]], rot = (a, t) => { const r = t*Math.PI/180; return expR(a[0]*r, a[1]*r, a[2]*r); };
  const turn = q => mul(rot([0, 0, 1], q[0]), mul(rot(X, q[1]), rot(Y, q[2])));   // elfordulás, dőlés, csavarodás
  const at = (M, s, o) => { const d = s.d, p = M[0]*d[0]+M[1]*d[1]+M[2]*d[2], q = M[3]*d[0]+M[4]*d[1]+M[5]*d[2], r = M[6]*d[0]+M[7]*d[1]+M[8]*d[2], R = s.g.R, z = -(R[2]*p+R[5]*q+R[8]*r); if (z < .3) return false; o[0] = (w-1)/2+f*(R[0]*p+R[3]*q+R[6]*r)/z; o[1] = (h-1)/2-f*(R[1]*p+R[4]*q+R[7]*r)/z; return o[0] > 6 && o[1] > 6 && o[0] < w-7 && o[1] < h-7; };
  const o = [0, 0], score = (q, key, lv, step) => { const M = turn(q); let a = 0, b = 0, c = 0, n = 0; for (let i = 0; i < S.length; i += step) { const s = S[i]; if (!at(M, s, o)) continue; const t = bil(bands(s.g)[lv], o[0]/k-off, o[1]/k-off), u = s[key]; a += u*t; b += u*u; c += t*t; n++; }
    return n*step < S.length*.5 || !b || !c ? -1 : a/Math.sqrt(b*c)-.012*((q[0]*cs/3)**2+(q[1]/2)**2+(q[2]/1.5)**2); };
  let q = [0, 0, 0], v = -1; for (let a = -7/cs; a <= 7/cs; a += 1/cs) for (let b = -4; b <= 4; b++) for (let c = -2; c <= 2; c++) { const t = score([a, b, c], 'v', 'c', 3); if (t > v) { v = t; q = [a, b, c]; } }
  v = score(q, 'u', 'f', 1); for (let st = .5; st > .05; st /= 2) for (let go = true, it = 0; go && it < 8; it++) { go = false; for (let i = 0; i < 3; i++) for (const e of [-st, st]) { const p = q.slice(); p[i] += i ? e : e/cs; const t = score(p, 'u', 'f', 1); if (t > v) { v = t; q = p; go = true; } } }
  const M = turn(q), P = new Map(); if (v < .65) return { v, q };   // bizonytalan: marad a giroszkóp és a szomszédos képek iránya
  for (const s of S) { const e = Math.abs(s.u); if (e > .12 && at(M, s, o)) { const l = P.get(s.g)||P.set(s.g, []).get(s.g); l.push({ ax: o[0], ay: o[1], bx: s.x, by: s.y, s: e }); } }
  const L = []; for (const [g, m] of P) if (m.length >= 12) { m.sort((a, b) => b.s-a.s); L.push({ g, m: m.filter((_, i) => i%Math.ceil(m.length/40) === 0) }); }
  return { v, q, M, L };
}

/* ---------- közös kiegyenlítés ---------- */
function bundle(ims, links, f, opt) {
  const N = ims.length, D = 3*N+1, all = [];
  // egy képpár összsúlya korlátozott: a sok közeli pont ne húzhassa el az irányokat a gravitációval szemben
  for (const l of links) { const q = Math.min(1, 14/l.m.length)*(l.q||1); for (const m of l.m) all.push([l.i, l.j, m, q]); }
  const sigPx = 1.3, d2r = Math.PI/180;
  const wTilt = 1/(opt.tilt*d2r)**2, wHold = 1/(.06*d2r)**2, wRing = 1/(.12*d2r)**2, wYaw = 1/(12*d2r)**2, wSeq = 1/((opt.seq||.8)*d2r)**2, wF = 1/(opt.sf||.12)**2, f0 = f;
  const groups = [-2, -1, 0, 1, 2].map(k => ims.map((_, i) => i).filter(i => Math.round(Math.asin(-ims[i].Rs[8])/d2r/35) === k)).filter(G => G.length > 2 && !ims[G[0]].hold);
  function cost(Rs, ff, H, g) {
    let c = 0; const Rt = Rs.map(T), cx = (ims[0].w-1)/2, cy = (ims[0].h-1)/2;
    const ja = new Float64Array(7), jb = new Float64Array(7), ix = new Int32Array(7);
    for (const [i, j, m, lw] of all) {
      const ax = (m.ax-cx), ay = -(m.ay-cy), r = [ax/ff, ay/ff, -1], Ri = Rs[i], Q = Rt[j];
      const d0 = Ri[0]*r[0]+Ri[1]*r[1]-Ri[2], d1 = Ri[3]*r[0]+Ri[4]*r[1]-Ri[5], d2 = Ri[6]*r[0]+Ri[7]*r[1]-Ri[8];
      const X = Q[0]*d0+Q[1]*d1+Q[2]*d2, Y = Q[3]*d0+Q[4]*d1+Q[5]*d2, Z = Q[6]*d0+Q[7]*d1+Q[8]*d2;
      if (Z > -.05) continue;
      const iz = 1/-Z, ex = (m.bx-cx)-ff*X*iz, ey = -(m.by-cy)-ff*Y*iz;
      const s2 = (ex*ex+ey*ey)/(sigPx*sigPx), dl = 2.5; const s = Math.sqrt(s2);
      const w = lw*(s < dl ? 1 : dl/s); c += lw*(s < dl ? s2 : 2*dl*s-dl*dl);
      if (!H) continue;
      for (let k = 0; k < 3; k++) {          // dX/dw_i = Q(e_k × d), dX/dw_j = -Q(e_k × d)
        const vx = k === 0 ? 0 : k === 1 ? d2 : -d1, vy = k === 0 ? -d2 : k === 1 ? 0 : d0, vz = k === 0 ? d1 : k === 1 ? -d0 : 0;
        const A = Q[0]*vx+Q[1]*vy+Q[2]*vz, B = Q[3]*vx+Q[4]*vy+Q[5]*vz, C = Q[6]*vx+Q[7]*vy+Q[8]*vz;
        const px = ff*(A*iz+X*C*iz*iz), py = ff*(B*iz+Y*C*iz*iz);
        ja[k] = px; jb[k] = py; ja[3+k] = -px; jb[3+k] = -py; ix[k] = 3*i+k; ix[3+k] = 3*j+k;
      }
      const r0 = -ax/ff, r1 = -ay/ff;     // d/dlog f
      const g0 = Ri[0]*r0+Ri[1]*r1, g1 = Ri[3]*r0+Ri[4]*r1, g2 = Ri[6]*r0+Ri[7]*r1;
      const A = Q[0]*g0+Q[1]*g1+Q[2]*g2, B = Q[3]*g0+Q[4]*g1+Q[5]*g2, C = Q[6]*g0+Q[7]*g1+Q[8]*g2;
      ja[6] = ff*X*iz+ff*(A*iz+X*C*iz*iz); jb[6] = ff*Y*iz+ff*(B*iz+Y*C*iz*iz); ix[6] = 3*N;
      const W = w/(sigPx*sigPx);
      for (let p = 0; p < 7; p++) { g[ix[p]] += W*(ja[p]*ex+jb[p]*ey); for (let q = 0; q < 7; q++) H[ix[p]*D+ix[q]] += W*(ja[p]*ja[q]+jb[p]*jb[q]); }
    }
    for (let i = 0; i < N; i++) {         // a gravitáció megbízható, az iránytű-szög kevésbé
      const e = logR(mul(Rs[i], T(ims[i].Rs))), W = ims[i].hold ? [wHold, wHold, wHold] : [wTilt, wTilt, wYaw];
      for (let k = 0; k < 3; k++) { c += W[k]*e[k]*e[k]; if (H) { g[3*i+k] -= W[k]*e[k]; H[(3*i+k)*(D+1)] += W[k]; } }
    }
    for (const G of groups) {             // egy-egy kép dőlése tévedhet, de egy teljes körben az átlaguk megbízható: ez tartja a horizontot
      let m = 0; const ax = G.map(i => { const Q = ims[i].Rs, e = logR(mul(Rs[i], T(Q))), r = [Q[0], Q[3], Q[6]]; m += (e[0]*r[0]+e[1]*r[1]+e[2]*r[2])/G.length; return r; });
      c += wRing*m*m; if (H) G.forEach((i, p) => { for (let k = 0; k < 3; k++) { g[3*i+k] -= wRing*m*ax[p][k]/G.length; G.forEach((j, q) => { for (let l = 0; l < 3; l++) H[(3*i+k)*D+3*j+l] += wRing*ax[p][k]*ax[q][l]/(G.length*G.length); }); } });
    }
    const C = Rs.map((R, i) => mul(R, T(ims[i].Rs)));
    for (let j = 1; j < N; j++) {         // egymás utáni képek közt a giroszkóp pontos
      const i = j-1, e = logR(mul(C[j], T(C[i])));
      const ws = ims[j].brk ? wSeq/40 : wSeq;   // megszakítás után kézzel igazított irány: lazább kötés
      for (let k = 0; k < 3; k++) { c += ws*e[k]*e[k]; if (H) { const a = 3*i+k, b = 3*j+k; g[a] += ws*e[k]; g[b] -= ws*e[k]; H[a*(D+1)] += ws; H[b*(D+1)] += ws; H[a*D+b] -= ws; H[b*D+a] -= ws; } }
    }
    const lf = Math.log(ff/f0); c += wF*lf*lf; if (H) { g[3*N] -= wF*lf; H[3*N*(D+1)] += wF; }
    return c;
  }
  let Rs = ims.map(i => i.R), lam = 1e-3, ff = f, c0 = cost(Rs, ff);
  for (let it = 0; it < 25; it++) {
    const H = new Float64Array(D*D), g = new Float64Array(D); c0 = cost(Rs, ff, H, g);
    let done = true;
    for (let t = 0; t < 6; t++) {
      const A = H.slice(); for (let k = 0; k < D; k++) A[k*(D+1)] *= 1+lam;
      const x = solve(A, g, D); if (!x) { lam *= 10; continue; }
      const R2 = Rs.map((R, i) => mul(expR(x[3*i], x[3*i+1], x[3*i+2]), R)), f2 = ff*Math.exp(Math.max(-.1, Math.min(.1, x[3*N])));
      const c1 = cost(R2, f2);
      if (c1 < c0) { done = (c0-c1) < 1e-4*c0; Rs = R2; ff = f2; lam = Math.max(1e-7, lam/5); break; }
      lam *= 6;
    }
    if (done) break;
  }
  ims.forEach((im, i) => im.R = Rs[i]);
  return ff;
}

/* ---------- helyi igazítás: a közeli tárgyak elcsúszásának elsimítása ---------- */
const GW = 13, GH = 17;
function warps(ims, links, f) {
  const acc = ims.map(() => []), o = [0, 0], o2 = [0, 0];
  const wt = (im, x, y) => Math.max(.01, (1-Math.abs(2*x/im.w-1))*(1-Math.abs(2*y/im.h-1)));
  const ray = (im, x, y) => { const a = (x-(im.w-1)/2)/f, b = -(y-(im.h-1)/2)/f, n = Math.hypot(a, b, 1), R = im.R; return [(R[0]*a+R[1]*b-R[2])/n, (R[3]*a+R[4]*b-R[5])/n, (R[6]*a+R[7]*b-R[8])/n]; };
  const back = (im, d, out) => { const R = im.R, X = R[0]*d[0]+R[3]*d[1]+R[6]*d[2], Y = R[1]*d[0]+R[4]*d[1]+R[7]*d[2], Z = R[2]*d[0]+R[5]*d[1]+R[8]*d[2]; out[0] = (im.w-1)/2+f*X/-Z; out[1] = (im.h-1)/2-f*Y/-Z; };
  for (const l of links) {
    const a = ims[l.i], b = ims[l.j], M = mul(T(b.R), a.R), g = [];
    for (const m of l.raw) { if (!project(M, f, a, m.ax, m.ay, o)) continue; const ex = m.bx-o[0], ey = m.by-o[1]; if (ex*ex+ey*ey < 400) g.push({ m, ex, ey }); }
    for (const q of g) {                  // csak az a pont maradhat, amelyikkel a szomszédai egyetértenek
      const nb = g.map(p => [(p.m.ax-q.m.ax)**2+(p.m.ay-q.m.ay)**2, p]).sort((x, y) => x[0]-y[0]).slice(1, 7).filter(p => p[0] < 110*110);
      if (nb.length < 3) continue;
      if (Math.hypot(median(nb.map(p => p[1].ex))-q.ex, median(nb.map(p => p[1].ey))-q.ey) > 2.5) continue;
      const da = ray(a, q.m.ax, q.m.ay), db = ray(b, q.m.bx, q.m.by), wa = wt(a, q.m.ax, q.m.ay)**2, wb = wt(b, q.m.bx, q.m.by)**2, s = wa+wb;
      const d = [0, 1, 2].map(k => (da[k]*wa+db[k]*wb)/s);
      back(a, d, o); back(b, d, o2);
      acc[l.i].push([o[0], o[1], q.m.ax-o[0], q.m.ay-o[1]]); acc[l.j].push([o2[0], o2[1], q.m.bx-o2[0], q.m.by-o2[1]]);
    }
  }
  return ims.map((im, i) => {
    const G = new Float32Array(GW*GH*2), sg = im.w*.075, k2 = 1/(2*sg*sg);
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
      const X = x/(GW-1)*im.w, Y = y/(GH-1)*im.h; let s = .6, u = 0, v = 0;
      for (const p of acc[i]) { const r = ((p[0]-X)**2+(p[1]-Y)**2)*k2; if (r < 9) { const w = Math.exp(-r); s += w; u += w*p[2]; v += w*p[3]; } }
      G[(y*GW+x)*2] = u/s/im.w; G[(y*GW+x)*2+1] = v/s/im.h;
    }
    return G;
  });
}

/* ---------- fényerő- és színegyeztetés ---------- */
function gains(ims, f) {
  const N = ims.length, out = ims.map(() => [1, 1, 1]), sw = ims[0].small.width, sh = ims[0].small.height, k = ims[0].w/sw, o = [0, 0], rel = [];
  for (let i = 0; i < N; i++) for (let j = i+1; j < N; j++) {
    if (overlap(ims[i], ims[j], f) < .04) continue;
    const a = ims[i].small.data, b = ims[j].small.data, M = mul(T(ims[j].R), ims[i].R), r = [[], [], []];
    for (let y = 1; y < sh-1; y++) for (let x = 1; x < sw-1; x++) {
      if (!project(M, f, ims[i], (x+.5)*k-.5, (y+.5)*k-.5, o)) continue;
      const u = Math.round((o[0]+.5)/k-.5), v = Math.round((o[1]+.5)/k-.5); if (u < 1 || v < 1 || u >= sw-1 || v >= sh-1) continue;
      const p = (y*sw+x)*4, q = (v*sw+u)*4; let ok = true;
      for (let c = 0; c < 3; c++) if (a[p+c] < 10 || b[q+c] < 10 || a[p+c] > 243 || b[q+c] > 243) ok = false;
      if (ok) for (let c = 0; c < 3; c++) r[c].push(Math.log(a[p+c]/b[q+c]));
    }
    if (r[0].length > 12) rel.push([i, j, r.map(median), Math.min(1, r[0].length/(sw*sh*.25))]);
  }
  for (let c = 0; c < 3; c++) {
    const A = new Float64Array(N*N), g = new Float64Array(N);
    for (const [i, j, m, w] of rel) { A[i*N+i] += w; A[j*N+j] += w; A[i*N+j] -= w; A[j*N+i] -= w; g[i] -= w*m[c]; g[j] += w*m[c]; }
    for (let i = 0; i < N; i++) A[i*N+i] += .02;
    const x = solve(A, g, N); if (x) for (let i = 0; i < N; i++) out[i][c] = x[i];
  }
  // a fényerőkülönbség nagy részét kiegyenlítjük, kis részét meghagyjuk: így az ablak vagy az ég sem ég ki teljesen
  for (const g of out) {
    if (g[0] === 1 && g[1] === 1 && g[2] === 1) { g[0] = g[1] = g[2] = 1; continue; }
    const l = (g[0]+g[1]+g[2])/3, L = Math.max(-.7, Math.min(.7, l*.8));
    for (let c = 0; c < 3; c++) g[c] = Math.exp(L+Math.max(-.15, Math.min(.15, g[c]-l)));
  }
  return out;
}

/* ---------- WebGL2 összeolvasztás ---------- */
const VS = `#version 300 es
in vec2 p; out vec2 t; void main(){ t = p*.5+.5; gl_Position = vec4(p,0.,1.); }`;
const GEO = `#version 300 es
precision highp float; in vec2 t; uniform vec4 reg; uniform mat3 Rt; uniform vec2 fl; uniform sampler2D dsp;
const float PI = 3.14159265358979;
float geo(out vec2 uv){
  vec2 e = reg.xy + vec2(t.x, t.y)*reg.zw;          // e.x: 0..1 körbe, e.y: 0 = fent
  float a = (e.x-.5)*2.*PI, b = (.5-e.y)*PI;
  vec3 d = vec3(cos(b)*sin(a), cos(b)*cos(a), sin(b)), c = Rt*d;
  if (c.z > -.05) return 0.;
  vec2 q = vec2(c.x, -c.y)/-c.z*fl + .5;
  if (q.x<0.||q.y<0.||q.x>1.||q.y>1.) return 0.;
  uv = q + texture(dsp, (q*vec2(${GW-1}.,${GH-1}.)+.5)/vec2(${GW}.,${GH}.)).rg;
  if (uv.x<0.||uv.y<0.||uv.x>1.||uv.y>1.) return 0.;
  vec2 s = 1.-abs(2.*uv-1.); return s.x*s.y;
}`;
const FS_MAX = GEO+`out vec4 o; void main(){ vec2 uv; float w = geo(uv); if (w<=0.) discard; o = vec4(sqrt(w)); }`;
const FS_HI = GEO+`uniform sampler2D img, low, mx; uniform vec3 gain; uniform vec2 pp; out vec4 o;
void main(){ vec2 uv; float w = geo(uv); if (w<=0.) discard;
  float m = texture(mx, t).r, s = sqrt(w)/max(m, .004), h = smoothstep(.93, 1., s)+1e-4*s;
  if (s<.9) discard;
  vec3 c = (texture(img, uv+pp).rgb - texture(low, uv).rgb)*gain; o = vec4(c*h, h); }`;
const FS_LOW = GEO+`uniform sampler2D low; uniform vec3 gain; out vec4 o;
void main(){ vec2 uv; float w = geo(uv); if (w<=0.) discard; w = w*w+1e-5; o = vec4(texture(low, uv).rgb*gain*w, w); }`;
const FS_OUT = `#version 300 es
precision highp float; in vec2 t; uniform vec4 reg; uniform sampler2D hi, low, mx; uniform vec2 tone; out vec4 o;
void main(){ vec2 q = vec2(t.x, 1.-t.y); vec2 e = reg.xy + q*reg.zw;
  vec4 h = texture(hi, q); float m = texture(mx, q).r;
  vec3 c = texture(low, e).rgb + (h.a>0. ? h.rgb/h.a : vec3(0.))*smoothstep(.02, .18, m);
  float T0 = .8; vec3 x = max(c-T0, 0.); vec3 k = T0 + (1.-T0)*(1.-exp(-tone.x*x/(tone.y-T0)))/(1.-exp(-tone.x));
  o = vec4(mix(c, k, step(T0, c)), 1.); }`;

function fillHoles(px, w, h) {           // lefedetlen részek (pl. a lábad helye) lágy kitöltése
  const lv = [{ w, h, d: px }];
  while (lv[lv.length-1].w > 4 && lv[lv.length-1].h > 2) {
    const a = lv[lv.length-1], W = a.w>>1, H = a.h>>1, d = new Float32Array(W*H*4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let s = 0; const q = (y*W+x)*4;
      for (let k = 0; k < 4; k++) { const p = ((2*y+(k>>1))*a.w+2*x+(k&1))*4, al = a.d[p+3]; s += al; d[q] += a.d[p]*al; d[q+1] += a.d[p+1]*al; d[q+2] += a.d[p+2]*al; }
      if (s > 0) { d[q] /= s; d[q+1] /= s; d[q+2] /= s; d[q+3] = Math.min(1, s); }
    }
    lv.push({ w: W, h: H, d });
  }
  for (let l = lv.length-2; l >= 0; l--) {
    const a = lv[l], b = lv[l+1];
    for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
      const q = (y*a.w+x)*4, al = a.d[q+3]; if (al >= 1) continue;
      const u = (x+.5)/2-.5, v = Math.max(0, Math.min(b.h-1.001, (y+.5)/2-.5)), x0 = Math.floor(u), y0 = v|0, fx = u-x0, fy = v-y0;
      const xa = (x0+b.w)%b.w, xb = (x0+1)%b.w, y1 = Math.min(b.h-1, y0+1);
      for (let c = 0; c < 3; c++) {
        const s = (b.d[(y0*b.w+xa)*4+c]*(1-fx)+b.d[(y0*b.w+xb)*4+c]*fx)*(1-fy)+(b.d[(y1*b.w+xa)*4+c]*(1-fx)+b.d[(y1*b.w+xb)*4+c]*fx)*fy;
        a.d[q+c] = a.d[q+c]*al+s*(1-al);
      }
      a.d[q+3] = 1;
    }
  }
}

async function render(ims, shots, f, disp, gn, OW, prog) {
  const OH = OW/2, TS = Math.min(2048, OH), cv = makeCanvas(TS, TS);
  const gl = cv.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WEBGL');
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('WEBGL');
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
  const prg = fs => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); const c = {}; return { p, u: n => n in c ? c[n] : (c[n] = gl.getUniformLocation(p, n)) }; };
  const P = { mx: prg(FS_MAX), hi: prg(FS_HI), low: prg(FS_LOW), out: prg(FS_OUT) };
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const tex = (flt, wrap) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, flt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, flt); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap||gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
  const target = (fmt, w, h) => { const t = tex(gl.NEAREST); gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h); const b = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, b); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('WEBGL'); return { t, b, w, h }; };
  const bind = (u, t, name, p) => { gl.activeTexture(gl.TEXTURE0+u); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(p.u(name), u); };
  const im0 = ims[0], flu = [f/im0.w, f/im0.h];
  const geoU = (p, i, reg) => { gl.useProgram(p.p); gl.uniform4f(p.u('reg'), ...reg); gl.uniformMatrix3fv(p.u('Rt'), false, ims[i].R); gl.uniform2f(p.u('fl'), ...flu); bind(0, dT[i], 'dsp', p); };
  // R sorfolytonos -> a WebGL oszlopfolytonosnak olvassa, így épp a transzponáltat (világ->kamera) kapjuk
  const dT = disp.map(d => { const t = tex(gl.LINEAR); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, GW, GH, 0, gl.RG, gl.FLOAT, d); return t; });
  const lT = ims.map(im => { const t = tex(gl.LINEAR); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im.small); return t; });

  // alsó sáv: kis felbontású, szélesen elmosott átmenetek
  const LW = 1024, LH = 512, low = target(gl.RGBA16F, LW, LH), full = [0, 0, 1, 1];
  gl.viewport(0, 0, LW, LH); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  for (let i = 0; i < ims.length; i++) { geoU(P.low, i, full); bind(1, lT[i], 'low', P.low); gl.uniform3f(P.low.u('gain'), ...gn[i]); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  const px = new Float32Array(LW*LH*4); gl.readPixels(0, 0, LW, LH, gl.RGBA, gl.FLOAT, px);
  let cov = 0, covW = 0, peak = 1; const lum = [];
  for (let i = 0; i < LW*LH; i++) {
    const w = px[4*i+3], cs = Math.cos((.5-(((i/LW)|0)+.5)/LH)*Math.PI); covW += cs;
    if (w > 0) { cov += cs; for (let c = 0; c < 3; c++) px[4*i+c] /= w; px[4*i+3] = 1; if (i%97 === 0) lum.push(Math.max(px[4*i], px[4*i+1], px[4*i+2])); }
  }
  lum.sort((a, b) => a-b); peak = Math.max(1, Math.min(2.2, lum.length ? lum[(lum.length*.995)|0]*1.04 : 1));
  fillHoles(px, LW, LH);
  const lowF = tex(gl.LINEAR, gl.REPEAT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, LW, LH, 0, gl.RGBA, gl.FLOAT, px);
  let k = 1e-3; for (let b = 1e-3, t = 12, i = 0; i < 40; i++) { k = (b+t)/2; if (.2/(peak-.8)*k/(1-Math.exp(-k)) < 1) b = k; else t = k; }

  const mx = target(gl.RGBA8, TS, TS), hi = target(gl.RGBA16F, TS, TS), iT = tex(gl.LINEAR);
  const out = makeCanvas(OW, OH), ox = out.getContext('2d', { alpha: false });
  const cache = new Map(), get = async i => {
    if (cache.has(i)) { const b = cache.get(i); cache.delete(i); cache.set(i, b); return b; }
    const b = shots[i].bitmap || await createImageBitmap(shots[i].blob); cache.set(i, b);
    if (cache.size > 7) { const o = cache.keys().next().value; if (!shots[o].bitmap) cache.get(o).close(); cache.delete(o); }
    return b;
  };
  const nx = OW/TS, ny = OH/TS, tiles = []; for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) tiles.push([x, y]);
  let done = 0;
  for (const [tx, ty] of tiles) {
    const reg = [tx/nx, ty/ny, 1/nx, 1/ny], use = [];
    for (let i = 0; i < ims.length; i++) {       // mely képek érintik ezt a csempét
      let hit = false; const R = ims[i].R;
      for (let v = 0; v <= 24 && !hit; v++) for (let u = 0; u <= 24 && !hit; u++) {
        const a = (reg[0]+u/24*reg[2]-.5)*2*Math.PI, b = (.5-reg[1]-v/24*reg[3])*Math.PI, d = [Math.cos(b)*Math.sin(a), Math.cos(b)*Math.cos(a), Math.sin(b)];
        const Z = R[2]*d[0]+R[5]*d[1]+R[8]*d[2]; if (Z > -.05) continue;
        const X = (R[0]*d[0]+R[3]*d[1]+R[6]*d[2])/-Z*flu[0], Y = (R[1]*d[0]+R[4]*d[1]+R[7]*d[2])/-Z*flu[1];
        hit = Math.abs(X) < .6 && Math.abs(Y) < .6;
      }
      if (hit) use.push(i);
    }
    gl.viewport(0, 0, TS, TS); gl.enable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, mx.b); gl.clear(gl.COLOR_BUFFER_BIT); gl.blendEquation(gl.MAX);
    for (const i of use) { geoU(P.mx, i, reg); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.blendEquation(gl.FUNC_ADD); gl.bindFramebuffer(gl.FRAMEBUFFER, hi.b); gl.clear(gl.COLOR_BUFFER_BIT);
    for (const i of use) {
      const b = await get(i); gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, iT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b);
      geoU(P.hi, i, reg); gl.uniform1i(P.hi.u('img'), 4); gl.uniform2f(P.hi.u('pp'), ...ims[i].pp); bind(1, lT[i], 'low', P.hi); bind(2, mx.t, 'mx', P.hi); gl.uniform3f(P.hi.u('gain'), ...gn[i]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.useProgram(P.out.p);
    gl.uniform4f(P.out.u('reg'), ...reg); gl.uniform2f(P.out.u('tone'), k, peak); bind(0, hi.t, 'hi', P.out); bind(1, lowF, 'low', P.out); bind(2, mx.t, 'mx', P.out);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.finish();
    ox.drawImage(cv, 0, 0, TS, TS, tx*TS, ty*TS, TS, TS);
    prog(++done/tiles.length);
  }
  for (const [i, b] of cache) if (!shots[i].bitmap) b.close();
  const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
  return { canvas: out, coverage: cov/covW };
}

const toBlob = (c, q) => c.convertToBlob ? c.convertToBlob({ type: 'image/jpeg', quality: q }) : new Promise(r => c.toBlob(r, 'image/jpeg', q));
async function scaled(c, w, q) {
  let s = c; while (s.width/2 >= w) { const t = makeCanvas(s.width/2, s.height/2); t.getContext('2d').drawImage(s, 0, 0, t.width, t.height); s = t; }
  if (s.width !== w) { const t = makeCanvas(w, w/2); t.getContext('2d').drawImage(s, 0, 0, w, w/2); s = t; }
  return toBlob(s, q);
}

/* ---------- a teljes folyamat ---------- */
async function stitch(job, prog) {
  const t0 = Date.now(), { shots } = job, N = shots.length, ims = [];
  for (let i = 0; i < N; i++) { const im = await prepare(shots[i], i, job.fRel); im.pts = corners(im, 420); ims.push(im); prog('keres', (i+1)/N); }
  const w = ims[0].w; let f = job.fRel*w;
  const near = []; for (let i = 1; i < N; i++) if (overlap(ims[i-1], ims[i], f) > .15) near.push([i-1, i]);
  near.sort((a, b) => Math.min(ims[b[0]].pts.length, ims[b[1]].pts.length)-Math.min(ims[a[0]].pts.length, ims[a[1]].pts.length));
  const sf = near.length ? scanFocal(ims, near.slice(0, 10), f, job.known ? .9 : .45, job.known ? 1.11 : 1.42) : null;
  if (sf && sf.score > .6) f = sf.f;
  const info = { fStart: job.fRel, fScan: f/w, pairs: 0, matches: 0 };
  let links = []; info.dense = [];
  async function fit(set, rounds, opt, p0, p1) {   // párosítás és kiegyenlítés több körben, egyre szűkebb kereséssel
    let L = [];
    for (let r = 0; r < rounds.length; r++) {
      L = []; const cand = [];
      for (let i = 0; i < set.length; i++) for (let j = i+1; j < set.length; j++) { const o = overlap(set[i], set[j], f); if (o > (r ? .07 : .16)) cand.push([i, j]); }
      for (let q = 0; q < cand.length; q++) {
        const [i, j] = cand[q], raw = matchPair(set[i], set[j], f, rounds[r].S), m = ransac(set[i], set[j], f, raw, rounds[r].tol);
        if (m.length >= 8 && m.length >= raw.length*.3) L.push({ i, j, raw, m });

        if (q%6 === 0) { prog('illeszt', p0+(p1-p0)*(r+q/cand.length)/rounds.length); await 0; }
      }
      if (opt.ring) for (let i = 0; i < set.length; i++) { const im = set[i]; if (im.hold) continue;
        const own = L.filter(l => (l.i === i && set[l.j].hold) || (l.j === i && set[l.i].hold)).reduce((n, l) => n+l.m.length, 0); if (own >= 40) continue;
        if (im.dn === undefined) { im.dn = dense(im, opt.ring, f); if (im.dn) info.dense.push([im.idx, own, +im.dn.v.toFixed(3), ...im.dn.q.map(v => +v.toFixed(2))]); }
        if (im.dn && im.dn.L) for (const l of im.dn.L) L.push({ i: set.indexOf(l.g), j: i, raw: [], m: l.m, q: .1 }); }
      // két mennyezeti (vagy padló-) kép közös részén gyakran közeli tárgy van (lámpa, ventilátor), ami elhúzná őket: a körhöz kötött képeknél ez alig számít
      if (opt.ring) { const tied = set.map((im, i) => im.hold || L.some(l => (l.i === i && set[l.j].hold) || (l.j === i && set[l.i].hold))); for (const l of L) if (!set[l.i].hold && !set[l.j].hold) l.q = tied[l.i] && tied[l.j] ? .02 : .1; }
      f = bundle(set, L, f, { ...opt, sf: opt.sf || (r ? .2 : .08) });
    }
    return L;
  }
  const R3 = [{ S: 7, tol: 7 }, { S: 8, tol: 6 }, { S: 3, tol: 5 }], ring = ims.filter(im => Math.abs(Math.asin(-im.Rs[8])) < .35), rest = ims.filter(im => !ring.includes(im));
  // 1. lépés: a szemmagasságban körbefutó képek – ezek záródnak körbe, ezért ezek a legmegbízhatóbbak
  if (ring.length >= 4 && rest.length) {
    await fit(ring, R3, { tilt: .5 }, 0, .4);
    const Cy = ring.map(im => logR(mul(im.R, T(im.Rs)))[2]);
    for (const im of rest) { let k = 0; ring.forEach((q, i) => { if (Math.abs(q.idx-im.idx) < Math.abs(ring[k].idx-im.idx)) k = i; }); im.Rs = mul(expR(0, 0, Cy[k]), im.Rs); im.R = im.Rs.slice(); }
    for (const im of ring) { im.Rs = im.R.slice(); im.hold = true; }
    links = await fit(ims, R3, { tilt: .25, sf: .004, ring }, .4, 1);      // 2. lépés: a többi kép ehhez igazodik
  } else links = await fit(ims, R3, { tilt: rest.length ? .12 : .5 }, 0, 1);
  info.pairs = links.length; info.matches = links.reduce((s, l) => s+l.m.length, 0);
  const linked = new Set(); links.forEach(l => { linked.add(l.i); linked.add(l.j); }); info.linked = linked.size;
  // átlagos maradó hiba képpontban (640-es méretben)
  { const o = [0, 0], e = []; for (const l of links) { const M = mul(T(ims[l.j].R), ims[l.i].R); for (const m of l.m) if (project(M, f, ims[l.i], m.ax, m.ay, o)) e.push(Math.hypot(m.bx-o[0], m.by-o[1])); } info.err = median(e); }
  info.f = f/w; info.Rs = ims.map(i => i.R);
  const disp = job.noWarp ? ims.map(() => new Float32Array(GW*GH*2)) : warps(ims, links, f), gn = gains(ims, f);
  info.gains = gn; info.tAlign = Date.now()-t0;
  ims.forEach(im => { im.L = null; });
  const res = await render(ims, shots, f, disp, gn, job.outW, p => prog('olvaszt', p));
  prog('ment', 0);
  const pano = await toBlob(res.canvas, .9), thumb = await scaled(res.canvas, 1024, .82);
  info.coverage = res.coverage; info.ms = Date.now()-t0;
  return { pano, thumb, w: job.outW, info };
}

/* gyors látószög-mérés az első két képből, fotózás közben */
async function calibrate(job) {
  const ims = []; for (let i = 0; i < 2; i++) { const im = await prepare(job.shots[i], i); im.pts = corners(im, 420); ims.push(im); }
  const w = ims[0].w, s = scanFocal(ims, [[0, 1]], job.fRel*w, .42, 1.45);
  if (!s || s.score < .72 || s.edge) return null;
  const raw = matchPair(ims[0], ims[1], s.f, 5), m = ransac(ims[0], ims[1], s.f, raw, 5);
  let f = s.f; if (m.length > 14) f = bundle(ims, [{ i: 0, j: 1, m }], s.f, { seq: .25, sf: .1, tilt: .12 });
  return { fRel: f/w, score: s.score, n: m.length };
}

root.Stitcher = { stitch, calibrate, mul, T, expR, logR };
if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
  root.onmessage = async e => {
    const { id, cmd, job } = e.data;
    try {
      const r = cmd === 'stitch' ? await stitch(job, (s, p) => root.postMessage({ id, prog: [s, p] })) : await calibrate(job);
      root.postMessage({ id, ok: r });
    } catch (x) { root.postMessage({ id, err: String(x && x.message || x) }); }
  };
}
})(typeof self !== 'undefined' ? self : this);
