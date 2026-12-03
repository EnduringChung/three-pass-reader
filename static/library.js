/* Library page: paper list, favourites, and project (folder) grouping.
 *
 * Projects are many-to-many — one paper can belong to several — so the filter is a strip of tabs
 * ("All papers" / one per project / "Unfiled") and each row carries its own 🏷 picker. Filing several
 * papers at once goes through Select mode, which exists because the archive is 245 papers deep.
 */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let papers = [];
let projects = [];
let activeProject = null;   // null = all papers, 0 = unfiled, else project id
let starredOnly = false;
let selectMode = false;
const selected = new Set();

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.style.display = 'none'; }, 2500);
}

async function jget(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status));
  return j;
}

async function load() {
  try {
    const [ps, pr, rt] = await Promise.all([
      jget('/api/papers'), jget('/api/projects'), jget('/api/roots')]);
    papers = ps;
    projects = pr.projects || [];
    const live = new Set(papers.map(p => p.id));
    for (const id of [...selected]) if (!live.has(id)) selected.delete(id);
    if (activeProject > 0 && !projects.some(p => p.id === activeProject)) activeProject = null;
    render();
    $('#roots-line').innerHTML = 'Watching: ' + (rt.roots || []).map(x => `<code>${esc(x)}</code>`).join(' · ')
      + ` · uploads → <code>${esc(rt.import_dir)}</code>`;
  } catch (e) {
    toast('Could not load the library: ' + e.message);
  }
}

/* ---------- filtering ---------- */

function visible() {
  const f = $('#filter').value.trim().toLowerCase();
  return papers.filter(p => {
    if (f && !(p.title || '').toLowerCase().includes(f)) return false;
    if (starredOnly && !p.starred) return false;
    if (activeProject === 0 && p.projects.length) return false;
    if (activeProject > 0 && !p.projects.some(x => x.id === activeProject)) return false;
    return true;
  });
}

function projectName(id) {
  const p = projects.find(x => x.id === id);
  return p ? p.name : '';
}

/* ---------- project strip ---------- */

function ptab(name, n, id, manage) {
  const b = document.createElement('button');
  b.className = 'ptab' + (activeProject === id ? ' on' : '');
  b.dataset.proj = id === null ? 'all' : String(id);
  b.title = id === null ? 'No project filter' : (id === 0 ? 'Papers with no project' : name);
  const nm = document.createElement('span');
  nm.className = 'pname';
  nm.textContent = name;
  const cnt = document.createElement('span');
  cnt.className = 'pcount';
  cnt.textContent = n;
  b.append(nm, cnt);
  b.onclick = e => {
    if (e.target.closest('.pmenu')) return;
    activeProject = id;
    render();
  };
  if (manage) {
    const menu = document.createElement('span');
    menu.className = 'pmenu';
    menu.textContent = '⋯';
    menu.title = 'rename or delete this project';
    menu.onclick = e => { e.stopPropagation(); projectMenu(menu, id); };
    b.appendChild(menu);
  }
  return b;
}

function renderStrip() {
  const el = $('#projstrip');
  el.innerHTML = '';
  const unfiled = papers.filter(p => !p.projects.length).length;
  el.appendChild(ptab('All papers', papers.length, null));
  for (const pr of projects) {
    const n = papers.filter(p => p.projects.some(x => x.id === pr.id)).length;
    el.appendChild(ptab(pr.name, n, pr.id, true));
  }
  el.appendChild(ptab('Unfiled', unfiled, 0));
  const add = document.createElement('button');
  add.className = 'ptab add';
  add.textContent = '＋ Project';
  add.title = 'create a project';
  add.onclick = newProject;
  el.appendChild(add);
}

/* ---------- small menu for rename / delete ---------- */

function closeMenu() {
  const m = document.querySelector('.pp-menu');
  if (m) m.remove();
  document.removeEventListener('pointerdown', outsideMenu, true);
  document.removeEventListener('keydown', escMenu, true);
}
function outsideMenu(e) {
  const m = document.querySelector('.pp-menu');
  if (m && !m.contains(e.target)) closeMenu();
}
function escMenu(e) { if (e.key === 'Escape') closeMenu(); }

function miniMenu(anchor, items) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'projpop pp-menu';
  for (const it of items) {
    const b = document.createElement('button');
    b.className = 'pp-item' + (it.danger ? ' danger' : '');
    b.textContent = it.label;
    b.onclick = () => { closeMenu(); it.run(); };
    m.appendChild(b);
  }
  document.body.appendChild(m);
  const a = anchor.getBoundingClientRect();
  const w = m.offsetWidth;
  m.style.left = Math.max(8, Math.min(a.left, window.innerWidth - w - 8)) + 'px';
  m.style.top = (a.bottom + 6) + 'px';
  setTimeout(() => {
    document.addEventListener('pointerdown', outsideMenu, true);
    document.addEventListener('keydown', escMenu, true);
  }, 0);
}

