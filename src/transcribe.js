/* ============================================================
   Sacar una canción de una grabación: tempo, pulsos, compás y acordes.
   Todo ocurre en el navegador (o en Node, para las pruebas) sobre las muestras ya decodificadas.

   1. Afinación de la grabación: desvío medio de los picos del espectro respecto a La 440.
   2. Ataques: flujo espectral sobre el espectro logarítmico (ventana de 2048, un salto cada 11,6 ms).
   3. Tempo: autocorrelación de los ataques con preferencia por 70-160 ppm.
      Pulsos: programación dinámica (Ellis 2007), que sigue al músico aunque acelere un poco.
   4. Croma por pulso: energía de cada nota (Do…Si) en los agudos y aparte en los graves.
   5. Acordes: plantillas mayor y menor más el bajo, tonalidad estimada y Viterbi, que solo deja
      cambiar de acorde al empezar el compás o a mitad. El primer tiempo es el que mejor explica
      dónde cambian los acordes.
   Funciones puras: se prueban en Node (test/dsp.test.js).
   ============================================================ */
const TRL = typeof makeFFT === 'undefined' ? require('./listen.js') : { makeFFT, hannWin };
const TR_SR = 22050;
const TR_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const trTick = () => new Promise((r) => setTimeout(r, 0));

// remuestreo a 22 050 Hz con filtro paso bajo (sinc con ventana de Hann)
function resampleTo(x, sr, to = TR_SR) {
  if (Math.abs(sr - to) < 1) return Float32Array.from(x);
  const ratio = sr / to, n = Math.floor(x.length / ratio), out = new Float32Array(n);
  const fc = 0.5 * Math.min(1, 1 / ratio) * 0.92, H = Math.ceil(8 * Math.max(1, ratio));
  for (let i = 0; i < n; i++) {
    const c = i * ratio, k0 = Math.max(0, Math.ceil(c - H)), k1 = Math.min(x.length - 1, Math.floor(c + H));
    let s = 0, ws = 0;
    for (let k = k0; k <= k1; k++) {
      const d = k - c, w = (0.5 + 0.5 * Math.cos(Math.PI * d / H)) * (d === 0 ? 1 : Math.sin(2 * Math.PI * fc * d) / (Math.PI * d * 2 * fc));
      s += x[k] * w; ws += w;
    }
    out[i] = ws ? s / ws : 0;
  }
  return out;
}

// recorre la señal en ventanas: cb(i, magnitudes)
async function stft(x, N, hop, cb, progress) {
  const fft = TRL.makeFFT(N), win = TRL.hannWin(N), buf = new Float32Array(N), m = new Float32Array(N >> 1);
  const frames = Math.max(1, Math.floor((x.length - N) / hop) + 1);
  for (let i = 0; i < frames; i++) {
    const o = i * hop;
    for (let k = 0; k < N; k++) buf[k] = (x[o + k] || 0) * win[k];
    fft(buf, m, 2 / N);
    cb(i, m);
    if ((i & 255) === 255) { if (progress) progress(i / frames); await trTick(); }
  }
  return frames;
}

/* ---------- afinación ---------- */
// desvío de la grabación en cents (−50…50) respecto a La 440: media circular de los picos
function estimateTuning(spectra, sr, N) {
  let sx = 0, sy = 0;
  const binHz = sr / N, lo = Math.ceil(90 / binHz), hi = Math.floor(1600 / binHz);
  for (const m of spectra) {
    let mx = 0; for (let k = lo; k <= hi; k++) if (m[k] > mx) mx = m[k];
    const thr = mx * 0.1;
    for (let k = lo; k <= hi; k++) {
      if (m[k] < thr || m[k] <= m[k - 1] || m[k] < m[k + 1]) continue;
      const a = Math.log(m[k - 1] + 1e-12), b = Math.log(m[k]), c = Math.log(m[k + 1] + 1e-12);
      const p = 0.5 * (a - c) / (a - 2 * b + c || 1e-12), f = (k + Math.max(-0.5, Math.min(0.5, p))) * binHz;
      const midi = 69 + 12 * Math.log2(f / 440), ang = 2 * Math.PI * (midi - Math.round(midi));
      sx += m[k] * Math.cos(ang); sy += m[k] * Math.sin(ang);
    }
  }
  return sx || sy ? Math.round((Math.atan2(sy, sx) / (2 * Math.PI)) * 100) : 0;
}

