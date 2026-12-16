@echo off
setlocal
title DF Agent - Desinstalador
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0desinstalar.ps1" %*
set "CODIGO=%ERRORLEVEL%"
if not "%CODIGO%"=="0" (
  echo.
  echo A desinstalacao nao foi concluida. Codigo de saida: %CODIGO%
  pause
)
exit /b %CODIGO%
