import * as S from './store.js';
import * as AI from './ai.js';

const BP = window.BLUEPRINT;
const SYS = {}, SUB = {};
BP.systems.forEach(s => { SYS[s.key] = s; s.subs.forEach(u => SUB[u.id] = { ...u, sys: s.key }); });
const TASK = {}; BP.tasks.forEach(t => TASK[t.key] = t);
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const strip = h => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const now = () => Date.now();
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const uid = p => p + '-' + now().toString(36) + Math.random().toString(36).slice(2, 6);
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[a[i], a[j]] = [a[j], a[i]]; } return a; };
const sysOf = sub => (sub || '').split('.')[0] || 'cv';
const L = 'ABCDEFGH';
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, ms); }

// Allow-list for text typed by Dustin or written by Claude: keeps <b>, <i>, <u>, <sub>, <sup>, <br>, <span class="gap">.
function clean(html) {
  let s = esc(html);
  s = s.replace(/&lt;(\/?)(b|i|u|sub|sup|br|strong|em)\s*\/?&gt;/gi, '<$1$2>');
  s = s.replace(/&lt;span class=&quot;gap&quot;&gt;/g, '<span class="gap">').replace(/&lt;\/span&gt;/g, '</span>');
  s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  return s;
}
function linesToHTML(text) {
  const lines = String(text || '').split('\n').map(x => x.replace(/^\s*[-•*]\s+/, '').trim()).filter(Boolean);
  if (!lines.length) return '';
  if (lines.length === 1) return '<p>' + clean(lines[0]) + '</p>';
  return '<ul>' + lines.map(l => '<li>' + clean(l) + '</li>').join('') + '</ul>';
}
function htmlToLines(html) {
  let s = String(html || '');
  s = s.replace(/<\/li>\s*<li>/g, '\n').replace(/<\/?(ul|ol|li|p)[^>]*>/g, m => m.startsWith('</p') ? '\n' : '').replace(/<b>(.*?)<\/b>/g, '**$1**');
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{2,}/g, '\n').trim();
}

/* =====================================================================
   DATA
   ===================================================================== */
let C = null;               // base content (merged hubs)
let _cards = null, _qs = null, _tables = null, _byId = {};
function invalidate() { _cards = _qs = _tables = null; _index = null; }
function cards() {
  if (_cards) return _cards;
  const mine = S.docs.mine.cards || {};
  const out = []; _byId = {};
  for (const c of (C ? C.cards : [])) { const o0 = mine[c.id]; if (o0 && o0.del) continue; const o = o0 && !o0.reverted ? o0 : null; const x = o ? { ...c, ...o, edited: true } : c; out.push(x); }
  for (const id in mine) { const o = mine[id]; if (!o || o.del || o.reverted || _byIdBase()[id]) continue; out.push(o); }
  out.forEach(c => _byId[c.id] = c);
  return (_cards = out);
}
let _baseIds;
function _byIdBase() { if (!_baseIds) { _baseIds = {}; (C ? C.cards : []).forEach(c => _baseIds[c.id] = 1); } return _baseIds; }
const card = id => { cards(); return _byId[id]; };
function genQuestions() {
  const out = [];
  for (const d of Object.keys(S.docs.gen).sort()) (S.docs.gen[d].questions || []).forEach(q => out.push(q));
  return out;
}
function questions() {
  if (_qs) return _qs;
  const mine = S.docs.mine.questions || {};
  const base = (C ? C.questions : []).filter(q => !(mine[q.id] && mine[q.id].del)).map(q => mine[q.id] ? { ...q, ...mine[q.id] } : q);
  const added = Object.values(mine).filter(q => !q.del && !base.find(b => b.id === q.id));
  return (_qs = [...base, ...added, ...genQuestions()]);
}
function tables() {
  if (_tables) return _tables;
  const mine = S.docs.mine.tables || {};
  return (_tables = [...(C ? C.tables : []).filter(t => !(mine[t.id] && mine[t.id].del)), ...Object.values(mine).filter(t => !t.del)]);
}
const P = () => S.docs.progress;
const A = id => { const a = P().ans[id]; return a && !a.cleared ? a : null; };
const isStar = id => !!(P().star[id] && P().star[id].v);
const isDone = id => !!(P().done[id] && P().done[id].v);
const noteOf = id => (P().notes[id] && P().notes[id].t) || '';
const SRCNAME = id => (C && C.sources[id]) || (id === 'me' ? 'Added by me' : id === 'ai' ? 'AI daily' : id);
const imgFile = key => (C && C.images[key]) || key;
function qSys(q) { if (q.sys && SYS[q.sys]) return q.sys; const c = card(q.card); return c ? sysOf(c.sub) : 'cv'; }

/* =====================================================================
   SEARCH
   ===================================================================== */
let _index = null;
function norm(s) { return strip(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
function buildIndex() {
  const ix = [];
  for (const c of cards()) {
    ix.push({ t: 'card', id: c.id, title: norm(c.name + ' ' + (c.aka || '')), buzz: norm((c.buzz || []).join(' ')),
      body: norm((c.sec || []).map(s => s.l + ' ' + s.h).join(' ') + ' ' + (c.lec || '') + ' ' + (SUB[c.sub] ? SUB[c.sub].name : '') + ' ' + noteOf(c.id)) });
  }
  for (const t of tables()) ix.push({ t: 'table', id: t.id, title: norm(t.title), buzz: '', body: norm((t.head || []).join(' ') + ' ' + (t.rows || []).flat().join(' ') + ' ' + (t.caption || '') + ' ' + (t.said || '') + ' ' + (t.trick || '') + ' ' + (t.note || '')) });
  for (const q of questions()) ix.push({ t: 'q', id: q.id, title: '', buzz: '', body: norm(q.stem + ' ' + (q.q || '') + ' ' + q.opts.join(' ') + ' ' + (q.why || []).join(' ')) });
  for (const k in (C ? C.slides : {})) { const s = C.slides[k]; if (s.text) ix.push({ t: 'slide', id: k, title: norm(s.deck), buzz: '', body: norm(s.text) }); }
  for (const id in P().rem) { const r = P().rem[id]; if (!r.del) ix.push({ t: 'rem', id, title: '', buzz: '', body: norm(r.text) }); }
  return (_index = ix);
}
function search(q) {
  const terms = norm(q).split(/\s+/).filter(t => t.length > 0);
  if (!terms.length) return [];
  const ix = _index || buildIndex();
  const res = [];
  for (const e of ix) {
    let score = 0, ok = true;
    for (const t of terms) {
      const inT = e.title.includes(t), inB = e.buzz.includes(t), inBody = e.body.includes(t);
      if (!inT && !inB && !inBody) { ok = false; break; }
      score += (inT ? 10 : 0) + (inB ? 4 : 0) + (inBody ? 1 : 0);
      if (inT && new RegExp('\\b' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(e.title)) score += 5;
    }
    if (!ok) continue;
    if (e.title && e.title.startsWith(norm(q))) score += 20;
    res.push({ ...e, score });
  }
  return res.sort((a, b) => b.score - a.score);
}
function markTerms(root, q) {
  const terms = norm(q).split(/\s+/).filter(t => t.length > 1);
  if (!terms.length) return;
  const re = new RegExp('(' + terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    if (!re.test(n.nodeValue) || n.parentNode.closest('textarea,button,mark')) continue;
    re.lastIndex = 0;
    const span = document.createElement('span');
    span.innerHTML = esc(n.nodeValue).replace(re, '<mark class="sm">$1</mark>');
    n.replaceWith(...span.childNodes);
  }
}
function snippet(text, q, len = 160) {
  const t = strip(text), terms = norm(q).split(/\s+/).filter(Boolean);
  const low = norm(t); let i = -1;
  for (const x of terms) { i = low.indexOf(x); if (i >= 0) break; }
  const st = Math.max(0, i - 50);
  let s = (st > 0 ? '…' : '') + t.slice(st, st + len) + (st + len < t.length ? '…' : '');
  s = esc(s);
  for (const x of terms) if (x.length > 1) s = s.replace(new RegExp('(' + x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark class="sm">$1</mark>');
  return s;
}

/* =====================================================================
   CARD RENDERING
   ===================================================================== */
const SECCLS = { dx: 'dx', test: 'dx', gold: 'dx', labs: 'dx', smear: 'dx', tx: 'tx', alt: 'tx', pearls: 'pearls', said: 'pearls', trick: 'pearls', cram: 'pearls', hook: 'pearls', more: 'more', one: 'wide' };
function cardHTML(c, { open = true } = {}) {
  const s = sysOf(c.sub), sub = SUB[c.sub];
  const kindB = c.kind && c.kind !== 'disease' ? `<span class="badge">${{ lab: '🧪 Lab / test', pattern: '🔍 Lab pattern', smear: '🔬 Smear / image', drug: '💊 Drug', concept: '💡 Concept' }[c.kind] || esc(c.kind)}</span>` : '';
  const secs = (c.sec || []).map(x => `<div class="f ${SECCLS[x.k] || ''}${strip(x.h).length > 260 ? ' wide' : ''}"><h4>${esc(x.l)}</h4><div class="fb" data-k="${esc(x.k)}">${x.h}</div></div>`).join('');
  const buzz = (c.buzz || []).length ? `<div class="f wide buzzf"><h4>🐝 Buzzwords</h4><div class="buzz">${c.buzz.map(b => `<span class="bz">${esc(b)}</span>`).join('')}</div></div>` : '';
  const figs = (c.imgs || []).map(k => `<figure data-img="${esc(imgFile(k))}"><img alt="" data-src="${esc(imgFile(k))}"><figcaption>🔬 Image</figcaption></figure>`)
    .concat((c.slides || []).filter(k => C.slides[k] && C.slides[k].img).map(k => `<figure data-img="${esc(C.slides[k].img)}"><img alt="" data-src="${esc(C.slides[k].img)}"><figcaption>📽️ ${esc(C.slides[k].deck)} · slide ${C.slides[k].n}</figcaption></figure>`)).join('');
  const sltext = (c.slides || []).filter(k => C.slides[k] && C.slides[k].text);
  const slides = sltext.length ? `<details class="slides"><summary>📽️ Your lecture slide text (${sltext.length} slides)</summary>${sltext.map(k => `<div class="slide"><b>${esc(C.slides[k].deck)} · slide ${C.slides[k].n}</b>\n${esc(C.slides[k].text)}</div>`).join('')}</details>` : '';
  const rel = (c.rel || []).map(card).filter(Boolean);
  const relH = rel.length ? `<div class="rel">🔗 Also covered in your other hubs: ${rel.map(r => `<a href="#card/${esc(r.id)}">${esc(r.name)}</a> <span class="muted">(${esc(SRCNAME(r.src))})</span>`).join(' · ')}</div>` : '';
  const nq = questions().filter(q => q.card === c.id).length;
  return `<article class="card s-${s}${open ? '' : ' closed'}" id="c-${esc(c.id)}" data-id="${esc(c.id)}">
 <div class="card-h" data-toggle>
  <div style="flex:1;min-width:0"><h3>${esc(strip(c.name))} ${isDone(c.id) ? '<span class="tick" title="Mastered">✓</span>' : ''}</h3>${c.aka ? `<div class="muted" style="font-size:.85rem">${c.aka}</div>` : ''}
   <div class="badges"><span class="badge">${SYS[s].icon} ${esc(sub ? sub.name : SYS[s].name)}</span>${c.lec ? `<span class="badge also">${esc(c.lec)}</span>` : ''}${kindB}${c.star ? '<span class="badge hy">★ High yield</span>' : ''}<span class="badge src ${c.src === 'me' ? 'me' : ''}">${c.src === 'me' ? '➕ Added by me' : '📒 ' + esc(SRCNAME(c.src))}${c.edited && c.src !== 'me' ? ' · edited' : ''}</span>${noteOf(c.id) ? '<span class="badge">📝 note</span>' : ''}</div>
  </div>
  <div class="acts">
   <button class="act" data-star aria-pressed="${isStar(c.id)}" title="Star">⭐</button>
   <button class="act done" data-done aria-pressed="${isDone(c.id)}" title="Mastered">✅</button>
   ${nq ? `<button class="act" data-qs title="Practice the ${nq} questions on this">🎯</button>` : ''}
   <button class="act" data-edit title="Edit this card">✏️</button>
  </div>
 </div>
 <div class="card-b">
  <div class="grid">${buzz}${secs}</div>
  ${figs ? `<div class="figs">${figs}</div>` : ''}
  ${slides}${relH}
  <div class="note-box"><textarea data-note placeholder="📝 My notes on ${esc(strip(c.name))}…">${esc(noteOf(c.id))}</textarea><span class="saved"></span></div>
 </div>
</article>`;
}
function hydrate(root) {
  $$('img[data-src]', root).forEach(async img => { const u = await S.imageURL(img.dataset.src); if (u) img.src = u; else img.closest('figure').remove(); img.removeAttribute('data-src'); });
  $$('.card', root).forEach(applyHL);
}
// Lazy list: renders `step` cards at a time
function renderCards(container, list, { open, q, group } = {}) {
  container.innerHTML = '';
  let i = 0, lastSys = '', lastSub = '';
  const step = 25;
  const more = () => {
    const frag = document.createElement('div');
    let h = '';
    for (const c of list.slice(i, i + step)) {
      if (group) {
        const s = sysOf(c.sub);
        if (s !== lastSys) { h += `<h2 class="sys-h">${SYS[s].icon} ${esc(SYS[s].name)} <span class="cnt">${SYS[s].weight}% of the PANCE</span></h2>`; lastSys = s; lastSub = ''; }
        if (c.sub !== lastSub) { h += `<h3 class="sub-h">${esc(SUB[c.sub] ? SUB[c.sub].name : 'General / other')}</h3>`; lastSub = c.sub; }
      }
      h += cardHTML(c, { open: open === undefined ? list.length < 12 : open });
    }
    frag.innerHTML = h;
    hydrate(frag);
    if (q) markTerms(frag, q);
    container.append(...frag.childNodes);
    i += step;
    const btn = $('.loadmore', container); if (btn) btn.remove();
    if (i < list.length) {
      const b = document.createElement('button'); b.className = 'ghost loadmore'; b.textContent = `Show more (${list.length - i} left)`;
      b.onclick = more; container.append(b);
      const io = new IntersectionObserver(es => { if (es[0].isIntersecting) { io.disconnect(); more(); } }, { rootMargin: '600px' }); io.observe(b);
    }
  };
  if (!list.length) { container.innerHTML = '<p class="empty">Nothing matches. Try fewer words or clear the filters.</p>'; return; }
  more();
}

/* ---------- highlights ---------- */
function applyHL(cardEl) {
  const id = cardEl.dataset.id, h = P().hl[id];
  if (!h || !h.list) return;
  for (const m of h.list) {
    const box = $$(`.fb[data-k="${CSS.escape(m.k)}"]`, cardEl)[0]; if (!box) continue;
    wrapText(box, m.t, 'h' + m.c);
  }
}
function wrapText(root, text, cls) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; let full = '';
  while (walker.nextNode()) { nodes.push([walker.currentNode, full.length]); full += walker.currentNode.nodeValue; }
  const at = full.indexOf(text); if (at < 0) return false;
  const end = at + text.length;
  for (const [n, off] of nodes) {
    const a = Math.max(at, off), b = Math.min(end, off + n.nodeValue.length);
    if (a >= b) continue;
    const r = document.createRange(); r.setStart(n, a - off); r.setEnd(n, b - off);
    const m = document.createElement('mark'); m.className = cls; m.dataset.hl = text;
    try { r.surroundContents(m); } catch (e) { }
  }
  return true;
}
let selInfo = null;
document.addEventListener('mouseup', onSel); document.addEventListener('touchend', () => setTimeout(onSel, 50));
function onSel() {
  const sel = getSelection(), f = $('#hlFloat');
  if (!sel || sel.isCollapsed) { setTimeout(() => { if (getSelection().isCollapsed) f.hidden = true; }, 150); return; }
  const node = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode);
  const box = node && node.closest('.fb'); const cardEl = node && node.closest('.card');
  const text = sel.toString().trim();
  if (!box || !cardEl || !text || text.length > 600) { f.hidden = true; return; }
  selInfo = { id: cardEl.dataset.id, k: box.dataset.k, t: sel.toString(), cardEl };
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  f.style.top = (scrollY + rect.bottom + 8) + 'px'; f.style.left = Math.max(8, Math.min(innerWidth - 260, scrollX + rect.left)) + 'px';
  f.hidden = false;
}
$('#hlFloat').addEventListener('mousedown', e => e.preventDefault());
$('#hlFloat').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !selInfo) return;
  if (b.dataset.rem) { addRemember(selInfo.t.trim(), selInfo.id); }
  else {
    const h = P().hl[selInfo.id] || { list: [] };
    h.list = [...(h.list || []), { k: selInfo.k, t: selInfo.t, c: b.dataset.c }]; h.ts = now();
    P().hl[selInfo.id] = h; S.save('progress');
    const box = $(`.fb[data-k="${CSS.escape(selInfo.k)}"]`, selInfo.cardEl); wrapText(box, selInfo.t, 'h' + b.dataset.c);
  }
  getSelection().removeAllRanges(); $('#hlFloat').hidden = true;
});
let hlTarget = null;
document.addEventListener('click', e => {
  const m = e.target.closest('mark[data-hl]'); const r = $('#hlRemove');
  if (m && getSelection().isCollapsed) {
    hlTarget = m; const rect = m.getBoundingClientRect();
    r.style.top = (scrollY + rect.bottom + 6) + 'px'; r.style.left = (scrollX + rect.left) + 'px'; r.hidden = false; return;
  }
  if (!e.target.closest('#hlRemove')) r.hidden = true;
});
$('#hlRemove').addEventListener('click', () => {
  if (!hlTarget) return;
  const cardEl = hlTarget.closest('.card'), id = cardEl.dataset.id, t = hlTarget.dataset.hl;
  const h = P().hl[id]; if (h) { h.list = h.list.filter(x => x.t !== t); h.ts = now(); S.save('progress'); }
  $$('mark', cardEl).filter(m => m.dataset.hl === t).forEach(m => m.replaceWith(...m.childNodes));
  $('#hlRemove').hidden = true;
});
function addRemember(text, cardId) {
  const t = prompt('Add to "To remember":', text || '');
  if (!t) return;
  const id = uid('r'); P().rem[id] = { text: t, card: cardId || '', ts: now() }; S.save('progress'); _index = null; toast('✏️ Added to To remember');
}

