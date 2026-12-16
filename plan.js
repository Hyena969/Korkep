/* Körkép – alaprajz-motor: a körképen bejelölt sarkokból és a szalaggal mért hosszakból számol szobát, és felülnézeti rajzot készít.
   Mértékegység: cm. Világ: x kelet, y észak; yaw: jobbra nő (fok), pitch: felfelé nő (fok). */
(function (root) {
'use strict';
const D = Math.PI/180, rad = y => [Math.sin(y*D), Math.cos(y*D)], wrap = a => ((a+180)%360+360)%360-180, len = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1]);
const SIG = { yaw: .25*D, pitch: .25*D, ceil: 2.5, floor: 1, tape: .3, cut: 8 };   // a háló valódi mérései alapján beállított bizonytalanságok

/* egy sarok távolsága a kamerától a mennyezet vagy a padló magasságából */
function reach(c, r) {
  const h = c.floor ? r.cam : (c.ceil||r.ceil)-r.cam, p = Math.abs(c.pitch)*D;
  return { d: h/Math.tan(p), s: Math.hypot((c.floor ? SIG.floor : SIG.ceil)/Math.tan(p), h/Math.sin(p)**2*SIG.pitch) };
}
const ok = (c, r) => c.floor ? c.pitch < -8 : c.pitch > 8 && (c.ceil||r.ceil) > r.cam;
function sides(X) { return X.map((p, i) => len(p, X[(i+1)%X.length])); }
function angles(X) { const n = X.length; return X.map((p, i) => { const a = X[(i+n-1)%n], b = X[(i+1)%n], u = [a[0]-p[0], a[1]-p[1]], v = [b[0]-p[0], b[1]-p[1]]; let t = (Math.atan2(u[0]*v[1]-u[1]*v[0], u[0]*v[0]+u[1]*v[1])/D+360)%360; return area(X, true) < 0 ? t : 360-t; }); }
function area(X, signed) { let s = 0; X.forEach((p, i) => { const q = X[(i+1)%X.length]; s += p[0]*q[1]-q[0]*p[1]; }); return signed ? s/2 : Math.abs(s)/2; }
function lin(A, b) { const n = b.length; for (let i = 0; i < n; i++) { let p = i; for (let k = i+1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k; [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]]; if (Math.abs(A[i][i]) < 1e-14) return null; for (let k = i+1; k < n; k++) { const f = A[k][i]/A[i][i]; for (let j = i; j < n; j++) A[k][j] -= f*A[i][j]; b[k] -= f*b[i]; } } const x = Array(n).fill(0); for (let i = n-1; i >= 0; i--) { let s = b[i]; for (let j = i+1; j < n; j++) s -= A[i][j]*x[j]; x[i] = s/A[i][i]; } return x; }

