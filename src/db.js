/* Base de datos libSQL (compatible con SQLite).
   - En Vercel / producción: Turso (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN). Es lo que persiste.
   - En local, sin variables: archivo data/xtrem.sqlite (se crea solo).
   Todas las funciones son asíncronas: usa `await db.get(...)`, `db.all`, `db.run`, `db.exec`, `db.tx`. */
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');
const C = require('./config');

let url = process.env.TURSO_DATABASE_URL;
if (!url) {
  if (process.env.VERCEL) throw new Error('[db] Falta TURSO_DATABASE_URL en las variables de entorno de Vercel.');
  fs.mkdirSync(path.dirname(C.ARCHIVO_DB), { recursive: true });
  url = 'file:' + C.ARCHIVO_DB;
}
const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });

const fila = (rs, r) => Object.fromEntries(rs.columns.map((c, i) => [c, r[i]]));
const enviar = (x, sql, args) => x.execute({ sql, args });

/** Operaciones comunes sobre el cliente o sobre una transacción. */
const ops = x => ({
  async all(sql, ...args) { const rs = await enviar(x, sql, args); return rs.rows.map(r => fila(rs, r)); },
  async get(sql, ...args) { const rs = await enviar(x, sql, args); return rs.rows[0] ? fila(rs, rs.rows[0]) : undefined; },
  async run(sql, ...args) {
    const rs = await enviar(x, sql, args);
    return { changes: rs.rowsAffected, lastInsertRowid: Number(rs.lastInsertRowid ?? 0) };
  },
  exec: script => x.executeMultiple(script),
});

const db = {
  ...ops(client),
  /** Todo o nada: si fn lanza un error, no se guarda nada. fn recibe t con get/all/run/exec. */
  async tx(fn) {
    const t = await client.transaction('write');
    try {
      const r = await fn(ops(t));
      await t.commit();
      return r;
    } catch (e) {
      try { await t.rollback(); } catch { /* ya cerrada */ }
      throw e;
    } finally { t.close(); }
  },
};

async function instalar() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS participantes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cedula TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL, telefono TEXT, correo TEXT, ciudad TEXT, instagram TEXT,
      creado TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS facturas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      participante_id INTEGER NOT NULL REFERENCES participantes(id),
      imagen TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
      estado TEXT NOT NULL DEFAULT 'pendiente', ip TEXT, creado TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS codigos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo TEXT NOT NULL UNIQUE, estado TEXT NOT NULL DEFAULT 'disponible',
      factura_id INTEGER, participante_id INTEGER, asignado_en TEXT, usado_en TEXT);
    CREATE TABLE IF NOT EXISTS partidas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo_id INTEGER NOT NULL UNIQUE, participante_id INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
      inicio TEXT NOT NULL, inicio_ms INTEGER, plan TEXT, eventos TEXT,
      fin TEXT, puntaje INTEGER, atrapados INTEGER, fallos INTEGER, reaccion INTEGER, aciertos_pct INTEGER,
      estado TEXT NOT NULL DEFAULT 'ok', motivo TEXT);
    CREATE TABLE IF NOT EXISTS intentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, accion TEXT NOT NULL, ts INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_codigos_estado ON codigos(estado);
    CREATE INDEX IF NOT EXISTS ix_intentos ON intentos(ip, accion, ts);
    CREATE INDEX IF NOT EXISTS ix_partidas_part ON partidas(participante_id);
  `);

  // Bases creadas antes de agregar Instagram: se añade la columna sin perder datos
  if (!(await db.all('PRAGMA table_info(participantes)')).some(c => c.name === 'instagram')) {
    await db.exec('ALTER TABLE participantes ADD COLUMN instagram TEXT');
  }

  // Carga los 10.000 códigos de data/codigos.csv la primera vez
  const total = (await db.get('SELECT COUNT(*) n FROM codigos')).n;
  if (total === 0 && fs.existsSync(C.CSV_CODIGOS)) {
    const codigos = fs.readFileSync(C.CSV_CODIGOS, 'utf8').split(/\r?\n/).slice(1)
      .map(l => (l.split(',')[1] || '').trim().toUpperCase()).filter(Boolean);
    for (let i = 0; i < codigos.length; i += 500) {
      await client.batch(
        codigos.slice(i, i + 500).map(c => ({ sql: 'INSERT OR IGNORE INTO codigos (codigo) VALUES (?)', args: [c] })),
        'write');
    }
    console.log(`[db] ${(await db.get('SELECT COUNT(*) n FROM codigos')).n} códigos cargados.`);
  }
}

let lista = null;
/** Crea tablas y códigos una sola vez por proceso (en Vercel, una vez por arranque en frío). */
db.listo = () => (lista ??= instalar().catch(e => { lista = null; throw e; }));

module.exports = db;
