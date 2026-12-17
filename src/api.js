/* =========================================================
   API del juego · /api/...
   config · registro · validar · iniciar · golpes · finalizar · ranking
   ========================================================= */
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const C = require('./config');
const db = require('./db');
const J = require('./juego');

const router = express.Router();
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.use(express.json({ limit: '64kb' }));

class ErrorPublico extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }
const fallo = (msg, code) => { throw new ErrorPublico(msg, code); };
const async = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Deja solo el usuario de Instagram (acepta "@usuario", "usuario" o el enlace del perfil). */
const igUsuario = v => String(v ?? '').trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@+/, '').toLowerCase();
const igValido = u => /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{1,30}$/.test(u);
const soloDigitos = v => String(v ?? '').replace(/\D/g, '');
const limpiar = (v, max = 120) => String(v ?? '').replace(/<[^>]*>/g, '').trim().slice(0, max);
const ip = req => String(req.ip || '').slice(0, 64);

function vigente() {
  const t = C.ahora();
  if (t < C.FECHA_INICIO) fallo('La actividad aún no ha comenzado.');
  if (t > C.FECHA_FIN) fallo('La actividad ya terminó. ¡Gracias por participar!');
}

/* Límite de intentos por IP por hora (desactivado en modo pruebas) */
const qBorrarIntentos = db.prepare('DELETE FROM intentos WHERE ts < ?');
const qContarIntentos = db.prepare('SELECT COUNT(*) n FROM intentos WHERE ip = ? AND accion = ?');
const qNuevoIntento = db.prepare('INSERT INTO intentos (ip, accion, ts) VALUES (?,?,?)');
function limite(req, accion, max) {
  if (C.MODO_PRUEBAS) return;
  const ahora = Math.floor(Date.now() / 1000);
  qBorrarIntentos.run(ahora - 3600);
  if (qContarIntentos.get(ip(req), accion).n >= max) fallo('Demasiados intentos desde esta conexión. Intenta de nuevo más tarde.', 429);
  qNuevoIntento.run(ip(req), accion, ahora);
}

/* CAPTCHA Cloudflare Turnstile (solo si hay llaves en .env) */
async function verificarCaptcha(token, req) {
  if (!C.TURNSTILE_SECRET) return;
  if (!token) fallo('Completa la verificación de seguridad.');
  let ok = false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      body: new URLSearchParams({ secret: C.TURNSTILE_SECRET, response: token, remoteip: ip(req) }),
    });
    ok = !!(await r.json()).success;
  } catch { ok = false; }
  if (!ok) fallo('No pudimos verificar que no eres un robot. Recarga la página e intenta de nuevo.');
}

/* Tipo real del archivo por sus primeros bytes (no por el nombre ni lo que diga el navegador) */
function tipoImagen(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const subida = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: C.MAX_MB_FACTURA * 1024 * 1024, files: 1, fields: 20, fieldSize: 4096 },
}).single('factura');

function revisarCodigo(b) {
  const cedula = soloDigitos(b.cedula);
  const codigo = String(b.codigo ?? '').trim().toUpperCase().slice(0, 20);
  const c = db.prepare(`SELECT c.id, c.estado, p.id AS pid, p.cedula FROM codigos c
                        LEFT JOIN participantes p ON p.id = c.participante_id WHERE c.codigo = ?`).get(codigo);
  if (!c) fallo('El código no existe. Verifica que lo escribiste bien.');
  if (c.estado === 'usado') fallo('Este código ya fue usado. Registra otra factura para obtener uno nuevo.');
  if (c.estado !== 'asignado') fallo('Este código aún no ha sido activado con una factura.');
  if (c.cedula !== cedula) fallo('Este código no corresponde a la cédula ingresada.');
  return c;
}

/* ---------- Reglas públicas (pantalla de instrucciones y CAPTCHA) ---------- */
router.get('/config', (req, res) => {
  res.json({ ok: true, captcha: C.TURNSTILE_SITE_KEY, juego: {
    segundos: C.JUEGO_SEGUNDOS, multiplicador: C.MULTIPLICADOR_ESPECIAL, especiales: C.MORRALES_ESPECIALES,
    calavera: C.CALAVERA, fallo: C.FALLO, factor: C.FACTOR_ESCONDIENDO } });
});

