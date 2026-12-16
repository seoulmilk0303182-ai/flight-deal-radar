@echo off
chcp 65001 >nul
cd /d "%~dp0.."
if "%~1"=="" (
  echo 오래된 노선부터 날짜 격자를 채웁니다 ^(약 1~2분^)...
  node src/collect.js
) else (
  echo %~1 목적지를 수집합니다 ^(약 15초^)...
  node src/collect.js --dest=%~1
)
pause
