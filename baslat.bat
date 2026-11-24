@echo off
rem Maçka Kütüphane - kütüphane bilgisayarında çift tıklayarak başlatın.
chcp 65001 >nul
cd /d "%~dp0"
title Maçka Kütüphane

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js bulunamadı. https://nodejs.org adresinden LTS sürümünü kurup tekrar deneyin.
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo Node.js sürümü eski. En az 22.13 gerekli; https://nodejs.org adresinden LTS sürümünü kurun.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Gerekli paketler yükleniyor, bu bir kez yapılır...
  call npm install --omit=dev --no-fund --no-audit
  if errorlevel 1 (
    echo Paketler yüklenemedi. İnternet bağlantısını kontrol edin.
    pause
    exit /b 1
  )
)

if not exist .env copy .env.example .env >nul

call npm start
pause
