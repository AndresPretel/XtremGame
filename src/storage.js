/* Almacenamiento de las fotos de facturas.
   - Con BLOB_READ_WRITE_TOKEN (Vercel Blob, tienda PRIVADA): se guardan en la nube. Es lo que persiste en Vercel.
   - Sin token (local): carpeta uploads/. */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const C = require('./config');

// Vercel crea la variable con el prefijo que se elija al conectar el Blob (BLOB_ por defecto)
const TOKEN = process.env.BLOB_READ_WRITE_TOKEN || process.env.XTREM_READ_WRITE_TOKEN || '';
const NUBE = !!TOKEN;
if (!NUBE && process.env.VERCEL) throw new Error('[storage] Falta BLOB_READ_WRITE_TOKEN: conecta un Vercel Blob (privado) al proyecto.');
const blob = NUBE ? require('@vercel/blob') : null;
const TIPOS = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** Guarda la foto. `rel` es "AAAA-MM/hash.ext". */
async function guardar(rel, buffer) {
  if (NUBE) {
    await blob.put(`facturas/${rel}`, buffer, {
      token: TOKEN, access: 'private', addRandomSuffix: false, allowOverwrite: true,
      contentType: TIPOS[path.extname(rel).slice(1)] || 'application/octet-stream',
    });
    return;
  }
  const ruta = path.join(C.DIR_UPLOADS, rel);
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(ruta, buffer, { flag: 'w' });
}

/** Devuelve { stream, tipo } o null si no existe. */
async function leer(rel) {
  const tipo = TIPOS[path.extname(rel).slice(1)] || 'application/octet-stream';
  if (NUBE) {
    const r = await blob.get(`facturas/${rel}`, { access: 'private', token: TOKEN });
    if (!r || !r.stream) return null;
    return { stream: Readable.fromWeb(r.stream), tipo };
  }
  const base = path.resolve(C.DIR_UPLOADS), ruta = path.resolve(base, rel);
  if (!ruta.startsWith(base + path.sep) || !fs.existsSync(ruta)) return null;
  return { stream: fs.createReadStream(ruta), tipo };
}

/** Borra todas las fotos (solo para el botón de reinicio en modo pruebas). */
async function borrarTodo() {
  if (NUBE) {
    let cursor;
    do {
      const r = await blob.list({ prefix: 'facturas/', cursor, token: TOKEN });
      if (r.blobs.length) await blob.del(r.blobs.map(b => b.url), { token: TOKEN });
      cursor = r.hasMore ? r.cursor : undefined;
    } while (cursor);
    return;
  }
  fs.rmSync(C.DIR_UPLOADS, { recursive: true, force: true });
  fs.mkdirSync(C.DIR_UPLOADS, { recursive: true });
}

module.exports = { guardar, leer, borrarTodo };