/* ---------- 1. Registrar factura y asignar un código ---------- */
router.post('/registro', (req, res, next) => subida(req, res, err => {
  if (err) return next(new ErrorPublico(err.code === 'LIMIT_FILE_SIZE' ? `La foto supera ${C.MAX_MB_FACTURA} MB.` : 'No se pudo recibir la foto.'));
  next();
}), async(async (req, res) => {
  vigente();
  const b = req.body || {};
  if (b.nollenar) return res.json({ ok: true, codigo: 'XT-000000' });   // campo trampa: un bot lo llena
  await verificarCaptcha(b['cf-turnstile-response'], req);
  limite(req, 'registro', C.LIMITE_REGISTROS_IP);

  const nombre = limpiar(b.nombre), cedula = soloDigitos(b.cedula), telefono = soloDigitos(b.telefono);
  const correo = limpiar(b.correo, 160), ciudad = limpiar(b.ciudad, 80), instagram = igUsuario(b.instagram);
  if (nombre.length < 3) fallo('Escribe tu nombre completo.');
  if (cedula.length < 5 || cedula.length > 12) fallo('La cédula no es válida.');
  if (telefono.length < 7 || telefono.length > 15) fallo('El teléfono no es válido.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) fallo('El correo no es válido.');
  if (!igValido(instagram)) fallo('El usuario de Instagram no es válido.');
  if (ciudad.length < 2) fallo('Escribe tu ciudad.');
  if (!b.datos || !b.tyc) fallo('Debes autorizar el tratamiento de datos y aceptar los términos.');
  if (!req.file) fallo('Sube la foto de tu factura.');
  const ext = tipoImagen(req.file.buffer);
  if (!ext) fallo('Formato no válido. Usa JPG, PNG o WEBP.');
  const hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  if (db.prepare('SELECT 1 FROM facturas WHERE hash = ?').get(hash)) fallo('Esta foto de factura ya fue registrada. Sube una factura diferente.');

  const sub = C.ahora().slice(0, 7);
  const rel = `${sub}/${hash.slice(0, 24)}.${ext}`;
  // Todo o nada: participante, factura, código y archivo
  const codigo = db.transaction(() => {
    let p = db.prepare('SELECT id FROM participantes WHERE cedula = ?').get(cedula);
    if (p) db.prepare('UPDATE participantes SET instagram = ? WHERE id = ?').run(instagram, p.id);  // guarda el más reciente
    const pid = p ? p.id : db.prepare('INSERT INTO participantes (cedula,nombre,telefono,correo,ciudad,instagram,creado) VALUES (?,?,?,?,?,?,?)')
      .run(cedula, nombre, telefono, correo, ciudad, instagram, C.ahora()).lastInsertRowid;
    const fid = db.prepare('INSERT INTO facturas (participante_id,imagen,hash,ip,creado) VALUES (?,?,?,?,?)')
      .run(pid, rel, hash, ip(req), C.ahora()).lastInsertRowid;
    const c = db.prepare("SELECT id, codigo FROM codigos WHERE estado = 'disponible' ORDER BY id LIMIT 1").get();
    if (!c) fallo('Se agotaron los códigos de participación.', 409);
    db.prepare("UPDATE codigos SET estado='asignado', factura_id=?, participante_id=?, asignado_en=? WHERE id=? AND estado='disponible'")
      .run(fid, pid, C.ahora(), c.id);
    fs.mkdirSync(path.join(C.DIR_UPLOADS, sub), { recursive: true });
    fs.writeFileSync(path.join(C.DIR_UPLOADS, rel), req.file.buffer, { flag: 'wx' });
    return c.codigo;
  })();
  res.json({ ok: true, codigo });
}));

/* ---------- 2a. Revisar cédula + código SIN gastarlo (antes de las instrucciones) ---------- */
router.post('/validar', (req, res) => {
  vigente();
  const b = req.body || {};
  if (b.sitio) fallo('Solicitud no válida.');
  limite(req, 'validar', C.LIMITE_PARTIDAS_IP * 2);
  revisarCodigo(b);
  res.json({ ok: true });
});

/* ---------- 2. Abrir la partida (aquí se gasta el código) ---------- */
router.post('/iniciar', (req, res) => {
  vigente();
  const b = req.body || {};
  if (b.sitio) fallo('Solicitud no válida.');
  limite(req, 'iniciar', C.LIMITE_PARTIDAS_IP);
  const c = revisarCodigo(b);
  const plan = J.generarPlan();
  const token = crypto.randomBytes(16).toString('hex');
  db.transaction(() => {
    const u = db.prepare("UPDATE codigos SET estado='usado', usado_en=? WHERE id=? AND estado='asignado'").run(C.ahora(), c.id);
    if (u.changes !== 1) fallo('Este código ya fue usado.');
    db.prepare('INSERT INTO partidas (codigo_id, participante_id, token, inicio, inicio_ms, plan, eventos) VALUES (?,?,?,?,?,?,?)')
      .run(c.id, c.pid, token, C.ahora(), Date.now() + C.ESPERA_MS, JSON.stringify(plan), '[]');
  })();
  // Se envía cuándo y dónde sale cada morral; el puntaje lo calcula el servidor
  res.json({ ok: true, token, segundos: C.JUEGO_SEGUNDOS, espera: C.ESPERA_MS, plan: J.planVisible(plan),
    reglas: { fallo: C.FALLO, factor: C.FACTOR_ESCONDIENDO, ocultar: C.VENTANA_OCULTAR_MS } });
});

/* ---------- 2b. Toques durante la partida (cada pocos segundos) ---------- */
router.post('/golpes', (req, res) => {
  const b = req.body || {};
  const g = db.prepare('SELECT id, inicio_ms, eventos, fin FROM partidas WHERE token = ?').get(String(b.token ?? ''));
  if (!g || g.fin || !g.inicio_ms) fallo('Partida no válida.');
  if (Date.now() - g.inicio_ms > C.JUEGO_SEGUNDOS * 1000 + 60000) fallo('Partida vencida.');
  const ev = J.agregarEventos(JSON.parse(g.eventos || '[]'), b.ev, g.inicio_ms);
  db.prepare('UPDATE partidas SET eventos = ? WHERE id = ?').run(JSON.stringify(ev), g.id);
  res.json({ ok: true });
});

/* ---------- 3. Cerrar la partida: el servidor calcula el puntaje ---------- */
router.post('/finalizar', (req, res) => {
  const b = req.body || {};
  const g = db.prepare('SELECT id, inicio_ms, plan, eventos, fin FROM partidas WHERE token = ?').get(String(b.token ?? ''));
  if (!g || !g.inicio_ms) fallo('Partida no encontrada.');
  if (g.fin) fallo('Esta partida ya fue registrada.');
  if (Date.now() - g.inicio_ms < C.JUEGO_SEGUNDOS * 1000 - 1500) fallo('La partida aún no ha terminado.');
  const ev = J.agregarEventos(JSON.parse(g.eventos || '[]'), b.ev, g.inicio_ms);
  const r = J.calcular(JSON.parse(g.plan || '[]'), ev);     // lo que diga el navegador sobre su puntaje se ignora
  const upd = db.prepare(`UPDATE partidas SET eventos=?, fin=?, puntaje=?, atrapados=?, fallos=?, reaccion=?, aciertos_pct=?, estado=?, motivo=?
                          WHERE id=? AND fin IS NULL`)
    .run(JSON.stringify(ev), C.ahora(), r.puntaje, r.atrapados, r.fallos, r.reaccion, r.pct,
         r.motivos.length ? 'revisar' : 'ok', r.motivos.length ? r.motivos.join(' · ') : null, g.id);
  if (upd.changes !== 1) fallo('Esta partida ya fue registrada.');
  res.json({ ok: true, puntaje: r.puntaje, atrapados: r.atrapados, fallos: r.fallos });
});

/* ---------- 4. Ranking público (mejor partida por cédula) ---------- */
router.get('/ranking', (req, res) => {
  const filas = db.prepare(`
    SELECT p.nombre, p.cedula, p.ciudad, MAX(g.puntaje) AS puntaje
    FROM partidas g
    JOIN participantes p ON p.id = g.participante_id
    JOIN codigos c ON c.id = g.codigo_id
    JOIN facturas f ON f.id = c.factura_id
    WHERE g.fin IS NOT NULL AND f.estado <> 'rechazada' AND g.estado <> 'anulada'
      ${C.RANKING_OCULTAR_SOSPECHOSAS ? "AND g.estado <> 'revisar'" : ''}
    GROUP BY p.id
    ORDER BY puntaje DESC, MIN(g.fin) ASC
    LIMIT 10`).all();
  res.json({ ok: true, ranking: filas.map(r => {
    const partes = r.nombre.trim().split(/\s+/);
    return { nombre: partes[0] + (partes[1] ? ` ${partes[1][0]}.` : ''), cedula: '••••' + r.cedula.slice(-3), ciudad: r.ciudad, puntaje: r.puntaje };
  }) });
});

router.use((req, res) => res.status(404).json({ ok: false, error: 'Acción no válida.' }));

/* Errores: los mensajes pensados para el público se muestran; el resto queda solo en el registro del servidor */
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  if (err instanceof ErrorPublico) return res.status(err.code).json({ ok: false, error: err.message });
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ ok: false, error: 'Solicitud no válida.' });
  console.error('[api]', err);
  res.status(500).json({ ok: false, error: 'Ocurrió un error. Intenta de nuevo en unos minutos.' });
});

module.exports = router;
