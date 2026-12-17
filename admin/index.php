<?php
/* =========================================================
   Atrapa el morral · Xtrem — Panel de administración
   ========================================================= */
require_once __DIR__ . '/../db.php';
session_set_cookie_params(['httponly' => true, 'samesite' => 'Strict', 'secure' => !empty($_SERVER['HTTPS'])]);
session_name('xtrem_admin');
session_start();

function h($v): string { return htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8'); }
function url(array $p = []): string { return '?' . http_build_query(array_merge(['tab' => $_GET['tab'] ?? 'resumen'], $p)); }
if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(16));

/* ---------- Login ---------- */
if (isset($_GET['salir'])) { session_destroy(); header('Location: ./'); exit; }
$errLogin = '';
if (($_POST['accion'] ?? '') === 'login') {
    usleep(400000);
    if (hash_equals(ADMIN_USER, (string)$_POST['usuario']) && hash_equals(ADMIN_PASS, (string)$_POST['clave'])) {
        session_regenerate_id(true); $_SESSION['ok'] = true; header('Location: ./'); exit;
    }
    $errLogin = 'Usuario o contraseña incorrectos.';
}
if (empty($_SESSION['ok'])) { vistaLogin($errLogin); exit; }

$pdo = db();

/* ---------- Ver foto de factura (protegida) ---------- */
if (isset($_GET['img'])) {
    $q = $pdo->prepare('SELECT imagen FROM facturas WHERE id = ?'); $q->execute([(int)$_GET['img']]);
    $rel = $q->fetchColumn();
    $path = $rel ? realpath(UPLOAD_DIR . '/' . $rel) : false;
    if (!$path || !str_starts_with($path, realpath(UPLOAD_DIR))) { http_response_code(404); exit('No encontrada'); }
    header('Content-Type: ' . (new finfo(FILEINFO_MIME_TYPE))->file($path));
    header('Cache-Control: private, max-age=3600');
    readfile($path); exit;
}

/* ---------- Aprobar / rechazar factura ---------- */
if (($_POST['accion'] ?? '') === 'estado_factura') {
    if (!hash_equals($_SESSION['csrf'], (string)($_POST['csrf'] ?? ''))) exit('Token inválido');
    $estado = in_array($_POST['estado'] ?? '', ['pendiente', 'aprobada', 'rechazada'], true) ? $_POST['estado'] : 'pendiente';
    $pdo->prepare('UPDATE facturas SET estado = ? WHERE id = ?')->execute([$estado, (int)$_POST['id']]);
    header('Location: ' . ($_POST['volver'] ?? './')); exit;
}

