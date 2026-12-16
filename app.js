/* Körkép – felület, tárolás, vezetett fotózás */
(() => {
'use strict';
const $ = s => document.querySelector(s), M = PanoMath, { D2R, wrap, clamp } = M, uid = () => Date.now().toString(36)+Math.random().toString(36).slice(2, 6);
const sleep = ms => new Promise(r => setTimeout(r, ms)), esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem('korkep.'+k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('korkep.'+k, JSON.stringify(v)); } catch {} } };

/* ---------- tárolás: minden a telefonon marad (IndexedDB) ---------- */
let dbp; const db = () => dbp ??= new Promise((ok, no) => { const r = indexedDB.open('korkep', 1);
  r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('tours', { keyPath: 'id' }); d.createObjectStore('points', { keyPath: 'id' }).createIndex('tour', 'tour'); d.createObjectStore('shots', { keyPath: 'key' }).createIndex('point', 'point'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = async (st, mode, f) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction(st, mode), q = f(t.objectStore(st)); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error||new Error('Betelt a tárhely')); }); };
const DB = { put: (s, v) => tx(s, 'readwrite', o => o.put(v)), get: (s, k) => tx(s, 'readonly', o => o.get(k)), all: s => tx(s, 'readonly', o => o.getAll()), del: (s, k) => tx(s, 'readwrite', o => o.delete(k)), by: (s, i, k) => tx(s, 'readonly', o => o.index(i).getAll(k)) };
const pointsOf = async t => (await DB.by('points', 'tour', t)).sort((a, b) => a.created-b.created);
const shotsOf = async p => (await DB.by('shots', 'point', p)).sort((a, b) => a.n-b.n);
async function delPoint(p) { for (const s of await shotsOf(p.id)) await DB.del('shots', s.key); await DB.del('points', p.id); for (const q of await pointsOf(p.tour)) if ((q.links||[]).some(l => l.to === p.id)) { q.links = q.links.filter(l => l.to !== p.id); await DB.put('points', q); } }

/* ---------- képernyők ---------- */
let urls = []; const url = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
let route = { s: 'home' }, viewer = null;
const screens = ['home', 'tour', 'cap', 'work', 'view', 'plan', 'house'], show = id => screens.forEach(s => $('#'+s).hidden = s !== id);
async function go(r, replace) { history[replace ? 'replaceState' : 'pushState'](r, ''); await render(r); }
async function render(r) {
  route = r||{ s: 'home' }; if (viewer) { viewer.destroy(); viewer = null; } const old = urls; urls = []; setTimeout(() => old.forEach(u => URL.revokeObjectURL(u)), 500);
  if (route.s === 'tour') return drawTour(route.t); if (route.s === 'view') return drawView(route); if (route.s === 'plan') return drawPlan(route); if (route.s === 'house') return drawHouse(route); return drawHome();
}
addEventListener('popstate', async e => {
  if (C) { history.pushState({ s: 'cap' }, ''); leaveCap(); return; }
  if (!$('#work').hidden) { history.pushState({ s: 'work' }, ''); return; }
  let r = e.state||{ s: 'home' }; if (r.s === 'cap' || r.s === 'work') r = r.t ? { s: 'tour', t: r.t } : { s: 'home' }; await render(r);
});
const back = () => history.back();
document.querySelectorAll('[data-back]').forEach(b => b.onclick = back);

function toast(t) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => e.hidden = true, 3600); }
function ask(title, body, acts, onopen) {   // saját párbeszédablak; acts: [érték, felirat, osztály]
  return new Promise(ok => { const d = $('#dlg'), f = $('#dform');
    f.innerHTML = `<h2>${esc(title)}</h2>${body||''}<div class="acts">${acts.map(a => `<button class="btn ${a[2]||''}" value="${a[0]}">${esc(a[1])}</button>`).join('')}</div>`;
    d.returnValue = ''; d.onclose = () => ok({ v: d.returnValue, f: new FormData(f) }); d.onclick = e => { if (e.target === d) d.close(''); }; d.showModal(); if (onopen) onopen(f); });
}

async function drawHome() {
  show('home'); const ts = (await DB.all('tours')).sort((a, b) => b.created-a.created), out = []; $('#how').hidden = ts.length > 0;
  for (const t of ts) { const ps = await pointsOf(t.id), p = ps.find(x => x.thumb), n = ps.filter(x => x.pano).length, un = ps.length-n;
    out.push(`<button class="place" data-t="${t.id}">${p ? `<img class="strip" alt="" src="${url(p.thumb)}">` : '<span class="strip"></span>'}<b>${esc(t.name)}</b><small>${n} állópont${un ? `, ${un} befejezetlen` : ''}</small></button>`); }
  $('#places').innerHTML = out.join(''); $('#places').hidden = !ts.length; $('#places').querySelectorAll('button').forEach(b => b.onclick = () => go({ s: 'tour', t: b.dataset.t }));
}
async function drawTour(id) {
  const t = await DB.get('tours', id); if (!t) return go({ s: 'home' }, true); show('tour'); const ps = await pointsOf(id);
  $('#tname').value = t.name; $('#tname').onchange = async e => { t.name = e.target.value.trim()||t.name; e.target.value = t.name; await DB.put('tours', t); };
  const done = ps.filter(p => p.pano); $('#walkin').disabled = !done.length; $('#walkin').onclick = () => go({ s: 'view', t: id, p: done[0].id }); $('#addp').onclick = () => newPoint(t, ps);
  const plans = ps.filter(p => calc(p)).length;
  $('#pts').innerHTML = (plans ? `<button class="btn" id="hsb"><svg class="i" viewBox="0 0 24 24"><path d="M4 4h16v16H4zM4 12h7M11 4v5M11 15v5"/></svg>Ház alaprajza (${plans} szoba)</button>` : '')+(ps.map(p => `<article class="pt" data-p="${p.id}"><button class="im" aria-label="${esc(p.name)} megnyitása">${p.thumb ? `<img class="strip" alt="" src="${url(p.thumb)}">` : '<span class="strip"></span>'}<span>${p.pano ? (p.links||[]).length ? (p.links||[]).map(l => '→ '+esc((ps.find(q => q.id === l.to)||{}).name||'')).join('  ') : ps.length > 1 ? 'A bejáráshoz még nincs nyíl' : 'Megnyitás' : 'Befejezetlen – folytatás'}</span></button><div class="row"><input value="${esc(p.name)}" aria-label="Az állópont neve" maxlength="40"><button class="ib" aria-label="${esc(p.name)} műveletei"><svg class="i" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></svg></button></div></article>`).join('') || '<p class="note">Itt még nincs állópont. Koppints az „Új állópont” gombra, és kezdheted a fotózást.</p>'); if (plans) $('#hsb').onclick = () => go({ s: 'house', t: id });
  for (const el of $('#pts').querySelectorAll('article')) { const p = ps.find(x => x.id === el.dataset.p), [im, mb] = el.querySelectorAll('button');
    im.onclick = () => p.pano ? go({ s: 'view', t: id, p: p.id }) : resume(t, p);
    el.querySelector('input').onchange = async e => { p.name = e.target.value.trim()||p.name; e.target.value = p.name; await DB.put('points', p); drawTour(id); };
    mb.onclick = () => pointMenu(t, p); }
  $('#tmenu').onclick = () => tourMenu(t, done);
}
async function pointMenu(t, p) {
  const sh = await shotsOf(p.id), r = await ask(p.name, '', [...(p.pano ? [['plan', p.room ? 'Alaprajz és méretek' : 'Méretek felvétele, alaprajz', 'main'], ['jpg', '360°-os kép mentése (JPG)']] : []), ...(sh.length > 2 ? [['again', 'Összerakás újra a nyers képekből'], ['zip', `Nyers képek mentése vagy küldése (${sh.length} kép)`]] : []), ...(p.pano && sh.length ? [['free', 'Nyers képek törlése (helyet szabadít fel)']] : []), ['del', 'Állópont törlése', 'bad'], ['', 'Mégse']]);
  if (r.v === 'plan') measure(t.id, p);
  if (r.v === 'jpg') save(p.pano, `${fname(t.name)} - ${fname(p.name)} 360.jpg`);
  if (r.v === 'again') { await process(t, p); go({ s: 'tour', t: t.id }, true); }
  if (r.v === 'zip') { const z = await zip([...sh.map(s => [`${String(s.n).padStart(2, '0')}.jpg`, s.blob]), ['meta.json', new Blob([JSON.stringify({ app: 2, camKey: p.camKey, room: p.room, yaw0: p.yaw0, fRel: p.fRel, info: p.info, ua: navigator.userAgent, shots: sh.map(s => ({ file: `${String(s.n).padStart(2, '0')}.jpg`, R: s.R, tgt: s.tgt, brk: s.brk })) })])]]), nm = `${fname(p.name)} nyers`, k = calc(p); save(z, nm+'.zip', { blob: await rawPage(p.name, nm+'.zip', z, k && Plan.svg(k.r, k.s), sh.length), name: nm+'.html' }); }
  if (r.v === 'free') { for (const s of sh) await DB.del('shots', s.key); toast('A nyers képek törölve, a kész körkép megmaradt.'); }
  if (r.v === 'del' && (await ask('Törlöd ezt az állópontot?', `<p>${esc(p.name)} és a képei végleg törlődnek.</p>`, [['y', 'Törlés', 'bad'], ['', 'Megtartom']])).v === 'y') { await delPoint(p); drawTour(t.id); }
}
async function tourMenu(t, done) {
  const est = await (navigator.storage?.estimate?.()||Promise.resolve(null)).catch?.(() => null);
  const r = await ask(t.name, est && est.usage ? `<p class="meta">Az app összesen ${Math.round(est.usage/1048576)} MB-ot foglal a telefonon.</p>` : '', [...(done.length ? [['share', 'Megosztás egy fájlban', 'main']] : []), ['del', 'Hely törlése', 'bad'], ['', 'Mégse']]);
  if (r.v === 'share') shareTour(t, done);
  if (r.v === 'del' && (await ask('Törlöd ezt a helyet?', `<p>${esc(t.name)} minden állópontja és képe végleg törlődik.</p>`, [['y', 'Törlés', 'bad'], ['', 'Megtartom']])).v === 'y') { for (const p of await pointsOf(t.id)) await delPoint(p); await DB.del('tours', t.id); go({ s: 'home' }, true); }
}
$('#new').onclick = async () => {
  const r = await ask('Új hely', '<label>Mi a neve?<input type="text" name="n" maxlength="60" placeholder="Például: Udvar" autocomplete="off"></label>', [['ok', 'Tovább', 'main'], ['', 'Mégse']], f => f.querySelector('input').focus()); if (r.v !== 'ok') return;
  const t = { id: uid(), name: (r.f.get('n')||'').trim()||'Új hely', created: Date.now() }; await DB.put('tours', t); navigator.storage?.persist?.(); await go({ s: 'tour', t: t.id }); newPoint(t, []);
};

