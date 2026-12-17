/* ============================================================
   Escuchar una canción para sacar sus acordes: desde un archivo de audio o vídeo, desde otra pestaña
   del navegador (Chrome y Edge de escritorio) o con el micrófono. Nada sale del dispositivo: se
   decodifica aquí y lo analiza transcribe.js.
   ============================================================ */
const AUDIO_MAX_SECS = 8 * 60;

const AudioSource = {
  // compartir el audio de una pestaña solo existe en los navegadores de escritorio
  canTab() { return !!navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent); },
  canMic() { return !!navigator.mediaDevices?.getUserMedia && !!window.MediaRecorder; },
  async decode(buf) {
    const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
    try { return await ctx.decodeAudioData(buf); } finally { ctx.close?.(); }
  },
  // mezcla los canales en uno y corta lo que pase de 8 minutos
  mono(ab) {
    const n = Math.min(ab.length, Math.round(AUDIO_MAX_SECS * ab.sampleRate)), x = new Float32Array(n), C = ab.numberOfChannels;
    for (let c = 0; c < C; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) x[i] += d[i] / C; }
    return { x, sr: ab.sampleRate, cut: ab.length > n, secs: n / ab.sampleRate };
  },
  async fromFile(file) { return this.mono(await this.decode(await file.arrayBuffer())); },
  /* Graba una pestaña ('tab') o el micrófono ('mic') hasta que se llama a stop() o se deja de compartir.
     onTick(segundos) mientras graba. done: promesa con las muestras. */
  async record(kind, onTick) {
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    let stream;
    if (kind === 'tab') {
      // Chrome exige pedir también la imagen; solo se usa el sonido
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio, preferCurrentTab: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', systemAudio: 'include' });
      if (!stream.getAudioTracks().length) { stream.getTracks().forEach((t) => t.stop()); throw Object.assign(new Error('La pestaña no comparte sonido'), { name: 'NoAudio' }); }
    } else stream = await navigator.mediaDevices.getUserMedia({ audio });
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported?.(m));
    const rec = new MediaRecorder(new MediaStream(stream.getAudioTracks()), mime ? { mimeType: mime, audioBitsPerSecond: 160000 } : undefined);
    const chunks = [], t0 = Date.now(); let cancelled = false;
    const stop = () => { if (rec.state !== 'inactive') rec.stop(); };
    const timer = setInterval(() => { const s = (Date.now() - t0) / 1000; onTick?.(s); if (s >= AUDIO_MAX_SECS) stop(); }, 250);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const done = new Promise((res, rej) => {
      rec.onstop = async () => {
        clearInterval(timer); stream.getTracks().forEach((t) => t.stop());
        if (cancelled) { rej(Object.assign(new Error('Cancelado'), { name: 'Cancel' })); return; }
        try { res(this.mono(await this.decode(await new Blob(chunks, { type: rec.mimeType }).arrayBuffer()))); } catch (err) { rej(err); }
      };
    });
    stream.getTracks().forEach((t) => t.addEventListener('ended', stop)); // la persona pulsa «Dejar de compartir»
    rec.start(1000);
    return { stop, cancel() { cancelled = true; stop(); }, done };
  },
};
