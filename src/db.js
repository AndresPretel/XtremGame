/* Base de datos SQLite (archivo data/xtrem.sqlite). Se crea sola la primera vez. */
const fs = require('fs');
const path = require('path');
const C = require('./config');

// SQLite integrado en Node.js (node:sqlite): no hay que compilar nada al instalar.
// En algunas versiones de Node muestra un aviso de "experimental"; se oculta solo ese aviso.
const avisar = process.emitWarning;
process.emitWarning = (w, ...r) => (String(w).includes('SQLite') ? undefined : avisar.call(process, w, ...r));
const { DatabaseSync } = require('node:sqlite');

fs.mkdirSync(path.dirname(C.ARCHIVO_DB), { recursive: true });
const db = new DatabaseSync(C.ARCHIVO_DB);
db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');

/** Ejecuta fn como una sola transacción: si algo falla, no se guarda nada. */
db.transaction = fn => (...args) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(...args); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
};

db.exec(`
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
if (!db.prepare('PRAGMA table_info(participantes)').all().some(c => c.name === 'instagram')) {
  db.exec('ALTER TABLE participantes ADD COLUMN instagram TEXT');
}


// Carga los 10.000 códigos de data/codigos.csv la primera vez
const total = db.prepare('SELECT COUNT(*) n FROM codigos').get().n;
if (total === 0 && fs.existsSync(C.CSV_CODIGOS)) {
  const lineas = fs.readFileSync(C.CSV_CODIGOS, 'utf8').split(/\r?\n/).slice(1);
  const ins = db.prepare('INSERT INTO codigos (codigo) VALUES (?)');
  db.transaction(() => {
    for (const l of lineas) {
      const cod = (l.split(',')[1] || '').trim().toUpperCase();
      if (cod) ins.run(cod);
    }
  })();
  console.log(`[db] ${db.prepare('SELECT COUNT(*) n FROM codigos').get().n} códigos cargados.`);
}

module.exports = db;
