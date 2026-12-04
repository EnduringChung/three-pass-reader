/* Writer: contenteditable + toolbar + autosave + citations + non-generative checks. */
const $ = s => document.querySelector(s);
const api = (p, opt) => fetch(p, opt).then(r => r.json());
async function send(p, method, body){
  const r = await fetch(p, {method, headers: body === undefined ? undefined : {'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body)});
  if (!r.ok) throw new Error(`${method} ${p} → HTTP ${r.status}`);
  return r.json().catch(() => ({}));
}
const jput = (p, body) => send(p, 'PUT', body);
const jpost = (p, body) => send(p, 'POST', body);

let DRAFT = null;                 // current draft id
let docs = [];
let pending = null, pendingTimer = null, dirty = false;
let citeStyle = localStorage.getItem('wr-cite-style') || 'author-year';

const docEl = $('#doc'), titleEl = $('#title');

/* ---------- save queue ---------- */
function chip(txt, bad){
  const c = $('#chip');
  c.textContent = txt;
  c.style.color = bad ? 'var(--orange)' : '';
}
function scheduleSave(){
  dirty = true;
  clearTimeout(pendingTimer);
  pendingTimer = setTimeout(saveNow, 700);
}
async function saveNow(){
  if (!DRAFT || !dirty) return;
  dirty = false;
  const html = serializeHTML(), title = titleEl.value || 'Untitled';
  try {
    await jput(`/api/drafts/${DRAFT}`, {html, title});
    const w = countWords(docEl.innerText);
    $('#words').textContent = `${w} words`;
    chip('Saved ' + new Date().toLocaleTimeString());
    loadDocs();
  } catch (e){
    dirty = true;                             // keep the text pending; never claim saved
    chip('⚠ not saved — retrying', true);
    setTimeout(saveNow, 2000);
  }
}
function flush(){
  clearTimeout(pendingTimer);
  if (dirty) return saveNow();
  return null;
}
addEventListener('pagehide', () => { if (dirty && DRAFT){
  // keepalive so a refresh inside the debounce window does not lose the last edit
  try { navigator.sendBeacon(`/api/drafts/${DRAFT}/__noop`); } catch (e) {}
  fetch(`/api/drafts/${DRAFT}`, {method: 'PUT', keepalive: true,
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({html: serializeHTML(), title: titleEl.value})});
}});
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

/* ---------- documents list ---------- */
async function loadDocs(){
  docs = await api('/api/drafts');
  const box = $('#docs');
  box.querySelectorAll('.doc').forEach(n => n.remove());
  for (const d of docs){
    const el = document.createElement('div');
    el.className = 'doc' + (d.id === DRAFT ? ' on' : '');
    el.innerHTML = `<span class="t">${escapeHtml(d.title || 'Untitled')}</span>
      <span class="muted" style="font-size:11px">${d.n_chars || 0} chars · ${(d.updated_at || '').slice(5, 16)}</span>
      ${d.source_name ? `<span class="muted" style="font-size:10.5px;display:block">from ${escapeHtml(d.source_name)}</span>` : ''}`;
    el.onclick = () => { flush(); openDraft(d.id); };
    const del = document.createElement('button');
    del.textContent = '✕'; del.title = 'delete this document';
    del.className = 'ref-star';
    del.style.cssText = 'float:right;margin-top:-18px;color:var(--muted);padding:0 4px';
    del.onclick = async (ev) => {
      ev.stopPropagation();
      const msg = d.source_name
        ? `Remove “${d.title || 'Untitled'}” from the writer?\n\nYour file ${d.source_name} stays on disk, untouched.`
        : `Delete “${d.title || 'Untitled'}”? This cannot be undone.`;
      if (!confirm(msg)) return;
      try {
        await send(`/api/drafts/${d.id}`, 'DELETE');
        if (d.id === DRAFT){ DRAFT = null; docEl.innerHTML = ''; titleEl.value = ''; }
        await loadDocs();
        if (!docs.length) $('#btn-new').click();
        else if (!DRAFT) await openDraft(docs[0].id);
      } catch (e){ chip('delete failed', true); }
    };
    el.appendChild(del);
    box.appendChild(el);
  }
}
async function openDraft(id){
  DRAFT = id;
  const d = await api(`/api/drafts/${id}`);
  if (d.detail){ chip('document not found', true); return; }
  docEl.innerHTML = d.html || '';
  scrubDocFormatting(docEl);           // what the sanitiser would drop must never be visible in the first place
  normaliseLists(docEl);              // repair lists stored by an older build (stray nested <ol>)
  renderMath(docEl);                  // KaTeX markup is never stored; it is rebuilt from data-tex
  titleEl.value = d.title || '';
  $('#words').textContent = `${countWords(docEl.innerText)} words`;
  $('#path').textContent = `draft #${d.id}`;
  localStorage.setItem('wr-last', String(id));
  await loadDocs();
  hideIssues();
  labelLinks();
  if (EMBED){                         // mounted beside the PDF: typing should just work
    docEl.focus();
    const r = document.createRange();
    r.selectNodeContents(docEl); r.collapse(true);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }
}
$('#btn-new').onclick = async () => {
  const d = await jpost('/api/drafts', {title: 'Untitled document', work_id: new URLSearchParams(location.search).get('work') ?
    parseInt(new URLSearchParams(location.search).get('work')) : null});
  await loadDocs();
  await openDraft(d.id);
  docEl.focus();                        // type into the body straight away
  const r = document.createRange(); r.selectNodeContents(docEl); r.collapse(true);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
};
titleEl.oninput = scheduleSave;
titleEl.onblur = () => flush();

/* ---------- toolbar ---------- */
document.querySelectorAll('#toolbar [data-cmd]').forEach(b => {
  b.onmousedown = e => e.preventDefault();          // keep the selection
  b.onclick = () => {
    docEl.focus();
    const arg = b.dataset.arg, cmd = b.dataset.cmd;
    if (cmd === 'indent' || cmd === 'outdent'){    // lists only: normalised, see nest()
      if (!nest(cmd === 'indent' ? 1 : -1)) chip('put the cursor in a list item first', true);
      refreshToolbar();
      return;
    }
    document.execCommand(cmd, false, arg || null);
    scheduleSave(); refreshToolbar();
  };
});
function refreshToolbar(){
  document.querySelectorAll('#toolbar [data-cmd]').forEach(b => {
    const cmd = b.dataset.cmd;
    let on = false;
    try { on = document.queryCommandState(cmd); } catch (e) {}
    b.classList.toggle('on', !!on);
  });
}
document.addEventListener('selectionchange', () => { if (document.activeElement === docEl){ refreshToolbar(); refreshListType(); } });
docEl.addEventListener('input', scheduleSave);
docEl.addEventListener('blur', () => flush());
docEl.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's'){ e.preventDefault(); flush(); return; }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'e'){
    e.preventDefault(); rememberRange(); openEquation(null); return;
  }
  // Tab inside a list nests it one level, Shift+Tab lifts it back — the keyboard way to build the
  // outline without reaching for the toolbar. Outside a list Tab keeps its normal focus behaviour.
  if (e.key === 'Tab' && listItemAtCaret()){
    e.preventDefault();
    nest(e.shiftKey ? -1 : 1);
  }
});