/* ---------- croma ---------- */
const SEMI_LO = 28, SEMI_HI = 88; // Mi 1 … Mi 6
// cada franja del espectro reparte su energía entre los dos semitonos más cercanos
function semitoneMap(sr, N, cents) {
  const binHz = sr / N, out = [];
  for (let k = 1; k < N >> 1; k++) {
    const midi = 69 + 12 * Math.log2((k * binHz) / 440) - cents / 100;
    if (midi < SEMI_LO - 0.5 || midi > SEMI_HI + 0.5) continue;
    const m = Math.round(midi), d = midi - m, w = Math.cos(Math.PI * d) ** 2;
    out.push([k, m - SEMI_LO, w]);
  }
  return out;
}
function semitones(mag, map) {
  const s = new Float32Array(SEMI_HI - SEMI_LO + 1);
  for (const [k, j, w] of map) s[j] += w * mag[k] * mag[k];
  for (let j = 0; j < s.length; j++) s[j] = Math.sqrt(s[j]);
  return s;
}

/* ---------- ataques y tempo ---------- */
function onsetEnvelope(frames) {
  const n = frames.length, env = new Float32Array(n);
  for (let i = 1; i < n; i++) { let s = 0; const a = frames[i], b = frames[i - 1]; for (let k = 0; k < a.length; k++) { const d = a[k] - b[k]; if (d > 0) s += d; } env[i] = s; }
  // se quita la media local (medio segundo) y se normaliza
  const W = 22, out = new Float32Array(n); let acc = 0;
  const pre = new Float64Array(n + 1); for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + env[i];
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - W), b = Math.min(n, i + W + 1); out[i] = Math.max(0, env[i] - (pre[b] - pre[a]) / (b - a)); acc += out[i] * out[i]; }
  const sd = Math.sqrt(acc / Math.max(1, n)) || 1;
  for (let i = 0; i < n; i++) out[i] /= sd;
  return out;
}

// periodo del pulso en ventanas. Se suma la autocorrelación en 1…8 veces el periodo (hasta dos compases):
// así gana el pulso que encaja con el compás y no uno de 3/4 del pulso, típico del swing y el funk.
// Preferencia log-normal centrada en 110 ppm (los humanos marcan 70-160)
function estimateTempo(env, fps, lo = 50, hi = 220) {
  const n = env.length, minL = Math.floor((60 * fps) / hi), maxL = Math.ceil((60 * fps) / lo);
  const ac = new Float32Array(maxL * 9 + 2);
  for (let L = 1; L < ac.length; L++) { let s = 0; for (let i = L; i < n; i++) s += env[i] * env[i - L]; ac[L] = s / Math.max(1, n - L); }
  const at = (x) => { const i = Math.floor(x), f = x - i; return ac[i] * (1 - f) + ac[i + 1] * f; };
  let best = null;
  for (let L = minL; L <= maxL; L += 0.25) {
    let s = 0, w = 0; for (let k = 1; k <= 8; k++) { if (L * k + 1 >= ac.length) break; s += at(L * k); w++; }
    const bpm = (60 * fps) / L, sc = (s / w) * Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    if (!best || sc > best.sc) best = { L, sc, bpm };
  }
  return { period: best.L, bpm: best.bpm };
}

// pulsos por programación dinámica: premia caer en ataques y castiga apartarse del periodo
function trackBeats(env, period, tight = 120) {
  const n = env.length, score = new Float32Array(n), back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  for (let i = 0; i < n; i++) {
    let best = -Infinity, arg = -1;
    for (let p = i - hi; p <= i - lo; p++) {
      if (p < 0) continue;
      const v = score[p] - tight * Math.log((i - p) / period) ** 2;
      if (v > best) { best = v; arg = p; }
    }
    score[i] = env[i] + (arg >= 0 ? Math.max(0, best) : 0);
    back[i] = arg >= 0 && best > 0 ? arg : -1;
  }
  // el último pulso: el de mayor puntuación en el último periodo
  let end = n - 1; for (let i = Math.max(0, n - Math.round(period)); i < n; i++) if (score[i] > score[end]) end = i;
  const beats = []; for (let i = end; i >= 0; i = back[i]) beats.push(i);
  beats.reverse();
  // se completan hacia atrás los pulsos del principio que el camino no cubre
  while (beats[0] - period > 0) beats.unshift(Math.round(beats[0] - period));
  return beats;
}

