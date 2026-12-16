@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo 데모용 과거 히스토리를 생성합니다...
node src/collect.js --seed-demo=220
pause