/* ---------- lists: nesting and the marker of each level ---------- */
function nodeAtCaret(){
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  let n = sel.getRangeAt(0).startContainer;
  if (n.nodeType === 3) n = n.parentNode;
  return (n && n.closest && docEl.contains(n)) ? n : null;
}
function listItemAtCaret(){
  const n = nodeAtCaret();
  return n ? n.closest('li') : null;
}
function listAtCaret(){
  const li = listItemAtCaret();
  return li ? li.parentElement : null;
}
function refreshListType(){
  const sel = $('#listtype');
  if (!sel) return;
  const lst = listAtCaret();
  sel.value = !lst ? '' : (lst.tagName === 'UL' ? '•' : (lst.getAttribute('type') || '1'));
}
/* The marker belongs to the LIST, not the item, so this sets the style of the list holding the
   caret. Nested levels get their own <ol type=…>, which is why item 2's sub-items can be i/ii while
   item 4's are a/b. */
function applyListType(kind){
  if (!kind) return;
  docEl.focus();
  let li = listItemAtCaret();
  if (!li && lastRange){
    const s = getSelection(); s.removeAllRanges(); s.addRange(lastRange);
    li = listItemAtCaret();
  }
  if (!li){ chip('put the cursor in a list item first', true); return; }
  let list = li.parentElement;
  const ordered = kind !== '•';
  if (ordered !== (list.tagName === 'OL')){
    document.execCommand(ordered ? 'insertOrderedList' : 'insertUnorderedList');
    const now = listItemAtCaret();
    list = now ? now.parentElement : list;
  }
  if (list.tagName === 'OL'){
    if (kind === '1') list.removeAttribute('type'); else list.setAttribute('type', kind);
  } else {
    list.removeAttribute('type');
  }
  scheduleSave();
  refreshListType();
}
/* Chrome's execCommand('indent') emits a nested list as a SIBLING of the <li> it belongs under
   (`<ol><li>a</li><ol>…</ol></ol>`), which is invalid HTML and loses the items on export.
   Moving every stray list into the preceding item keeps the structure real at any depth.
   The move destroys the caret (it lives in a text node that gets re-parented), so the position is
   captured first and put back afterwards — without this, typing after Tab lands in the wrong item. */
function caretSnapshot(){
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  let n = r.startContainer;
  if (n.nodeType === 3) n = n.parentNode;
  const li = n && n.closest ? n.closest('li') : null;
  if (!li) return null;
  const pre = document.createRange();
  pre.setStart(li, 0);
  pre.setEnd(r.startContainer, r.startOffset);
  return {li, offset: pre.toString().length};
}
function caretRestore(snap){
  if (!snap || !snap.li || !docEl.contains(snap.li)) return;
  const walker = document.createTreeWalker(snap.li, NodeFilter.SHOW_TEXT);
  let left = snap.offset, node = null;
  while ((node = walker.nextNode())){
    if (left <= node.nodeValue.length) break;
    left -= node.nodeValue.length;
  }
  const r = document.createRange();
  if (node) r.setStart(node, Math.min(left, node.nodeValue.length));
  else r.selectNodeContents(snap.li);
  r.collapse(true);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
}
function normaliseLists(root){
  let moved = 0;
  for (let pass = 0; pass < 4; pass++){
    let changed = 0;
    // outdent sometimes leaves an <li> directly inside another <li>; hoist it to the sibling level
    for (const li of [...root.querySelectorAll('li')]){
      const parent = li.parentElement;
      if (parent && parent.tagName === 'LI' && parent.parentElement){
        parent.parentElement.insertBefore(li, parent.nextSibling);
        changed++;
      }
    }
    // a nested list emitted beside its <li> belongs inside it
    for (const list of [...root.querySelectorAll('ul, ol')]){
      let prev = null;
      for (const child of [...list.children]){
        if (child.tagName === 'UL' || child.tagName === 'OL'){
          if (prev) prev.appendChild(child);
          else list.parentNode.insertBefore(child, list);
          changed++;
        } else if (child.tagName === 'LI'){
          prev = child;
        }
      }
    }
    moved += changed;
    if (!changed) break;
  }
  // indent/outdent can leave an empty list shell behind; it renders as a stray marker line
  for (const list of [...root.querySelectorAll('ul, ol')]){
    if (!list.querySelector('li')) list.remove();
  }
  return moved;
}
function nest(dir){
  if (!listItemAtCaret()) return false;
  const snap = caretSnapshot();
  document.execCommand(dir > 0 ? 'indent' : 'outdent');
  normaliseLists(docEl);
  caretRestore(snap);
  scheduleSave();
  refreshListType();
  return true;
}
$('#listtype').onmousedown = () => rememberRange();       // keep the caret we are about to restyle
$('#listtype').onchange = e => applyListType(e.target.value);
/* Paste arrives as plain paragraphs — but a DRAG-AND-DROP does not, and on iPad (two apps side by
   side) that is the easy way to move text. Dropped HTML carries class="muted", colours, fonts from
   wherever it came; the server's sanitiser drops all of that on save, so the text would look styled
   until the next open and then silently turn back to normal. Same plain-text treatment for both. */
