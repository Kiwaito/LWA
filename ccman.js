/*!
 * Centro de mando · últimos mensajes de cada cuenta (uso personal) · Forumotion
 * Solo LEE el foro (peticiones GET). No escribe nada.
 *
 * USO: en un mensaje (con HTML permitido) pon:
 *   <div class="centrodemandoPA"></div>
 *   <script src="https://URL-DONDE-SUBAS/centro-de-mando.js"></script>
 * El panel solo se dibuja para las cuentas de staffUids; para el resto el mensaje queda vacío.
 */
(function () {
  'use strict';

  /* ================= CONFIGURACIÓN POR DEFECTO (se pisa desde Ajustes) ================= */
  var DEFAULTS = {
    staffUids: [1],                       // cuentas que ven el botón
    rolForums: [11, 16, 17, 12, 18, 81],  // ids de los foros de rol (se incluyen sus subforos)
    excludeUids: [],                      // cuentas a ignorar (bots, etc.)
    forceRol: [],                         // foros marcados a mano como rol (desde el panel)
    forceNo: [],                          // foros marcados a mano como NO rol
    maxDaysNoRol: 25,                     // máx. días sin rolear
    amberRol: 5,                          // ámbar: avisar X días antes del máximo
    lastPosts: 11,                        // cuántos mensajes mostrar por cuenta
    delayMs: 1200,                        // pausa entre peticiones (si el foro dice 429, se duplica sola)
    cacheMinutes: 120,                    // no repetir la lectura de alguien revisado hace menos de esto
    postsUrl: '/spa/u',                   // página con los últimos posts de cada cuenta (+ id)
    memberlistPages: 10,
    memberlistUrl: '/memberlist?mode=joined&order=ASC&start='
  };

  var LS = 'cm_settings_v4', LSC = 'cm_cache_v4', LSM = 'cm_members_v4', LSF = 'cm_forums_v5';
  var MONTHS = { ene:0, jan:0, feb:1, mar:2, abr:3, apr:3, may:4, jun:5, jul:6, ago:7, aug:7,
                 sep:8, set:8, oct:9, nov:10, dic:11, dec:11 };

  /* ================= UTILIDADES ================= */
  function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var S = Object.assign({}, DEFAULTS, load(LS, {}));
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) {
    return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function list(v) { return String(v).split(/[^\d]+/).filter(Boolean).map(Number); }
  function path(a) { return (a.getAttribute('href') || '').replace(/^https?:\/\/[^\/]+/, ''); }
  function daysAgo(ts) { return ts ? Math.floor((Date.now() - ts) / 864e5) : null; }

  function mk(y, mo, d, h, mi, ap) {
    h = +(h || 0);
    if (ap) { ap = ap.toLowerCase(); if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h === 12) h = 0; }
    return new Date(+y, mo, +d, h, +(mi || 0)).getTime();
  }
  // Acepta "Miér 04 Nov 2026, 11:18 pm", "Sáb 14 Nov 2026 - 21:57", "Sáb Oct 31 2026, 14:44", "31 Oct 2026"
  function parseDate(txt) {
    if (!txt) return null;
    var m, mo, T = '(?:\\s*[,\\-–]?\\s*(\\d{1,2}):(\\d{2})(?:\\s*([apAP])\\.?[mM]\\.?)?)?';
    var re = new RegExp('([A-Za-zÁ-úñ]{3})[A-Za-zÁ-úñ]*\\.?\\s+(\\d{1,2})\\s+(\\d{4})' + T, 'g');
    while ((m = re.exec(txt))) {
      mo = MONTHS[m[1].toLowerCase()];
      if (mo !== undefined) return mk(m[3], mo, m[2], m[4], m[5], m[6]);
    }
    re = new RegExp('(\\d{1,2})\\s+([A-Za-zÁ-úñ]{3})[A-Za-zÁ-úñ]*\\.?\\s+(\\d{4})' + T, 'g');
    while ((m = re.exec(txt))) {
      mo = MONTHS[m[2].toLowerCase()];
      if (mo !== undefined) return mk(m[3], mo, m[1], m[4], m[5], m[6]);
    }
    return null;
  }

  /* ================= PETICIONES (con freno automático si el foro responde 429) ================= */
  var pace = S.delayMs;
  async function getDoc(url) {
    for (var i = 0; i < 6; i++) {
      var r = await fetch(url, { credentials: 'same-origin' });
      if (r.status === 429) {
        var ra = +r.headers.get('Retry-After') || 0;
        pace = Math.min(pace * 2, 12000);
        console.warn('[Centro de mando] 429 (demasiadas peticiones). Espero y bajo el ritmo a ' + pace + ' ms.');
        await sleep(Math.max(ra * 1000, pace * 2));
        continue;
      }
      if (!r.ok) throw new Error(url + ' -> HTTP ' + r.status);
      return new DOMParser().parseFromString(await r.text(), 'text/html');
    }
    throw new Error('el foro sigue limitando las peticiones (429); sube la pausa en Ajustes y espera un minuto');
  }

  /* ================= LECTURA DEL FORO ================= */
  async function readMembers(fresh) {
    var c = load(LSM, null);
    if (!fresh && c && Date.now() - c.at < 864e5) return c.list;      // lista cacheada 24 h
    var out = {}, i, doc;
    for (i = 0; i < S.memberlistPages; i++) {
      doc = await getDoc(S.memberlistUrl + (i * 50));
      var before = Object.keys(out).length;
      doc.querySelectorAll('a[href]').forEach(function (a) {
        var m = path(a).match(/^\/u(\d+)/), name = a.textContent.trim();
        if (m && name && !out[m[1]]) out[m[1]] = name;
      });
      if (Object.keys(out).length === before) break;
      await sleep(pace);
    }
    save(LSM, { at: Date.now(), list: out });
    return out;
  }

  // Foros de rol + todos sus subforos (cada post lleva el id de su subforo directo)
  var ALLOWED = null;
  function loadAllowed() { var c = load(LSF, null); if (c && c.key === S.rolForums.join(',')) ALLOWED = c.ids; }
  // Árbol de foros a partir del desplegable "Ir a…" (los subforos llevan prefijo |-- según su nivel)
  function jumpTree(doc) {
    var best = [];
    doc.querySelectorAll('select').forEach(function (sel) {
      var out = [];
      sel.querySelectorAll('option').forEach(function (o) {
        var m = (o.getAttribute('value') || '').match(/^f(\d+)$/); if (!m) return;
        var t = o.textContent.replace(/\u00a0/g, ' '), lead = (t.match(/^[\s|\-]*/) || [''])[0];
        out.push({ id: +m[1], d: (lead.match(/-/g) || []).length, name: t.replace(/^[\s|\-]*/, '').trim() });
      });
      if (out.length > best.length) best = out;
    });
    return best;
  }
  async function expandForums(fresh) {
    var key = S.rolForums.join(','), c = load(LSF, null);
    if (!fresh && c && c.key === key && Date.now() - c.at < 864e5) return c.ids;
    var all = new Set(S.rolForums), added = 0;
    try {                                                              // método 1: desplegable "Ir a…"
      var tree = jumpTree(await getDoc('/'));
      if (window.CM_DEBUG) console.log('[Centro de mando] árbol de foros:', tree.map(function (o) { return o.d + ' f' + o.id + ' ' + o.name; }));
      tree.forEach(function (o, i) {
        if (S.rolForums.indexOf(o.id) < 0) return;
        for (var j = i + 1; j < tree.length && tree[j].d > o.d; j++) if (!all.has(tree[j].id)) { all.add(tree[j].id); added++; }
      });
    } catch (e) { console.warn('[Centro de mando] no pude leer el árbol de foros', e.message); }
    if (!added) {                                                      // método 2: leer cada foro y buscar enlaces a subforos
      var queue = S.rolForums.map(function (id) { return [id, 0]; });
      while (queue.length) {
        var it = queue.shift();
        if (it[1] >= 3) continue;
        try {
          var doc = await getDoc('/f' + it[0] + '-x');
          doc.querySelectorAll('a.forumtitle, a.forumlink').forEach(function (a) {
            var m = path(a).match(/^\/f(\d+)-/);
            if (m && !all.has(+m[1])) { all.add(+m[1]); added++; queue.push([+m[1], it[1] + 1]); }
          });
        } catch (e) { console.warn('[Centro de mando] no pude leer f' + it[0], e.message); }
        await sleep(pace);
      }
    }
    var ids = Array.from(all);
    save(LSF, { key: key, at: Date.now(), ids: ids, added: added });
    return ids;
  }
  // Subforos no listados: se abre cada foro visto en los mensajes y se leen sus "migas de pan" (foros padre)
  var LSA = 'cm_anc_v1';
  function ancestorsFromDoc(doc, selfId) {
    var sel = '.navbar, .navlinks, .linklist, .breadcrumbs, .breadcrumb, #navstrip, #breadcrumbs, [class*="bread"], [class*="navstrip"]';
    var ids = new Set();
    doc.querySelectorAll(sel).forEach(function (box) {
      box.querySelectorAll('a[href]').forEach(function (a) {
        var m = path(a).match(/^\/f(\d+)-/); if (m && +m[1] !== selfId) ids.add(+m[1]);
      });
    });
    return Array.from(ids);
  }
  async function classifyUnknown(data, msg) {
    var seen = {};
    data.forEach(function (p) { (p.posts || []).forEach(function (r) { if (!seen[r.forum]) seen[r.forum] = r.href || ('/f' + r.forum + '-x'); }); });
    var anc = load(LSA, {}), now = Date.now();
    var todo = Object.keys(seen).filter(function (id) { return ALLOWED.indexOf(+id) < 0 && !(anc[id] && now - anc[id].at < 6048e5); });
    for (var i = 0; i < todo.length; i++) {
      msg.textContent = 'Detectando subforos (' + (i + 1) + '/' + todo.length + ')…';
      try { anc[todo[i]] = { at: Date.now(), a: ancestorsFromDoc(await getDoc(seen[todo[i]]), +todo[i]) }; }
      catch (e) { console.warn('[Centro de mando] no pude leer el foro f' + todo[i], e.message); }
      save(LSA, anc); await sleep(pace);
    }
    var ids = Object.keys(seen).filter(function (id) { return anc[id]; }), cnt = {}, menu = {};
    ids.forEach(function (id) { anc[id].a.forEach(function (x) { cnt[x] = (cnt[x] || 0) + 1; }); });
    if (ids.length >= 5) Object.keys(cnt).forEach(function (x) { if (cnt[x] > ids.length * 0.7) menu[x] = 1; });  // enlaces de menú, no migas
    var added = [], changed = true;
    while (changed) {
      changed = false;
      ids.forEach(function (id) {
        if (ALLOWED.indexOf(+id) > -1) return;
        if (anc[id].a.some(function (x) { return !menu[x] && (S.rolForums.indexOf(x) > -1 || ALLOWED.indexOf(x) > -1); })) {
          ALLOWED.push(+id); added.push(+id); changed = true;
        }
      });
    }
    if (added.length) { var c = load(LSF, {}); save(LSF, { key: S.rolForums.join(','), at: c.at || Date.now(), ids: ALLOWED, added: (c.added || 0) + added.length }); }
    console.info('[Centro de mando] subforos añadidos por jerarquía:', added.map(function (id) { return 'f' + id + ' (padres: ' + anc[id].a.join(',') + ')'; }));
    if (window.CM_DEBUG) console.log('[Centro de mando] migas de pan leídas:', anc, 'enlaces de menú ignorados:', Object.keys(menu));
  }
  function autoRol(id) { return !S.rolForums.length || (ALLOWED || S.rolForums).indexOf(id) > -1; }
  function isRol(r) {
    if (S.forceNo.indexOf(r.forum) > -1) return false;
    if (S.forceRol.indexOf(r.forum) > -1) return true;
    return autoRol(r.forum);
  }
  function saveS() { var o = {}; Object.keys(DEFAULTS).forEach(function (k) { o[k] = S[k]; }); save(LS, o); }

  // /spa/u{id}: por cada post, fecha y subforo (id + nombre)
  function parseSpa(doc) {
    var rows = [];
    doc.querySelectorAll('.search.post').forEach(function (box) {
      var fl = null;
      box.querySelectorAll('a[href]').forEach(function (a) { if (!fl && /^\/f\d+-/.test(path(a))) fl = a; });
      if (!fl) return;
      var prof = box.querySelector('.postprofile'), ts = prof ? parseDate(prof.textContent.replace(/\s+/g, ' ')) : null;
      if (ts === null) {
        var c = box.cloneNode(true), msg = c.querySelector('.cosimensajess'); if (msg) msg.remove();
        ts = parseDate(c.textContent.replace(/\s+/g, ' '));
      }
      if (ts) rows.push({ forum: +path(fl).match(/^\/f(\d+)-/)[1], fname: fl.textContent.trim(), href: path(fl), ts: ts });
    });
    return rows;
  }
  async function readPosts(uid) {
    var rows = parseSpa(await getDoc(S.postsUrl + uid)).slice(0, S.lastPosts);
    rows.sort(function (a, b) { return b.ts - a.ts; });
    if (window.CM_DEBUG) console.log('[Centro de mando] u' + uid, rows.map(function (r) {
      return new Date(r.ts).toLocaleString('es-ES') + ' · f' + r.forum + ' ' + r.fname; }));
    return rows;
  }

  /* ================= EVALUACIÓN ================= */
  function evaluate(p) {
    if (p.err) return { level: 'err', issues: ['no se pudo leer'], amber: [], dr: null };
    if (!p.rolDone) return { level: 'wait', issues: [], amber: [], dr: null };
    var rol = p.posts.filter(isRol), last = rol.length ? Math.max.apply(null, rol.map(function (r) { return r.ts; })) : null;
    var dr = daysAgo(last), issues = [], amber = [];
    if (!p.posts.length) issues.push('sin mensajes en /spa');
    else if (dr === null) issues.push('sin rol en sus últimos ' + p.posts.length + ' mensajes');
    else if (dr > S.maxDaysNoRol) issues.push('sin rol ' + dr + 'd (máx ' + S.maxDaysNoRol + ')');
    else if (dr >= S.maxDaysNoRol - S.amberRol) amber.push('rol hace ' + dr + 'd');
    return { level: issues.length ? 'red' : (amber.length ? 'amber' : 'ok'), issues: issues, amber: amber, dr: dr };
  }

  /* ================= ESTILOS (usan las variables de tu skin, con valores por defecto) ================= */
  var CSS = [
    '.cm{--cm-ac:var(--pc2,#c9a86a);--cm-l1:var(--l1,#ece9e2);--cm-l2:var(--l2,#8d8a94);--cm-l3:var(--l3,#c9c6cf);',
    '--cm-g1:var(--g1,#14151a);--cm-g2:var(--g2,#1a1c22);--cm-g3:var(--g3,#1f2128);--cm-bd:var(--border,#2c2f3a);',
    '--cm-red:#d9646f;--cm-amb:#d9a94f;--cm-ok:#6fbf8f;font-family:var(--pop,system-ui),sans-serif;color:var(--cm-l3);text-align:left;margin-top:20px;font-size:13px}',
    '.cm *{box-sizing:border-box}.cm br{display:none}',
    '.cm-title{margin:0;padding:0 0 10px;border:0;border-bottom:1px solid var(--cm-bd);background:none;color:var(--cm-l1);font:italic 600 40px/1.05 "Playfair Display",serif}',
    '.cm-sub{margin:10px 0 16px;color:var(--cm-l2);font-size:11px;letter-spacing:.14em;text-transform:uppercase}',
    '.cm-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px}.cm-bar .sp{flex:1}',
    '.cm input,.cm button,.cm textarea{font:inherit;color:var(--cm-l1);background:var(--cm-g2);border:1px solid var(--cm-bd);border-radius:10px;padding:8px 12px;outline:0;transition:.2s}',
    '.cm input:focus,.cm textarea:focus{border-color:var(--cm-ac)}',
    '.cm button{cursor:pointer;font-size:10.5px;letter-spacing:.16em;text-transform:uppercase}',
    '.cm button:hover{color:var(--cm-ac);border-color:var(--cm-ac)}',
    '.cm-chk{display:inline-flex;gap:6px;align-items:center;font-size:12px;color:var(--cm-l2);cursor:pointer}.cm-chk input{width:auto;padding:0}',
    '.cm-prog{height:2px;margin-bottom:8px;background:var(--cm-bd);border-radius:2px;overflow:hidden}',
    '.cm-prog i{display:block;width:0;height:100%;background:var(--cm-ac);transition:width .3s}',
    '.cm-msg{min-height:16px;margin-bottom:10px;color:var(--cm-l2);font-size:11.5px}',
    '.cm-lista{overflow:hidden;background:var(--cm-g3);border:1px solid var(--cm-bd);border-radius:20px}',
    '.cm-cab,.cm-fila{display:grid;grid-template-columns:44px minmax(0,.8fr) minmax(0,2.6fr) minmax(0,1fr);align-items:start;gap:14px;padding:0 20px}',
    '.cm-cab{align-items:center;padding:13px 20px;background:var(--cm-g1);border-bottom:1px solid var(--cm-bd);color:var(--cm-l2);font-size:10px;letter-spacing:.18em;text-transform:uppercase}',
    '.cm-cab .k{cursor:pointer;transition:color .2s}.cm-cab .k:hover{color:var(--cm-ac)}',
    '.cm-fila{padding-top:14px;padding-bottom:14px;border-bottom:1px solid var(--cm-bd);transition:background .2s}',
    '.cm-fila:last-child{border-bottom:0}',
    '.cm-fila:hover{background:color-mix(in srgb,var(--cm-ac) 6%,transparent)}',
    '.cm-fila.red{background:color-mix(in srgb,var(--cm-red) 8%,transparent)}',
    '.cm-fila.amber{background:color-mix(in srgb,var(--cm-amb) 8%,transparent)}',
    '.cm-ico{display:grid;place-items:center;width:44px;height:44px;background:var(--cm-g2);border:1px solid var(--cm-bd);border-radius:12px;font-size:16px;color:var(--cm-ok)}',
    '.red .cm-ico{color:var(--cm-red);border-color:var(--cm-red)}.amber .cm-ico{color:var(--cm-amb);border-color:var(--cm-amb)}',
    '.wait .cm-ico,.err .cm-ico{color:var(--cm-l2)}',
    '.cm-name{padding-top:3px;font:italic 600 19px/1.25 "Playfair Display",serif}',
    '.cm-name a{color:var(--cm-l1);background-image:none;border:0;text-decoration:none;transition:color .2s}.cm-name a:hover{color:var(--cm-ac)}',
    '.cm-uid{margin-top:3px;color:var(--cm-l2);font:11px var(--pop,system-ui),sans-serif;letter-spacing:.04em}',
    '.cm-posts{margin:0;padding:0;list-style:none;columns:2;column-gap:22px;font-size:11.5px;line-height:1.7}',
    '.cm-posts li{break-inside:avoid;color:var(--cm-l2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.cm-posts li::before{content:"○ ";color:var(--cm-l2)}',
    '.cm-posts li.rol{color:var(--cm-l1)}.cm-posts li.rol::before{content:"● ";color:var(--cm-ac)}',
    '.cm-posts b{font-weight:500}.cm-posts i{font-style:normal;color:var(--cm-l2);font-size:10px}',
    '.cm-chips{display:flex;flex-wrap:wrap;gap:5px;padding-top:2px}',
    '.cm-chip{padding:3px 10px;border:1px solid;border-radius:99px;font-size:10.5px;letter-spacing:.04em}',
    '.cm-chip.red{color:var(--cm-red);border-color:color-mix(in srgb,var(--cm-red) 45%,transparent);background:color-mix(in srgb,var(--cm-red) 10%,transparent)}',
    '.cm-chip.amber{color:var(--cm-amb);border-color:color-mix(in srgb,var(--cm-amb) 45%,transparent);background:color-mix(in srgb,var(--cm-amb) 10%,transparent)}',
    '.cm-chip.ok{color:var(--cm-ok);border-color:color-mix(in srgb,var(--cm-ok) 40%,transparent)}',
    '.cm-chip.wait,.cm-chip.err{color:var(--cm-l2);border-color:var(--cm-bd)}',
    '.cm-fcs{margin-top:18px}.cm-fcs:empty{display:none}.cm-fcs h3{margin:0 0 4px;color:var(--cm-l1);font:italic 600 20px "Playfair Display",serif;border:0;background:none}',
    '.cm-fc{display:inline-block;margin:4px 6px 0 0;padding:5px 12px;border:1px solid var(--cm-bd);border-radius:99px;background:var(--cm-g3);color:var(--cm-l2);font-size:11.5px;cursor:pointer;transition:.2s;user-select:none}',
    '.cm-fc::before{content:"○ "}.cm-fc.rol{color:var(--cm-l1);border-color:var(--cm-ac)}.cm-fc.rol::before{content:"● ";color:var(--cm-ac)}',
    '.cm-fc:hover{border-color:var(--cm-ac)}.cm-fc i{font-style:normal;color:var(--cm-l2);font-size:10px}',
    '.cm-vacio{padding:28px;text-align:center;color:var(--cm-l2)}',
    '.cm-sum{margin:12px 2px 0;color:var(--cm-l2);font-size:11.5px}.cm-sum i{display:block;margin-top:4px}',
    '.cm-cfg{margin-top:18px;padding:18px 20px;background:var(--cm-g3);border:1px solid var(--cm-bd);border-radius:20px}',
    '.cm-cfg h3{margin:0 0 12px;color:var(--cm-l1);font:italic 600 20px "Playfair Display",serif;border:0;background:none}',
    '.cm-grid{display:grid;grid-template-columns:1fr 100px 1fr 100px;gap:10px 16px;align-items:center;font-size:12px}',
    '.cm-grid input{width:100%}.cm-cfg textarea{width:100%;margin:4px 0 12px}',
    '.cm-ov{position:fixed;inset:0;z-index:99999;overflow:auto;padding:20px;background:var(--g1,#101116)}',
    '@media(max-width:860px){.cm-cab{display:none}.cm-fila{grid-template-columns:44px 1fr;row-gap:8px}',
    '.cm-fila>.cm-posts,.cm-fila>.cm-chips{grid-column:2}.cm-posts{columns:1}.cm-grid{grid-template-columns:1fr 90px}.cm-title{font-size:30px}}'
  ].join('');

  /* ================= INTERFAZ ================= */
  function fdt(ts) {
    var d = new Date(ts);
    return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' +
           d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  }

  function mount(host) {
    if (host.getAttribute('data-cm')) return;
    host.setAttribute('data-cm', '1');
    if (!document.getElementById('cm-css')) {
      var st = document.createElement('style'); st.id = 'cm-css'; st.textContent = CSS; document.head.appendChild(st);
    }
    loadAllowed();
    var root = document.createElement('div'); root.className = 'cm';
    root.innerHTML =
      '<div class="cm-title">Centro de mando</div>' +
      '<div class="cm-sub">Últimos mensajes de cada cuenta · ● foro de rol · ○ otros foros</div>' +
      '<div class="cm-bar"><input id="cm-q" placeholder="Filtrar por nombre…">' +
      '<label class="cm-chk"><input type="checkbox" id="cm-inc" checked> Solo con incidencias</label><span class="sp"></span>' +
      '<button id="cm-go">Revisar</button><button id="cm-fresh">Recargar</button><button id="cm-set">Ajustes</button></div>' +
      '<div class="cm-prog"><i id="cm-pg"></i></div><div class="cm-msg" id="cm-msg"></div>' +
      '<div class="cm-lista"><div class="cm-cab"><span></span><span class="k" data-k="name">Personaje</span>' +
      '<span class="k" data-k="dr">Últimos mensajes (fecha · subforo)</span><span class="k" data-k="lvl">Estado</span></div><div id="cm-body"></div></div>' +
      '<div class="cm-fcs" id="cm-fcs"></div><div class="cm-sum" id="cm-sum"></div><div class="cm-cfg" id="cm-cfg" hidden></div>';
    host.appendChild(root);

    var $ = function (id) { return root.querySelector('#' + id); };
    var sortKey = 'lvl', sortDir = -1, cached = load(LSC, {});
    var data = Object.keys(cached).map(function (u) { return cached[u]; });

    function persist() { var o = {}; data.forEach(function (r) { if (r.rolDone) o[r.uid] = { uid: r.uid, name: r.name, at: r.at, posts: r.posts, rolDone: true }; }); save(LSC, o); }

    function render() {
      var f = $('cm-q').value.toLowerCase(), inc = $('cm-inc').checked;
      var all = data.map(function (p) { return Object.assign({}, p, { ev: evaluate(p) }); });
      var rank = { red: 3, amber: 2, err: 1, wait: 0, ok: 0 };
      var rows = all.filter(function (p) {
        if (f && p.name.toLowerCase().indexOf(f) < 0) return false;
        return !inc || p.ev.level === 'red' || p.ev.level === 'amber' || p.ev.level === 'err';
      });
      rows.sort(function (a, b) {
        var g = function (p) { return sortKey === 'lvl' ? rank[p.ev.level] : sortKey === 'dr' ? (p.ev.dr == null ? 9e3 : p.ev.dr) : p.name.toLowerCase(); };
        var va = g(a), vb = g(b); return (va > vb ? 1 : va < vb ? -1 : 0) * sortDir;
      });
      $('cm-body').innerHTML = rows.length ? rows.map(function (p) {
        var e = p.ev, ic = { red: '✕', amber: '!', err: '?', wait: '…', ok: '✓' }[e.level];
        var chips = e.level === 'ok' ? '<span class="cm-chip ok">Al día</span>' :
          e.level === 'wait' ? '<span class="cm-chip wait">Leyendo…</span>' :
          e.issues.map(function (t) { return '<span class="cm-chip ' + (e.level === 'err' ? 'err' : 'red') + '">' + esc(t) + '</span>'; }).join('') +
          e.amber.map(function (t) { return '<span class="cm-chip amber">' + esc(t) + '</span>'; }).join('');
        var posts = p.rolDone ? (p.posts.length ? '<ul class="cm-posts">' + p.posts.map(function (r) {
          return '<li class="' + (isRol(r) ? 'rol' : '') + '" title="' + esc(r.fname) + '"><b>' + fdt(r.ts) + '</b> · ' + esc(r.fname) + ' <i>f' + r.forum + '</i></li>';
        }).join('') + '</ul>' : '<span class="cm-uid">Sin mensajes</span>') : '<span class="cm-uid">…</span>';
        return '<div class="cm-fila ' + e.level + '"><div class="cm-ico">' + ic + '</div>' +
          '<div><div class="cm-name"><a href="/u' + p.uid + '" target="_blank">' + esc(p.name) + '</a></div><div class="cm-uid">u' + p.uid + '</div></div>' +
          posts + '<div class="cm-chips">' + chips + '</div></div>';
      }).join('') : '<div class="cm-vacio">' + (data.length ? 'Nadie con incidencias 🎉' : 'Pulsa «Revisar» para leer el foro.') + '</div>';
      var fm = {};
      data.forEach(function (p) { (p.posts || []).forEach(function (r) {
        var o = fm[r.forum] || (fm[r.forum] = { id: r.forum, name: r.fname, n: 0 }); o.n++; }); });
      var fl = Object.keys(fm).map(function (k) { return fm[k]; }).sort(function (a, b) { return b.n - a.n; });
      $('cm-fcs').innerHTML = fl.length ? '<h3>Foros detectados</h3><p class="cm-uid">Toca un foro para marcarlo (●) o desmarcarlo (○) como foro de rol. Se guarda en este navegador y se aplica al momento.</p>' +
        fl.map(function (o) { return '<span class="cm-fc ' + (isRol({ forum: o.id }) ? 'rol' : '') + '" data-f="' + o.id + '">' + esc(o.name) + ' <i>f' + o.id + ' · ' + o.n + '</i></span>'; }).join('') : '';
      var red = all.filter(function (p) { return p.ev.level === 'red'; }).length,
          amb = all.filter(function (p) { return p.ev.level === 'amber'; }).length,
          errs = all.filter(function (p) { return p.ev.level === 'err'; }).length;
      $('cm-sum').innerHTML = rows.length + ' mostrados · ' + all.length + ' cuentas · <span style="color:var(--cm-red)">' + red + ' incumplen</span> · ' +
        '<span style="color:var(--cm-amb)">' + amb + ' al límite</span>' + (errs ? ' · ' + errs + ' no se pudieron leer' : '') +
        '<i>Candidatos a revisar, no un veredicto. No contempla las ausencias anunciadas. Se basa en los últimos ' + S.lastPosts + ' mensajes de ' + esc(S.postsUrl) + 'ID.</i>';
    }

    async function run(fresh) {
      var msg = $('cm-msg'), pg = $('cm-pg'), old = fresh ? {} : load(LSC, {});
      pg.style.width = '0'; pace = S.delayMs;
      if (fresh) localStorage.removeItem(LSA);
      try {
        msg.textContent = 'Leyendo lista de miembros…';
        var members = await readMembers(fresh), uids = Object.keys(members)
          .filter(function (u) { return S.excludeUids.indexOf(+u) < 0; });
        if (!uids.length) throw new Error('no se encontró ningún miembro (revisa memberlistUrl)');
        if (S.rolForums.length) { msg.textContent = 'Leyendo subforos…'; ALLOWED = await expandForums(fresh);
          console.info('[Centro de mando] foros de rol (con subforos):', ALLOWED.length + ' ->', ALLOWED.join(', '));
          if (ALLOWED.length === S.rolForums.length) console.warn('[Centro de mando] No he encontrado subforos dentro de tus foros de rol.'); }
        data = uids.map(function (u) {
          var c = old[u];
          if (c && c.rolDone && Date.now() - c.at < S.cacheMinutes * 6e4) { c.name = members[u]; return c; }
          return { uid: u, name: members[u] };
        });
        render();
        var todo = data.filter(function (r) { return !r.rolDone; }), done = 0;
        for (var i = 0; i < todo.length; i++) {                         // de uno en uno, con pausa
          var r = todo[i];
          msg.textContent = 'Revisando ' + r.name + ' (' + (i + 1) + '/' + todo.length + ')…';
          try { r.posts = await readPosts(r.uid); r.rolDone = true; r.err = null; r.at = Date.now(); }
          catch (e) { r.err = e.message; console.error('[Centro de mando]', e); }
          done++; pg.style.width = (done / todo.length * 100) + '%'; persist(); render();
          if (i < todo.length - 1) await sleep(pace);
        }
        if (S.rolForums.length && ALLOWED) { try { await classifyUnknown(data, msg); } catch (e) { console.warn('[Centro de mando]', e); } }
        var bad = data.filter(function (r) { return r.err; }).length;
        var fi = ALLOWED && ALLOWED.length ? ' · ' + ALLOWED.length + ' foros de rol contando subforos' : '';
        msg.textContent = (bad ? '⚠ ' + bad + ' cuentas no se pudieron leer (no se marcan como inactivas). Vuelve a pulsar «Revisar» en un minuto.' : 'Listo.') + fi;
      } catch (e) {
        msg.textContent = '⚠ La lectura falló: ' + e.message + '. No se ha marcado a nadie.';
        console.error('[Centro de mando]', e);
      }
      render();
    }

    function settings() {
      var box = $('cm-cfg'); box.hidden = !box.hidden; if (box.hidden) return;
      var nums = [['maxDaysNoRol', 'Máx. días sin rol'], ['amberRol', 'Ámbar de rol: avisar X días antes'],
        ['lastPosts', 'Mensajes a mostrar por cuenta'], ['delayMs', 'Pausa entre peticiones (ms)'], ['cacheMinutes', 'Caché (minutos)']];
      box.innerHTML = '<h3>Ajustes</h3><div class="cm-grid">' + nums.map(function (n) {
        return '<label>' + n[1] + '</label><input type="number" data-k="' + n[0] + '" value="' + S[n[0]] + '">'; }).join('') + '</div>' +
        '<p style="margin:14px 0 0">Foros de rol (ids; se incluyen sus subforos)<textarea data-l="rolForums" rows="1">' + S.rolForums.join(', ') + '</textarea></p>' +
        '<p style="margin:0">Excluir cuentas (uids)<textarea data-l="excludeUids" rows="1">' + S.excludeUids.join(', ') + '</textarea></p>' +
        '<button id="cm-save">Guardar</button> <button id="cm-reset">Restaurar valores</button>' +
        '<p class="cm-uid">Se guardan en este navegador y pisan los del código. Si cambias foros, pulsa «Recargar».</p>';
      $('cm-save').onclick = function () {
        box.querySelectorAll('[data-k]').forEach(function (i) { S[i.getAttribute('data-k')] = +i.value; });
        box.querySelectorAll('[data-l]').forEach(function (i) { S[i.getAttribute('data-l')] = list(i.value); });
        var o = {}; Object.keys(DEFAULTS).forEach(function (k) { o[k] = S[k]; }); save(LS, o);
        pace = S.delayMs; loadAllowed(); $('cm-msg').textContent = 'Ajustes guardados.'; render();
      };
      $('cm-reset').onclick = function () { localStorage.removeItem(LS); location.reload(); };
    }

    $('cm-go').onclick = function () { run(false); };
    $('cm-fresh').onclick = function () { run(true); };
    $('cm-set').onclick = settings;
    $('cm-q').oninput = render; $('cm-inc').onchange = render;
    $('cm-fcs').onclick = function (ev) {
      var el = ev.target.closest ? ev.target.closest('.cm-fc') : null; if (!el) return;
      var id = +el.getAttribute('data-f'), on = isRol({ forum: id }), a = autoRol(id);
      S.forceRol = S.forceRol.filter(function (x) { return x !== id; });
      S.forceNo = S.forceNo.filter(function (x) { return x !== id; });
      if (on && a) S.forceNo.push(id);          // era rol por la lista -> excluir
      if (!on && !a) S.forceRol.push(id);       // no era rol -> incluir
      saveS(); render();
    };
    root.querySelectorAll('.k').forEach(function (th) {
      th.onclick = function () { var k = th.getAttribute('data-k'); sortDir = sortKey === k ? -sortDir : -1; sortKey = k; render(); };
    });
    render();
  }

  /* ================= ARRANQUE ================= */
  function boot() {
    if (window.__cmBooted) return;
    var uid = window._userdata && +window._userdata.user_id;
    if (!uid || uid < 1) return;                                       // sin sesión
    if (S.staffUids.indexOf(uid) < 0) return;                          // solo staff: el resto no ve nada
    var tries = 0;
    (function find() {
      var host = document.querySelector('.centrodemandoPA');
      if (host) { window.__cmBooted = true; mount(host); return; }
      if (++tries < 40) setTimeout(find, 250);                         // por si el div tarda en existir
    })();
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', boot) : boot();
})();