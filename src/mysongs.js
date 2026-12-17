/* ============================================================
   Mis canciones: el usuario pega un cifrado (de La Cuerda, Ultimate Guitar…) y Traste lo convierte
   en una canción para practicar. Se guarda solo en este navegador.
   ============================================================ */
const IMPORT_NOTES = {
  legend: 'He quitado los dibujos de acordes del principio, porque Traste usa los suyos.',
  intro: 'He quitado el texto que iba antes del primer acorde (comentarios de quien lo escribió).',
  tab: 'La tablatura se toca nota a nota. El texto no dice el ritmo, así que lo saco del espacio entre las notas. Ajusta la velocidad si hace falta.',
  tabjoin: 'Las seis cuerdas de la tablatura venían pegadas en una sola línea y las he separado.',
  slur: 'Los martillos, tirones y deslizamientos se tocan como notas ligadas, sin volver a pulsar.',
  copied: 'Las estrofas que venían sin acordes llevan los de la estrofa anterior.',
  repeat: 'Las partes marcadas con /: … :/ se tocan dos veces.',
};
const LINE_LEN = [['1', 'Corta'], ['2', 'Normal'], ['4', 'Larga']];
const BASIC_CHORDS = new Set([...CHORD_GROUPS[0].ids, ...CHORD_GROUPS[1].ids]);