function insertPlainText(text){
  const html = String(text || '').split(/\n{2,}/)
    .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('');
  if (!html) return;
  let ok = false;
  try { ok = document.execCommand('insertHTML', false, html); } catch (err) { ok = false; }
  if (!ok) insertHtmlByRange(html);       // execCommand needs focus; a drop can arrive without it
  scheduleSave();
}

function insertHtmlByRange(html){
  const sel = getSelection();
  const rng = sel.rangeCount ? sel.getRangeAt(0) : null;
  if (!rng || !docEl.contains(rng.startContainer)){
    docEl.insertAdjacentHTML('beforeend', html);
    return;
  }
  rng.deleteContents();
  const frag = rng.createContextualFragment(html);
  const last = frag.lastChild;
  rng.insertNode(frag);
  if (last){
    rng.setStartAfter(last);
    rng.collapse(true);
    sel.removeAllRanges();
    sel.addRange(rng);
  }
}
docEl.addEventListener('paste', e => {
  e.preventDefault();
  insertPlainText((e.clipboardData || window.clipboardData).getData('text/plain'));
});
docEl.addEventListener('drop', e => {
  e.preventDefault();                     // also stops a dropped .pdf from navigating this pane away
  const dt = e.dataTransfer;
  if (!dt) return;
  const text = dt.getData('text/plain');
  if (!text) return;                      // files go through 🖼 Image
  if (document.caretRangeFromPoint){
    const rng = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (rng && docEl.contains(rng.startContainer)){
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(rng);
    }
  }
  insertPlainText(text);
});

/* ---------- make the editor agree with the sanitiser ---------- */
/* The server keeps only a handful of inline properties (see writerdoc.STYLE_PROPS) and only the
   `math` class. Anything else — a colour, a font, `class="muted"` carried in from elsewhere — is
   visibly there until the next save, then gone, which reads as "the app greyed out my rows for no
   reason". Washing it out on open means what you see is what gets stored. */
const STYLE_KEEP = {
  'font-weight': ['bold', 'bolder', 'normal', '600', '700', '800', '900'],
  'font-style': ['italic', 'normal', 'oblique'],
  'text-decoration': ['underline', 'line-through', 'none'],
  'text-decoration-line': ['underline', 'line-through'],
  'text-align': ['left', 'right', 'center', 'justify'],
};

function scrubDocFormatting(root){
  for (const el of root.querySelectorAll('[class]')){
    if (el.classList.contains('math')) el.setAttribute('class', 'math');
    else el.removeAttribute('class');
  }
  for (const el of root.querySelectorAll('[style]')){
    const keep = [];
    for (const prop of [...el.style]){
      const allowed = STYLE_KEEP[prop];
      if (!allowed) continue;
      const v = (el.style.getPropertyValue(prop) || '').trim().toLowerCase();
      if (allowed.includes(v)) keep.push(`${prop}: ${v}`);
    }
    if (keep.length) el.setAttribute('style', keep.join('; '));
    else el.removeAttribute('style');
  }
}

/* ---------- images ---------- */
$('#btn-img').onclick = () => $('#imgfile').click();
$('#imgfile').onchange = async e => {
  const f = e.target.files[0];
  if (!f || !DRAFT) return;
  const fd = new FormData();
  fd.append('file', f);
  chip('uploading image…');
  try {
    const r = await fetch(`/api/drafts/${DRAFT}/images`, {method: 'POST', body: fd});
    if (!r.ok){ const j = await r.json().catch(() => ({})); throw new Error(j.detail || `HTTP ${r.status}`); }
    const {url} = await r.json();
    docEl.focus();
    insertFigure(url);
    scheduleSave();
    chip('image added');
  } catch (err){
    chip('image failed: ' + err.message, true);
  }
  e.target.value = '';
};


/* A <figure> must not be inserted INSIDE a <p> — the HTML parser hoists it out and the image is
   lost (observed: a figure with a caption and no <img>). Split the paragraph and insert the
   figure between the two halves instead. */
