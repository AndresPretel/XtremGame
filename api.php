<?php
/* =========================================================
   Atrapa el morral · Xtrem — API
   Acciones: config · registro · iniciar · golpes · finalizar · ranking
   El servidor genera cada partida y calcula el puntaje: el navegador
   solo muestra el juego y reporta los toques con su tiempo.
   ========================================================= */
require_once __DIR__ . '/db.php';
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function out(array $d, int $code = 200): never { http_response_code($code); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function fail(string $msg, int $code = 400): never { out(['ok' => false, 'error' => $msg], $code); }
function body(): array { $j = json_decode(file_get_contents('php://input'), true); return is_array($j) ? $j : $_POST; }
function soloDigitos($v): string { return preg_replace('/\D/', '', (string)$v); }
function limpiar($v, int $max = 120): string { return mb_substr(trim(strip_tags((string)$v)), 0, $max); }

function vigente(): void {
    $t = ahora();
    if ($t < FECHA_INICIO) fail('La actividad aún no ha comenzado.');
    if ($t > FECHA_FIN)    fail('La actividad ya terminó. ¡Gracias por participar!');
}

const ESPERA_MS = 3200;   // cuenta regresiva 3-2-1-¡Ya! antes de empezar (debe coincidir con el index.html)
const VENTANA_OCULTAR_MS = 450;
const TOLERANCIA_MS = 120;
const MAX_EVENTOS = 400;

function ms(): int { return (int) round(microtime(true) * 1000); }
function ip(): string { return substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 64); }
function azar(): float { return mt_rand() / mt_getrandmax(); }

/* Límite de intentos por IP por hora */
function limite(PDO $pdo, string $accion, int $max): void {
    if (MODO_PRUEBAS) return;   // en pruebas locales no se limita
    $pdo->prepare('DELETE FROM intentos WHERE ts < ?')->execute([time() - 3600]);
    $q = $pdo->prepare('SELECT COUNT(*) FROM intentos WHERE ip = ? AND accion = ?');
    $q->execute([ip(), $accion]);
    if ((int)$q->fetchColumn() >= $max) fail('Demasiados intentos desde esta conexión. Intenta de nuevo más tarde.', 429);
    $pdo->prepare('INSERT INTO intentos (ip, accion, ts) VALUES (?,?,?)')->execute([ip(), $accion, time()]);
}

/* CAPTCHA Cloudflare Turnstile (solo si hay llaves en config.php) */
function verificarCaptcha(?string $token): void {
    if (TURNSTILE_SECRET === '') return;
    if (!$token) fail('Completa la verificación de seguridad.');
    $data = http_build_query(['secret' => TURNSTILE_SECRET, 'response' => $token, 'remoteip' => ip()]);
    $ctx = stream_context_create(['http' => ['method' => 'POST', 'timeout' => 8,
        'header' => "Content-Type: application/x-www-form-urlencoded\r\n", 'content' => $data]]);
    $r = @file_get_contents('https://challenges.cloudflare.com/turnstile/v0/siteverify', false, $ctx);
    $j = $r ? json_decode($r, true) : null;
    if (empty($j['success'])) fail('No pudimos verificar que no eres un robot. Recarga la página e intenta de nuevo.');
}

/* Genera en el servidor qué morral sale, en qué hoyo, cuándo y por cuánto tiempo.
   Cantidades al azar (normales, especiales y calaveras). Al final reparte PUNTAJE_PERFECTO
   entre todos los morrales del plan: atraparlos todos a tiempo da exactamente ese puntaje. */
function generarPlan(): array {
    $dur = JUEGO_SEGUNDOS * 1000;
    $especiales = MORRALES_ESPECIALES;
    $normales = array_values(array_diff(range(0, TOTAL_MORRALES - 1), $especiales));
    $lerp = fn($a, $b, $x) => $a + ($b - $a) * $x;
    $ocupado = array_fill(0, 9, 0);
    $plan = []; $id = 0; $t = 0;
    while ($t < $dur - 900) {   // lo último sale con tiempo para alcanzar a atraparlo
        $prog = $t / $dur;
        $n = ($prog > .5 && azar() < .35) ? 2 : 1;
        for ($k = 0; $k < $n; $k++) {
            $libres = array_keys(array_filter($ocupado, fn($u) => $u <= $t));
            if (!$libres) break;
            $h = $libres[array_rand($libres)];
            if ($prog > .06 && azar() < PROB_CALAVERA) { $tipo = 'c'; $m = -1; }
            elseif ($especiales && azar() < PROB_ESPECIAL) { $tipo = 'e'; $m = $especiales[array_rand($especiales)]; }
            else { $tipo = 'n'; $m = $normales[array_rand($normales)]; }
            $d = (int) round($lerp(1050, 600, $prog) * ($tipo === 'e' ? .8 : 1));
            $ocupado[$h] = $t + $d + VENTANA_OCULTAR_MS + 150;
            $plan[] = ['id' => $id++, 'h' => $h, 'm' => $m, 'k' => $tipo, 'p' => $tipo === 'c' ? CALAVERA : 0, 't' => (int)$t, 'd' => $d];
        }
        $t += (int) round($lerp(850, 480, $prog));
    }
    return repartirPuntos($plan);
}

