/* LiveGFX — motore degli sfondi animati (WebGL: lavora la scheda grafica, non il processore).
   Uso:  const bg = BGRender.create(elementoContenitore, { fps: 30 });
         bg.set({ style, colors: ['#RRGGBB', ...], speed, intensity, angle, brightness, grain });
   I cambi di colore e dei cursori sono morbidi; il cambio di stile fa una dissolvenza. */
(function () {
  'use strict';
  const STYLE_ID = { fluid: 0, scroll: 1, aurora: 2, waves: 3, bokeh: 4, grid: 5, warp: 6, hex: 7, rays: 8, plasma: 9, tunnel: 10, stage: 11, topo: 12,
    stripes: 13, checker: 14, dots: 15, circles: 16, ripple: 17, lava: 18, clouds: 19, smoke: 20, galaxy: 21, snow: 22, matrix: 23, fire: 24,
    caustics: 25, kaleido: 26, crystal: 27, equalizer: 28, argyle: 29, gradient: 30, spiral: 31, confetti: 32, neon: 33, glitch: 34, pixels: 35, plexus: 36 };

  const VERT = 'attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }';
  const FRAG = `
precision highp float;
uniform vec2 uRes; uniform float uTime; uniform vec3 uC[5]; uniform float uN;
uniform float uInt; uniform float uAng; uniform float uBri; uniform float uGrain; uniform int uStyle;

float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float hash1(float n){ return fract(sin(n * 127.1) * 43758.5453); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
vec2 hash2(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v; }

// colore lungo la tavolozza (t da 0 a 1, dal primo all'ultimo colore)
vec3 pal(float t){
  float x = clamp(t, 0.0, 1.0) * (uN - 1.0);
  vec3 c = uC[0];
  for (int i = 0; i < 4; i++) { if (float(i) >= uN - 1.0) break; c = mix(c, uC[i + 1], clamp(x - float(i), 0.0, 1.0)); }
  return c;
}

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  float asp = uRes.x / uRes.y;
  vec2 p = (uv - 0.5) * vec2(asp, 1.0);
  float ca = cos(uAng), sa = sin(uAng);
  p = mat2(ca, -sa, sa, ca) * p;
  float t = uTime;
  vec3 col;

  if (uStyle == 0) {            // FLUIDO: macchie di colore che si mescolano
    vec2 q = p + (0.15 + 0.45 * uInt) * vec2(fbm(p * 1.4 + vec2(t * 0.21, 0.0)), fbm(p * 1.4 + vec2(5.2, -t * 0.19))) - 0.2;
    vec3 sum = uC[0] * 0.02; float ws = 0.02;
    for (int i = 0; i < 5; i++) {
      if (float(i) >= uN) break;
      float fi = float(i);
      vec2 c = vec2(sin(t * (0.31 + 0.07 * fi) + fi * 2.1) * asp * 0.42, cos(t * (0.27 + 0.05 * fi) + fi * 1.3) * 0.42);
      float d = length(q - c);
      float w = exp(-d * d * (2.0 + 4.0 * uInt));
      sum += uC[i] * w; ws += w;
    }
    col = sum / ws;
  } else if (uStyle == 1) {     // SCORRIMENTO: gradiente lineare che scorre
    float x = p.x * (0.35 + 0.9 * uInt) + t * 0.08 + 0.18 * fbm(p * 1.8 + t * 0.07);
    float tri = 1.0 - abs(2.0 * fract(x) - 1.0);
    col = pal(smoothstep(0.0, 1.0, tri));
  } else if (uStyle == 2) {     // AURORA: bande di luce ondulate su fondo scuro
    col = uC[0] * (0.75 + 0.35 * uv.y);
    for (int i = 1; i < 5; i++) {
      if (float(i) >= uN) break;
      float fi = float(i);
      float yc = 0.13 * sin(p.x * 1.6 + t * 0.35 + fi * 1.7) + 0.22 * (fbm(vec2(p.x * 1.1 + t * 0.09, fi * 3.7)) - 0.5)
               + (fi - 1.0) * 0.15 - 0.12;
      float d = p.y - yc;
      float k = d > 0.0 ? (5.0 - 2.5 * uInt) : (55.0 - 25.0 * uInt);   // coda morbida verso l'alto, bordo netto in basso
      float band = exp(-d * d * k * 6.0);
      float rays = 0.65 + 0.35 * noise(vec2(p.x * 22.0 + fi * 9.0, t * 0.25 + fi));
      col += uC[i] * band * rays * (0.32 + 0.4 * uInt);
    }
  } else if (uStyle == 3) {     // ONDE: strati sovrapposti che ondeggiano
    col = mix(uC[0] * 0.85, uC[0], uv.y);
    float amp = 0.025 + 0.07 * uInt;
    for (int i = 1; i < 5; i++) {
      if (float(i) >= uN) break;
      float fi = float(i);
      float base = 0.22 - (fi - 1.0) / max(uN - 1.0, 1.0) * 0.55;
      float f = 2.2 + fi * 0.9;
      float y = base + amp * sin(p.x * f + t * (0.45 + 0.12 * fi) + fi * 1.7) + amp * 0.45 * sin(p.x * f * 2.3 - t * 0.38 + fi * 4.1);
      float m = smoothstep(y + 0.003, y - 0.003, p.y);
      vec3 lc = uC[i] * (1.0 + 0.35 * clamp((p.y - y) * 3.0 + 0.3, -0.3, 0.3));
      col *= 1.0 - 0.28 * exp(-max(p.y - y, 0.0) * 28.0) * (1.0 - m);     // ombra sopra la cresta
      col = mix(col, lc, m);
    }
  } else if (uStyle == 4) {     // BOKEH: cerchi sfocati che salgono
    col = mix(uC[0], pal(0.35) * 0.55, uv.y);
    for (int k = 0; k < 34; k++) {
      float fk = float(k);
      float h1 = hash1(fk + 1.3), h2 = hash1(fk + 7.1), h3 = hash1(fk + 3.7), h4 = hash1(fk + 11.9), h5 = hash1(fk + 5.5);
      vec2 c = vec2((fract(h1 + t * 0.006 * (h3 - 0.5)) - 0.5) * asp * 1.25, fract(h2 + t * 0.022 * (0.4 + h3)) * 1.4 - 0.7);
      c.x += 0.03 * sin(t * 0.4 + fk);
      float r = 0.03 + 0.1 * h4 * (0.6 + 0.8 * uInt);
      float d = length(p - c);
      float a = smoothstep(r, r * 0.72, d) * (0.25 + 0.4 * h5) + 0.14 * smoothstep(r * 0.06, 0.0, abs(d - r * 0.86)) * h5;
      vec3 bc = pal(0.3 + 0.7 * fract(h5 * 3.1 + 0.2));
      col = 1.0 - (1.0 - col) * (1.0 - bc * a);
    }
  } else if (uStyle == 5) {     // GRIGLIA RETRÒ: pavimento a griglia verso l'orizzonte, sole a strisce
    float hz = -0.04;
    if (p.y > hz) {
      float sky = (p.y - hz) / 0.55;
      col = mix(pal(0.33) * 0.85, pal(0.0) * 0.55, clamp(sky, 0.0, 1.0));
      vec2 sp = p - vec2(0.0, hz + 0.2);
      float sr = 0.21;
      float sd = length(sp);
      float stripe = step(0.5, fract((sp.y + 0.3) * 22.0 - t * 0.6)) + step(0.0, sp.y + 0.04);
      float sun = smoothstep(sr, sr - 0.004, sd) * clamp(stripe, 0.0, 1.0);
      vec3 sc = mix(pal(0.66), pal(1.0), clamp(sp.y / sr * 0.5 + 0.5, 0.0, 1.0));
      col = mix(col, sc, sun);
      col += pal(1.0) * exp(-sd * sd * 9.0) * 0.35;
    } else {
      float d = hz - p.y;
      float z = 0.22 / d;
      vec2 g = vec2(p.x * z * (1.0 + 1.2 * uInt), z + t * 1.4);
      vec2 f = abs(fract(g) - 0.5);
      float line = smoothstep(0.42, 0.5, max(f.x, f.y));
      float fade = exp(-z * 0.12);
      col = pal(0.0) * 0.28 + pal(0.66) * line * fade * 1.4;
      col += pal(1.0) * exp(-d * 22.0) * 0.55;
    }
  } else if (uStyle == 6) {     // IPERSPAZIO: scie di stelle che escono dal centro
    float r = length(p), a = atan(p.y, p.x) / 6.28318 + 0.5;
    col = pal(0.0) * (0.55 - 0.3 * r);
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      float sectors = 90.0 + 70.0 * fk;
      float s = floor(a * sectors);
      float h = hash1(s + fk * 37.0);
      float pos = fract(h * 7.31 + t * (0.15 + 0.35 * h) * (0.5 + uInt));
      float rr = pos * pos * 1.1;
      float len = 0.01 + 0.3 * pos * (0.3 + uInt);
      float ang = abs(fract(a * sectors) - 0.5);
      float streak = smoothstep(0.22, 0.0, ang) * smoothstep(len, 0.0, rr - r) * step(r, rr) * step(0.35, h);
      col += pal(0.3 + 0.7 * fract(h * 3.7)) * streak * (0.4 + pos * 1.4);
    }
    col += pal(1.0) * exp(-r * r * 30.0) * 0.45;
  } else if (uStyle == 7) {     // ESAGONI: celle che pulsano
    vec2 u = p * (12.0 - 7.0 * uInt);
    vec2 r2 = vec2(1.0, 1.7320508), h2 = r2 * 0.5;
    vec2 a1 = mod(u, r2) - h2, b1 = mod(u - h2, r2) - h2;
    vec2 gv = dot(a1, a1) < dot(b1, b1) ? a1 : b1;
    vec2 id = floor((u - gv) * 4.0 + 0.5) / 4.0;   // arrotondato: tutta la cella ha lo stesso id (niente righe)
    float hd = max(dot(abs(gv), normalize(vec2(1.0, 1.7320508))), abs(gv.x));
    float n = noise(id * 0.23 + vec2(t * 0.22, -t * 0.17));
    float pulse = 0.5 + 0.5 * sin(t * 1.4 + hash(id) * 6.2832);
    col = pal(n) * (0.25 + 0.6 * n * (0.5 + 0.5 * pulse));
    col *= smoothstep(0.5, 0.42, hd);
    col += pal(1.0) * smoothstep(0.44, 0.5, hd) * 0.35 * pulse * n;
  } else if (uStyle == 8) {     // RAGGI: raggiera che ruota, da quiz televisivo
    float r = length(p);
    float n = 2.0 * floor(5.0 + 11.0 * uInt);
    float x = (atan(p.y, p.x) / 6.28318 + 0.5 + t * 0.03) * n;
    float sec = fract(x);
    float alt = mod(floor(x), 2.0);
    float soft = smoothstep(0.0, 0.05, sec) * smoothstep(1.0, 0.95, sec);
    vec3 lit = mix(pal(0.6), pal(1.0), 0.5 + 0.5 * sin(t * 0.6));
    col = mix(pal(0.0), lit * 0.85, alt * soft);
    col = mix(col, pal(0.3) * 0.6, smoothstep(0.2, 0.9, r) * 0.5);
    col += pal(1.0) * exp(-r * r * 14.0) * 0.6;
  } else if (uStyle == 9) {     // PLASMA: colori che si rincorrono
    vec2 q = p * (2.0 + 4.0 * uInt);
    float v = sin(q.x + t) + sin(q.y * 1.3 - t * 0.8) + sin((q.x + q.y) * 0.7 + t * 0.6)
            + sin(length(q + vec2(sin(t * 0.3), cos(t * 0.4)) * 2.0) * 1.5 - t);
    col = pal(0.5 + 0.5 * sin(v * 1.1));
  } else if (uStyle == 10) {    // TUNNEL: anelli che vengono verso di te
    float r = length(p) + 0.001;
    float a = atan(p.y, p.x) / 6.28318 + 0.5;
    float z = 3.2 / r + t * 2.2;
    float ring = fract(z);
    float idx = floor(z);
    float seg = fract(a * 12.0 + z * 0.35 * uInt);
    col = pal(0.25 + 0.75 * fract(idx * 0.29)) * (0.55 + 0.45 * smoothstep(0.0, 0.12, ring) * smoothstep(1.0, 0.88, ring));
    col *= 0.82 + 0.18 * smoothstep(0.45, 0.55, seg);
    col = mix(pal(0.0) * 0.2, col, smoothstep(0.02, 0.4, r));   // il centro è lontano: sfuma nel buio
  } else if (uStyle == 11) {    // LUCI DA PALCO: fasci di luce che si muovono nella nebbia
    float haze = fbm(p * 2.2 + vec2(t * 0.06, t * 0.02));
    col = uC[0] * (0.45 + 0.35 * uv.y) * (0.8 + 0.4 * haze);
    for (int i = 1; i < 5; i++) {
      if (float(i) >= uN) break;
      float fi = float(i);
      vec2 o = vec2(((fi - 0.5) / max(uN - 1.0, 1.0) - 0.5) * asp * 1.05, 0.62);
      float ang = sin(t * (0.35 + 0.08 * fi) + fi * 1.9) * 0.55;
      vec2 dir = vec2(sin(ang), -cos(ang));
      vec2 v = p - o;
      float along = dot(v, dir);
      float perp = abs(v.x * dir.y - v.y * dir.x);
      float w = 0.015 + along * (0.08 + 0.12 * uInt);
      float beam = smoothstep(w, w * 0.15, perp) * step(0.0, along) * exp(-along * 0.7);
      col += uC[i] * beam * (0.45 + 0.6 * haze);
      col += uC[i] * exp(-dot(v, v) * 300.0) * 0.8;       // la lampada
    }
  } else if (uStyle == 12) {    // TOPOGRAFICO: curve di livello che si spostano lente
    float h = fbm(p * (1.3 + 1.8 * uInt) + vec2(t * 0.05, t * 0.03)) + 0.12 * sin(t * 0.25);
    float f = fract(h * 16.0);
    float d = min(f, 1.0 - f);
    float line = smoothstep(0.07, 0.0, d);
    col = pal(0.0) * 0.55 + pal(clamp(h * 1.5 - 0.2, 0.0, 1.0)) * (0.12 + line * 0.85);
  } else if (uStyle == 13) {    // STRISCE: bande diagonali che scorrono
    float x = (p.x + p.y * 0.6) * (3.0 + 14.0 * uInt) + t * 0.6;
    float idx = floor(x), f = fract(x);
    vec3 c = pal(mod(idx, uN) / max(uN - 1.0, 1.0));
    col = mix(c * 0.72, c, smoothstep(0.0, 0.04, f) * smoothstep(1.0, 0.96, f));
  } else if (uStyle == 14) {    // SCACCHIERA: scacchi che ondeggiano
    vec2 q = p * (4.0 + 6.0 * uInt);
    q += 0.35 * vec2(sin(q.y * 0.8 + t), cos(q.x * 0.8 + t * 0.9));
    float c = mod(floor(q.x) + floor(q.y), 2.0);
    col = mix(pal(0.15 + 0.2 * sin(t * 0.3 + q.y * 0.2)), pal(0.85), c);
  } else if (uStyle == 15) {    // RETINO: pois che crescono a onde
    vec2 q = p * 22.0;
    vec2 cid = floor(q), f = fract(q) - 0.5;
    float w = 0.5 + 0.5 * sin(length(cid) * 0.35 - t * 2.0);
    float r = 0.08 + 0.38 * w * (0.4 + 0.6 * uInt);
    col = mix(pal(0.0), pal(0.3 + 0.7 * w), smoothstep(r, r - 0.06, length(f)));
  } else if (uStyle == 16) {    // CERCHI: anelli concentrici che si allargano
    float r = length(p);
    float x = r * (6.0 + 14.0 * uInt) - t * 1.2;
    float band = 0.5 + 0.5 * sin(x * 6.28318);
    col = mix(pal(0.0), pal(0.35 + 0.65 * fract(floor(x) * 0.37)), smoothstep(0.35, 0.65, band));
    col *= 1.0 - 0.3 * r;
  } else if (uStyle == 17) {    // GOCCE: onde che si incrociano come in uno stagno
    float v = 0.0;
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      vec2 c = 0.35 * vec2(sin(t * 0.3 + fk * 2.1) * asp, cos(t * 0.27 + fk * 1.3));
      v += sin(length(p - c) * (20.0 + 25.0 * uInt) - t * 3.0);
    }
    col = pal(0.5 + 0.5 * v / 3.0);
  } else if (uStyle == 18) {    // LAVA: bolle morbide che si uniscono, come una lampada lava
    float f = 0.0;
    for (int k = 0; k < 7; k++) {
      float fk = float(k);
      vec2 c = vec2(sin(t * (0.2 + 0.05 * fk) + fk * 1.7) * asp * 0.38, sin(t * (0.15 + 0.04 * fk) + fk * 2.9) * 0.42);
      float r = 0.07 + 0.05 * hash1(fk) * (1.0 + uInt);
      vec2 dd = p - c;
      f += r * r / (dot(dd, dd) + 0.0001);
    }
    float m = smoothstep(0.9, 1.1, f);
    col = mix(pal(0.0) * (0.7 + 0.3 * uv.y), pal(clamp(f * 0.25, 0.3, 1.0)), m);
    col += pal(1.0) * smoothstep(0.5, 1.0, f) * (1.0 - m) * 0.3;
  } else if (uStyle == 19) {    // NUVOLE: nuvole che passano nel cielo
    vec2 q = p * (1.5 + 2.0 * uInt) + vec2(t * 0.08, 0.0);
    float c = fbm(q + fbm(q * 0.5 + t * 0.03));
    col = mix(pal(0.0), pal(0.4), uv.y);
    col = mix(col, pal(1.0), smoothstep(0.42, 0.85, c));
  } else if (uStyle == 20) {    // FUMO: volute che si avvolgono su se stesse
    vec2 q = p * 1.6;
    vec2 a2 = vec2(fbm(q + t * 0.05), fbm(q + vec2(5.2, 1.3) - t * 0.04));
    vec2 b2 = vec2(fbm(q + 3.0 * a2 + vec2(1.7, 9.2) + t * 0.07), fbm(q + 3.0 * a2 + vec2(8.3, 2.8)));
    float f = fbm(q + (2.0 + 2.0 * uInt) * b2);
    col = pal(clamp(f * f * 1.8, 0.0, 1.0)) * (0.6 + 0.6 * f);
  } else if (uStyle == 21) {    // GALASSIA: bracci a spirale e stelle che brillano
    float r = length(p), a = atan(p.y, p.x);
    float arms = 2.0 + floor(3.0 * uInt + 0.5);
    float sp = sin(a * arms - log(r + 0.001) * 4.0 + t * 0.6);
    float arm = smoothstep(0.2, 1.0, sp) * exp(-r * 2.2) * (0.7 + 0.5 * fbm(p * 6.0 + t * 0.05));
    vec2 sc = floor(gl_FragCoord.xy / 2.0);
    float stars = step(0.985, hash(sc)) * (0.5 + 0.5 * sin(t * 3.0 + hash(sc + 3.0) * 20.0));
    col = pal(0.0) * 0.5 + pal(0.4 + 0.5 * arm) * arm * 1.5 + pal(1.0) * exp(-r * r * 40.0) + vec3(stars) * 0.8;
  } else if (uStyle == 22) {    // NEVE: fiocchi che scendono su tre piani
    col = mix(pal(0.0), pal(0.35) * 0.7, uv.y);
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      vec2 q = p * (10.0 + fk * 8.0);
      q.y += t * (0.6 + fk * 0.3) * (0.5 + uInt);
      q.x += sin(t * 0.5 + q.y * 0.3) * 0.4;
      vec2 id = floor(q), f = fract(q) - 0.5;
      float h = hash(id + fk * 13.0);
      vec2 o = (vec2(hash(id + 3.1), hash(id + 7.7)) - 0.5) * 0.6;
      float s2 = smoothstep(0.15 - fk * 0.03, 0.02, length(f - o)) * step(0.4, h);
      col += pal(0.7 + 0.3 * h) * s2 * (0.9 - fk * 0.2);
    }
  } else if (uStyle == 23) {    // PIOGGIA DIGITALE: colonne di simboli che cadono
    vec2 q = p * (30.0 + 40.0 * uInt);
    float cx = floor(q.x);
    float spd = 0.5 + hash1(cx) * 1.5;
    float y = q.y + t * spd * 6.0;
    float cy = floor(y), fy = fract(y);
    float tr = 1.0 - fract((y + hash1(cx) * 100.0) / (15.0 + 10.0 * hash1(cx + 1.0)));
    float glyph = step(0.45, hash(vec2(cx, cy + floor(t * 4.0 * hash1(cx + 2.0)))))
                * smoothstep(0.5, 0.35, abs(fract(q.x) - 0.5)) * smoothstep(0.5, 0.3, abs(fy - 0.5));
    col = pal(0.0) * 0.4 + pal(0.6) * glyph * tr * tr + pal(1.0) * glyph * smoothstep(0.93, 1.0, tr);
  } else if (uStyle == 24) {    // FUOCO: fiamme che salgono dal basso
    vec2 q = vec2(p.x * 3.0, p.y * 2.0 - t * 1.5);
    float n = fbm(q + fbm(q * 1.5 + t * 0.3));
    float h = 0.5 - p.y;
    float f = smoothstep(0.15, 0.9, n * (h * 1.4 + 0.1) * (0.8 + 0.6 * uInt));
    col = pal(f) * smoothstep(0.0, 0.25, f) + pal(0.0) * 0.25 * (1.0 - f);
  } else if (uStyle == 25) {    // ACQUA: riflessi di luce come sul fondo di una piscina
    vec2 pp = mod(p * (1.0 + uInt) * 6.28318, 6.28318) - 250.0;
    vec2 ii = pp;
    float cc = 1.0;
    for (int n = 0; n < 4; n++) {
      float tt = t * 0.5 * (1.0 - (3.5 / float(n + 1)));
      ii = pp + vec2(cos(tt - ii.x) + sin(tt + ii.y), sin(tt - ii.y) + cos(tt + ii.x));
      cc += 1.0 / length(vec2(pp.x / (sin(ii.x + tt) / 0.005), pp.y / (cos(ii.y + tt) / 0.005)));
    }
    cc /= 4.0;
    cc = 1.17 - pow(cc, 1.4);
    float v = clamp(pow(abs(cc), 8.0), 0.0, 1.0);
    col = mix(pal(0.0), pal(0.5), uv.y * 0.5 + 0.3) + pal(1.0) * v;
  } else if (uStyle == 26) {    // CALEIDOSCOPIO: disegni a specchio che ruotano
    float r = length(p), a = atan(p.y, p.x) + t * 0.08;
    float sa = 6.28318 / (6.0 + 2.0 * floor(3.0 * uInt + 0.5));
    a = abs(mod(a, sa) - sa * 0.5);
    vec2 q = r * vec2(cos(a), sin(a)) + vec2(t * 0.1, 0.0);
    float v = fbm(q * 3.0 + vec2(0.0, t * 0.1));
    float v2 = sin(q.x * 10.0 + t) * cos(q.y * 10.0 - t * 0.7);
    col = pal(0.5 + 0.5 * sin(v * 6.0 + v2 + r * 3.0 - t * 0.5));
  } else if (uStyle == 27) {    // CRISTALLI: celle irregolari con i bordi luminosi
    vec2 q = p * (4.0 + 8.0 * uInt);
    vec2 ip = floor(q), fp = fract(q);
    float d1 = 8.0, d2 = 8.0;
    vec2 bid = vec2(0.0);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = 0.5 + 0.45 * sin(t * 0.6 + 6.2831 * hash2(ip + g));
      vec2 r = g + o - fp;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; bid = ip + g; } else if (d < d2) { d2 = d; }
    }
    float edge = sqrt(d2) - sqrt(d1);
    col = pal(hash(bid)) * (0.55 + 0.45 * (1.0 - sqrt(d1)));
    col = mix(pal(1.0) * 1.1, col, smoothstep(0.0, 0.06, edge));
  } else if (uStyle == 28) {    // EQUALIZZATORE: barre che saltano a tempo
    float bars = 16.0 + 32.0 * uInt;
    float bx = floor(uv.x * bars), fx = fract(uv.x * bars);
    float h = 0.12 + 0.75 * abs(sin(t * (1.0 + hash1(bx) * 2.0) + hash1(bx + 5.0) * 6.28)) * (0.5 + 0.5 * noise(vec2(bx * 0.3, t * 1.5)));
    float lit = step(uv.y, h) * smoothstep(0.0, 0.12, fx) * smoothstep(1.0, 0.88, fx);
    float seg = smoothstep(0.0, 0.2, fract(uv.y * 30.0)) * smoothstep(1.0, 0.8, fract(uv.y * 30.0));
    col = pal(0.0) * 0.4 + pal(0.3 + 0.7 * uv.y) * lit * seg + pal(1.0) * lit * seg * smoothstep(h - 0.04, h, uv.y) * 0.5;
  } else if (uStyle == 29) {    // ROMBI: motivo a rombi che scivola
    vec2 q = p * (3.0 + 5.0 * uInt);
    vec2 d = vec2(q.x + q.y, q.y - q.x) * 0.7071 + vec2(t * 0.15, t * 0.1);
    vec2 cell = floor(d), f = fract(d);
    col = pal(mod(cell.x + 2.0 * cell.y, uN) / max(uN - 1.0, 1.0));
    col *= 0.8 + 0.2 * smoothstep(0.0, 0.08, min(min(f.x, f.y), min(1.0 - f.x, 1.0 - f.y)));
  } else if (uStyle == 30) {    // SFUMATURA: gradiente calmo che respira
    float g = uv.y + (0.04 + 0.2 * uInt) * (sin(uv.x * 3.0 + t * 0.4) + 0.5 * sin(uv.x * 7.0 - t * 0.3));
    col = pal(clamp(g, 0.0, 1.0));
  } else if (uStyle == 31) {    // SPIRALE: spirale ipnotica
    float r = length(p), a = atan(p.y, p.x) / 6.28318;
    float arms = 1.0 + floor(4.0 * uInt + 0.5);
    float x = a * arms + r * 3.0 - t * 0.4;
    col = mix(pal(0.0), pal(0.4 + 0.6 * mod(floor(x), arms) / max(arms - 1.0, 1.0)), smoothstep(0.45, 0.55, fract(x)));   // colore per braccio: nessuna cucitura
    col *= 1.0 - 0.25 * r;
  } else if (uStyle == 32) {    // CORIANDOLI: pezzetti di carta che cadono girando
    col = mix(pal(0.0), pal(0.0) * 1.6, uv.y);
    for (int k = 0; k < 2; k++) {
      float fk = float(k);
      vec2 q = p * (9.0 + fk * 6.0);
      q.y += t * (1.0 + fk * 0.5) * (0.4 + uInt);
      vec2 id = floor(q), f = fract(q) - 0.5;
      float h = hash(id + fk * 7.0);
      if (h > 0.5) {
        float an = t * 2.0 * (h - 0.5) * 4.0 + h * 6.28;
        vec2 rf = mat2(cos(an), -sin(an), sin(an), cos(an)) * f;
        vec2 sz = vec2(0.18, 0.08) * (0.7 + 0.6 * hash(id + 1.0));
        sz.x *= 0.25 + 0.75 * abs(sin(t * 3.0 + h * 20.0));
        float m = smoothstep(1.0, 0.85, max(abs(rf.x) / sz.x, abs(rf.y) / sz.y));
        col = mix(col, pal(0.25 + 0.75 * hash(id + 3.0)), m);
      }
    }
  } else if (uStyle == 33) {    // LINEE NEON: fili di luce che ondeggiano
    col = uC[0] * 0.5;
    for (int i = 1; i < 5; i++) {
      if (float(i) >= uN) break;
      float fi = float(i);
      float y = 0.25 * sin(p.x * (1.5 + fi * 0.6) + t * (0.6 + 0.15 * fi) + fi * 2.0) * (0.5 + uInt) + (fi - 2.5) * 0.08;
      col += uC[i] * (0.012 / (abs(p.y - y) + 0.004)) * 0.5;
    }
  } else if (uStyle == 34) {    // GLITCH: righe che saltano, colori sfasati, righe da vecchio televisore
    float blk = floor(uv.y * 24.0), tt = floor(t * 6.0);
    float sh = (hash(vec2(blk, tt)) - 0.5) * step(0.75 - 0.3 * uInt, hash(vec2(blk * 1.3, tt + 1.0))) * 0.15;
    vec2 q = vec2(uv.x + sh, uv.y);
    float g = 0.5 + 0.5 * sin(q.x * 4.0 + t * 0.6 + fbm(q * 3.0) * 2.0);
    col = vec3(pal(g + sh * 0.6).r, pal(g).g, pal(g - sh * 0.6).b);
    col *= 0.85 + 0.15 * sin(gl_FragCoord.y * 3.14159);
    if (hash(floor(q * vec2(30.0, 20.0)) + tt) > 0.985) col = pal(1.0);
  } else if (uStyle == 35) {    // PIXEL: mosaico in stile videogioco
    float cs = 12.0 + 28.0 * uInt;
    vec2 q = floor(p * cs) / cs;
    float v = fbm(q * 2.0 + vec2(t * 0.1, t * 0.07));
    float k = floor(clamp((v - 0.25) * 2.0, 0.0, 0.999) * uN) / max(uN - 1.0, 1.0);
    col = pal(k);
    vec2 f = fract(p * cs);
    col *= 0.85 + 0.15 * step(0.08, min(f.x, f.y));
  } else {                      // COSTELLAZIONE: punti che si muovono e si collegano quando sono vicini
    col = mix(pal(0.0), pal(0.0) * 1.5, uv.y);
    float lines = 0.0, dots = 0.0;
    for (int i = 0; i < 12; i++) {
      float fi = float(i);
      vec2 a = vec2(sin(t * 0.2 * (0.5 + hash1(fi)) + hash1(fi + 1.0) * 6.28) * asp * 0.48, cos(t * 0.17 * (0.5 + hash1(fi + 2.0)) + hash1(fi + 3.0) * 6.28) * 0.48);
      dots += smoothstep(0.018, 0.006, length(p - a));
      for (int j = 0; j < 12; j++) {
        if (j <= i) continue;
        float fj = float(j);
        vec2 b = vec2(sin(t * 0.2 * (0.5 + hash1(fj)) + hash1(fj + 1.0) * 6.28) * asp * 0.48, cos(t * 0.17 * (0.5 + hash1(fj + 2.0)) + hash1(fj + 3.0) * 6.28) * 0.48);
        vec2 pa = p - a, ba = b - a;
        float hh = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
        float d = length(pa - ba * hh);
        lines += smoothstep(0.0045, 0.0, d) * smoothstep(0.35 + 0.35 * uInt, 0.1, length(ba));
      }
    }
    col += pal(0.6) * clamp(lines, 0.0, 1.0) * 0.8 + pal(1.0) * clamp(dots, 0.0, 1.0);
  }

  col *= uBri;
  vec2 v = uv - 0.5; col *= 1.0 - 0.22 * dot(v, v) * 2.0;           // vignettatura leggera
  float g = hash(gl_FragCoord.xy + fract(uTime * 13.37) * 311.0) - 0.5;  // grana: evita le "scalette" in streaming
  col += g * uGrain * 0.085;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

  function hexToRgb(h) {
    const n = parseInt(String(h).slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function makeLayer(container, style) {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;opacity:0;transition:opacity 1.2s ease;display:block';
    container.appendChild(canvas);
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl) return null;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = {};
    for (const n of ['uRes', 'uTime', 'uC', 'uN', 'uInt', 'uAng', 'uBri', 'uGrain', 'uStyle']) u[n] = gl.getUniformLocation(prog, n);
    return { canvas, gl, u, style };
  }

  function create(container, opts = {}) {
    const fpsCap = opts.fps || 30;
    const scale = opts.scale || 1;
    let layers = [];
    let target = null, cur = null, time = 0, last = 0, raf = 0, lastDraw = 0;

    function addLayer(style) {
      const L = makeLayer(container, style);
      if (!L) { container.style.background = target ? target.colors[0] : '#000'; return; }
      layers.push(L);
      resize();
      requestAnimationFrame(() => { L.canvas.style.opacity = '1'; });
      // dopo la dissolvenza, i livelli vecchi si liberano
      setTimeout(() => {
        while (layers.length > 1 && layers[0] !== L) {
          const old = layers.shift();
          const ext = old.gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext();
          old.canvas.remove();
        }
      }, 1400);
    }

    function resize() {
      const w = Math.round((container.clientWidth || 1920) * scale), h = Math.round((container.clientHeight || 1080) * scale);
      for (const L of layers) if (L.canvas.width !== w || L.canvas.height !== h) { L.canvas.width = w; L.canvas.height = h; L.gl.viewport(0, 0, w, h); }
    }
    window.addEventListener('resize', resize);

    function toInternal(p) {
      const cols = p.colors.slice(0, 5).map(hexToRgb);
      while (cols.length < 5) cols.push(cols[cols.length - 1]);
      return {
        colors: cols, n: Math.min(5, p.colors.length), speed: p.speed, intensity: p.intensity,
        angle: (p.angle * Math.PI) / 180, brightness: p.brightness, grain: p.grain,
      };
    }

    let paused = false;
    function step(now) {
      if (paused) { raf = 0; return; }
      raf = requestAnimationFrame(step);
      if (now - lastDraw < 1000 / fpsCap - 2) return;
      const dt = Math.min(0.1, (now - (last || now)) / 1000);
      last = now; lastDraw = now;
      if (!cur || !layers.length) return;
      // avvicina dolcemente i valori correnti a quelli richiesti
      const k = 1 - Math.pow(0.02, dt);   // ~1 s per arrivare
      for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) cur.colors[i][j] += (target.colors[i][j] - cur.colors[i][j]) * k;
      for (const key of ['speed', 'intensity', 'brightness', 'grain']) cur[key] += (target[key] - cur[key]) * k;
      let da = target.angle - cur.angle; da = Math.atan2(Math.sin(da), Math.cos(da)); cur.angle += da * k;
      cur.n = target.n;
      time += dt * (0.05 + cur.speed * 1.6);
      for (const L of layers) {
        const { gl, u } = L;
        gl.uniform2f(u.uRes, L.canvas.width, L.canvas.height);
        gl.uniform1f(u.uTime, time);
        gl.uniform3fv(u.uC, cur.colors.flat());
        gl.uniform1f(u.uN, cur.n);
        gl.uniform1f(u.uInt, cur.intensity);
        gl.uniform1f(u.uAng, cur.angle);
        gl.uniform1f(u.uBri, cur.brightness);
        gl.uniform1f(u.uGrain, cur.grain);
        gl.uniform1i(u.uStyle, STYLE_ID[L.style] ?? 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }

    return {
      set(p) {
        const first = !target;
        target = toInternal(p);
        if (first) cur = JSON.parse(JSON.stringify(target));
        const top = layers[layers.length - 1];
        if (!top || top.style !== p.style) addLayer(p.style);
        if (!raf && !paused) raf = requestAnimationFrame(step);
      },
      pause() { paused = true; },
      resume() { if (paused) { paused = false; last = 0; if (!raf && target) raf = requestAnimationFrame(step); } },
      // per lo screenshot di prova: avanza il tempo senza aspettare
      _advance(s) { time += s; },
    };
  }

  window.BGRender = { create };
})();
