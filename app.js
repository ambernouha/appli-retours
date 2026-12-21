/* Appli Retours · Station JoyExpress Marseille-Vitrolles
   Tout est stocké sur le PDA : données dans localStorage, photos dans IndexedDB. */
'use strict';

const VERSION = '1.1.0';
const KEY = 'retours.v1';
const JDW_RE = /^JDW\d{12}$/;
const DESTS = ['PARIS', 'LYON'];
const TAILLES = ['Small', 'XL'];
const CATS = ['RC', 'AS'];
const TYPES_LYON = [['Pickup', 'Pickup'], ['Reject', 'Refus'], ['Recycling', 'Recyclage']];
const LIB_TAILLE = { Small: 'Petits colis', XL: 'XL' };

/* ---------------- Données ---------------- */
const defaults = () => ({
  settings: { wa: '', operateur: '', station: 'Marseille-Vitrolles', plaques: ['DH-500-JY', 'GK-776-TK'], chauffeurs: ['Majid', 'Moufid'] },
  envois: []
});
let db;
try { db = Object.assign(defaults(), JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { db = defaults(); }
db.settings = Object.assign(defaults().settings, db.settings || {});
function save() { localStorage.setItem(KEY, JSON.stringify(db)); }

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const isoDay = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const frDate = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const frJour = iso => { const d = new Date(iso + 'T12:00:00'); return JOURS[d.getDay()] + ' ' + frDate(iso); };
const frDateHeure = ts => { const d = new Date(ts); return frDate(isoDay(d)) + ' ' + pad(d.getHours()) + 'h' + pad(d.getMinutes()); };
function demain() { const d = new Date(); d.setDate(d.getDate() + 1); return isoDay(d); }
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const envoiOuvert = () => db.envois.find(e => e.statut === 'ouvert');
const getEnvoi = id => db.envois.find(e => e.id === id);
const colisDe = (e, dest, taille) => e.colis.filter(c => c.dest === dest && (!taille || c.taille === taille));
const compte = (e, dest, taille, cat) => e.colis.filter(c => c.dest === dest && c.taille === taille && c.cat === cat).length;
const bonKey = (dest, taille) => dest + '-' + taille;
function libBon(dest, taille) { return dest + ' · ' + LIB_TAILLE[taille]; }

function nouvelEnvoi(dateDepart, scelle) {
  const e = { id: uid(), dateDepart, scelle: (scelle || '').trim().toUpperCase(), plaque: '', chauffeur: '', palettes: '', cages: '',
    statut: 'ouvert', creeLe: Date.now(), partiLe: null, colis: [], bons: {}, photos: {}, photosManquantes: [] };
  db.envois.push(e); save(); return e;
}

/* ---------------- Alerte d'ancienneté en cage ---------------- */
const H24 = 24 * 3600e3, H48 = 48 * 3600e3;
function age(c) { return Date.now() - c.scanLe; }
function niveau(c) { if (c.etat !== 'en_cage') return ''; const a = age(c); return a >= H48 ? 'rouge' : a > H24 ? 'orange' : ''; }
function ageTxt(c) { const h = Math.floor(age(c) / 3600e3); return h >= 48 ? Math.floor(h / 24) + ' j' : h + ' h'; }
function alertes() {
  const out = [], e = envoiOuvert();
  if (e) {
    const r = e.colis.filter(c => niveau(c) === 'rouge'), o = e.colis.filter(c => niveau(c) === 'orange');
    if (r.length) out.push({ bg: 'var(--errbg)', fg: 'var(--err)', texte: `${r.length} colis en cage depuis 48 h ou plus`, jdw: r });
    if (o.length) out.push({ bg: 'var(--warnbg)', fg: 'var(--warn)', texte: `${o.length} colis en cage depuis plus de 24 h`, jdw: o });
  }
  const dernier = db.envois.filter(x => x.statut === 'parti').sort((a, b) => b.partiLe - a.partiLe)[0];
  if (dernier && dernier.nonCharges && dernier.nonCharges.length && Date.now() - dernier.partiLe < H48)
    out.push({ bg: 'var(--errbg)', fg: 'var(--err)', texte: `Départ du ${frDate(dernier.dateDepart)} : ${dernier.nonCharges.length} colis scannés en cage mais pas chargés (à retrouver)`, jdw: dernier.nonCharges });
  return out;
}

/* ---------------- Photos (IndexedDB) ---------------- */
let idbP;
function idb() {
  if (!idbP) idbP = new Promise((res, rej) => {
    const r = indexedDB.open('retours-photos', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('photos');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return idbP;
}
async function photoPut(id, blob) { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction('photos', 'readwrite'); t.objectStore('photos').put(blob, id); t.oncomplete = res; t.onerror = () => rej(t.error); }); }
async function photoGet(id) { const d = await idb(); return new Promise((res, rej) => { const r = d.transaction('photos').objectStore('photos').get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function photoDel(id) { const d = await idb(); return new Promise(res => { const t = d.transaction('photos', 'readwrite'); t.objectStore('photos').delete(id); t.oncomplete = res; t.onerror = res; }); }

async function compresser(file) {
  const MAX = 1600;
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) { bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
  const w0 = bmp.width, h0 = bmp.height, k = Math.min(1, MAX / Math.max(w0, h0));
  const c = document.createElement('canvas'); c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.6));
}

/* ---------------- Son, vibration, toast ---------------- */
let actx;
function bip(ok) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = ok ? 1320 : 220; o.type = ok ? 'sine' : 'square';
    g.gain.value = 0.15; o.connect(g); g.connect(actx.destination);
    o.start(); o.stop(actx.currentTime + (ok ? 0.12 : 0.5));
  } catch (e) { /* pas de son */ }
  if (navigator.vibrate) navigator.vibrate(ok ? 60 : [200, 80, 200]);
}
let toastT;
function toast(t) { const el = document.getElementById('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600); }

/* ---------------- Navigation ---------------- */
let V = { view: 'home' };
let scanMsg = null;     // dernier message de scan
let pending = null;     // colis XL en attente de précisions
let armDel = null;      // suppression en 2 temps
let clavier = false;    // clavier virtuel affiché sur les champs de scan
let chargeMsg = null;   // dernier message du scan de chargement
const champScan = id => `<input id="${id}" class="fld mono" style="font-size:18px" inputmode="${clavier ? 'text' : 'none'}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="JDW…">`;
function go(v) { V = v; scanMsg = null; chargeMsg = null; pending = null; armDel = null; render(); window.scrollTo(0, 0); }

const ICON_BACK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke-width="2.5" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>';
const ICON_GEAR = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
function topbar(title, sub, cls, back) {
  return `<header class="top ${cls || ''}">${back ? `<button class="iconbtn" data-act="${back}" aria-label="Retour">${ICON_BACK}</button>` : ''}
  <div class="grow">${sub ? `<span class="sub">${esc(sub)}</span>` : ''}<h1>${esc(title)}</h1></div>
  ${!back ? `<button class="iconbtn" data-act="reglages" aria-label="Réglages">${ICON_GEAR}</button>` : ''}</header>`;
}

/* ---------------- Écrans ---------------- */
function vHome() {
  const e = envoiOuvert();
  const op = db.settings.operateur ? 'Op. : ' + db.settings.operateur : 'JoyExpress · ' + db.settings.station;
  if (!e) {
    return topbar('Retours du jour', op) + `<main class="body">
      <div class="card"><span class="lbl">Préparer le prochain départ</span>
        <label class="lbl" for="nd">Date de départ des retours</label><input id="nd" type="date" class="fld" value="${demain()}">
        <label class="lbl" for="ns">N° de scellé (scanner ou taper)</label><input id="ns" class="fld mono" placeholder="ex. 000007256FR" autocomplete="off">
        <button class="btn dark" data-act="creer">Commencer</button></div>
      <div class="spacer"></div>
      <button class="btn ghost" data-act="histo">Historique et export Excel</button></main>`;
  }
  const al = alertes().map(a => `<details class="banner" style="background:${a.bg};color:${a.fg}"><summary>${esc(a.texte)}</summary>
    <div class="mono" style="font-weight:500;margin-top:6px;color:var(--ink)">${a.jdw.map(c => esc(c.jdw) + ' · ' + esc(libBon(c.dest, c.taille)) + ' ' + c.cat + (c.etat === 'en_cage' ? ' · ' + ageTxt(c) : '')).join('<br>')}</div></details>`).join('');
  const tiles = dest => TAILLES.map(t => {
    const rc = compte(e, dest, t, 'RC'), as = compte(e, dest, t, 'AS'), n = rc + as, b = e.bons[bonKey(dest, t)];
    let st = ['À faire', 'p-todo'];
    if (n && b && b.n === n) st = ['Bon imprimé', 'p-ok']; else if (n && b) st = ['À réimprimer', 'p-run']; else if (n) st = ['En cours', 'p-run'];
    const col = dest === 'PARIS' ? 'var(--paris)' : 'var(--lyon)';
    return `<button class="tile" style="${n && !(b && b.n === n) ? 'border-color:' + col : ''}" data-act="scan" data-dest="${dest}" data-taille="${t}">
      <span class="t">${LIB_TAILLE[t]}</span><span class="n" style="color:${col}">${n}</span>
      <span class="d">RC ${rc} · AS ${as}</span><span class="pill ${st[1]}">${st[0]}</span></button>`;
  }).join('');
  return topbar('Retours du jour', op) + `<main class="body">${al}
    <div class="card" style="border:2px solid var(--ink)">
      <div class="grid2"><div style="display:flex;flex-direction:column;gap:4px"><label class="lbl" for="dd">Départ des retours</label><input id="dd" type="date" class="fld" value="${esc(e.dateDepart)}" data-chg="date"></div>
      <div style="display:flex;flex-direction:column;gap:4px"><label class="lbl" for="sc">N° de scellé</label><input id="sc" class="fld mono" value="${esc(e.scelle)}" data-chg="scelle" autocomplete="off"></div></div></div>
    <span class="sec" style="color:var(--paris)">COLIS RETOUR POUR PARIS</span><div class="grid2">${tiles('PARIS')}</div>
    <span class="sec" style="color:var(--lyon)">COLIS RETOUR POUR LYON</span><div class="grid2">${tiles('LYON')}</div>
    <div class="spacer"></div>
    <button class="btn dark" data-act="depart">Départ du camion (photos, contrôle)</button>
    <div class="grid2"><button class="btn ghost small" data-act="trace" data-id="${e.id}">Traçabilité</button><button class="btn ghost small" data-act="histo">Historique</button></div>
  </main>`;
}

function vScan() {
  const e = envoiOuvert(); if (!e) { V = { view: 'home' }; return vHome(); }
  const { dest, taille } = V, cls = dest.toLowerCase();
  V.cat = V.cat || 'RC';
  const liste = colisDe(e, dest, taille).slice().reverse();
  const rc = compte(e, dest, taille, 'RC'), as = compte(e, dest, taille, 'AS');
  let zone;
  if (pending) {
    const isLyonXL = dest === 'LYON' && taille === 'XL';
    zone = `<div class="card" style="border:2px solid var(--${cls})">
      <span class="lbl">Colis scanné</span><span class="mono" style="font-size:18px;font-weight:700">${esc(pending.jdw)}</span>
      <span class="lbl">Catégorie</span>
      <div class="grid2">${CATS.map(c => `<button class="seg ${c.toLowerCase()} ${pending.cat === c ? 'on' : ''}" data-act="pcat" data-v="${c}">${c}</button>`).join('')}</div>
      ${isLyonXL ? `<span class="lbl">Type (pour le bon Lyon XL)</span><div class="grid3">${TYPES_LYON.map(([v, l]) => `<button class="opt ${pending.type === v ? 'on' : ''}" data-act="ptype" data-v="${v}">${l}</button>`).join('')}</div>` : ''}
      <label class="lbl" for="prod">Produit ${isLyonXL ? '' : '(facultatif)'}</label>
      <input id="prod" class="fld" value="${esc(pending.produit || '')}" placeholder="ex. Lave-vaisselle TCL" autocomplete="off">
      <div class="grid2"><button class="btn ghost small" data-act="pannule">Annuler</button><button class="btn ${cls === 'paris' ? 'blue' : 'orange'} small" data-act="pvalide">Valider ce colis</button></div></div>`;
  } else {
    zone = `<div class="scanzone ${cls}"><label class="lbl" for="scan">Appuyez sur la gâchette (ou tapez le JDW puis Entrée)</label>
      ${champScan('scan')}
      <div class="grid2"><button class="btn ghost small" data-act="clavier">${clavier ? 'Masquer le clavier' : 'Taper à la main'}</button><button class="btn ghost small" data-act="ajout" data-for="scan">Ajouter</button></div></div>`;
  }
  const m = scanMsg ? `<div class="msg ${scanMsg.k}"><span>${esc(scanMsg.t)}</span>${scanMsg.jdw ? `<span class="mono">${esc(scanMsg.jdw)}</span>` : ''}</div>` : '';
  const rows = liste.map(c => `<div class="row" style="${niveau(c) === 'rouge' ? 'background:var(--errbg)' : niveau(c) === 'orange' ? 'background:var(--warnbg)' : ''}"><span class="mono">${esc(c.jdw)}${niveau(c) ? ` <b style="font-family:inherit;font-size:12px;color:var(--${niveau(c) === 'rouge' ? 'err' : 'warn'})">${ageTxt(c)}</b>` : ''}${c.produit ? `<br><span class="hint" style="font-family:inherit">${esc(c.produit)}${c.type ? ' · ' + esc(c.type) : ''}</span>` : ''}</span>
    <span style="display:flex;align-items:center;gap:6px"><span class="tag ${c.cat.toLowerCase()}">${c.cat}</span>
    <button class="del" data-act="del" data-jdw="${esc(c.jdw)}">${armDel === c.jdw ? 'Confirmer ?' : 'Suppr.'}</button></span></div>`).join('');
  return topbar(libBon(dest, taille), 'DÉPART ' + frJour(e.dateDepart).toUpperCase(), cls, 'home') + `<main class="body">
    <span class="lbl">Catégorie en cours (cage)</span>
    <div class="grid2">${CATS.map(c => `<button class="seg ${c.toLowerCase()} ${V.cat === c ? 'on' : ''}" data-act="cat" data-v="${c}">${c} · ${c === 'RC' ? rc : as}</button>`).join('')}</div>
    ${zone}${m}
    <div class="list"><div class="row lbl"><span>${liste.length} colis scannés</span></div>${rows || '<div class="row hint">Aucun colis pour l\'instant.</div>'}</div>
    <div class="spacer"></div>
    <button class="btn ${cls === 'paris' ? 'blue' : 'orange'}" data-act="bon" ${liste.length ? '' : 'disabled'}>Terminer · Bon de livraison</button>
  </main>`;
}

function vBon() {
  const e = getEnvoi(V.id) || envoiOuvert(); const { dest, taille } = V, cls = dest.toLowerCase();
  const n = colisDe(e, dest, taille).length, b = e.bons[bonKey(dest, taille)];
  return topbar('Bon ' + libBon(dest, taille), 'APERÇU AVANT IMPRESSION', cls, 'scan-back') + `<main class="body">
    <div class="card" style="padding:8px;overflow:auto"><div id="apercu" style="transform-origin:0 0">${bonHTML(e, dest, taille)}</div></div>
    <p class="hint" style="margin:0">Le n° de scellé, la date et le nombre de colis sont remplis par l'appli. Le chauffeur, la plaque et les signatures se remplissent à la main.</p>
    ${b ? `<div class="msg ok"><span>Dernière impression : ${frDateHeure(b.at)} (${b.n} colis)</span></div>` : ''}
    <div class="spacer"></div>
    <button class="btn ${cls === 'paris' ? 'blue' : 'orange'}" data-act="imprimer">Imprimer (${n} colis)</button>
    <button class="btn ghost small" data-act="home">Retour à l'accueil</button>
  </main>`;
}

function vDepart() {
  const e = envoiOuvert(); if (!e) { V = { view: 'home' }; return vHome(); }
  const s = db.settings, nPal = Math.max(1, parseInt(e.palettes, 10) || 1);
  const sel = (id, list, val, chg) => `<select id="${id}" class="fld" data-chg="${chg}"><option value="">Choisir…</option>${list.map(x => `<option ${x === val ? 'selected' : ''}>${esc(x)}</option>`).join('')}${val && !list.includes(val) ? `<option selected>${esc(val)}</option>` : ''}</select>`;
  const cells = dest => TAILLES.flatMap(t => CATS.map(c => `<span>${compte(e, dest, t, c)}</span>`)).join('');
  const total = e.colis.length, restants = e.colis.filter(c => c.etat !== 'charge');
  const bonsAImprimer = []; DESTS.forEach(d => TAILLES.forEach(t => { const n = colisDe(e, d, t).length, b = e.bons[bonKey(d, t)]; if (n && !(b && b.n === n)) bonsAImprimer.push(libBon(d, t)); }));
  const slots = photoSlots(e, nPal);
  const manque = slots.filter(p => !e.photos[p.k]);
  const champs = [];
  if (!e.scelle) champs.push('scellé'); if (!e.plaque) champs.push('plaque'); if (!e.chauffeur) champs.push('chauffeur');
  return topbar('Départ du camion', frJour(e.dateDepart).toUpperCase(), '', 'home') + `<main class="body">
    <div class="grid2">
      <div style="display:flex;flex-direction:column;gap:4px;grid-column:1/-1"><label class="lbl" for="sc2">N° de scellé</label><input id="sc2" class="fld mono" value="${esc(e.scelle)}" data-chg="scelle" autocomplete="off"></div>
      <div style="display:flex;flex-direction:column;gap:4px"><label class="lbl" for="pl">Plaque</label>${sel('pl', s.plaques, e.plaque, 'plaque')}</div>
      <div style="display:flex;flex-direction:column;gap:4px"><label class="lbl" for="ch">Chauffeur</label>${sel('ch', s.chauffeurs, e.chauffeur, 'chauffeur')}</div>
      <div style="display:flex;flex-direction:column;gap:4px"><label class="lbl" for="pa">Palettes</label><input id="pa" class="fld" inputmode="numeric" value="${esc(e.palettes)}" data-chg="palettes"></div>
      <div style="display:flex;flex-direction:column;gap:4px"><label class="lbl" for="ca">Rolls / cages</label><input id="ca" class="fld" inputmode="numeric" value="${esc(e.cages)}" data-chg="cages"></div>
    </div>
    <div class="scanzone"><label class="lbl" for="charge">Chargement : scannez chaque colis mis dans le camion</label>
      ${champScan('charge')}
      <div class="grid2"><button class="btn ghost small" data-act="clavier">${clavier ? 'Masquer le clavier' : 'Taper à la main'}</button><button class="btn ghost small" data-act="ajout" data-for="charge">Charger</button></div>
      ${chargeMsg ? `<div class="msg ${chargeMsg.k}"><span>${esc(chargeMsg.t)}</span>${chargeMsg.jdw ? `<span class="mono">${esc(chargeMsg.jdw)}</span>` : ''}</div>` : ''}
      <div class="msg ${restants.length ? 'warn' : 'ok'}"><span>Chargés : ${total - restants.length} / ${total}</span>
        ${restants.length ? `<span style="font-weight:500">Pas encore chargés : <span class="mono" style="font-size:13px">${restants.slice(0, 6).map(c => esc(c.jdw)).join(', ')}${restants.length > 6 ? '…' : ''}</span></span>` : ''}</div>
    </div>
    <div class="card"><span class="lbl">Contrôle du camion</span>
      <div class="ctrl"><span></span><b style="color:var(--rc)">S RC</b><b style="color:var(--as)">S AS</b><b style="color:var(--rc)">XL RC</b><b style="color:var(--as)">XL AS</b>
        <b style="color:var(--paris)">PARIS</b>${cells('PARIS')}<b style="color:var(--lyon)">LYON</b>${cells('LYON')}</div>
      ${bonsAImprimer.length ? `<div class="msg warn"><span>Bon à imprimer : ${esc(bonsAImprimer.join(', '))}</span></div>` : `<div class="msg ok"><span>${total} colis · tous les bons sont imprimés</span></div>`}
    </div>
    <span class="lbl">Photos (toucher pour prendre la photo)</span>
    <div class="grid3">${slots.map(p => `<button class="photo ${e.photos[p.k] ? 'done' : ''}" data-act="photo" data-k="${p.k}">${e.photos[p.k] ? `<img data-pid="${e.photos[p.k]}" alt="">` : ''}<span>${esc(p.l)}</span><span>${e.photos[p.k] ? 'OK' : '+ photo'}</span></button>`).join('')}</div>
    <input id="cam" type="file" accept="image/*" capture="environment" hidden>
    <div class="spacer"></div>
    ${champs.length ? `<div class="msg err"><span>À remplir : ${champs.join(', ')}</span></div>` : ''}
    ${restants.length && !champs.length ? `<div class="msg warn"><span>${restants.length} colis non chargé${restants.length > 1 ? 's' : ''} : ${restants.length > 1 ? 'ils seront signalés et reportés' : 'il sera signalé et reporté'} au prochain départ. Pensez à réimprimer les bons concernés avant le départ.</span></div>` : ''}
    <button class="btn dark" data-act="valider" ${champs.length || !total ? 'disabled' : ''}>${manque.length ? `Valider le départ (${manque.length} photo${manque.length > 1 ? 's' : ''} manquante${manque.length > 1 ? 's' : ''})` : 'Valider le départ'}</button>
  </main>`;
}

function photoSlots(e, nPal) {
  const s = [];
  DESTS.forEach(d => TAILLES.forEach(t => { if (colisDe(e, d, t).length) s.push({ k: 'bon-' + bonKey(d, t), l: 'Bon ' + d.charAt(0) + d.slice(1).toLowerCase() + ' ' + (t === 'XL' ? 'XL' : 'petits') }); }));
  s.push({ k: 'scelle', l: 'Scellé' });
  for (let i = 1; i <= nPal; i++) s.push({ k: 'palette-' + i, l: 'Palette ' + i });
  s.push({ k: 'camion', l: 'Camion' });
  return s;
}

function vTrace() {
  const e = getEnvoi(V.id); if (!e) { V = { view: 'home' }; return vHome(); }
  const s = db.settings;
  return topbar('Traçabilité du ' + frDate(e.dateDepart), e.statut === 'parti' ? 'DÉPART VALIDÉ' : 'EN PRÉPARATION', '', V.from || 'home') + `<main class="body">
    <span class="lbl">Aperçu du message WhatsApp</span>
    <div class="wa">${esc(texteWA(e))}</div>
    ${s.wa ? '' : '<div class="msg warn"><span>Ajoutez votre numéro WhatsApp dans les réglages (roue dentée sur l\'accueil).</span></div>'}
    <div class="spacer"></div>
    <button class="btn green" data-act="watout">Tout envoyer sur WhatsApp</button>
    <p class="hint" style="margin:0;text-align:center">Message + tableau Excel (.csv) + ${nbPhotos(e)} photo${nbPhotos(e) > 1 ? 's' : ''}. Dans la liste qui s'ouvre, touchez WhatsApp puis le contact de la superviseure.</p>
    <button class="btn ghost small" data-act="wa">Message seul (ouvre directement la conversation)</button>
    <div class="grid2"><button class="btn ghost small" data-act="xlsx" data-scope="one">Fichier Excel (.xlsx)</button><button class="btn ghost small" data-act="zip">Photos (.zip)</button></div>
  </main>`;
}

function vHisto() {
  const list = db.envois.slice().sort((a, b) => (b.dateDepart + b.creeLe).localeCompare(a.dateDepart + a.creeLe));
  return topbar('Historique', list.length + ' départ' + (list.length > 1 ? 's' : ''), '', 'home') + `<main class="body">
    <button class="btn dark" data-act="xlsx" data-scope="all">Exporter tout en Excel (registre)</button>
    <div class="list">${list.map(e => `<button class="row" style="width:100%;border:0;border-bottom:1px solid var(--line);background:#fff;text-align:left;cursor:pointer" data-act="trace" data-id="${e.id}" data-from="histo">
      <span><b>${frJour(e.dateDepart)}</b><br><span class="hint mono">${esc(e.scelle || 'sans scellé')}</span></span>
      <span style="text-align:right"><b>${e.colis.length} colis</b><br><span class="pill ${e.statut === 'parti' ? 'p-ok' : 'p-run'}">${e.statut === 'parti' ? 'Parti' : 'En cours'}</span></span></button>`).join('') || '<div class="row hint">Aucun départ enregistré.</div>'}</div>
  </main>`;
}

function vReglages() {
  const s = db.settings;
  const f = (id, l, v, ph, extra) => `<div style="display:flex;flex-direction:column;gap:4px"><label class="lbl" for="${id}">${l}</label><input id="${id}" class="fld" value="${esc(v)}" placeholder="${esc(ph || '')}" ${extra || ''}></div>`;
  return topbar('Réglages', 'Version ' + VERSION, '', 'home') + `<main class="body">
    <div class="card">
      ${f('s_wa', 'N° WhatsApp de la superviseure', s.wa, '06…', 'inputmode="tel"')}
      ${f('s_op', 'Nom de l\'opérateur', s.operateur, 'Prénom')}
      ${f('s_st', 'Station', s.station)}
      ${f('s_pl', 'Plaques (séparées par des virgules)', s.plaques.join(', '))}
      ${f('s_ch', 'Chauffeurs (séparés par des virgules)', s.chauffeurs.join(', '))}
      <button class="btn dark" data-act="savereg">Enregistrer</button>
    </div>
    <div class="card"><span class="lbl">Sauvegarde des données</span>
      <p class="hint" style="margin:0">Les données restent sur ce PDA. Faites une sauvegarde de temps en temps (photos non comprises : utilisez « Photos (.zip) »).</p>
      <div class="grid2"><button class="btn ghost small" data-act="backup">Sauvegarder</button><button class="btn ghost small" data-act="restore">Restaurer</button></div>
      <input id="restf" type="file" accept="application/json,.json" hidden>
    </div>
  </main>`;
}

/* ---------------- Rendu ---------------- */
function render() {
  const views = { home: vHome, scan: vScan, bon: vBon, depart: vDepart, trace: vTrace, histo: vHisto, reglages: vReglages };
  // garder une saisie de scan en cours si l'écran se redessine (ex. photo enregistrée pendant un scan)
  const enCours = {}; ['scan', 'charge'].forEach(id => { const i = document.getElementById(id); if (i && i.value && document.activeElement === i) enCours[id] = i.value; });
  document.getElementById('app').innerHTML = (views[V.view] || vHome)();
  Object.entries(enCours).forEach(([id, v]) => { const i = document.getElementById(id); if (i) { i.value = v; i.focus(); } });
  if (V.view === 'scan' && !pending) { const i = document.getElementById('scan'); if (i) i.focus(); }
  if (V.view === 'depart' && (chargeMsg || !clavier)) { const i = document.getElementById('charge'); if (i && chargeMsg) i.focus(); }
  if (V.view === 'bon') fitApercu();
  document.querySelectorAll('img[data-pid]').forEach(async img => { const b = await photoGet(img.dataset.pid); if (b) img.src = URL.createObjectURL(b); });
}
function fitApercu() {
  const a = document.getElementById('apercu'); if (!a) return;
  const W = 1050, avail = a.parentElement.clientWidth - 4, k = Math.min(1, avail / W);
  a.style.width = W + 'px'; a.style.transform = `scale(${k})`;
  a.parentElement.style.height = (a.scrollHeight * k + 16) + 'px';
}

/* ---------------- Scan ---------------- */
function ajouterJDW(raw) {
  { const i = document.getElementById('scan'); if (i) i.value = ''; }
  const e = envoiOuvert(); if (!e) return;
  const jdw = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!jdw) return;
  if (!JDW_RE.test(jdw)) { scanMsg = { k: 'err', t: 'Numéro refusé : un JDW = « JDW » + 12 chiffres', jdw }; bip(false); return render(); }
  for (const x of db.envois) {
    const c = x.colis.find(c => c.jdw === jdw);
    if (c) {
      const ou = x === e ? `déjà scanné (${libBon(c.dest, c.taille)} ${c.cat})` : `déjà parti le ${frDate(x.dateDepart)} (${libBon(c.dest, c.taille)} ${c.cat})`;
      scanMsg = { k: 'warn', t: 'Ignoré : ' + ou, jdw }; bip(false); return render();
    }
  }
  if (V.taille === 'XL') { pending = { jdw, cat: V.cat, type: '', produit: '' }; scanMsg = null; bip(true); return render(); }
  pushColis(e, { jdw, cat: V.cat });
}
function chargerJDW(raw) {
  { const i = document.getElementById('charge'); if (i) i.value = ''; }
  const e = envoiOuvert(); if (!e) return;
  const jdw = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!jdw) return;
  const c = e.colis.find(c => c.jdw === jdw);
  if (!c) {
    const autre = db.envois.find(x => x !== e && x.colis.some(y => y.jdw === jdw));
    chargeMsg = { k: 'err', t: autre ? `Ce colis est parti le ${frDate(autre.dateDepart)} : ne pas le charger` : 'Colis jamais scanné en cage : scannez-le d\'abord dans sa catégorie', jdw }; bip(false);
  } else if (c.etat === 'charge') { chargeMsg = { k: 'warn', t: 'Déjà chargé', jdw }; bip(false); }
  else { c.etat = 'charge'; c.chargeLe = Date.now(); save(); chargeMsg = { k: 'ok', t: `Chargé · ${libBon(c.dest, c.taille)} ${c.cat}`, jdw }; bip(true); }
  render();
}
function pushColis(e, p) {
  // etat / scanLe : prévus pour le suivi d'ancienneté en cage
  e.colis.push({ jdw: p.jdw, dest: V.dest, taille: V.taille, cat: p.cat, type: p.type || '', produit: (p.produit || '').trim(), scanLe: Date.now(), etat: 'en_cage' });
  save(); scanMsg = { k: 'ok', t: `Ajouté · ${LIB_TAILLE[V.taille]} ${p.cat}`, jdw: p.jdw }; pending = null; bip(true); render();
}

/* ---------------- Bons de livraison ---------------- */
function bandeau(dest, taille, suite) {
  const col = dest === 'PARIS' ? '#1D4ED8' : '#C2410C';
  return `<div class="pband" style="background:${col}"><span>${dest} · ${taille === 'XL' ? 'XL' : 'PETITS COLIS'}</span>${suite ? `<small>${suite}</small>` : ''}</div>`;
}
function bonHTML(e, dest, taille) {
  const list = colisDe(e, dest, taille), st = db.settings.station;
  if (dest === 'LYON' && taille === 'XL') {
    const lib = Object.fromEntries(TYPES_LYON);
    const rows = list.map(c => `<tr><td>${frDate(e.dateDepart)}</td><td>${esc(st)}</td><td>${esc(c.type ? c.type + ' / ' + lib[c.type] : '')}</td><td class="pjdw">${esc(c.jdw)}</td><td>${esc(c.produit)}</td></tr>`);
    while (rows.length < 6) rows.push('<tr><td style="height:22pt"></td><td></td><td></td><td></td><td></td></tr>');
    return `<div class="pg">
      ${bandeau(dest, taille, 'JoyExpress · Retour entrepôt Lyon')}
      <table class="pt lyt"><tr><th>Return Lyon Warehouse<br>Return Time</th><th>回收站点<br>station</th><th>单号类型<br>Pickup / Reject /<br>Recycling</th><th>运单号<br>numéro de livraison</th><th>商品名称<br>Product Name</th></tr>${rows.join('')}</table>
      <div class="lysig"><div>站点签字：<br>Station Signature<br><br>发货日期：<br>Date of send : <b>${frDate(e.dateDepart)}</b></div>
      <div>Lyon大件配送组签字：<br>Warehouse Lyon signature<br><br>接收日期：<br>Date of receipt :</div></div>
      <p style="font-size:9pt;margin-top:6mm">Scellé ${esc(e.scelle)} · ${list.length} colis · RC ${list.filter(c => c.cat === 'RC').length} · AS ${list.filter(c => c.cat === 'AS').length}</p></div>`;
  }
  const empty = '<td style="height:24pt"></td>';
  const rc = list.filter(c => c.cat === 'RC'), as = list.filter(c => c.cat === 'AS');
  const col = (titre, arr) => `<div><p class="ptitle">${titre} · ${arr.length}</p><div class="jdwcol">${arr.map(c => esc(c.jdw) + (c.produit ? ' – <span style="font-family:Arial">' + esc(c.produit) + '</span>' : '')).join('<br>') || '—'}</div></div>`;
  return `<div class="pg">
    ${bandeau(dest, taille, 'Retour ' + frDate(e.dateDepart) + ' · ' + list.length + ' colis')}
    <p class="ptitle">送货单/BON DE LIVRAISON – JOYLOGISTICS</p>
    <table class="pt"><tr><th>Date/日期</th><th>Site expéditeur/发车点</th><th>Numéro du scellé /封签号</th><th>Chauffeur/司机</th><th>Véhicule plaque/车牌号</th></tr>
      <tr><td class="pv" style="height:30pt">${frDate(e.dateDepart)}</td><td class="pv">${esc(st)}</td><td class="pv">${esc(e.scelle)}</td><td></td><td></td></tr></table>
    <div class="pcols" style="margin-top:6mm">
      <div><table class="pt"><tr><th colspan="2">Le dépôt exige que les informations suivantes soient renseignées.<br>发车前（Avant départ）</th></tr><tr><th>项目/items</th><th>数量/nombre</th></tr>
        <tr><td>Nombre de retours colis (逆向包裹数量)</td><td class="pv">${list.length}</td></tr>
        <tr><td>Nombre de produits surgelés（报废冻品数量）</td>${empty}</tr><tr><td>Nombre de bacs isothermiques (保温箱数量)</td>${empty}</tr>
        <tr><td>Nombre de palettes retour (托盘数量)</td>${empty}</tr><tr><td>Nombre de rolls / cages (笼车数量)</td>${empty}</tr></table></div>
      <div><table class="pt"><tr><th colspan="2">Confirmation d'entrepôt requise ; informations sur le depot non requises.<br>回车/返程（Retour）</th></tr><tr><th>项目/items</th><th>数量/nombre</th></tr>
        <tr><td>Nombre de retours colis (逆向确认包裹数量)</td>${empty}</tr><tr><td>Nombre de produits surgelés retour</td>${empty}</tr><tr><td>Bacs isothermiques retournés</td>${empty}</tr>
        <tr><td>Nombre de palettes retour (托盘数量)</td>${empty}</tr><tr><td>Nombre de rolls / cages retour</td>${empty}</tr></table></div>
    </div>
    <table class="pt" style="margin-top:6mm;width:75%"><tr><th>签字（Signature）<br>Fonction</th><th>Nom</th><th>Signature</th><th>Date</th></tr>
      <tr><td style="height:28pt">Chauffeur（司机）</td><td></td><td></td><td></td></tr><tr><td style="height:28pt">Réception / Tri (分拣)</td><td></td><td></td><td></td></tr><tr><td style="height:28pt">Responsable inverse (逆向签字)</td><td></td><td></td><td></td></tr></table>
  </div>
  <div class="pg">${bandeau(dest, taille, 'Annexe · liste des colis')}<p class="ptitle">${frDate(e.dateDepart)} · Scellé ${esc(e.scelle)} · ${list.length} colis</p>
    <div class="pcols">${col(LIB_TAILLE[taille] + ' RC', rc)}${col(LIB_TAILLE[taille] + ' AS', as)}</div></div>`;
}
function imprimer() {
  const e = getEnvoi(V.id) || envoiOuvert(); const { dest, taille } = V;
  document.getElementById('print').innerHTML = bonHTML(e, dest, taille);
  e.bons[bonKey(dest, taille)] = { at: Date.now(), n: colisDe(e, dest, taille).length }; save();
  setTimeout(() => { window.print(); render(); }, 50);
}

/* ---------------- Traçabilité ---------------- */
function texteWA(e) {
  const L = [`*RETOURS ${frDate(e.dateDepart)} · ${db.settings.station}*`,
    `Scellé ${e.scelle || '?'} · ${e.plaque || 'plaque ?'} · ${e.chauffeur || 'chauffeur ?'}`,
    `Total : ${e.colis.length} colis${e.palettes ? ' · ' + e.palettes + ' palette(s)' : ''}${e.cages ? ' · ' + e.cages + ' cage(s)' : ''}`];
  DESTS.forEach(d => {
    const cd = colisDe(e, d); if (!cd.length) return;
    L.push('', `*${d} (${cd.length})*`);
    ['XL', 'Small'].forEach(t => CATS.forEach(c => {
      const a = cd.filter(x => x.taille === t && x.cat === c); if (!a.length) return;
      L.push(`_${t} ${c} (${a.length})_`);
      a.forEach(x => L.push(x.jdw + (x.produit ? ' · ' + x.produit : '') + (x.type ? ' · ' + x.type : '')));
    }));
  });
  if (e.nonCharges && e.nonCharges.length) {
    L.push('', `⚠ *Scannés en cage mais PAS chargés (${e.nonCharges.length})*`);
    e.nonCharges.forEach(x => L.push(`${x.jdw} · ${x.dest} ${x.taille} ${x.cat}`));
  }
  const ouvert = envoiOuvert();
  if (ouvert) {
    const vieux = ouvert.colis.filter(c => niveau(c));
    if (vieux.length) { L.push('', `⚠ *En cage depuis plus de 24 h (${vieux.length})*`); vieux.forEach(x => L.push(`${x.jdw} · ${x.dest} ${x.taille} ${x.cat} · ${ageTxt(x)}`)); }
  }
  if (e.statut === 'parti') {
    const slots = photoSlots(e, Math.max(1, parseInt(e.palettes, 10) || 1)), ok = slots.filter(p => e.photos[p.k]).length;
    L.push('', `Photos : ${ok}/${slots.length}${ok === slots.length ? ' ✓' : ' (manquantes : ' + slots.filter(p => !e.photos[p.k]).map(p => p.l).join(', ') + ')'}`);
  } else L.push('', '(départ pas encore validé)');
  if (db.settings.operateur) L.push('Opérateur : ' + db.settings.operateur);
  return L.join('\n');
}
const nbPhotos = e => Object.keys(e.photos || {}).length;
function csvTraca(e) {
  const q = v => { v = v == null ? '' : String(v); return /[;"\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const L = [['Date départ', 'N° scellé', 'Plaque', 'Chauffeur', 'N° JDW', 'Destination', 'Catégorie', 'Type', 'Produit', 'Entré en cage le', 'Chargé le', 'État']];
  e.colis.forEach(c => L.push([frDate(e.dateDepart), e.scelle, e.plaque, e.chauffeur, c.jdw, c.dest, c.taille + ' ' + c.cat, c.type, c.produit, frDateHeure(c.scanLe), c.chargeLe ? frDateHeure(c.chargeLe) : '', c.etat === 'charge' ? 'Chargé' : 'En cage']));
  (e.nonCharges || []).forEach(c => L.push([frDate(e.dateDepart), e.scelle, e.plaque, e.chauffeur, c.jdw, c.dest, c.taille + ' ' + c.cat, c.type, c.produit, frDateHeure(c.scanLe), '', 'NON CHARGÉ (reporté)']));
  // ; et BOM UTF-8 : s'ouvre directement dans Excel français
  return new Blob(['\ufeff' + L.map(r => r.map(q).join(';')).join('\r\n')], { type: 'text/csv' });
}
async function toutEnvoyer(e) {
  const base = `Retours_${e.dateDepart}_${e.scelle || 'sans-scelle'}`;
  const files = [new File([csvTraca(e)], base + '.csv', { type: 'text/csv' })];
  for (const [k, id] of Object.entries(e.photos || {})) {
    const b = await photoGet(id); if (b) files.push(new File([b], `${e.dateDepart}_${e.scelle || 'sans-scelle'}_${k}.jpg`, { type: 'image/jpeg' }));
  }
  const text = texteWA(e);
  const essais = [{ files, text }, { files, text: undefined }, { files: files.slice(0, 1), text }];
  for (const d of essais) {
    if (navigator.canShare && navigator.canShare({ files: d.files })) {
      try { await navigator.share(d.text ? { files: d.files, text: d.text } : { files: d.files }); if (d.files.length < files.length) toast('Photos non jointes : utilisez « Photos (.zip) »'); return; }
      catch (err) { if (err && err.name === 'AbortError') return; }
    }
  }
  toast('Partage de fichiers impossible sur cet appareil : envoi du message seul');
  const n = numWA(db.settings.wa); if (n) window.location.href = 'https://wa.me/' + n + '?text=' + encodeURIComponent(text);
}
function numWA(n) { let d = String(n || '').replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (d.length === 10 && d.startsWith('0')) d = '33' + d.slice(1); return d; }

function classeur(envois) {
  const XLSX = window.XLSX;
  const env = [['Date', 'N° scellé', 'Plaque', 'Chauffeur', 'Paris XL RC', 'Paris XL AS', 'Paris Small RC', 'Paris Small AS', 'Total Paris', 'Lyon XL RC', 'Lyon XL AS', 'Lyon Small RC', 'Lyon Small AS', 'Total Lyon', 'TOTAL COLIS', 'Palettes', 'Cages', 'Photos', 'Statut', 'Validé le']];
  const jdw = [['Date', 'N° scellé', 'N° JDW', 'Destination', 'Catégorie', 'Type', 'Produit', 'Entré en cage le', 'Chargé le', 'État']];
  const mois = {};
  envois.slice().sort((a, b) => a.dateDepart.localeCompare(b.dateDepart)).forEach(e => {
    const v = []; let tot = 0;
    DESTS.forEach(d => { let td = 0; ['XL', 'Small'].forEach(t => CATS.forEach(c => { const n = compte(e, d, t, c); v.push(n); td += n; })); v.push(td); tot += td; });
    const slots = photoSlots(e, Math.max(1, parseInt(e.palettes, 10) || 1));
    const num = x => x === '' || x == null || isNaN(+x) ? x : +x;
    env.push([frDate(e.dateDepart), e.scelle, e.plaque, e.chauffeur, ...v, tot, num(e.palettes), num(e.cages), slots.filter(p => e.photos[p.k]).length + '/' + slots.length, e.statut === 'parti' ? 'Parti' : 'En cours', e.partiLe ? frDateHeure(e.partiLe) : '']);
    e.colis.forEach(c => jdw.push([frDate(e.dateDepart), e.scelle, c.jdw, c.dest, c.taille + ' ' + c.cat, c.type, c.produit, frDateHeure(c.scanLe), c.chargeLe ? frDateHeure(c.chargeLe) : '', c.etat === 'charge' ? 'Chargé' : 'En cage' + (c.reporteDu ? ' (reporté du ' + frDate(c.reporteDu) + ')' : '')]));
    (e.nonCharges || []).forEach(c => jdw.push([frDate(e.dateDepart), e.scelle, c.jdw, c.dest, c.taille + ' ' + c.cat, c.type, c.produit, frDateHeure(c.scanLe), '', 'NON CHARGÉ (reporté)']));
    const m = e.dateDepart.slice(0, 7); mois[m] = mois[m] || [0, 0, 0, 0];
    mois[m][0]++; mois[m][1] += colisDe(e, 'PARIS').length; mois[m][2] += colisDe(e, 'LYON').length; mois[m][3] += e.colis.length;
  });
  const rec = [['Mois', 'Camions', 'Paris', 'Lyon', 'Total colis'], ...Object.keys(mois).sort().map(m => [m.slice(5) + '/' + m.slice(0, 4), ...mois[m]])];
  const wb = XLSX.utils.book_new();
  const add = (rows, name, w) => { const ws = XLSX.utils.aoa_to_sheet(rows); ws['!cols'] = w.map(x => ({ wch: x })); XLSX.utils.book_append_sheet(wb, ws, name); };
  add(env, 'Envois', [11, 14, 11, 12, 7, 7, 7, 7, 8, 7, 7, 7, 7, 8, 9, 8, 7, 8, 9, 15]);
  add(jdw, 'JDW', [11, 14, 18, 11, 10, 10, 28, 15, 15, 24]);
  add(rec, 'Récap', [10, 9, 8, 8, 10]);
  return new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
async function partagerOuTelecharger(blob, nom) {
  const f = new File([blob], nom, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [f] })) {
    try { await navigator.share({ files: [f], title: nom }); return; } catch (err) { if (err && err.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nom; document.body.appendChild(a); a.click(); a.remove();
  toast('Fichier enregistré : ' + nom);
}
async function zipPhotos(e) {
  const z = new window.JSZip(); let n = 0;
  for (const [k, id] of Object.entries(e.photos)) { const b = await photoGet(id); if (b) { z.file(`${e.dateDepart}_${e.scelle || 'sans-scelle'}_${k}.jpg`, b); n++; } }
  if (!n) return toast('Aucune photo pour ce départ');
  partagerOuTelecharger(await z.generateAsync({ type: 'blob' }), `Photos_retours_${e.dateDepart}_${e.scelle || ''}.zip`);
}

/* ---------------- Événements ---------------- */
let photoCible = null;
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b || b.disabled) return;
  const a = b.dataset.act, e = envoiOuvert();
  switch (a) {
    case 'home': return go({ view: 'home' });
    case 'reglages': return go({ view: 'reglages' });
    case 'histo': return go({ view: 'histo' });
    case 'depart': return go({ view: 'depart' });
    case 'trace': return go({ view: 'trace', id: b.dataset.id, from: b.dataset.from || 'home' });
    case 'creer': {
      const d = document.getElementById('nd').value || demain();
      nouvelEnvoi(d, document.getElementById('ns').value); return go({ view: 'home' });
    }
    case 'scan': return go({ view: 'scan', dest: b.dataset.dest, taille: b.dataset.taille, cat: 'RC' });
    case 'scan-back': return go({ view: 'scan', dest: V.dest, taille: V.taille, cat: 'RC' });
    case 'cat': V.cat = b.dataset.v; return render();
    case 'ajout': return b.dataset.for === 'charge' ? chargerJDW(document.getElementById('charge').value) : ajouterJDW(document.getElementById('scan').value);
    case 'clavier': { clavier = !clavier; render(); const i = document.getElementById(V.view === 'depart' ? 'charge' : 'scan'); if (i) i.focus(); return; }
    case 'pcat': pending.cat = b.dataset.v; pending.produit = document.getElementById('prod').value; return render();
    case 'ptype': pending.type = b.dataset.v; pending.produit = document.getElementById('prod').value; return render();
    case 'pannule': pending = null; scanMsg = null; return render();
    case 'pvalide': {
      pending.produit = document.getElementById('prod').value;
      if (V.dest === 'LYON' && !pending.type) { toast('Choisissez le type : Pickup, Refus ou Recyclage'); bip(false); return; }
      return pushColis(e, pending);
    }
    case 'del': {
      const j = b.dataset.jdw;
      if (armDel !== j) { armDel = j; return render(); }
      e.colis = e.colis.filter(c => c.jdw !== j); armDel = null; save(); scanMsg = { k: 'warn', t: 'Colis supprimé', jdw: j }; return render();
    }
    case 'bon': return go({ view: 'bon', dest: V.dest, taille: V.taille });
    case 'imprimer': return imprimer();
    case 'photo': photoCible = b.dataset.k; return document.getElementById('cam').click();
    case 'valider': {
      const slots = photoSlots(e, Math.max(1, parseInt(e.palettes, 10) || 1));
      e.photosManquantes = slots.filter(p => !e.photos[p.k]).map(p => p.l);
      const nc = e.colis.filter(c => c.etat !== 'charge');
      e.nonCharges = nc.map(c => Object.assign({}, c));
      e.colis = e.colis.filter(c => c.etat === 'charge');
      e.statut = 'parti'; e.partiLe = Date.now();
      if (nc.length) { // reportés au prochain départ, avec leur date d'entrée en cage d'origine
        const d = new Date(e.dateDepart + 'T12:00:00'); d.setDate(d.getDate() + 1);
        const n = nouvelEnvoi(isoDay(d), ''); n.colis = nc.map(c => Object.assign({}, c, { etat: 'en_cage', reporteDu: e.dateDepart }));
      }
      save(); toast('Départ validé'); return go({ view: 'trace', id: e.id, from: 'home' });
    }
    case 'wa': {
      const x = getEnvoi(V.id), n = numWA(db.settings.wa);
      if (!n) { toast('Numéro WhatsApp manquant dans les réglages'); return; }
      window.location.href = 'https://wa.me/' + n + '?text=' + encodeURIComponent(texteWA(x)); return;
    }
    case 'xlsx': {
      if (b.dataset.scope === 'all') return partagerOuTelecharger(classeur(db.envois), `Registre_retours_${isoDay(new Date())}.xlsx`);
      const x = getEnvoi(V.id); return partagerOuTelecharger(classeur([x]), `Retours_${x.dateDepart}_${x.scelle || ''}.xlsx`);
    }
    case 'zip': return zipPhotos(getEnvoi(V.id));
    case 'watout': return toutEnvoyer(getEnvoi(V.id));
    case 'savereg': {
      const val = id => document.getElementById(id).value.trim(), lst = id => val(id).split(',').map(s => s.trim()).filter(Boolean);
      Object.assign(db.settings, { wa: val('s_wa'), operateur: val('s_op'), station: val('s_st') || 'Marseille-Vitrolles', plaques: lst('s_pl'), chauffeurs: lst('s_ch') });
      save(); toast('Réglages enregistrés'); return go({ view: 'home' });
    }
    case 'backup': {
      const blob = new Blob([JSON.stringify(db, null, 1)], { type: 'application/json' });
      return partagerOuTelecharger(blob, `Sauvegarde_retours_${isoDay(new Date())}.json`);
    }
    case 'restore': return document.getElementById('restf').click();
  }
});

document.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter') return;
  if (ev.target.id === 'scan') { ev.preventDefault(); return ajouterJDW(ev.target.value); }
  if (ev.target.id === 'charge') { ev.preventDefault(); return chargerJDW(ev.target.value); }
  if (ev.target.id === 'prod') { ev.preventDefault(); document.querySelector('[data-act="pvalide"]').click(); }
  if (ev.target.id === 'ns') { ev.preventDefault(); document.querySelector('[data-act="creer"]').click(); }
});

document.addEventListener('change', async ev => {
  const t = ev.target;
  if (t.dataset.chg) {
    const e = envoiOuvert(); if (!e) return;
    const k = t.dataset.chg, v = t.value.trim();
    if (k === 'date') e.dateDepart = v || e.dateDepart;
    else e[k] = k === 'scelle' ? v.toUpperCase() : v;
    save(); if (k === 'palettes' || k === 'scelle' || k === 'plaque' || k === 'chauffeur') render();
    return;
  }
  if (t.id === 'cam' && t.files[0] && photoCible) {
    const e = envoiOuvert(); toast('Photo en cours d\'enregistrement…');
    try {
      const blob = await compresser(t.files[0]), id = uid();
      if (e.photos[photoCible]) await photoDel(e.photos[photoCible]);
      await photoPut(id, blob); e.photos[photoCible] = id; save();
      toast(`Photo enregistrée (${Math.round(blob.size / 1024)} Ko)`); render();
    } catch (err) { toast('Erreur photo : ' + err.message); }
    t.value = '';
  }
  if (t.id === 'restf' && t.files[0]) {
    try {
      const d = JSON.parse(await t.files[0].text());
      if (!Array.isArray(d.envois)) throw new Error('fichier non reconnu');
      db = Object.assign(defaults(), d); db.settings = Object.assign(defaults().settings, d.settings || {}); save();
      toast('Données restaurées'); go({ view: 'home' });
    } catch (err) { toast('Restauration impossible : ' + err.message); }
  }
});

window.addEventListener('afterprint', () => { document.getElementById('print').innerHTML = ''; });
window.addEventListener('resize', () => { if (V.view === 'bon') fitApercu(); });
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // Nouvelle version installée : on recharge une fois pour l'afficher tout de suite
  const avaitUnSW = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (avaitUnSW && !window.__recharge) { window.__recharge = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => {
    r.update();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') r.update(); });
  }).catch(() => {});
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
render();
