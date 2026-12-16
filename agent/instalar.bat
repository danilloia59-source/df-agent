@echo off
setlocal
title DF Agent - Instalador
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar.ps1" %*
set "CODIGO=%ERRORLEVEL%"
if not "%CODIGO%"=="0" (
  echo.
  echo A instalacao nao foi concluida. Codigo de saida: %CODIGO%
  pause
)
exit /b %CODIGO%
