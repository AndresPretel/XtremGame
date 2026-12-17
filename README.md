# Mi morral. · Atrapa el morral · Xtrem (Node.js + Express)

Landing de la campaña **"Mi morral."**: registro de facturas, 10.000 códigos de un solo uso, juego "Atrapa el morral" validado en el servidor, ranking y panel de administración.

## Requisitos
- **Node.js 22.13 o superior** (funciona con 22, 24 y 26; recomendado: la versión LTS de https://nodejs.org).
- No hay que instalar Python ni Visual Studio: la base de datos usa el SQLite que ya viene dentro de Node (`node:sqlite`).
- Ya no se necesita XAMPP, Apache ni PHP.

## Probar en local (Windows)
**Opción rápida:** doble clic en `iniciar-local.bat`. La primera vez instala las dependencias, luego abre http://localhost:3000.

**A mano (cualquier sistema):**
```
npm install
npm start
```
- Página: http://localhost:3000
- Panel: http://localhost:3000/admin (mientras `MODO_PRUEBAS=true`):
  - Administrador: usuario `admin`, clave `CambiaEstaClave2026!`
  - Solo lectura: usuario `lector`, clave `SoloLectura2026!` (ve todo y exporta CSV, pero no puede modificar nada)
- Para que se reinicie solo al cambiar el código: `npm run dev`

## Configuración
- **`.env`** (secretos y entorno; copia de `.env.example`): puerto, modo pruebas, usuario y clave del panel, `SESSION_SECRET`, fechas de la actividad, proxy y CAPTCHA. **Nunca se sube a un repositorio.**
- **`src/config.js`** (reglas del juego): duración (60 s), puntaje perfecto interno (5000), multiplicador de especiales (×3), calavera (−200), fallo (−50), probabilidades, límites antitrampas.
- Morrales: `public/img/morrales/morral-01.webp` a `morral-05.webp` (01 Cleveland, 02 Yuki, 03 Bronx 2.0 normales · 04 Echo y 05 15968016941 especiales → `MORRALES_ESPECIALES: [3, 4]`).
- Fotos del inicio: `public/img/kv/mi-morral-1.webp` a `mi-morral-3.webp`.

## Estructura
```
server.js            Arranque de Express, cabeceras de seguridad y archivos públicos
src/config.js        Configuración y reglas del juego
src/db.js            Base de datos SQLite integrada en Node (se crea sola) y carga de los 10.000 códigos
src/juego.js         Plan de cada partida, reparto de puntos, cálculo del puntaje y antitrampas
src/api.js           API pública: /api/config, registro, validar, iniciar, golpes, finalizar, ranking
src/admin.js         Panel /admin
public/              Lo único que ve el navegador: index.html, imágenes y fuente
data/codigos.csv     Los 10.000 códigos · data/xtrem.sqlite (se crea al arrancar)
uploads/             Fotos de las facturas (privadas: solo se ven desde el panel)
```

## Publicar en un servidor
1. Necesitas un hosting que ejecute **Node.js** (VPS, Render, Railway, DigitalOcean, o cPanel con "Setup Node.js App"). Un hosting solo de PHP no sirve.
2. Sube la carpeta **sin** `node_modules`, `data/xtrem.sqlite` ni el contenido de `uploads/` de tus pruebas, y ejecuta `npm install --omit=dev`.
3. En `.env`:
   - `MODO_PRUEBAS=false`
   - `ADMIN_PASS=` una clave de 12 caracteres o más
   - `LECTOR_PASS=` otra clave de 12 caracteres o más para el usuario de solo lectura (o vacía si no lo vas a usar)
   - `SESSION_SECRET=` un texto aleatorio largo: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   - `TRUST_PROXY=1` si el hosting pone un proxy delante (casi siempre)
   - Fechas reales de la actividad
   - Sin la clave y el secreto, el servidor no arranca en producción.
4. Usa **HTTPS** (la cookie del panel se marca como segura automáticamente).
5. Para que siga corriendo: `npx pm2 start server.js --name mi-morral` (o el administrador de procesos del hosting).
6. Copias de seguridad: `data/xtrem.sqlite` y la carpeta `uploads/`.

## Seguridad
- **El servidor decide la partida y calcula el puntaje**; el navegador solo reporta los toques con su tiempo. Puntajes inventados, toques imposibles o enviados tarde se descartan o se marcan "Revisar".
- **Archivos:** las fotos se validan por su contenido real (JPG, PNG, WEBP), máximo 4 MB; se guardan fuera de la carpeta pública (carpeta `uploads/` en local, Vercel Blob privado en la nube) y solo se ven desde el panel con sesión.
- **Base de datos:** todas las consultas son parametrizadas (sin inyección SQL); registro y asignación de código en una sola transacción.
- **Panel:** cookie de sesión firmada (HMAC, `httpOnly`, `SameSite=Strict`, 8 h), token CSRF en cada botón, bloqueo de 15 min tras 10 intentos fallidos, `noindex`.
- **Cabeceras (Helmet):** política de contenido (CSP) que solo permite los scripts propios de la página (por su huella), `frame-ancestors 'none'`, sin `X-Powered-By`.
- **Límites por IP:** 15 registros y 30 partidas por hora (desactivados en modo pruebas). CAPTCHA Turnstile opcional.
- **Exportación CSV** protegida contra fórmulas maliciosas al abrirla en Excel.
- Ningún juego web es 100 % imposible de automatizar: valida siempre las facturas y las partidas del top antes de entregar premios.

## Despliegue en Vercel
La app corre en Vercel como una función Express (`api/index.js` → `server.js`); las imágenes y la fuente de `public/` las sirve la CDN.
Como Vercel no guarda archivos entre ejecuciones, los datos van fuera del servidor:

1. **Base de datos:** crea una base en [Turso](https://turso.tech) (`turso db create xtrem`) y obtén `TURSO_DATABASE_URL` y `TURSO_AUTH_TOKEN` (`turso db tokens create xtrem`). Las tablas y los 10.000 códigos se crean solos en la primera visita.
2. **Fotos:** en el proyecto de Vercel, pestaña *Storage* → crea un **Blob store con acceso privado** y conéctalo (agrega `BLOB_READ_WRITE_TOKEN` automáticamente).
3. **Variables de entorno** (Settings → Environment Variables): `MODO_PRUEBAS=false`, `ADMIN_PASS` (mín. 12 caracteres), `SESSION_SECRET` (aleatorio largo), `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, y opcionalmente `LECTOR_USER`/`LECTOR_PASS`, `FECHA_INICIO`/`FECHA_FIN`, `TURNSTILE_SITE_KEY`/`TURNSTILE_SECRET`.
4. Importa el repositorio en Vercel (Framework: *Other*, sin build command) y despliega.

Notas: Vercel limita cada petición a 4,5 MB, por eso la página reduce la foto antes de enviarla y el servidor acepta hasta 4 MB. En local nada cambia: `npm install && npm start` usa SQLite en `data/` y la carpeta `uploads/`.