/* ---------- mentés, megosztás ---------- */
const fname = s => s.replace(/[^\p{L}\p{N} ._-]/gu, '').trim()||'korkep';
async function save(blob, name, alt) {      // alt: ha a fájltípust a Chrome nem engedi megosztani (például ZIP), ezt adja át helyette
  const f = new File([blob], name, { type: blob.type||'application/octet-stream' }), g = alt ? new File([alt.blob], alt.name, { type: alt.blob.type }) : f, can = /\.(html|jpe?g|png|pdf|txt)$/i.test(g.name) && navigator.canShare && navigator.canShare({ files: [g] });
  const r = await ask('Elkészült a fájl', `<p>${esc(name)}<br><span class="meta">${(blob.size/1048576).toFixed(1)} MB</span></p>`, [...(can ? [['s', 'Megosztás (Drive, Gmail…)', 'main']] : []), ['d', 'Letöltés a telefonra'], ['', 'Bezárás']]);
  if (r.v === 's') { try { await navigator.share({ files: [g], title: g.name }); } catch (e) { if (e.name !== 'AbortError') { dl(f); toast('A megosztás nem sikerült, ezért letöltöttem a Letöltések mappába.'); } } } if (r.v === 'd') dl(f);
}
async function rawPage(title, file, blob, svg, n) {   // megosztható csomag: egy weblap, benne az alaprajz és a teljes ZIP
  const b64 = await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result.split(',')[1]); f.onerror = () => no(f.error); f.readAsDataURL(blob); });
  return new Blob([`<!doctype html><html lang="hu"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>body{font:17px/1.5 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:20px;background:#fff;color:#13231c}svg{width:100%;height:auto}a{display:inline-block;background:#d94403;color:#fff;padding:14px 20px;border-radius:12px;text-decoration:none;font-weight:700}</style><h1>${esc(title)}</h1><p>${n} nyers kép és a bejelölt méretek, a Körkép appból.</p><p><a id="a" download="${esc(file)}">ZIP mentése</a></p>${svg||''}<script type="text/plain" id="korkep-zip">${b64}<\/script><script>const s=atob(document.getElementById('korkep-zip').textContent),u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);document.getElementById('a').href=URL.createObjectURL(new Blob([u],{type:'application/zip'}));<\/script></html>`], { type: 'text/html' });
}
function dl(f) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); toast('A Letöltések mappába kerül.'); }
const crcT = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n&1 ? 0xedb88320^(n>>>1) : n>>>1; return n>>>0; });
async function zip(files) {              // tömörítés nélküli ZIP
  const out = [], dir = []; let off = 0;
  for (const [n, b] of files) { const d = new Uint8Array(await b.arrayBuffer()), nm = new TextEncoder().encode(n); let c = ~0; for (let i = 0; i < d.length; i++) c = crcT[(c^d[i])&255]^(c>>>8); c = ~c>>>0;
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(12, 0x21, true); h.setUint32(14, c, true); h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, nm.length, true);
    const e = new DataView(new ArrayBuffer(46)); e.setUint32(0, 0x02014b50, true); e.setUint16(4, 20, true); e.setUint16(6, 20, true); e.setUint16(8, 0x800, true); e.setUint16(14, 0x21, true); e.setUint32(16, c, true); e.setUint32(20, d.length, true); e.setUint32(24, d.length, true); e.setUint16(28, nm.length, true); e.setUint32(42, off, true);
    out.push(h.buffer, nm, d); dir.push(e.buffer, nm); off += 30+nm.length+d.length; }
  const ds = dir.reduce((s, x) => s+x.byteLength, 0), e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, ds, true); e.setUint32(16, off, true);
  return new Blob([...out, ...dir, e.buffer], { type: 'application/zip' });
}
function withXmp(jpg, w) {               // ettől ismeri fel a Google Fotók és a többi néző 360°-os képként
  const x = `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:GPano="http://ns.google.com/photos/1.0/panorama/" GPano:UsePanoramaViewer="True" GPano:ProjectionType="equirectangular" GPano:FullPanoWidthPixels="${w}" GPano:FullPanoHeightPixels="${w/2}" GPano:CroppedAreaImageWidthPixels="${w}" GPano:CroppedAreaImageHeightPixels="${w/2}" GPano:CroppedAreaLeftPixels="0" GPano:CroppedAreaTopPixels="0"/></rdf:RDF></x:xmpmeta>`;
  const b = new TextEncoder().encode(x), n = b.length+2; return new Blob([jpg.slice(0, 2), new Uint8Array([255, 225, n>>8, n&255]), b, jpg.slice(2)], { type: 'image/jpeg' });
}
const dataUrl = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
async function shareTour(t, ps) {        // önálló, internet nélkül is megnyitható fájl
  toast('Készítem a fájlt…'); const list = [];
  for (const p of ps) { const b = await createImageBitmap(p.pano), w = Math.min(4096, b.width), c = document.createElement('canvas'); c.width = w; c.height = w/2; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(b, 0, 0, w, w/2); b.close();
    list.push({ id: p.id, name: p.name, links: (p.links||[]).filter(l => ps.some(q => q.id === l.to)), yaw0: p.yaw0||0, pano: await dataUrl(await new Promise(r => c.toBlob(r, 'image/jpeg', .84))) }); c.width = 0; }
  const js = (await (await fetch('viewer.js')).text()).replace(/<\/script/gi, '<\\/script');
  const html = `<!DOCTYPE html><html lang="hu"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(t.name)}</title><style>html,body{margin:0;height:100%;background:#0c1512}#p{height:100dvh}#n{position:fixed;left:12px;top:12px;background:rgba(10,20,16,.78);color:#fff;font:600 17px/1.3 system-ui,sans-serif;padding:10px 14px;border-radius:10px;max-width:80vw}</style></head><body><div id="p"></div><div id="n"></div><script>${js}<\/script><script>{const P=${JSON.stringify(list).replace(/</g, '\\u003c')},N=${JSON.stringify(t.name).replace(/</g, '\\u003c')};const s=document.createElement('style');s.textContent=PanoViewer.css;document.head.append(s);const v=new PanoViewer(document.getElementById('p'),{onpoint:p=>document.getElementById('n').textContent=P.length>1?N+' – '+p.name:N});v.open(P,P[0].id)}<\/script></body></html>`;
  save(new Blob([html], { type: 'text/html' }), `${fname(t.name)} bejaras.html`);
}

/* ---------- nézőke ---------- */
{ const s = document.createElement('style'); s.textContent = PanoViewer.css; document.head.append(s); }
async function drawView(r) {
  const t = await DB.get('tours', r.t), ps = (await pointsOf(r.t)).filter(p => p.pano); if (!t || !ps.length) return go({ s: 'home' }, true); show('view'); $('#ov').innerHTML = ''; $('#cross').classList.remove('fine'); $('#vpanel').hidden = $('#cross').hidden = true; $('#vbar').hidden = $('#chips').hidden = false;
  let editing = false; const v = viewer = new PanoViewer($('#pano'), { editing: () => editing,
    onpoint: p => { $('#vname').textContent = p.name; $('#chips').hidden = editing || ps.length < 2; $('#chips').querySelectorAll('button').forEach(b => b.setAttribute('aria-current', b.dataset.p === p.id)); },
    onlink: async l => { const to = ps.find(p => p.id === l.to); if ((await ask('Törlöd ezt a nyilat?', `<p>Innen nem lehet majd átlépni ide: ${esc(to.name)}.</p>`, [['y', 'Nyíl törlése', 'bad'], ['', 'Megtartom']])).v !== 'y') return; v.cur.links = v.cur.links.filter(x => x !== l); await DB.put('points', v.cur); v.drawLinks(); } });
  $('#chips').innerHTML = ps.map(p => `<button data-p="${p.id}">${esc(p.name)}</button>`).join(''); $('#chips').querySelectorAll('button').forEach(b => b.onclick = () => v.jump(b.dataset.p));
  $('#vg').setAttribute('aria-pressed', false); $('#vg').onclick = async () => { const want = !v.gyro, on = await v.setGyro(want); if (want && !on) toast('Ez az eszköz nem ad mozgásadatot, húzással tudsz körbenézni.'); $('#vg').setAttribute('aria-pressed', v.gyro); };
  $('#vp').onclick = () => { v.planet(); $('#vg').setAttribute('aria-pressed', false); };
  const panel = (h, f) => { const e = $('#vpanel'); e.hidden = !h; $('#vbar').hidden = !!h; $('#chips').hidden = !!h || ps.length < 2; if (h) { e.innerHTML = h; f(e); } };
  const edit = () => { editing = true; $('#cross').hidden = true; panel(`<h2>Nyilak innen: ${esc(v.cur.name)}</h2><p>${ps.length > 1 ? 'Meglévő nyíl törléséhez koppints a nyílra.' : 'Nyilat akkor tehetsz le, ha a helynek legalább két állópontja van.'}</p><div class="row">${ps.length > 1 ? '<button class="btn" id="la" style="flex:1">Új nyíl</button>' : ''}<button class="btn main" id="ld" style="flex:1">Kész</button></div>`, e => { e.querySelector('#ld').onclick = () => { editing = false; panel(''); }; const a = e.querySelector('#la'); if (a) a.onclick = add; }); };
  const aim = (from, to, txt, next) => { $('#cross').hidden = false; panel(`<p><b>${txt}</b></p><div class="row"><button class="btn" id="lc" style="flex:1">Mégse</button><button class="btn main" id="lo" style="flex:1">Ide teszem</button></div>`, e => { e.querySelector('#lc').onclick = edit; e.querySelector('#lo').onclick = async () => { from.links = [...(from.links||[]).filter(l => l.to !== to.id), { to: to.id, yaw: v.heading() }]; await DB.put('points', from); v.drawLinks(); next(); }; }); };
  const add = async () => { const a = v.cur, r = await ask('Hová vezessen a nyíl?', '', [...ps.filter(p => p !== a).map(p => [p.id, p.name]), ['', 'Mégse']]); const b = ps.find(p => p.id === r.v); if (!b) return;
    aim(a, b, `Forgasd a képet úgy, hogy a célkereszt arra mutasson, amerre ez van: ${esc(b.name)}.`, async () => { if ((b.links||[]).some(l => l.to === a.id)) return edit(); await v.open(ps, b.id); $('#chips').hidden = true; aim(b, a, `Most innen visszafelé: merre van ez: ${esc(a.name)}?`, edit); }); };
  $('#vl').onclick = edit; $('#vm').onclick = () => measure(r.t, v.cur);
  if (r.act) { const p = ps.find(x => x.id === r.p); $('#chips').hidden = true; r.p = p.id; }
  try { await v.open(ps, r.p); } catch (e) { toast('Nem sikerült megnyitni: '+e.message); }
  if (r.act) return marking(v, v.cur, r, panel);
  if (r.fresh) { const p = ps.find(x => x.id === r.p); panel(`<h2>Elkészült: ${esc(p.name)}</h2><p>${p.info.linked < p.info.n*.5 ? 'A képek jó részét csak a mozgásérzékelő alapján tudtam elhelyezni (kevés volt rajtuk a részlet), ezért itt-ott lehet elcsúszás.' : 'Húzd az ujjad a képen, és nézz körbe.'} Nagyobb térnél menj tovább a következő pontra.</p><div class="row"><button class="btn" id="fe" style="flex:1">Kész vagyok</button><button class="btn main" id="fn" style="flex:1">Következő állópont</button></div>`, e => { e.querySelector('#fe').onclick = () => { route.fresh = 0; history.replaceState(route, ''); panel(''); }; e.querySelector('#fn').onclick = () => nextPoint(t, p); }); }
}