function insertFigure(url){
  const fig = document.createElement('figure');
  const img = document.createElement('img');
  img.src = url; img.alt = '';
  const cap = document.createElement('figcaption');
  cap.textContent = 'Caption…';
  fig.append(img, cap);

  const sel = getSelection();
  const rng = sel.rangeCount ? sel.getRangeAt(0) : null;
  if (!rng || !docEl.contains(rng.startContainer)){
    docEl.appendChild(fig);
    focusCaption(cap);
    return;
  }
  let host = rng.startContainer;
  if (host.nodeType === 3) host = host.parentNode;
  while (host && host.parentNode !== docEl) host = host.parentNode;

  if (!host || (host.tagName !== 'P' && host.tagName !== 'DIV')){
    (host ? host.parentNode : docEl).insertBefore(fig, host ? host.nextSibling : null);
    focusCaption(cap);
    return;
  }
  // split the text around the caret into a second paragraph
  const after = document.createRange();
  after.setStart(rng.startContainer, rng.startOffset);
  after.setEndAfter(host.lastChild || host);
  const tail = after.extractContents();
  const p2 = document.createElement('p');
  p2.appendChild(tail);
  host.parentNode.insertBefore(fig, host.nextSibling);
  if (p2.textContent.trim() || p2.querySelector('img')){
    host.parentNode.insertBefore(p2, fig.nextSibling);
  }
  focusCaption(cap);
}

function focusCaption(cap){
  const r = document.createRange();
  r.selectNodeContents(cap);
  const s = getSelection();
  s.removeAllRanges(); s.addRange(r);
}

/* ---------- equations (KaTeX) and the symbol palette ---------- */
/* Only LaTeX is stored. An equation is an atom:
     <span class="math" data-tex="…" data-display="0|1">source</span>
   KaTeX renders into it for display, and serializeHTML() strips that markup again before every save:
   keeping hundreds of KaTeX spans would bloat each save and freeze the equation at whatever KaTeX
   produced that day. The atom is contenteditable=false, so clicking it opens the equation box
   instead of trying to edit rendered glyphs. */

function renderMath(root){
  if (!window.katex) return;
  for (const el of root.querySelectorAll('.math[data-tex]')){
    const key = (el.dataset.display === '1' ? 'D|' : 'I|') + el.dataset.tex;
    if (el.dataset.rendered === key) continue;
    el.setAttribute('contenteditable', 'false');
    el.textContent = '';
    try {
      katex.render(el.dataset.tex || '', el, {
        displayMode: el.dataset.display === '1', throwOnError: false, strict: 'ignore',
        errorColor: '#e06c6c', trust: false,
      });
    } catch (err){
      el.textContent = el.dataset.tex || '';     // never lose the source if KaTeX is unhappy
    }
    el.dataset.rendered = key;
  }
}

function serializeHTML(){
  const clone = docEl.cloneNode(true);
  for (const m of clone.querySelectorAll('.math')){
    m.textContent = m.dataset.tex || '';
    m.removeAttribute('data-rendered');
  }
  return clone.innerHTML;
}

let eqEditing = null, eqRange = null, eqDisplay = false, eqTimer = null;

function setEqMode(display){
  eqDisplay = !!display;
  $('#eq-inline').classList.toggle('on', !eqDisplay);
  $('#eq-display').classList.toggle('on', eqDisplay);
  updateEqPreview();
}

function updateEqPreview(){
  const tex = $('#eqtex').value;
  const prev = $('#eqprev');
  prev.innerHTML = '';
  if (!tex.trim()){
    const p = document.createElement('span');
    p.className = 'muted';
    p.style.fontSize = '13px';
    p.textContent = 'Nothing yet — type LaTeX above.';
    prev.appendChild(p);
    return;
  }
  if (!window.katex){ prev.textContent = tex; return; }
  try {
    katex.render(tex, prev, {displayMode: eqDisplay, throwOnError: false, strict: 'ignore',
                             errorColor: '#e06c6c', trust: false});
  } catch (err){ prev.textContent = tex; }
}

function caretRangeInDoc(){
  const s = getSelection();
  if (s.rangeCount && docEl.contains(s.getRangeAt(0).startContainer)) return s.getRangeAt(0).cloneRange();
  return null;
}

function openEquation(el){
  eqEditing = el || null;
  eqDisplay = el ? el.dataset.display === '1' : eqDisplay;
  $('#eqtex').value = el ? (el.dataset.tex || '') : '';
  $('#eq-del').style.display = el ? '' : 'none';
  $('#eq-insert').textContent = el ? 'Update' : 'Insert';
  eqRange = el ? null : (caretRangeInDoc() || lastRange);   // where a NEW equation will land
  toggleSymbols(false);
  $('#eqbox').classList.add('on');
  setEqMode(eqDisplay);
  const ta = $('#eqtex');
  ta.focus();
  ta.select();                                  // editing an existing equation: retype or tweak
}

function closeEquation(){
  $('#eqbox').classList.remove('on');
  eqEditing = null;
  eqRange = null;
}

function placeNode(node, range){
  const sel = getSelection();
  const rng = range && docEl.contains(range.startContainer) ? range : null;
  if (rng){
    rng.deleteContents();
    rng.insertNode(node);
    rng.setStartAfter(node);
    rng.collapse(true);
    sel.removeAllRanges();
    sel.addRange(rng);
  } else {
    docEl.appendChild(node);
    const end = document.createRange();
    end.selectNodeContents(docEl);
    end.collapse(false);
    sel.removeAllRanges();
    sel.addRange(end);
  }
}

function commitEquation(){
  const tex = $('#eqtex').value.trim();
  const editing = eqEditing;
  if (!tex){ $('#eqtex').focus(); chip('type the equation first', true); return; }
  if (editing){
    editing.dataset.tex = tex;
    editing.dataset.display = eqDisplay ? '1' : '0';
    editing.removeAttribute('data-rendered');
    renderMath(docEl);
    docEl.focus();
  } else {
    const span = document.createElement('span');
    span.className = 'math';
    span.dataset.tex = tex;
    span.dataset.display = eqDisplay ? '1' : '0';
    span.setAttribute('contenteditable', 'false');
    span.textContent = tex;
    placeNode(span, eqRange);
    renderMath(docEl);
  }
  closeEquation();
  scheduleSave();
  chip(editing ? 'equation updated' : 'equation inserted');
}