/* ---------- card actions (delegated) ---------- */
document.addEventListener('click', e => {
  const cardEl = e.target.closest('.card[data-id]');
  const fig = e.target.closest('figure[data-img]');
  if (fig) { const lb = $('#lb'); $('img', lb).src = $('img', fig).src; $('.cap', lb).textContent = $('figcaption', fig) ? $('figcaption', fig).textContent : ''; lb.hidden = false; return; }
  if (e.target.closest('#lb')) { $('#lb').hidden = true; return; }
  if (!cardEl) return;
  const id = cardEl.dataset.id;
  if (e.target.closest('[data-star]')) { const v = !isStar(id); P().star[id] = { v, ts: now() }; S.save('progress'); e.target.closest('button').setAttribute('aria-pressed', v); updateCounts(); toast(v ? '⭐ Starred' : 'Unstarred'); return; }
  if (e.target.closest('[data-done]')) { const v = !isDone(id); P().done[id] = { v, ts: now() }; S.save('progress'); e.target.closest('button').setAttribute('aria-pressed', v); const h = $('h3', cardEl); $('.tick', h)?.remove(); if (v) h.insertAdjacentHTML('beforeend', ' <span class="tick">✓</span>'); toast(v ? '✅ Marked mastered' : 'Not mastered'); return; }
  if (e.target.closest('[data-qs]')) { bankState = { ...bankState, card: id }; location.hash = '#bank'; return; }
  if (e.target.closest('[data-edit]')) { location.hash = '#add/edit/' + encodeURIComponent(id); return; }
  if (e.target.closest('.quizmode .f')) { e.target.closest('.f').classList.toggle('show'); return; }
  if (e.target.closest('[data-toggle]') && !e.target.closest('button,a') && getSelection().isCollapsed) cardEl.classList.toggle('closed');
});
let noteT;
document.addEventListener('input', e => {
  if (!e.target.matches('textarea[data-note]')) return;
  const cardEl = e.target.closest('.card'), id = cardEl.dataset.id, t = e.target.value;
  clearTimeout(noteT); noteT = setTimeout(() => { P().notes[id] = { t, ts: now() }; S.save('progress'); _index = null; const s = $('.saved', cardEl); s.textContent = '✓ saved'; setTimeout(() => s.textContent = '', 1500); }, 700);
});

/* =====================================================================
   ROUTER
   ===================================================================== */
