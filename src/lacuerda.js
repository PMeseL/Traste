/* ============================================================
   Buscador de La Cuerda (acordes.lacuerda.net). La web no tiene API: se lee la misma página de
   resultados que vería una persona y la de la canción elegida, una cada vez, solo cuando se pide.
   Su robots.txt no pone límites. En el navegador no funciona porque La Cuerda no permite que otras
   webs la lean (CORS); en la app de Android se pide desde el propio teléfono.
   Funciones puras de lectura (se prueban en Node) y una capa de red aparte.
   ============================================================ */
const LC_BASE = 'https://acordes.lacuerda.net';
// tipo de cada versión según la letra que usa La Cuerda
const LC_TYPES = { R: 'Acordes', T: 'Tablatura', B: 'Bajo', D: 'Batería', H: 'Armónica', K: 'Teclado' };

// letras con nombre que aparecen en español: á é í ó ú ñ ü ç ¿ ¡ º ª
const LC_NAMED = { aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü', ccedil: 'ç', agrave: 'à', egrave: 'è', ograve: 'ò', iquest: '¿', iexcl: '¡', ordm: 'º', ordf: 'ª', deg: '°' };
const lcUnescape = (s) => String(s)
  .replace(/&([a-z]+);/gi, (m, n) => { const c = LC_NAMED[n.toLowerCase()]; return c ? (n[0] === n[0].toUpperCase() ? c.toUpperCase() : c) : m; })
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#039;/g, "'").replace(/&middot;?/g, '·').replace(/&amp;/g, '&');
const lcText = (s) => lcUnescape(String(s).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const lcArray = (html, name) => { const m = new RegExp(`var ${name}\\s*=\\s*\\[([^\\]]*)\\]`).exec(html); return m ? [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]) : []; };

const lcSearchURL = (q, page = 0) => `${LC_BASE}/busca.php?canc=0&exp=${encodeURIComponent(q.trim())}${page ? `&ini=${page}` : ''}`;
// dirección de una versión: la 1 no lleva número
const lcSongURL = (artist, song, v = 1) => `${LC_BASE}/${artist}/${song}${+v === 1 ? '' : `-${v}`}.shtml`;

/* Página de resultados → [{ artist, title, artistSlug, songSlug, versions: [{ v, type, label }] }]
   Cada fila trae el artista y una canción; los nombres de carpeta van aparte en hds y fns,
   y cada canción lleva lcd = 'RTT-123': el tipo y el número de cada versión. */
// nombre → carpeta, como las escribe La Cuerda: "Mi vida sin tí" → mi_vida_sin_ti, "Compañía" → companiia
const lcSlug = (t) => String(t).toLowerCase().replace(/ñ/g, 'ni').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
// La página dice en lOpen cómo se pasa de la fila n a su posición en hds y fns: n o NMAX-n
function lcIndexer(html) {
  const f = /function lOpen\(n,\s*v\)\s*\{[^}]*?hds\[([^\]]+)\][^}]*?fns\[([^\]]+)\]/.exec(html), max = +(/NMAX\s*=\s*(\d+)/.exec(html)?.[1] ?? 0);
  const ev = (x) => { x = x.replace(/\s/g, ''); return x === 'n' ? (n) => n : x === 'NMAX-n' ? (n) => max - n : null; };
  return { h: f ? ev(f[1]) : (n) => n, f: f ? ev(f[2]) : (n) => n };
}
function lcParseSearch(html) {
  const hds = lcArray(html, 'hds'), fns = lcArray(html, 'fns'), out = [], ix = lcIndexer(html);
  const total = +(/<span>(\d+)<\/span>\s*resultados/i.exec(html)?.[1] || 0);
  const rows = String(html).split(/<tr>/i).slice(1);
  for (const row of rows) {
    const artist = lcText(/<a [^>]*>([\s\S]*?)<\/a>/i.exec(row)?.[1] || '');
    for (const m of row.matchAll(/<li id='r(\d+)' lcd='([A-Z]*)-(\d*)'>([\s\S]*?)<\/li>/gi)) {
      const n = +m[1], types = m[2], nums = m[3], title = lcText(m[4]);
      // si la fórmula no se entiende o no cuadra con el título, se busca la carpeta por el nombre
      let h = ix.h ? hds[ix.h(n)] : null, f = ix.f ? fns[ix.f(n)] : null;
      if (!f || (lcSlug(title) && !f.startsWith(lcSlug(title).slice(0, 4)) && fns.includes(lcSlug(title)))) { const k = fns.indexOf(lcSlug(title)); if (k >= 0) { f = fns[k]; h = h || hds[k]; } }
      if (!h || !f) continue;
      const versions = [...nums].map((c, k) => { const type = types[+c - 1] || types[k]; return { v: +c, type, label: LC_TYPES[type] || 'Otra' }; });
      out.push({ artist, title, artistSlug: h, songSlug: f, versions });
    }
  }
  return { total: total || out.length, results: out };
}