function projectMenu(anchor, id) {
  miniMenu(anchor, [
    {
      label: '✎ Rename', run: async () => {
        const cur = projectName(id);
        const name = prompt('Rename project', cur);
        if (name === null || !name.trim() || name.trim() === cur) return;
        try {
          const r = await fetch(`/api/projects/${id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: name.trim() })
          });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status));
          await load();
        } catch (e) { toast('Could not rename: ' + e.message); }
      }
    },
    {
      label: '🗑 Delete', danger: true, run: async () => {
        const cur = projectName(id);
        if (!confirm(`Delete the project “${cur}”?\n\nThe papers, notes and passes stay in the library — only the grouping is removed.`))
          return;
        try {
          const r = await fetch(`/api/projects/${id}`, { method: 'DELETE' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          if (activeProject === id) activeProject = null;
          await load();
          toast('Project deleted');
        } catch (e) { toast('Could not delete: ' + e.message); }
      }
    },
  ]);
}

async function newProject() {
  const name = prompt('Name of the new project');
  if (!name || !name.trim()) return;
  try {
    const r = await fetch('/api/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim() })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status));
    if (!j.created) toast('That project already exists — showing it');
    activeProject = j.id;
    await load();
  } catch (e) { toast('Could not create project: ' + e.message); }
}

/* ---------- rows ---------- */

function row(p) {
  const d = document.createElement('div');
  d.className = 'paper' + (p.starred ? ' is-starred' : '') + (selected.has(p.id) ? ' is-selected' : '');

  if (selectMode) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'selbox';
    cb.checked = selected.has(p.id);
    cb.title = 'select this paper';
    cb.onchange = () => {
      if (cb.checked) selected.add(p.id); else selected.delete(p.id);
      d.classList.toggle('is-selected', cb.checked);
      renderBulk();
    };
    d.appendChild(cb);
  }

  const star = document.createElement('button');
  star.className = 'star' + (p.starred ? ' on' : '');
  star.textContent = p.starred ? '★' : '☆';
  star.title = p.starred ? 'remove from favourites' : 'add to favourites';
  star.setAttribute('aria-pressed', p.starred ? 'true' : 'false');
  star.onclick = ev => { ev.stopPropagation(); toggleStar(p, star); };
  d.appendChild(star);

  const t = document.createElement('div');
  t.className = 't';
  const a = document.createElement('a');
  a.href = `/reader?work=${p.id}`;
  a.textContent = p.title;
  t.appendChild(a);

  const meta = document.createElement('div');
  meta.className = 'muted pdots';
  const dots = ['pass1_done', 'pass2_done', 'pass3_done'].map(k => p[k] ? '●' : '○').join(' ');
  meta.appendChild(document.createTextNode(dots + ' '));
  if (p.verdict) {
    const c = document.createElement('span');
    c.className = 'chip ' + p.verdict;
    c.textContent = p.verdict;
    meta.appendChild(c);
  }
  for (const pr of p.projects) {
    const c = document.createElement('span');
    c.className = 'pchip';
    c.textContent = pr.name;
    c.title = 'show only this project';
    c.onclick = e => { e.stopPropagation(); activeProject = pr.id; render(); };
    meta.appendChild(c);
  }
  t.appendChild(meta);
  d.appendChild(t);

  const tag = document.createElement('button');
  tag.className = 'tagbtn';
  tag.textContent = '🏷';
  tag.title = 'projects for this paper';
  tag.onclick = ev => {
    ev.stopPropagation();
    ProjectPicker.open(tag, p.id, p.projects.map(x => x.id), {
      toast,
      onSaved: () => load(),          // chips and counts come from the server, never a guess
    });
  };
  d.appendChild(tag);

  const open = document.createElement('button');
  open.textContent = 'Open';
  open.onclick = () => { location = `/reader?work=${p.id}`; };
  d.appendChild(open);
  return d;
}

function emptyMessage() {
  if (starredOnly) return 'No favourites yet — click the ☆ next to a title.';
  if (activeProject === 0) return 'Every paper is filed in a project.';
  if (activeProject > 0) return `No papers in “${esc(projectName(activeProject))}” yet — open a paper and use 🏷, or Select several here.`;
  return 'No matches.';
}

function render() {
  renderStrip();
  const el = $('#list');
  el.innerHTML = '';
  const rows = visible();
  for (const p of rows) el.appendChild(row(p));
  if (!rows.length) el.innerHTML = '<p class="muted">' + emptyMessage() + '</p>';
  const scope = activeProject === null ? 'All papers'
    : (activeProject === 0 ? 'Unfiled' : projectName(activeProject));
  $('#count').textContent = `${rows.length}${rows.length !== papers.length ? ' of ' + papers.length : ''} · ${scope}`;
  renderBulk();
}

/* ---------- select mode / bulk filing ---------- */

function renderBulk() {
  const bar = $('#bulkbar');
  bar.hidden = !selectMode;
  document.body.classList.toggle('selecting', selectMode);
  $('#btn-select').classList.toggle('on', selectMode);
  $('#btn-select').textContent = selectMode ? '☑ Selecting' : '☑ Select';
  if (!selectMode) return;
  $('#bulkcount').textContent = selected.size ? `${selected.size} selected` : 'Tick papers, or select all shown';
  const sel = $('#bulkproj');
  const keep = sel.value;
  sel.innerHTML = '';
  const o0 = document.createElement('option');
  o0.value = '';
  o0.textContent = projects.length ? 'Add to project…' : 'No projects yet';
  sel.appendChild(o0);
  for (const pr of projects) {
    const o = document.createElement('option');
    o.value = pr.id;
    o.textContent = pr.name;
    sel.appendChild(o);
  }
  if (keep) sel.value = keep;
  sel.onchange = () => { $('#bulkadd').disabled = !(selected.size && sel.value); };
  $('#bulkadd').disabled = !(selected.size && sel.value);
}

async function bulkAdd() {
  const pid = Number($('#bulkproj').value);
  if (!pid || !selected.size) return;
  try {
    const r = await fetch(`/api/projects/${pid}/works`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ work_ids: [...selected] })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status));
    toast(`Filed ${j.added} paper${j.added === 1 ? '' : 's'} into “${projectName(pid)}”`);
    selected.clear();
    await load();
  } catch (e) { toast('Could not file: ' + e.message); }
}

/* ---------- favourites ---------- */

async function toggleStar(p, btn) {
  const want = !p.starred;
  btn.disabled = true;
  btn.textContent = want ? '★' : '☆';
  btn.classList.toggle('on', want);
  try {
    const r = await fetch(`/api/works/${p.id}/star`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ starred: want })
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    p.starred = (await r.json()).starred;
    toast(p.starred ? 'Added to favourites' : 'Removed from favourites');
    render();
  } catch (e) {
    btn.textContent = p.starred ? '★' : '☆';
    btn.classList.toggle('on', !!p.starred);
    toast('Could not save the star: ' + e.message);
  } finally {
    btn.disabled = false;
  }
}

/* ---------- toolbar ---------- */

$('#filter').oninput = render;

$('#btn-starred').onclick = () => {
  starredOnly = !starredOnly;
  $('#btn-starred').classList.toggle('on', starredOnly);
  $('#btn-starred').textContent = starredOnly ? '★ Starred' : '☆ Starred';
  render();
};

$('#btn-select').onclick = () => {
  selectMode = !selectMode;
  if (!selectMode) selected.clear();
  render();
};
$('#bulkadd').onclick = bulkAdd;
$('#bulkclear').onclick = () => { selected.clear(); render(); };
$('#bulkall').onclick = () => {
  for (const p of visible()) selected.add(p.id);
  render();
};

$('#btn-rescan').onclick = async () => {
  toast('Rescanning…');
  await fetch('/api/rescan', { method: 'POST' });
  await load();
  toast('Library up to date');
};

$('#btn-backup').onclick = async () => {
  toast('Backing up…');
  try {
    const res = await fetch('/api/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json();
    toast('Backup: ' + j.path + '  (' + Math.round(j.bytes / 1e6) + ' MB)');
  } catch (e) { toast('Backup failed: ' + e.message); }
};

$('#btn-import').onclick = () => {
  const r = $('#add-root-row'), d = $('#dropzone');
  r.style.display = r.style.display === 'flex' ? 'none' : 'flex';
  d.style.display = d.style.display === 'block' ? 'none' : 'block';
};

$('#btn-add-root').onclick = async () => {
  const path = $('#root-path').value.trim();
  if (!path) return;
  const res = await fetch('/api/roots', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path })
  });
  if (!res.ok) { toast((await res.json()).detail || 'Not a folder'); return; }
  toast('Folder added');
  await load();
};

async function uploadFiles(files) {
  if (!files.length) return;
  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  toast(`Uploading ${files.length}…`);
  const res = await fetch('/api/upload', { method: 'POST', body: fd });
  const j = await res.json();
  toast(`Imported: ${(j.saved || []).join(', ') || 'nothing'}`);
  await load();
}

const dz = $('#dropzone');
dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
dz.ondragleave = () => dz.classList.remove('over');
dz.ondrop = e => { e.preventDefault(); dz.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); };
$('#file-input').onchange = e => uploadFiles([...e.target.files]);

/* deep link: /?project=12 (e.g. from a chip in the reader) */
const wanted = Number(new URLSearchParams(location.search).get('project'));
if (wanted) activeProject = wanted;

load();