/* ---------- acordes ---------- */
// plantillas: 12 mayores y 12 menores. Raíz algo más fuerte que la tercera y la quinta
const QUALS = [['', [0, 4, 7]], ['m', [0, 3, 7]]];
function chordTemplates(harm = 0) {
  const out = [];
  for (const [q, iv] of QUALS) for (let r = 0; r < 12; r++) {
    const t = new Float32Array(12); iv.forEach((x, k) => { const p = (r + x) % 12; t[p] += k === 0 ? 1.1 : k === 1 ? 0.9 : 1; t[(p + 7) % 12] += harm; t[(p + 4) % 12] += harm * 0.5; });
    out.push({ id: TR_NAMES[r] + q, root: r, minor: q === 'm', t });
  }
  return out;
}
// Krumhansl-Kessler
const KEY_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KEY_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function pearson(a, b) {
  const n = a.length, ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n;
  let d = 0, x = 0, y = 0; for (let i = 0; i < n; i++) { d += (a[i] - ma) * (b[i] - mb); x += (a[i] - ma) ** 2; y += (b[i] - mb) ** 2; }
  return x && y ? d / Math.sqrt(x * y) : 0;
}
function estimateKey(chroma) {
  let best = { tonic: 0, minor: false, r: -2 };
  for (let k = 0; k < 12; k++) for (const minor of [false, true]) {
    const prof = (minor ? KEY_MIN : KEY_MAJ).map((_, i, p) => p[(i - k + 12) % 12]);
    const r = pearson(chroma, prof); if (r > best.r) best = { tonic: k, minor, r };
  }
  return best;
}
// acordes propios de la tonalidad (en su relativo mayor): I ii iii IV V vi, y el V mayor del menor
function diatonic(key) {
  const T = key.minor ? (key.tonic + 3) % 12 : key.tonic, set = new Set();
  [[0, ''], [2, 'm'], [4, 'm'], [5, ''], [7, ''], [9, 'm']].forEach(([o, q]) => set.add(TR_NAMES[(T + o) % 12] + q));
  if (key.minor) set.add(TR_NAMES[(key.tonic + 7) % 12]);
  return set;
}

const norm2 = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s); return s ? v.map((x) => x / s) : v; };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

// puntuación de cada acorde en cada pulso: parecido de los agudos con la plantilla y bajo en la raíz
function chordScores(beatChroma, beatBass, tpls, bassW = 1) {
  return beatChroma.map((c, j) => {
    const cn = norm2(c), b = beatBass[j], bs = b.reduce((s, x) => s + x, 0) || 1;
    return tpls.map((t) => dot(cn, norm2(t.t)) + bassW * (b[t.root] / bs + 0.5 * b[(t.root + 7) % 12] / bs));
  });
}

// Viterbi: el acorde solo puede cambiar donde pen[j] es finito
function viterbi(scores, prior, pen, kappa = 12) {
  const n = scores.length, K = prior.length;
  if (!n) return [];
  let v = scores[0].map((s, k) => kappa * s + prior[k]);
  const back = [];
  for (let j = 1; j < n; j++) {
    let bi = 0; for (let k = 1; k < K; k++) if (v[k] > v[bi]) bi = k;
    const bk = new Int16Array(K), nv = new Array(K);
    for (let k = 0; k < K; k++) {
      const change = v[bi] - pen[j];
      if (change > v[k] && bi !== k) { nv[k] = change; bk[k] = bi; } else { nv[k] = v[k]; bk[k] = k; }
      nv[k] += kappa * scores[j][k] + prior[k];
    }
    back.push(bk); v = nv;
  }
  let k = 0; for (let i = 1; i < K; i++) if (v[i] > v[k]) k = i;
  const path = new Array(n); path[n - 1] = k;
  for (let j = n - 1; j > 0; j--) { k = back[j - 1][k]; path[j - 1] = k; }
  return path;
}

