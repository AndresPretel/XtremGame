<?php
/* =========================================================
   Atrapa el morral · Xtrem — Configuración
   ========================================================= */

// Usuario y contraseña del panel de administración (/admin/)
// CAMBIA LA CONTRASEÑA antes de publicar.
const ADMIN_USER = 'admin';
const ADMIN_PASS = 'CambiaEstaClave2026!';

// MODO PRUEBAS: muestra en el panel un botón para borrar todos los registros
// y dejar los 10.000 códigos disponibles otra vez. PONER EN false AL PUBLICAR.
const MODO_PRUEBAS = true;

// Base de datos. Por defecto SQLite (no requiere instalar nada).
// Para MySQL: 'mysql:host=localhost;dbname=xtrem;charset=utf8mb4' + usuario y clave.
const DB_DSN  = 'sqlite:' . __DIR__ . '/data/xtrem.sqlite';
const DB_USER = null;
const DB_PASS = null;

// Fechas de la actividad (hora Colombia)
const FECHA_INICIO = '2026-12-01 00:00:00';  // ajústala a la fecha real de inicio
const FECHA_FIN    = '2026-12-24 23:59:59';

// ---------------- Juego ----------------
// El SERVIDOR decide qué sale, dónde y cuándo, y calcula el puntaje.
// El navegador solo muestra la partida y reporta los toques.
const JUEGO_SEGUNDOS = 60;       // duración de cada partida
// Puntaje perfecto: el servidor reparte exactamente estos puntos entre todos los morrales
// que salen en la partida (atrapar todos a tiempo, sin calaveras ni fallos = este puntaje).
const PUNTAJE_PERFECTO = 5000;
const MULTIPLICADOR_ESPECIAL = 3;      // un especial vale el triple que un morral normal
const TOTAL_MORRALES = 5;              // imágenes img/morrales/morral-01.webp ... morral-05.webp
                                       // 01 Cleveland · 02 Yuki · 03 Bronx 2.0 (normales) · 04 Echo · 05 15968016941 (especiales)
const MORRALES_ESPECIALES = [3, 4];    // posiciones (desde 0) de los especiales: morral-04 (Echo) y morral-05 (15968016941)
const CALAVERA = -200;             // penitencia
const FALLO = -50;                 // toque al aire o en un hoyo vacío
const FACTOR_ESCONDIENDO = 0.6;    // atrapado mientras se esconde: 60 % de los puntos
const PROB_ESPECIAL = 0.12;          // probabilidad de que un morral sea especial (al azar)
const PROB_CALAVERA = 0.15;         // probabilidad de calavera en cada aparición (al azar)

// ------------- Antitrampas -------------
const REACCION_MIN_MS      = 100;  // ningún humano reacciona antes de esto: el toque se descarta
const SOSPECHA_REACCION_MS = 230;  // reacción promedio por debajo de esto => revisar
const SOSPECHA_ACIERTO     = 0.95; // atrapó más del 95 % de los morrales => revisar
const LIMITE_REGISTROS_IP  = 15;   // registros de factura por IP por hora
const LIMITE_PARTIDAS_IP   = 30;   // partidas por IP por hora
// Las partidas marcadas "Revisar" no salen en el ranking público hasta que las valides en el panel
const RANKING_OCULTAR_SOSPECHOSAS = true;

// CAPTCHA Cloudflare Turnstile (gratis). Déjalo vacío para desactivarlo.
// Llaves en: https://dash.cloudflare.com/ > Turnstile
const TURNSTILE_SITE_KEY = '';
const TURNSTILE_SECRET   = '';

// Facturas
const MAX_MB_FACTURA = 8;
const UPLOAD_DIR = __DIR__ . '/uploads';
const CSV_CODIGOS = __DIR__ . '/data/codigos.csv';

date_default_timezone_set('America/Bogota');