const main = $('#main');
let searchQ = '';
function route() {
  const h = decodeURIComponent(location.hash.slice(1)) || 'home';
  const [v, ...rest] = h.split('/');
  $$('#tabs .tab').forEach(t => t.toggleAttribute('aria-current', t.dataset.v === v) || t.setAttribute('aria-current', t.dataset.v === v ? 'page' : 'false'));
  $$('#tabs .tab').forEach(t => { if (t.dataset.v === v) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
  $('#layout').classList.toggle('noside', v !== 'topics');
  closeSide();
  $('#hlFloat').hidden = true;
  if (!C || !C.cards || !C.cards.length) { if (v === 'settings') { C = C || { cards: [], tables: [], questions: [], slides: {}, images: {}, sources: {} }; return vSettings(); } main.innerHTML = `<div class="hero"><h1>👋 Welcome to your PANCE hub</h1><p>This device isn't connected to your content yet. Open <a href="#settings">⚙️ Settings</a> and connect your private GitHub copy (one time per device, about 2 minutes).</p></div>`; return; }
  const views = { home: vHome, daily: vDaily, topics: vTopics, card: vCard, blueprint: vBlueprint, bank: vBank, flash: vFlash, tables: vTables, saved: vSaved, add: vAdd, settings: vSettings, search: vSearch };
  (views[v] || vHome)(rest);
  if (v !== 'search') { window.scrollTo(0, 0); if ($('#q').value) { $('#q').value = ''; searchQ = ''; $('#qcount').textContent = ''; } }
}
window.addEventListener('hashchange', route);

/* ---------- header bits ---------- */
$('#themeBtn').onclick = () => {
  const d = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = d === 'dark' ? 'dark' : ''; S.settings.theme = d; S.saveSettings();
  $('#themeBtn').textContent = d === 'dark' ? '☀️' : '🌙';
};
$('#themeBtn').textContent = document.documentElement.dataset.theme === 'dark' ? '☀️' : '🌙';
let qT;
$('#q').addEventListener('input', () => {
  clearTimeout(qT); qT = setTimeout(() => {
    searchQ = $('#q').value.trim();
    if (!searchQ) { $('#qcount').textContent = ''; if (location.hash === '#search') history.back(); return; }
    if (location.hash !== '#search') location.hash = '#search'; else vSearch();
  }, 220);
});
$('#q').addEventListener('keydown', e => { if (e.key === 'Escape') { $('#q').value = ''; $('#q').dispatchEvent(new Event('input')); } });
addEventListener('keydown', e => { if (e.key === '/' && !e.target.closest('input,textarea,select')) { e.preventDefault(); $('#q').focus(); } });
S.onStatus((s, msg) => { const el = $('#sync'); el.className = 'sync ' + ({ ok: 'ok', busy: '', local: 'warn', err: 'err' }[s] || ''); el.textContent = { ok: '☁️ Saved', busy: '⏳ Saving', local: '💾 This device', err: '⚠️ Offline' }[s] || s; el.title = msg; });
addEventListener('scroll', () => { $('#toTop').hidden = scrollY < 900; }, { passive: true });
$('#toTop').onclick = () => scrollTo({ top: 0, behavior: 'smooth' });
function openSide() { $('#side').classList.add('open'); $('#scrim').hidden = false; }
function closeSide() { $('#side').classList.remove('open'); $('#scrim').hidden = true; }
$('#menuBtn').onclick = () => { if (location.hash.startsWith('#topics')) openSide(); else location.hash = '#topics'; };
$('#sideClose').onclick = closeSide; $('#scrim').onclick = closeSide;
function updateCounts() {
  const d = S.docs.gen[today()];
  const left = d ? d.questions.filter(q => !A(q.id)).length : null;
  $('#dailyCount').textContent = d ? (left ? left : '✓') : '';
}

/* =====================================================================
   HOME
   ===================================================================== */
function streak() {
  let n = 0; const d = new Date();
  const doneOn = ds => { const g = S.docs.gen[ds]; return g && g.questions.length && g.questions.every(q => A(q.id)); };
  if (!doneOn(today())) d.setDate(d.getDate() - 1);
  for (; ;) { const ds = d.toISOString().slice(0, 10); const ls = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); if (doneOn(ls)) { n++; d.setDate(d.getDate() - 1); } else break; }
  return n;
}
function accBy(filter) { let n = 0, ok = 0; for (const q of questions()) { if (!filter(q)) continue; const a = A(q.id); if (a) { n++; if (a.ok) ok++; } } return { n, ok, pct: n ? Math.round(ok / n * 100) : null }; }
function vHome() {
  const cs = cards(), qs = questions();
  const answered = qs.filter(q => A(q.id)).length, acc = accBy(() => true);
  const t = S.docs.gen[today()];
  const left = t ? t.questions.filter(q => !A(q.id)).length : 0;
  const pdays = S.settings.panceDate ? Math.ceil((new Date(S.settings.panceDate) - new Date()) / 864e5) : null;
  const recent = cs.filter(c => c.src === 'me').sort((a, b) => (b.added || b.ts || 0) - (a.added || a.ts || 0)).slice(0, 6);
  const bySys = {}; cs.forEach(c => { const s = sysOf(c.sub); (bySys[s] = bySys[s] || []).push(c); });
  main.innerHTML = `
  <div class="hero"><h1>🩺 Hi Dustin! Your PANCE hub</h1>
   <p>Everything from your hubs in one place, organized by the <b>NCCPA PANCE blueprint</b>. Search anything with the box up top (press <kbd>/</kbd>), add new lectures in <a href="#add">➕ Add</a>, and do your <a href="#daily">🎯 Daily 15</a>.</p>
   <div class="kpi">
    ${pdays !== null && pdays >= 0 ? `<div><b>${pdays}</b><span>days to the PANCE</span></div>` : ''}
    <div><b>${cs.length}</b><span>topics</span></div>
    <div><b>${qs.length}</b><span>practice questions</span></div>
    <div><b>${answered}</b><span>answered</span></div>
    <div><b>${acc.pct === null ? '–' : acc.pct + '%'}</b><span>correct</span></div>
    <div><b>${streak()} 🔥</b><span>day streak</span></div>
    <div><b>${cs.filter(c => isDone(c.id)).length}</b><span>mastered</span></div>
   </div></div>
  <div class="home-grid">
   <div class="box"><h3>🎯 Today's 15</h3>${t ? (left ? `<p>${15 - left > 0 ? `You've done ${t.questions.length - left} of ${t.questions.length}. ` : ''}${left} to go.</p><a class="primary" href="#daily" style="display:inline-block;text-decoration:none">Keep going ▶</a>` : `<p>✅ Done for today: ${t.questions.filter(q => A(q.id) && A(q.id).ok).length}/${t.questions.length} correct. New set tomorrow.</p><a class="ghost" href="#daily" style="display:inline-block;text-decoration:none">Review answers</a>`)
      : `<p>New questions are written for you each day across the blueprint, from your own notes.</p><a class="primary" href="#daily" style="display:inline-block;text-decoration:none">Get today's 15 ▶</a>`}</div>
   <div class="box"><h3>➕ Recently added by you</h3>${recent.length ? '<ul>' + recent.map(c => `<li><a href="#card/${esc(c.id)}">${esc(strip(c.name))}</a></li>`).join('') + '</ul>' : '<p class="muted">Nothing yet. Add your next lecture in <a href="#add">➕ Add</a>, typed or from the slides PDF.</p>'}</div>
   <div class="box"><h3>⭐ Starred & to remember</h3><p>${Object.values(P().star).filter(x => x.v).length} starred · ${Object.values(P().rem).filter(x => !x.del).length} things to remember · ${Object.values(P().saveq).filter(x => x.v).length} saved questions</p><a class="ghost" href="#saved" style="display:inline-block;text-decoration:none">Open ⭐ Saved</a></div>
  </div>
  <h2 class="sys-h">🗺️ By blueprint category</h2>
  <div class="tiles">${BP.systems.map(s => { const list = bySys[s.key] || []; const m = list.filter(c => isDone(c.id)).length; const a = accBy(q => qSys(q) === s.key);
      return `<a class="tile s-${s.key}" href="#topics/${s.key}" style="text-decoration:none;color:inherit"><span class="w">${s.weight}% of exam</span><h3>${s.icon} ${esc(s.name)}</h3>
      <div class="muted" style="font-size:.85rem">${list.length} topics · ${m} mastered${a.pct !== null ? ` · ${a.pct}% correct` : ''}</div>
      <div class="bar-o"><div class="bar-i c" style="width:${list.length ? Math.round(m / list.length * 100) : 0}%"></div></div></a>`; }).join('')}</div>
  <div class="box" style="margin-top:14px"><h3>📒 Where your content came from</h3><ul class="src-list">${Object.entries(C.sources).map(([k, v]) => `<li>${esc(v)}: ${cs.filter(c => c.src === k).length} topics</li>`).join('')}</ul></div>`;
}

/* =====================================================================
   TOPICS
   ===================================================================== */
let topicState = { src: 'all', lec: 'all', kind: 'all', stat: 'all', compact: false, quiz: false };
function renderSide(curSys, curSub) {
  const cs = cards(); const cnt = {}; cs.forEach(c => { cnt[c.sub] = (cnt[c.sub] || 0) + 1; const s = sysOf(c.sub); cnt[s] = (cnt[s] || 0) + 1; });
  $('#sideList').innerHTML = `<a href="#topics" class="${!curSys ? 'cur' : ''}">📚 Everything <span class="m">${cs.length}</span></a>` + BP.systems.map(s => `
   <div class="side-sys"><a href="#topics/${s.key}" class="${curSys === s.key && !curSub ? 'cur' : ''}" style="padding:0;font:inherit">${s.icon} ${esc(s.name)}</a><small>${s.weight}%</small></div>
   ${s.subs.filter(u => cnt[u.id]).map(u => `<a href="#topics/${s.key}/${encodeURIComponent(u.id)}" class="${curSub === u.id ? 'cur' : ''}">${esc(u.name)}<span class="m">${cnt[u.id]}</span></a>`).join('')}
   ${cnt[s.key + '.'] ? `<a href="#topics/${s.key}/${s.key}." class="${curSub === s.key + '.' ? 'cur' : ''}">General / other<span class="m">${cnt[s.key + '.']}</span></a>` : ''}
   ${!cnt[s.key] ? '<div class="muted" style="font-size:.78rem;padding:0 8px">Nothing yet</div>' : ''}`).join('');
}
function vTopics([sys, sub]) {
  renderSide(sys, sub);
  const all = cards();
  const lecs = [...new Set(all.map(c => (c.lec || '').split(' (')[0].split(';')[0].trim()).filter(Boolean))].sort();
  main.innerHTML = `
  <div class="hero small"><h1>${sys ? SYS[sys].icon + ' ' + esc(SYS[sys].name) : '📚 All topics'}${sub && SUB[sub] ? ' · ' + esc(SUB[sub].name) : ''}</h1>
   <p>${sys ? `${SYS[sys].weight}% of the PANCE.` : 'Every disease, lab, pattern and smear from your hubs plus what you add, sorted by the PANCE blueprint.'} Tap a card's title to open or close it. Select any text to highlight it.</p></div>
  <div class="toolbar">
   <select id="tSrc"><option value="all">From: every hub</option>${Object.entries(C.sources).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
   <select id="tLec"><option value="all">Lecture: all</option>${lecs.map(l => `<option>${esc(l)}</option>`).join('')}</select>
   <select id="tKind"><option value="all">Type: all</option><option value="disease">Diseases</option><option value="lab">Labs & tests</option><option value="pattern">Lab patterns</option><option value="smear">Smears & images</option><option value="drug">Drugs</option><option value="concept">Concepts</option></select>
   <select id="tStat"><option value="all">Show: everything</option><option value="todo">Not mastered yet</option><option value="done">✅ Mastered</option><option value="star">⭐ Starred</option><option value="hy">★ High yield</option><option value="notes">📝 Has my notes</option></select>
   <label class="toggle"><input type="checkbox" id="tCompact"> Dx + Tx only</label>
   <label class="toggle"><input type="checkbox" id="tQuiz"> 🙈 Quiz mode</label>
   <button class="ghost" id="tOpen">Open all</button><button class="ghost" id="tClose">Close all</button>
   <span class="muted" id="tCount"></span>
  </div>
  <div id="tList"></div>`;
  const sel = { tSrc: 'src', tLec: 'lec', tKind: 'kind', tStat: 'stat' };
  for (const [idd, k] of Object.entries(sel)) { $('#' + idd).value = topicState[k]; $('#' + idd).onchange = e => { topicState[k] = e.target.value; draw(); }; }
  $('#tCompact').checked = topicState.compact; $('#tQuiz').checked = topicState.quiz;
  $('#tCompact').onchange = e => { topicState.compact = e.target.checked; $('#tList').classList.toggle('compact', topicState.compact); };
  $('#tQuiz').onchange = e => { topicState.quiz = e.target.checked; $('#tList').classList.toggle('quizmode', topicState.quiz); if (topicState.quiz) $$('#tList .card').forEach(c => c.classList.remove('closed')); };
  $('#tOpen').onclick = () => $$('#tList .card').forEach(c => c.classList.remove('closed'));
  $('#tClose').onclick = () => $$('#tList .card').forEach(c => c.classList.add('closed'));
  const order = {}; BP.systems.forEach((s, i) => { order[s.key + '.'] = i * 1000 + 999; s.subs.forEach((u, j) => order[u.id] = i * 1000 + j); });
  function draw() {
    const st = topicState;
    let list = all.filter(c => (!sys || sysOf(c.sub) === sys) && (!sub || c.sub === sub)
      && (st.src === 'all' || c.src === st.src) && (st.kind === 'all' || (c.kind || 'disease') === st.kind)
      && (st.lec === 'all' || (c.lec || '').startsWith(st.lec))
      && (st.stat === 'all' || (st.stat === 'todo' && !isDone(c.id)) || (st.stat === 'done' && isDone(c.id)) || (st.stat === 'star' && isStar(c.id)) || (st.stat === 'hy' && c.star) || (st.stat === 'notes' && noteOf(c.id))));
    list.sort((a, b) => (order[a.sub] ?? 99999) - (order[b.sub] ?? 99999) || strip(a.name).localeCompare(strip(b.name)));
    $('#tCount').textContent = list.length + ' shown';
    $('#tList').classList.toggle('compact', st.compact); $('#tList').classList.toggle('quizmode', st.quiz);
    renderCards($('#tList'), list, { group: true, open: st.quiz || (sub ? true : list.length < 12) });
  }
  draw();
}
function vCard([id]) {
  const c = card(id);
  if (!c) { main.innerHTML = '<p class="empty">That card was not found.</p>'; return; }
  main.innerHTML = `<p><a href="#topics/${sysOf(c.sub)}/${encodeURIComponent(c.sub)}">← ${esc(SUB[c.sub] ? SUB[c.sub].name : SYS[sysOf(c.sub)].name)}</a></p><div id="one"></div>`;
  renderCards($('#one'), [c], { open: true });
}

/* =====================================================================
   SEARCH VIEW
   ===================================================================== */
function vSearch() {
  const q = searchQ || $('#q').value.trim();
  if (!q) { main.innerHTML = '<div class="hero small"><h1>🔎 Search</h1><p>Type in the box above.</p></div>'; return; }
  const res = search(q);
  const by = t => res.filter(r => r.t === t);
  const cs = by('card').map(r => card(r.id)).filter(Boolean), ts = by('table'), qs = by('q'), sl = by('slide'), rm = by('rem');
  $('#qcount').textContent = res.length + ' found';
  const qmap = {}; questions().forEach(x => qmap[x.id] = x);
  const tmap = {}; tables().forEach(x => tmap[x.id] = x);
  main.innerHTML = `<div class="hero small"><h1>🔎 “${esc(q)}”</h1><p>${cs.length} topics · ${ts.length} tables · ${qs.length} questions · ${sl.length} lecture slides${rm.length ? ' · ' + rm.length + ' to-remember notes' : ''}</p>
   <div class="chips">${cs.length ? '<a class="chip" href="#" data-jump="rs-c">📚 Topics</a>' : ''}${ts.length ? '<a class="chip" href="#" data-jump="rs-t">⚖️ Tables</a>' : ''}${qs.length ? '<a class="chip" href="#" data-jump="rs-q">📝 Questions</a>' : ''}${sl.length ? '<a class="chip" href="#" data-jump="rs-s">📽️ Slides</a>' : ''}</div></div>
  ${rm.length ? `<h2 class="res-h">✏️ To remember</h2>${rm.map(r => `<div class="res-row">${snippet(P().rem[r.id].text, q, 400)}</div>`).join('')}` : ''}
  ${cs.length ? `<h2 class="res-h" id="rs-c">📚 Topics (${cs.length})</h2><div id="rsCards"></div>` : ''}
  ${ts.length ? `<h2 class="res-h" id="rs-t">⚖️ Tables (${ts.length})</h2><div id="rsTables"></div>` : ''}
  ${qs.length ? `<h2 class="res-h" id="rs-q">📝 Questions (${qs.length})</h2>${qs.slice(0, 40).map(r => `<div class="res-row"><b><a href="#" data-q1="${esc(r.id)}">Practice this question ▶</a></b> <span class="muted">${esc(SRCNAME(qmap[r.id].src))}</span><br>${snippet(qmap[r.id].stem + ' ' + (qmap[r.id].q || '') + ' ' + qmap[r.id].opts.join(' · '), q)}</div>`).join('')}${qs.length > 40 ? `<p class="muted">…and ${qs.length - 40} more. Add more words to narrow it down.</p>` : ''}` : ''}
  ${sl.length ? `<h2 class="res-h" id="rs-s">📽️ Lecture slides (${sl.length})</h2>${sl.slice(0, 40).map(r => { const s = C.slides[r.id]; const owner = cards().find(c => (c.slides || []).includes(r.id)); return `<div class="res-row"><b>${esc(s.deck)} · slide ${s.n}</b>${owner ? ` → <a href="#card/${esc(owner.id)}">${esc(strip(owner.name))}</a>` : ''}<br>${snippet(s.text, q, 260)}</div>`; }).join('')}` : ''}
  ${!res.length ? '<p class="empty">No matches. Try a different spelling or fewer words.</p>' : ''}`;
  if (cs.length) renderCards($('#rsCards'), cs, { q, open: cs.length <= 3 });
  if (ts.length) { $('#rsTables').innerHTML = ts.slice(0, 15).map(r => tableHTML(tmap[r.id])).join(''); markTerms($('#rsTables'), q); hydrate($('#rsTables')); }
  $$('[data-jump]').forEach(a => a.onclick = e => { e.preventDefault(); document.getElementById(a.dataset.jump).scrollIntoView({ behavior: 'smooth' }); });
  $$('[data-q1]').forEach(a => a.onclick = e => { e.preventDefault(); const x = qmap[a.dataset.q1]; const box = document.createElement('div'); a.closest('.res-row').replaceWith(box); runQuiz(box, [x], { single: true }); });
}

/* =====================================================================
   TABLES
   ===================================================================== */
function tableHTML(t) {
  const s = sysOf(t.sub);
  return `<section class="look card s-${s}" id="t-${esc(t.id)}" style="padding:12px 14px"><h2>${esc(strip(t.title))}</h2>
   <div class="badges" style="margin-bottom:6px"><span class="badge">${SYS[s].icon} ${esc(SUB[t.sub] ? SUB[t.sub].name : SYS[s].name)}</span><span class="badge src">📒 ${esc(SRCNAME(t.src))}</span></div>
   ${t.caption ? `<p class="note">${t.caption}</p>` : ''}
   ${t.img ? `<div class="figs"><figure data-img="${esc(imgFile(t.img))}"><img alt="" data-src="${esc(imgFile(t.img))}"><figcaption>Chart image</figcaption></figure></div>` : ''}
   <div class="tablewrap"><table><thead><tr>${(t.head || []).map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${(t.rows || []).map(r => `<tr>${r.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
   ${t.said ? `<p class="note">🎤 ${t.said}</p>` : ''}${t.trick ? `<p class="note">💡 ${t.trick}</p>` : ''}${t.note ? `<p class="note">${esc(t.note)}</p>` : ''}</section>`;
}
let tableSys = 'all';
function vTables() {
  const ts = tables();
  const syss = [...new Set(ts.map(t => sysOf(t.sub)))];
  main.innerHTML = `<div class="hero small"><h1>⚖️ Look-alikes & comparison tables</h1><p>The PANCE loves to put two similar things side by side. All ${ts.length} tables from your hubs, by blueprint category. The search box searches inside them too.</p></div>
   <div class="chips" style="margin-bottom:10px"><button class="chip" data-ts="all" aria-pressed="${tableSys === 'all'}">All</button>${syss.map(s => `<button class="chip" data-ts="${s}" aria-pressed="${tableSys === s}">${SYS[s].icon} ${esc(SYS[s].name)}</button>`).join('')}</div>
   <nav class="looktoc" id="lookToc"></nav><div id="lookList"></div>`;
  const draw = () => {
    const list = ts.filter(t => tableSys === 'all' || sysOf(t.sub) === tableSys);
    $('#lookToc').innerHTML = list.map(t => `<a href="#" data-goto="t-${esc(t.id)}">${esc(strip(t.title))}</a>`).join('');
    $('#lookList').innerHTML = list.map(tableHTML).join(''); hydrate($('#lookList'));
    $$('[data-goto]').forEach(a => a.onclick = e => { e.preventDefault(); document.getElementById(a.dataset.goto).scrollIntoView({ behavior: 'smooth' }); });
  };
  $$('[data-ts]').forEach(b => b.onclick = () => { tableSys = b.dataset.ts; $$('[data-ts]').forEach(x => x.setAttribute('aria-pressed', x === b)); draw(); });
  draw();
}

/* =====================================================================
   QUIZ (shared by Daily 15, Question bank, search)
   ===================================================================== */
function runQuiz(box, qs, { title = '', onDone, single = false, fresh = false } = {}) {
  const sess = fresh ? {} : null; const getA = id => sess ? sess[id] || null : A(id);
  let i = single ? 0 : Math.max(0, qs.findIndex(q => !getA(q.id)));
  if (i < 0) i = 0;
  const draw = () => {
    const q = qs[i]; const a = getA(q.id); const c = card(q.card); const s = qSys(q);
    const done = qs.filter(x => getA(x.id)).length, right = qs.filter(x => getA(x.id) && getA(x.id).ok).length;
    const tag = q.task && TASK[q.task] ? TASK[q.task].name : (q.lvl ? { recall: '🧠 Recall', vignette: '🩺 Vignette', 'best test': '1️⃣ Best test', treatment: '2️⃣ Treatment' }[q.lvl] || q.lvl : '');
    box.innerHTML = `${!single ? `<div class="dots">${qs.map((x, j) => { const aa = getA(x.id); return `<button data-j="${j}" class="${aa ? (aa.ok ? 'ok' : 'bad') : ''} ${j === i ? 'cur' : ''}">${j + 1}</button>`; }).join('')}</div>
      <div class="muted" style="font-weight:700;margin-bottom:6px">${title ? esc(title) + ' · ' : ''}${done}/${qs.length} answered · ${right} correct</div>` : ''}
     <div class="qcard s-${s}">
      <div class="meta"><span class="badge">${SYS[s].icon} ${esc(c && SUB[c.sub] ? SUB[c.sub].name : SYS[s].name)}</span>${tag ? `<span class="badge also">${esc(tag)}</span>` : ''}<span class="badge src">${q.src === 'ai' ? '✨ Written today for you' : '📒 ' + esc(SRCNAME(q.src))}</span></div>
      <div class="stem">${clean(q.stem).replace(/&lt;(\/?)b&gt;/g, '<$1b>')}</div>${q.q ? `<div class="qq">${clean(q.q)}</div>` : ''}
      <div class="opts">${q.opts.map((o, j) => {
        let cls = ''; if (a) { if (j === q.ans) cls = 'right'; else if (j === a.pick) cls = 'wrong'; if (j === a.pick) cls += ' picked'; }
        const why = a && q.why && q.why[j] ? `<div class="why">${clean(q.why[j])}</div>` : '';
        const oc = a && q.optcards && q.optcards[j] && card(q.optcards[j]) ? `<div class="why"><a href="#card/${esc(q.optcards[j])}">Open card: ${esc(strip(card(q.optcards[j]).name))}</a></div>` : '';
        return `<button class="opt ${cls}" data-pick="${j}" ${a ? 'disabled' : ''}><span class="L">${L[j]}</span><span>${clean(o)}${why}${oc}</span></button>`; }).join('')}</div>
      ${a ? `${q.takeaway ? `<div class="takeaway">💡 ${clean(q.takeaway)}</div>` : ''}<p style="margin:.6em 0 0">${a.ok ? '<span class="ok-t">✅ Correct!</span>' : `<span class="err-t">❌ The answer is ${L[q.ans]}.</span>`} ${c ? `<a href="#card/${esc(c.id)}">Review: ${esc(strip(c.name))} →</a>` : ''}</p>` : ''}
      <div class="qnav">
       ${!single ? `<button class="ghost" data-prev ${i === 0 ? 'disabled' : ''}>◀ Back</button><button class="primary" data-next>${i === qs.length - 1 ? 'Finish' : 'Next ▶'}</button>` : ''}
       <button class="ghost" data-saveq>${P().saveq[q.id] && P().saveq[q.id].v ? '🔖 Saved' : '🔖 Save question'}</button>
       <button class="ghost" data-remq>✏️ Remember</button>
       ${a ? '<button class="ghost" data-retry>↺ Try again</button>' : ''}
      </div></div>`;
    $$('[data-pick]', box).forEach(b => b.onclick = () => {
      const j = +b.dataset.pick, prev = A(q.id);
      P().ans[q.id] = { pick: j, ok: j === q.ans, ts: now(), n: (prev ? prev.n || 0 : 0) + 1, first: prev && prev.first !== undefined ? prev.first : (j === q.ans) };
      if (sess) sess[q.id] = P().ans[q.id];
      S.save('progress'); updateCounts(); draw();
    });
    $$('[data-j]', box).forEach(b => b.onclick = () => { i = +b.dataset.j; draw(); });
    const pv = $('[data-prev]', box); if (pv) pv.onclick = () => { i--; draw(); };
    const nx = $('[data-next]', box); if (nx) nx.onclick = () => { if (i < qs.length - 1) { i++; draw(); box.scrollIntoView({ behavior: 'smooth' }); } else summary(); };
    $('[data-saveq]', box).onclick = () => { const v = !(P().saveq[q.id] && P().saveq[q.id].v); P().saveq[q.id] = { v, ts: now() }; S.save('progress'); draw(); };
    $('[data-remq]', box).onclick = () => addRemember(strip(q.takeaway || (q.opts[q.ans] + ': ' + (q.why ? strip(q.why[q.ans]) : ''))), q.card);
    const rt = $('[data-retry]', box); if (rt) rt.onclick = () => { if (sess) delete sess[q.id]; else { P().ans[q.id] = { ...(A(q.id) || {}), cleared: true, ts: now() }; S.save('progress'); } draw(); };
  };
  const summary = () => {
    const right = qs.filter(x => getA(x.id) && getA(x.id).ok).length, ans = qs.filter(x => getA(x.id)).length;
    const missed = qs.filter(x => getA(x.id) && !getA(x.id).ok);
    box.innerHTML = `<div class="hero"><h1>${ans < qs.length ? '⏸️ Paused' : right / qs.length >= .8 ? '🎉 Nice work!' : '💪 Done!'}</h1><p><b>${right}/${qs.length}</b> correct${ans < qs.length ? ` (${qs.length - ans} unanswered)` : ''}.</p>
     ${missed.length ? `<p>Review what you missed:</p><ul>${missed.map(x => { const c = card(x.card); return `<li>${c ? `<a href="#card/${esc(c.id)}">${esc(strip(c.name))}</a>` : esc(strip(x.stem).slice(0, 80))}</li>`; }).join('')}</ul>` : ''}
     <button class="ghost" data-again>Look through the questions again</button></div>`;
    $('[data-again]', box).onclick = () => { i = 0; draw(); };
    onDone && onDone();
  };
  draw();
}

/* =====================================================================
   DAILY 15
   ===================================================================== */
let generating = false;
function planDaily(n) {
  const cs = cards().filter(c => (c.sec || []).length && c.kind !== 'smear');
  const bySys = {}; cs.forEach(c => { const s = sysOf(c.sub); (bySys[s] = bySys[s] || []).push(c); });
  const whole = S.settings.wholeBlueprint;
  const pool = BP.systems.filter(s => whole || (bySys[s.key] || []).length);
  const tot = pool.reduce((a, s) => a + s.weight, 0);
  // largest remainder allocation by blueprint weight
  let alloc = pool.map(s => ({ s, exact: n * s.weight / tot }));
  alloc.forEach(a => { a.k = Math.floor(a.exact); a.r = a.exact - a.k + Math.random() * 0.01; });
  let left = n - alloc.reduce((x, a) => x + a.k, 0);
  alloc.sort((a, b) => b.r - a.r).forEach(a => { if (left > 0) { a.k++; left--; } });
  const recentAdd = now() - 14 * 864e5, recentUse = now() - 5 * 864e5;
  const missRate = {}; for (const q of questions()) { const a = A(q.id); if (a) { const m = missRate[q.card] || (missRate[q.card] = { n: 0, bad: 0 }); m.n++; if (!a.ok) m.bad++; } }
  const tasks = BP.tasks.filter(t => t.key !== 'prof');
  const pickTask = (kind, sys) => {
    if (sys === 'prof') return 'prof';
    if (kind === 'lab' || kind === 'pattern') return Math.random() < .7 ? 'dx' : 'mld';
    let r = Math.random() * tasks.reduce((a, t) => a + t.weight, 0);
    for (const t of tasks) { r -= t.weight; if (r <= 0) return t.key; } return 'mld';
  };
  const slots = [];
  for (const { s, k } of alloc) {
    const list = bySys[s.key] || [];
    const chosen = [];
    const w = c => {
      let x = 1; if ((c.added || 0) > recentAdd) x += 3; const m = missRate[c.id]; if (m) x += 2 * m.bad / m.n;
      if (!isDone(c.id)) x += .5; if (isStar(c.id) || c.star) x += .5; const u = P().used[c.id]; if (u && u.ts > recentUse) x *= .15; return x;
    };
    const avail = [...list];
    for (let j = 0; j < k; j++) {
      if (!avail.length) {
        // nothing (left) in his notes for this category: use a blueprint topic
        const subs = s.subs.filter(u => u.conds.length || true); const u = subs[Math.floor(Math.random() * subs.length)];
        const cond = u.conds.length ? u.conds[Math.floor(Math.random() * u.conds.length)] : u.name;
        slots.push({ topic: cond + ' (' + u.name + ')', sys: s.key, sub: u.id, card: '', blueprint: s.name + ' › ' + u.name, task: pickTask('disease', s.key), notes: '(Not in the student\'s notes yet: use standard PANCE-level facts.)' });
        continue;
      }
      let tot = avail.reduce((a, c) => a + w(c), 0), r = Math.random() * tot, idx = 0;
      for (; idx < avail.length; idx++) { r -= w(avail[idx]); if (r <= 0) break; }
      const c = avail.splice(Math.min(idx, avail.length - 1), 1)[0]; chosen.push(c);
      const notes = strip((c.sec || []).map(x => x.l + ': ' + x.h).join(' \n') + (noteOf(c.id) ? '\nMy notes: ' + noteOf(c.id) : '')).slice(0, 1800);
      slots.push({ topic: strip(c.name), sys: s.key, sub: c.sub, card: c.id, blueprint: s.name + ' › ' + (SUB[c.sub] ? SUB[c.sub].name : 'general'), task: pickTask(c.kind, s.key), notes });
    }
  }
  return shuffle(slots).map((x, i) => ({ ...x, slot: i + 1, taskName: TASK[x.task].name }));
}
async function makeDaily(statusEl) {
  if (generating) return; generating = true;
  const d = today();
  try {
    const slots = planDaily(+S.settings.perDay || 15);
    const recent = questions().filter(q => slots.some(s => s.card && s.card === q.card)).slice(-25).map(q => '- ' + strip(q.stem).slice(0, 140));
    if (statusEl) statusEl.innerHTML = `<span class="spin">✨</span> Writing ${slots.length} questions across ${new Set(slots.map(s => s.sys)).size} blueprint categories… this takes about a minute.`;
    const out = await AI.generateQuestions(slots, recent, n => { if (statusEl) statusEl.innerHTML = `<span class="spin">✨</span> Writing your questions… (${Math.round(n / 1000)}k characters so far)`; });
    const qs = [];
    for (const q of out) {
      const s = slots.find(x => x.slot === q.slot); if (!s) continue;
      if (!Array.isArray(q.options) || q.options.length < 2 || q.answer < 0 || q.answer >= q.options.length) continue;
      qs.push({ id: `g-${d}-${qs.length + 1}`, src: 'ai', card: s.card, sys: s.sys, sub: s.sub, task: s.task, stem: q.stem, q: q.question, opts: q.options, ans: q.answer, why: q.explanations, takeaway: q.takeaway, topic: s.topic, date: d });
    }
    if (!qs.length) throw new Error('No usable questions came back. Try again.');
    S.docs.gen[d] = { date: d, made: now(), model: S.settings.model, questions: qs };
    slots.forEach(s => { if (s.card) P().used[s.card] = { ts: now() }; });
    await S.save('gen-' + d.slice(0, 7)); await S.save('progress');
    invalidate(); updateCounts();
    return qs;
  } finally { generating = false; }
}
function vDaily([date]) {
  const d = date || today(); const set = S.docs.gen[d];
  const past = Object.keys(S.docs.gen).sort().reverse();
  const hist = past.length ? `<div class="box" style="margin-top:16px"><h3>📅 Past days</h3><div class="chips">${past.map(x => { const g = S.docs.gen[x]; const r = g.questions.filter(q => A(q.id) && A(q.id).ok).length; const a = g.questions.filter(q => A(q.id)).length; return `<a class="chip" href="#daily/${x}" aria-pressed="${x === d}">${x === today() ? 'Today' : x} · ${a < g.questions.length ? a + '/' + g.questions.length + ' done' : r + '/' + g.questions.length}</a>`; }).join('')}</div></div>` : '';
  if (set) {
    main.innerHTML = `<div class="hero small"><h1>🎯 ${d === today() ? "Today's" : esc(d)} ${set.questions.length}</h1><p>Written for you from your own notes, spread across the PANCE blueprint by its weights (${[...new Set(set.questions.map(q => SYS[q.sys] ? SYS[q.sys].icon : ''))].join(' ')}). Each one teaches: read every explanation.</p></div><div id="quiz"></div>${hist}`;
    runQuiz($('#quiz'), set.questions, { title: d === today() ? "Today's set" : d });
    return;
  }
  const can = !!S.settings.akey;
  main.innerHTML = `<div class="hero"><h1>🎯 Daily 15</h1>
   <p>Every day you get ${S.settings.perDay || 15} brand-new PANCE-style questions. They're spread across the blueprint by its official weights (cardio 11%, pulm 9%, GI 8%…), pulled from the topics in your hub, and lean toward what you added recently, what you've missed, and what isn't mastered yet. As you add lectures, the questions grow with you.</p>
   ${can ? `<button class="primary" id="gen">✨ Write today's questions</button>` : `<p><b>One-time setup:</b> add your Anthropic API key in <a href="#settings">⚙️ Settings</a>, then come back here.</p>`}
   <div class="progress-gen" id="genStatus"></div></div>${hist}`;
  if (can) {
    const go = async () => {
      $('#gen').disabled = true;
      try { await makeDaily($('#genStatus')); if (location.hash.startsWith('#daily')) vDaily([]); }
      catch (e) { $('#genStatus').innerHTML = `<span class="err-t">⚠️ ${esc(e.message)}</span>`; $('#gen').disabled = false; }
    };
    $('#gen').onclick = go;
    if (generating) { $('#gen').disabled = true; $('#genStatus').innerHTML = '<span class="spin">✨</span> Already writing your questions…'; waitGen(); }
  }
}
function waitGen() { const t = setInterval(() => { if (!generating) { clearInterval(t); if (location.hash.startsWith('#daily')) vDaily([]); } }, 1000); }

/* =====================================================================
   QUESTION BANK
   ===================================================================== */
let bankState = { sys: 'all', src: 'all', lvl: 'all', stat: 'all', n: '20', card: '' };
function vBank() {
  const all = questions();
  main.innerHTML = `<div class="hero small"><h1>📝 Question bank</h1><p>All ${all.length} questions: the ones from your hubs, every daily set so far, and any you add. Pick a filter and go.</p></div>
  <div class="toolbar">
   ${bankState.card ? `<span class="chip" aria-pressed="true">Topic: ${esc(strip((card(bankState.card) || {}).name || ''))} <a href="#" id="bClr">✕</a></span>` : ''}
   <select id="bSys"><option value="all">Category: all</option>${BP.systems.map(s => `<option value="${s.key}">${s.icon} ${esc(s.name)} (${all.filter(q => qSys(q) === s.key).length})</option>`).join('')}</select>
   <select id="bSrc"><option value="all">From: everywhere</option>${Object.entries(C.sources).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}<option value="ai">✨ Daily sets</option></select>
   <select id="bLvl"><option value="all">Type: all</option><option value="recall">🧠 Recall</option><option value="vignette">🩺 Vignette</option><option value="best test">1️⃣ Best test</option><option value="treatment">2️⃣ Treatment</option>${BP.tasks.map(t => `<option value="t:${t.key}">${esc(t.name)}</option>`).join('')}</select>
   <select id="bStat"><option value="all">Show: all</option><option value="un">⭕ Not answered yet</option><option value="missed">❌ Missed before</option><option value="saved">🔖 Saved</option></select>
   <select id="bN"><option value="10">10 questions</option><option value="20">20 questions</option><option value="40">40 questions</option><option value="all">All of them</option></select>
   <button class="primary" id="bGo">Start ▶</button><span class="muted" id="bCount"></span>
  </div><div id="bQuiz"></div>`;
  const map = { bSys: 'sys', bSrc: 'src', bLvl: 'lvl', bStat: 'stat', bN: 'n' };
  const filt = () => all.filter(q => (!bankState.card || q.card === bankState.card) && (bankState.sys === 'all' || qSys(q) === bankState.sys) && (bankState.src === 'all' || q.src === bankState.src)
    && (bankState.lvl === 'all' || q.lvl === bankState.lvl || (bankState.lvl.startsWith('t:') && q.task === bankState.lvl.slice(2)))
    && (bankState.stat === 'all' || (bankState.stat === 'un' && !A(q.id)) || (bankState.stat === 'missed' && A(q.id) && !A(q.id).ok) || (bankState.stat === 'saved' && P().saveq[q.id] && P().saveq[q.id].v)));
  const cnt = () => $('#bCount').textContent = filt().length + ' match';
  for (const [idd, k] of Object.entries(map)) { $('#' + idd).value = bankState[k]; $('#' + idd).onchange = e => { bankState[k] = e.target.value; cnt(); }; }
  if ($('#bClr')) $('#bClr').onclick = e => { e.preventDefault(); bankState.card = ''; vBank(); };
  cnt();
  $('#bGo').onclick = () => {
    let list = shuffle(filt()); if (bankState.n !== 'all') list = list.slice(0, +bankState.n);
    if (!list.length) { toast('No questions match those filters.'); return; }
    // fresh session: let him re-answer questions done before
    const fresh = list.map(q => ({ ...q }));
    runQuiz($('#bQuiz'), fresh, { title: 'Practice', fresh: true });
    $('#bQuiz').scrollIntoView({ behavior: 'smooth' });
  };
  if (bankState.card) $('#bGo').click();
}

/* =====================================================================
   FLASHCARDS
   ===================================================================== */
let fcState = { deck: 'all', mode: 'clue', mark: false };
function vFlash() {
  main.innerHTML = `<div class="hero small"><h1>🎴 Flashcards</h1><p>Read the clues and name it, or see the name and recall the workup and treatment. Cards you miss come back at the end.</p></div>
  <div class="toolbar">
   <select id="fDeck"><option value="all">All topics</option><option value="star">⭐ Starred</option><option value="todo">Not mastered yet</option><option value="hy">★ High yield</option>${BP.systems.map(s => `<option value="${s.key}">${s.icon} ${esc(s.name)}</option>`).join('')}</select>
   <select id="fMode"><option value="clue">Clues → name it</option><option value="name">Name → dx and tx</option></select>
   <label class="toggle"><input type="checkbox" id="fMark"> “Got it” marks it mastered</label>
   <button class="primary" id="fGo">Shuffle and start</button></div><div id="fBox"></div>`;
  $('#fDeck').value = fcState.deck; $('#fMode').value = fcState.mode; $('#fMark').checked = fcState.mark;
  $('#fDeck').onchange = e => fcState.deck = e.target.value; $('#fMode').onchange = e => fcState.mode = e.target.value; $('#fMark').onchange = e => fcState.mark = e.target.checked;
  $('#fGo').onclick = () => {
    const d = fcState.deck;
    let list = cards().filter(c => (c.sec || []).length && (d === 'all' || (d === 'star' && isStar(c.id)) || (d === 'todo' && !isDone(c.id)) || (d === 'hy' && c.star) || sysOf(c.sub) === d));
    list = shuffle(list); if (!list.length) { toast('No cards in that deck yet.'); return; }
    let i = 0, got = 0; const total = list.length;
    const pick = (c, keys) => (c.sec || []).filter(s => keys.includes(s.k));
    const draw = () => {
      if (i >= list.length) { $('#fBox').innerHTML = `<div class="hero"><h1>🎉 Deck done</h1><p>${got} of ${total} on the first try.</p></div>`; return; }
      const c = list[i], s = sysOf(c.sub);
      const words = strip(c.name).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3);
      const mask = h => { let t = h; for (const w of words) t = t.replace(new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\w*', 'gi'), '<span class="mask">____</span>'); return t; };
      let clues = pick(c, ['one', 'who', 'pres', 'sx', 'means', 'look', 'what', 'labs', 'smear', 'defn']).slice(0, 3);
      if (!clues.length) clues = (c.sec || []).slice(0, 2);
      const ans = pick(c, ['dx', 'test', 'gold', 'tx', 'next', 'think', 'normal', 'use']);
      const front = fcState.mode === 'clue'
        ? `${(c.buzz || []).length ? `<p><b>🐝</b> ${c.buzz.map(esc).map(mask).join(' · ')}</p>` : ''}${clues.map(x => `<p><b>${esc(x.l)}:</b></p>${mask(x.h)}`).join('')}`
        : `<h2>${esc(strip(c.name))}</h2><p class="muted">What's the workup and treatment?</p>`;
      const back = fcState.mode === 'clue' ? `<h2>${esc(strip(c.name))}</h2>${ans.slice(0, 2).map(x => `<p><b>${esc(x.l)}:</b></p>${x.h}`).join('')}` : (ans.length ? ans : (c.sec || []).slice(0, 3)).map(x => `<p><b>${esc(x.l)}:</b></p>${x.h}`).join('');
      $('#fBox').innerHTML = `<div class="fc s-${s}"><div class="prog">Card ${total - list.length + i + 1 > total ? total : i + 1} of ${list.length} · ${SYS[s].icon} ${esc(SUB[c.sub] ? SUB[c.sub].name : SYS[s].name)}</div><div class="q">${front}</div>
       <div class="ans" hidden>${back}<p><a href="#card/${esc(c.id)}">Open full card →</a></p></div>
       <div class="btns"><button class="primary" id="fShow">Show answer</button></div></div>`;
      $('#fShow').onclick = () => {
        $('.ans', $('#fBox')).hidden = false;
        $('.btns', $('#fBox')).innerHTML = '<button class="primary" id="fGot">✅ Got it</button><button class="ghost" id="fMiss">🔁 Again later</button>';
        $('#fGot').onclick = () => { if (!c._missed) got++; if (fcState.mark) { P().done[c.id] = { v: true, ts: now() }; S.save('progress'); } i++; draw(); };
        $('#fMiss').onclick = () => { c._missed = true; list.push(c); i++; draw(); };
      };
    };
    draw();
  };
}

/* =====================================================================
   SAVED
   ===================================================================== */
function vSaved() {
  const st = cards().filter(c => isStar(c.id));
  const rem = Object.entries(P().rem).filter(([, r]) => r && !r.del).sort((a, b) => b[1].ts - a[1].ts);
  const sq = questions().filter(q => P().saveq[q.id] && P().saveq[q.id].v);
  const nt = cards().filter(c => noteOf(c.id));
  main.innerHTML = `<div class="hero small"><h1>⭐ Saved</h1><p>Your starred topics, things to remember, saved questions, and every card you've written notes on.</p></div>
  <h2 class="res-h">✏️ To remember (${rem.length})</h2>
  <div class="form" style="margin-bottom:10px"><div class="inline"><input type="text" id="remNew" placeholder="Add something to remember…" style="flex:1"><button class="primary" id="remAdd">Add</button></div></div>
  ${rem.map(([id, r]) => `<div class="res-row" style="display:flex;gap:8px"><div style="flex:1">${esc(r.text)}${r.card && card(r.card) ? ` <a href="#card/${esc(r.card)}">→ ${esc(strip(card(r.card).name))}</a>` : ''}</div><button class="act" data-rdel="${esc(id)}" title="Remove">✕</button></div>`).join('') || '<p class="empty">Nothing yet. Select text in any card and tap ✏️ Remember, or use the ✏️ button on a question.</p>'}
  <h2 class="res-h">🔖 Saved questions (${sq.length})</h2>${sq.length ? '<button class="primary" id="sqGo">Practice saved questions ▶</button><div id="sqBox"></div>' : '<p class="empty">Tap 🔖 on any question to save it here.</p>'}
  <h2 class="res-h">⭐ Starred topics (${st.length})</h2><div id="stList"></div>
  <h2 class="res-h">📝 Cards with my notes (${nt.length})</h2><div id="ntList"></div>`;
  renderCards($('#stList'), st, { open: false }); if (!st.length) $('#stList').innerHTML = '<p class="empty">Tap ⭐ on any card.</p>';
  renderCards($('#ntList'), nt, { open: false }); if (!nt.length) $('#ntList').innerHTML = '<p class="empty">Notes you write on any card show up here.</p>';
  $('#remAdd').onclick = () => { const t = $('#remNew').value.trim(); if (!t) return; P().rem[uid('r')] = { text: t, card: '', ts: now() }; S.save('progress'); _index = null; vSaved(); };
  $$('[data-rdel]').forEach(b => b.onclick = () => { P().rem[b.dataset.rdel] = { ...P().rem[b.dataset.rdel], del: true, ts: now() }; S.save('progress'); _index = null; vSaved(); });
  if ($('#sqGo')) $('#sqGo').onclick = () => runQuiz($('#sqBox'), shuffle(sq).map(q => ({ ...q })), { title: 'Saved questions', fresh: true });
}

/* =====================================================================
   BLUEPRINT
   ===================================================================== */
function vBlueprint() {
  const cs = cards(); const bySub = {}, bySys = {};
  cs.forEach(c => { (bySub[c.sub] = bySub[c.sub] || []).push(c); (bySys[sysOf(c.sub)] = bySys[sysOf(c.sub)] || []).push(c); });
  const covered = (cond, list) => {
    const w = norm(cond).split(/[^a-z0-9]+/).filter(x => x.length > 3 && !['disorders', 'disease', 'diseases', 'syndrome', 'acute', 'chronic', 'infections', 'benign', 'malignant'].includes(x));
    if (!w.length) return false;
    return list.some(c => { const t = norm(c.name + ' ' + (c.aka || '')); return w.every(x => t.includes(x.slice(0, Math.max(5, x.length - 2)))); });
  };
  const total = cs.length || 1;
  main.innerHTML = `<div class="hero small"><h1>🗺️ The PANCE blueprint</h1><p>${esc(BP.version)}. Each category's share of the exam, how much of your hub covers it, and every condition NCCPA lists as an example. <span class="cond have">green</span> = you have a card on it. Tap a category to see its cards.</p>
   <p class="muted" style="font-size:.85rem">Task areas: ${BP.tasks.map(t => `${esc(t.name)} ${t.weight}%`).join(' · ')}</p></div>
   ${BP.systems.map(s => { const list = bySys[s.key] || []; const share = Math.round(list.length / total * 100); const a = accBy(q => qSys(q) === s.key);
     return `<details class="bp-sys s-${s.key}"><summary>${s.icon} ${esc(s.name)} <span class="w">${s.weight}% of exam · ${list.length} cards (${share}% of your hub)${a.pct !== null ? ` · ${a.pct}% correct` : ''}</span></summary>
     ${s.subs.map(u => { const l = bySub[u.id] || []; return `<div class="bp-sub"><h4><a href="#topics/${s.key}/${encodeURIComponent(u.id)}">${esc(u.name)}</a> <small>${l.length} card${l.length === 1 ? '' : 's'}</small></h4>${u.conds.map(cn => `<span class="cond ${covered(cn, l.length ? l : list) ? 'have' : ''}">${esc(cn)}</span>`).join('')}</div>`; }).join('')}
     </details>`; }).join('')}`;
}

/* =====================================================================
   ADD / EDIT
   ===================================================================== */
const DEFAULT_SECS = [['one', '💬 In one line'], ['who', '👤 Who gets it'], ['sx', '🩺 Presentation & exam'], ['dx', '🔎 Diagnosis'], ['tx', '💊 Treatment'], ['patho', '⚙️ Pathophysiology'], ['comp', '⚠️ Complications & prognosis'], ['alike', '👯 Look-alikes: tell them apart'], ['pearls', '⭐ From your slides & class']];
function subOptions(sel) {
  return BP.systems.map(s => `<optgroup label="${s.icon} ${esc(s.name)}">${s.subs.map(u => `<option value="${u.id}" ${u.id === sel ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}<option value="${s.key}." ${sel === s.key + '.' ? 'selected' : ''}>General / other</option></optgroup>`).join('');
}
function vAdd([mode, id]) {
  const tab = mode || 'write';
  main.innerHTML = `<div class="hero small"><h1>➕ Add to your hub</h1><p>Everything you add is saved to your private GitHub copy, shows up in search, Topics and flashcards, and gets pulled into your Daily 15.</p></div>
   <div class="subtabs">
    <a class="chip" href="#add/write" aria-pressed="${tab === 'write' || tab === 'edit'}">✍️ ${tab === 'edit' ? 'Edit topic' : 'Write a topic'}</a>
    <a class="chip" href="#add/ai" aria-pressed="${tab === 'ai'}">✨ From lecture slides or notes</a>
    <a class="chip" href="#add/question" aria-pressed="${tab === 'question'}">❓ Add a question</a>
    <a class="chip" href="#add/mine" aria-pressed="${tab === 'mine'}">📋 My additions & edits</a></div>
   <div id="addBox"></div>`;
  const box = $('#addBox');
  if (tab === 'write' || tab === 'edit') return cardForm(box, tab === 'edit' ? card(id) : null);
  if (tab === 'ai') return aiForm(box);
  if (tab === 'question') return questionForm(box);
  if (tab === 'mine') return mineList(box);
}
function cardForm(box, c) {
  const isNew = !c;
  c = c || { id: uid('me'), kind: 'disease', name: '', aka: '', sub: 'cv.', lec: '', src: 'me', star: false, buzz: [], imgs: [], sec: DEFAULT_SECS.map(([k, l]) => ({ k, l, h: '' })) };
  const secs = (c.sec || []).map(x => ({ ...x }));
  box.innerHTML = `<div class="form">
   <div class="row"><label>Name *<input type="text" id="fName" value="${esc(strip(c.name))}" placeholder="e.g. Acute pancreatitis"></label><label>Also called<input type="text" id="fAka" value="${esc(strip(c.aka || ''))}"></label></div>
   <div class="row"><label>Blueprint category *<select id="fSub">${subOptions(c.sub)}</select></label>
    <label>Lecture / course<input type="text" id="fLec" value="${esc(c.lec || '')}" placeholder="e.g. GI 1 · Pancreas (Dr. Smith)"></label>
    <label>Type<select id="fKind">${['disease', 'lab', 'pattern', 'smear', 'drug', 'concept'].map(k => `<option ${k === (c.kind || 'disease') ? 'selected' : ''}>${k}</option>`).join('')}</select></label></div>
   <label>Buzzwords <small>separate with commas</small><input type="text" id="fBuzz" value="${esc((c.buzz || []).join(', '))}"></label>
   <label class="toggle"><input type="checkbox" id="fStar" ${c.star ? 'checked' : ''}> ★ High yield</label>
   <p class="muted" style="margin:0">Write each fact on its own line (it becomes a bullet). Use **double stars** for bold. Leave a box empty to skip it.</p>
   <div id="fSecs"></div>
   <button class="ghost" id="fAddSec" type="button">+ Add another section</button>
   <label>Images <small>photos of slides, smears, ECGs…</small><input type="file" id="fImg" accept="image/*" multiple></label>
   <div class="figs" id="fImgs"></div>
   <div class="inline"><button class="primary" id="fSave">💾 Save</button>${!isNew ? `<button class="ghost" id="fDel">🗑️ ${c.src === 'me' ? 'Delete' : 'Hide this card'}</button>${c.edited && c.src !== 'me' ? '<button class="ghost" id="fRevert">↺ Undo my edits</button>' : ''}` : ''}<span id="fMsg"></span></div></div>`;
  const drawSecs = () => {
    $('#fSecs').innerHTML = secs.map((x, i) => `<div class="sec-edit"><div class="inline"><input type="text" data-sl="${i}" value="${esc(x.l)}" aria-label="Section title"><button class="act" data-sx="${i}" type="button" title="Remove section">✕</button></div><textarea data-sh="${i}" rows="3">${esc(htmlToLines(x.h))}</textarea></div>`).join('');
    $$('[data-sl]').forEach(e => e.oninput = () => secs[+e.dataset.sl].l = e.value);
    $$('[data-sh]').forEach(e => e.oninput = () => { secs[+e.dataset.sh].h = linesToHTML(e.value); secs[+e.dataset.sh]._edited = true; });
    $$('[data-sx]').forEach(e => e.onclick = () => { secs.splice(+e.dataset.sx, 1); drawSecs(); });
  };
  drawSecs();
  $('#fAddSec').onclick = () => { secs.push({ k: 'x' + secs.length, l: '📌 New section', h: '' }); drawSecs(); };
  const imgs = [...(c.imgs || [])];
  const drawImgs = () => { $('#fImgs').innerHTML = imgs.map((k, i) => `<figure><img alt="" data-src="${esc(imgFile(k))}"><figcaption><a href="#" data-ix="${i}">remove</a></figcaption></figure>`).join(''); hydrate($('#fImgs')); $$('[data-ix]').forEach(a => a.onclick = e => { e.preventDefault(); e.stopPropagation(); imgs.splice(+a.dataset.ix, 1); drawImgs(); }); };
  drawImgs();
  $('#fImg').onchange = async e => {
    for (const f of e.target.files) {
      $('#fMsg').textContent = 'Saving image…';
      const blob = await shrink(f); const name = `${c.id}-${Math.random().toString(36).slice(2, 7)}.jpg`;
      await S.saveImage(name, blob); imgs.push(name); drawImgs();
    }
    $('#fMsg').textContent = '';
  };
  $('#fSave').onclick = async () => {
    const name = $('#fName').value.trim(); if (!name) { toast('Give it a name first.'); return; }
    const out = { ...c, name: esc(name), aka: esc($('#fAka').value.trim()), sub: $('#fSub').value, lec: $('#fLec').value.trim(), kind: $('#fKind').value, star: $('#fStar').checked,
      buzz: $('#fBuzz').value.split(',').map(x => x.trim()).filter(Boolean), imgs, sec: secs.filter(x => strip(x.h)).map(({ _edited, ...x }) => x), ts: now() };
    if (isNew) out.added = now();
    delete out.edited;
    S.docs.mine.cards[out.id] = out; await S.save('mine'); invalidate();
    toast('💾 Saved'); location.hash = '#card/' + encodeURIComponent(out.id);
  };
  if ($('#fDel')) $('#fDel').onclick = async () => { if (!confirm(c.src === 'me' ? 'Delete this card?' : 'Hide this card from your hub? You can bring it back from "My additions & edits".')) return; S.docs.mine.cards[c.id] = c.src === 'me' ? { ...S.docs.mine.cards[c.id], del: true, ts: now() } : { id: c.id, del: true, ts: now(), name: c.name }; await S.save('mine'); invalidate(); toast('Done'); location.hash = '#topics'; };
  if ($('#fRevert')) $('#fRevert').onclick = async () => { S.docs.mine.cards[c.id] = { id: c.id, reverted: true, ts: now() }; await S.save('mine'); invalidate(); location.hash = '#card/' + encodeURIComponent(c.id); };
}
async function shrink(file, max = 1600) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return await new Promise(r => cv.toBlob(r, 'image/jpeg', .85));
}
function aiForm(box) {
  if (!S.settings.akey) { box.innerHTML = '<p>This uses Claude to read your lecture. Add your Anthropic API key in <a href="#settings">⚙️ Settings</a> first.</p>'; return; }
  box.innerHTML = `<div class="form">
   <p style="margin:0">Upload the lecture slides (PDF) or a photo, and/or paste your notes. Claude makes a card for every disease, lab or concept in it, in your usual layout, plus practice questions. You check them before anything is saved.</p>
   <div class="row"><label>Lecture / course name<input type="text" id="aLec" placeholder="e.g. GI 2 · Liver (Dr. Smith)"></label>
    <label>Main blueprint area <small>(optional hint)</small><select id="aHint"><option value="">Let Claude decide</option>${BP.systems.map(s => `<option>${esc(s.name)}</option>`).join('')}</select></label>
    <label>Practice questions per card<select id="aNQ"><option>0</option><option>1</option><option selected>2</option><option>3</option></select></label></div>
   <label>Slides or file <small>PDF up to ~30 MB, image, or .txt</small><input type="file" id="aFile" accept="application/pdf,image/*,.txt,.md"></label>
   <label>And/or paste notes<textarea id="aText" rows="8" placeholder="Paste lecture notes, an outline, a study guide…"></textarea></label>
   <div class="inline"><button class="primary" id="aGo">✨ Make cards</button><span id="aMsg" class="progress-gen"></span></div></div><div id="aOut" style="margin-top:16px"></div>`;
  $('#aGo').onclick = async () => {
    const file = $('#aFile').files[0], text = $('#aText').value.trim();
    if (!file && !text) { toast('Add a file or paste some notes.'); return; }
    $('#aGo').disabled = true; $('#aMsg').innerHTML = '<span class="spin">✨</span> Reading your lecture… big slide decks can take 2–4 minutes.';
    try {
      const subIds = Object.keys(SUB);
      const out = await AI.cardsFromMaterial({ text, file, lecture: $('#aLec').value.trim(), nQ: +$('#aNQ').value, subIds, hint: $('#aHint').value, onProgress: n => $('#aMsg').innerHTML = `<span class="spin">✨</span> Writing cards… (${Math.round(n / 1000)}k characters so far)` });
      $('#aMsg').textContent = `${out.length} cards made. Untick any you don't want, then save.`;
      showProposals(out, $('#aLec').value.trim());
    } catch (e) { $('#aMsg').innerHTML = `<span class="err-t">⚠️ ${esc(e.message)}</span>`; }
    $('#aGo').disabled = false;
  };
}
function showProposals(list, lec) {
  const F = { one: '💬 In one line', who: '👤 Who gets it', sx: '🩺 Presentation & exam', dx: '🔎 Diagnosis', tx: '💊 Treatment', patho: '⚙️ Pathophysiology', comp: '⚠️ Complications & prognosis', alike: '👯 Look-alikes: tell them apart', pearls: '⭐ From your slides & class' };
  const built = list.map(p => {
    const id = uid('me');
    const sec = Object.entries(F).map(([k, l]) => { const v = p[k]; if (!v || (Array.isArray(v) && !v.length)) return null; return { k, l, h: Array.isArray(v) ? (v.length === 1 ? '<p>' + clean(v[0]) + '</p>' : '<ul>' + v.map(x => '<li>' + clean(x) + '</li>').join('') + '</ul>') : '<p>' + clean(v) + '</p>' }; }).filter(Boolean);
    const c = { id, kind: p.kind, name: esc(p.name), aka: esc(p.aka || ''), sub: SUB[p.blueprint] ? p.blueprint : 'cv.', lec, src: 'me', star: false, buzz: p.buzz || [], imgs: [], sec, added: now(), ts: now() };
    const qs = (p.questions || []).filter(q => q.options && q.options.length >= 2).map((q, i) => ({ id: id + '-q' + i, card: id, src: 'me', lvl: 'vignette', stem: q.stem, q: q.question, opts: q.options, ans: q.answer, why: q.explanations, ts: now() }));
    return { c, qs, keep: true };
  });
  $('#aOut').innerHTML = built.map((b, i) => `<div class="preview-card"><label class="toggle"><input type="checkbox" data-keep="${i}" checked> Keep</label>
    <select data-psub="${i}" style="margin-left:8px">${subOptions(b.c.sub)}</select> <span class="muted">${b.qs.length} question(s)</span>
    <div data-prev="${i}"></div></div>`).join('') + `<button class="primary" id="aSave">💾 Save ${built.length} cards</button>`;
  built.forEach((b, i) => { const el = $(`[data-prev="${i}"]`); el.innerHTML = cardHTML(b.c, { open: false }); $('.acts', el).remove(); $('.note-box', el).remove(); });
  $$('[data-keep]').forEach(x => x.onchange = () => { built[+x.dataset.keep].keep = x.checked; $('#aSave').textContent = `💾 Save ${built.filter(b => b.keep).length} cards`; });
  $$('[data-psub]').forEach(x => x.onchange = () => built[+x.dataset.psub].c.sub = x.value);
  $('#aSave').onclick = async () => {
    const keep = built.filter(b => b.keep);
    keep.forEach(b => { S.docs.mine.cards[b.c.id] = b.c; b.qs.forEach(q => S.docs.mine.questions[q.id] = q); });
    await S.save('mine'); invalidate();
    toast(`💾 Saved ${keep.length} cards`); location.hash = '#add/mine';
  };
}
function questionForm(box) {
  const cs = cards().slice().sort((a, b) => strip(a.name).localeCompare(strip(b.name)));
  box.innerHTML = `<div class="form">
   <label>Topic it belongs to<select id="qCard"><option value="">(none)</option>${cs.map(c => `<option value="${esc(c.id)}">${esc(strip(c.name))}</option>`).join('')}</select></label>
   <label>Question stem *<textarea id="qStem" rows="4" placeholder="A 54-year-old man presents with…"></textarea></label>
   <label>Lead-in<input type="text" id="qQ" placeholder="What is the most likely diagnosis?"></label>
   ${[0, 1, 2, 3, 4].map(i => `<div class="row"><label>Option ${L[i]}${i < 2 ? ' *' : ''}<input type="text" data-o="${i}"></label><label>Why it's right/wrong<input type="text" data-w="${i}"></label></div>`).join('')}
   <label>Correct answer<select id="qAns">${[0, 1, 2, 3, 4].map(i => `<option value="${i}">${L[i]}</option>`).join('')}</select></label>
   <div class="inline"><button class="primary" id="qSave">💾 Save question</button></div></div>`;
  $('#qSave').onclick = async () => {
    const opts = $$('[data-o]').map(e => e.value.trim()), why = $$('[data-w]').map(e => e.value.trim());
    const keep = opts.map((o, i) => o ? i : -1).filter(i => i >= 0);
    const ans = +$('#qAns').value;
    if (!$('#qStem').value.trim() || keep.length < 2 || !opts[ans]) { toast('Add a stem, at least 2 options, and pick an answer that has text.'); return; }
    const c = card($('#qCard').value);
    const q = { id: uid('meq'), card: $('#qCard').value, sys: c ? sysOf(c.sub) : '', src: 'me', lvl: 'vignette', stem: $('#qStem').value.trim(), q: $('#qQ').value.trim(), opts: keep.map(i => opts[i]), why: keep.map(i => why[i]), ans: keep.indexOf(ans), ts: now() };
    S.docs.mine.questions[q.id] = q; await S.save('mine'); invalidate(); toast('💾 Question saved'); vAdd(['question']);
  };
}
function mineList(box) {
  const m = S.docs.mine.cards;
  const added = Object.values(m).filter(c => c && !c.del && !c.reverted && c.src === 'me');
  const edited = Object.values(m).filter(c => c && !c.del && !c.reverted && c.src && c.src !== 'me');
  const hidden = Object.values(m).filter(c => c && c.del);
  const qn = Object.values(S.docs.mine.questions).filter(q => !q.del).length;
  box.innerHTML = `<h2 class="res-h">➕ Topics you added (${added.length})</h2>${added.map(c => `<div class="res-row"><b><a href="#card/${esc(c.id)}">${esc(strip(c.name))}</a></b> · ${esc(SUB[c.sub] ? SUB[c.sub].name : '')} <a href="#add/edit/${esc(c.id)}">✏️ edit</a></div>`).join('') || '<p class="empty">None yet.</p>'}
   <h2 class="res-h">✏️ Hub cards you edited (${edited.length})</h2>${edited.map(c => `<div class="res-row"><a href="#card/${esc(c.id)}">${esc(strip(c.name))}</a></div>`).join('') || '<p class="empty">None.</p>'}
   <h2 class="res-h">🙈 Hidden or deleted (${hidden.length})</h2>${hidden.map(c => `<div class="res-row">${esc(strip(c.name || c.id))} <button class="ghost" data-restore="${esc(c.id)}">Bring back</button></div>`).join('') || '<p class="empty">None.</p>'}
   <p class="muted">${qn} question(s) added by you.</p>`;
  $$('[data-restore]').forEach(b => b.onclick = async () => { const o = S.docs.mine.cards[b.dataset.restore]; S.docs.mine.cards[b.dataset.restore] = o && o.src === 'me' && o.sec ? { ...o, del: false, ts: now() } : { id: b.dataset.restore, reverted: true, ts: now() }; await S.save('mine'); invalidate(); mineList(box); });
}

/* =====================================================================
   SETTINGS
   ===================================================================== */
function vSettings() {
  const st = S.settings;
  main.innerHTML = `<div class="hero small"><h1>⚙️ Settings</h1><p>These are saved on this device. Do the GitHub and Claude steps once on each device you use (laptop, phone).</p></div>
  <div class="box"><h3>☁️ Save & sync with your private GitHub copy</h3>
   <p>Your hub content, notes, highlights and progress live in your <b>private</b> repository, so they're backed up, versioned, and the same on every device.</p>
   <ol class="steps"><li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub → new fine-grained token</a>.</li>
    <li>Name it "PANCE hub", set Expiration to the longest option (or "No expiration"), Repository access → <b>Only select repositories</b> → <b>pance-hub-data</b>.</li>
    <li>Permissions → Repository permissions → <b>Contents: Read and write</b>. Click Generate, copy the token, paste it below.</li></ol>
   <div class="form"><div class="row"><label>GitHub username<input type="text" id="sOwner" value="${esc(st.owner)}" placeholder="Dmohr1999"></label><label>Data repository<input type="text" id="sRepo" value="${esc(st.repo)}"></label></div>
   <label>Token<input type="password" id="sToken" value="${esc(st.token)}" placeholder="github_pat_…" autocomplete="off"></label>
   <div class="inline"><button class="primary" id="sGh">Save & test</button><span id="sGhMsg"></span></div></div></div>
  <div class="box" style="margin-top:14px"><h3>✨ Claude (daily questions & reading lectures)</h3>
   <ol class="steps"><li>Go to <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com → API keys</a> and create a key (add a little credit under Billing first).</li><li>Paste it here. It stays in this browser and is only sent to Anthropic.</li></ol>
   <div class="form"><label>Anthropic API key<input type="password" id="sKey" value="${esc(st.akey)}" placeholder="sk-ant-…" autocomplete="off"></label>
   <label>Model<select id="sModel">${AI.MODELS.map(([v, l]) => `<option value="${v}" ${v === st.model ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
   <div class="row"><label>Questions per day<select id="sPer">${[10, 15, 20, 25].map(n => `<option ${n == (st.perDay || 15) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label>My PANCE date <small>(for the countdown)</small><input type="text" id="sDate" value="${esc(st.panceDate || '')}" placeholder="YYYY-MM-DD"></label></div>
   <label class="toggle"><input type="checkbox" id="sAuto" ${st.autoDaily ? 'checked' : ''}> Write the day's questions automatically when I open the hub</label>
   <label class="toggle"><input type="checkbox" id="sWhole" ${st.wholeBlueprint ? 'checked' : ''}> Also cover blueprint areas I haven't added notes for yet</label>
   <div class="inline"><button class="primary" id="sAI">Save & test</button><span id="sAIMsg"></span></div></div></div>
  <div class="box" style="margin-top:14px"><h3>💾 Backup</h3><p>Your GitHub copy is the main backup. You can also download everything you've added and done as one file.</p>
   <div class="inline"><button class="ghost" id="sExp">⬇️ Download backup</button><label class="ghost" style="cursor:pointer">⬆️ Restore from backup<input type="file" id="sImp" accept=".json" hidden></label><button class="ghost" id="sSync">🔄 Sync now</button></div>
   <p id="sUp"></p></div>`;
  $('#sGh').onclick = async () => {
    st.owner = $('#sOwner').value.trim().replace(/^@/, ''); st.repo = $('#sRepo').value.trim() || 'pance-hub-data'; st.token = $('#sToken').value.replace(/[^\x21-\x7E]/g, ''); S.saveSettings();
    $('#sGhMsg').textContent = 'Testing…';
    try {
      await S.ghTest(); $('#sGhMsg').innerHTML = '<span class="ok-t">✅ Connected. Syncing…</span>';
      const has = (await S.ghList('')).some(f => f.name === 'content.json');
      if (!has && C) { $('#sGhMsg').innerHTML = '<span class="ok-t">✅ Connected.</span> Your data repository is empty, uploading your hub content…'; await S.uploadStarter(C, C.images, m => $('#sGhMsg').textContent = m); }
      await S.pullAll(); invalidate(); $('#sGhMsg').innerHTML = '<span class="ok-t">✅ Connected and synced.</span>';
      if (!C || !C.cards || !C.cards.length) { $('#sGhMsg').innerHTML += ' Loading your hub…'; setTimeout(() => location.reload(), 800); }
    } catch (e) { $('#sGhMsg').innerHTML = `<span class="err-t">⚠️ ${esc(e.message)}</span>`; }
  };
  $('#sAI').onclick = async () => {
    st.akey = $('#sKey').value.replace(/[^\x21-\x7E]/g, ''); st.model = $('#sModel').value; st.perDay = +$('#sPer').value; st.panceDate = $('#sDate').value.trim();
    st.autoDaily = $('#sAuto').checked; st.wholeBlueprint = $('#sWhole').checked; S.saveSettings();
    if (!st.akey) { $('#sAIMsg').textContent = 'Saved.'; return; }
    $('#sAIMsg').textContent = 'Testing…';
    try { await AI.testKey(); $('#sAIMsg').innerHTML = '<span class="ok-t">✅ Claude is ready.</span>'; }
    catch (e) { $('#sAIMsg').innerHTML = `<span class="err-t">⚠️ ${esc(e.message)}</span>`; }
  };
  $('#sExp').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([S.exportBackup()], { type: 'application/json' })); a.download = `pance-hub-backup-${today()}.json`; a.click(); };
  $('#sImp').onchange = async e => { try { await S.importBackup(await e.target.files[0].text()); invalidate(); toast('Restored'); } catch (err) { toast('⚠️ ' + err.message); } };
  $('#sSync').onclick = async () => { await S.syncNow(); await S.pullAll(); invalidate(); toast('Synced'); };
}

/* =====================================================================
   START
   ===================================================================== */
(async function start() {
  try {
    C = await S.loadLocal();
    if (C) { invalidate(); route(); }
    const fresh = await S.loadContent();
    if (!fresh) {
      route();
      return;
    }
    const changed = fresh !== C; C = fresh; invalidate();
    if (changed || !location.hash.startsWith('#add')) route();
    await S.pullAll(); invalidate(); updateCounts();
    if (!/^#(add|settings)/.test(location.hash)) route();
    // auto-write today's questions
    if (S.settings.autoDaily && S.settings.akey && !S.docs.gen[today()]) {
      makeDaily(null).then(() => { toast("🎯 Today's questions are ready!"); if (/^#(home|daily)?$/.test(location.hash) || !location.hash) route(); }).catch(e => console.warn('daily', e));
      if (location.hash.startsWith('#daily')) vDaily([]);
    }
  } catch (e) {
    console.error(e);
    main.innerHTML = `<div class="hero"><h1>⚠️ Something went wrong loading</h1><p>${esc(e.message)}</p><p><a href="#settings">⚙️ Settings</a></p></div>`;
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
