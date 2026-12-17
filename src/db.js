/* Base de datos PostgreSQL (Neon).
   Configura DATABASE_URL con la cadena de conexión de Neon (la "pooled", con sslmode=require).
   Todas las funciones son asíncronas y usan "?" como marcador: `await db.get(sql, ...args)`,
   `db.all`, `db.run`, `db.exec`, `db.tx`. */
const fs = require('fs');
const { Pool, types } = require('pg');
const C = require('./config');

// COUNT/SUM/BIGINT llegan como número (no como texto)
types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);

const url = process.env.DATABASE_URL;
if (!url) throw new Error('[db] Falta DATABASE_URL (cadena de conexión de Neon). Ver .env.example.');
const pool = new Pool({ connectionString: url, max: process.env.VERCEL ? 3 : 10, idleTimeoutMillis: 10000, connectionTimeoutMillis: 15000 });
pool.on('error', e => console.error('[db] conexión inactiva con error:', e.message));

/** "?" -> $1, $2… */
const numerar = sql => { let n = 0; return sql.replace(/\?/g, () => `$${++n}`); };

/** Operaciones comunes sobre el pool o sobre una conexión de transacción. */
const ops = x => ({
  async all(sql, ...args) { return (await x.query(numerar(sql), args)).rows; },
  async get(sql, ...args) { return (await x.query(numerar(sql), args)).rows[0]; },
  async run(sql, ...args) {
    // Los INSERT devuelven el id nuevo (todas las tablas tienen "id")
    const q = /^\s*INSERT/i.test(sql) && !/RETURNING/i.test(sql) ? `${sql} RETURNING id` : sql;
    const r = await x.query(numerar(q), args);
    return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id };
  },
  async exec(script) { await x.query(script); },
});

const db = {
  ...ops(pool),
  /** Todo o nada: si fn lanza un error, no se guarda nada. fn recibe t con get/all/run/exec. */
  async tx(fn) {
    const cn = await pool.connect();
    try {
      await cn.query('BEGIN');
      const r = await fn(ops(cn));
      await cn.query('COMMIT');
      return r;
    } catch (e) {
      try { await cn.query('ROLLBACK'); } catch { /* conexión caída */ }
      throw e;
    } finally { cn.release(); }
  },
};

async function instalar() {
  // Un solo arranque a la vez (varias instancias de Vercel pueden iniciar juntas)
  const cn = await pool.connect();
  try {
    // Candado de transacción (funciona con el pooler de Neon; los candados de sesión no)
    await cn.query('BEGIN');
    await cn.query('SELECT pg_advisory_xact_lock(727001)');
    await cn.query(`
    CREATE TABLE IF NOT EXISTS participantes (
      id SERIAL PRIMARY KEY,
      cedula TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL, telefono TEXT, correo TEXT, ciudad TEXT, instagram TEXT,
      creado TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS facturas (
      id SERIAL PRIMARY KEY,
      participante_id INTEGER NOT NULL REFERENCES participantes(id),
      imagen TEXT NOT NULL, hash TEXT NOT NULL UNIQUE,
      estado TEXT NOT NULL DEFAULT 'pendiente', ip TEXT, creado TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS codigos (
      id SERIAL PRIMARY KEY,
      codigo TEXT NOT NULL UNIQUE, estado TEXT NOT NULL DEFAULT 'disponible',
      factura_id INTEGER, participante_id INTEGER, asignado_en TEXT, usado_en TEXT);
    CREATE TABLE IF NOT EXISTS partidas (
      id SERIAL PRIMARY KEY,
      codigo_id INTEGER NOT NULL UNIQUE, participante_id INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
      inicio TEXT NOT NULL, inicio_ms BIGINT, plan TEXT, eventos TEXT,
      fin TEXT, puntaje INTEGER, atrapados INTEGER, fallos INTEGER, reaccion INTEGER, aciertos_pct INTEGER,
      estado TEXT NOT NULL DEFAULT 'ok', motivo TEXT);
    CREATE TABLE IF NOT EXISTS intentos (
      id SERIAL PRIMARY KEY, ip TEXT NOT NULL, accion TEXT NOT NULL, ts BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_codigos_estado ON codigos(estado);
    CREATE INDEX IF NOT EXISTS ix_intentos ON intentos(ip, accion, ts);
    CREATE INDEX IF NOT EXISTS ix_partidas_part ON partidas(participante_id);
    `);

    // Carga los 10.000 códigos de data/codigos.csv la primera vez
    const total = (await cn.query('SELECT COUNT(*)::int n FROM codigos')).rows[0].n;
    if (total === 0 && fs.existsSync(C.CSV_CODIGOS)) {
      const codigos = fs.readFileSync(C.CSV_CODIGOS, 'utf8').split(/\r?\n/).slice(1)
        .map(l => (l.split(',')[1] || '').trim().toUpperCase()).filter(Boolean);
      await cn.query('INSERT INTO codigos (codigo) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [codigos]);
      console.log(`[db] ${codigos.length} códigos cargados.`);
    }
    await cn.query('COMMIT');
  } catch (e) {
    try { await cn.query('ROLLBACK'); } catch { /* conexión caída */ }
    throw e;
  } finally { cn.release(); }
}

let lista = null;
/** Crea tablas y códigos una sola vez por proceso (en Vercel, una vez por arranque en frío). */
db.listo = () => (lista ??= instalar().catch(e => { lista = null; throw e; }));

module.exports = db;