/* kiegyenlítés: irány a fotóból, távolság a magasságból, hossz a szalagból – mindegyik a saját pontosságának megfelelő súllyal */
const turn = (a, p, b) => wrap((Math.atan2(b[1]-p[1], b[0]-p[0])-Math.atan2(p[1]-a[1], p[0]-a[0]))/D);
/* letört sarok (rövid fal két azonos irányú töréssel): a rövid fal állását pár centi hiba is sokat forgatja, ezért enyhén a szimmetrikus letörés felé húzzuk */
function cuts(X) { const n = X.length, L = sides(X); if (n < 5) return []; return X.map((_, i) => i).filter(i => { const a = turn(X[(i+n-1)%n], X[i], X[(i+1)%n]), b = turn(X[i], X[(i+1)%n], X[(i+2)%n]), s = Math.abs(a+b); return L[i] < 90 && a*b > 0 && s > 60 && s < 120; }); }
function adjust(r, tape, cut) {
  const C = r.corners, n = C.length, R = C.map(c => reach(c, r)); let x = C.flatMap((c, i) => rad(c.yaw).map(v => v*R[i].d));
  const res = x => { const e = [], P = C.map((_, i) => [x[2*i], x[2*i+1]]);
    C.forEach((c, i) => { const l = Math.hypot(...P[i]), a = wrap(Math.atan2(P[i][0], P[i][1])/D-c.yaw)*D; e.push(a/SIG.yaw, soft((l-R[i].d)/R[i].s)); });
    for (let i = 0; i < n; i++) if (tape[i] > 0) e.push((len(P[i], P[(i+1)%n])-tape[i])/SIG.tape);
    for (const i of cut||[]) { const q = [0, 1].map(k => turn(P[(i+k+n-1)%n], P[(i+k)%n], P[(i+k+1)%n])); e.push((q[0]-q[1])/SIG.cut); } return e; };
  const soft = v => { const a = Math.abs(v); return a < 1.5 ? v : Math.sign(v)*Math.sqrt(3*a-2.25); };   // egy rossz sarok ne húzza el az egészet
  let e = res(x), c = e.reduce((s, v) => s+v*v, 0), lam = 1e-3;
  for (let it = 0; it < 80; it++) {
    const m = e.length, N = 2*n, J = Array.from({ length: m }, () => Array(N)); for (let k = 0; k < N; k++) { const y = x.slice(); y[k] += .01; const f = res(y); for (let i = 0; i < m; i++) J[i][k] = (f[i]-e[i])/.01; }
    const H = Array.from({ length: N }, () => Array(N).fill(0)), g = Array(N).fill(0); for (let i = 0; i < m; i++) for (let a = 0; a < N; a++) { g[a] -= J[i][a]*e[i]; for (let b = 0; b < N; b++) H[a][b] += J[i][a]*J[i][b]; }
    let good = false; for (let t = 0; t < 8; t++) { const A = H.map((q, i) => q.map((v, j) => i === j ? v*(1+lam)+1e-9 : v)), d = lin(A, g.slice()); if (!d) { lam *= 10; continue; } const y = x.map((v, i) => v+d[i]), f = res(y), q = f.reduce((s, v) => s+v*v, 0); if (q < c) { good = c-q > 1e-7*c; x = y; e = f; c = q; lam = Math.max(1e-9, lam/6); break; } lam *= 5; }
    if (!good) break;
  }
  return { X: C.map((_, i) => [x[2*i], x[2*i+1]]), cost: c };
}
function solve(r) {
  const C = r.corners, n = C.length; if (n < 3 || !C.every(c => ok(c, r))) return null; const tape = Array.from({ length: n }, (_, i) => +(r.tape||[])[i]||0);
  const none = tape.map(() => 0), cut = cuts(adjust(r, none).X), P = adjust(r, none, cut), X = tape.some(t => t) ? adjust(r, tape, cut).X : P.X, ph = sides(P.X), L = sides(X);
  // melyik beírt méret lóg ki? mindegyiket megnézzük úgy is, mintha nem írták volna be; amelyik nélkül a legjobban összeáll a szoba, azt félretéve a többi újra vizsgázik
  const warn = none.slice(), left = tape.slice();
  for (let k = 0; k < n; k++) { let w = -1, m = 0, c = Infinity; left.forEach((t, i) => { if (!t) return; const q = adjust(r, left.map((v, j) => j === i ? 0 : v), cut), d = sides(q.X)[i]-t; if (Math.abs(d) > Math.max(15, t*.05) && q.cost < c) { c = q.cost; m = d; w = i; } }); if (w < 0) break; warn[w] = m; left[w] = 0; }
  const heights = C.map((c, i) => c.floor ? null : r.cam+Math.hypot(...X[i])*Math.tan(c.pitch*D));
  return { X, photo: ph, len: L, tape, warn, angles: angles(X), box: boxes(r, L), area: (area(X)-boxes(r, L).reduce((q, b) => q+b.w*b.d, 0))/1e4, per: L.reduce((a, b) => a+b, 0), heights, open: (r.open||[]).map(o => opening(X, o)).filter(Boolean) };
}
/* kiálló rész (kémény, pillér): a fal bal sarkától mért távolság, szélesség, mélység – mind szalagból, a fal hosszát nem változtatja */
function boxes(r, L) { return (r.box||[]).filter(b => b.wall >= 0 && b.w > 0 && b.d > 0).map(b => { const l = L[b.wall], w = Math.min(b.w, l); return { ...b, w, left: Math.max(0, Math.min(l-w, b.left)) }; }); }
function hitWall(X, yaw) {               // melyik falat éri el egy vízszintes irány, és hol
  const d = rad(yaw); let best = null; X.forEach((a, i) => { const b = X[(i+1)%X.length], e = [b[0]-a[0], b[1]-a[1]], k = d[0]*e[1]-d[1]*e[0]; if (Math.abs(k) < 1e-9) return; const t = (a[0]*e[1]-a[1]*e[0])/k, u = (a[0]*d[1]-a[1]*d[0])/k; if (t > 1 && u > -.02 && u < 1.02 && (!best || t < best.t)) best = { i, t, u: Math.max(0, Math.min(1, u)), p: [d[0]*t, d[1]*t] }; }); return best;
}
function opening(X, o) { const a = hitWall(X, o.a), b = hitWall(X, o.b), mid = hitWall(X, o.a+wrap(o.b-o.a)/2); if (!a || !b || !mid) return null; const A = X[mid.i], B = X[(mid.i+1)%X.length], on = y => { const d = rad(y), e = [B[0]-A[0], B[1]-A[1]], k = d[0]*e[1]-d[1]*e[0]; return (A[0]*d[1]-A[1]*d[0])/k; }; let u = on(o.a), v = on(o.b); if (u > v) [u, v] = [v, u]; u = Math.max(0, u); v = Math.min(1, v); const l = len(A, B), photo = (v-u)*l, t = o.w > 0 && o.w < l ? o.w : 0;
  if (t) { const c = Math.max(t/2/l, Math.min(1-t/2/l, (u+v)/2)); u = c-t/2/l; v = c+t/2/l; }   // a helye a fotóból, a szélessége a szalagból
  return { id: o.id, type: o.type, wall: mid.i, u, v, w: t||photo, photo, tape: t }; }
