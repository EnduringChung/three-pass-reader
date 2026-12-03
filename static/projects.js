/* Projects (folders for papers) — shared by the library page and the reader.
 *
 * One paper may sit in several projects, so the picker is a checkbox list, not a dropdown:
 * ticking saves the whole set immediately (PUT /api/works/<id>/projects). The list is fetched
 * fresh every time it opens — a project created on another device must appear without a reload.
 */
(function () {
  let pop = null;              // the one popover element, reused
  let onClose = null;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function close() {
    if (!pop) return;
    pop.remove();
    pop = null;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esc, true);
    window.removeEventListener('resize', close);
    if (onClose) { const f = onClose; onClose = null; f(); }
  }

  function outside(e) {
    if (pop && !pop.contains(e.target)) close();
  }

  function esc(e) {
    if (e.key === 'Escape') close();
  }

  async function api(path, method, body) {
    const r = await fetch(path, {
      method: method || 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status));
    return j;
  }

  async function listProjects() {
    return (await api('/api/projects')).projects || [];
  }

  /** Open the picker under `anchor` for one paper. `ids` = current project ids. */
  async function open(anchor, workId, ids, opts) {
    close();
    const chosen = new Set((ids || []).map(Number));
    const options = opts || {};
    let projects;
    try {
      projects = await listProjects();
    } catch (e) {
      if (options.toast) options.toast('Could not load projects: ' + e.message);
      return;
    }

    pop = el('div', 'projpop');
    pop.setAttribute('role', 'dialog');
    pop.appendChild(el('div', 'pp-head', 'Add to project'));

    const list = el('div', 'pp-list');
    if (!projects.length) list.appendChild(el('div', 'muted pp-empty', 'No projects yet — name one below.'));
    for (const p of projects) {
      const lab = el('label', 'pp-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = p.id;
      cb.checked = chosen.has(p.id);
      const name = el('span', 'pp-name', p.name);
      lab.append(cb, name);
      cb.onchange = async () => {
        cb.disabled = true;
        const want = new Set([...list.querySelectorAll('input:checked')].map(x => Number(x.value)));
        try {
          const r = await api(`/api/works/${workId}/projects`, 'PUT', { project_ids: [...want] });
          chosen.clear();
          (r.project_ids || []).forEach(x => chosen.add(Number(x)));
          if (options.onSaved) options.onSaved(r.project_ids || []);
        } catch (e) {
          cb.checked = !cb.checked;
          if (options.toast) options.toast('Could not save: ' + e.message);
        } finally {
          cb.disabled = false;
        }
      };
      list.appendChild(lab);
    }
    pop.appendChild(list);

    const addRow = el('div', 'pp-new');
    const inp = el('input');
    inp.type = 'text';
    inp.placeholder = 'New project…';
    inp.setAttribute('aria-label', 'New project name');
    const addBtn = el('button', 'primary', '＋');
    addBtn.title = 'Create project and file this paper into it';
    const create = async () => {
      const name = inp.value.trim();
      if (!name) return;
      addBtn.disabled = true;
      try {
        const made = await api('/api/projects', 'POST', { name });
        await api(`/api/works/${workId}/projects`, 'PUT',
          { project_ids: [...chosen, made.id] });
        chosen.add(made.id);
        inp.value = '';
        if (options.onSaved) options.onSaved([...chosen]);
        close();
        await open(anchor, workId, [...chosen], options);   // reopened with the new row ticked
      } catch (e) {
        if (options.toast) options.toast('Could not create project: ' + e.message);
      } finally {
        addBtn.disabled = false;
      }
    };
    addBtn.onclick = create;
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); create(); } };
    addRow.append(inp, addBtn);
    pop.appendChild(addRow);

    document.body.appendChild(pop);
    const a = anchor.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let left = Math.min(a.left, window.innerWidth - w - 8);
    let top = a.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, a.top - h - 6);
    pop.style.left = Math.max(8, left) + 'px';
    pop.style.top = top + 'px';

    onClose = options.onClose || null;
    setTimeout(() => {
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', esc, true);
      window.addEventListener('resize', close);
    }, 0);
    const first = pop.querySelector('input[type=text]');
    if (first && !projects.length) first.focus();
  }

  window.ProjectPicker = { open, close, list: listProjects };
})();
