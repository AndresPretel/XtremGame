/* Lógica del juego en el servidor: arma la partida, reparte los puntos y calcula el puntaje.
   El navegador solo muestra la partida y reporta los toques. */
const crypto = require('crypto');
const C = require('./config');

const azar = () => crypto.randomInt(0, 2 ** 30) / 2 ** 30;          // aleatorio no predecible
const elegir = arr => arr[crypto.randomInt(0, arr.length)];
const lerp = (a, b, x) => a + (b - a) * x;

/** Qué morral sale, en qué hoyo, cuándo y por cuánto tiempo. Cantidades al azar. */
function generarPlan() {
  const dur = C.JUEGO_SEGUNDOS * 1000;
  const especiales = C.MORRALES_ESPECIALES;
  const normales = [...Array(C.TOTAL_MORRALES).keys()].filter(i => !especiales.includes(i));
  const ocupado = Array(9).fill(0);
  const plan = [];
  let id = 0, t = 0;
  while (t < dur - 900) {                       // lo último sale con tiempo para alcanzar a atraparlo
    const prog = t / dur;
    const n = (prog > 0.5 && azar() < 0.35) ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const libres = ocupado.map((u, i) => (u <= t ? i : -1)).filter(i => i >= 0);
      if (!libres.length) break;
      const h = elegir(libres);
      let tipo, m;
      if (prog > 0.06 && azar() < C.PROB_CALAVERA) { tipo = 'c'; m = -1; }
      else if (especiales.length && azar() < C.PROB_ESPECIAL) { tipo = 'e'; m = elegir(especiales); }
      else { tipo = 'n'; m = elegir(normales); }
      const d = Math.round(lerp(1050, 600, prog) * (tipo === 'e' ? 0.8 : 1));
      ocupado[h] = t + d + C.VENTANA_OCULTAR_MS + 150;
      plan.push({ id: id++, h, m, k: tipo, p: tipo === 'c' ? C.CALAVERA : 0, t: Math.round(t), d });
    }
    t += Math.round(lerp(850, 480, prog));
  }
  return repartirPuntos(plan);
}

/** Reparte PUNTAJE_PERFECTO entre los morrales (especial = MULTIPLICADOR_ESPECIAL × normal),
    en múltiplos de 5 y sin que sobre ni falte un punto (método del mayor residuo). */
function repartirPuntos(plan) {
  const morr = plan.filter(s => s.k !== 'c');
  if (!morr.length) return plan;
  const peso = s => (s.k === 'e' ? C.MULTIPLICADOR_ESPECIAL : 1);
  const W = morr.reduce((a, s) => a + peso(s), 0);
  const U = Math.floor(C.PUNTAJE_PERFECTO / 5);
  let usadas = 0;
  const resto = new Map();
  for (const s of morr) {
    const x = (U * peso(s)) / W;
    s.p = Math.floor(x) * 5;
    usadas += Math.floor(x);
    resto.set(s, x - Math.floor(x));
  }
  [...resto.entries()].sort((a, b) => b[1] - a[1]).slice(0, U - usadas).forEach(([s]) => { s.p += 5; });
  return plan;
}

/** Lo que se le envía al navegador: cuándo y dónde sale cada cosa (no el tipo interno). */
const planVisible = plan => plan.map(s => ({ id: s.id, h: s.h, m: s.m, e: s.k === 'e', p: s.p, t: s.t, d: s.d }));

/** Agrega los toques recibidos, marcando los que llegan en un tiempo imposible. */
function agregarEventos(eventos, lista, inicioMs) {
  const ahora = Date.now() - inicioMs;
  for (const e of Array.isArray(lista) ? lista.slice(0, 120) : []) {
    if (eventos.length >= C.MAX_EVENTOS) break;
    if (!e || typeof e !== 'object' || e.t === undefined) continue;
    const t = Math.trunc(Number(e.t));
    if (!Number.isFinite(t)) continue;
    const ev = { t, r: ahora };
    if (e.f) ev.f = 1;
    else if (e.s !== undefined && Number.isInteger(Number(e.s))) ev.s = Number(e.s);
    else continue;
    if (t > ahora + 2500) ev.x = 'futuro';          // dice que tocó en un momento que aún no ha pasado
    else if (t < ahora - 8000) ev.x = 'tarde';       // toque reportado mucho después
    eventos.push(ev);
  }
  return eventos;
}

/** Calcula el puntaje real a partir del plan y los toques, y busca señales de trampa. */
function calcular(plan, eventos) {
  const porId = new Map(plan.map(s => [s.id, s]));
  const evs = [...eventos].sort((a, b) => a.t - b.t);
  let pts = 0, atr = 0, fallos = 0, inval = 0, tarde = 0;
  const golpeados = new Set(), reac = [];
  for (const e of evs) {
    if (e.x === 'futuro') { inval++; continue; }
    if (e.x === 'tarde') tarde++;
    if (e.f) { fallos++; pts = Math.max(0, pts + C.FALLO); continue; }
    const s = porId.get(e.s);
    if (!s || golpeados.has(s.id)) { inval++; continue; }
    const dt = e.t - s.t;
    if (dt < C.REACCION_MIN_MS || dt > s.d + C.VENTANA_OCULTAR_MS + C.TOLERANCIA_MS) { inval++; continue; }
    golpeados.add(s.id);
    if (s.k === 'c') { pts = Math.max(0, pts + C.CALAVERA); continue; }
    let v = s.p;
    if (dt > s.d) v = Math.round((v * C.FACTOR_ESCONDIENDO) / 5) * 5; else reac.push(dt);
    pts = Math.max(0, pts + v); atr++;
  }
  const total = plan.filter(s => s.k !== 'c' && s.t < C.JUEGO_SEGUNDOS * 1000).length;
  const pct = total ? Math.round((atr / total) * 100) : 0;
  const prom = reac.length ? Math.round(reac.reduce((a, b) => a + b, 0) / reac.length) : null;
  let desv = null;
  if (reac.length > 1) { const m = reac.reduce((a, b) => a + b, 0) / reac.length; desv = Math.sqrt(reac.reduce((a, x) => a + (x - m) ** 2, 0) / reac.length); }

  const motivos = [];
  if (inval > 3) motivos.push(`${inval} toques imposibles (fuera de tiempo, repetidos o de morrales que no existían)`);
  if (tarde > Math.max(3, evs.length * 0.25)) motivos.push(`${tarde} toques enviados con retraso (posible envío manual)`);
  if (reac.length >= 10 && prom < C.SOSPECHA_REACCION_MS) motivos.push(`Reacción promedio muy rápida (${prom} ms)`);
  if (reac.length >= 10 && desv !== null && desv < 35) motivos.push(`Tiempos de reacción demasiado parejos (${Math.round(desv)} ms de variación)`);
  if (atr >= 20 && pct >= C.SOSPECHA_ACIERTO * 100) motivos.push(`Atrapó el ${pct} % de los morrales`);
  return { puntaje: pts, atrapados: atr, fallos, reaccion: prom, pct, motivos };
}

module.exports = { generarPlan, repartirPuntos, planVisible, agregarEventos, calcular };