/* ---------- 1. lo que se mide una sola vez (lo más lento) ----------
   x: muestras mono, sr: su frecuencia. progress(fracción, fase) para la barra de progreso. */
async function extractFeatures(x, sr, progress) {
  const prog = progress || (() => {});
  prog(0, 'Preparando el audio');
  const y = resampleTo(x, sr, TR_SR); await trTick();
  // ataques: espectro logarítmico en bandas de 1/6 de octava
  const NO = 2048, HO = 256, fps = TR_SR / HO;
  const edges = []; for (let f = 40; f < 10000; f *= 2 ** (1 / 6)) edges.push(Math.round(f / (TR_SR / NO)));
  const logFrames = [];
  await stft(y, NO, HO, (i, m) => {
    const b = new Float32Array(edges.length - 1);
    for (let e = 0; e < b.length; e++) { let s = 0; for (let k = edges[e]; k < Math.max(edges[e] + 1, edges[e + 1]); k++) s += m[k]; b[e] = Math.log1p(1000 * s); }
    logFrames.push(b);
  }, (f) => prog(0.05 + 0.3 * f, 'Buscando el ritmo'));
  const env = onsetEnvelope(logFrames);
  const loud = Float32Array.from(logFrames, (b) => b.reduce((s, v) => s + v, 0));
  logFrames.length = 0;
  // notas: ventana larga (8192 = 0,37 s) para separar los semitonos graves
  const NC = 8192, HC = 1024, specs = [];
  await stft(y, NC, HC, (i, m) => { specs.push(m.slice(0, 640)); }, (f) => prog(0.35 + 0.55 * f, 'Escuchando las notas'));
  const tuning = estimateTuning(specs.filter((_, i) => i % 3 === 0), TR_SR, NC);
  const map = semitoneMap(TR_SR, NC, tuning);
  const semis = specs.map((m) => semitones(m, map));
  prog(0.95, 'Buscando los acordes'); await trTick();
  return { env, loud, fps, off: NO / 2 / TR_SR, semis, cfps: TR_SR / HC, coff: NC / 2 / TR_SR, tuning, duration: x.length / sr };
}

// 2. pulsos. bpm: el que elige la persona (doble o mitad del detectado); si no, el detectado
function findBeats(feat, bpm) {
  const det = estimateTempo(feat.env, feat.fps), period = bpm ? (60 * feat.fps) / bpm : det.period;
  const frames = trackBeats(feat.env, period);
  return { detected: det.bpm, bpm: bpm || det.bpm, frames, times: frames.map((i) => i / feat.fps + feat.off) };
}

// croma de cada pulso: acompañamiento (Do 3 a Do 5; por encima suelen ir la voz y los solos) y graves
// (hasta Sol 3). Mediana de las ventanas cuyo centro cae dentro, para que las notas de paso pesen poco
function beatChroma(feat, times, bpm, trebleLo = 48, trebleHi = 72, agg = 'median') {
  const bt = [...times, times[times.length - 1] + 60 / bpm], treble = [], bass = [], loud = [];
  for (let j = 0; j < times.length; j++) {
    const a = Math.max(0, Math.floor((bt[j] - feat.coff) * feat.cfps)), b = Math.max(a + 1, Math.floor((bt[j + 1] - feat.coff) * feat.cfps));
    const cs = [], lows = [];
    for (let i = a; i < b && i < feat.semis.length; i++) {
      const s = feat.semis[i], c = new Float32Array(12), low = new Float32Array(12);
      for (let k = 0; k < s.length; k++) { const midi = k + SEMI_LO, pc = midi % 12; if (midi >= trebleLo && midi <= trebleHi) c[pc] += s[k]; if (midi <= 55) low[pc] += s[k] * (midi < 40 ? 1 : 1 - (midi - 40) / 16); }
      cs.push(c); lows.push(low);
    }
    const red = (arr) => Array.from({ length: 12 }, (_, k) => {
      if (!arr.length) return 0;
      if (agg === 'median') { const v = arr.map((x) => x[k]).sort((p, q) => p - q); return v[v.length >> 1]; }
      return arr.reduce((s, x) => s + x[k], 0) / arr.length;
    });
    treble.push(red(cs).map((v) => Math.log1p(100 * v)));
    bass.push(red(lows));
    const la = Math.floor((bt[j] - feat.off) * feat.fps), lb = Math.floor((bt[j + 1] - feat.off) * feat.fps);
    let L = 0, nL = 0; for (let i = Math.max(0, la); i < Math.min(feat.loud.length, lb); i++) { L += feat.loud[i]; nL++; }
    loud.push(nL ? L / nL : 0);
  }
  return { treble, bass, loud };
}