/* ---------- méretek: sarkok, ajtók, ablakok bejelölése a körképen; alaprajz ---------- */
const rid = () => Math.random().toString(36).slice(2, 8), cm = v => Math.round(v)+' cm';
function calc(p) { const R = p.room; if (!R || R.corners.length < 3) return null; const c = [...R.corners].sort((a, b) => wrap(a.yaw)-wrap(b.yaw)), keys = c.map((x, i) => x.id+'-'+c[(i+1)%c.length].id), r = { ...R, name: p.name, corners: c, tape: keys.map(k => (R.tapes||{})[k]||0), box: (R.box||[]).map(b => ({ ...b, wall: keys.indexOf(b.key) })) }, s = Plan.solve(r); return s && { r, s, keys }; }
async function heights(p, err) {
  const R = p.room||{ corners: [], tapes: {}, open: [] }, a = await ask('Két magasság kell', `${err ? `<p class="wn" style="padding:0">${err}</p>` : ''}<label>Belmagasság (cm)<input type="text" inputmode="decimal" name="c" value="${R.ceil||''}" placeholder="például 291" autocomplete="off"></label><label>Milyen magasan volt a kamera lencséje? (cm)<input type="text" inputmode="decimal" name="k" value="${R.cam||store.get('camh', '')}" placeholder="például 134" autocomplete="off"></label><p class="meta">Ezekből számolja az app a távolságokat. Ha a mennyezet nem egyforma magas, az átlagát írd be.</p>`, [['ok', 'Tovább', 'main'], ['', 'Mégse']]); if (a.v !== 'ok') return false;
  const n = k => parseFloat(String(a.f.get(k)).replace(',', '.')), c = n('c'), k = n('k'); if (!(k > 30 && c > k+30 && c < 2000)) return heights(p, 'Centiméterben írd be, és a belmagasság legyen nagyobb a kameráénál.');
  store.set('camh', k); p.room = { ...R, ceil: c, cam: k }; await DB.put('points', p); return true;
}
async function bulge(p, b, err) {              // kémény, pillér: csak szalagos méretekből, a fal hossza és a sarkok nem változnak
  const c = calc(p), v = k => b && b[k] != null && b[k] === b[k] ? b[k] : '', L = i => String.fromCharCode(65+i), f = (k, t, h) => `<label>${t}<input type="text" inputmode="decimal" name="${k}" value="${v(k)}" placeholder="például ${h}" autocomplete="off"></label>`;
  const a = await ask('Kiálló rész a falon', `${err ? `<p class="wn" style="padding:0">${err}</p>` : ''}<label>Mi ez?<select name="type"><option value="chimney">Kémény</option><option value="pillar" ${b && b.type === 'pillar' ? 'selected' : ''}>Pillér vagy más kiálló rész</option></select></label><label>Melyik falon van?<select name="key">${c.keys.map((k, i) => `<option value="${k}" ${b && b.key === k ? 'selected' : ''}>${L(i)} fal, ${cm(c.s.len[i])}</option>`).join('')}</select></label>${f('left', 'A fal bal sarkától a kiálló rész széléig (cm)', 120)}${f('w', 'Szélessége a fal mentén (cm)', 45)}${f('d', 'Ennyire áll ki a falból (cm)', 40)}<p class="meta">A bal sarkot úgy értsd, hogy a szobában állsz, szemben a fallal.</p>`, [['ok', 'Mentés', 'main'], ['', 'Mégse']]); if (a.v !== 'ok') return false;
  const n = k => parseFloat(String(a.f.get(k)).replace(',', '.')), q = { id: b && b.id || uid(), type: a.f.get('type'), key: a.f.get('key'), left: n('left'), w: n('w'), d: n('d') }, l = c.s.len[c.keys.indexOf(q.key)];
  if (!(q.left >= 0 && q.w > 2 && q.d > 1)) return bulge(p, q, 'Mindhárom méretet centiméterben írd be. Ha a sarokban kezdődik, az első 0.');
  if (q.left+q.w > l+3) return bulge(p, q, `Ez nem fér rá a falra: a széle ${cm(q.left+q.w)}-nél lenne, a fal csak ${cm(l)}.`);
  p.room.box = [...(p.room.box||[]).filter(x => x.id !== q.id), q]; await DB.put('points', p); return true;
}
async function measure(t, p) { if (!p.room && !await heights(p)) return; go(calc(p) ? { s: 'plan', t, p: p.id } : { s: 'view', t, p: p.id, act: 'corners' }); }
function marking(v, p, rt, panel) {       // a célkeresztet húzod a pontra: így pontosabb, mint ujjal rábökni
  const R = p.room, ov = $('#ov'), X = $('#cross'); let a = null; X.classList.add('fine'); X.hidden = false; v.spin = false; if (!R) return history.back();
  const done0 = calc(p)||{ s: { X: [] } }, unit = q => { const l = Math.hypot(...q); return q.map(x => x/l); }, at = q => v.screen(unit([q[0], q[1], q[2]-R.cam])), seg = (q, w) => { let o = '', pen = false; for (let i = 0; i <= 32; i++) { const k = i/32, z = at([0, 1, 2].map(j => q[j]+(w[j]-q[j])*k)); o += z ? `${pen ? 'L' : 'M'}${z[0].toFixed(1)} ${z[1].toFixed(1)}` : ''; pen = !!z; } return o; };
  const here = () => ({ yaw: v.heading(), pitch: M.pitchOf(v.matrix()) }), save = () => DB.put('points', p), done = () => { X.classList.remove('fine'); ov.innerHTML = ''; v.opt.onframe = null; if (rt.act === 'corners' && !rt.back) go({ s: 'plan', t: rt.t, p: p.id }, true); else history.back(); };
  const raw = () => [...R.corners].sort((a, b) => wrap(a.yaw)-wrap(b.yaw)).filter(c => Plan.ok(c, R)).map(c => { const d = Plan.reach(c, R).d, y = c.yaw*D2R; return [Math.sin(y)*d, Math.cos(y)*d]; });
  v.opt.onframe = () => { const s = rt.act === 'corners' ? raw() : done0.s.X, n = s.length; let o = '';
    if (n > 1) { let up = '', dn = '', ve = ''; for (let i = 0; i < (n > 2 ? n : n-1); i++) { const q = s[i], w = s[(i+1)%n]; up += seg([...q, R.ceil], [...w, R.ceil]); dn += seg([...q, 0], [...w, 0]); } s.forEach(q => ve += seg([...q, 0], [...q, R.ceil])); o += `<path d="${dn}${ve}" class="o2"/><path d="${up}" class="o1"/>`; }
    if (rt.act === 'corners') [...R.corners].sort((a, b) => wrap(a.yaw)-wrap(b.yaw)).forEach((c, i) => { const z = v.screen(M.dirOf(c.yaw, c.pitch)); if (z) o += `<circle cx="${z[0]}" cy="${z[1]}" r="5" class="o3"/><text x="${z[0]}" y="${z[1]-14}">${i+1}</text>`; });
    if (rt.act === 'tape' && a) { const h = here(), b = Plan.point3(R, s, h.yaw, h.pitch); if (b) { o += `<path d="${seg(a.p, b.p)}" class="o4"/>`; const z = at(a.p); if (z) o += `<circle cx="${z[0]}" cy="${z[1]}" r="6" class="o3"/>`; const L = Math.hypot(...a.p.map((x, i) => x-b.p[i])), e = $('#mlen'); if (e) e.textContent = '≈ '+cm(L); } }
    if ((rt.act === 'door' || rt.act === 'window') && a != null) { const w = Plan.hitWall(s, a); if (w) o += `<path d="${seg([...w.p, 0], [...w.p, R.ceil])}" class="o4"/>`; }
    ov.innerHTML = o; };
  v.go({ fov: 60 });
  const corners = () => panel(`<h2>Sarkok: ${R.corners.length} megjelölve</h2><p>Húzd a képet úgy, hogy a célkereszt közepe pontosan a <b>mennyezet sarkán</b> legyen. Két ujjal közelíthetsz. A sorrend mindegy, a letört saroknál mindkét élét jelöld meg.</p><div class="row"><button class="btn" id="mu" style="flex:1" ${R.corners.length ? '' : 'disabled'}>Vissza</button><button class="btn main" id="ma" style="flex:1.4">Sarok ide</button><button class="btn" id="mk" style="flex:1" ${raw().length > 2 ? '' : 'disabled'}>Kész</button></div>`, e => {
    e.querySelector('#ma').onclick = async () => { const h = here(); if (!Plan.ok(h, R)) return toast('Ide nem kerülhet sarok. A mennyezet vagy a padló egyik sarkát keresd.'); h.floor = h.pitch < 0; const old = R.corners.find(c => Math.abs(wrap(c.yaw-h.yaw)) < 1.2); if (old) { Object.assign(old, h); toast('A közeli sarkot ide igazítottam.'); } else R.corners.push({ id: rid(), ...h }); navigator.vibrate?.(25); await save(); corners(); };
    e.querySelector('#mu').onclick = async () => { R.corners.pop(); await save(); corners(); }; e.querySelector('#mk').onclick = done; });
  const open = () => { const nm = rt.act === 'door' ? 'ajtó' : 'ablak', g = rt.act === 'door' ? 'Az ajtó' : 'Az ablak'; panel(`<p><b>${g} ${a == null ? 'bal' : 'jobb'} szélére</b> húzd a célkeresztet. ${rt.act === 'door' ? 'A tok belső éle számít, ahol az átjáró kezdődik. Ha az ajtólap eltakarja, jelöld a tok külső szélét: a pontos szélességet utána beírhatod.' : 'A falnyílás széle számít, ahol a fal síkja megtörik, nem a beljebb ülő ablakkeret. A magasság mindegy.'}</p><div class="row"><button class="btn" id="mc" style="flex:1">Mégse</button><button class="btn main" id="mo" style="flex:1.4">Ez az ${nm} ${a == null ? 'bal' : 'jobb'} széle</button></div>`, e => { e.querySelector('#mc').onclick = done; e.querySelector('#mo').onclick = async () => { const y = here().yaw; if (a == null) { a = y; return open(); } if (Math.abs(wrap(y-a)) < 1) return toast('A két széle túl közel van egymáshoz.'); (R.open ??= []).push({ id: rid(), type: rt.act, a, b: y }); await save(); done(); }; }); };
  const tape = () => panel(`<p>${a ? 'Húzd a célkeresztet a <b>végpontra</b>.' : 'Húzd a célkeresztet a <b>kezdőpontra</b>.'} Falon, padlón és mennyezeten mér, bútoron nem.</p>${a ? '<h2 id="mlen">≈</h2>' : ''}<div class="row"><button class="btn" id="mc" style="flex:1">Bezárás</button><button class="btn main" id="mo" style="flex:1.4">${a ? 'Új mérés' : 'Innen mérek'}</button></div>`, e => { e.querySelector('#mc').onclick = done; e.querySelector('#mo').onclick = () => { if (a) a = null; else { const h = here(), c = calc(p); a = c && Plan.point3(c.r, c.s.X, h.yaw, h.pitch); if (!a) toast('Ebbe az irányba nem találok falat.'); } tape(); }; });
  ({ corners, door: open, window: open, tape })[rt.act]();
}
const SWING = [['', 'Merre nyílik? (bentről nézve)'], ['il', 'Ebbe a szobába nyílik, pánt balra'], ['ir', 'Ebbe a szobába nyílik, pánt jobbra'], ['ol', 'Kifelé nyílik, pánt balra'], ['or', 'Kifelé nyílik, pánt jobbra'], ['x', 'Nincs ajtólap, csak átjáró']], FLIP = { il: 'or', ir: 'ol', ol: 'ir', or: 'il', x: 'x', '': '' };
async function mirror(tid, pid, o) {       // a közös ajtó a másik szobából nézve tükörképben ugyanaz
  const t = await DB.get('tours', tid); for (const l of (t && t.house && t.house.links)||[]) for (const [a, b] of [[l.a, l.b], [l.b, l.a]]) if (a.p === pid && a.o === o.id) { const q = await DB.get('points', b.p), d = q && q.room && (q.room.open||[]).find(x => x.id === b.o); if (d) { d.swing = FLIP[o.swing||'']; await DB.put('points', q); } }
}
async function saveSvg(x, name) {
  const [w, h] = x.match(/viewBox="0 0 ([\d.]+) ([\d.]+)/).slice(1).map(Number), im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(x.replace('<svg ', `<svg width="${w}" height="${h}" `)); await im.decode();
  const cv = document.createElement('canvas'), z = 2800/Math.max(w, h); cv.width = w*z; cv.height = h*z; cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height); save(await new Promise(q => cv.toBlob(q, 'image/png')), name);
}
async function drawPlan(rt) {
  const p = await DB.get('points', rt.p), c = p && calc(p); if (!c) return go({ s: 'tour', t: rt.t }, true); show('plan'); $('#plname').textContent = p.name; const act = a => go({ s: 'view', t: rt.t, p: p.id, act: a, back: 1 });
  const L = i => String.fromCharCode(65+i), note = (s, i) => s.warn[i] ? `A többi adat szerint kb. ${Math.round(s.tape[i]+s.warn[i])} cm lenne. Mérd meg újra, vagy igazítsd meg a sarkot.` : '';
  const paint = () => { const k = calc(p); $('#pls').innerHTML = Plan.svg(k.r, k.s, { letters: 1 }); k.s.tape.forEach((_, i) => { const e = $('#w'+i); if (e) { e.textContent = note(k.s, i); e.hidden = !e.textContent; } });
    { const e = $('#plf'), f = k.s.camFit, d = Math.round(Math.abs(1/(1+k.s.scale)-1)*100); e.hidden = !(f > 60 && f < 230); if (!e.hidden) e.textContent = `A fotó minden falat kb. ${d}%-kal ${k.s.scale < 0 ? 'nagyobbnak' : 'kisebbnek'} mutat, mert a telefon dőlésérzékelője vagy a beírt kameramagasság (${cm(k.r.cam)}) kicsit téved. Ez a rajzot nem rontja el: az app a szalagos méretekhez igazítja a fotót is.`; }
    for (const q of k.s.open) { const e = $('#o'+q.id), d = q.tape-q.photo; if (e) e.hidden = !(q.tape && !k.s.warn.some(Boolean) && Math.abs(d) > Math.max(q.type === 'door' ? 13 : 8, q.photo*.05)); } return k; };
  $('#plw').innerHTML = c.s.photo.map((d, i) => `<label class="wl"><b>${L(i)}</b><span>a fotó szerint ${cm(d)}</span><input type="text" inputmode="decimal" data-k="${c.keys[i]}" value="${c.r.tape[i]||''}" placeholder="szalag" autocomplete="off" aria-label="${L(i)} fal szalaggal mért hossza centiméterben"><i>cm</i></label><p class="wn" id="w${i}" hidden></p>`).join('');
  $('#plw').querySelectorAll('input').forEach(e => e.onchange = async () => { const x = parseFloat(e.value.replace(',', '.')); (p.room.tapes ??= {})[e.dataset.k] = x > 5 && x < 10000 ? x : 0; if (!(x > 5)) e.value = ''; await DB.put('points', p); paint(); });
  const k = calc(p), ops = p.room.open||[]; $('#plo').innerHTML = !ops.length ? '' : '<h2>Ajtók, ablakok</h2><p class="meta">Ajtónál az átjáró szélességét írd be, a tokon belül: a 70-es ajtónál ez 70.</p>'+ops.map(o => { const q = k.s.open.find(z => z.id === o.id), n = o.type === 'door' ? 'Ajtó' : 'Ablak'; return `<div class="wl op"><span>${n}${q ? `, ${L(q.wall)} fal<br><small>a fotó szerint ${cm(q.photo)}</small>` : ''}</span><input type="text" inputmode="decimal" data-o="${o.id}" value="${o.w||''}" placeholder="szalag" autocomplete="off" aria-label="${n} mért szélessége centiméterben"><i>cm</i><button class="ib" data-o="${o.id}" aria-label="${n} törlése"><svg class="i" viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button></div><p class="wn" id="o${o.id}" style="padding-left:0" hidden>Ez messze van attól, amit a fotó mutat. Nem írtad el?</p>${o.type === 'door' ? `<select class="sw" data-s="${o.id}" aria-label="Merre nyílik az ajtó">${SWING.map(([v, x]) => `<option value="${v}" ${v === (o.swing||'') ? 'selected' : ''}>${x}</option>`).join('')}</select>` : ''}`; }).join('');
  $('#plo').querySelectorAll('select').forEach(e => e.onchange = async () => { const o = p.room.open.find(o => o.id === e.dataset.s); o.swing = e.value; await DB.put('points', p); await mirror(rt.t, p.id, o); paint(); });
  $('#plo').querySelectorAll('button').forEach(b => b.onclick = async () => { p.room.open = p.room.open.filter(o => o.id !== b.dataset.o); await DB.put('points', p); drawPlan(rt); });
  $('#plo').querySelectorAll('input').forEach(e => e.onchange = async () => { const x = parseFloat(e.value.replace(',', '.')), o = p.room.open.find(o => o.id === e.dataset.o); o.w = x > 5 && x < 2000 ? x : 0; if (!o.w) e.value = ''; await DB.put('points', p); paint(); }); paint();
  const bx = (p.room.box||[]).filter(b => c.keys.includes(b.key)); $('#plk').innerHTML = !bx.length ? '' : '<h2>Kiálló részek</h2>'+bx.map(b => `<div class="wl op bx"><span>${b.type === 'chimney' ? 'Kémény' : 'Kiálló rész'}, ${L(c.keys.indexOf(b.key))} fal<br><small>${Math.round(b.w)} × ${Math.round(b.d)} cm, a bal saroktól ${cm(b.left)}</small></span><button class="btn" data-e="${b.id}">Javítás</button><button class="ib" data-b="${b.id}" aria-label="Kiálló rész törlése"><svg class="i" viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button></div>`).join('');
  $('#plk').querySelectorAll('[data-b]').forEach(e => e.onclick = async () => { p.room.box = p.room.box.filter(b => b.id !== e.dataset.b); await DB.put('points', p); drawPlan(rt); }); $('#plk').querySelectorAll('[data-e]').forEach(e => e.onclick = async () => { if (await bulge(p, p.room.box.find(b => b.id === e.dataset.e))) drawPlan(rt); });
  $('#plj').onclick = async () => { if (await bulge(p)) drawPlan(rt); };
  $('#pla').onclick = () => act('door'); $('#plb').onclick = () => act('window'); $('#plc').onclick = () => act('corners'); $('#plt').onclick = () => act('tape'); $('#plh').onclick = async () => { if (await heights(p)) drawPlan(rt); };
  $('#plx').onclick = () => { const k = calc(p); saveSvg(Plan.svg(k.r, k.s), `${fname(p.name)} alaprajz.png`); };
}

