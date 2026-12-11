// Storage + sync. Everything is saved on this device first (IndexedDB), then synced
// to the private GitHub data repo when one is set up in Settings.
const DBN = 'pance-hub', ST = 'kv';
let _db;
function db() {
  if (_db) return _db;
  _db = new Promise((res, rej) => {
    const r = indexedDB.open(DBN, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return _db;
}
export async function idbGet(k) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(ST).objectStore(ST).get(k); t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error); });
}
export async function idbSet(k, v) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(ST, 'readwrite'); t.objectStore(ST).put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
}

/* ---------------- settings (this device only) ---------------- */
const SK = 'ph-settings';
export const settings = Object.assign({
  owner: '', repo: 'pance-hub-data', token: '', akey: '', model: 'claude-opus-5-5',
  autoDaily: true, wholeBlueprint: false, theme: '', perDay: 15
}, JSON.parse(localStorage.getItem(SK) || '{}'));
export function saveSettings() { localStorage.setItem(SK, JSON.stringify(settings)); }
export const ghOn = () => !!(settings.owner && settings.repo && settings.token);

/* ---------------- GitHub contents API ---------------- */
const API = 'https://api.github.com';
async function gh(path, opts = {}) {
  let r;
  try { r = await fetch(API + path, {
    ...opts,
    headers: { Authorization: 'Bearer ' + settings.token, Accept: 'application/vnd.github+json', ...(opts.headers || {}) },
    cache: 'no-store'
  }); } catch (e) { throw new Error("Couldn't reach GitHub. Check your internet connection, and turn off any ad or content blocker for this page, then try again."); }
  return r;
}
const rp = p => `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/contents/${p.split('/').map(encodeURIComponent).join('/')}`;
export function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  return bytesToB64(bytes);
}
export function bytesToB64(bytes) {
  let bin = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
export async function ghTest() {
  const r = await gh(`/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}`);
  if (r.status === 401) throw new Error('GitHub says the token is not valid. Make a new one and paste it again.');
  if (r.status === 404) throw new Error(`Can't see ${settings.owner}/${settings.repo}. Check the names, and that the token was given access to that repository.`);
  if (!r.ok) throw new Error('GitHub error ' + r.status);
  const j = await r.json();
  if (j.permissions && !j.permissions.push) throw new Error('The token can read but not write. Give it "Contents: Read and write".');
  return j;
}
export async function ghList(dir = '') {
  const r = await gh(rp(dir));
  if (r.status === 404) return [];
  if (!r.ok) throw new Error('GitHub list ' + r.status);
  const j = await r.json();
  return Array.isArray(j) ? j : [j];
}
// returns {text, sha} or null if missing
export async function ghGet(path) {
  const r = await gh(rp(path));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('GitHub read ' + r.status + ' ' + path);
  const j = await r.json();
  if (j.encoding === 'base64' && j.content) return { text: b64decode(j.content), sha: j.sha };
  const raw = await gh(rp(path), { headers: { Accept: 'application/vnd.github.raw+json' } });
  if (!raw.ok) throw new Error('GitHub raw ' + raw.status);
  return { text: await raw.text(), sha: j.sha };
}
export async function ghRawBlob(path) {
  const r = await gh(rp(path), { headers: { Accept: 'application/vnd.github.raw+json' } });
  if (!r.ok) return null;
  return await r.blob();
}
export async function ghPut(path, b64, sha, message) {
  const body = { message: message || ('Update ' + path), content: b64 };
  if (sha) body.sha = sha;
  const r = await gh(rp(path), { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  if (r.status === 409 || r.status === 422) { const e = new Error('conflict'); e.conflict = true; throw e; }
  if (!r.ok) throw new Error('GitHub save ' + r.status + ' ' + path);
  const j = await r.json();
  return j.content.sha;
}

/* ---------------- documents ---------------- */
// mine:     cards/tables/questions he added or edited  {cards:{id:{...,ts,del?}}, tables:{}, questions:{}}
// progress: notes, highlights, stars, mastered, answers, to-remember
// gen-YYYY-MM: generated daily question sets {date:{date, questions:[...], made}}
export const docs = { mine: emptyMine(), progress: emptyProg(), gen: {} };
export function emptyMine() { return { v: 1, cards: {}, tables: {}, questions: {} }; }
export function emptyProg() { return { v: 1, notes: {}, hl: {}, star: {}, done: {}, rem: {}, ans: {}, saveq: {}, used: {} }; }
const shas = {};
const dirty = new Set();

function mergeMap(a = {}, b = {}) {
  const out = { ...a };
  for (const k in b) { if (!out[k] || (b[k] && (b[k].ts || 0) > (out[k].ts || 0))) out[k] = b[k]; }
  return out;
}
export function mergeDoc(local, remote) {
  if (!remote) return local;
  const out = { ...remote, ...local };
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const a = local[k], b = remote[k];
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a)) out[k] = mergeMap(a, b);
  }
  return out;
}
function mergeGen(local, remote) {
  const out = { ...(remote || {}) };
  for (const d in local) if (!out[d] || (local[d].made || 0) >= (out[d].made || 0)) out[d] = local[d];
  return out;
}
const pathOf = name => name === 'mine' ? 'my-content.json' : name === 'progress' ? 'progress.json' : 'generated/' + name + '.json';

