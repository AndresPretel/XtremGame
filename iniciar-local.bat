@echo off
chcp 65001 >nul
title Mi morral. - Servidor local
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  No se encontro Node.js. Instala la version LTS desde https://nodejs.org y vuelve a abrir este archivo.
  echo.
  pause
  exit /b
)
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 22 (
  echo.
  echo  Tu version de Node es muy antigua. Instala la version LTS desde https://nodejs.org
  echo.
  pause
  exit /b
)
rem Si falta algo de lo instalado (o una instalacion quedo a medias), se instala de nuevo
if not exist "node_modules\express\package.json" (
  echo  Instalando dependencias...
  if exist node_modules rmdir /s /q node_modules
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo  La instalacion fallo. Revisa tu conexion a internet y vuelve a abrir este archivo.
    pause
    exit /b
  )
)
if not exist .env copy .env.example .env >nul
start "" "http://localhost:3000"
node server.js
pause
