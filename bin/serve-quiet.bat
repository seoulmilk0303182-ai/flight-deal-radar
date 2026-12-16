@echo off
rem ---------------------------------------------------------------
rem  Flight Deal Radar - start the dashboard server only.
rem  No browser is opened. Collection is done by the server process,
rem  not by an open web page.
rem  Logs go to data\server.log
rem
rem  ASCII only on purpose: cmd.exe reads .bat files in the system
rem  codepage (CP949 here), so UTF-8 Korean comments get mis-decoded
rem  and the broken fragments are executed as commands.
rem ---------------------------------------------------------------
chcp 65001 >nul
cd /d "%~dp0.."
if not exist "data" mkdir "data"
node src/server.js >> "data\server.log" 2>&1
