@echo off
rem ---------------------------------------------------------------
rem  Allow phones/laptops on the same router to open the dashboard.
rem  Adds one inbound firewall rule: TCP 5137, local subnet only.
rem  Needs admin rights, so it re-launches itself elevated.
rem
rem  To undo:
rem    netsh advfirewall firewall delete rule name="Flight Deal Radar 5137"
rem
rem  ASCII only on purpose - cmd.exe reads .bat in the system
rem  codepage, so non-ASCII comments break parsing.
rem ---------------------------------------------------------------
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Requesting administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

chcp 65001 >nul
echo.
echo Adding firewall rule: TCP 5137 from local subnet
netsh advfirewall firewall delete rule name="Flight Deal Radar 5137" >nul 2>&1
netsh advfirewall firewall add rule name="Flight Deal Radar 5137" dir=in action=allow protocol=TCP localport=5137 remoteip=localsubnet profile=any
echo.
echo Current rule:
netsh advfirewall firewall show rule name="Flight Deal Radar 5137"
echo.
echo This PC's addresses:
ipconfig | findstr /i "IPv4"
echo.
echo Open http://THAT-ADDRESS:5137 on your phone.
echo The phone's own IP must start with the same three numbers.
echo.
pause
