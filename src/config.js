/* =========================================================
   Mi morral. · Atrapa el morral · Xtrem — Configuración
   Lo secreto (contraseña, llaves) va en el archivo .env, nunca aquí.
   ========================================================= */
require('dotenv').config();
const path = require('path');
const crypto = require('crypto');

const si = v => /^(1|true|si|sí|yes)$/i.test(String(v ?? '').trim());
const RAIZ = path.join(__dirname, '..');

const MODO_PRUEBAS = si(process.env.MODO_PRUEBAS ?? 'true');

const config = {
  // ---------------- Servidor ----------------
  PUERTO: Number(process.env.PORT) || 3000,
  // Pon TRUST_PROXY=1 si el servidor está detrás de un proxy (Nginx, Render, Railway, Cloudflare…)
  TRUST_PROXY: si(process.env.TRUST_PROXY) || !!process.env.VERCEL,   // Vercel siempre va detrás de proxy
  MODO_PRUEBAS,   // muestra en el panel el botón para reiniciar datos y desactiva los límites por IP

  // ---------------- Panel de administración ----------------
  ADMIN_USER: process.env.ADMIN_USER || 'admin',
  ADMIN_PASS: process.env.ADMIN_PASS || (MODO_PRUEBAS ? 'CambiaEstaClave2026!' : ''),
  // Usuario de solo lectura (opcional en producción: si LECTOR_PASS queda vacío, ese usuario no existe)
  LECTOR_USER: process.env.LECTOR_USER || 'lector',
  LECTOR_PASS: process.env.LECTOR_PASS || (MODO_PRUEBAS ? 'SoloLectura2026!' : ''),
  SESSION_SECRET: process.env.SESSION_SECRET || (MODO_PRUEBAS ? crypto.randomBytes(32).toString('hex') : ''),

  // ---------------- Fechas de la actividad (hora Colombia) ----------------
  FECHA_INICIO: process.env.FECHA_INICIO || '2026-12-01 00:00:00',
  FECHA_FIN: process.env.FECHA_FIN || '2026-12-24 23:59:59',
  ZONA_HORARIA: 'America/Bogota',

  // ---------------- Juego ----------------
  // El SERVIDOR decide qué sale, dónde y cuándo, y calcula el puntaje.
  JUEGO_SEGUNDOS: 60,
  PUNTAJE_PERFECTO: 5000,          // se reparte entre todos los morrales de la partida (interno, no se muestra)
  MULTIPLICADOR_ESPECIAL: 3,       // un especial vale el triple que un normal
  TOTAL_MORRALES: 5,               // public/img/morrales/morral-01.webp … morral-05.webp
                                   // 01 Cleveland · 02 Yuki · 03 Bronx 2.0 (normales) · 04 Echo · 05 15968016941 (especiales)
  MORRALES_ESPECIALES: [3, 4],     // posiciones (desde 0) de los especiales
  CALAVERA: -200,
  FALLO: -50,
  FACTOR_ESCONDIENDO: 0.6,         // atrapado mientras se esconde: 60 % de los puntos
  PROB_ESPECIAL: 0.12,
  PROB_CALAVERA: 0.15,
  ESPERA_MS: 3200,                 // cuenta regresiva 3-2-1-¡Ya! (debe coincidir con el index.html)
  VENTANA_OCULTAR_MS: 450,
  TOLERANCIA_MS: 120,
  MAX_EVENTOS: 400,

  // ---------------- Antitrampas ----------------
  REACCION_MIN_MS: 100,
  SOSPECHA_REACCION_MS: 230,
  SOSPECHA_ACIERTO: 0.95,
  LIMITE_REGISTROS_IP: 15,         // por hora
  LIMITE_PARTIDAS_IP: 30,          // por hora
  RANKING_OCULTAR_SOSPECHOSAS: true,

  // CAPTCHA Cloudflare Turnstile (gratis). Vacío = desactivado.
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY || '',
  TURNSTILE_SECRET: process.env.TURNSTILE_SECRET || '',

  // ---------------- Archivos ----------------
  MAX_MB_FACTURA: 4,               // Vercel limita el cuerpo de una petición a 4,5 MB; la página reduce la foto antes de enviarla
  DIR_PUBLICO: path.join(RAIZ, 'public'),
  DIR_VISTAS: path.join(RAIZ, 'views'),
  DIR_UPLOADS: path.join(RAIZ, 'uploads'),
  ARCHIVO_DB: path.join(RAIZ, 'data', 'xtrem.sqlite'),
  CSV_CODIGOS: path.join(RAIZ, 'data', 'codigos.csv'),
};

// En producción no se arranca con contraseñas por defecto
if (!MODO_PRUEBAS) {
  const faltan = ['ADMIN_PASS', 'SESSION_SECRET'].filter(k => !process.env[k]);
  if (faltan.length) {
    console.error(`\n[config] Falta configurar en .env: ${faltan.join(', ')}. El servidor no arranca sin ellas.\n`);
    process.exit(1);
  }
  if (process.env.ADMIN_PASS.length < 12) {
    console.error('\n[config] ADMIN_PASS debe tener al menos 12 caracteres.\n');
    process.exit(1);
  }
  if (process.env.LECTOR_PASS && process.env.LECTOR_PASS.length < 12) {
    console.error('\n[config] LECTOR_PASS debe tener al menos 12 caracteres (o déjalo vacío para no usar el usuario lector).\n');
    process.exit(1);
  }
}

/** Fecha y hora de Colombia en formato "AAAA-MM-DD HH:MM:SS" */
config.ahora = () =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: config.ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date());

// El lector debe tener usuario y clave propios: nunca los mismos del administrador
if (config.LECTOR_PASS && (config.LECTOR_USER === config.ADMIN_USER || config.LECTOR_PASS === config.ADMIN_PASS)) {
  console.error('\n[config] LECTOR_USER y LECTOR_PASS deben ser distintos a ADMIN_USER y ADMIN_PASS.\n');
  process.exit(1);
}

module.exports = config;