/* ---------- a ház: szobák összekötése a közös ajtóknál ---------- */
async function houseData(tid) {
  const t = await DB.get('tours', tid); if (!t) return null; const ps = await pointsOf(tid), rooms = ps.map(p => ({ p, c: calc(p) })).filter(x => x.c).map(({ p, c }) => ({ id: p.id, name: p.name, s: c.s, p })); t.house ??= {}; t.house.links ??= [];
  const doors = rooms.flatMap(r => r.s.open.filter(o => o.type === 'door').map(o => ({ key: r.id+'|'+o.id, p: r.id, o: o.id, w: Math.round(o.w), r, name: `${r.name}: ${Math.round(o.w)} cm-es ajtó, ${String.fromCharCode(65+o.wall)} fal` })));
  return { t, ps, rooms, doors, h: Plan.house(rooms, t.house.links, t.house.root) };
}
async function joinRooms(d, l, err) {
  const used = new Set(d.h.good.filter(x => !l || x.id !== l.id).flatMap(x => [x.a.p+'|'+x.a.o, x.b.p+'|'+x.b.o])), free = d.doors.filter(x => !used.has(x.key)); let a = l && l.a && l.a.p+'|'+l.a.o, b = l && l.b && l.b.p+'|'+l.b.o;
  if (!a) { const m = free.flatMap(x => free.filter(y => y.p !== x.p && d.rooms.findIndex(r => r.id === x.p) < d.rooms.findIndex(r => r.id === y.p)).map(y => [x, y, Math.abs(x.w-y.w)+(d.h.pose.has(x.p) || d.h.pose.has(y.p) ? 0 : 1)])).sort((x, y) => x[2]-y[2])[0]; if (m) { a = m[0].key; b = m[1].key; } }
  const sel = (n, v) => `<select name="${n}">${free.map(x => `<option value="${x.key}" ${x.key === v ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  const q = await ask('Két szoba összekötése', `${err ? `<p class="wn" style="padding:0">${err}</p>` : ''}<p>Ugyanaz az ajtó mindkét szobában szerepel. Válaszd ki, melyik kettő az.</p><label>Az egyik szobából nézve${sel('a', a)}</label><label>A másik szobából nézve${sel('b', b)}</label><label>A fal vastagsága az ajtónál (cm)<input type="text" inputmode="decimal" name="th" value="${l && l.th || ''}" placeholder="például 18" autocomplete="off"></label>`, [['ok', 'Összekötés', 'main'], ['', 'Mégse']]); if (q.v !== 'ok') return false;
  const cut = k => { const [p, o] = String(q.f.get(k)).split('|'); return { p, o }; }, n = { id: l && l.id || uid(), a: cut('a'), b: cut('b'), th: parseFloat(String(q.f.get('th')).replace(',', '.')) };
  if (n.a.p === n.b.p) return joinRooms(d, n, 'Két különböző szoba ajtaját válaszd.'); if (!(n.th >= 3 && n.th <= 150)) return joinRooms(d, { ...n, th: '' }, 'Írd be centiméterben, milyen vastag a fal az ajtónál.');
  d.t.house.links = [...d.t.house.links.filter(x => x.id !== n.id), n]; await DB.put('tours', d.t);
  for (const [x, y] of [[n.a, n.b], [n.b, n.a]]) { const A = await DB.get('points', x.p), o = A.room.open.find(o => o.id === x.o), B = await DB.get('points', y.p), z = B.room.open.find(o => o.id === y.o); if (o.swing && !z.swing) { await mirror(d.t.id, x.p, o); break; } }
  return true;
}
async function drawHouse(rt) {
  const d = await houseData(rt.t); if (!d || !d.rooms.length) return go({ s: 'tour', t: rt.t }, true); show('house'); const { t, h, rooms } = d, H = t.house, nm = id => esc((rooms.find(r => r.id === id)||{}).name||''), draw = () => Plan.houseSvg(rooms, h, { rot: H.rot||0, ext: H.ext||18 });
  $('#hsname').textContent = t.name; $('#hsv').innerHTML = draw(); $('#hsv').onclick = () => $('#hsv').classList.toggle('big');
  const msg = [...h.over.map(o => `${nm(o.a)} és ${nm(o.b)} ${o.area.toFixed(1).replace('.', ',')} m²-en egymásra csúszott. Nézd meg, a jó ajtókat kötötted-e össze.`), ...h.loops.filter(l => l.gap > 12 || Math.abs(l.ang) > 2.5).map(l => `${nm(l.l.a.p)} és ${nm(l.l.b.p)} közt két úton ${Math.round(l.gap)} cm az eltérés. Valamelyik fal vagy falvastagság nem pontos.`)];
  $('#hsm').innerHTML = msg.map(m => `<p class="wn" style="padding:0 0 6px">${m}</p>`).join('');
  const out = rooms.filter(r => h.left.includes(r.id)), no = d.ps.filter(p => p.pano && !rooms.some(r => r.id === p.id));
  $('#hsl').innerHTML = `<h2>Közös ajtók</h2>${h.good.length ? h.good.map(l => `<div class="wl op bx"><span>${nm(l.a.p)} és ${nm(l.b.p)}<br><small>${Math.round(l.th*10)/10} cm vastag fal</small></span><button class="btn" data-e="${l.id}">Javítás</button><button class="ib" data-d="${l.id}" aria-label="Összekötés törlése"><svg class="i" viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button></div>`).join('') : '<p class="meta">Még nincs összekötve két szoba. Koppints a „Két szoba összekötése” gombra.</p>'}${out.length ? `<p class="meta" style="margin-top:10px">Még nincs a helyén: ${out.map(r => nm(r.id)).join(', ')}.</p>` : ''}${no.length ? `<p class="meta" style="margin-top:6px">Még nincs alaprajza: ${no.map(p => esc(p.name)).join(', ')}.</p>` : ''}`;
  $('#hsl').querySelectorAll('[data-e]').forEach(e => e.onclick = async () => { if (await joinRooms(d, H.links.find(l => l.id === e.dataset.e))) drawHouse(rt); }); $('#hsl').querySelectorAll('[data-d]').forEach(e => e.onclick = async () => { H.links = H.links.filter(l => l.id !== e.dataset.d); await DB.put('tours', t); drawHouse(rt); });
  $('#hsn').onclick = async () => { const left = d.doors.filter(x => !h.good.some(l => [l.a.p+'|'+l.a.o, l.b.p+'|'+l.b.o].includes(x.key))); if (new Set(left.map(x => x.p)).size < 2) return ask('Ehhez két szoba kell', '<p>Mindkét szobának legyen kész alaprajza, és mindkettőben legyen bejelölve a közös ajtó.</p>', [['', 'Értem', 'main']]); if (await joinRooms(d)) drawHouse(rt); };
  $('#hsr').onclick = async () => { H.rot = ((H.rot||0)+90)%360; await DB.put('tours', t); $('#hsv').innerHTML = draw(); };
  $('#hse').onclick = async () => { const q = await ask('Külső falak vastagsága', `<label>Vastagság (cm)<input type="text" inputmode="decimal" name="e" value="${H.ext||''}" placeholder="például 45" autocomplete="off"></label><p class="meta">Ennyivel rajzolja körbe az app a házat. A szobák méretét nem változtatja. Ablaknál vagy a bejárati ajtónál tudod lemérni.</p>`, [['ok', 'Mentés', 'main'], ['', 'Mégse']]); const v = parseFloat(String(q.f.get('e')).replace(',', '.')); if (q.v === 'ok' && v >= 5 && v <= 150) { H.ext = v; await DB.put('tours', t); $('#hsv').innerHTML = draw(); } };
  $('#hsx').onclick = () => saveSvg(draw(), `${fname(t.name)} alaprajz.png`);
}

/* ---------- mozgásérzékelő ---------- */
const S = { R: null, off: 0, speed: 99, on: false, broken: false, hist: [],
  async start() {
    const O = window.DeviceOrientationEvent; if (O && O.requestPermission) { try { if (await O.requestPermission() === 'denied') return false; } catch { /* kérdés nélkül is jöhet adat, lejjebb kiderül */ } }
    if (!S.on) { addEventListener('deviceorientation', S.ev); S.on = true; S.raw = null; S.hist = []; S.broken = true; }
    const t = Date.now(); while (!S.raw && Date.now()-t < 2500) await sleep(50); return !!S.raw; },
  stop() { removeEventListener('deviceorientation', S.ev); S.on = false; S.raw = S.R = null; S.broken = true; },
  ev(e) {
    if (e.alpha == null || e.beta == null) return; const r = M.deviceMatrix(e, (screen.orientation||{}).angle||0), t = performance.now(); S.raw = S.raw ? smooth(S.raw, r, .55) : r; S.R = M.rotZ(S.raw, S.off);
    S.hist.push([t, r]); while (S.hist.length > 2 && t-S.hist[0][0] > 180) S.hist.shift(); const h = S.hist[0], dt = t-h[0]; if (dt > 40) { let c = 0; for (let k = 0; k < 9; k++) c += h[1][k]*r[k]; S.speed = Math.acos(clamp((c-1)/2, -1, 1))/D2R/dt*1000; }
  } };
function smooth(a, b, k) { const m = a.map((v, i) => v+(b[i]-v)*k), n = v => { const l = Math.hypot(...v); return v.map(x => x/l); }; const z = n([m[2], m[5], m[8]]); let y = [m[1], m[4], m[7]]; const d = y[0]*z[0]+y[1]*z[1]+y[2]*z[2]; y = n(y.map((v, i) => v-d*z[i])); const x = [y[1]*z[2]-y[2]*z[1], y[2]*z[0]-y[0]*z[2], y[0]*z[1]-y[1]*z[0]]; return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]; }
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (S.on) { S.stop(); } } else if (C) C.wake(); });