/* a körképen kiválasztott irány térbeli pontja: padlón, falon vagy mennyezeten (bútoron nem!) */
function point3(r, X, yaw, pitch) { const w = hitWall(X, yaw); if (!w) return null; const z = r.cam+w.t*Math.tan(pitch*D), d = rad(yaw); if (z > r.ceil) { const t = (r.ceil-r.cam)/Math.tan(pitch*D); return { p: [d[0]*t, d[1]*t, r.ceil], on: 'mennyezet' }; } if (z < 0) { const t = r.cam/Math.tan(-pitch*D); return { p: [d[0]*t, d[1]*t, 0], on: 'padló' }; } return { p: [...w.p, z], on: 'fal' }; }

/* ---------- rajz (SVG) ---------- */
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), f1 = v => v.toFixed(1);
function svg(r, s, opt) {
  opt = opt||{}; const n = s.X.length, k = s.len.indexOf(Math.max(...s.len)), a0 = s.X[k], b0 = s.X[(k+1)%n]; let t = Math.atan2(b0[1]-a0[1], b0[0]-a0[0]); t -= Math.round(t/(Math.PI/2))*Math.PI/2;
  const c = Math.cos(-t), q = Math.sin(-t), rot = p => [c*p[0]-q*p[1], -(q*p[0]+c*p[1])], X = s.X.map(rot), cam = rot([0, 0]);      // a leghosszabb fal vízszintes vagy függőleges
  const x0 = Math.min(...X.map(p => p[0])), x1 = Math.max(...X.map(p => p[0])), y0 = Math.min(...X.map(p => p[1])), y1 = Math.max(...X.map(p => p[1])), m = 95, T = 18, W = x1-x0+2*m, H = y1-y0+2*m+70, ox = m-x0, oy = m-y0;
  const P = X.map(p => [p[0]+ox, p[1]+oy]), cx = P.reduce((a, p) => a+p[0], 0)/n, cy = P.reduce((a, p) => a+p[1], 0)/n, pts = P.map(p => p.map(f1).join()).join(' '), ink = '#13231c', o = [];
  let A2 = 0; P.forEach((p, i) => { const g = P[(i+1)%n]; A2 += p[0]*g[1]-g[0]*p[1]; }); const sg = A2 > 0 ? 1 : -1;
  const wall = i => { const a = P[i], b = P[(i+1)%n], l = len(a, b)||1, d = [(b[0]-a[0])/l, (b[1]-a[1])/l]; return { a, b, l, d, n: [d[1]*sg, -d[0]*sg] }; };   // n: kifelé mutat
  o.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f1(W)} ${f1(H)}" font-family="system-ui,-apple-system,Segoe UI,Roboto,DejaVu Sans,sans-serif" fill="${ink}"><rect width="100%" height="100%" fill="#fff"/>`);
  o.push(`<polygon points="${pts}" fill="none" stroke="${ink}" stroke-width="${2*T}" stroke-linejoin="miter"/><polygon points="${pts}" fill="#f3f7f2"/>`);
  for (const b of s.box) { const w = wall(b.wall), at = (u, k) => [w.a[0]+w.d[0]*u-w.n[0]*k, w.a[1]+w.d[1]*u-w.n[1]*k], q = [at(b.left, -2), at(b.left+b.w, -2), at(b.left+b.w, b.d), at(b.left, b.d)], c = at(b.left+b.w/2, b.d/2), t = at(b.left+b.w/2, b.d+16+12*Math.abs(w.n[0]));
    o.push(`<polygon points="${q.map(p => p.map(f1).join()).join(' ')}" fill="${ink}"/>`); if (b.type === 'chimney') o.push(`<circle cx="${f1(c[0])}" cy="${f1(c[1])}" r="${f1(Math.min(b.w, b.d)*.26)}" fill="#fff"/>`);
    o.push(`<text x="${f1(t[0])}" y="${f1(t[1]+5)}" text-anchor="middle" font-size="15" font-weight="700">${Math.round(b.w)}×${Math.round(b.d)}</text>`); }
  for (const p of s.open) { const w = wall(p.wall), A = [w.a[0]+w.d[0]*w.l*p.u, w.a[1]+w.d[1]*w.l*p.u], B = [w.a[0]+w.d[0]*w.l*p.v, w.a[1]+w.d[1]*w.l*p.v], N = w.n, at = (p, k) => `${f1(p[0]+N[0]*k)},${f1(p[1]+N[1]*k)}`;
    o.push(`<polygon points="${at(A, -1)} ${at(B, -1)} ${at(B, T+1)} ${at(A, T+1)}" fill="#fff"/>`);
    if (p.type === 'window') o.push(`<path d="M${at(A, 0)}L${at(B, 0)}M${at(A, T/2)}L${at(B, T/2)}M${at(A, T)}L${at(B, T)}M${at(A, 0)}L${at(A, T)}M${at(B, 0)}L${at(B, T)}" stroke="#2b7fa3" stroke-width="2.5" fill="none"/>`);
    else { const l = len(A, B), E = [A[0]-N[0]*l, A[1]-N[1]*l]; o.push(`<path d="M${f1(A[0])},${f1(A[1])}L${f1(E[0])},${f1(E[1])}A${f1(l)},${f1(l)} 0 0 ${sg > 0 ? 0 : 1} ${f1(B[0])},${f1(B[1])}" stroke="#7a8a80" stroke-width="2.5" fill="none" stroke-dasharray="7 6"/>`); }
    const C0 = [(A[0]+B[0])/2, (A[1]+B[1])/2], z = p.type === 'door' ? 24 : 22; o.push(`<text x="${f1(C0[0]-N[0]*z)}" y="${f1(C0[1]-N[1]*z+6)}" text-anchor="middle" font-size="17" ${p.tape ? 'font-weight="700"' : 'fill="#a33203"'}>${p.tape ? '' : '≈ '}${Math.round(p.w)}</text>`); }
  for (let i = 0; i < n; i++) { const w = wall(i), M = [(w.a[0]+w.b[0])/2, (w.a[1]+w.b[1])/2], t = s.tape[i] > 0, lab = (t ? '' : '≈ ')+Math.round(s.len[i])+' cm', short = w.l < 95, off = T+(short ? 34 : 26); let g = Math.atan2(w.d[1], w.d[0])/D; if (g > 90.5) g -= 180; if (g < -89.5) g += 180;
    const p = [M[0]+w.n[0]*off, M[1]+w.n[1]*off]; o.push(short ? `<text x="${f1(p[0])}" y="${f1(p[1]+6)}" text-anchor="middle" font-size="19" font-weight="${t ? 700 : 500}">${lab}</text>` : `<text transform="translate(${f1(p[0])} ${f1(p[1])}) rotate(${f1(g)})" y="7" text-anchor="middle" font-size="22" font-weight="${t ? 700 : 500}" ${t ? '' : 'fill="#a33203"'}>${lab}</text>`); }
  if (opt.letters) for (let i = 0; i < n; i++) { const w = wall(i), x = s.box.find(b => b.wall === i && Math.abs(b.left+b.w/2-w.l/2) < b.w/2+32), z = w.l < 95 ? 20 : x ? x.d+62 : 60, M = [(w.a[0]+w.b[0])/2-w.n[0]*z, (w.a[1]+w.b[1])/2-w.n[1]*z]; o.push(`<circle cx="${f1(M[0])}" cy="${f1(M[1])}" r="15" fill="${ink}"/><text x="${f1(M[0])}" y="${f1(M[1]+7)}" text-anchor="middle" font-size="19" font-weight="700" fill="#fff">${String.fromCharCode(65+i)}</text>`); }
  if (!opt.bare) P.forEach((p, i) => { const A = wall((i+n-1)%n), B = wall(i), u = [cx-p[0], cy-p[1]], l = Math.hypot(...u)||1; let q = [p[0]+u[0]/l*34, p[1]+u[1]/l*34], c = '';
    if (B.l < 95 && A.l >= 95) { q = [p[0]-A.d[0]*46-A.n[0]*(24+13*Math.abs(A.n[0])), p[1]-A.d[1]*46-A.n[1]*24]; c = '≈ '; } else if (A.l < 95 && B.l >= 95) { q = [p[0]+B.d[0]*46-B.n[0]*(24+13*Math.abs(B.n[0])), p[1]+B.d[1]*46-B.n[1]*24]; c = '≈ '; }
    o.push(`<text x="${f1(q[0])}" y="${f1(q[1]+6)}" text-anchor="middle" font-size="16" fill="#56675d">${c}${Math.round(s.angles[i])}°</text>`); });
  const cp = [cam[0]+ox, cam[1]+oy], ly = !opt.bare && Math.abs(cp[0]-cx) < 130 && Math.abs(cp[1]-cy-14) < 75 ? cp[1]-92 : cy;
  o.push(`<text x="${f1(cx)}" y="${f1(ly-4)}" text-anchor="middle" font-size="32" font-weight="700">${esc(r.name||'Szoba')}</text><text x="${f1(cx)}" y="${f1(ly+30)}" text-anchor="middle" font-size="26">${s.area.toFixed(1).replace('.', ',')} m²</text><text x="${f1(cx)}" y="${f1(ly+56)}" text-anchor="middle" font-size="18" fill="#56675d">belmagasság ${Math.round(r.ceil)} cm</text>`);
  if (!opt.bare) o.push(`<g transform="translate(${f1(cam[0]+ox)} ${f1(cam[1]+oy)})"><circle r="6" fill="#ff5a1c"/></g>`);
  const by = H-42; o.push(`<path d="M${m-T},${f1(by-8)}v8h100v-8" fill="none" stroke="${ink}" stroke-width="3"/><text x="${m-T+110}" y="${f1(by+3)}" font-size="18">1 m</text><text x="${m+150}" y="${f1(by+3)}" font-size="16" font-weight="700">428</text><text x="${m+184}" y="${f1(by+3)}" font-size="16" fill="#56675d">szalaggal mérve</text><text x="${m+150}" y="${f1(by+23)}" font-size="16" fill="#a33203">≈ 80</text><text x="${m+192}" y="${f1(by+23)}" font-size="16" fill="#56675d">a fotóból becsülve</text></svg>`);
  return o.join('');
}
const api = { solve, svg, hitWall, point3, reach, ok, wrap }; if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Plan = api;
})(typeof self !== 'undefined' ? self : this);