/* ---------------- status ---------------- */
let statusCb = () => {};
export function onStatus(cb) { statusCb = cb; }
function status(s, msg) { statusCb(s, msg); }

/* ---------------- load ---------------- */
export async function loadLocal() {
  docs.mine = (await idbGet('doc:mine')) || emptyMine();
  docs.progress = Object.assign(emptyProg(), (await idbGet('doc:progress')) || {});
  docs.gen = (await idbGet('doc:gen')) || {};
  for (const n of ((await idbGet('dirty')) || [])) dirty.add(n);
  return await idbGet('content');
}
export async function loadContent() {
  // 1) GitHub data repo, 2) ./data next to the app (local copy), 3) cached copy
  const cached = await idbGet('content');
  if (ghOn()) {
    try {
      const list = await ghList('');
      const f = list.find(x => x.name === 'content.json');
      if (f) {
        if (cached && (await idbGet('content-sha')) === f.sha) return cached;
        const got = await ghGet('content.json');
        const c = JSON.parse(got.text);
        await idbSet('content', c); await idbSet('content-sha', got.sha);
        return c;
      }
    } catch (e) { console.warn(e); if (cached) return cached; throw e; }
  }
  try {
    const r = await fetch('data/content.json', { cache: 'no-cache' });
    if (r.ok) { const c = await r.json(); await idbSet('content', c); return c; }
  } catch (e) { }
  return cached || null;
}
export async function pullAll() {
  if (!ghOn()) { status('local', 'Saved on this device only (GitHub not set up)'); return; }
  status('busy', 'Syncing…');
  try {
    for (const name of ['mine', 'progress']) {
      const got = await ghGet(pathOf(name));
      if (got) { shas[name] = got.sha; docs[name] = mergeDoc(docs[name], JSON.parse(got.text)); }
      await idbSet('doc:' + name, docs[name]);
    }
    const gl = await ghList('generated');
    for (const f of gl.filter(f => f.name.endsWith('.json'))) {
      const m = f.name.replace('.json', '');
      const got = await ghGet('generated/' + f.name);
      if (got) { shas[m] = got.sha; Object.assign(docs.gen, mergeGen(monthOf(m), JSON.parse(got.text))); }
    }
    await idbSet('doc:gen', docs.gen);
    status('ok', 'Synced to GitHub');
    if (dirty.size) scheduleSync(200);
  } catch (e) { console.warn(e); status('err', 'Could not reach GitHub, working from this device: ' + e.message); }
}
function monthOf(m) { const o = {}; for (const d in docs.gen) if (d.startsWith(m)) o[d] = docs.gen[d]; return o; }

