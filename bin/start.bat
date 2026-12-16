@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo Flight Deal Radar - 대시보드를 시작합니다...
start "" http://localhost:5137
node src/server.js
pause