/* ---------- célpontok kiosztása a kamera látószöge alapján ---------- */
const fovs = (f, asp) => [2*Math.atan(.5/f)/D2R, 2*Math.atan(.5*asp/f)/D2R];
function rows(f, asp, mode) {
  const [h, v] = fovs(f, asp), eq = h*.68; if (mode === 'ring') return { eq, up: [] };
  let st = eq; const reach = () => Math.atan(Math.tan(v/2*D2R)*Math.cos(st/2*D2R))/D2R, need = 93-h/2; while (st > h*.35 && reach() < need) st -= .5;
  if (reach() >= need) return { eq: st, up: [{ yaw: 0, pitch: 90, row: 2 }, { yaw: 0, pitch: -90, row: -2 }] };
  const P = Math.min(62, v*.75), low = Math.min(v/2*.8, P-4);   // a ferde sor szélessége ott, ahol az alsó sor már véget ér
  let w = 0; for (let y = 0; y < 80; y += .5) { const d = M.toCam(M.fromAngles(0, P), M.dirOf(y, low)); if (d[2] < 0 && Math.abs(d[0]/-d[2]) <= .5/f) w = y; }
  const n = Math.ceil(360/(2*w*.74)), up = []; for (const s of [1, -1]) for (let i = 0; i < n; i++) up.push({ yaw: i*360/n, pitch: s*P, row: s });
  if (P+v/2 < 94) up.push({ yaw: 0, pitch: 90, row: 2 }); return { eq, up };
}

/* ---------- vezetett fotózás ---------- */
let C = null;
const PVS = `#version 300 es
in vec2 p; out vec2 t; void main(){ t = p; gl_Position = vec4(p,0.,1.); }`, PI2 = 'const float PI=3.14159265358979;';
const PAINT = `#version 300 es
precision highp float; in vec2 t; uniform mat3 R; uniform vec2 f; uniform sampler2D s; out vec4 o; ${PI2}
void main(){ float a=t.x*PI,b=-t.y*PI/2.; vec3 d=vec3(cos(b)*sin(a),cos(b)*cos(a),sin(b)), c=d*R; if(c.z>-.05) discard; vec2 q=vec2(c.x,-c.y)/-c.z*f+.5; if(q.x<0.||q.y<0.||q.x>1.||q.y>1.) discard; vec2 e=.5-abs(q-.5); o=vec4(texture(s,q).rgb, smoothstep(0.,.05,min(e.x,e.y))); }`;
const BACK = `#version 300 es
precision highp float; in vec2 t; uniform mat3 R; uniform vec2 sc; uniform sampler2D s; out vec4 o; ${PI2}
void main(){ vec3 d=normalize(R*vec3(t*sc,-1.)); float a=atan(d.x,d.y), b=asin(clamp(d.z,-1.,1.)); vec4 c=textureLod(s,vec2(fract(a/(2.*PI)+.5),.5-b/PI),0.);
  vec3 g=d.z>0.?vec3(.09,.22,.27):vec3(.09,.19,.13); vec2 k=vec2(a,b)*12./PI, w=vec2(.035/max(cos(b),.05),.035); vec2 l=abs(fract(k-.5)-.5); float m=max(step(l.x,w.x*.5)*step(abs(b),1.36),step(l.y,w.y*.5)); g+=m*.13; g=mix(g,vec3(.75,.85,.8),step(abs(b),.0045));
  o=vec4(mix(g,c.rgb,c.a),1.); }`;
class Sphere {                            // a már elkészült képek élő előnézete a gömb belsején
  constructor(cv) { const gl = this.gl = cv.getContext('webgl2', { alpha: false, antialias: false }); this.cv = cv; if (!gl) throw new Error('WEBGL');
    const mk = fs => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, PVS], [gl.FRAGMENT_SHADER, fs]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); gl.attachShader(p, x); } gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p); return { p, u: n => gl.getUniformLocation(p, n) }; };
    this.pa = mk(PAINT); this.ba = mk(BACK); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const tx = () => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
    this.eq = tx(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 2048, 1024, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); this.fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.eq, 0); this.im = tx(); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); this.clear(); }
  clear() { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  paint(bmp, R, f) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb); gl.viewport(0, 0, 2048, 1024); gl.useProgram(this.pa.p); gl.bindTexture(gl.TEXTURE_2D, this.im); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp); gl.uniformMatrix3fv(this.pa.u('R'), true, R); gl.uniform2f(this.pa.u('f'), f, f*bmp.width/bmp.height); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.BLEND); }
  draw(R, sx, sy) { const gl = this.gl, c = this.cv; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, c.width, c.height); gl.useProgram(this.ba.p); gl.bindTexture(gl.TEXTURE_2D, this.eq); gl.uniformMatrix3fv(this.ba.u('R'), true, R); gl.uniform2f(this.ba.u('sc'), sx, sy); gl.drawArrays(gl.TRIANGLES, 0, 3); }
}
let sphere = null, stream = null;
let lenses = [];
async function openCam() {                // a Chrome néha nem a fő kamerát adja, ezért a lencse váltható, és megjegyezzük
  if (stream && stream.getVideoTracks()[0].readyState === 'live') return; const v = $('#cam'), want = store.get('lens', null);
  const get = o => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...o, width: { ideal: 1920 }, height: { ideal: 1440 }, frameRate: { ideal: 30 } } }), any = () => get({ facingMode: { ideal: 'environment' } });
  try { stream = await (want ? get({ deviceId: { exact: want } }) : any()); } catch (e) { if (!want || e.name === 'NotAllowedError') throw e; store.set('lens', null); stream = await any(); }
  v.srcObject = stream; await v.play().catch(() => {}); const t = Date.now(); while (!v.videoWidth && Date.now()-t < 6000) await sleep(50); if (!v.videoWidth) throw new Error('NOFRAME');
  const tr = stream.getVideoTracks()[0], cp = tr.getCapabilities ? tr.getCapabilities() : {}; if (cp.focusMode && cp.focusMode.includes('continuous')) tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  try { lenses = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && (/back|rear|environment|h[aá]t/i.test(d.label) || ((d.getCapabilities && d.getCapabilities().facingMode)||[]).includes('environment'))); } catch { lenses = []; }
}
const lensAt = () => { const id = stream && stream.getVideoTracks()[0].getSettings().deviceId; return Math.max(0, lenses.findIndex(d => d.deviceId === id)); };
function readCam(c) { const v = $('#cam'), l = stream.getVideoTracks()[0].label||'', key = `${v.videoWidth}x${v.videoHeight}@${l}`, cal = store.get('cam', {})[key]; Object.assign(c, { asp: v.videoHeight/v.videoWidth, key, known: !!cal, f: cal||(v.videoHeight/v.videoWidth < 1.5 ? 1.0 : 1.33), tries: 0 }); }
function closeCam() { if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; $('#cam').srcObject = null; }
let lock = null; const awake = async on => { try { if (on) lock = await navigator.wakeLock.request('screen'); else { await lock?.release(); lock = null; } } catch {} };
let ac = null; const click = () => { try { ac ??= new AudioContext(); const o = ac.createOscillator(), g = ac.createGain(); o.type = 'square'; o.frequency.value = 1500; g.gain.setValueAtTime(.06, ac.currentTime); g.gain.exponentialRampToValueAtTime(.0001, ac.currentTime+.05); o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime+.06); } catch {} navigator.vibrate?.(35); };

