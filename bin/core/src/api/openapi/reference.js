/* Offline renderer: no network requests, third-party assets or API execution. */
(() => {
  const spec = JSON.parse(document.getElementById('api-reference').textContent);
  const $ = id => document.getElementById(id);
  const el = (tag, text, className) => { const node = document.createElement(tag); if (text != null) node.textContent = text; if (className) node.className = className; return node; };
  function resolve(schema, seen = new Set()) {
    if (!schema?.$ref) return schema || {};
    if (seen.has(schema.$ref)) return { description: 'Recursive schema; see OpenAPI JSON.' };
    seen.add(schema.$ref);
    const ref = schema.$ref.split('/').slice(1).reduce((o, k) => o?.[k.replaceAll('~1', '/').replaceAll('~0', '~')], spec);
    return { ...resolve(ref, seen), ...Object.fromEntries(Object.entries(schema).filter(([k]) => k !== '$ref')) };
  }
  function typeOf(raw) { const s = resolve(raw); return (Array.isArray(s.type) ? s.type.join(' | ') : s.type) || (s.oneOf || s.anyOf ? 'one of' : s.allOf ? 'combined object' : s.properties ? 'object' : 'any'); }
  function codeBlock(parent, label, value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    const heading = el('div', null, 'code-heading'); heading.append(el('h3', label));
    const copy = el('button', 'Copy', 'copy'); copy.type = 'button'; copy.setAttribute('aria-label', `Copy ${label}`);
    copy.onclick = async () => { try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select text to copy'; } };
    heading.append(copy); parent.append(heading, el('pre', text));
  }
  function fields(raw, depth = 0) {
    const s = resolve(raw), fragment = document.createDocumentFragment();
    if (depth > 9) { fragment.append(el('p', 'See the OpenAPI JSON for deeper schema details.', 'notice')); return fragment; }
    if (s.properties) {
      const wrap = el('div', null, 'table-wrap'), table = el('table'), head = el('thead'), tr = el('tr');
      ['Field', 'Type', 'Description'].forEach(t => tr.append(el('th', t))); head.append(tr); table.append(head); const body = el('tbody');
      Object.entries(s.properties).forEach(([name, prop]) => {
        const p = resolve(prop), row = el('tr'), label = el('td'), detail = el('td'); label.append(el('code', name), el('span', (s.required || []).includes(name) ? 'Required' : 'Optional', (s.required || []).includes(name) ? 'required' : 'optional'));
        if (p.description) detail.append(el('div', p.description.replaceAll('Komodo', 'Deploy Monitor')));
        if (p.enum) detail.append(el('div', `Allowed: ${p.enum.map(v => JSON.stringify(v)).join(', ')}`, 'notice'));
        if ('default' in p) detail.append(el('div', `Default: ${JSON.stringify(p.default)}`, 'notice'));
        if (p.format) detail.append(el('div', `Format: ${p.format}`, 'notice'));
        if (p.properties || p.items || p.oneOf || p.anyOf || p.allOf || p.additionalProperties && typeof p.additionalProperties === 'object') detail.append(schemaDetails(prop, `${name} fields`, depth + 1));
        row.append(label, el('td', typeOf(prop)), detail); body.append(row);
      }); table.append(body); wrap.append(table); fragment.append(wrap);
    }
    if (s.items) fragment.append(schemaDetails(s.items, 'Array item', depth + 1));
    for (const union of ['allOf', 'oneOf', 'anyOf']) (s[union] || []).forEach((variant, i) => fragment.append(schemaDetails(variant, `${union === 'allOf' ? 'Part' : 'Variant'} ${i + 1}`, depth + 1)));
    if (s.additionalProperties && typeof s.additionalProperties === 'object') fragment.append(schemaDetails(s.additionalProperties, 'Additional property value', depth + 1));
    if (!fragment.childNodes.length) fragment.append(el('p', s.description || (s.enum ? `Allowed: ${s.enum.join(', ')}` : `Type: ${typeOf(s)}`), 'notice'));
    return fragment;
  }
  function schemaDetails(schema, title, depth = 0) {
    const box = el('details', null, 'schema'); box.append(el('summary', title)); let ready = false;
    box.addEventListener('toggle', () => { if (box.open && !ready) { ready = true; box.append(fields(schema, depth)); } }); return box;
  }
  function content(box, path, method, op) {
    const body = el('div', null, 'content'); body.append(el('p', (op.description || op.summary || '').replaceAll('Komodo', 'Deploy Monitor'), 'description'));
    body.append(el('p', op.security?.length === 0 ? 'Authentication: not required.' : path.startsWith('/ai/') ? 'Authentication: session JWT. Resource and account permissions still apply.' : 'Authentication: API key + secret, or session JWT. Resource and account permissions still apply.', 'notice'));
    if (op.parameters?.length) {
      body.append(el('h3', 'Parameters'));
      const props = Object.fromEntries(op.parameters.map(p => [p.name, {...p.schema, description: `${p.in}: ${p.description || ''}`} ]));
      body.append(fields({properties: props, required: op.parameters.filter(p => p.required).map(p => p.name)}));
    }
    const media = resolve(op.requestBody)?.content?.['application/json'];
    if (media) { codeBlock(body, 'Request body · application/json', media.example ?? {}); body.append(schemaDetails(media.schema, 'Request fields')); }
    else body.append(el('p', 'No request body.', 'notice'));
    if (path === '/api/deployments/links') codeBlock(body, 'curl example', 'curl --fail-with-body "$DEPLOY_MONITOR_URL/api/deployments/links" \\\n  -H "X-Api-Key: $DEPLOY_MONITOR_API_KEY" \\\n  -H "X-Api-Secret: $DEPLOY_MONITOR_API_SECRET"');
    body.append(el('h3', 'Responses'));
    Object.entries(op.responses || {}).forEach(([status, raw]) => {
      const response = resolve(raw), detail = el('details', null, 'schema'); detail.append(el('summary', `${status} · ${response.description || 'Response'}`)); let ready = false;
      detail.addEventListener('toggle', () => { if (!detail.open || ready) return; ready = true;
        Object.entries(response.content || {}).forEach(([type, m]) => { detail.append(el('p', type, 'notice')); if (m.example !== undefined) codeBlock(detail, 'Response example', m.example); if (m.schema) detail.append(fields(m.schema)); });
      }); body.append(detail);
    }); box.append(body);
  }
  let category = ''; const entries = [];
  for (const [path, methods] of Object.entries(spec.paths)) for (const [method, op] of Object.entries(methods)) {
    if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
    const cat = op.tags?.[0] || 'Platform', box = el('details', null, 'endpoint'), summary = el('summary');
    box.id = `api-${method}-${path.replace(/[^a-z0-9]/gi, '-')}`;
    summary.append(el('span', method.toUpperCase(), `verb ${method}`), el('code', path, 'path'), el('span', cat, 'category-label')); box.append(summary);
    let ready = false; box.addEventListener('toggle', () => { if (box.open && !ready) { ready = true; content(box, path, method, op); } });
    entries.push({box, cat, path, method, search: `${path} ${op.description || ''} ${op.summary || ''} ${cat}`.toLowerCase()});
  }
  entries.sort((a, b) => a.cat.localeCompare(b.cat) || a.path.localeCompare(b.path)); entries.forEach(e => $('paths').append(e.box));
  const categories = ['', ...new Set(entries.map(e => e.cat))];
  categories.forEach(cat => { const button = el('button', null, 'category'); button.type = 'button'; button.append(el('span', cat || 'All endpoints'), el('span', String(entries.filter(e => !cat || cat === e.cat).length))); button.dataset.category = cat; button.onclick = () => { category = cat; filter(); }; $('categories').append(button); });
  function filter() { const q = $('search').value.toLowerCase().trim(), method = $('method').value.toLowerCase(); let count = 0;
    entries.forEach(e => { e.box.hidden = !!(category && e.cat !== category || method && e.method !== method || q && !e.search.includes(q)); if (!e.box.hidden) count++; });
    $('count').textContent = `${count} endpoint${count === 1 ? '' : 's'}`; $('empty').hidden = count > 0; $('category-title').textContent = category || 'All endpoints';
    [...$('categories').children].forEach(b => b.setAttribute('aria-pressed', String(b.dataset.category === category)));
  }
  $('search').oninput = filter; $('method').onchange = filter; filter();
  let theme; try { theme = localStorage.getItem('mantine-color-scheme'); } catch {}
  if (!['light', 'dark'].includes(theme)) theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  function applyTheme() { document.documentElement.style.colorScheme = theme; $('theme').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode'; }
  $('theme').onclick = () => { theme = theme === 'dark' ? 'light' : 'dark'; applyTheme(); }; applyTheme();
})();
