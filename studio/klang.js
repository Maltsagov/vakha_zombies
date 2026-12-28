// Macht aus einer rohen Aufnahme einen sauberen Satz: Rumpeln weg, Rauschen leiser, Stille abgeschnitten, klarer, gleich laut.
const Klang = (() => {
  const db = (x) => 20 * Math.log10(Math.max(x, 1e-9)), vonDb = (d) => 10 ** (d / 20);

  function filter(x, rate, art, f, q, gain = 0) {
    const w = 2 * Math.PI * f / rate, c = Math.cos(w), a = Math.sin(w) / (2 * q), A = 10 ** (gain / 40);
    const [b0, b1, b2, a0, a1, a2] = art === 'hoch'
      ? [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a]
      : [1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A];
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
    }
    return y;
  }

  function fft(re, im, zurueck) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let b = n >> 1;
      for (; j & b; b >>= 1) j ^= b;
      j ^= b;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let l = 2; l <= n; l <<= 1) {
      const w = (zurueck ? 2 : -2) * Math.PI / l, h = l >> 1;
      for (let k = 0; k < h; k++) {
        const c = Math.cos(w * k), s = Math.sin(w * k);
        for (let i = k; i < n; i += l) {
          const j = i + h, r = re[j] * c - im[j] * s, m = re[j] * s + im[j] * c;
          re[j] = re[i] - r; im[j] = im[i] - m; re[i] += r; im[i] += m;
        }
      }
    }
    if (zurueck) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  // Lautstärke in Stücken von 20 ms, in dB
  function stuecke(x, rate) {
    const n = Math.round(rate * 0.02), aus = [];
    for (let i = 0; i + n <= x.length; i += n) {
      let s = 0;
      for (let k = i; k < i + n; k++) s += x[k] * x[k];
      aus.push(db(Math.sqrt(s / n)));
    }
    return aus;
  }
  const anteil = (a, p) => [...a].sort((u, v) => u - v)[Math.min(a.length - 1, Math.floor(p * a.length))];

  // Rauschen: Die leisesten Stellen zeigen, wie der Raum allein klingt. Das wird überall leiser gemacht.
  function entrauschen(x, rate) {
    const N = 1024, H = 256, M = N / 2 + 1, fenster = Float32Array.from({ length: N }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)));
    const lang = new Float32Array(x.length + 2 * N);
    lang.set(x, N);
    const zahl = Math.floor((lang.length - N) / H), re = new Float64Array(N), im = new Float64Array(N), betrag = [];
    const hin = (t) => { for (let i = 0; i < N; i++) { re[i] = lang[t * H + i] * fenster[i]; im[i] = 0; } fft(re, im); };
    for (let t = 0; t < zahl; t++) {
      hin(t);
      const b = new Float32Array(M);
      for (let k = 0; k < M; k++) b[k] = re[k] * re[k] + im[k] * im[k];
      betrag.push(b);
    }
    // nur Stellen, die ganz in der Aufnahme liegen und nicht digital stumm sind
    const echt = betrag.map((b, t) => [b.reduce((s, v) => s + v, 0), t]).filter(([e, t]) => t * H >= N && t * H + N <= N + x.length && e > 1e-7).sort((u, v) => u[0] - v[0]);
    if (echt.length < 20) return x;
    const still = echt.slice(0, Math.max(8, Math.floor(echt.length * 0.12))), boden = new Float32Array(M);
    for (const [, t] of still) for (let k = 0; k < M; k++) boden[k] += betrag[t][k] / still.length;
    const aus = new Float32Array(lang.length), alt = new Float32Array(M), g = new Float32Array(M);
    for (let t = 0; t < zahl; t++) {
      hin(t);
      for (let k = 0; k < M; k++) {
        const s = Math.max(0, betrag[t][k] / (2.2 * boden[k] + 1e-12) - 1);
        alt[k] = Math.max(s / (1 + s), alt[k] * 0.72);
      }
      for (let k = 0; k < M; k++) g[k] = Math.max(0.12, (alt[Math.max(0, k - 1)] + 2 * alt[k] + alt[Math.min(M - 1, k + 1)]) / 4);
      for (let k = 0; k < N; k++) { const v = g[k < M ? k : N - k]; re[k] *= v; im[k] *= v; }
      fft(re, im, true);
      for (let i = 0; i < N; i++) aus[t * H + i] += re[i] * fenster[i] / 2;
    }
    return aus.slice(N, N + x.length);
  }

  // Von wo bis wo gesprochen wird
  function sprache(x, rate) {
    const s = stuecke(x, rate), n = Math.round(rate * 0.02), laut = anteil(s, 0.97), schwelle = Math.max(laut - 34, anteil(s, 0.08) + 7);
    // Ein kurzer Klick (Taste, Maus) zählt nicht: mindestens drei Stücke hintereinander.
    const da = s.map((v, i) => v > schwelle && [-2, -1, 0].some((o) => [0, 1, 2].every((k) => s[i + o + k] > schwelle)));
    const a = da.indexOf(true), e = da.lastIndexOf(true);
    return a < 0 ? [0, x.length] : [Math.max(0, a * n - Math.round(rate * 0.12)), Math.min(x.length, (e + 1) * n + Math.round(rate * 0.25))];
  }

  function pegel(x, rate) { // wie laut die gesprochenen Stellen sind
    const s = stuecke(x, rate), m = Math.max(...s), l = s.filter((v) => v > m - 22);
    return l.length ? db(Math.sqrt(l.reduce((u, v) => u + vonDb(v) ** 2, 0) / l.length)) : -90;
  }
  const lauter = (x, d) => x.map((v) => v * vonDb(d));

  function verdichten(x, rate) { // leise und laute Wörter näher zusammen
    const an = Math.exp(-1 / (rate * 0.006)), ab = Math.exp(-1 / (rate * 0.13));
    let h = 0;
    return x.map((v) => {
      const b = Math.abs(v);
      h = b > h ? an * h + (1 - an) * b : ab * h + (1 - ab) * b;
      return v * vonDb(Math.min(0, (-20 - db(h)) * 0.6));
    });
  }

  function begrenzen(x, rate, grenze = vonDb(-1.2)) { // nie übersteuern, ohne Kratzen
    const n = Math.round(rate * 0.004), noetig = new Float32Array(x.length).fill(1), y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const g = grenze / Math.max(grenze, Math.abs(x[i]));
      if (g < 1) for (let k = Math.max(0, i - n); k <= Math.min(x.length - 1, i + n); k++) if (g < noetig[k]) noetig[k] = g;
    }
    const ab = Math.exp(-1 / (rate * 0.06));
    let g = 1;
    for (let i = 0; i < x.length; i++) {
      g = noetig[i] < g ? Math.max(noetig[i], g - 1 / n) : noetig[i] + (g - noetig[i]) * ab;
      y[i] = Math.max(-grenze, Math.min(grenze, x[i] * g));
    }
    return y;
  }

  function bearbeiten(roh, rate) {
    let x = filter(filter(roh, rate, 'hoch', 85, 0.707), rate, 'hoch', 85, 0.707);
    x = entrauschen(x, rate);
    x = x.slice(...sprache(x, rate));
    x = filter(x, rate, 'glocke', 280, 0.9, -2.5);
    x = filter(x, rate, 'glocke', 3600, 0.8, 3);
    x = filter(x, rate, 'glocke', 9500, 0.7, 2.5);
    x = lauter(x, -20 - pegel(x, rate));
    x = verdichten(x, rate);
    x = begrenzen(lauter(x, -16.5 - pegel(x, rate)), rate);
    const r = Math.min(Math.round(rate * 0.015), x.length >> 1);
    for (let i = 0; i < r; i++) { x[i] *= i / r; x[x.length - 1 - i] *= i / r; }
    return x;
  }

  // Was an der Aufnahme nicht gut war, in einfachen Worten
  function pruefen(roh, rate) {
    const x = filter(filter(roh, rate, 'hoch', 85, 0.707), rate, 'hoch', 85, 0.707); // Rumpeln verschwindet nachher sowieso
    const s = stuecke(x, rate).filter((v) => v > -120);
    if (!s.length) return { gut: false, text: 'Es kommt gar kein Ton an. Ist das richtige Mikrofon gewählt und nicht stumm?' };
    const stimme = pegel(x, rate), leise = anteil(s, 0.08);
    if (stimme < -58 || stimme - leise < 6) return { gut: false, text: 'Ich höre fast keine Stimme. Ist das richtige Mikrofon gewählt und nicht stumm?' };
    let voll = 0;
    for (const v of roh) if (Math.abs(v) > 0.985) voll++;
    if (voll > rate * 0.002) return { gut: false, text: 'Zu laut, es kratzt. Geh etwas weiter weg oder sprich leiser, und nimm noch einmal auf.' };
    if (stimme < -42) return { gut: false, text: 'Sehr leise. Geh näher ans Mikrofon, etwa eine Handbreit.' };
    if (stimme - leise < 16) return { gut: false, text: 'Viel Rauschen im Raum. Fenster zu, Lüfter aus, und näher ans Mikrofon.' };
    // Kommen hohe Töne (s, sch, z) überhaupt an?
    const N = 2048, summe = [0, 0], re = new Float64Array(N), im = new Float64Array(N);
    for (let t = 0; t + N <= roh.length; t += N) {
      for (let i = 0; i < N; i++) { re[i] = roh[t + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; }
      fft(re, im);
      const b = [0, 0];
      for (let k = 1; k < N / 2; k++) {
        const f = k * rate / N, e = re[k] ** 2 + im[k] ** 2;
        if (f > 2500 && f < 6500) b[0] += e; else if (f > 8600 && f < 13000) b[1] += e;
      }
      summe[0] = Math.max(summe[0], b[0]); summe[1] = Math.max(summe[1], b[1]);
    }
    if (10 * Math.log10((summe[1] + 1e-12) / (summe[0] + 1e-12)) < -42) return { gut: true, dumpf: true, text: 'Dieses Mikrofon überträgt keine hohen Töne, darum klingt es dumpf wie am Telefon. Das kann kein Programm zurückholen. Nimm lieber das Handy ohne Kopfhörer.' };
    return { gut: true, text: 'Gute Aufnahme.' };
  }

  function wav(x, rate) {
    const d = new DataView(new ArrayBuffer(44 + 2 * x.length)), t = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
    t(0, 'RIFF'); d.setUint32(4, 36 + 2 * x.length, true); t(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
    d.setUint32(24, rate, true); d.setUint32(28, rate * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); t(36, 'data'); d.setUint32(40, 2 * x.length, true);
    for (let i = 0; i < x.length; i++) d.setInt16(44 + 2 * i, Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), true);
    return new Blob([d], { type: 'audio/wav' });
  }
  return { bearbeiten, pruefen, wav, pegel };
})();
if (typeof module !== 'undefined') module.exports = Klang;