async function setup(title, n) {          // beállítás + jó tanácsok egy lapon
  const last = store.get('mode', 'full'), o = (v, b, s) => `<label class="opt"><input type="radio" name="m" value="${v}" ${v === last ? 'checked autofocus' : ''}><span style="color:inherit;font-size:17px"><b>${b}</b><span>${s}</span></span></label>`;
  const r = await ask(title, `<label>A szoba vagy hely neve<input name="nev" maxlength="40" placeholder="például Nappali" autocomplete="off"></label>`+o('full', 'Teljes gömb', 'Körben, felül és alul is. Széles lencsével kb. 10, a fő lencsével kb. 30 kép. Alaprajzhoz ezt válaszd.')+o('ring', 'Gyors kör', 'Csak egy kör szemmagasságban. 6–10 kép, 1 perc. A teteje és az alja elmosott marad.')+
    `<ul class="tips"><li><b>A kamera lencséje maradjon egy ponton</b>, és te lépkedj körülötte. Méréshez lógass zsinóron nehezéket a lencse magasságából a padló fölé.</li><li>Bent állj a szoba közepére, udvaron legalább 2 méterre a faltól, fától.</li><li>Kint kerüld a tűző napot szemből; enyhén felhős idő a legjobb.</li></ul>`, [['ok', 'Kamera indítása', 'main'], ['', 'Mégse']]);
  if (r.v !== 'ok') return null; store.set('mode', r.f.get('m')); return { mode: r.f.get('m'), name: String(r.f.get('nev')||'').trim()||`${n}. állópont` };
}
async function newPoint(t, ps) { const m = await setup(ps.length ? 'Új állópont' : 'Első állópont', ps.length+1); if (m) capture(t, { id: uid(), tour: t.id, links: [], created: Date.now(), ...m }); }
async function resume(t, p) { const sh = await shotsOf(p.id); const r = await ask('Befejezetlen állópont', `<p>${sh.length} kép már megvan.</p>`, [['go', 'Fotózás folytatása', 'main'], ...(sh.length > 3 ? [['mk', 'Összerakás ezekből']] : []), ['del', 'Törlés', 'bad'], ['', 'Mégse']]); if (r.v === 'go') capture(t, p); if (r.v === 'mk') finish(t, p); if (r.v === 'del') { await delPoint(p); drawTour(t.id); } }

async function openSensors() {           // hibák érthető magyarázattal
  if (!window.isSecureContext || !navigator.mediaDevices) { await ask('Itt nem érhető el a kamera', '<p>A böngésző csak biztonságos, https:// kezdetű címen adja oda a kamerát. Nyisd meg az appot a GitHub Pages-címén, Chrome-ban.</p>', [['', 'Értem', 'main']]); return false; }
  const so = S.start(); try { await openCam(); } catch (e) { const n = e.name; await ask('Nem indul a kamera', `<p>${n === 'NotAllowedError' ? 'Az app nem kapott kameraengedélyt. A Chrome címsorában koppints a lakat vagy beállítás ikonra, majd Engedélyek, Kamera, Engedélyezés.' : n === 'NotReadableError' ? 'A kamerát most egy másik app használja. Zárd be azt, és próbáld újra.' : 'A telefon kamerája nem válaszolt ('+esc(n||e.message)+'). Zárd be a többi kamerás appot, és próbáld újra.'}</p>`, [['', 'Értem', 'main']]); closeCam(); return false; }
  if (!await so) { await ask('Nincs mozgásérzékelő-adat', '<p>Az app ebből tudja, merre fordulsz. Chrome-ban: Beállítások, Webhelybeállítások, Mozgásérzékelők, Engedélyezve. Egyes olcsóbb telefonokban nincs giroszkóp, azokon a vezetett fotózás nem működik.</p>', [['', 'Értem', 'main']]); closeCam(); return false; }
  return true;
}
async function capture(t, p, cont) {
  if (!cont) history.pushState({ s: 'cap', t: t.id }, ''); show('cap'); hint('Indul a kamera…'); $('#panel').hidden = true; $('#cbar').style.visibility = $('#map').style.visibility = 'hidden';
  if (!await openSensors()) { go({ s: 'tour', t: t.id }, true); return; } awake(true);
    try { sphere ??= new Sphere($('#sph')); } catch { await ask('Ez a böngésző túl régi', '<p>Frissítsd a Chrome-ot a Play Áruházban, majd próbáld újra.</p>', [['', 'Értem', 'main']]); closeCam(); go({ s: 'tour', t: t.id }, true); return; }
  if (S.broken && (p.links||[]).length && !(await shotsOf(p.id)).length) { p.links = []; await DB.put('points', p); toast('Közben megszakadt az iránykövetés. A visszafelé mutató nyilat a nézetben, a Nyilak gombbal teheted le.'); }
  sphere.clear();
  C = { t, p, shots: [], T: [], cur: null, hold: 0, best: null, busy: false, phase: 'shoot', started: false, wake: wakeCap }; readCam(C); C.w = worker();
  const old = await shotsOf(p.id); if (old.length) { for (const s of old) { const b = await createImageBitmap(s.blob, { resizeWidth: 480 }); C.shots.push({ n: s.n, R: s.R, tgt: s.tgt, bmp: b }); } C.f = p.fRel||C.f; C.known = C.known||old.length > 2; C.yaw0 = p.yaw0; C.started = true; layout(); repaint(); }
  S.speed = 99; requestAnimationFrame(tick); if (old.length) await realign(old[old.length-1]); else S.broken = false; ui();
}
async function wakeCap() { const c = C; if (!c) return; awake(true); hint('Visszatérek…'); c.paused = true; try { await openCam(); $('#cam').play().catch(() => {}); } catch {} await S.start(); if (C !== c) return; c.paused = false; if (c.shots.length && c.phase === 'shoot') { const all = await shotsOf(c.p.id); if (all.length) await realign(all[all.length-1]); } else if (c.phase === 'dir') await realign(c.ref); }
function realign(s) {                     // a mozgásérzékelő új nullponttal indult: az utolsó kép halvány mása alapján igazítunk vissza
  const c = C; return new Promise(ok => { c.phase2 = 'align'; const g = $('#ghost'), u = URL.createObjectURL(s.blob); g.src = u; g.hidden = false; hint('Fordulj oda, ahol a halvány kép egybeesik az élővel');
    panel('<button class="btn main" id="rok">Egybeesik, mehet tovább</button>', e => e.querySelector('#rok').onclick = () => { if (!S.R) return toast('Még nincs mozgásadat, várj egy pillanatot.'); S.off = wrap(S.off+M.yawOf(s.R)-M.yawOf(S.R)); S.R = M.rotZ(S.raw, S.off); S.broken = false; g.hidden = true; URL.revokeObjectURL(u); c.phase2 = null; c.brk = true; panel(''); ui(); ok(); }); });
}
function panel(h, f) { const e = $('#panel'); e.hidden = !h; $('#cbar').style.display = h ? 'none' : ''; $('#map').style.display = h ? 'none' : ''; if (h) { e.innerHTML = h; f && f(e); } }
let hT = ''; function hint(t, k) { const s = (k||'')+t; if (s === hT) return; hT = s; const e = $('#hint'); e.textContent = t; e.className = k||''; }

function layout() {                       // célpontok (újra)kiosztása; ami már megvan, az marad
  const c = C, { eq, up } = rows(c.f, c.asp, c.p.mode), done = c.T.filter(t => t.done), y0 = c.yaw0;
  if (!c.T.length && c.shots.length) for (const s of c.shots) if (s.tgt) done.push({ ...s.tgt, done: true });
  const ring = done.filter(t => t.row === 0).map(t => ((t.yaw-y0)%360+360)%360).sort((a, b) => a-b), T = [...done]; if (!ring.length) { ring.push(0); T.push({ yaw: y0, pitch: 0, row: 0, done: c.started }); }
  if (!c.known && ring.length < 2) T.push({ yaw: y0+22, pitch: 0, row: 0 });     // biztonságos első lépés, utána mérjük a látószöget
  else ring.forEach((a, i) => { const b = i+1 < ring.length ? ring[i+1] : 360, n = Math.ceil((b-a)/eq-.12); for (let k = 1; k < n; k++) T.push({ yaw: y0+a+(b-a)*k/n, pitch: 0, row: 0 }); });
  if (c.known || ring.length > 1) for (const u of up) { const yaw = y0+u.yaw; if (!done.some(t => t.row === u.row && angle(M.dirOf(t.yaw, t.pitch), M.dirOf(yaw, u.pitch)) < 12)) T.push({ ...u, yaw }); }
  c.T = T; c.cur = null;
}
const angle = (a, b) => Math.acos(clamp(a[0]*b[0]+a[1]*b[1]+a[2]*b[2], -1, 1))/D2R, look = R => [-R[2], -R[5], -R[8]];
function repaint() { sphere.clear(); for (const s of C.shots) sphere.paint(s.bmp, s.R, C.f); }
const pole = t => Math.abs(t.row) === 2;
function pick(d) {                        // melyik célpont legyen a következő
  const c = C, left = c.T.filter(t => !t.done); if (!left.length) { c.cur = null; return; }
  const sc = t => { const v = M.dirOf(t.yaw, t.pitch), dy = wrap(t.yaw-M.yawOf(S.R)); return angle(v, d)+(t.row !== c.row ? 25 : 0)+(dy < -2 && Math.abs(t.pitch) < 80 ? 8 : 0)+(pole(t) ? 40 : 0); };
  if (!c.cur || c.cur.done) c.cur = left.reduce((a, b) => sc(b) < sc(a) ? b : a); else { const n = left.find(t => t !== c.cur && angle(M.dirOf(t.yaw, t.pitch), d) < 5); if (n) c.cur = n; }
}
const sharpC = document.createElement('canvas'); sharpC.width = 96; sharpC.height = 128; const sharpX = sharpC.getContext('2d', { willReadFrequently: true });
function sharpness(v) { const w = v.videoWidth*.4, h = w*4/3; sharpX.drawImage(v, (v.videoWidth-w)/2, (v.videoHeight-h)/2, w, h, 0, 0, 96, 128); const d = sharpX.getImageData(0, 0, 96, 128).data; let s = 0; for (let y = 1; y < 127; y++) for (let x = 1; x < 95; x++) { const p = (y*96+x)*4+1, l = 4*d[p]-d[p-4]-d[p+4]-d[p-384]-d[p+384]; s += l*l; } return s; }

