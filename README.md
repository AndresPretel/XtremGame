# Mi morral. · Atrapa el morral · Xtrem

Visual de la campaña **"Mi morral."** (con punto final): Poppins Bold (`fonts/Poppins-Bold.woff2`), colores magenta `#db06f5`, amarillo `#f6ff0e` y verde `#58ff1e`, fotos de la campaña en `img/kv/` y logo blanco en `img/logo/`. Fotos del inicio (rotan cada 5 s): `img/kv/mi-morral-1.webp` (1100×1042, casi cuadrada) y `mi-morral-2.webp` / `mi-morral-3.webp` (verticales, se muestran completas con los bordes difuminados). El recuadro respeta la proporción de la primera y no recorta ninguna.

Landing promocional: el participante registra su factura, recibe un código de un solo uso, juega "Atrapa el morral" y suma puntos en el ranking. Incluye panel de administración.

## Requisitos
- Hosting con **PHP 8.0 o superior** y las extensiones `pdo_sqlite` y `fileinfo` (vienen activas en casi todos los hostings, incluidos los de WordPress).
- Apache (los `.htaccess` protegen la base de datos y las fotos). Si es Nginx, ver al final.

## Probar en local (Windows)
**Opción A: XAMPP (recomendada, igual que un hosting real)**
1. Instala XAMPP: https://www.apachefriends.org/es/
2. Copia esta carpeta a `C:\xampp\htdocs\xtrem-atrapa-el-morral`.
3. Abre el panel de XAMPP y dale **Start** a Apache.
4. Landing: http://localhost/xtrem-atrapa-el-morral/ · Admin: http://localhost/xtrem-atrapa-el-morral/admin/

**Opción B: doble clic en `iniciar-servidor-local.bat`**
Usa el PHP de XAMPP (o el que tengas instalado) sin abrir Apache. Abre http://localhost:8000.
Ojo: este modo no lee los `.htaccess`, así que la base de datos queda visible en tu equipo. Solo para pruebas.

**Modo pruebas:** con `MODO_PRUEBAS = true` en `config.php`, el panel muestra un botón
"Reiniciar datos de prueba" que borra participantes, facturas y partidas y deja los 10.000 códigos disponibles.
**Ponlo en `false` antes de subirlo al servidor público.**

Al pasar a producción no subas `data/xtrem.sqlite` ni el contenido de `uploads/` de tus pruebas: así arranca limpio.

## Instalación en el servidor público
1. Sube la carpeta completa al servidor (por ejemplo a `public_html/atrapaelmorral/`).
2. Edita `config.php`:
   - `ADMIN_PASS`: **cambia la contraseña del panel**.
   - `FECHA_INICIO` y `FECHA_FIN`: fechas reales de la actividad. Fuera de ese rango no se puede registrar ni jugar.
3. Da permisos de escritura a las carpetas `data/` y `uploads/` (755 o 775, según el hosting).
4. Abre la landing una vez. En la primera visita se crea la base de datos `data/xtrem.sqlite` y se cargan los 10.000 códigos de `data/codigos.csv`.
5. Entra al panel en `/admin/`.

## Cómo funcionan los códigos
- Los 10.000 códigos están en `data/codigos.csv` (formato `XT-XXXXXX`, sin letras ni números que se confundan como O/0 o I/1).
- **Disponible** → todavía nadie lo tiene.
- **Asignado** → se le entregó a alguien al registrar una factura, pero aún no ha jugado.
- **Usado** → ya se jugó. No se puede volver a usar.
- Cada código solo funciona con la cédula de quien registró la factura.
- La misma foto de factura no se puede registrar dos veces.
- Si una cédula ya existe, se conservan los datos del primer registro.

## Panel de admin (`/admin/`)
- **Resumen:** códigos totales, disponibles, asignados y usados; participantes; facturas por validar; top 10.
- **Ranking:** mejor partida por cédula. Filtro "Solo facturas aprobadas" para definir ganadores. En empate gana quien lo logró primero.
- **Facturas:** foto, participante, código, puntaje. Botones Aprobar / Rechazar. Las partidas jugadas con facturas rechazadas salen del ranking público.
- **Participantes:** datos completos y búsqueda.
- **Códigos:** listado filtrable por estado.
- Exportar a CSV (se abre en Excel): ranking, participantes y códigos.

## Seguridad contra trampas
- **El servidor decide la partida:** al iniciar genera qué morral sale, en qué hoyo y cuándo.
- **El servidor calcula el puntaje:** el navegador solo reporta cada toque con su tiempo (cada 2 segundos, durante el juego). El puntaje que muestre la página se ignora.
- **Toques imposibles se descartan:** de morrales que no salieron, repetidos, antes de 100 ms o fuera del tiempo en que el morral estaba visible, o con un tiempo que aún no había pasado.
- **Partidas sospechosas → "Revisar":** reacción promedio menor a 230 ms, tiempos demasiado parejos (bot), más del 95 % de morrales atrapados, muchos toques imposibles o enviados con retraso. Se ven en el panel, pestaña **Partidas**, con el motivo y botones **Validar** / **Anular**. Mientras estén en revisión no salen en el ranking público (`RANKING_OCULTAR_SOSPECHOSAS`).
- **Límites por IP:** 15 registros y 30 partidas por hora (no aplican con `MODO_PRUEBAS = true`).
- **CAPTCHA opcional:** Cloudflare Turnstile (gratis). Pon las llaves en `TURNSTILE_SITE_KEY` y `TURNSTILE_SECRET`.
- **Lo que ninguna web puede impedir al 100 %:** un bot muy bien hecho que juegue como humano. Por eso los ganadores se definen con facturas aprobadas y revisando el top del ranking.

## Para cambiar el juego
- Duración: `JUEGO_SEGUNDOS` en `config.php` (hoy 60). La página la toma del servidor.
- Puntaje perfecto: `PUNTAJE_PERFECTO` (hoy 5000). En cada partida salen morrales, especiales y calaveras al azar,
  y el servidor reparte exactamente ese puntaje entre todos los morrales que van a salir (en múltiplos de 5).
  Atraparlos todos antes de que se escondan, sin tocar calaveras ni fallar = puntaje perfecto.
- Especiales: valen `MULTIPLICADOR_ESPECIAL` veces un normal (hoy ×3); salen con probabilidad `PROB_ESPECIAL`.
  Cuáles imágenes son especiales: `MORRALES_ESPECIALES` (hoy morral-04 Echo y morral-05 15968016941). Normales: morral-01 Cleveland, morral-02 Yuki y morral-03 Bronx 2.0.
- `CALAVERA` (−200), `FALLO` (−50), `FACTOR_ESCONDIENDO` (0.6 = 60 % de los puntos), `PROB_CALAVERA`.
- Si cambias las imágenes, reemplaza los archivos en `img/morrales/` con el mismo nombre.

## Usar MySQL en lugar de SQLite (opcional)
En `config.php` cambia `DB_DSN`, `DB_USER` y `DB_PASS`. Las tablas y los códigos se crean solos en la primera visita.

## Nginx
Agrega a la configuración del sitio:
```
location ~ ^/(data|uploads)/ { deny all; }
location ~ ^/(config|db)\.php$ { deny all; }
```

## Copias de seguridad
Descarga periódicamente `data/xtrem.sqlite` y la carpeta `uploads/`.
