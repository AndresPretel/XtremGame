/* =========================================================
   Panel de administración · /admin
   Sesión con cookie firmada (HMAC), protección CSRF en todos los formularios,
   límite de intentos de inicio de sesión por IP.
   Dos roles: 'admin' (puede cambiar estados y reiniciar) y 'lector' (solo ve y exporta).
   ========================================================= */
const express = require('express');
const crypto = require('crypto');
const C = require('./config');
const db = require('./db');
const almacen = require('./storage');

const router = express.Router();
router.use(express.urlencoded({ extended: false, limit: '16kb' }));
router.use((req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' }); next(); });

const asinc = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- Utilidades ---------- */
const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Enlace al perfil de Instagram (el usuario ya viene validado: solo letras, números, puntos y _). */
const ig = (u, antes = '') => u ? `${antes}<a class="ig" href="https://www.instagram.com/${h(u)}/" target="_blank" rel="noopener noreferrer">@${h(u)}</a>` : (antes ? '' : '<span class="muted">—</span>');
const num = n => Number(n || 0).toLocaleString('es-CO');
const iguales = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/* ---------- Sesión: cookie firmada ---------- */
const COOKIE = 'xtrem_admin';
const firmar = d => crypto.createHmac('sha256', C.SESSION_SECRET).update(d).digest('base64url');
function leerSesion(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const [datos, firma] = m[1].split('.');
  if (!datos || !firma || !iguales(firmar(datos), firma)) return null;
  try { const s = JSON.parse(Buffer.from(datos, 'base64url').toString()); return s.exp > Date.now() ? s : null; } catch { return null; }
}
function crearSesion(req, res, u, rol) {
  const s = { u, rol, csrf: crypto.randomBytes(16).toString('hex'), exp: Date.now() + 8 * 3600 * 1000 };
  const datos = Buffer.from(JSON.stringify(s)).toString('base64url');
  res.cookie(COOKIE, `${datos}.${firmar(datos)}`, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/admin', maxAge: 8 * 3600 * 1000 });
}

/* ---------- Login ---------- */
router.post('/login', asinc(async (req, res) => {
  const ip = String(req.ip || '').slice(0, 64), ahora = Math.floor(Date.now() / 1000);
  if ((await db.get("SELECT COUNT(*) n FROM intentos WHERE ip = ? AND accion = 'login' AND ts >= ?", ip, ahora - 900)).n >= 10) return res.status(429).send(vistaLogin('Demasiados intentos. Espera 15 minutos.'));
  await new Promise(r => setTimeout(r, 400));   // demora fija para frenar intentos de adivinar la clave
  {
    const usuario = String(req.body.usuario || ''), clave = String(req.body.clave || '');
    const esAdmin = iguales(usuario, C.ADMIN_USER) & iguales(clave, C.ADMIN_PASS);
    const esLector = !!C.LECTOR_PASS & iguales(usuario, C.LECTOR_USER) & iguales(clave, C.LECTOR_PASS || '-');
    if (esAdmin || esLector) {
      crearSesion(req, res, esAdmin ? C.ADMIN_USER : C.LECTOR_USER, esAdmin ? 'admin' : 'lector');
      return res.redirect(303, '/admin/');
    }
    await db.run("INSERT INTO intentos (ip, accion, ts) VALUES (?, 'login', ?)", ip, ahora);
    res.status(401).send(vistaLogin('Usuario o contraseña incorrectos.'));
  }
}));
router.get('/salir', (req, res) => { res.clearCookie(COOKIE, { path: '/admin' }); res.redirect(303, '/admin/'); });

/* De aquí en adelante, solo con sesión */
router.use((req, res, next) => {
  const s = leerSesion(req);
  if (!s) return req.method === 'GET' ? res.send(vistaLogin('')) : res.status(401).send('Sesión vencida');
  req.sesion = s;
  req.esAdmin = s.rol === 'admin';   // una sesión sin rol (de una versión anterior) queda como solo lectura
  next();
});

/* ---------- Acciones (POST con token CSRF) ---------- */
router.post('/accion', asinc(async (req, res) => {
  if (!req.esAdmin) return res.status(403).send('Tu usuario es de solo lectura: no puede modificar datos.');
  if (!iguales(req.body.csrf || '', req.sesion.csrf)) return res.status(403).send('Token inválido');
  const volver = String(req.body.volver || '/admin/');
  const destino = volver.startsWith('/admin') ? volver : '/admin/';
  const id = parseInt(req.body.id, 10);
  if (req.body.accion === 'estado_factura') {
    const e = ['pendiente', 'aprobada', 'rechazada'].includes(req.body.estado) ? req.body.estado : 'pendiente';
    await db.run('UPDATE facturas SET estado = ? WHERE id = ?', e, id);
  } else if (req.body.accion === 'estado_partida') {
    const e = ['ok', 'revisar', 'anulada'].includes(req.body.estado) ? req.body.estado : 'revisar';
    await db.run('UPDATE partidas SET estado = ? WHERE id = ?', e, id);
  } else if (req.body.accion === 'reiniciar' && C.MODO_PRUEBAS) {
    await db.tx(async t => {
      for (const q of ['DELETE FROM partidas', 'DELETE FROM facturas', 'DELETE FROM participantes', 'DELETE FROM intentos',
        "UPDATE codigos SET estado='disponible', factura_id=NULL, participante_id=NULL, asignado_en=NULL, usado_en=NULL"]) await t.run(q);
    });
    await almacen.borrarTodo();
    return res.redirect(303, '/admin/?reiniciado=1');
  }
  res.redirect(303, destino);
}));

/* ---------- Foto de una factura (solo con sesión) ---------- */
router.get('/factura/:id', asinc(async (req, res) => {
  const f = await db.get('SELECT imagen FROM facturas WHERE id = ?', parseInt(req.params.id, 10));
  const img = f && await almacen.leer(f.imagen);
  if (!img) return res.status(404).send('No encontrada');
  res.set({ 'Cache-Control': 'private, max-age=3600', 'Content-Type': img.tipo });
  img.stream.on('error', () => res.destroy()).pipe(res);
}));

/* ---------- Consultas ---------- */
const SQL_RANKING = extra => `
  SELECT p.id, p.nombre, p.cedula, p.telefono, p.correo, p.ciudad, p.instagram,
         MAX(g.puntaje) AS puntaje, COUNT(g.id) AS partidas,
         SUM(CASE WHEN f.estado='aprobada' THEN 1 ELSE 0 END) AS aprobadas,
         SUM(CASE WHEN f.estado='pendiente' THEN 1 ELSE 0 END) AS pendientes,
         SUM(CASE WHEN f.estado='rechazada' THEN 1 ELSE 0 END) AS rechazadas,
         SUM(CASE WHEN g.estado='revisar' THEN 1 ELSE 0 END) AS revisar,
         MIN(g.fin) AS primera
  FROM partidas g
  JOIN participantes p ON p.id = g.participante_id
  JOIN codigos c ON c.id = g.codigo_id
  JOIN facturas f ON f.id = c.factura_id
  WHERE g.fin IS NOT NULL AND g.estado <> 'anulada' ${extra}
  GROUP BY p.id
  ORDER BY puntaje DESC, primera ASC`;
const SQL_PARTICIPANTES = where => `
  SELECT p.*, (SELECT COUNT(*) FROM facturas f WHERE f.participante_id = p.id) AS facturas,
         (SELECT COUNT(*) FROM partidas g WHERE g.participante_id = p.id AND g.fin IS NOT NULL) AS partidas,
         (SELECT MAX(puntaje) FROM partidas g WHERE g.participante_id = p.id AND g.estado <> 'anulada') AS mejor
  FROM participantes p ${where} ORDER BY p.creado DESC`;
const SQL_CODIGOS = (where, orden) => `
  SELECT c.codigo, c.estado, c.asignado_en, c.usado_en, p.nombre, p.cedula, g.puntaje
  FROM codigos c LEFT JOIN participantes p ON p.id = c.participante_id
  LEFT JOIN partidas g ON g.codigo_id = c.id ${where} ORDER BY ${orden}`;

async function paginar(sql, params, pag, por) {
  const n = (await db.get(`SELECT COUNT(*) n FROM (${sql}) t`, ...params)).n;
  const filas = await db.all(`${sql} LIMIT ? OFFSET ?`, ...params, por, (pag - 1) * por);
  return { filas, n, paginas: Math.max(1, Math.ceil(n / por)) };
}

/* ---------- Exportar CSV (se abre en Excel) ---------- */
router.get('/export/:tipo', asinc(async (req, res) => {
  const csv = filas => '\uFEFF' + filas.map(f => f.map(v => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = "'" + s;               // evita fórmulas maliciosas en Excel
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n');
  const tipo = req.params.tipo;
  let filas;
  if (tipo === 'ranking') {
    filas = [['Puesto', 'Nombre', 'Cédula', 'Teléfono', 'Correo', 'Usuario Instagram', 'Ciudad', 'Mejor puntaje', 'Partidas', 'Facturas aprobadas', 'Pendientes', 'Rechazadas', 'Partidas por revisar']]
      .concat((await db.all(SQL_RANKING("AND f.estado <> 'rechazada'"))).map((r, i) => [i + 1, r.nombre, r.cedula, r.telefono, r.correo, r.instagram || '', r.ciudad, r.puntaje, r.partidas, r.aprobadas, r.pendientes, r.rechazadas, r.revisar]));
  } else if (tipo === 'participantes') {
    filas = [['Nombre', 'Cédula', 'Teléfono', 'Correo', 'Usuario Instagram', 'Ciudad', 'Facturas', 'Partidas', 'Mejor puntaje', 'Registro']]
      .concat((await db.all(SQL_PARTICIPANTES(''))).map(r => [r.nombre, r.cedula, r.telefono, r.correo, r.instagram || '', r.ciudad, r.facturas, r.partidas, r.mejor, r.creado]));
  } else if (tipo === 'codigos') {
    filas = [['Código', 'Estado', 'Cédula', 'Nombre', 'Asignado', 'Usado', 'Puntaje']]
      .concat((await db.all(SQL_CODIGOS('', 'c.id'))).map(r => [r.codigo, r.estado, r.cedula, r.nombre, r.asignado_en, r.usado_en, r.puntaje]));
  } else return res.status(404).send('No encontrado');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="xtrem-${tipo}-${C.ahora().slice(0, 10)}.csv"` });
  res.send(csv(filas));
}));

/* ---------- Páginas del panel ---------- */
router.get('/', asinc(async (req, res) => {
  const tab = ['resumen', 'ranking', 'partidas', 'facturas', 'participantes', 'codigos'].includes(req.query.tab) ? req.query.tab : 'resumen';
  const q = String(req.query.q || '').trim().slice(0, 80);
  const estado = String(req.query.estado || '');
  const pag = Math.max(1, parseInt(req.query.p, 10) || 1);
  const csrf = req.sesion.csrf;
  const url = extra => '?' + new URLSearchParams({ tab, ...(q && { q }), ...(estado && { estado }), ...extra }).toString();
  const navPag = (p, paginas) => paginas < 2 ? '' : `<div class="pag">${p > 1 ? `<a href="${h(url({ p: p - 1 }))}">← Anterior</a>` : ''}<span>Página ${p} de ${paginas}</span>${p < paginas ? `<a href="${h(url({ p: p + 1 }))}">Siguiente →</a>` : ''}</div>`;
  const chip = e => `<span class="chip ${h(e)}">${h(String(e).charAt(0).toUpperCase() + String(e).slice(1))}</span>`;
  const boton = (accion, id, estadoNuevo, txt, cls) => !req.esAdmin ? '' : `<form method="post" action="/admin/accion" class="inl"><input type="hidden" name="csrf" value="${h(csrf)}"><input type="hidden" name="accion" value="${accion}"><input type="hidden" name="id" value="${id}"><input type="hidden" name="estado" value="${estadoNuevo}"><input type="hidden" name="volver" value="${h(req.originalUrl)}"><button class="mini ${cls}">${txt}</button></form>`;
  const sinPermiso = '<span class="muted">Solo lectura</span>';
  const botonesFactura = (id, e) => !req.esAdmin ? sinPermiso : [['aprobada', 'Aprobar', 'aprobada'], ['rechazada', 'Rechazar', 'rechazada'], ['pendiente', 'Pendiente', 'pendiente']].filter(([x]) => x !== e).map(([x, t, c]) => boton('estado_factura', id, x, t, c)).join('');
  const botonesPartida = (id, e) => !req.esAdmin ? sinPermiso : [['ok', 'Validar', 'aprobada'], ['anulada', 'Anular', 'rechazada'], ['revisar', 'Revisar', 'pendiente']].filter(([x]) => x !== e).map(([x, t, c]) => boton('estado_partida', id, x, t, c)).join('');

  // Resumen general
  const cnt = { disponible: 0, asignado: 0, usado: 0 };
  (await db.all('SELECT estado, COUNT(*) n FROM codigos GROUP BY estado')).forEach(r => { cnt[r.estado] = r.n; });
  const totalCod = cnt.disponible + cnt.asignado + cnt.usado;
  const fac = { pendiente: 0, aprobada: 0, rechazada: 0 };
  (await db.all('SELECT estado, COUNT(*) n FROM facturas GROUP BY estado')).forEach(r => { fac[r.estado] = r.n; });
  const nPart = (await db.get('SELECT COUNT(*) n FROM participantes')).n;
  const nRev = (await db.get("SELECT COUNT(*) n FROM partidas WHERE fin IS NOT NULL AND estado = 'revisar'")).n;

  const tablaRanking = (filas, off) => !filas.length ? '<div class="empty">Aún no hay partidas jugadas.</div>' :
    `<div class="scroll"><table><thead><tr><th>#</th><th>Participante</th><th>Contacto</th><th>Ciudad</th><th>Puntaje</th><th>Partidas</th><th>Facturas</th></tr></thead><tbody>${filas.map((r, i) => {
      let f = '';
      if (r.aprobadas) f += `<span class="chip aprobada">${r.aprobadas} aprob.</span> `;
      if (r.pendientes) f += `<span class="chip pendiente">${r.pendientes} pend.</span> `;
      if (r.rechazadas) f += `<span class="chip rechazada">${r.rechazadas} rech.</span>`;
      if (r.revisar) f += ` <a href="?tab=partidas&q=${h(r.cedula)}"><span class="chip revisar">⚠ ${r.revisar} por revisar</span></a>`;
      return `<tr class="${off + i < 3 ? 'top' : ''}"><td>${off + i + 1}</td><td><strong>${h(r.nombre)}</strong><br><span class="muted">${h(r.cedula)}</span></td><td>${h(r.telefono)}<br><span class="muted">${h(r.correo)}</span>${ig(r.instagram, '<br>')}</td><td>${h(r.ciudad)}</td><td class="n big">${num(r.puntaje)}</td><td class="n">${r.partidas}</td><td><a href="?tab=facturas&q=${h(r.cedula)}">${f}</a></td></tr>`;
    }).join('')}</tbody></table></div>`;

  let cuerpo = '';
  if (tab === 'resumen') {
    const pc = n => totalCod ? Math.round((n / totalCod) * 10000) / 100 : 0;
    const top = await db.all(SQL_RANKING("AND f.estado <> 'rechazada'") + ' LIMIT 10');
    cuerpo = `
      ${C.MODO_PRUEBAS ? `<div class="card pruebas"><div><strong>Modo pruebas activo.</strong> <span class="muted">Desactívalo en el archivo <code>.env</code> (MODO_PRUEBAS=false) antes de publicar.</span>${req.query.reiniciado ? '<br><strong class="okmsg">Listo: datos borrados y 10.000 códigos disponibles de nuevo.</strong>' : ''}</div>
        ${!req.esAdmin ? '' : `<form method="post" action="/admin/accion" onsubmit="return confirm('¿Borrar todos los participantes, facturas y partidas y liberar los 10.000 códigos? No se puede deshacer.')"><input type="hidden" name="csrf" value="${h(csrf)}"><input type="hidden" name="accion" value="reiniciar"><button class="btn">Reiniciar datos de prueba</button></form>`}</div>` : ''}
      <div class="kpis">
        <div class="kpi"><b>${num(totalCod)}</b><span>Códigos totales</span></div>
        <div class="kpi"><b>${num(cnt.disponible)}</b><span>Disponibles</span></div>
        <div class="kpi"><b>${num(cnt.asignado)}</b><span>Asignados sin jugar</span></div>
        <div class="kpi r"><b>${num(cnt.usado)}</b><span>Usados (jugados)</span></div>
        <a class="kpi ${nRev ? 'r' : ''}" href="?tab=partidas&estado=revisar"><b>${num(nRev)}</b><span>Partidas por revisar ⚠</span></a>
        <div class="kpi"><b>${num(nPart)}</b><span>Participantes</span></div>
        <div class="kpi"><b>${num(fac.pendiente + fac.aprobada + fac.rechazada)}</b><span>Facturas · ${fac.pendiente} por validar</span></div>
      </div>
      <div class="progress"><strong>Uso de los códigos</strong>
        <div class="track"><i style="width:${pc(cnt.usado)}%;background:var(--mag)"></i><i style="width:${pc(cnt.asignado)}%;background:var(--yel)"></i></div>
        <div class="legend"><span style="--c:var(--mag)">Usados ${pc(cnt.usado)}%</span><span style="--c:var(--yel)">Asignados ${pc(cnt.asignado)}%</span><span style="--c:var(--line)">Disponibles ${pc(cnt.disponible)}%</span></div>
      </div>
      <div class="card"><h2>Top 10 actual <a class="btn dark" href="?tab=ranking">Ver ranking completo</a></h2>${tablaRanking(top, 0)}</div>`;
  } else if (tab === 'ranking') {
    const solo = !!req.query.aprobadas;
    const r = await paginar(SQL_RANKING(solo ? "AND f.estado = 'aprobada'" : "AND f.estado <> 'rechazada'"), [], pag, 50);
    cuerpo = `<div class="card"><h2>Ranking <a class="btn dark" href="/admin/export/ranking">Exportar CSV</a></h2>
      <div class="tools"><a class="btn ${solo ? 'dark' : ''}" href="?tab=ranking">Todas (sin rechazadas)</a><a class="btn ${solo ? '' : 'dark'}" href="?tab=ranking&aprobadas=1">Solo facturas aprobadas</a>
      <span class="muted">Mejor partida por cédula · empate: gana quien lo logró primero.</span></div>
      ${tablaRanking(r.filas, (pag - 1) * 50)}${navPag(pag, r.paginas)}</div>`;
  } else if (tab === 'partidas') {
    const w = ['g.fin IS NOT NULL'], par = [];
    if (['ok', 'revisar', 'anulada'].includes(estado)) { w.push('g.estado = ?'); par.push(estado); }
    if (q) { w.push('(p.cedula ILIKE ? OR p.nombre ILIKE ? OR c.codigo ILIKE ?)'); par.push(`%${q}%`, `%${q}%`, `%${q.toUpperCase()}%`); }
    const r = await paginar(`SELECT g.id, g.fin, g.puntaje, g.atrapados, g.fallos, g.reaccion, g.aciertos_pct, g.estado, g.motivo, p.nombre, p.cedula, c.codigo
      FROM partidas g JOIN participantes p ON p.id = g.participante_id JOIN codigos c ON c.id = g.codigo_id
      WHERE ${w.join(' AND ')} ORDER BY CASE g.estado WHEN 'revisar' THEN 0 ELSE 1 END, g.puntaje DESC`, par, pag, 50);
    cuerpo = `<div class="card"><h2>Partidas (${num(r.n)})</h2>
      <p class="muted" style="margin-bottom:12px">El servidor calcula el puntaje y marca "Revisar" las partidas con señales de trampa (reacción imposible, toques fuera de tiempo, aciertos casi perfectos).
      ${C.RANKING_OCULTAR_SOSPECHOSAS ? 'Mientras estén en "Revisar" no salen en el ranking público.' : ''} Las anuladas no cuentan en ningún ranking.</p>
      <form class="tools" method="get"><input type="hidden" name="tab" value="partidas"><input type="search" name="q" value="${h(q)}" placeholder="Buscar cédula, nombre o código">
      <select name="estado"><option value="">Todos los estados</option>${[['revisar', 'Por revisar'], ['ok', 'OK'], ['anulada', 'Anuladas']].map(([v, t]) => `<option value="${v}" ${estado === v ? 'selected' : ''}>${t}</option>`).join('')}</select><button class="btn">Filtrar</button></form>
      <div class="scroll"><table><thead><tr><th>Participante</th><th>Código</th><th>Puntaje</th><th>Atrapados</th><th>Fallos</th><th>Reacción</th><th>Aciertos</th><th>Estado</th><th>Acción</th></tr></thead><tbody>
      ${r.filas.map(g => `<tr><td><strong>${h(g.nombre)}</strong><br><span class="muted">${h(g.cedula)} · ${h(g.fin)}</span></td><td class="mono">${h(g.codigo)}</td><td class="n big">${num(g.puntaje)}</td><td class="n">${g.atrapados ?? 0}</td><td class="n">${g.fallos ?? 0}</td><td class="n">${g.reaccion == null ? '—' : g.reaccion + ' ms'}</td><td class="n">${g.aciertos_pct == null ? '—' : g.aciertos_pct + ' %'}</td><td>${chip(g.estado)}${g.motivo ? `<div class="motivo">${h(g.motivo)}</div>` : ''}</td><td>${botonesPartida(g.id, g.estado)}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">No hay partidas con ese filtro.</td></tr>'}
      </tbody></table></div>${navPag(pag, r.paginas)}</div>`;
  } else if (tab === 'facturas') {
    const w = [], par = [];
    if (['pendiente', 'aprobada', 'rechazada'].includes(estado)) { w.push('f.estado = ?'); par.push(estado); }
    if (q) { w.push('(p.cedula ILIKE ? OR p.nombre ILIKE ? OR c.codigo ILIKE ?)'); par.push(`%${q}%`, `%${q}%`, `%${q.toUpperCase()}%`); }
    const r = await paginar(`SELECT f.id, f.estado, f.creado, p.nombre, p.cedula, p.ciudad, c.codigo, c.estado AS cestado, g.puntaje
      FROM facturas f JOIN participantes p ON p.id = f.participante_id LEFT JOIN codigos c ON c.factura_id = f.id LEFT JOIN partidas g ON g.codigo_id = c.id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY f.id DESC`, par, pag, 40);
    cuerpo = `<div class="card"><h2>Facturas (${num(r.n)})</h2>
      <form class="tools" method="get"><input type="hidden" name="tab" value="facturas"><input type="search" name="q" value="${h(q)}" placeholder="Buscar cédula, nombre o código">
      <select name="estado"><option value="">Todos los estados</option>${['pendiente', 'aprobada', 'rechazada'].map(v => `<option value="${v}" ${estado === v ? 'selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}</select><button class="btn">Filtrar</button></form>
      <div class="scroll"><table><thead><tr><th>Foto</th><th>Participante</th><th>Código</th><th>Puntaje</th><th>Registrada</th><th>Estado</th><th>Validar</th></tr></thead><tbody>
      ${r.filas.map(f => `<tr><td><a href="/admin/factura/${f.id}" target="_blank" rel="noopener"><img class="thumb" src="/admin/factura/${f.id}" alt="Factura" loading="lazy"></a></td><td><strong>${h(f.nombre)}</strong><br><span class="muted">${h(f.cedula)} · ${h(f.ciudad)}</span></td><td><span class="mono">${h(f.codigo)}</span><br>${chip(f.cestado || 'disponible')}</td><td class="n big">${f.puntaje == null ? '<span class="muted">—</span>' : num(f.puntaje)}</td><td class="muted">${h(f.creado)}</td><td>${chip(f.estado)}</td><td>${botonesFactura(f.id, f.estado)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No hay facturas con ese filtro.</td></tr>'}
      </tbody></table></div>${navPag(pag, r.paginas)}</div>`;
  } else if (tab === 'participantes') {
    const par = q ? Array(5).fill(`%${q.replace(/^@/, '')}%`) : [];
    const r = await paginar(SQL_PARTICIPANTES(q ? 'WHERE p.cedula ILIKE ? OR p.nombre ILIKE ? OR p.correo ILIKE ? OR p.telefono ILIKE ? OR p.instagram ILIKE ?' : ''), par, pag, 50);
    cuerpo = `<div class="card"><h2>Participantes (${num(r.n)}) <a class="btn dark" href="/admin/export/participantes">Exportar CSV</a></h2>
      <form class="tools" method="get"><input type="hidden" name="tab" value="participantes"><input type="search" name="q" value="${h(q)}" placeholder="Buscar nombre, cédula, correo, teléfono o Instagram"><button class="btn">Buscar</button></form>
      <div class="scroll"><table><thead><tr><th>Nombre</th><th>Cédula</th><th>Teléfono</th><th>Correo</th><th>Instagram</th><th>Ciudad</th><th>Facturas</th><th>Partidas</th><th>Mejor</th><th>Registro</th></tr></thead><tbody>
      ${r.filas.map(p => `<tr><td><strong>${h(p.nombre)}</strong></td><td>${h(p.cedula)}</td><td>${h(p.telefono)}</td><td>${h(p.correo)}</td><td>${ig(p.instagram)}</td><td>${h(p.ciudad)}</td><td class="n"><a href="?tab=facturas&q=${h(p.cedula)}">${p.facturas}</a></td><td class="n">${p.partidas}</td><td class="n big">${p.mejor == null ? '—' : num(p.mejor)}</td><td class="muted">${h(p.creado)}</td></tr>`).join('') || '<tr><td colspan="10" class="empty">Aún no hay participantes.</td></tr>'}
      </tbody></table></div>${navPag(pag, r.paginas)}</div>`;
  } else {
    const w = [], par = [];
    if (['disponible', 'asignado', 'usado'].includes(estado)) { w.push('c.estado = ?'); par.push(estado); }
    if (q) { w.push('(c.codigo ILIKE ? OR p.cedula ILIKE ?)'); par.push(`%${q.toUpperCase()}%`, `%${q}%`); }
    const orden = (estado === 'disponible' || !estado) ? 'c.id' : 'COALESCE(c.usado_en, c.asignado_en) DESC';
    const r = await paginar(SQL_CODIGOS(w.length ? 'WHERE ' + w.join(' AND ') : '', orden), par, pag, 100);
    cuerpo = `<div class="card"><h2>Códigos (${num(r.n)}) <a class="btn dark" href="/admin/export/codigos">Exportar CSV</a></h2>
      <form class="tools" method="get"><input type="hidden" name="tab" value="codigos"><input type="search" name="q" value="${h(q)}" placeholder="Buscar código o cédula">
      <select name="estado"><option value="">Todos (${num(totalCod)})</option>${['disponible', 'asignado', 'usado'].map(v => `<option value="${v}" ${estado === v ? 'selected' : ''}>${v[0].toUpperCase() + v.slice(1)} (${num(cnt[v])})</option>`).join('')}</select><button class="btn">Filtrar</button></form>
      <div class="scroll"><table><thead><tr><th>Código</th><th>Estado</th><th>Participante</th><th>Asignado</th><th>Usado</th><th>Puntaje</th></tr></thead><tbody>
      ${r.filas.map(c => `<tr><td class="mono">${h(c.codigo)}</td><td>${chip(c.estado)}</td><td>${c.nombre ? `${h(c.nombre)}<br><span class="muted">${h(c.cedula)}</span>` : '<span class="muted">—</span>'}</td><td class="muted">${h(c.asignado_en || '—')}</td><td class="muted">${h(c.usado_en || '—')}</td><td class="n big">${c.puntaje == null ? '<span class="muted">—</span>' : num(c.puntaje)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No hay códigos con ese filtro.</td></tr>'}
      </tbody></table></div>${navPag(pag, r.paginas)}</div>`;
  }

  const menu = [['resumen', 'Resumen'], ['ranking', 'Ranking'], ['partidas', 'Partidas' + (nRev ? ` (${nRev} ⚠)` : '')], ['facturas', 'Facturas'], ['participantes', 'Participantes'], ['codigos', 'Códigos']];
  res.send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Admin · Mi morral. · Xtrem</title>${ESTILOS}</head><body>
<header><div class="bar"><h1>Mi morral<b>.</b> · Admin</h1><nav>${menu.map(([k, t]) => `<a href="?tab=${k}" class="${tab === k ? 'on' : ''}">${t}</a>`).join('')}</nav>${req.esAdmin ? '' : '<span class="lectura" title="Puedes ver y exportar, pero no modificar">Solo lectura</span>'}<a class="salir" href="/admin/salir">Salir</a></div></header>
<main>${cuerpo}</main></body></html>`);
}));

/* ---------- Vistas ---------- */
const ESTILOS = `<style>
  @font-face{font-family:"Poppins";font-weight:700;src:url("/fonts/Poppins-Bold.woff2") format("woff2")}
  :root{--mag:#db06f5;--yel:#f6ff0e;--grn:#58ff1e;--red:#EA0029;--black:#0b0b0b;--ink:#1c1c1c;--gray:#6b6b6b;--line:#e6e6e6;--bg:#f4f4f4}
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:"Poppins",system-ui,sans-serif;background:var(--bg);color:var(--ink);font-size:14px}
  h1,h2{font-weight:700;text-transform:uppercase;letter-spacing:-.01em}
  header{background:var(--black);color:#fff;border-bottom:4px solid var(--mag)}
  .bar{max-width:1280px;margin:0 auto;padding:14px 20px;display:flex;align-items:center;gap:20px;flex-wrap:wrap}
  .bar h1{font-size:1.2rem}.bar h1 b{color:var(--grn)}
  nav{display:flex;gap:4px;flex-wrap:wrap;flex:1}
  nav a{color:rgba(255,255,255,.75);text-decoration:none;padding:8px 12px;border-radius:8px;font-weight:600}
  nav a.on,nav a:hover{background:rgba(255,255,255,.1);color:#fff}
  .lectura{background:#f6ff0e;color:#111;font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em;padding:5px 10px;border-radius:999px;margin-right:14px;white-space:nowrap}
  .salir{color:#fff;opacity:.7;text-decoration:none;font-weight:600}
  main{max-width:1280px;margin:0 auto;padding:24px 20px 60px}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:18px}
  .kpi{background:#fff;border-radius:12px;padding:16px;border-top:4px solid var(--ink);color:inherit;text-decoration:none}
  .kpi b{display:block;font-weight:700;font-size:1.9rem;line-height:1.1}
  .kpi span{color:var(--gray);font-size:.76rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em}
  .kpi.r{border-color:var(--mag)}.kpi.r b{color:var(--mag)}
  .progress{background:#fff;border-radius:12px;padding:16px;margin-bottom:22px}
  .track{display:flex;height:16px;border-radius:8px;overflow:hidden;background:var(--line);margin-top:10px}
  .track i{display:block;height:100%}
  .legend{display:flex;gap:18px;flex-wrap:wrap;margin-top:10px;font-size:.8rem;color:var(--gray)}
  .legend span::before{content:"";display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;background:var(--c)}
  .card{background:#fff;border-radius:12px;padding:20px;margin-bottom:22px}
  .card.pruebas{border:2px dashed var(--mag);display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}
  .okmsg{color:#17713d}
  .card h2{font-size:1.15rem;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  .card h2 .btn{font-size:.8rem;text-transform:none;letter-spacing:0}
  .tools{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;align-items:center}
  input[type=search],select{border:1.5px solid var(--line);border-radius:8px;padding:9px 12px;font:inherit;min-width:220px}
  .btn{background:var(--grn);color:#0b0b0b;border:0;border-radius:8px;padding:9px 16px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none;display:inline-block}
  .btn.dark{background:var(--ink);color:#fff}
  .scroll{overflow-x:auto}
  table{width:100%;border-collapse:collapse;font-size:.86rem}
  th{text-align:left;font-size:.7rem;text-transform:uppercase;letter-spacing:.05em;color:var(--gray);padding:8px;border-bottom:2px solid var(--ink);white-space:nowrap}
  td{padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:middle}
  td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  td.big{font-weight:700;font-size:1.05rem}
  tr.top td:first-child{color:var(--mag);font-weight:700;font-size:1.1rem}
  .mono{font-family:ui-monospace,Menlo,monospace;font-weight:600;letter-spacing:.04em}
  a.ig{color:#a204b8;text-decoration:none;font-weight:700}a.ig:hover{text-decoration:underline}
  .chip{display:inline-block;padding:3px 9px;border-radius:999px;font-size:.72rem;font-weight:700;white-space:nowrap}
  .chip.disponible{background:#eef2f7;color:#40506a}.chip.asignado,.chip.pendiente{background:#fff4d6;color:#8a5a00}.chip.usado,.chip.aprobada,.chip.ok{background:#e7f6ec;color:#17713d}
  .chip.rechazada{background:#ffe5ea;color:#b0001f}.chip.revisar{background:#fff1d0;color:#9a4b00}.chip.anulada{background:#eee;color:#666;text-decoration:line-through}
  .motivo{font-size:.78rem;color:#9a4b00;max-width:340px}
  .inl{display:inline}
  .mini{border:0;border-radius:6px;padding:5px 9px;font:inherit;font-size:.75rem;font-weight:700;cursor:pointer;margin:2px}
  .mini.aprobada{background:#17713d;color:#fff}.mini.rechazada{background:var(--red);color:#fff}.mini.pendiente{background:var(--line)}
  .thumb{width:56px;height:56px;object-fit:cover;border-radius:6px;border:1px solid var(--line);display:block}
  .pag{display:flex;gap:16px;align-items:center;justify-content:center;margin-top:16px}
  .pag a{color:var(--mag);font-weight:700;text-decoration:none}
  .muted{color:var(--gray)}.empty{padding:24px;text-align:center;color:var(--gray)}
  @media(max-width:700px){input[type=search],select{min-width:0;flex:1}}
</style>`;

function vistaLogin(err) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Admin · Mi morral.</title>
<style>
  @font-face{font-family:"Poppins";font-weight:700;src:url("/fonts/Poppins-Bold.woff2") format("woff2")}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0b;font-family:"Poppins",system-ui,sans-serif;
    background-image:repeating-linear-gradient(115deg,transparent 0 40px,rgba(219,6,245,.13) 40px 44px)}
  form{background:#fff;border-radius:14px;padding:32px;width:min(360px,92vw);border-top:6px solid #db06f5}
  h1{text-transform:uppercase;margin:0 0 18px;font-size:1.6rem;line-height:1.05}h1 b{color:#db06f5}
  label{display:block;font-size:.75rem;font-weight:700;text-transform:uppercase;margin:12px 0 6px}
  input{width:100%;box-sizing:border-box;border:1.5px solid #e6e6e6;border-radius:8px;padding:12px;font:inherit;font-size:16px}
  button{margin-top:20px;width:100%;background:#58ff1e;color:#0b0b0b;border:0;border-radius:8px;padding:13px;font:700 1rem "Poppins",sans-serif;text-transform:uppercase;cursor:pointer}
  .err{color:#EA0029;font-weight:600;font-size:.85rem;margin-top:12px}
</style></head><body>
<form method="post" action="/admin/login">
  <h1>Mi morral<b>.</b><br>Admin</h1>
  <label for="u">Usuario</label><input id="u" name="usuario" autocomplete="username" required>
  <label for="c">Contraseña</label><input id="c" name="clave" type="password" autocomplete="current-password" required>
  ${err ? `<div class="err">${h(err)}</div>` : ''}
  <button>Entrar</button>
</form></body></html>`;
}

module.exports = router;