/* Reparte PUNTAJE_PERFECTO entre los morrales (especial = MULTIPLICADOR_ESPECIAL veces un normal),
   en múltiplos de 5 y sin que se pierda ni sobre un solo punto (método del mayor residuo). */
function repartirPuntos(array $plan): array {
    $idx = array_keys(array_filter($plan, fn($s) => $s['k'] !== 'c'));
    if (!$idx) return $plan;
    $peso = fn($s) => $s['k'] === 'e' ? MULTIPLICADOR_ESPECIAL : 1;
    $W = array_sum(array_map(fn($i) => $peso($plan[$i]), $idx));
    $unidades = intdiv(PUNTAJE_PERFECTO, 5);
    $resto = [];
    $asignadas = 0;
    foreach ($idx as $i) {
        $exacto = $unidades * $peso($plan[$i]) / $W;
        $plan[$i]['p'] = (int) floor($exacto) * 5;
        $asignadas += (int) floor($exacto);
        $resto[$i] = $exacto - floor($exacto);
    }
    arsort($resto);
    foreach (array_slice(array_keys($resto), 0, $unidades - $asignadas) as $i) $plan[$i]['p'] += 5;
    return $plan;
}

/* Guarda los toques que manda el navegador, marcando los que llegan en un tiempo imposible */
function guardarEventos(PDO $pdo, array $g, $lista): array {
    $eventos = json_decode($g['eventos'] ?? '[]', true) ?: [];
    $ahora = ms() - (int)$g['inicio_ms'];
    foreach (is_array($lista) ? array_slice($lista, 0, 120) : [] as $e) {
        if (count($eventos) >= MAX_EVENTOS) break;
        if (!is_array($e) || !isset($e['t'])) continue;
        $t = (int)$e['t'];
        $ev = ['t' => $t, 'r' => $ahora];
        if (!empty($e['f'])) $ev['f'] = 1; elseif (isset($e['s'])) $ev['s'] = (int)$e['s']; else continue;
        if ($t > $ahora + 2500) $ev['x'] = 'futuro';          // dice que tocó en un momento que aún no ha pasado
        elseif ($t < $ahora - 8000) $ev['x'] = 'tarde';       // toque reportado mucho después
        $eventos[] = $ev;
    }
    $pdo->prepare('UPDATE partidas SET eventos = ? WHERE id = ?')->execute([json_encode($eventos), $g['id']]);
    return $eventos;
}