const MySongs = {
  list: [], draft: null, editing: null, fromPlayer: false, taps: [], timer: 0,
  load() {
    this.list = store.get('mysongs', []);
    this.list.forEach((e) => { try { this.register(e); } catch (err) { console.error(err); } });
  },
  // acorde que no está en la lista de Traste → posición con cejilla generada
  chord(id) {
    if (!CHORDS[id]) { const c = parseChordName(id); if (!c) return null; CHORDS[id] = makeChord(c.pc, c.suffix); }
    return CHORDS[id];
  },
  compile(e) {
    const parsed = parseCifrado(e.text);
    return { parsed, ...buildCifrado(parsed, { barsPerLine: +e.bars || 2, getChord: (id) => this.chord(id) }) };
  },
  difficulty(chords, nTab = 0) {
    if (!chords.length) return nTab > 40 ? 3 : 2; // solo tablatura
    if (chords.some((id) => CHORDS[id]?.barre && id !== 'F_easy')) return 3;
    return chords.every((id) => BASIC_CHORDS.has(id)) ? 1 : 2;
  },
  // dificultad de una tablatura de archivo: por notas por segundo
  tabStars(e) { const nps = e.ev.length / Math.max(1, (e.total / (+e.bpm || 90)) * 60); return nps < 1.6 ? 1 : nps < 3.2 ? 2 : 3; },
  register(e) {
    if (e.kind === 'tab') { // viene de un archivo de Guitar Pro o MusicXML: ya trae cada nota con su tiempo
      const song = { id: e.id, user: true, title: e.title || 'Sin título', origin: e.artist || 'Añadida por ti', bpm: +e.bpm || 90, bpb: e.bpb || 4, cat: 'mias',
        stars: this.tabStars(e), chordList: [], built: { total: e.total, pickup: e.pickup || 0, chordTrack: [], levels: { easy: unpackEvents(e.ev) } }, levelHints: { easy: 'tablatura' } };
      const k = SONGS.findIndex((x) => x.id === e.id);
      if (k >= 0) SONGS[k] = song; else SONGS.unshift(song);
      return song;
    }
    if (e.kind === 'audio') { // sacada de una grabación: acordes por pulsos
      const track = audioTrack(e), chordList = [...new Set(track.map((c) => c.chord))];
      chordList.forEach((id) => this.chord(id));
      const bpb = e.bpb || 4, pickup = e.pickup || 0;
      const song = { id: e.id, user: true, title: e.title || 'Sin título', origin: e.artist || 'Añadida por ti', bpm: +e.bpm || 90, bpb, cat: 'mias',
        stars: this.difficulty(chordList), chordList, built: { total: e.total, pickup, chordTrack: track, levels: chordLevels(track, e.total, (id) => this.chord(id), { bpb, pickup }) },
        levelHints: { easy: 'un golpe por acorde', arp: 'acordes nota a nota', hard: 'rasgueo completo' } };
      const k = SONGS.findIndex((x) => x.id === e.id);
      if (k >= 0) SONGS[k] = song; else SONGS.unshift(song);
      return song;
    }
    const r = this.compile(e);
    const song = { id: e.id, user: true, title: e.title || 'Sin título', origin: e.artist || 'Añadida por ti', bpm: +e.bpm || 90, bpb: 4, cat: 'mias',
      stars: this.difficulty(r.chordList, r.nTab), chordList: r.chordList, built: r.built,
      levelHints: r.chordList.length ? { easy: 'un golpe por acorde', arp: 'acordes nota a nota', hard: 'rasgueo completo' } : { easy: 'nota a nota' } };
    const i = SONGS.findIndex((s) => s.id === e.id);
    if (i >= 0) SONGS[i] = song; else SONGS.unshift(song);
    return song;
  },
  // ---------- pantalla de añadir / editar ----------
  open(id) {
    const e = id && this.list.find((x) => x.id === id);
    this.editing = e ? e.id : null;
    this.fromPlayer = !$('#player').hidden;
    this.draft = e ? { ...e } : { title: '', artist: '', text: '', bpm: 90, bars: '2' };
    this.score = null; this.tracks = []; this.aud = null; this.mode = this.draft.kind === 'tab' ? 'file' : this.draft.kind === 'audio' ? 'audio' : 'text';
    Player.pause(); $('#player').hidden = true; $('#songList').hidden = true; $('#songImport').hidden = false;
    this.render(); $('#impSave').disabled = !this.lastOk;
    if (!e) $('#impText')?.focus();
  },
  close(song) {
    this.aud?.h?.cancel(); this.aud = null;
    $('#songImport').hidden = true;
    if (song) { Player.open(song); return; }
    if (this.fromPlayer && Player.song) { $('#player').hidden = false; Player.resize(); return; }
    Player.song = null; $('#songList').hidden = false; Songs.render();
  },
  render() {
    const d = this.draft, tab = d.kind === 'tab', file = this.mode === 'file', audio = this.mode === 'audio';
    $('#songImport').innerHTML = `<div class="screen">
      <div class="scr-top">
        <button type="button" class="btn btn-soft btn-icon" data-imp="back" aria-label="Volver">${icon('arrow-left-line')}</button>
        <div class="scr-title"><h1>${this.editing ? 'Editar canción' : 'Añadir canción'}</h1><p>${this.editing ? (tab ? 'Tablatura leída de un archivo' : d.kind === 'audio' ? 'Acordes sacados de una grabación' : 'Acordes y letra pegados') : 'Pega el texto de una web de acordes, abre un archivo de tablatura o saca los acordes de una grabación'}</p></div>
        <button type="button" class="btn btn-primary" data-imp="save" id="impSave">${icon('check-line')}Guardar</button>
      </div>
      <div class="scr-body scroll"><div class="imp-grid">
        <div class="imp-left">
          ${this.editing ? '' : `<div class="seg imp-mode" role="group" aria-label="Cómo añadirla">
            <button type="button" data-imp-mode="text" aria-pressed="${!file && !audio}">${icon('edit-line')}Pegar acordes</button>
            <button type="button" data-imp-mode="file" aria-pressed="${file}">${icon('file-music-line')}Archivo de tablatura</button>
            <button type="button" data-imp-mode="audio" aria-pressed="${audio}">${icon('disc-line')}Desde una grabación</button></div>`}
          <div class="imp-fields">
            <input type="text" id="impTitle" placeholder="Título" value="${esc(d.title)}" aria-label="Título">
            <input type="text" id="impArtist" placeholder="Artista (opcional)" value="${esc(d.artist)}" aria-label="Artista">
          </div>
          ${audio ? this.audioHTML() : tab ? `<div class="imp-file">${icon('file-music-line')}<div><b>${esc(d.file || 'Tablatura de archivo')}</b><span>${d.ev.length} golpes · ${d.bpb}/4</span></div>${this.editing ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-imp="unfile">Quitar</button>`}</div>
          ${this.tracks.filter((t) => t.ok).length > 1 ? `<label class="imp-track"><span>Pista</span><select id="impTrack">${this.tracks.filter((t) => t.ok).map((t) => `<option value="${t.i}" ${t.i === d.track ? 'selected' : ''}>${esc(t.name)} · ${t.beats} golpes</option>`).join('')}</select></label>` : ''}`
          : file ? `<div class="imp-drop">${icon('file-music-line')}<b>Elige un archivo de Guitar Pro o MusicXML</b>
            <p>Sirven los que acaban en .gp, .gp3, .gp4, .gp5, .gpx, .musicxml o .xml. Traen cada nota con su duración y la velocidad de la canción, así que no hay que ajustar nada.</p>
            <button type="button" class="btn btn-primary" data-imp="file">${icon('upload-2-line')}Elegir archivo</button></div>`
          : `${this.editing ? '' : this.lcHTML()}<textarea id="impText" spellcheck="false" placeholder="Pega aquí la canción con sus acordes.&#10;&#10;     Am            G&#10;Primera línea de la letra&#10;     F             E&#10;Segunda línea de la letra">${esc(d.text)}</textarea>`}
          <input type="file" id="impFile" accept=".gp,.gp3,.gp4,.gp5,.gpx,.xml,.musicxml,.mxl" hidden>
          <input type="file" id="impAudio" accept="audio/*,video/*,.mp3,.m4a,.aac,.wav,.ogg,.opus,.flac,.mp4,.webm,.mkv" hidden>
          ${audio || (file && !tab) ? '' : `<div class="imp-opts">
            <div class="imp-opt"><span>Velocidad</span>
              <div class="stepper-num"><button type="button" class="btn btn-soft btn-icon btn-sm" data-imp="bpm-" aria-label="Más lenta">−</button><b class="num" id="impBpm">${d.bpm}</b><span class="muted">ppm</span><button type="button" class="btn btn-soft btn-icon btn-sm" data-imp="bpm+" aria-label="Más rápida">+</button></div>
              ${tab ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-imp="tap" title="Toca al ritmo de la canción">${icon('pulse-line')}Marcar el pulso</button>`}</div>
            ${tab ? '' : `<div class="imp-opt" id="impBarsOpt"><span>Cada línea de letra</span>
              <div class="seg" role="group">${LINE_LEN.map(([v, n]) => `<button type="button" data-imp-bars="${v}" aria-pressed="${String(d.bars) === v}" title="${v} ${v === '1' ? 'compás' : 'compases'}">${n}</button>`).join('')}</div></div>`}
          </div>`}
          <p class="imp-note">${icon('information-line')}Se guarda solo en este navegador. Para uso personal.</p>
          ${this.editing ? `<button type="button" class="link-btn imp-del" data-imp="delete">${icon('delete-bin-line')}Borrar esta canción</button>` : ''}
        </div>
        <div class="imp-right" id="impPreview">${this.previewHTML()}</div>
      </div></div>
    </div>`;
    this.syncOpts();
  },
  previewHTML() {
    const d = this.draft; this.lastOk = false; this.onlyTab = false;
    if (this.mode === 'audio') return this.audioPreview();
    if (d.kind === 'tab') {
      this.lastOk = d.ev.length > 0;
      const mins = d.total / d.bpm, stars = this.tabStars(d), tr = this.tracks.find((t) => t.i === d.track);
      return `<div class="imp-sum">
          <div><b class="num">${d.ev.length}</b><span>golpes</span></div>
          <div><b class="num">${Math.round(d.total / d.bpb)}</b><span>compases</span></div>
          <div><b class="num">${Math.floor(mins)}:${String(Math.round((mins % 1) * 60)).padStart(2, '0')}</b><span>minutos</span></div>
          <div><span class="dots">${[1, 2, 3].map((k) => `<i class="${k <= stars ? 'on' : ''}"></i>`).join('')}</span><span>${['', 'fácil', 'media', 'difícil'][stars]}</span></div>
        </div>
        <p class="imp-warn">${icon('information-line')}El archivo trae la velocidad y la duración de cada nota, así que no hay que ajustar nada. Las repeticiones ya están desplegadas.</p>
        ${tr && !tr.standard ? `<p class="imp-warn">${icon('error-warning-line')}Esta pista usa otra afinación (${tr.tuning.slice().reverse().map((m) => pcName(m)).join(' ')}). Afina así la guitarra para que las notas coincidan.</p>` : ''}
        ${d.ev.some((e) => e[2].some((n) => n[4])) ? `<p class="imp-warn">${icon('information-line')}Los martillos y tirones se tocan como notas ligadas, sin volver a pulsar.</p>` : ''}`;
    }
    if (this.mode === 'file') return `<div class="imp-empty">${icon('file-music-line')}<b>Con un archivo de tablatura</b>
      <ol><li>Consigue el archivo de la canción. Los de Guitar Pro son los más comunes en las webs de tablaturas.</li><li>Pulsa «Elegir archivo» y selecciónalo. Si trae varias pistas, eliges la de guitarra.</li><li>Guarda. La canción aparece en tu lista con su velocidad y su ritmo tal como están escritos.</li></ol></div>`;
    if (!d.text.trim()) return `<div class="imp-empty">${icon('music-2-line')}<b>Pegando el texto de una web</b>
      <ol><li>Abre la canción en La Cuerda, Ultimate Guitar o Cifra Club.</li><li>Selecciona desde el primer acorde hasta el final y cópialo. Si copias la página entera no pasa nada, me quedo con lo que sirve.</li><li>Pégalo a la izquierda. Aquí verás los acordes y las partes que he entendido, y eliges la velocidad.</li><li>Guarda. La canción aparece en tu lista.</li></ol></div>`;
    let r;
    try { r = this.compile(d); } catch (err) { console.error(err); return `<div class="imp-empty">${icon('error-warning-line')}<b>No he podido leerlo</b></div>`; }
    this.lastOk = r.chordList.length > 0 || r.nTab > 0;
    this.onlyTab = !r.chordList.length && r.nTab > 0; // sin acordes no hay líneas de letra que medir
    if (!this.lastOk) return `<div class="imp-empty">${icon('error-warning-line')}<b>No encuentro acordes ni tablatura</b><p>Comprueba que has copiado las líneas de acordes que van encima de la letra, o las seis líneas de la tablatura.</p></div>`;
    const secs = r.built.total / 4, mins = (r.built.total / d.bpm), stars = this.difficulty(r.chordList, r.nTab);
    const chips = r.chordList.map((id) => { const c = CHORDS[id]; return `<span class="imp-chord ${c.generated ? 'new' : ''}" title="${c.generated ? 'Nuevo en Traste, con cejilla' : ''}">${chordLabel(id)}${c.barre && id !== 'F_easy' ? '<small>cejilla</small>' : ''}</span>`; }).join('');
    const parts = r.parsed.parts.map((p) => {
      if (p.tab) return `<div class="imp-part"><h4>${esc(cap(p.name))}<span>tablatura · ${p.tab.notes.length} notas · ${Math.ceil(p.tab.beats / 4)} compases</span></h4></div>`;
      const lines = p.lines.map((l) => `<div class="imp-line"><span class="ch">${l.chords.map((c) => chordLabel(c.id)).join(' ') || '<i>—</i>'}</span><span class="ly">${esc((l.lyric || '').trim())}</span></div>`).join('');
      return `<div class="imp-part"><h4>${esc(cap(p.name))}${p.repeat ? '<span>se repite</span>' : p.copied ? '<span>acordes de la anterior</span>' : ''}</h4>${lines}</div>`;
    }).join('');
    return `<div class="imp-sum">
        ${r.chordList.length ? `<div><b class="num">${r.chordList.length}</b><span>acordes</span></div>` : `<div><b class="num">${r.nTab}</b><span>notas</span></div>`}
        <div><b class="num">${Math.round(secs)}</b><span>compases</span></div>
        <div><b class="num">${Math.floor(mins)}:${String(Math.round((mins % 1) * 60)).padStart(2, '0')}</b><span>minutos</span></div>
        <div><span class="dots">${[1, 2, 3].map((k) => `<i class="${k <= stars ? 'on' : ''}"></i>`).join('')}</span><span>${['', 'fácil', 'media', 'difícil'][stars]}</span></div>
      </div>
      ${chips ? `<div class="imp-chords">${chips}</div>` : ''}
      ${r.parsed.warnings.filter((w) => IMPORT_NOTES[w]).map((w) => `<p class="imp-warn">${icon('information-line')}${IMPORT_NOTES[w]}</p>`).join('')}
      <div class="imp-parts">${parts}</div>`;
  },
  refresh() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { $('#impPreview').innerHTML = this.previewHTML(); $('#impSave').disabled = !this.lastOk; this.syncOpts(); }, 180);
  },
  syncOpts() { const o = $('#impBarsOpt'); if (o) o.hidden = !!this.onlyTab; },
  setBpm(v) { this.draft.bpm = clamp(Math.round(v), 40, 220); $('#impBpm').textContent = this.draft.bpm; this.refresh(); },
  tap() {
    const now = performance.now();
    if (this.taps.length && now - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(now); if (this.taps.length > 8) this.taps.shift();
    AudioEngine.click(this.taps.length === 1);
    if (this.taps.length >= 4) { const g = this.taps.slice(1).map((t, i) => t - this.taps[i]).sort((a, b) => a - b); this.setBpm(60000 / g[g.length >> 1]); }
  },
  // archivo elegido: se lee con alphaTab y se queda con la primera pista de guitarra
  async openFile(file) {
    if (!file) return;
    toast('Leyendo el archivo…', 2500, 'file-music-line');
    try {
      this.score = await TabFile.read(file); this.tracks = scoreTracks(this.score);
      const tr = this.tracks.filter((t) => t.ok).sort((a, b) => b.beats - a.beats)[0];
      if (!tr || !tr.beats) { toast('Ese archivo no tiene ninguna pista de guitarra de seis cuerdas.'); return; }
      this.setTrack(tr.i, file.name);
    } catch (err) {
      console.error(err);
      toast(err.message === 'red' ? 'No he podido descargar el lector de archivos. Comprueba la conexión y vuelve a intentarlo.' : 'No he podido leer ese archivo. Vale Guitar Pro (.gp, .gp3, .gp4, .gp5, .gpx) y MusicXML.');
    }
  },
  setTrack(i, fileName) {
    const r = scoreToSong(this.score, i), d = this.draft;
    this.draft = { kind: 'tab', title: d.title || r.title, artist: d.artist || r.artist, bpm: clamp(r.bpm, 40, 220), bpb: r.bpb, pickup: r.pickup, total: r.total, ev: packEvents(r.events), track: i, file: fileName || d.file, text: '' };
    this.mode = 'file'; this.render(); $('#impSave').disabled = !this.lastOk;
  },
  // ---------- buscar en La Cuerda ----------
  // En la app de Android los resultados salen aquí; en el navegador, La Cuerda no deja leer sus páginas
  // desde otra web, así que se abre su búsqueda en otra pestaña para copiar y pegar.
  lc: { q: '', busy: false, res: null, err: '' },
  lcHTML() {
    const L = this.lc, app = Net.native();
    return `<form class="lc-search" id="lcForm" role="search">
        <input type="search" id="lcQ" value="${esc(L.q)}" placeholder="Buscar en La Cuerda: artista o canción" aria-label="Buscar en La Cuerda" autocomplete="off" enterkeyhint="search">
        <button type="submit" class="btn btn-soft" ${L.busy ? 'disabled' : ''}>${icon('search-line')}${L.busy ? 'Buscando…' : 'Buscar'}</button>
      </form>
      ${app ? '' : `<p class="lc-hint">Se abre La Cuerda en otra pestaña: entra en la canción, copia desde el primer acorde y pégala aquí. En la app de Android los resultados salen aquí mismo.</p>`}
      <div id="lcRes">${this.lcResHTML()}</div>`;
  },
  lcResHTML() {
    const L = this.lc;
    if (L.err) return `<p class="imp-warn">${icon('error-warning-line')}${esc(L.err)}</p>`;
    if (!L.res) return '';
    if (!L.res.results.length) return `<p class="imp-warn">${icon('information-line')}No hay resultados para «${esc(L.q)}».</p>`;
    // primero las que tienen acordes; dentro de cada canción, las versiones de acordes antes que las tablaturas
    const rows = L.res.results.map((r, i) => ({ r, i, vs: r.versions.filter((v) => v.type === 'R' || v.type === 'T').sort((a, b) => (a.type === b.type ? 0 : a.type === 'R' ? -1 : 1)) })).filter((x) => x.vs.length);
    return `<div class="lc-list">${rows.slice(0, 40).map(({ r, i, vs }) => `<div class="lc-row"><div class="lc-name"><b>${esc(r.title)}</b><span>${esc(r.artist)}</span></div>
      <div class="lc-vers">${vs.slice(0, 5).map((v) => `<button type="button" class="lc-v" data-lc="${i}:${v.v}" title="${v.label}, versión ${v.v}">${v.type === 'R' ? 'Acordes' : 'Tab'}${vs.filter((x) => x.type === v.type).length > 1 ? ` ${vs.filter((x) => x.type === v.type).indexOf(v) + 1}` : ''}</button>`).join('')}</div></div>`).join('')}</div>
      ${L.res.total > L.res.results.length ? `<p class="lc-hint">Hay ${L.res.total} resultados; escribe también el artista para afinar.</p>` : ''}`;
  },
  async lcSearch(q) {
    q = q.trim(); if (!q) return;
    this.lc.q = q;
    if (!Net.native()) { window.open(lcSearchURL(q), '_blank', 'noopener'); return; }
    Object.assign(this.lc, { busy: true, err: '', res: null }); this.renderLc();
    try { this.lc.res = await LaCuerda.search(q); }
    catch (err) { console.error(err); this.lc.err = 'No he podido conectar con La Cuerda. Comprueba la conexión.'; }
    this.lc.busy = false; this.renderLc();
  },
  async lcOpen(i, v) {
    const r = this.lc.res?.results[i]; if (!r) return;
    toast('Abriendo la canción…', 2000, 'music-2-line');
    try {
      const s = await LaCuerda.song(r, v);
      Object.assign(this.draft, { text: s.text, title: this.draft.title || s.title || r.title, artist: this.draft.artist || s.artist || r.artist, from: 'La Cuerda' });
      this.lc.res = null; this.render(); $('#impSave').disabled = !this.lastOk;
      toast('La Cuerda no dice la velocidad: ajústala o pulsa «Marcar el pulso» al ritmo de la canción.', 6000, 'pulse-line');
    } catch (err) { console.error(err); toast('No he podido abrir esa versión. Prueba con otra.'); }
  },
  renderLc() {
    const f = $('#lcForm'); if (!f) return;
    const btn = f.querySelector('button'); btn.disabled = this.lc.busy; btn.innerHTML = `${icon('search-line')}${this.lc.busy ? 'Buscando…' : 'Buscar'}`;
    $('#lcRes').innerHTML = this.lcResHTML();
  },
  // ---------- desde una grabación ----------
  audioHTML() {
    const d = this.draft, a = this.aud;
    if (d.kind === 'audio') {
      const ico = d.src === 'mic' ? 'mic-line' : d.src === 'tab' ? 'computer-line' : 'disc-line';
      return `<div class="imp-file">${icon(ico)}<div><b>${esc(d.file || 'Grabación')}</b><span>${mmss(d.duration)} · tono ${chordLabel(keyName(d.key, d.transpose))} · ${d.bpb}/4</span></div>${this.editing ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-imp="unaudio">Quitar</button>`}</div>
        <div class="imp-opts">
          <div class="imp-opt"><span>Velocidad</span>
            <div class="stepper-num"><button type="button" class="btn btn-soft btn-icon btn-sm" data-imp="bpm-" aria-label="Más lenta">−</button><b class="num" id="impBpm">${d.bpm}</b><span class="muted">ppm</span><button type="button" class="btn btn-soft btn-icon btn-sm" data-imp="bpm+" aria-label="Más rápida">+</button></div></div>
          <div class="imp-opt"><span>Pulso</span>
            <button type="button" class="btn btn-ghost btn-sm" data-imp="tempo-half" title="El clic va el doble de rápido de lo que contarías">Contar a la mitad</button>
            <button type="button" class="btn btn-ghost btn-sm" data-imp="tempo-double" title="El clic va la mitad de rápido de lo que contarías">Contar al doble</button></div>
          ${d.easy ? `<div class="imp-opt"><span>Tono</span><div class="seg" role="group">
            <button type="button" data-imp-key="0" aria-pressed="${!d.transpose}">Original · ${chordLabel(keyName(d.key))}</button>
            <button type="button" data-imp-key="${d.easy}" aria-pressed="${d.transpose === d.easy}">Sin cejilla · ${chordLabel(keyName(d.key, d.easy))}</button></div></div>` : ''}
        </div>`;
    }
    if (a?.phase === 'rec') return `<div class="imp-rec"><span class="rec-dot" aria-hidden="true"></span><b>Escuchando… <span class="num" id="impRecTime">0:00</span></b>
      <p>${a.kind === 'tab' ? 'Pon la canción desde el principio en la otra pestaña. Cuando acabe, pulsa «Terminar».' : 'Pon la canción desde el principio cerca del micrófono. Cuando acabe, pulsa «Terminar».'}</p>
      <div class="imp-src"><button type="button" class="btn btn-primary" data-imp="astop">${icon('check-line')}Terminar</button><button type="button" class="btn btn-ghost" data-imp="acancel">Cancelar</button></div></div>`;
    if (a?.phase === 'busy') return `<div class="imp-rec"><b id="impProgLabel">${esc(a.label)}</b><div class="imp-prog"><i id="impProgBar"></i></div><p>Tarda unos segundos por cada minuto de canción.</p></div>`;
    return `<div class="imp-drop">${icon('disc-line')}<b>Saca los acordes de una canción</b>
      <p>Traste la escucha y saca el tempo, el compás y los acordes. Todo se hace en este dispositivo.</p>
      <div class="imp-src">
        <button type="button" class="btn btn-primary" data-imp="afile">${icon('upload-2-line')}Archivo de audio o vídeo</button>
        ${AudioSource.canTab() ? `<button type="button" class="btn btn-soft" data-imp="atab">${icon('computer-line')}Escuchar otra pestaña</button>` : ''}
        ${AudioSource.canMic() ? `<button type="button" class="btn btn-soft" data-imp="amic">${icon('mic-line')}Con el micrófono</button>` : ''}
      </div></div>`;
  },
  audioPreview() {
    const d = this.draft;
    if (d.kind !== 'audio') return `<div class="imp-empty">${icon('disc-line')}<b>Desde una grabación</b>
      <ol><li>Elige un archivo de audio o vídeo de la canción${AudioSource.canTab() ? ', o ponla en otra pestaña (por ejemplo, en YouTube) y pulsa «Escuchar otra pestaña». Marca «Compartir también el audio»' : ''}.</li>
      <li>Traste saca el tempo y los acordes de cada compás. Con un archivo tarda unos segundos; con una pestaña, lo que dure la canción.</li>
      <li>Revisa los acordes, elige el tono y guarda. Tendrás los niveles Fácil, Arpegio y Difícil.</li></ol>
      <p class="imp-warn">${icon('information-line')}Es un borrador: suele acertar el tempo y la mayoría de los acordes, pero no la letra ni la melodía. Va mejor con canciones de guitarra o piano y acordes claros.</p></div>`;
    const track = audioTrack(d), list = [...new Set(track.map((c) => c.chord))];
    list.forEach((id) => this.chord(id));
    this.lastOk = track.length > 0;
    const mins = d.total / d.bpm, stars = this.difficulty(list), capo = capoFor(d.transpose);
    const chips = list.map((id) => { const c = CHORDS[id]; return `<span class="imp-chord ${c.generated ? 'new' : ''}">${chordLabel(id)}${c.barre && id !== 'F_easy' ? '<small>cejilla</small>' : ''}</span>`; }).join('');
    return `<div class="imp-sum">
        <div><b class="num">${list.length}</b><span>acordes</span></div>
        <div><b class="num">${Math.ceil((d.total - (d.pickup || 0)) / d.bpb)}</b><span>compases</span></div>
        <div><b class="num">${mmss(mins * 60)}</b><span>minutos</span></div>
        <div><span class="dots">${[1, 2, 3].map((k) => `<i class="${k <= stars ? 'on' : ''}"></i>`).join('')}</span><span>${['', 'fácil', 'media', 'difícil'][stars]}</span></div>
      </div>
      <div class="imp-chords">${chips}</div>
      <p class="imp-warn">${icon('information-line')}Es un borrador sacado de la grabación: el tempo y la mayoría de los acordes suelen estar bien, pero repásalos tocando en Difícil.</p>
      ${d.transpose ? `<p class="imp-warn">${icon('information-line')}${capo ? `Está en un tono más fácil. Para tocar a la vez que la grabación, pon la cejilla (capo) en el traste ${capo}.` : 'Está en un tono más fácil, distinto del de la grabación.'}</p>` : ''}
      ${d.cut ? `<p class="imp-warn">${icon('error-warning-line')}Solo he escuchado los 8 primeros minutos.</p>` : ''}
      <p class="imp-warn">${icon('pulse-line')}Si al tocarla el clic va el doble de rápido de lo que contarías, pulsa «Contar a la mitad»; si va a la mitad, «Contar al doble».</p>
      <div class="imp-part"><h4>Compases<span>${d.bpb}/4</span></h4>${this.barsHTML(track, d.total, d.bpb, d.pickup || 0)}</div>`;
  },
  // acordes de cada compás, en filas de cuatro
  barsHTML(track, total, bpb, pickup) {
    const starts = pickup ? [0] : []; for (let b = pickup; b < total; b += bpb) starts.push(b);
    let prev = null;
    return `<div class="imp-bars">${starts.map((b0, i) => {
      const b1 = starts[i + 1] ?? total, ids = track.filter((c) => c.t < b1 - 1e-6 && c.t + c.dur > b0 + 1e-6).map((c) => c.chord);
      const same = ids.length === 1 && ids[0] === prev; prev = ids[ids.length - 1] ?? prev;
      return `<span class="${same ? 'same' : ''}">${ids.map((id) => chordLabel(id)).join(' ') || '—'}</span>`;
    }).join('')}</div>`;
  },
  async openAudio(file) {
    if (!file) return;
    $('#impAudio').value = '';
    this.aud = { phase: 'busy', label: 'Abriendo el archivo' }; this.render(); $('#impSave').disabled = true;
    let src;
    try { src = await AudioSource.fromFile(file); } catch (err) {
      console.error(err); this.aud = null; this.render();
      toast('No he podido abrir ese archivo. Prueba con uno de audio (mp3, m4a, wav, ogg) o de vídeo (mp4, webm).'); return;
    }
    await this.analyze(src, file.name.replace(/\.[^.]+$/, ''), 'file');
  },
  async record(kind) {
    try {
      const h = await AudioSource.record(kind, (s) => { const el = $('#impRecTime'); if (el) el.textContent = mmss(s); });
      this.aud = { phase: 'rec', kind, h }; this.render(); $('#impSave').disabled = true;
      const src = await h.done;
      if (src.secs < 15) { this.aud = null; this.render(); toast('Ha durado muy poco. Deja sonar al menos medio minuto de la canción.'); return; }
      await this.analyze(src, kind === 'tab' ? 'Sonido de otra pestaña' : 'Grabado con el micrófono', kind);
    } catch (err) {
      this.aud = null; this.render();
      if (err.name === 'Cancel') return;
      if (err.name === 'NoAudio') toast('No llega sonido de esa pestaña. Al elegirla, marca «Compartir también el audio de la pestaña».', 8000);
      else if (err.name === 'NotAllowedError') toast(kind === 'tab' ? 'No se ha compartido ninguna pestaña.' : 'No hay permiso para usar el micrófono.');
      else { console.error(err); toast('No he podido grabar el sonido.'); }
    }
  },
  async analyze(src, name, kind) {
    this.aud = { phase: 'busy', label: 'Preparando el audio' }; this.render(); $('#impSave').disabled = true;
    try {
      const r = await analyzeAudio(src.x, src.sr, { progress: (p, label) => {
        const bar = $('#impProgBar'), l = $('#impProgLabel');
        if (bar) bar.style.width = `${Math.round(p * 100)}%`; if (l && label) l.textContent = label;
      } });
      if (!r.chords.length) throw new Error('sin acordes');
      const chords = r.chords.map((c) => [c.chord, c.t, c.dur]), d = this.draft;
      this.draft = { kind: 'audio', title: d.title || (kind === 'file' ? name : ''), artist: d.artist, bpm: clamp(r.bpm, 40, 220), bpb: r.bpb, pickup: r.pickup, total: r.total,
        chords, key: { tonic: r.key.tonic, minor: r.key.minor }, transpose: 0, easy: easiestShift(chords), tuning: r.tuning, src: kind, file: name, duration: Math.round(src.secs), cut: !!src.cut };
    } catch (err) { console.error(err); toast('No he podido sacar los acordes de esa grabación.'); }
    this.aud = null; this.render(); $('#impSave').disabled = !this.lastOk;
  },
  scale(f) {
    const d = this.draft, n = scaleTempo(d, f);
    if (n.bpm < 40 || n.bpm > 220) { toast(f < 1 ? 'Ya va muy lenta para contarla a la mitad.' : 'Ya va muy rápida para contarla al doble.', 4000, 'information-line'); return; }
    this.draft = { ...d, ...n, easy: easiestShift(n.chords) }; if (d.transpose) this.draft.transpose = this.draft.easy;
    this.render(); $('#impSave').disabled = !this.lastOk;
  },
  save() {
    const d = this.draft;
    if ((!d.kind && !d.text.trim()) || !this.lastOk) return;
    const base = { id: this.editing || 'u' + Date.now().toString(36), title: d.title.trim() || 'Sin título', artist: d.artist.trim(), bpm: d.bpm };
    const e = d.kind === 'tab' ? { ...base, kind: 'tab', bpb: d.bpb, pickup: d.pickup, total: d.total, ev: d.ev, file: d.file }
      : d.kind === 'audio' ? { ...base, kind: 'audio', bpb: d.bpb, pickup: d.pickup, total: d.total, chords: d.chords, key: d.key, transpose: d.transpose, easy: d.easy, tuning: d.tuning, src: d.src, file: d.file, duration: d.duration, cut: d.cut }
      : { ...base, text: d.text, bars: d.bars };
    const i = this.list.findIndex((x) => x.id === e.id);
    if (i >= 0) this.list[i] = e; else this.list.unshift(e);
    if (!store.set('mysongs', this.list)) { this.list = this.list.filter((x) => x !== e); toast('No queda sitio en este navegador para guardar la canción. Borra alguna de las tuyas.'); return; }
    const song = this.register(e);
    Songs.cat = 'all'; Songs.render();
    toast(this.editing ? 'Canción guardada.' : 'Canción añadida a tu lista.', 3000, 'check-line');
    this.close(song);
  },
  remove() {
    if (!confirm('¿Borrar esta canción de tu lista?')) return;
    this.list = this.list.filter((x) => x.id !== this.editing); store.set('mysongs', this.list);
    const i = SONGS.findIndex((s) => s.id === this.editing); if (i >= 0) SONGS.splice(i, 1);
    this.fromPlayer = false; Player.song = null; this.close();
  },
  init() {
    const root = $('#songImport');
    root.addEventListener('input', (e) => {
      if (e.target.id === 'impText') { this.draft.text = e.target.value; this.refresh(); }
      if (e.target.id === 'impTitle') this.draft.title = e.target.value;
      if (e.target.id === 'impArtist') this.draft.artist = e.target.value;
      if (e.target.id === 'lcQ') this.lc.q = e.target.value;
    });
    root.addEventListener('change', (e) => {
      if (e.target.id === 'impFile') this.openFile(e.target.files[0]);
      if (e.target.id === 'impTrack') this.setTrack(+e.target.value);
      if (e.target.id === 'impAudio') this.openAudio(e.target.files[0]);
    });
    root.addEventListener('submit', (e) => { if (e.target.id === 'lcForm') { e.preventDefault(); this.lcSearch($('#lcQ').value); } });
    root.addEventListener('click', (e) => {
      const lv = e.target.closest('[data-lc]');
      if (lv) { const [i, v] = lv.dataset.lc.split(':').map(Number); this.lcOpen(i, v); return; }
      const m = e.target.closest('[data-imp-mode]');
      if (m) {
        if (this.aud) return; // grabando o analizando
        this.mode = m.dataset.impMode;
        const want = { text: undefined, file: 'tab', audio: 'audio' }[this.mode];
        if (this.draft.kind && this.draft.kind !== want) { this.draft = { title: this.draft.title, artist: this.draft.artist, text: '', bpm: 90, bars: '2' }; this.score = null; this.tracks = []; }
        this.render(); $('#impSave').disabled = !this.lastOk; return;
      }
      const k = e.target.closest('[data-imp-key]');
      if (k) { this.draft.transpose = +k.dataset.impKey; this.render(); $('#impSave').disabled = !this.lastOk; return; }
      const b = e.target.closest('[data-imp],[data-imp-bars]'); if (!b) return;
      if (b.dataset.impBars) { this.draft.bars = b.dataset.impBars; $$('[data-imp-bars]', root).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); this.refresh(); return; }
      const a = b.dataset.imp;
      if (a === 'back') this.close();
      if (a === 'save') this.save();
      if (a === 'delete') this.remove();
      if (a === 'bpm-') this.setBpm(this.draft.bpm - 5);
      if (a === 'bpm+') this.setBpm(this.draft.bpm + 5);
      if (a === 'tap') this.tap();
      if (a === 'file') $('#impFile').click();
      if (a === 'afile') $('#impAudio').click();
      if (a === 'atab') this.record('tab');
      if (a === 'amic') this.record('mic');
      if (a === 'astop') this.aud?.h?.stop();
      if (a === 'acancel') this.aud?.h?.cancel();
      if (a === 'tempo-half' || a === 'tempo-double') this.scale(a === 'tempo-half' ? 0.5 : 2);
      if (a === 'unaudio') { this.draft = { title: this.draft.title, artist: this.draft.artist, text: '', bpm: 90, bars: '2' }; this.render(); $('#impSave').disabled = true; }
      if (a === 'unfile') { this.draft = { title: this.draft.title, artist: this.draft.artist, text: '', bpm: 90, bars: '2' }; this.score = null; this.tracks = []; this.render(); $('#impSave').disabled = true; }
    });
    $('#songAdd').addEventListener('click', () => this.open());
    $('#plEdit').addEventListener('click', () => this.open(Player.song?.id));
  },
};
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const cap = (s) => { const t = String(s || '').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