function tick() {
  if (!C) return; requestAnimationFrame(tick); const c = C, v = $('#cam'), cv = $('#hud'), W = innerWidth, H = innerHeight, dpr = Math.min(2, devicePixelRatio||1);
  if (cv.width !== Math.round(W*dpr) || cv.height !== Math.round(H*dpr)) { cv.width = sphere.cv.width = Math.round(W*dpr); cv.height = sphere.cv.height = Math.round(H*dpr); }
  const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H); if (!S.R || c.paused) return;
  const big = c.phase !== 'shoot' || c.phase2, vw = Math.min(big ? W*.94 : W*.66, H*(big ? .62 : .5)/c.asp), vh = vw*c.asp, fh = c.f*vw; for (const e of [v, $('#ghost')]) { e.style.width = vw+'px'; e.style.height = vh+'px'; }
  const R = S.R, d = look(R), cx = W/2, cy = H/2; sphere.draw(R, W/2/fh, H/2/fh);
  x.strokeStyle = '#fff'; x.lineWidth = 2.5; x.strokeRect(cx-vw/2, cy-vh/2, vw, vh);
  if (c.phase2) return; if (c.phase === 'dir') { x.lineWidth = 5; x.strokeStyle = '#ff5a1c'; x.beginPath(); x.moveTo(cx-34, cy+34); x.lineTo(cx, cy); x.lineTo(cx+34, cy+34); x.stroke(); return; } if (c.phase !== 'shoot') return;
  if (!c.started) {                       // első kép: ez jelöli ki a kezdőirányt
    const p = M.pitchOf(R); ringDraw(x, cx, cy, c.hold); if (v.videoWidth > v.videoHeight) { hint('Fordítsd állóra a telefont', 'warn'); c.hold = 0; return; }
    if (Math.abs(p) > 5) { hint(p > 0 ? 'Döntsd kicsit lejjebb a telefont' : 'Emeld kicsit feljebb a telefont'); c.hold = 0; return; } if (tilt(R)) return;
    hold(() => { c.yaw0 = M.yawOf(S.R); c.started = true; c.row = 0; layout(); }, d, cx, cy); return; }
  pick(d); const pr = t => { const q = M.toCam(R, M.dirOf(t.yaw, t.pitch)); return q[2] < -.08 ? [cx+fh*q[0]/-q[2], cy-fh*q[1]/-q[2]] : null; };
  for (const t of c.T) if (!t.done && t !== c.cur) { const q = pr(t); if (q && q[0] > -20 && q[0] < W+20 && q[1] > -20 && q[1] < H+20) { x.beginPath(); x.arc(q[0], q[1], 9, 0, 7); x.fillStyle = 'rgba(10,20,16,.55)'; x.fill(); x.lineWidth = 3; x.strokeStyle = '#fff'; x.stroke(); } }
  drawMap(c, d); if (!c.cur) { if (!c.known && c.shots.length < 6) hint('Egy pillanat, beállítom a látószöget…'); else hint('Minden megvan! Koppints: Kész', 'ok'); return; }
  const td = M.dirOf(c.cur.yaw, c.cur.pitch), a = angle(td, d), q = M.toCam(R, td), s = pr(c.cur);
  if (s) { x.beginPath(); x.arc(s[0], s[1], 19, 0, 7); x.fillStyle = '#ff5a1c'; x.fill(); x.lineWidth = 4; x.strokeStyle = '#fff'; x.stroke(); }
  ringDraw(x, cx, cy, c.hold);
  if (a > (pole(c.cur) ? 2.6 : 3.4)) { c.hold = 0; c.best = null; const ux = q[0], uy = -q[1], l = Math.hypot(ux, uy)||1, vx = ux/l, vy = uy/l;
    if (a > 9 && (!s || Math.hypot(s[0]-cx, s[1]-cy) > 118)) { const r = 74, bx = cx+vx*r, by = cy+vy*r; x.save(); x.translate(bx, by); x.rotate(Math.atan2(vy, vx)); x.beginPath(); x.moveTo(26, 0); x.lineTo(-10, -20); x.lineTo(-2, 0); x.lineTo(-10, 20); x.closePath(); x.fillStyle = '#ff5a1c'; x.fill(); x.lineWidth = 3; x.strokeStyle = '#fff'; x.stroke(); x.restore(); }
    const hz = Math.abs(ux) > Math.abs(uy)*.8, n = Math.round(a); hint(a < 9 ? 'Vidd a pontot a karikába' : pole(c.cur) ? (c.cur.row > 0 ? 'Most egy kép egyenesen felfelé' : 'Most egy kép egyenesen lefelé') : hz ? (ux > 0 ? `Fordulj jobbra  ${n}°` : `Fordulj balra  ${n}°`) : (uy < 0 ? `Emeld feljebb  ${n}°` : `Döntsd lejjebb  ${n}°`)); return; }
  if (!pole(c.cur) && tilt(R)) return; hold(null, d, cx, cy);
}
function tilt(R) { const r = Math.atan2(R[6], R[7])/D2R; if (Math.abs(r) < 10) return false; hint(r > 0 ? 'Egyenesítsd: döntsd jobbra a tetejét' : 'Egyenesítsd: döntsd balra a tetejét', 'warn'); C.hold = 0; return true; }
function ringDraw(x, cx, cy, k) { x.beginPath(); x.arc(cx, cy, 32, 0, 7); x.lineWidth = 8; x.strokeStyle = 'rgba(10,20,16,.5)'; x.stroke(); x.lineWidth = 4; x.strokeStyle = '#fff'; x.stroke(); if (k > 0) { x.beginPath(); x.arc(cx, cy, 32, -Math.PI/2, -Math.PI/2+Math.PI*2*Math.min(1, k)); x.lineWidth = 8; x.strokeStyle = '#2fd06a'; x.stroke(); } }
const HOLD = 550;
function hold(first) {                    // célon van: ha nem mozog, a legélesebb képkockát tesszük el
  const c = C, now = performance.now(), dt = Math.min(100, now-(c.ht||now)); c.ht = now; if (c.busy) return; if (S.speed > 7) { c.hold = Math.max(0, c.hold-dt/HOLD); hint('Tartsd mozdulatlanul…'); if (c.hold === 0) c.best = null; return; }
  c.hold += dt/HOLD; hint('Így jó, ne mozdulj…', 'ok'); const v = $('#cam');
  if (c.hold > .35 && !c.grab && now-(c.gt||0) > 90) { c.gt = now; const s = sharpness(v); if (!c.best || s > c.best.s*1.05) { const R = S.R.slice(); c.grab = createImageBitmap(v).then(b => { if (c.best) c.best.b.close(); c.best = { s, b, R }; c.grab = null; }, () => { c.grab = null; }); } }
  if (c.hold >= 1 && c.best && !c.grab) { const b = c.best; c.best = null; c.hold = 0; if (first) first(); take(b, c.cur||c.T[0]); }
}
function take(b, tgt) {                   // azonnal bejegyzi a képet; a mentés külön, sorban fut
  const c = C; c.busy = true; $('#flash').className = 'on'; click(); setTimeout(() => $('#flash').className = '', 60);
  if (tgt) { tgt.done = true; c.row = pole(tgt) ? c.row : tgt.row; } const n = c.shots.length ? Math.max(...c.shots.map(s => s.n))+1 : 0, W = b.b.width, H = b.b.height;
  const k = document.createElement('canvas'); k.width = W; k.height = H; k.getContext('2d').drawImage(b.b, 0, 0); const sm = document.createElement('canvas'); sm.width = 480; sm.height = Math.round(480*H/W); const sx = sm.getContext('2d'); sx.imageSmoothingQuality = 'high'; sx.drawImage(b.b, 0, 0, 480, sm.height); b.b.close(); sm.close = () => { sm.width = 0; };
  const s = { n, R: b.R, tgt: tgt ? { yaw: tgt.yaw, pitch: tgt.pitch, row: tgt.row } : null, bmp: sm }, brk = !!c.brk; c.brk = false; c.shots.push(s); sphere.paint(sm, b.R, c.f); c.cur = null; ui(); c.busy = false;
  c.saving = (c.saving||Promise.resolve()).then(async () => {
    const blob = await new Promise(r => k.toBlob(r, 'image/jpeg', .92)); k.width = 0; if (!c.saved) { c.saved = true; c.p.yaw0 = c.yaw0; c.p.fRel = c.f; c.p.camKey = c.key; await DB.put('points', c.p); }
    await DB.put('shots', { key: `${c.p.id}:${n}`, point: c.p.id, n, R: b.R, tgt: s.tgt, brk, blob }); sizeLens(c);
  }).catch(e => toast('Nem sikerült menteni a képet: '+(e.message||e)));
}
async function sizeLens(c) {               // a kamera valódi látószöge az első egymás melletti képekből
  if (c.known || c.cal || C !== c || c.shots.length < 2 || c.tries >= 4) return; c.tries++; c.cal = true;
  const two = (await shotsOf(c.p.id)).slice(-2).map(q => ({ blob: q.blob, R: q.R })); if (two.length < 2) { c.cal = false; c.tries--; setTimeout(() => sizeLens(c), 200); return; }
  const r = await c.w.run('calibrate', { shots: two, fRel: c.f }).catch(() => null); c.cal = false; if (C !== c) return;
  if (r) { c.f = r.fRel; c.known = true; c.p.fRel = c.f; const m = store.get('cam', {}); m[c.key] = c.f; store.set('cam', m); DB.put('points', c.p).catch(() => {}); repaint(); } else if (c.tries === 1) { c.f *= 1.1; repaint(); } else return; layout(); ui();
}
function ui() { const c = C; if (!c) return; $('#lens').hidden = c.started || c.phase !== 'shoot' || lenses.length < 2; $('#lensn').textContent = `${lensAt()+1}/${lenses.length}`; const n = c.T.filter(t => t.done).length, ring = c.T.filter(t => t.row === 0), rd = ring.length > 2 && ring.every(t => t.done) && (c.known || c.shots.length > 5); $('#cbar').style.visibility = $('#map').style.visibility = c.started ? 'visible' : 'hidden'; $('#undo').disabled = !c.shots.length; $('#fin').disabled = !rd; $('#fin').className = 'btn'+(rd && n === c.T.length ? ' main' : ''); $('#fin').textContent = n === c.T.length && rd ? 'Kész' : `${n} / ${c.known || c.shots.length > 2 ? c.T.length : '…'}`; if (rd && n < c.T.length) $('#fin').textContent = `Kész ${n}/${c.T.length}`; }
function drawMap(c, d) {                  // kiterített térkép: mi van meg, mi hiányzik, merre nézel
  const m = $('#map'), w = m.clientWidth, h = m.clientHeight, k = Math.min(2, devicePixelRatio||1); if (!w) return; if (m.width !== Math.round(w*k)) { m.width = Math.round(w*k); m.height = Math.round(h*k); } const x = m.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, w, h); x.fillStyle = 'rgba(10,20,16,.72)'; x.beginPath(); x.roundRect(0, 0, w, h, 12); x.fill();
  const y0 = M.yawOf(S.R), px = t => [w/2+wrap(t.yaw-y0)/360*(w-24), h/2-t.row*h*.27]; for (const t of c.T) { const [a, b] = px(t); x.beginPath(); x.arc(pole(t) ? w/2 : a, pole(t) ? (t.row > 0 ? 8 : h-8) : b, t === c.cur ? 7 : 5, 0, 7); if (t.done) { x.fillStyle = '#fff'; x.fill(); } else if (t === c.cur) { x.fillStyle = '#ff5a1c'; x.fill(); } else { x.lineWidth = 1.6; x.strokeStyle = 'rgba(255,255,255,.65)'; x.stroke(); } }
  const p = Math.asin(clamp(d[2], -1, 1))/D2R; x.strokeStyle = '#fff'; x.lineWidth = 2; x.strokeRect(w/2-10, h/2-clamp(p/50, -1.2, 1.2)*h*.27-9, 20, 18);
}
$('#undo').onclick = async () => { const c = C; if (!c || !c.shots.length || c.busy) return; await c.saving; const s = c.shots.pop(); if (!s) return; await DB.del('shots', `${c.p.id}:${s.n}`); s.bmp.close(); if (s.tgt) { const t = c.T.find(t => t.done && t.row === s.tgt.row && Math.abs(wrap(t.yaw-s.tgt.yaw)) < 1); if (t) t.done = false; } c.cur = null; repaint(); ui(); toast('Az utolsó kép törölve.'); };
$('#shut').onclick = async () => { const c = C; if (!c || c.busy || !S.R || !c.started) return; const d = look(S.R), t = c.T.find(t => !t.done && angle(M.dirOf(t.yaw, t.pitch), d) < 8), R = S.R.slice(); take({ b: await createImageBitmap($('#cam')), R }, t); };
$('#fin').onclick = async () => { const c = C; if (!c || c.busy || c.ending) return; c.ending = true; hint('Mentem az utolsó képet…'); await c.saving; if (C === c) finish(c.t, c.p); };
$('#cx').onclick = () => leaveCap();
$('#lens').onclick = async () => { const c = C; if (!c || c.started || lenses.length < 2 || c.swap) return; c.swap = true; store.set('lens', lenses[(lensAt()+1)%lenses.length].deviceId); hint('Lencsét váltok…'); closeCam(); try { await openCam(); } catch { store.set('lens', null); try { await openCam(); } catch {} } c.swap = false; if (C !== c || !stream) return; readCam(c); c.hold = 0; c.best = null; ui(); toast(`${lensAt()+1}. lencse a ${lenses.length} közül. Amelyikkel több látszik a szobából, az a széles.`); };
async function leaveCap() { const c = C; if (!c) return; await c.saving; if (!c.shots.length) { endCap(); if (c.phase === 'shoot' && !(await shotsOf(c.p.id)).length && await DB.get('points', c.p.id)) await delPoint(c.p); return history.back(); } const r = await ask('Abbahagyod a fotózást?', `<p>${c.shots.length} kép megmarad, később folytathatod.</p>`, [['y', 'Abbahagyom'], ['', 'Folytatom a fotózást', 'main']]); if (r.v === 'y') { endCap(); history.back(); } }
function endCap(keep) { const c = C; C = null; if (c) { c.shots.forEach(s => s.bmp.close()); c.w.end(); } $('#ghost').hidden = true; panel(''); closeCam(); if (!keep) { S.stop(); awake(false); } }