/* Calcula el puntaje real a partir del plan y los toques, y busca señales de trampa */
function calcular(array $plan, array $eventos): array {
    $porId = []; foreach ($plan as $s) $porId[$s['id']] = $s;
    usort($eventos, fn($a, $b) => $a['t'] <=> $b['t']);
    $pts = 0; $atr = 0; $fallos = 0; $inval = 0; $tarde = 0; $golpeados = []; $reac = [];
    foreach ($eventos as $e) {
        if (($e['x'] ?? '') === 'futuro') { $inval++; continue; }
        if (($e['x'] ?? '') === 'tarde') $tarde++;
        if (!empty($e['f'])) { $fallos++; $pts = max(0, $pts + FALLO); continue; }
        $s = $porId[$e['s']] ?? null;
        if (!$s || isset($golpeados[$s['id']])) { $inval++; continue; }
        $dt = $e['t'] - $s['t'];
        if ($dt < REACCION_MIN_MS || $dt > $s['d'] + VENTANA_OCULTAR_MS + TOLERANCIA_MS) { $inval++; continue; }
        $golpeados[$s['id']] = 1;
        if ($s['k'] === 'c') { $pts = max(0, $pts + CALAVERA); continue; }
        $v = $s['p'];
        if ($dt > $s['d']) $v = (int) round($v * FACTOR_ESCONDIENDO / 5) * 5; else $reac[] = $dt;
        $pts = max(0, $pts + $v); $atr++;
    }
    $total = count(array_filter($plan, fn($s) => $s['k'] !== 'c' && $s['t'] < JUEGO_SEGUNDOS * 1000));
    $pct = $total ? (int) round($atr / $total * 100) : 0;
    $prom = $reac ? (int) round(array_sum($reac) / count($reac)) : null;
    $desv = null;
    if (count($reac) > 1) { $m = array_sum($reac) / count($reac); $desv = sqrt(array_sum(array_map(fn($x) => ($x - $m) ** 2, $reac)) / count($reac)); }

    $motivos = [];
    if ($inval > 3) $motivos[] = "$inval toques imposibles (fuera de tiempo, repetidos o de morrales que no existían)";
    if ($tarde > max(3, count($eventos) * .25)) $motivos[] = "$tarde toques enviados con retraso (posible envío manual)";
    if (count($reac) >= 10 && $prom < SOSPECHA_REACCION_MS) $motivos[] = "Reacción promedio muy rápida ($prom ms)";
    if (count($reac) >= 10 && $desv !== null && $desv < 35) $motivos[] = 'Tiempos de reacción demasiado parejos (' . round($desv) . ' ms de variación)';
    if ($atr >= 20 && $pct >= SOSPECHA_ACIERTO * 100) $motivos[] = "Atrapó el $pct % de los morrales";
    return ['puntaje' => $pts, 'atrapados' => $atr, 'fallos' => $fallos, 'reaccion' => $prom, 'pct' => $pct, 'motivos' => $motivos];
}

function revisarCodigo(PDO $pdo, array $b): array {
    $cedula = soloDigitos($b['cedula'] ?? '');
    $codigo = strtoupper(trim((string)($b['codigo'] ?? '')));
    $q = $pdo->prepare('SELECT c.id, c.estado, p.id AS pid, p.cedula FROM codigos c LEFT JOIN participantes p ON p.id = c.participante_id WHERE c.codigo = ?');
    $q->execute([$codigo]);
    $c = $q->fetch();
    if (!$c)                          fail('El código no existe. Verifica que lo escribiste bien.');
    if ($c['estado'] === 'usado')     fail('Este código ya fue usado. Registra otra factura para obtener uno nuevo.');
    if ($c['estado'] !== 'asignado')  fail('Este código aún no ha sido activado con una factura.');
    if ($c['cedula'] !== $cedula)     fail('Este código no corresponde a la cédula ingresada.');
    return $c;
}

