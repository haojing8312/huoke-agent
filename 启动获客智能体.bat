@echo off
chcp 65001 >nul
title Huoke Agent
cd /d "%~dp0"
node bin\launch.mjs
if errorlevel 1 pause
