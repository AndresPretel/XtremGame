@echo off
chcp 65001 >nul
title Atrapa el morral - Servidor local
cd /d "%~dp0"

set "PHP=php"
where php >nul 2>nul
if errorlevel 1 (
  if exist "C:\xampp\php\php.exe" (
    set "PHP=C:\xampp\php\php.exe"
  ) else (
    echo.
    echo  No se encontro PHP en este equipo.
    echo  Instala XAMPP desde https://www.apachefriends.org/es/ y vuelve a abrir este archivo.
    echo.
    pause
    exit /b
  )
)

echo.
echo  ===============================================
echo   Atrapa el morral - Xtrem  (servidor local)
echo  ===============================================
echo   Landing:  http://localhost:8000
echo   Admin:    http://localhost:8000/admin/
echo.
echo   Deja esta ventana abierta mientras pruebas.
echo   Para apagar el servidor cierra la ventana o presiona Ctrl+C.
echo.
start "" "http://localhost:8000"
"%PHP%" -S localhost:8000
pause