/* ---------- Reiniciar datos (solo en modo pruebas) ---------- */
if (MODO_PRUEBAS && ($_POST['accion'] ?? '') === 'reiniciar') {
    if (!hash_equals($_SESSION['csrf'], (string)($_POST['csrf'] ?? ''))) exit('Token inválido');
    $pdo->beginTransaction();
    $pdo->exec('DELETE FROM partidas'); $pdo->exec('DELETE FROM facturas'); $pdo->exec('DELETE FROM participantes'); $pdo->exec('DELETE FROM intentos');
    $pdo->exec("UPDATE codigos SET estado='disponible', factura_id=NULL, participante_id=NULL, asignado_en=NULL, usado_en=NULL");
    $pdo->commit();
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator(UPLOAD_DIR, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($it as $f) { if ($f->getFilename() === '.htaccess') continue; $f->isDir() ? @rmdir($f->getPathname()) : @unlink($f->getPathname()); }
    header('Location: ./?reiniciado=1'); exit;
}

/* ---------- Validar / anular partida ---------- */
if (($_POST['accion'] ?? '') === 'estado_partida') {
    if (!hash_equals($_SESSION['csrf'], (string)($_POST['csrf'] ?? ''))) exit('Token inválido');
    $estado = in_array($_POST['estado'] ?? '', ['ok', 'revisar', 'anulada'], true) ? $_POST['estado'] : 'revisar';
    $pdo->prepare('UPDATE partidas SET estado = ? WHERE id = ?')->execute([$estado, (int)$_POST['id']]);
    header('Location: ' . ($_POST['volver'] ?? './')); exit;
}

/* ---------- Consultas base ---------- */
const SQL_RANKING = "
    SELECT p.id, p.nombre, p.cedula, p.telefono, p.correo, p.ciudad,
           MAX(g.puntaje) AS puntaje, COUNT(g.id) AS partidas,
           SUM(CASE WHEN f.estado='aprobada' THEN 1 ELSE 0 END) AS aprobadas,
           SUM(CASE WHEN f.estado='pendiente' THEN 1 ELSE 0 END) AS pendientes,
           SUM(CASE WHEN f.estado='rechazada' THEN 1 ELSE 0 END) AS rechazadas,
           SUM(CASE WHEN g.estado='revisar' THEN 1 ELSE 0 END) AS revisar,
           MIN(g.fin) AS primera
    FROM partidas g
    JOIN participantes p ON p.id = g.participante_id
    JOIN codigos c ON c.id = g.codigo_id
    JOIN facturas f ON f.id = c.factura_id
    WHERE g.fin IS NOT NULL AND g.estado <> 'anulada' %s
    GROUP BY p.id, p.nombre, p.cedula, p.telefono, p.correo, p.ciudad
    ORDER BY puntaje DESC, primera ASC";
const SQL_PARTICIPANTES = "
    SELECT p.*, (SELECT COUNT(*) FROM facturas f WHERE f.participante_id = p.id) AS facturas,
           (SELECT COUNT(*) FROM partidas g WHERE g.participante_id = p.id AND g.fin IS NOT NULL) AS partidas,
           (SELECT MAX(puntaje) FROM partidas g WHERE g.participante_id = p.id) AS mejor
    FROM participantes p %s ORDER BY p.creado DESC";
const SQL_CODIGOS = "
    SELECT c.codigo, c.estado, c.asignado_en, c.usado_en, p.nombre, p.cedula, g.puntaje, c.factura_id
    FROM codigos c LEFT JOIN participantes p ON p.id = c.participante_id
    LEFT JOIN partidas g ON g.codigo_id = c.id %s ORDER BY %s";

/* ---------- Exportar CSV ---------- */
if (isset($_GET['export'])) {
    $tipo = $_GET['export'];
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="xtrem-' . preg_replace('/\W/', '', $tipo) . '-' . date('Ymd-Hi') . '.csv"');
    $o = fopen('php://output', 'w'); fwrite($o, "\xEF\xBB\xBF");
    if ($tipo === 'ranking') {
        fputcsv($o, ['Puesto', 'Nombre', 'Cédula', 'Teléfono', 'Correo', 'Ciudad', 'Mejor puntaje', 'Partidas', 'Facturas aprobadas', 'Pendientes', 'Rechazadas']);
        foreach ($pdo->query(sprintf(SQL_RANKING, "AND f.estado <> 'rechazada'")) as $i => $r)
            fputcsv($o, [$i + 1, $r['nombre'], $r['cedula'], $r['telefono'], $r['correo'], $r['ciudad'], $r['puntaje'], $r['partidas'], $r['aprobadas'], $r['pendientes'], $r['rechazadas']]);
    } elseif ($tipo === 'participantes') {
        fputcsv($o, ['Nombre', 'Cédula', 'Teléfono', 'Correo', 'Ciudad', 'Facturas', 'Partidas', 'Mejor puntaje', 'Registro']);
        foreach ($pdo->query(sprintf(SQL_PARTICIPANTES, '')) as $r)
            fputcsv($o, [$r['nombre'], $r['cedula'], $r['telefono'], $r['correo'], $r['ciudad'], $r['facturas'], $r['partidas'], $r['mejor'], $r['creado']]);
    } else {
        fputcsv($o, ['Código', 'Estado', 'Cédula', 'Nombre', 'Asignado', 'Usado', 'Puntaje']);
        foreach ($pdo->query(sprintf(SQL_CODIGOS, '', 'c.id')) as $r)
            fputcsv($o, [$r['codigo'], $r['estado'], $r['cedula'], $r['nombre'], $r['asignado_en'], $r['usado_en'], $r['puntaje']]);
    }
    exit;
}

/* ---------- Datos de resumen ---------- */
$cnt = ['disponible' => 0, 'asignado' => 0, 'usado' => 0];
foreach ($pdo->query('SELECT estado, COUNT(*) n FROM codigos GROUP BY estado') as $r) $cnt[$r['estado']] = (int)$r['n'];
$totalCod = array_sum($cnt);
$fac = ['pendiente' => 0, 'aprobada' => 0, 'rechazada' => 0];
foreach ($pdo->query('SELECT estado, COUNT(*) n FROM facturas GROUP BY estado') as $r) $fac[$r['estado']] = (int)$r['n'];
$nPart = (int)$pdo->query('SELECT COUNT(*) FROM participantes')->fetchColumn();
$nJug  = (int)$pdo->query('SELECT COUNT(*) FROM partidas WHERE fin IS NOT NULL')->fetchColumn();
$nRev  = (int)$pdo->query("SELECT COUNT(*) FROM partidas WHERE fin IS NOT NULL AND estado = 'revisar'")->fetchColumn();

$tab = $_GET['tab'] ?? 'resumen';
$q   = trim((string)($_GET['q'] ?? ''));
$pag = max(1, (int)($_GET['p'] ?? 1));

function paginar(PDO $pdo, string $sql, array $params, int $pag, int $por = 50): array {
    $tot = $pdo->prepare("SELECT COUNT(*) FROM ($sql) t"); $tot->execute($params);
    $n = (int)$tot->fetchColumn();
    $st = $pdo->prepare($sql . " LIMIT $por OFFSET " . (($pag - 1) * $por)); $st->execute($params);
    return [$st->fetchAll(), $n, max(1, (int)ceil($n / $por))];
}
function navPag(int $pag, int $paginas): string {
    if ($paginas < 2) return '';
    $s = '<div class="pag">';
    if ($pag > 1) $s .= '<a href="' . h(url(['p' => $pag - 1, 'q' => $_GET['q'] ?? '', 'estado' => $_GET['estado'] ?? ''])) . '">← Anterior</a>';
    $s .= "<span>Página $pag de $paginas</span>";
    if ($pag < $paginas) $s .= '<a href="' . h(url(['p' => $pag + 1, 'q' => $_GET['q'] ?? '', 'estado' => $_GET['estado'] ?? ''])) . '">Siguiente →</a>';
    return $s . '</div>';
}
function botonesPartida(int $id, string $estado): string {
    $s = '';
    foreach (['ok' => 'Validar', 'anulada' => 'Anular', 'revisar' => 'Revisar'] as $e => $txt) {
        if ($e === $estado) continue;
        $cls = ['ok' => 'aprobada', 'anulada' => 'rechazada', 'revisar' => 'pendiente'][$e];
        $s .= '<form method="post" class="inl"><input type="hidden" name="accion" value="estado_partida"><input type="hidden" name="csrf" value="' . h($_SESSION['csrf']) . '">'
            . '<input type="hidden" name="id" value="' . $id . '"><input type="hidden" name="estado" value="' . $e . '"><input type="hidden" name="volver" value="' . h($_SERVER['REQUEST_URI']) . '">'
            . '<button class="mini ' . $cls . '">' . $txt . '</button></form>';
    }
    return $s;
}
function chip(string $estado): string { return '<span class="chip ' . h($estado) . '">' . h(ucfirst($estado)) . '</span>'; }
function botonesFactura(int $id, string $estado): string {
    $s = '';
    foreach (['aprobada' => 'Aprobar', 'rechazada' => 'Rechazar', 'pendiente' => 'Pendiente'] as $e => $txt) {
        if ($e === $estado) continue;
        $s .= '<form method="post" class="inl"><input type="hidden" name="accion" value="estado_factura"><input type="hidden" name="csrf" value="' . h($_SESSION['csrf']) . '">'
            . '<input type="hidden" name="id" value="' . $id . '"><input type="hidden" name="estado" value="' . $e . '"><input type="hidden" name="volver" value="' . h($_SERVER['REQUEST_URI']) . '">'
            . '<button class="mini ' . $e . '">' . $txt . '</button></form>';
    }
    return $s;
}
?><!DOCTYPE html>
<html lang="es"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Admin · Atrapa el morral Xtrem</title>
<link href="https://fonts.googleapis.com/css2?family=Oswald:wght@500;600;700&family=Montserrat:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root{--red:#EA0029;--black:#0b0b0b;--ink:#1c1c1c;--gray:#6b6b6b;--line:#e6e6e6;--bg:#f4f4f4}
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:Montserrat,system-ui,sans-serif;background:var(--bg);color:var(--ink);font-size:14px}
  h1,h2,.osw{font-family:Oswald,Impact,sans-serif;text-transform:uppercase}
  header{background:var(--black);color:#fff;border-bottom:4px solid var(--red)}
  .bar{max-width:1280px;margin:0 auto;padding:14px 20px;display:flex;align-items:center;gap:20px;flex-wrap:wrap}
  .bar h1{font-size:1.25rem}.bar h1 b{color:var(--red)}
  nav{display:flex;gap:4px;flex-wrap:wrap;flex:1}
  nav a{color:rgba(255,255,255,.75);text-decoration:none;padding:8px 12px;border-radius:8px;font-weight:600}
  nav a.on,nav a:hover{background:rgba(255,255,255,.1);color:#fff}
  .salir{color:#fff;opacity:.7;text-decoration:none;font-weight:600}
  main{max-width:1280px;margin:0 auto;padding:24px 20px 60px}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:18px}
  .kpi{background:#fff;border-radius:12px;padding:16px;border-top:4px solid var(--ink)}
  .kpi b{display:block;font-family:Oswald;font-size:2rem;line-height:1.1}
  .kpi span{color:var(--gray);font-size:.78rem;font-weight:600;text-transform:uppercase;letter-spacing:.05em}
  .kpi.r{border-color:var(--red)}.kpi.r b{color:var(--red)}
  .progress{background:#fff;border-radius:12px;padding:16px;margin-bottom:22px}
  .track{display:flex;height:16px;border-radius:8px;overflow:hidden;background:var(--line);margin-top:10px}
  .track i{display:block;height:100%}
  .legend{display:flex;gap:18px;flex-wrap:wrap;margin-top:10px;font-size:.8rem;color:var(--gray)}
  .legend span::before{content:"";display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;background:var(--c)}
  .card{background:#fff;border-radius:12px;padding:20px;margin-bottom:22px}
  .card h2{font-size:1.2rem;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  .tools{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;align-items:center}
  input[type=search],select{border:1.5px solid var(--line);border-radius:8px;padding:9px 12px;font:inherit;min-width:220px}
  .btn{background:var(--red);color:#fff;border:0;border-radius:8px;padding:9px 16px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none;display:inline-block}
  .btn.dark{background:var(--ink)}
  .scroll{overflow-x:auto}
  table{width:100%;border-collapse:collapse;font-size:.86rem}
  th{text-align:left;font-size:.7rem;text-transform:uppercase;letter-spacing:.06em;color:var(--gray);padding:8px;border-bottom:2px solid var(--ink);white-space:nowrap}
  td{padding:9px 8px;border-bottom:1px solid var(--line);vertical-align:middle}
  td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  td.big{font-family:Oswald;font-size:1.1rem}
  tr.top td:first-child{color:var(--red);font-family:Oswald;font-size:1.1rem}
  .mono{font-family:ui-monospace,Menlo,monospace;font-weight:600;letter-spacing:.04em}
  .chip{display:inline-block;padding:3px 9px;border-radius:999px;font-size:.72rem;font-weight:700;white-space:nowrap}
  .chip.disponible{background:#eef2f7;color:#40506a}.chip.asignado{background:#fff4d6;color:#8a5a00}.chip.usado{background:#e7f6ec;color:#17713d}
  .chip.pendiente{background:#fff4d6;color:#8a5a00}.chip.aprobada{background:#e7f6ec;color:#17713d}.chip.ok{background:#e7f6ec;color:#17713d}.chip.revisar{background:#fff1d0;color:#9a4b00}.chip.anulada{background:#eee;color:#666;text-decoration:line-through}
  .motivo{font-size:.78rem;color:#9a4b00;max-width:340px}
  .chip.rechazada{background:#ffe5ea;color:#b0001f}
  .inl{display:inline}
  .mini{border:0;border-radius:6px;padding:5px 9px;font:inherit;font-size:.75rem;font-weight:700;cursor:pointer;margin:2px}
  .mini.aprobada{background:#17713d;color:#fff}.mini.rechazada{background:var(--red);color:#fff}.mini.pendiente{background:var(--line)}
  .thumb{width:56px;height:56px;object-fit:cover;border-radius:6px;border:1px solid var(--line);display:block}
  .pag{display:flex;gap:16px;align-items:center;justify-content:center;margin-top:16px}
  .pag a{color:var(--red);font-weight:700;text-decoration:none}
  .muted{color:var(--gray)}
  .empty{padding:24px;text-align:center;color:var(--gray)}
  @media(max-width:700px){input[type=search],select{min-width:0;flex:1}}
</style></head>
<body>
<header><div class="bar">
  <h1>Atrapa el <b>morral</b> · Admin</h1>
  <nav>
    <?php foreach (['resumen' => 'Resumen', 'ranking' => 'Ranking', 'partidas' => 'Partidas' . ($nRev ? " ($nRev ⚠)" : ''), 'facturas' => 'Facturas', 'participantes' => 'Participantes', 'codigos' => 'Códigos'] as $k => $v): ?>
      <a href="?tab=<?= $k ?>" class="<?= $tab === $k ? 'on' : '' ?>"><?= $v ?></a>
    <?php endforeach; ?>
  </nav>
  <a class="salir" href="?salir=1">Salir</a>
</div></header>
<main>

<?php if ($tab === 'resumen'): ?>
  <?php if (MODO_PRUEBAS): ?>
  <div class="card" style="border:2px dashed var(--red);display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap">
    <div><strong>Modo pruebas activo.</strong> <span class="muted">Desactívalo en <code>config.php</code> (MODO_PRUEBAS = false) antes de publicar.</span>
      <?php if (isset($_GET['reiniciado'])): ?><br><strong style="color:#17713d">Listo: datos borrados y 10.000 códigos disponibles de nuevo.</strong><?php endif; ?></div>
    <form method="post" onsubmit="return confirm('¿Borrar todos los participantes, facturas y partidas y liberar los 10.000 códigos? No se puede deshacer.')">
      <input type="hidden" name="accion" value="reiniciar"><input type="hidden" name="csrf" value="<?= h($_SESSION['csrf']) ?>">
      <button class="btn">Reiniciar datos de prueba</button>
    </form>
  </div>
  <?php endif; ?>
  <div class="kpis">
    <div class="kpi"><b><?= number_format($totalCod, 0, ',', '.') ?></b><span>Códigos totales</span></div>
    <div class="kpi"><b><?= number_format($cnt['disponible'], 0, ',', '.') ?></b><span>Disponibles</span></div>
    <div class="kpi"><b><?= number_format($cnt['asignado'], 0, ',', '.') ?></b><span>Asignados sin jugar</span></div>
    <div class="kpi r"><b><?= number_format($cnt['usado'], 0, ',', '.') ?></b><span>Usados (jugados)</span></div>
    <a class="kpi <?= $nRev ? 'r' : '' ?>" href="?tab=partidas&estado=revisar" style="text-decoration:none;color:inherit"><b><?= number_format($nRev, 0, ',', '.') ?></b><span>Partidas por revisar ⚠</span></a>
    <div class="kpi"><b><?= number_format($nPart, 0, ',', '.') ?></b><span>Participantes</span></div>
    <div class="kpi"><b><?= number_format(array_sum($fac), 0, ',', '.') ?></b><span>Facturas · <?= $fac['pendiente'] ?> por validar</span></div>
  </div>
  <div class="progress">
    <strong>Uso de los códigos</strong>
    <?php $pc = fn($n) => $totalCod ? round($n / $totalCod * 100, 2) : 0; ?>
    <div class="track">
      <i style="width:<?= $pc($cnt['usado']) ?>%;background:var(--red)"></i>
      <i style="width:<?= $pc($cnt['asignado']) ?>%;background:#f5b700"></i>
    </div>
    <div class="legend">
      <span style="--c:var(--red)">Usados <?= $pc($cnt['usado']) ?>%</span>
      <span style="--c:#f5b700">Asignados <?= $pc($cnt['asignado']) ?>%</span>
      <span style="--c:var(--line)">Disponibles <?= $pc($cnt['disponible']) ?>%</span>
    </div>
  </div>
  <?php $top = $pdo->query(sprintf(SQL_RANKING, "AND f.estado <> 'rechazada'") . ' LIMIT 10')->fetchAll(); ?>
  <div class="card">
    <h2>Top 10 actual <a class="btn dark" href="?tab=ranking">Ver ranking completo</a></h2>
    <?= tablaRanking($top, 0) ?>
  </div>

<?php elseif ($tab === 'ranking'):
  $solo = !empty($_GET['aprobadas']);
  $where = $solo ? "AND f.estado = 'aprobada'" : "AND f.estado <> 'rechazada'";
  [$rows, $n, $paginas] = paginar($pdo, sprintf(SQL_RANKING, $where), [], $pag, 50); ?>
  <div class="card">
    <h2>Ranking <span><a class="btn dark" href="?export=ranking">Exportar CSV</a></span></h2>
    <div class="tools">
      <a class="btn <?= $solo ? 'dark' : '' ?>" href="?tab=ranking">Todas (sin rechazadas)</a>
      <a class="btn <?= $solo ? '' : 'dark' ?>" href="?tab=ranking&aprobadas=1">Solo facturas aprobadas</a>
      <span class="muted">Mejor partida por cédula · empate: gana quien lo logró primero.</span>
    </div>
    <?= tablaRanking($rows, ($pag - 1) * 50) ?>
    <?= navPag($pag, $paginas) ?>
  </div>

<?php elseif ($tab === 'facturas'):
  $estado = $_GET['estado'] ?? '';
  $w = []; $par = [];
  if (in_array($estado, ['pendiente', 'aprobada', 'rechazada'], true)) { $w[] = 'f.estado = ?'; $par[] = $estado; }
  if ($q !== '') { $w[] = '(p.cedula LIKE ? OR p.nombre LIKE ? OR c.codigo LIKE ?)'; array_push($par, "%$q%", "%$q%", '%' . strtoupper($q) . '%'); }
  $sql = 'SELECT f.id, f.estado, f.creado, p.nombre, p.cedula, p.ciudad, c.codigo, c.estado AS cestado, g.puntaje
          FROM facturas f JOIN participantes p ON p.id = f.participante_id
          LEFT JOIN codigos c ON c.factura_id = f.id LEFT JOIN partidas g ON g.codigo_id = c.id'
       . ($w ? ' WHERE ' . implode(' AND ', $w) : '') . ' ORDER BY f.id DESC';
  [$rows, $n, $paginas] = paginar($pdo, $sql, $par, $pag, 40); ?>
  <div class="card">
    <h2>Facturas (<?= number_format($n, 0, ',', '.') ?>)</h2>
    <form class="tools" method="get">
      <input type="hidden" name="tab" value="facturas">
      <input type="search" name="q" value="<?= h($q) ?>" placeholder="Buscar cédula, nombre o código">
      <select name="estado"><option value="">Todos los estados</option>
        <?php foreach (['pendiente', 'aprobada', 'rechazada'] as $e): ?><option value="<?= $e ?>" <?= $estado === $e ? 'selected' : '' ?>><?= ucfirst($e) ?></option><?php endforeach; ?>
      </select>
      <button class="btn">Filtrar</button>
    </form>
    <div class="scroll"><table>
      <thead><tr><th>Foto</th><th>Participante</th><th>Código</th><th>Puntaje</th><th>Registrada</th><th>Estado</th><th>Validar</th></tr></thead>
      <tbody>
      <?php foreach ($rows as $r): ?>
        <tr>
          <td><a href="?img=<?= (int)$r['id'] ?>" target="_blank"><img class="thumb" src="?img=<?= (int)$r['id'] ?>" alt="Factura" loading="lazy"></a></td>
          <td><strong><?= h($r['nombre']) ?></strong><br><span class="muted"><?= h($r['cedula']) ?> · <?= h($r['ciudad']) ?></span></td>
          <td><span class="mono"><?= h($r['codigo']) ?></span><br><?= chip($r['cestado'] ?? 'disponible') ?></td>
          <td class="n big"><?= $r['puntaje'] === null ? '<span class="muted">—</span>' : (int)$r['puntaje'] ?></td>
          <td class="muted"><?= h($r['creado']) ?></td>
          <td><?= chip($r['estado']) ?></td>
          <td><?= botonesFactura((int)$r['id'], $r['estado']) ?></td>
        </tr>
      <?php endforeach; if (!$rows): ?><tr><td colspan="7" class="empty">No hay facturas con ese filtro.</td></tr><?php endif; ?>
      </tbody></table></div>
    <?= navPag($pag, $paginas) ?>
  </div>

<?php elseif ($tab === 'participantes'):
  $w = ''; $par = [];
  if ($q !== '') { $w = 'WHERE p.cedula LIKE ? OR p.nombre LIKE ? OR p.correo LIKE ? OR p.telefono LIKE ?'; $par = array_fill(0, 4, "%$q%"); }
  [$rows, $n, $paginas] = paginar($pdo, sprintf(SQL_PARTICIPANTES, $w), $par, $pag, 50); ?>
  <div class="card">
    <h2>Participantes (<?= number_format($n, 0, ',', '.') ?>) <a class="btn dark" href="?export=participantes">Exportar CSV</a></h2>
    <form class="tools" method="get">
      <input type="hidden" name="tab" value="participantes">
      <input type="search" name="q" value="<?= h($q) ?>" placeholder="Buscar nombre, cédula, correo o teléfono">
      <button class="btn">Buscar</button>
    </form>
    <div class="scroll"><table>
      <thead><tr><th>Nombre</th><th>Cédula</th><th>Teléfono</th><th>Correo</th><th>Ciudad</th><th>Facturas</th><th>Partidas</th><th>Mejor</th><th>Registro</th></tr></thead>
      <tbody>
      <?php foreach ($rows as $r): ?>
        <tr>
          <td><strong><?= h($r['nombre']) ?></strong></td><td><?= h($r['cedula']) ?></td><td><?= h($r['telefono']) ?></td>
          <td><?= h($r['correo']) ?></td><td><?= h($r['ciudad']) ?></td>
          <td class="n"><a href="?tab=facturas&q=<?= h($r['cedula']) ?>"><?= (int)$r['facturas'] ?></a></td>
          <td class="n"><?= (int)$r['partidas'] ?></td><td class="n big"><?= $r['mejor'] === null ? '—' : (int)$r['mejor'] ?></td>
          <td class="muted"><?= h($r['creado']) ?></td>
        </tr>
      <?php endforeach; if (!$rows): ?><tr><td colspan="9" class="empty">Aún no hay participantes.</td></tr><?php endif; ?>
      </tbody></table></div>
    <?= navPag($pag, $paginas) ?>
  </div>

<?php elseif ($tab === 'partidas'):
  $estado = $_GET['estado'] ?? '';
  $w = ['g.fin IS NOT NULL']; $par = [];
  if (in_array($estado, ['ok', 'revisar', 'anulada'], true)) { $w[] = 'g.estado = ?'; $par[] = $estado; }
  if ($q !== '') { $w[] = '(p.cedula LIKE ? OR p.nombre LIKE ? OR c.codigo LIKE ?)'; array_push($par, "%$q%", "%$q%", '%' . strtoupper($q) . '%'); }
  $sql = 'SELECT g.id, g.fin, g.puntaje, g.atrapados, g.fallos, g.reaccion, g.aciertos_pct, g.estado, g.motivo, p.nombre, p.cedula, c.codigo
          FROM partidas g JOIN participantes p ON p.id = g.participante_id JOIN codigos c ON c.id = g.codigo_id
          WHERE ' . implode(' AND ', $w) . ' ORDER BY CASE g.estado WHEN \'revisar\' THEN 0 ELSE 1 END, g.puntaje DESC';
  [$rows, $n, $paginas] = paginar($pdo, $sql, $par, $pag, 50); ?>
  <div class="card">
    <h2>Partidas (<?= number_format($n, 0, ',', '.') ?>)</h2>
    <p class="muted" style="margin-bottom:12px">El servidor calcula el puntaje y marca "Revisar" las partidas con señales de trampa (reacción imposible, toques fuera de tiempo, aciertos casi perfectos).
      <?= RANKING_OCULTAR_SOSPECHOSAS ? 'Mientras estén en "Revisar" no salen en el ranking público.' : '' ?> Las anuladas no cuentan en ningún ranking.</p>
    <form class="tools" method="get">
      <input type="hidden" name="tab" value="partidas">
      <input type="search" name="q" value="<?= h($q) ?>" placeholder="Buscar cédula, nombre o código">
      <select name="estado"><option value="">Todos los estados</option>
        <?php foreach (['revisar' => 'Por revisar', 'ok' => 'OK', 'anulada' => 'Anuladas'] as $e => $txt): ?><option value="<?= $e ?>" <?= $estado === $e ? 'selected' : '' ?>><?= $txt ?></option><?php endforeach; ?>
      </select>
      <button class="btn">Filtrar</button>
    </form>
    <div class="scroll"><table>
      <thead><tr><th>Participante</th><th>Código</th><th>Puntaje</th><th>Atrapados</th><th>Fallos</th><th>Reacción</th><th>Aciertos</th><th>Estado</th><th>Acción</th></tr></thead>
      <tbody>
      <?php foreach ($rows as $r): ?>
        <tr>
          <td><strong><?= h($r['nombre']) ?></strong><br><span class="muted"><?= h($r['cedula']) ?> · <?= h($r['fin']) ?></span></td>
          <td class="mono"><?= h($r['codigo']) ?></td>
          <td class="n big"><?= (int)$r['puntaje'] ?></td>
          <td class="n"><?= (int)$r['atrapados'] ?></td><td class="n"><?= (int)$r['fallos'] ?></td>
          <td class="n"><?= $r['reaccion'] === null ? '—' : (int)$r['reaccion'] . ' ms' ?></td>
          <td class="n"><?= $r['aciertos_pct'] === null ? '—' : (int)$r['aciertos_pct'] . ' %' ?></td>
          <td><?= chip($r['estado']) ?><?= $r['motivo'] ? '<div class="motivo">' . h($r['motivo']) . '</div>' : '' ?></td>
          <td><?= botonesPartida((int)$r['id'], $r['estado']) ?></td>
        </tr>
      <?php endforeach; if (!$rows): ?><tr><td colspan="9" class="empty">No hay partidas con ese filtro.</td></tr><?php endif; ?>
      </tbody></table></div>
    <?= navPag($pag, $paginas) ?>
  </div>

<?php else: /* códigos */
  $estado = $_GET['estado'] ?? '';
  $w = []; $par = [];
  if (in_array($estado, ['disponible', 'asignado', 'usado'], true)) { $w[] = 'c.estado = ?'; $par[] = $estado; }
  if ($q !== '') { $w[] = '(c.codigo LIKE ? OR p.cedula LIKE ?)'; array_push($par, '%' . strtoupper($q) . '%', "%$q%"); }
  $orden = $estado === 'disponible' || $estado === '' ? 'c.id' : 'COALESCE(c.usado_en, c.asignado_en) DESC';
  [$rows, $n, $paginas] = paginar($pdo, sprintf(SQL_CODIGOS, $w ? 'WHERE ' . implode(' AND ', $w) : '', $orden), $par, $pag, 100); ?>
  <div class="card">
    <h2>Códigos (<?= number_format($n, 0, ',', '.') ?>) <a class="btn dark" href="?export=codigos">Exportar CSV</a></h2>
    <form class="tools" method="get">
      <input type="hidden" name="tab" value="codigos">
      <input type="search" name="q" value="<?= h($q) ?>" placeholder="Buscar código o cédula">
      <select name="estado"><option value="">Todos (<?= $totalCod ?>)</option>
        <?php foreach (['disponible', 'asignado', 'usado'] as $e): ?><option value="<?= $e ?>" <?= $estado === $e ? 'selected' : '' ?>><?= ucfirst($e) ?> (<?= $cnt[$e] ?>)</option><?php endforeach; ?>
      </select>
      <button class="btn">Filtrar</button>
    </form>
    <div class="scroll"><table>
      <thead><tr><th>Código</th><th>Estado</th><th>Participante</th><th>Asignado</th><th>Usado</th><th>Puntaje</th></tr></thead>
      <tbody>
      <?php foreach ($rows as $r): ?>
        <tr>
          <td class="mono"><?= h($r['codigo']) ?></td><td><?= chip($r['estado']) ?></td>
          <td><?= $r['nombre'] ? h($r['nombre']) . '<br><span class="muted">' . h($r['cedula']) . '</span>' : '<span class="muted">—</span>' ?></td>
          <td class="muted"><?= h($r['asignado_en'] ?? '—') ?></td><td class="muted"><?= h($r['usado_en'] ?? '—') ?></td>
          <td class="n big"><?= $r['puntaje'] === null ? '<span class="muted">—</span>' : (int)$r['puntaje'] ?></td>
        </tr>
      <?php endforeach; if (!$rows): ?><tr><td colspan="6" class="empty">No hay códigos con ese filtro.</td></tr><?php endif; ?>
      </tbody></table></div>
    <?= navPag($pag, $paginas) ?>
  </div>
<?php endif; ?>
</main>
</body></html>
<?php
function tablaRanking(array $rows, int $offset): string {
    if (!$rows) return '<div class="empty">Aún no hay partidas jugadas.</div>';
    $s = '<div class="scroll"><table><thead><tr><th>#</th><th>Participante</th><th>Contacto</th><th>Ciudad</th><th>Puntaje</th><th>Partidas</th><th>Facturas</th></tr></thead><tbody>';
    foreach ($rows as $i => $r) {
        $fact = '';
        if ($r['aprobadas'])  $fact .= '<span class="chip aprobada">' . (int)$r['aprobadas'] . ' aprob.</span> ';
        if ($r['pendientes']) $fact .= '<span class="chip pendiente">' . (int)$r['pendientes'] . ' pend.</span> ';
        if ($r['rechazadas']) $fact .= '<span class="chip rechazada">' . (int)$r['rechazadas'] . ' rech.</span>';
        if (!empty($r['revisar'])) $fact .= ' <a href="?tab=partidas&q=' . h($r['cedula']) . '"><span class="chip revisar">⚠ ' . (int)$r['revisar'] . ' por revisar</span></a>';
        $s .= '<tr class="' . ($offset + $i < 3 ? 'top' : '') . '"><td>' . ($offset + $i + 1) . '</td>'
            . '<td><strong>' . h($r['nombre']) . '</strong><br><span class="muted">' . h($r['cedula']) . '</span></td>'
            . '<td>' . h($r['telefono']) . '<br><span class="muted">' . h($r['correo']) . '</span></td>'
            . '<td>' . h($r['ciudad']) . '</td><td class="n big">' . (int)$r['puntaje'] . '</td><td class="n">' . (int)$r['partidas'] . '</td>'
            . '<td><a href="?tab=facturas&q=' . h($r['cedula']) . '">' . $fact . '</a></td></tr>';
    }
    return $s . '</tbody></table></div>';
}

function vistaLogin(string $err): void { ?>
<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Admin · Atrapa el morral</title>
<link href="https://fonts.googleapis.com/css2?family=Oswald:wght@600;700&family=Montserrat:wght@400;600;700&display=swap" rel="stylesheet">
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0b;font-family:Montserrat,sans-serif;
    background-image:repeating-linear-gradient(115deg,transparent 0 40px,rgba(234,0,41,.12) 40px 44px)}
  form{background:#fff;border-radius:14px;padding:32px;width:min(360px,92vw);border-top:5px solid #EA0029}
  h1{font-family:Oswald,sans-serif;text-transform:uppercase;margin:0 0 18px;font-size:1.6rem}h1 b{color:#EA0029}
  label{display:block;font-size:.75rem;font-weight:700;text-transform:uppercase;margin:12px 0 6px}
  input{width:100%;box-sizing:border-box;border:1.5px solid #e6e6e6;border-radius:8px;padding:12px;font:inherit;font-size:16px}
  button{margin-top:20px;width:100%;background:#EA0029;color:#fff;border:0;border-radius:8px;padding:13px;font-family:Oswald;font-size:1.05rem;text-transform:uppercase;cursor:pointer}
  .err{color:#EA0029;font-weight:600;font-size:.85rem;margin-top:12px}
</style></head><body>
<form method="post">
  <h1>Atrapa el <b>morral</b><br>Admin</h1>
  <input type="hidden" name="accion" value="login">
  <label for="u">Usuario</label><input id="u" name="usuario" autocomplete="username" required>
  <label for="c">Contraseña</label><input id="c" name="clave" type="password" autocomplete="current-password" required>
  <?php if ($err): ?><div class="err"><?= h($err) ?></div><?php endif; ?>
  <button>Entrar</button>
</form></body></html>
<?php }
