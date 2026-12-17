// Mide el motor de transcribe.js con grabaciones anotadas (GuitarSet: meta.json + <id>.wav en float32).
// node tools/eval-transcribe.js <carpeta> [filtro]
const fs = require('fs'), path = require('path');
const T = require('../src/transcribe.js');
const dir = process.argv[2], filt = process.argv[3] || '', opts = JSON.parse(process.env.OPTS || '{}');
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function readWav(f) {
  const b = fs.readFileSync(f); let o = 12, fmt, sr, data;
  while (o < b.length) { const id = b.toString('ascii', o, o + 4), len = b.readUInt32LE(o + 4); if (id === 'fmt ') { fmt = b.readUInt16LE(o + 8); sr = b.readUInt32LE(o + 12); } if (id === 'data') data = b.subarray(o + 8, o + 8 + len); o += 8 + len + (len & 1); }
  const x = fmt === 3 ? new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length)) : Float32Array.from({ length: data.length / 2 }, (_, i) => data.readInt16LE(i * 2) / 32768);
  return { x, sr };
}
// etiqueta de GuitarSet → 'C' / 'Cm' o null si no es mayor ni menor
function majmin(lab) {
  const [r, q0] = lab.split(':'); if (r === 'N' || !q0) return null;
  let pc = PC[r[0]] + (r.includes('#') ? 1 : 0) - (r.slice(1).includes('b') ? 1 : 0); pc = (pc + 12) % 12;
  const q = q0.split(/[(/]/)[0];
  if (['maj', '7', 'maj7', 'maj6', '9', ''].includes(q) && !q0.startsWith('(')) return pc + (q === '' ? '' : '');
  if (['min', 'min7', 'min6', 'min9'].includes(q)) return pc + 'm';
  return null;
}
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const toLab = (id) => { const m = /^([A-G]#?)(m?)$/.exec(id); return NAMES.indexOf(m[1]) + m[2]; };
(async () => {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'))).filter((m) => m.id.includes(filt));
  let tOk = 0, tOk2 = 0, cOk = 0, cN = 0, rOk = 0, n = 0; const t0 = Date.now();
  for (const m of meta) {
    const { x, sr } = readWav(path.join(dir, m.id + '.wav'));
    const r = await T.analyzeAudio(x, sr, opts);
    const ratio = r.bpmExact / m.tempo, ok1 = Math.abs(ratio - 1) < 0.04, ok2 = [0.5, 2, 1 / 3, 3, 2 / 3, 1.5].some((k) => Math.abs(ratio / k - 1) < 0.04);
    tOk += ok1; tOk2 += ok1 || ok2;
    // acordes cada 50 ms dentro de la parte con música
    let ok = 0, tot = 0, rootOk = 0;
    for (const c of m.chords) {
      const g = majmin(c.value); if (g === null) continue;
      for (let t = c.time + 0.025; t < c.time + c.duration; t += 0.05) {
        if (t < r.beats[0] || t > r.beats[r.beats.length - 1]) continue;
        let j = 0; while (j + 1 < r.beats.length && r.beats[j + 1] <= t) j++;
        const p = toLab(r.beatChords[j]); tot++; ok += p === g; rootOk += parseInt(p) === parseInt(g);
      }
    }
    cOk += ok; cN += tot; rOk += rootOk; n++;
    console.log(m.id.padEnd(22), `ppm ${r.bpmExact.toFixed(1).padStart(6)} / ${m.tempo}`, ok1 ? 'ok ' : ok2 ? 'x2 ' : 'MAL', `acordes ${(100 * ok / tot).toFixed(0).padStart(3)} %`, `tono ${r.key.name} (${m.key})`, `afin ${r.tuning}`);
  }
  console.log(`\n${n} pistas · tempo exacto ${(100 * tOk / n).toFixed(0)} % · con doble/mitad ${(100 * tOk2 / n).toFixed(0)} % · acordes (mayor/menor) ${(100 * cOk / cN).toFixed(1)} % · raíz ${(100 * rOk / cN).toFixed(1)} % · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
})();