// 3. tonalidad, primer tiempo y acordes
function findChords(feat, beats, opts = {}) {
  const { treble, bass, loud } = beatChroma(feat, beats.times, beats.bpm, opts.trebleLo, opts.trebleHi, opts.agg);
  const total = new Array(12).fill(0); treble.forEach((c) => c.forEach((v, k) => { total[k] += v; }));
  bass.forEach((c) => { const s = c.reduce((a, b) => a + b, 0) || 1; c.forEach((v, k) => { total[k] += (v / s) * 2; }); });
  const key = estimateKey(total);
  const tpls = chordTemplates(opts.harm ?? 0.2), inKey = diatonic(key);
  const prior = tpls.map((t) => (inKey.has(t.id) ? 0 : -(opts.outKey ?? 1.2)));
  const scores = chordScores(treble, bass, tpls, opts.bassW);
  const kappa = opts.kappa ?? 24, bpb = 4, P = opts.pen ?? 4, PM = opts.penMid ?? 5.5;
  // primer tiempo: donde más cambian los acordes cuando pueden cambiar en cualquier pulso
  const free = viterbi(scores, prior, new Array(scores.length).fill(P), kappa);
  let phase = 0, bestPh = -1;
  for (let ph = 0; ph < bpb; ph++) {
    let s = 0;
    for (let j = 1; j < free.length; j++) if (free[j] !== free[j - 1]) { const pos = (((j - ph) % bpb) + bpb) % bpb; s += pos === 0 ? 1 : pos === 2 ? 0.4 : 0; }
    for (let j = ph; j < beats.frames.length; j += bpb) s += 0.002 * feat.env[beats.frames[j]];
    if (s > bestPh) { bestPh = s; phase = ph; }
  }
  // ahora solo se cambia al empezar el compás o a mitad
  const pen = scores.map((_, j) => { const pos = (((j - phase) % bpb) + bpb) % bpb; return pos === 0 ? P : pos === 2 ? PM : 1e9; });
  const path = viterbi(scores, prior, pen, kappa).map((k) => tpls[k].id);
  // dónde empieza y acaba la música (pulsos con energía)
  const thr = Math.max(...loud) * 0.35;
  let first = loud.findIndex((v) => v > thr), last = loud.length - 1 - [...loud].reverse().findIndex((v) => v > thr);
  if (first < 0) { first = 0; last = loud.length - 1; }
  // el primer compás puede estar incompleto (anacrusa): sus pulsos van antes del primer tiempo
  const start = first - ((((first - phase) % bpb) + bpb) % bpb), s0 = Math.max(0, start), pickup = start < 0 ? bpb + start : 0;
  const chords = [];
  for (let j = s0; j <= last; j++) {
    const prev = chords[chords.length - 1];
    if (prev && prev.chord === path[j]) prev.dur += 1; else chords.push({ chord: path[j], t: j - s0, dur: 1 });
  }
  return { key: { tonic: key.tonic, minor: key.minor, name: TR_NAMES[key.tonic] + (key.minor ? 'm' : '') }, bpb, phase, firstBeat: s0, lastBeat: last, pickup, total: last - s0 + 1, chords, beatChords: path };
}