$accion = $_GET['action'] ?? '';
try {
    $pdo = db();
    switch ($accion) {

    case 'config':
        // Reglas públicas del juego (las usa la pantalla de instrucciones)
        out(['ok' => true, 'captcha' => TURNSTILE_SITE_KEY, 'juego' => [
            'segundos' => JUEGO_SEGUNDOS, 'multiplicador' => MULTIPLICADOR_ESPECIAL,
            'especiales' => MORRALES_ESPECIALES, 'calavera' => CALAVERA, 'fallo' => FALLO, 'factor' => FACTOR_ESCONDIENDO]]);

    /* ---------- 1. Registrar factura y asignar un código ---------- */
    case 'registro':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido', 405);
        vigente();
        if (!empty($_POST['nollenar'])) out(['ok' => true, 'codigo' => 'XT-000000']); // bot
        verificarCaptcha($_POST['cf-turnstile-response'] ?? null);
        limite($pdo, 'registro', LIMITE_REGISTROS_IP);
        $nombre   = limpiar($_POST['nombre'] ?? '');
        $cedula   = soloDigitos($_POST['cedula'] ?? '');
        $telefono = soloDigitos($_POST['telefono'] ?? '');
        $correo   = limpiar($_POST['correo'] ?? '', 160);
        $ciudad   = limpiar($_POST['ciudad'] ?? '', 80);
        if (mb_strlen($nombre) < 3)                       fail('Escribe tu nombre completo.');
        if (strlen($cedula) < 5 || strlen($cedula) > 12)  fail('La cédula no es válida.');
        if (strlen($telefono) < 7)                         fail('El teléfono no es válido.');
        if (!filter_var($correo, FILTER_VALIDATE_EMAIL))   fail('El correo no es válido.');
        if (mb_strlen($ciudad) < 2)                        fail('Escribe tu ciudad.');
        if (empty($_POST['datos']) || empty($_POST['tyc'])) fail('Debes autorizar el tratamiento de datos y aceptar los términos.');

        $f = $_FILES['factura'] ?? null;
        if (!$f || $f['error'] !== UPLOAD_ERR_OK) fail('Sube la foto de tu factura.');
        if ($f['size'] > MAX_MB_FACTURA * 1024 * 1024) fail('La foto supera ' . MAX_MB_FACTURA . ' MB.');
        $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']);
        $ext = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp'][$mime] ?? null;
        if (!$ext) fail('Formato no válido. Usa JPG, PNG o WEBP.');
        $hash = hash_file('sha256', $f['tmp_name']);

        $dup = $pdo->prepare('SELECT 1 FROM facturas WHERE hash = ?'); $dup->execute([$hash]);
        if ($dup->fetchColumn()) fail('Esta foto de factura ya fue registrada. Sube una factura diferente.');

        $pdo->beginTransaction();
        // Participante: si la cédula ya existe se conservan sus datos del primer registro
        $p = $pdo->prepare('SELECT id FROM participantes WHERE cedula = ?'); $p->execute([$cedula]);
        $pid = $p->fetchColumn();
        if (!$pid) {
            $pdo->prepare('INSERT INTO participantes (cedula,nombre,telefono,correo,ciudad,creado) VALUES (?,?,?,?,?,?)')
                ->execute([$cedula, $nombre, $telefono, $correo, $ciudad, ahora()]);
            $pid = $pdo->lastInsertId();
        }
        $sub = date('Y-m');
        if (!is_dir(UPLOAD_DIR . "/$sub")) mkdir(UPLOAD_DIR . "/$sub", 0755, true);
        $rel = "$sub/" . substr($hash, 0, 24) . ".$ext";
        $pdo->prepare('INSERT INTO facturas (participante_id,imagen,hash,ip,creado) VALUES (?,?,?,?,?)')
            ->execute([$pid, $rel, $hash, $_SERVER['REMOTE_ADDR'] ?? '', ahora()]);
        $fid = $pdo->lastInsertId();

        // Asignar el siguiente código disponible (seguro ante registros simultáneos)
        $codigo = null;
        for ($i = 0; $i < 8 && !$codigo; $i++) {
            $c = $pdo->query("SELECT id, codigo FROM codigos WHERE estado = 'disponible' ORDER BY id LIMIT 1")->fetch();
            if (!$c) break;
            $u = $pdo->prepare("UPDATE codigos SET estado='asignado', factura_id=?, participante_id=?, asignado_en=? WHERE id=? AND estado='disponible'");
            $u->execute([$fid, $pid, ahora(), $c['id']]);
            if ($u->rowCount() === 1) $codigo = $c['codigo'];
        }
        if (!$codigo) { $pdo->rollBack(); fail('Se agotaron los códigos de participación.', 409); }
        if (!move_uploaded_file($f['tmp_name'], UPLOAD_DIR . "/$rel")) { $pdo->rollBack(); fail('No se pudo guardar la foto. Intenta de nuevo.', 500); }
        $pdo->commit();
        out(['ok' => true, 'codigo' => $codigo]);

    /* ---------- 2a. Revisar cédula + código SIN gastarlo (antes de mostrar las instrucciones) ---------- */
    case 'validar':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido', 405);
        vigente();
        $b = body();
        if (!empty($b['sitio'])) fail('Solicitud no válida.');
        limite($pdo, 'validar', LIMITE_PARTIDAS_IP * 2);
        revisarCodigo($pdo, $b);
        out(['ok' => true]);

    /* ---------- 2. Validar cédula + código y abrir partida ---------- */
    case 'iniciar':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido', 405);
        vigente();
        $b = body();
        if (!empty($b['sitio'])) fail('Solicitud no válida.');
        limite($pdo, 'iniciar', LIMITE_PARTIDAS_IP);
        $c = revisarCodigo($pdo, $b);

        $pdo->beginTransaction();
        $u = $pdo->prepare("UPDATE codigos SET estado='usado', usado_en=? WHERE id=? AND estado='asignado'");
        $u->execute([ahora(), $c['id']]);
        if ($u->rowCount() !== 1) { $pdo->rollBack(); fail('Este código ya fue usado.'); }
        $token = bin2hex(random_bytes(16));
        $plan = generarPlan();
        $pdo->prepare('INSERT INTO partidas (codigo_id, participante_id, token, inicio, inicio_ms, plan, eventos) VALUES (?,?,?,?,?,?,?)')
            ->execute([$c['id'], $c['pid'], $token, ahora(), ms() + ESPERA_MS, json_encode($plan), '[]']);
        $pdo->commit();
        // Se envía cuándo y dónde sale cada morral, pero el puntaje lo calcula el servidor
        $visible = array_map(fn($s) => ['id' => $s['id'], 'h' => $s['h'], 'm' => $s['m'], 'e' => $s['k'] === 'e', 'p' => $s['p'], 't' => $s['t'], 'd' => $s['d']], $plan);
        out(['ok' => true, 'token' => $token, 'segundos' => JUEGO_SEGUNDOS, 'espera' => ESPERA_MS, 'plan' => $visible,
             'reglas' => ['fallo' => FALLO, 'factor' => FACTOR_ESCONDIENDO, 'ocultar' => VENTANA_OCULTAR_MS]]);

    /* ---------- 2b. Toques durante la partida (llegan cada pocos segundos) ---------- */
    case 'golpes':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido', 405);
        $b = body();
        $q = $pdo->prepare('SELECT id, inicio_ms, eventos, fin FROM partidas WHERE token = ?'); $q->execute([(string)($b['token'] ?? '')]);
        $g = $q->fetch();
        if (!$g || $g['fin'] || !$g['inicio_ms']) fail('Partida no válida.');
        if (ms() - (int)$g['inicio_ms'] > JUEGO_SEGUNDOS * 1000 + 60000) fail('Partida vencida.');
        guardarEventos($pdo, $g, $b['ev'] ?? []);
        out(['ok' => true]);

    /* ---------- 3. Guardar el resultado de la partida ---------- */
    case 'finalizar':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Método no permitido', 405);
        $b = body();
        $q = $pdo->prepare('SELECT id, inicio_ms, plan, eventos, fin FROM partidas WHERE token = ?'); $q->execute([(string)($b['token'] ?? '')]);
        $g = $q->fetch();
        if (!$g || !$g['inicio_ms']) fail('Partida no encontrada.');
        if ($g['fin']) fail('Esta partida ya fue registrada.');
        if (ms() - (int)$g['inicio_ms'] < JUEGO_SEGUNDOS * 1000 - 1500) fail('La partida aún no ha terminado.');
        $eventos = guardarEventos($pdo, $g, $b['ev'] ?? []);
        $r = calcular(json_decode($g['plan'], true) ?: [], $eventos);
        // El puntaje que diga el navegador se ignora: vale el calculado aquí
        $pdo->prepare('UPDATE partidas SET fin=?, puntaje=?, atrapados=?, fallos=?, reaccion=?, aciertos_pct=?, estado=?, motivo=? WHERE id=?')
            ->execute([ahora(), $r['puntaje'], $r['atrapados'], $r['fallos'], $r['reaccion'], $r['pct'],
                       $r['motivos'] ? 'revisar' : 'ok', $r['motivos'] ? implode(' · ', $r['motivos']) : null, $g['id']]);
        out(['ok' => true, 'puntaje' => $r['puntaje'], 'atrapados' => $r['atrapados'], 'fallos' => $r['fallos']]);

    /* ---------- 4. Ranking público (mejor partida por cédula) ---------- */
    case 'ranking':
        $rows = $pdo->query("
            SELECT p.nombre, p.cedula, p.ciudad, MAX(g.puntaje) AS puntaje
            FROM partidas g
            JOIN participantes p ON p.id = g.participante_id
            JOIN codigos c ON c.id = g.codigo_id
            JOIN facturas f ON f.id = c.factura_id
            WHERE g.fin IS NOT NULL AND f.estado <> 'rechazada' AND g.estado <> 'anulada'
              " . (RANKING_OCULTAR_SOSPECHOSAS ? "AND g.estado <> 'revisar'" : '') . "
            GROUP BY p.id, p.nombre, p.cedula, p.ciudad
            ORDER BY puntaje DESC, MIN(g.fin) ASC
            LIMIT 10")->fetchAll();
        $out = array_map(function ($r) {
            $partes = preg_split('/\s+/', trim($r['nombre']));
            $nombre = $partes[0] . (isset($partes[1]) ? ' ' . mb_substr($partes[1], 0, 1) . '.' : '');
            return ['nombre' => $nombre, 'cedula' => '••••' . substr($r['cedula'], -3), 'ciudad' => $r['ciudad'], 'puntaje' => (int)$r['puntaje']];
        }, $rows);
        out(['ok' => true, 'ranking' => $out]);

    default:
        fail('Acción no válida.', 404);
    }
} catch (Throwable $e) {
    if (isset($pdo) && $pdo->inTransaction()) $pdo->rollBack();
    error_log('[xtrem] ' . $e->getMessage());
    fail('Ocurrió un error. Intenta de nuevo en unos minutos.', 500);
}
