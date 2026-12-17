<?php
require_once __DIR__ . '/config.php';

function db(): PDO {
    static $pdo = null;
    if ($pdo) return $pdo;
    $pdo = new PDO(DB_DSN, DB_USER, DB_PASS, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $sqlite = str_starts_with(DB_DSN, 'sqlite:');
    if ($sqlite) {
        $pdo->exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    }
    instalar($pdo, $sqlite);
    return $pdo;
}

/* Crea las tablas y carga los 10.000 códigos la primera vez. */
function instalar(PDO $pdo, bool $sqlite): void {
    $pk = $sqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'INT AUTO_INCREMENT PRIMARY KEY';
    $txt = $sqlite ? 'TEXT' : 'VARCHAR(190)';
    $pdo->exec("CREATE TABLE IF NOT EXISTS participantes (
        id $pk, cedula $txt NOT NULL UNIQUE, nombre $txt NOT NULL, telefono $txt, correo $txt, ciudad $txt,
        creado $txt NOT NULL)");
    $pdo->exec("CREATE TABLE IF NOT EXISTS facturas (
        id $pk, participante_id INT NOT NULL, imagen $txt NOT NULL, hash $txt NOT NULL UNIQUE,
        estado $txt NOT NULL DEFAULT 'pendiente', ip $txt, creado $txt NOT NULL)");
    $pdo->exec("CREATE TABLE IF NOT EXISTS codigos (
        id $pk, codigo $txt NOT NULL UNIQUE, estado $txt NOT NULL DEFAULT 'disponible',
        factura_id INT NULL, participante_id INT NULL, asignado_en $txt NULL, usado_en $txt NULL)");
    $pdo->exec("CREATE TABLE IF NOT EXISTS partidas (
        id $pk, codigo_id INT NOT NULL UNIQUE, participante_id INT NOT NULL, token $txt NOT NULL UNIQUE,
        inicio $txt NOT NULL, fin $txt NULL, puntaje INT NULL, atrapados INT NULL)");

    $pdo->exec("CREATE TABLE IF NOT EXISTS intentos (id $pk, ip $txt NOT NULL, accion $txt NOT NULL, ts INT NOT NULL)");

    // Columnas antitrampas (se agregan solas si la base ya existía)
    foreach ([
        'inicio_ms' => 'BIGINT NULL', 'plan' => 'TEXT NULL', 'eventos' => 'TEXT NULL',
        'fallos' => 'INT NULL', 'reaccion' => 'INT NULL', 'aciertos_pct' => 'INT NULL',
        'estado' => "VARCHAR(20) NOT NULL DEFAULT 'ok'", 'motivo' => 'TEXT NULL',
    ] as $col => $def) agregarColumna($pdo, $sqlite, 'partidas', $col, $def);

    $n = (int)$pdo->query('SELECT COUNT(*) FROM codigos')->fetchColumn();
    if ($n === 0 && is_readable(CSV_CODIGOS)) {
        $pdo->beginTransaction();
        $st = $pdo->prepare('INSERT INTO codigos (codigo) VALUES (?)');
        $f = fopen(CSV_CODIGOS, 'r');
        fgetcsv($f); // encabezado
        while (($row = fgetcsv($f)) !== false) {
            if (!empty($row[1])) $st->execute([strtoupper(trim($row[1]))]);
        }
        fclose($f);
        $pdo->commit();
    }
}

function agregarColumna(PDO $pdo, bool $sqlite, string $tabla, string $col, string $def): void {
    $cols = $sqlite
        ? array_column($pdo->query("PRAGMA table_info($tabla)")->fetchAll(), 'name')
        : array_column($pdo->query("SHOW COLUMNS FROM $tabla")->fetchAll(), 'Field');
    if (!in_array($col, $cols, true)) $pdo->exec("ALTER TABLE $tabla ADD COLUMN $col $def");
}

function ahora(): string { return date('Y-m-d H:i:s'); }
