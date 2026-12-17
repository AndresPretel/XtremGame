/* =========================================================
   Mi morral. · Atrapa el morral · Xtrem — Servidor (Node.js + Express)
   Inicio:  npm install  →  npm start
   ========================================================= */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const C = require('./src/config');

const app = express();
app.disable('x-powered-by');
if (C.TRUST_PROXY) app.set('trust proxy', 1);

// Huella (hash) de los scripts propios de la página: solo esos pueden ejecutarse (CSP)
const html = fs.readFileSync(path.join(C.DIR_PUBLICO, 'index.html'), 'utf8');
const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(m => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);

const cspBase = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", ...hashes, 'https://challenges.cloudflare.com'],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  fontSrc: ["'self'", 'https://fonts.gstatic.com'],
  imgSrc: ["'self'", 'data:', 'blob:'],
  connectSrc: ["'self'"],
  frameSrc: ['https://challenges.cloudflare.com'],
  formAction: ["'self'"],
  frameAncestors: ["'none'"],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  upgradeInsecureRequests: null,
};
app.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives: cspBase } }));

app.use('/api', require('./src/api'));
// El panel usa un confirm() en un botón: se permite solo ahí
app.use('/admin',
  helmet.contentSecurityPolicy({ useDefaults: false, directives: { ...cspBase, scriptSrc: ["'self'"], scriptSrcAttr: ["'unsafe-inline'"] } }),
  require('./src/admin'));

// Archivos públicos (la página, imágenes, fuente). data/ y uploads/ NO se publican.
app.use(express.static(C.DIR_PUBLICO, {
  dotfiles: 'ignore', index: 'index.html',
  setHeaders: (res, ruta) => { if (ruta.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); },
}));
app.use((req, res) => res.status(404).send('No encontrado'));

app.listen(C.PUERTO, () => {
  console.log(`\n  Mi morral. · Atrapa el morral`);
  console.log(`  Página:  http://localhost:${C.PUERTO}`);
  console.log(`  Admin:   http://localhost:${C.PUERTO}/admin`);
  if (C.MODO_PRUEBAS) console.log('  ⚠ MODO PRUEBAS activo (ponlo en false en .env antes de publicar)\n');
});