function deleteEquation(){
  if (!eqEditing) return;
  eqEditing.remove();
  closeEquation();
  docEl.focus();
  scheduleSave();
  chip('equation removed');
}

$('#btn-eq').onmousedown = e => e.preventDefault();     // keep the caret in the document
$('#btn-eq').onclick = () => { rememberRange(); openEquation(null); };
$('#eq-inline').onclick = () => setEqMode(false);
$('#eq-display').onclick = () => setEqMode(true);
$('#eq-insert').onclick = commitEquation;
$('#eq-cancel').onclick = closeEquation;
$('#eq-del').onclick = deleteEquation;
$('#eqtex').placeholder = String.raw`\frac{dN}{dt} = rN\left(1-\frac{N}{K}\right)`;
$('#eqtex').oninput = () => { clearTimeout(eqTimer); eqTimer = setTimeout(updateEqPreview, 120); };
$('#eqtex').onkeydown = e => {
  if (e.key === 'Escape'){ e.preventDefault(); closeEquation(); return; }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)){ e.preventDefault(); commitEquation(); }
};

/* clicking an equation edits it — the atom swallows ordinary caret placement by design */
docEl.addEventListener('click', ev => {
  const m = ev.target.closest ? ev.target.closest('.math[data-tex]') : null;
  if (!m) return;
  ev.preventDefault();
  ev.stopPropagation();
  openEquation(m);
}, true);

/* LaTeX fragments worth one click: the caret lands where the @ is */
const EQ_SNIPPETS = [
  ['a/b', String.raw`\frac{@}{}`],
  ['√', String.raw`\sqrt{@}`],
  ['xⁿ', String.raw`^{@}`],
  ['xₙ', String.raw`_{@}`],
  ['∑', String.raw`\sum_{i=1}^{n} @`],
  ['∏', String.raw`\prod_{i=1}^{n} @`],
  ['∫', String.raw`\int_{a}^{b} @ \, dx`],
  ['∂', String.raw`\frac{\partial @}{\partial x}`],
  ['lim', String.raw`\lim_{x \to 0} @`],
  ['( )', String.raw`\left( @ \right)`],
  ['[ ]', String.raw`\left[ @ \right]`],
  ['|x|', String.raw`\left| @ \right|`],
  ['vec', String.raw`\vec{@}`],
  ['bar', String.raw`\bar{@}`],
  ['hat', String.raw`\hat{@}`],
  ['text', String.raw`\text{@}`],
  ['matrix', String.raw`\begin{pmatrix} a & b \\ c & d \end{pmatrix}`],
  ['cases', String.raw`\begin{cases} @ & x > 0 \\ 0 & \text{otherwise} \end{cases}`],
  ['aligned', String.raw`\begin{aligned} a &= b \\ c &= d \end{aligned}`],
];

function insertSnippet(tmpl){
  const ta = $('#eqtex');
  const at = tmpl.indexOf('@');
  const text = tmpl.replace('@', '');
  const s = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
  const e = ta.selectionEnd == null ? s : ta.selectionEnd;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  const pos = s + (at >= 0 ? at : text.length);
  ta.focus();
  ta.setSelectionRange(pos, pos);
  updateEqPreview();
}
for (const [label, tmpl] of EQ_SNIPPETS){
  const b = document.createElement('button');
  b.textContent = label;
  b.title = tmpl.replace('@', '');
  b.onmousedown = e => e.preventDefault();       // keep the textarea's selection
  b.onclick = () => insertSnippet(tmpl);
  $('#eqsnips').appendChild(b);
}