// todo junto. Devuelve también feat, para recalcular sin volver a escuchar si se cambia el tempo
async function analyzeAudio(x, sr, opts = {}) {
  const feat = await extractFeatures(x, sr, opts.progress);
  const beats = findBeats(feat, opts.bpm);
  const ch = findChords(feat, beats, opts);
  opts.progress?.(1, 'Listo');
  return { ...ch, bpm: Math.round(beats.bpm), bpmExact: beats.bpm, detectedBpm: beats.detected, beats: beats.times, tuning: feat.tuning, duration: feat.duration, feat };
}

/* ---------- de los acordes detectados a la canción ----------
   Los acordes se guardan como salen del análisis (con sostenidos) y se escriben al mostrarlos:
   con bemoles en las tonalidades que los usan (Mi♭, La♭…) y movidos de tono si se pide. */
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLAT_KEYS = new Set([5, 10, 3, 8, 1, 6]); // Fa Si♭ Mi♭ La♭ Re♭ Sol♭ mayores (y sus relativos menores)
function trChord(id) {
  const m = /^([A-G])([#b]?)(m?)$/.exec(id), pc = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  return { pc: (pc + 12) % 12, minor: !!m[3] };
}
const keyFlats = (key) => FLAT_KEYS.has(key.minor ? (key.tonic + 3) % 12 : key.tonic);
function moveChord(id, k = 0, flats = false) { const c = trChord(id); return (flats ? FLAT_NAMES : TR_NAMES)[(((c.pc + k) % 12) + 12) % 12] + (c.minor ? 'm' : ''); }
const moveKey = (key, k) => ({ tonic: (((key.tonic + k) % 12) + 12) % 12, minor: key.minor });
const keyName = (key, k = 0) => { const kk = moveKey(key, k); return moveChord(TR_NAMES[kk.tonic] + (kk.minor ? 'm' : ''), 0, keyFlats(kk)); };
// acordes que se tocan sin cejilla; Fa con la mini-cejilla cuenta a medias
const EASY_OPEN = new Set(['C', 'D', 'E', 'G', 'A', 'Am', 'Dm', 'Em']);
const chordCost = (id) => (EASY_OPEN.has(id) ? 0 : id === 'F' ? 1.5 : 3);
// cuántos semitonos mover la canción (−5…+6) para tocarla con acordes abiertos. chords: [[id, t, dur]]
function easiestShift(chords) {
  let best = { k: 0, cost: Infinity };
  for (let k = -5; k <= 6; k++) {
    let c = 0.01 * Math.abs(k); for (const [id, , dur] of chords) c += dur * chordCost(moveChord(id, k));
    if (c < best.cost - 1e-9) best = { k, cost: c };
  }
  return best.k;
}
// traste de la cejilla (capo) para que los acordes movidos suenen como la grabación; 0 si no hace falta o queda muy arriba
const capoFor = (k) => { const c = (((-k) % 12) + 12) % 12; return c && c <= 7 ? c : 0; };
// pista de acordes de una canción guardada (con tono elegido)
function audioTrack(e) {
  const k = e.transpose || 0, flats = keyFlats(moveKey(e.key, k));
  return e.chords.map(([id, t, dur]) => ({ chord: moveChord(id, k, flats), t, dur }));
}
// el pulso detectado iba al doble o a la mitad: se reescala sin volver a escuchar
function scaleTempo(e, f) {
  const q = (v) => (f < 1 ? Math.round(v * f) : v * f), out = [];
  for (const [id, t, dur] of e.chords) {
    const a = q(t), b = q(t + dur); if (b <= a) continue;
    const prev = out[out.length - 1];
    if (prev && prev[0] === id) prev[2] = b - prev[1]; else out.push([id, a, b - a]);
  }
  return { ...e, chords: out, total: Math.max(1, q(e.total)), pickup: q(e.pickup || 0) % (e.bpb || 4), bpm: Math.round(e.bpm * f) };
}

if (typeof module !== 'undefined') module.exports = { resampleTo, estimateTuning, semitoneMap, onsetEnvelope, estimateTempo, trackBeats, chordTemplates, estimateKey, diatonic, viterbi, extractFeatures, findBeats, findChords, analyzeAudio, TR_SR,
  moveChord, keyName, keyFlats, easiestShift, capoFor, audioTrack, scaleTempo };