/* ---------- összerakás ---------- */
function worker() {
  let w = null, n = 0; const wait = new Map(); const mk = () => { w = new Worker('stitch.js'); w.onmessage = e => { const q = wait.get(e.data.id); if (!q) return; if (e.data.prog) return q.p && q.p(...e.data.prog); wait.delete(e.data.id); e.data.err ? q.no(new Error(e.data.err)) : q.ok(e.data.ok); }; w.onerror = e => { for (const q of wait.values()) q.no(new Error(e.message||'háttérszál')); wait.clear(); }; };
  return { run: (cmd, job, p) => new Promise((ok, no) => { if (!w) mk(); wait.set(++n, { ok, no, p }); w.postMessage({ id: n, cmd, job }); }), end() { if (w) w.terminate(); w = null; } };
}
async function finish(t, p) { endCap(true); if (await process(t, p)) go({ s: 'view', t: t.id, p: p.id, fresh: 1 }, true); else go({ s: 'tour', t: t.id }, true); }
function follow(p, N) {                    // újraszámoláskor a képek pár tized fokot mozdulhatnak: a bejelölt sarkok velük mennek
  const mv = (yaw, pitch) => { const d = M.dirOf(yaw, pitch); let k = 0, best = -2; p.Rs.forEach((R, i) => { const c = -(R[2]*d[0]+R[5]*d[1]+R[8]*d[2]); if (c > best) { best = c; k = i; } });
    const R = p.Rs[k], Q = N[k], l = [0, 1, 2].map(j => R[j]*d[0]+R[3+j]*d[1]+R[6+j]*d[2]), v = [0, 1, 2].map(j => Q[3*j]*l[0]+Q[3*j+1]*l[1]+Q[3*j+2]*l[2]); return { yaw: Math.atan2(v[0], v[1])/D2R, pitch: Math.asin(Math.max(-1, Math.min(1, v[2])))/D2R }; };
  for (const c of p.room.corners||[]) Object.assign(c, mv(c.yaw, c.pitch)); for (const o of p.room.open||[]) { o.a = mv(o.a, 0).yaw; o.b = mv(o.b, 0).yaw; }
}
async function process(t, p) {
  show('work'); awake(true); $('#ring').innerHTML = Array.from({ length: 14 }, (_, i) => { const a = i/14*2*Math.PI-Math.PI/2; return `<circle class="dot" cx="${(105+84*Math.cos(a)).toFixed(1)}" cy="${(75+46*Math.sin(a)).toFixed(1)}" r="${(7+2.5*Math.sin(a)).toFixed(1)}"/>`; }).join('');
  const sh = await shotsOf(p.id), W = { keres: [0, .15, 'Jellegzetes pontokat keresek a képeken…'], illeszt: [.15, .6, 'Egymáshoz illesztem a képeket…'], olvaszt: [.6, .97, 'Eltüntetem a varratokat…'], ment: [.97, 1, 'Mentem a kész körképet…'] };
  const prog = (s, k) => { const [a, b, x] = W[s], v = a+(b-a)*k; $('#ws').textContent = x; $('#wb').style.width = (v*100).toFixed(1)+'%'; $('#ring').querySelectorAll('circle').forEach((c, i) => c.classList.toggle('on', i/14 < v)); }; prog('keres', 0);
  const im = await createImageBitmap(sh[0].blob), vw = im.width; im.close(); const g = document.createElement('canvas').getContext('webgl2'), mt = g ? g.getParameter(g.MAX_TEXTURE_SIZE) : 4096; g?.getExtension('WEBGL_lose_context')?.loseContext();
  const nat = (p.fRel||1)*vw*2*Math.PI*1.15, sizes = [8192, 6144, 4096].filter(s => s <= Math.max(4096, nat) && s <= mt && (s < 8192 || (navigator.deviceMemory||8) > 4)); let err;
  for (const outW of sizes.length ? sizes : [4096]) { const w = worker();
    try { let r; const job = { shots: sh.map(s => ({ blob: s.blob, R: s.R, brk: s.brk })), fRel: p.fRel||1, known: !!(p.info||store.get('cam', {})[p.camKey]), outW };
      try { r = await w.run('stitch', job, prog); } catch (e) { if (!/WEBGL|OffscreenCanvas/.test(e.message)) throw e; if (!window.Stitcher) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'stitch.js'; s.onload = ok; s.onerror = no; document.head.append(s); }); r = await Stitcher.stitch(job, prog); }
      if (p.room && p.Rs && p.Rs.length === r.info.Rs.length) follow(p, r.info.Rs); p.Rs = r.info.Rs;
      Object.assign(p, { pano: withXmp(r.pano, r.w), thumb: r.thumb, fRel: r.info.f, info: { n: sh.length, w: r.w, f: r.info.f, err: r.info.err, linked: r.info.linked, pairs: r.info.pairs, coverage: r.info.coverage, ms: r.info.ms } }); await DB.put('points', p); w.end(); awake(false);
      if (p.camKey && r.info.linked > sh.length*.7 && r.info.err < 2) { const m = store.get('cam', {}), k = p.camKey; m[k] = m[k] ? (m[k]+r.info.f)/2 : r.info.f; store.set('cam', m); }   // a következő ponthoz pontosabb látószög
      return true;
    } catch (e) { err = e; console.warn(outW, e); w.end(); } }
  awake(false); await ask('Nem sikerült összerakni', `<p>A nyers képek megmaradtak, később újra megpróbálhatod az állópont menüjéből.</p><p class="meta">${esc(err && err.message||err)}</p>`, [['', 'Értem', 'main']]); return false;
}

/* ---------- továbblépés a következő állópontra ---------- */
async function nextPoint(t, a) {
  const sh = await shotsOf(a.id), ref = sh.find(s => s.tgt && s.tgt.row === 0)||sh[0], broken = S.broken||!S.on; history.replaceState({ s: 'cap', t: t.id }, ''); if (viewer) { viewer.destroy(); viewer = null; } show('cap'); hint('Indul a kamera…'); panel('');
  if (!await openSensors()) { go({ s: 'tour', t: t.id }, true); return; } awake(true); sphere ??= new Sphere($('#sph')); sphere.clear(); const v = $('#cam');
  C = { t, p: a, ref, shots: [], T: [], asp: v.videoHeight/v.videoWidth, f: a.fRel||1, phase: 'dir', wake: wakeCap, w: worker() }; requestAnimationFrame(tick); $('#cbar').style.visibility = $('#map').style.visibility = 'hidden';
  if (broken && ref) await realign(ref); if (!C) return; hint('Fordulj arra, amerre továbbmész');
  panel('<p>Irányítsd a nyilat a következő állópontod felé: a kert másik vége, egy ajtó, a csarnok túlsó oldala.</p><button class="btn main" id="dg">Erre indulok</button>', e => e.querySelector('#dg').onclick = () => {
    const yaw = M.yawOf(S.R); C.phase = 'walk'; hint('Sétálj oda'); panel('<p>Bent 2–4 méter, udvaron 5–10 méter a jó távolság. Ajtónyílásba is érdemes pontot tenni. <b>A képernyő maradjon bekapcsolva</b>, így tartja az app az irányt.</p><button class="btn main" id="dh">Megérkeztem</button>', e2 => e2.querySelector('#dh').onclick = async () => {
      const ps = await pointsOf(t.id), m = await setup('Következő állópont', ps.length+1); if (!m) return; const b = { id: uid(), tour: t.id, links: [{ to: a.id, yaw: wrap(yaw+180) }], created: Date.now(), ...m }; a.links = [...(a.links||[]), { to: b.id, yaw }];
      const c = C; C = null; c.w.end(); panel(''); await DB.put('points', a); await DB.put('points', b); capture(t, b, true); }); });
}

if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
window.__k = { S, get C() { return C; }, get v() { return viewer; }, DB, rows, process };
{ const r = history.state && ['tour', 'view', 'plan', 'house'].includes(history.state.s) ? { ...history.state, fresh: 0, act: '' } : { s: 'home' }; history.replaceState(r, ''); render(r); }
})();