/* prose symbols: Greek, operators, arrows, marks, sub/superscripts */
const SYM_GROUPS = [
  ['Greek', [...'αβγδεζηθικλμνξοπρστυφχψωΔΓΘΛΞΠΣΥΦΨΩ']],
  ['Operators', ['±', '×', '÷', '·', '⋅', '∗', '≈', '≠', '≤', '≥', '≪', '≫', '≡', '∼', '∝',
    '∞', '∂', '∇', '∆', '∑', '∏', '∫', '∬', '√', '⌈', '⌉', '⌊', '⌋', '∈', '∉', '⊂', '⊃',
    '⊆', '⊇', '∪', '∩', '∅', '¬', '∧', '∨', '∀', '∃', '∄', '∴', '∵']],
  ['Arrows', ['→', '←', '↔', '⇒', '⇐', '⇔', '↦', '↑', '↓', '↕', '⇌', '⇋', '↗', '↘', '↖', '↙']],
  ['Marks', ['°', 'µ', 'ℓ', 'Å', '†', '‡', '§', '¶', '‰', '′', '″', '½', '¼', '¾', '…', '−', '–', '—']],
  ['Sub/superscript', [...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎']],
];

(function buildPalette(){
  const box = $('#symbox');
  for (const [label, chars] of SYM_GROUPS){
    const wrap = document.createElement('div');
    const head = document.createElement('div');
    head.className = 'glabel';
    head.textContent = label;
    const row = document.createElement('div');
    row.className = 'row';
    for (const ch of chars){
      const b = document.createElement('button');
      b.textContent = ch;
      b.title = 'insert ' + ch;
      b.onmousedown = e => e.preventDefault();
      b.onclick = () => insertAtCaret(ch);
      row.appendChild(b);
    }
    wrap.append(head, row);
    box.appendChild(wrap);
  }
})();

function insertAtCaret(text){
  docEl.focus();
  const sel = getSelection();
  if (lastRange && (!sel.rangeCount || !docEl.contains(sel.getRangeAt(0).startContainer))){
    sel.removeAllRanges();
    sel.addRange(lastRange);
  }
  let ok = false;
  try { ok = document.execCommand('insertText', false, text); } catch (err) { ok = false; }
  if (!ok && sel.rangeCount){
    const rng = sel.getRangeAt(0);
    rng.deleteContents();
    rng.insertNode(document.createTextNode(text));
    rng.collapse(false);
  }
  rememberRange();
  scheduleSave();
}

function toggleSymbols(force){
  const box = $('#symbox'), btn = $('#btn-sym');
  const on = force === undefined ? !box.classList.contains('on') : !!force;
  box.classList.toggle('on', on);
  btn.classList.toggle('on', on);
  if (on){
    const r = $('#toolbar').getBoundingClientRect();
    box.style.top = Math.min(r.bottom + 4, window.innerHeight - 140) + 'px';
  }
}
$('#btn-sym').onmousedown = e => e.preventDefault();
$('#btn-sym').onclick = () => { rememberRange(); toggleSymbols(); };
document.addEventListener('pointerdown', ev => {
  const box = $('#symbox');
  if (!box.classList.contains('on')) return;
  if (box.contains(ev.target) || ev.target.closest('#btn-sym')) return;
  toggleSymbols(false);
}, true);
document.addEventListener('keydown', ev => {
  if (ev.key !== 'Escape') return;
  if ($('#symbox').classList.contains('on')) toggleSymbols(false);
  if ($('#eqbox').classList.contains('on')) closeEquation();
});

/* ---------- links ---------- */
function normaliseUrl(raw){
  const v = (raw || '').trim();
  if (!v) return '';
  if (/^(https?:|mailto:|#)/i.test(v)) return v;
  return 'https://' + v;
}

function linkAtCaret(){
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  let node = sel.getRangeAt(0).startContainer;
  if (node.nodeType === 3) node = node.parentNode;
  return node && node.closest ? node.closest('#doc a[href]') : null;
}

$('#btn-link').onclick = () => {
  const existing = linkAtCaret();
  const answer = prompt(existing ? 'Link URL (leave empty to remove the link):' : 'Link URL:',
                        existing ? existing.getAttribute('href') : 'https://');
  if (answer === null) return;
  const url = normaliseUrl(answer);
  if (existing){
    if (!url){
      const a = existing;
      while (a.firstChild) a.parentNode.insertBefore(a.firstChild, a);
      a.remove();
    } else {
      existing.setAttribute('href', url);
    }
  } else {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed){
      chip('select the words to link first', true);
      return;
    }
    document.execCommand('createLink', false, url);
    for (const a of docEl.querySelectorAll('a[href]')) a.title = 'Ctrl+click to open ' + a.getAttribute('href');
  }
  scheduleSave();
  chip('link saved');
};

$('#btn-openlink').onclick = () => {
  const a = linkAtCaret();
  if (!a){ chip('cursor is not inside a link', true); return; }
  window.open(a.getAttribute('href'), '_blank', 'noopener');
};

/* A contenteditable swallows clicks on <a>, so navigation has to be explicit: Ctrl (or Cmd) + click.
   Plain click keeps placing the caret so the text stays editable. */
docEl.addEventListener('click', (ev) => {
  const a = ev.target.closest ? ev.target.closest('#doc a[href]') : null;
  if (!a) return;
  if (ev.ctrlKey || ev.metaKey){
    ev.preventDefault();
    ev.stopPropagation();
    window.open(a.getAttribute('href'), '_blank', 'noopener');
  }
}, true);

function labelLinks(){
  for (const a of docEl.querySelectorAll('a[href]')){
    a.title = 'Ctrl+click to open ' + a.getAttribute('href');
  }
}

/* ---------- import .docx ---------- */
$('#btn-import').onclick = () => $('#docxfile').click();
$('#docxfile').onchange = async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';                       // picking the same file twice must still fire
  if (!f) return;
  chip('importing…');
  const fd = new FormData();
  fd.append('file', f, f.name);
  try {
    const r = await fetch('/api/drafts/import', {method: 'POST', body: fd});
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || 'import failed');
    await loadDocs();
    await openDraft(d.id);
    const s = d.stats || {};
    chip(`imported ${s.paragraphs||0}¶ · ${s.headings||0} headings · ${s.tables||0} tables · ${s.images||0} images`);
  } catch (e){ chip('import failed: ' + e.message, true); }
};

/* ---------- citations ---------- */
let lastRange = null;
docEl.addEventListener('mouseup', rememberRange);
docEl.addEventListener('keyup', rememberRange);
function rememberRange(){
  const s = getSelection();
  if (s.rangeCount && docEl.contains(s.anchorNode)) lastRange = s.getRangeAt(0).cloneRange();
}
function surname(authors){
  // "Abbott NJ" → "Abbott"; "S.J. Lee" → "Lee"; "van den Berg" → "van den Berg"; "Smith, J." → "Smith"
  const first = (authors || '').split(',')[0].trim();
  const toks = first.split(/\s+/).filter(Boolean);
  while (toks.length > 1 && /^[A-Z]{1,3}\.?$/.test(toks[toks.length - 1])) toks.pop();   // trailing initials
  while (toks.length > 1 && /^(?:[A-Z]\.){1,3}$/.test(toks[0])) toks.shift();            // leading initials
  if (toks.length === 1 && /^(?:[A-Z]\.){1,3}$/.test(toks[0])) return first;
  return toks.join(' ') || first;
}
function citeText(c){
  if (citeStyle === 'numeric') return '';           // filled by renumber()
  if (c.authors) return `(${surname(c.authors)}${(c.authors.split(',').length > 1) ? ' et al.' : ''}, ${c.year || 'n.d.'})`;
  if (c.title) return `(${c.title.slice(0, 40)}, ${c.year || 'n.d.'})`;
  return `(${(c.raw || 'reference').slice(0, 40)}, ${c.year || 'n.d.'})`;
}
$('#btn-style').onclick = () => {
  citeStyle = citeStyle === 'author-year' ? 'numeric' : 'author-year';
  localStorage.setItem('wr-cite-style', citeStyle);
  $('#btn-style').textContent = citeStyle === 'author-year' ? '(Author, year)' : '[1] numeric';
  renumber();
  scheduleSave();
};
function renumber(){
  const cites = [...docEl.querySelectorAll('cite')];
  cites.forEach((c, i) => {
    if (citeStyle === 'numeric'){
      c.textContent = `[${i + 1}]`;
    } else {
      const authors = c.dataset.authors || '';
      const year = c.dataset.year || '';
      const title = c.dataset.title || '';
      if (authors){
        c.textContent = `(${surname(authors)}${authors.split(',').length > 1 ? ' et al.' : ''}, ${year || 'n.d.'})`;
      } else {
        c.textContent = `(${title.slice(0, 40)}, ${year || 'n.d.'})`;
      }
    }
    c.dataset.style = citeStyle;
  });
}

$('#btn-cite').onclick = async () => {
  rememberRange();
  const box = $('#citebox');
  box.style.display = box.style.display === 'flex' ? 'none' : 'flex';
  if (box.style.display === 'flex'){ $('#citeq').focus(); await searchCitations(''); }
};
$('#citeq').oninput = e => searchCitations(e.target.value);
async function searchCitations(q){
  const rows = await api(`/api/citations?q=${encodeURIComponent(q)}&limit=40`);
  const box = $('#citeresults');
  box.innerHTML = '';
  for (const r of rows){
    const el = document.createElement('div');
    el.className = 'ci';
    const head = r.authors ? `${surname(r.authors)} ${r.year || ''}`.trim()
                          : (r.title || '').slice(0, 50);
    // untitled references (Elsevier numeric style) are identifiable only by their raw string,
    // so show it wrapped in full instead of a truncated title that is often empty
    const detail = r.raw || r.title || r.source || '';
    el.innerHTML = `<div><b>${escapeHtml(head)}</b>
        ${r.doi ? `<span class="muted" style="font-size:11px">· ${escapeHtml(r.doi)}</span>` : ''}</div>
      <div style="font-size:11.5px;line-height:1.4;margin-top:3px">${escapeHtml(detail.slice(0, 300))}</div>
      ${r.source ? `<div class="muted" style="font-size:10.5px;margin-top:2px">cited in: ${escapeHtml(r.source.slice(0, 60))}</div>` : ''}`;
    el.onclick = () => insertCitation(r);
    box.appendChild(el);
  }
  if (!rows.length) box.innerHTML = '<div class="ci muted">No matches — extract references on some papers first.</div>';
}
function insertCitation(r){
  docEl.focus();
  const sel = getSelection();
  if (lastRange){ sel.removeAllRanges(); sel.addRange(lastRange); }
  const span = document.createElement('cite');
  span.dataset.ref = r.ref_id || '';
  span.dataset.work = r.work_id || '';
  span.dataset.authors = r.authors || '';
  span.dataset.year = r.year || '';
  span.dataset.title = r.title || '';
  span.dataset.raw = r.raw || '';
  if (r.raw) span.title = r.raw;          // hover shows what the citation actually refers to
  span.dataset.style = citeStyle;
  span.textContent = citeStyle === 'numeric' ? '[1]' : citeText(r);
  const rng = sel.rangeCount ? sel.getRangeAt(0) : null;
  if (rng){
    rng.deleteContents();
    rng.insertNode(span);
    rng.setStartAfter(span); rng.collapse(true);
    sel.removeAllRanges(); sel.addRange(rng);
  } else {
    docEl.appendChild(span);
  }
  renumber();
  $('#citebox').style.display = 'none';
  scheduleSave();
}

/* ---------- bibliography ---------- */
$('#btn-bib').onclick = async () => {
  const ids = [...new Set([...docEl.querySelectorAll('cite')]
    .map(c => c.dataset.ref).filter(Boolean))];
  const rows = ids.length ? await api(`/api/refs?ids=${ids.join(',')}`) : [];
  const byId = Object.fromEntries(rows.map(r => [String(r.id), r]));
  const entries = [...new Set([...docEl.querySelectorAll('cite')].map(c => {
    const r = byId[c.dataset.ref];
    if (r) return `${r.raw}${r.doi ? ' https://doi.org/' + r.doi : ''}`;
    return `${c.dataset.authors || c.dataset.title || 'reference'}`;
  }))].sort();
  docEl.querySelectorAll('[data-generated="bib"]').forEach(n => n.remove());
  const h = document.createElement('h2');
  h.textContent = 'References';
  h.dataset.generated = 'bib';
  const ul = document.createElement('ul');
  ul.dataset.generated = 'bib';
  entries.forEach(e => { const li = document.createElement('li'); li.textContent = e; ul.appendChild(li); });
  docEl.append(h, ul);
  scheduleSave();
  chip(`${entries.length} references listed`);
};

/* ---------- checks: flags only, never replacement prose ---------- */
const HEDGES = /\b(may|might|could|seems?|appears?|suggests?|possibly|likely|perhaps|presumably)\b/gi;
const WEASEL = /\b(very|quite|rather|significant|importantly|novel|robust|clearly|obviously)\b/gi;
const PASSIVE = /\b(is|are|was|were|be|been|being)\s+(\w+ed|\w+en)\b/gi;

function textNodesWords(){
  // [{word, start}] over the editor's text, for issue → selection mapping
  const out = [];
  let i = 0;
  (function walk(node){
    if (node.nodeType === 3){
      const parts = node.nodeValue.split(/(\s+)/);
      for (const p of parts){
        if (!/\s/.test(p) && p) out.push({word: p, node, index: i, offset: 0});
        i += p.length;
      }
    } else if (node.nodeType === 1) { for (const c of node.childNodes) walk(c); }
  })(docEl);
  return out;
}

function analyse(){
  const text = docEl.innerText || '';
  const issues = [];
  const paras = text.split(/\n+/).filter(p => p.trim());
  let pIdx = 0;
  for (const p of paras){
    pIdx++;
    const words = p.split(/\s+/).filter(Boolean);
    if (words.length > 40) issues.push({k: 'long sentence', d: `${words.length} words: “${p.slice(0, 60)}…”`, p: pIdx});
    const passive = p.match(PASSIVE) || [];
    if (passive.length) issues.push({k: 'passive voice', d: `${passive.length}× in paragraph ${pIdx}: ${passive.slice(0, 3).join(', ')}`, p: pIdx});
    const hedges = p.match(HEDGES) || [];
    if (hedges.length >= 2) issues.push({k: 'hedging', d: `${hedges.length}× (${[...new Set(hedges.map(h => h.toLowerCase()))].join(', ')})`, p: pIdx});
    const weasel = p.match(WEASEL) || [];
    if (weasel.length >= 2) issues.push({k: 'weasel words', d: `${[...new Set(weasel.map(w => w.toLowerCase()))].join(', ')}`, p: pIdx});
    const counts = {};
    for (const w of words.map(w => w.toLowerCase().replace(/[^a-z-]/g, ''))){
      if (w.length < 4 || ['that', 'with', 'this', 'these', 'were', 'have', 'from', 'which'].includes(w)) continue;
      counts[w] = (counts[w] || 0) + 1;
    }
    const reps = Object.entries(counts).filter(([, n]) => n >= 4);
    if (reps.length) issues.push({k: 'repeated word', d: reps.map(([w, n]) => `${w} ×${n}`).join(', '), p: pIdx});
  }
  const allWords = text.split(/\s+/).filter(Boolean);
  const ly = allWords.filter(w => /ly$/i.test(w)).length;
  if (allWords.length > 80 && ly / allWords.length > 0.06)
    issues.push({k: 'adverb density', d: `${Math.round(100 * ly / allWords.length)}% -ly words`});
  const stems = {};
  for (const w of allWords.map(x => x.toLowerCase().replace(/[^a-z]/g, ''))){
    if (w.length < 6) continue;
    const stem = w.replace(/i[sz]ation$/, 'iz').replace(/isation$/, 'iz').replace(/ization$/, 'iz')
                  .replace(/[sz]e$/, 'z').replace(/e$/, '');
    stems[stem] = stems[stem] || new Set();
    stems[stem].add(w);
  }
  for (const [stem, set] of Object.entries(stems)){
    if (set.size > 1 && stem.length > 5)
      issues.push({k: 'inconsistent spelling', d: [...set].join(' / ')});
  }
  return issues;
}

$('#btn-check').onclick = () => {
  const issues = analyse();
  const box = $('#issues');
  box.innerHTML = '';
  if (!issues.length){
    box.innerHTML = '<div class="muted">Nothing flagged. (Checks are mechanical: they cannot judge whether the argument is right.)</div>';
    box.style.display = 'block';
    return;
  }
  box.innerHTML = `<div class="muted" style="margin-bottom:6px">${issues.length} flag(s) — what to look at, not what to write.</div>`;
  for (const it of issues){
    const el = document.createElement('div');
    el.className = 'iss';
    el.innerHTML = `<b>${it.k}</b> — ${escapeHtml(it.d)}`;
    box.appendChild(el);
  }
  box.style.display = 'block';
};
function hideIssues(){ $('#issues').style.display = 'none'; }

/* ---------- export ---------- */
$('#btn-export').onclick = async () => {
  if (!DRAFT) return;
  await flush();
  try {
    const r = await jpost(`/api/drafts/${DRAFT}/export`, {});
    chip(`exported → ${r.markdown}`, false);
    $('#path').textContent = r.markdown;
  } catch (e){ chip('export failed', true); }
};

/* ---------- helpers ---------- */
function countWords(t){ return (t || '').split(/\s+/).filter(Boolean).length; }
function escapeHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
}

/* ---------- embed mode (reader's Write tab) ---------- */
const EMBED = new URLSearchParams(location.search).get('embed') === '1';
if (EMBED) document.body.classList.add('embed');

/* ---------- boot ---------- */
(async () => {
  $('#btn-style').textContent = citeStyle === 'author-year' ? '(Author, year)' : '[1] numeric';
  await loadDocs();
  const qid = new URLSearchParams(location.search).get('id');
  if (qid){
    // an explicit id wins even when the document is not in this list — scratch pads (kind='scratch')
    // are deliberately excluded from `docs`, and resolving the id against the list silently opened
    // the first unrelated document instead of the pad.
    await openDraft(parseInt(qid, 10));
  } else {
    const last = localStorage.getItem('wr-last');
    if (last && docs.some(d => String(d.id) === String(last))) await openDraft(parseInt(last));
    else if (docs.length) await openDraft(docs[0].id);
  }
  if (!qid && !docs.length){
    const d = await jpost('/api/drafts', {title: 'Untitled document'});
    await loadDocs(); await openDraft(d.id);
  }
  addEventListener('beforeunload', () => { if (dirty) flush(); });
})();
