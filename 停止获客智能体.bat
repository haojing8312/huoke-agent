@echo off
chcp 65001 >nul
title Huoke Agent - stop
cd /d "%~dp0"
node bin\stop.mjs
timeout /t 2 >nul