/* Página de una canción → { title, artist, type, text }. El cifrado va en <div id=t_body><PRE>,
   con los acordes entre <A> y las tablaturas entre <em>. */
function lcParseSong(html) {
  const s = String(html);
  const head = /<title>([\s\S]*?)<\/title>/i.exec(s)?.[1] || '';
  const type = /:\s*([^:<]+)$/.exec(lcText(head))?.[1].trim() || '';
  const title = lcText(/<h1>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(s)?.[1] || '') || lcText(head.split(',')[0]);
  const artist = lcText(/<h2>\s*<a[^>]*>([\s\S]*?)<\/a>/i.exec(s)?.[1] || '') || lcText((head.split(',')[1] || '').split(':')[0]);
  const body = /id=['"]?t_body['"]?[^>]*>\s*<pre[^>]*>([\s\S]*?)<\/pre>/i.exec(s)?.[1];
  if (body == null) return null;
  const text = lcUnescape(body.replace(/<div>\s*<\/div>/gi, '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ''))
    .replace(/\r/g, '').replace(/[ \t]+$/gm, '').replace(/\n{4,}/g, '\n\n\n').trim();
  return { title, artist, type, text: lcSpacing(text) };
}

// Hay cifrados escritos a doble espacio (una línea en blanco tras cada línea): así no se ve qué acordes
// van sobre qué letra. Si pasa en la mayoría de las líneas, se quita una de cada dos líneas en blanco.
function lcSpacing(text) {
  const lines = text.split('\n'), full = lines.filter((l) => l.trim()).length;
  let doubled = 0; for (let i = 0; i + 1 < lines.length; i++) if (lines[i].trim() && !lines[i + 1].trim()) doubled++;
  if (full < 6 || doubled / full < 0.7) return text;
  return text.replace(/\n\n/g, '\n');
}

// red: en la app de Android, por el propio teléfono (sin CORS); en el navegador, fetch normal
const Net = {
  native() { return !!window.Capacitor?.isNativePlatform?.(); },
  async text(url) {
    const http = window.Capacitor?.Plugins?.CapacitorHttp;
    if (this.native() && http) {
      const r = await http.get({ url, responseType: 'text', headers: { Accept: 'text/html' } });
      if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
      return typeof r.data === 'string' ? r.data : String(r.data ?? '');
    }
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  },
};
const LaCuerda = {
  async search(q, page = 0) { return lcParseSearch(await Net.text(lcSearchURL(q, page))); },
  async song(r, v) { const s = lcParseSong(await Net.text(lcSongURL(r.artistSlug, r.songSlug, v))); if (!s) throw new Error('sin cifrado'); return s; },
};

if (typeof module !== 'undefined') module.exports = { lcParseSearch, lcParseSong, lcSpacing, lcSlug, lcSearchURL, lcSongURL, LC_TYPES };