/* ---------------- save ---------------- */
let timer;
export async function save(name) {
  if (name.startsWith('gen-')) { await idbSet('doc:gen', docs.gen); }
  else await idbSet('doc:' + name, docs[name]);
  dirty.add(name); await idbSet('dirty', [...dirty]);
  scheduleSync();
}
function scheduleSync(ms = 2500) {
  if (!ghOn()) { status('local', 'Saved on this device only (GitHub not set up)'); return; }
  status('busy', 'Saving…');
  clearTimeout(timer); timer = setTimeout(syncNow, ms);
}
let syncing = false;
export async function syncNow() {
  if (syncing) { scheduleSync(1500); return; }
  syncing = true;
  try {
    for (const name of [...dirty]) {
      const path = pathOf(name.startsWith('gen-') ? name.slice(4) : name);
      const key = name.startsWith('gen-') ? name.slice(4) : name;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          let body;
          if (name.startsWith('gen-')) body = monthOf(key); else body = docs[name];
          shas[key] = await ghPut(path, b64encode(JSON.stringify(body)), shas[key], 'Update ' + path);
          break;
        } catch (e) {
          if (!e.conflict || attempt === 2) throw e;
          const got = await ghGet(path); // someone (another device) saved first: merge and retry
          if (got) {
            shas[key] = got.sha;
            const remote = JSON.parse(got.text);
            if (name.startsWith('gen-')) Object.assign(docs.gen, mergeGen(monthOf(key), remote));
            else docs[name] = mergeDoc(docs[name], remote);
          } else shas[key] = undefined;
        }
      }
      dirty.delete(name);
    }
    await idbSet('dirty', [...dirty]);
    status('ok', 'Saved to GitHub');
  } catch (e) {
    console.warn(e);
    status('err', 'Saved on this device; GitHub sync failed (' + e.message + '). Will retry.');
    clearTimeout(timer); timer = setTimeout(syncNow, 30000);
  } finally { syncing = false; }
}
window.addEventListener('online', () => dirty.size && scheduleSync(500));

/* ---------------- images ---------------- */
const imgCache = {};
export async function imageURL(file) {
  if (!file) return '';
  if (imgCache[file]) return imgCache[file];
  let blob = await idbGet('img:' + file);
  if (!blob && ghOn()) { blob = await ghRawBlob('img/' + file); if (blob) await idbSet('img:' + file, blob); }
  if (!blob) {
    try { const r = await fetch('data/img/' + file); if (r.ok) { blob = await r.blob(); } } catch (e) { }
  }
  if (!blob) return '';
  return (imgCache[file] = URL.createObjectURL(blob));
}
export async function saveImage(file, blob) {
  await idbSet('img:' + file, blob);
  if (ghOn()) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    try { await ghPut('img/' + file, bytesToB64(bytes), undefined, 'Add image ' + file); }
    catch (e) { console.warn('image upload', e); }
  }
}
// Upload the whole starter content (used when the data repo is empty)
export async function uploadStarter(content, images, onp) {
  let i = 0;
  for (const [key, file] of Object.entries(images)) {
    i++; onp && onp(`Uploading image ${i} of ${Object.keys(images).length}`);
    const r = await fetch('data/img/' + file); if (!r.ok) continue;
    const bytes = new Uint8Array(await r.arrayBuffer());
    try { await ghPut('img/' + file, bytesToB64(bytes), undefined, 'Add image'); } catch (e) { if (!e.conflict) throw e; }
  }
  onp && onp('Uploading content…');
  const ex = await ghGet('content.json');
  await ghPut('content.json', b64encode(JSON.stringify(content)), ex && ex.sha, 'Starter content');
}
export function exportBackup() {
  return JSON.stringify({ kind: 'pance-hub-backup', at: new Date().toISOString(), mine: docs.mine, progress: docs.progress, gen: docs.gen });
}
export async function importBackup(text) {
  const b = JSON.parse(text);
  if (b.kind !== 'pance-hub-backup') throw new Error('That is not a PANCE hub backup file.');
  docs.mine = mergeDoc(docs.mine, b.mine || {});
  docs.progress = mergeDoc(docs.progress, b.progress || {});
  docs.gen = mergeGen(docs.gen, b.gen || {});
  await save('mine'); await save('progress');
  for (const m of new Set(Object.keys(docs.gen).map(d => d.slice(0, 7)))) await save('gen-' + m);
}
