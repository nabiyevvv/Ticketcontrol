# Iticketcontrol — Android APK

Bu layihə sizin serverə qoşulan Android qabığıdır (WebView). Server ayrıca işləməlidir (node server.js).

## 1. Server ünvanını yazın
`app/build.gradle` faylında bu sətri öz ünvanınızla əvəz edin:
    buildConfigField "String", "SERVER_URL", '"https://SIZIN-SERVER.com"'
(Telefon və server eyni Wi‑Fi-dadırsa: '"http://192.168.1.10:3000"')

## 2. APK-nı yığın (iki yol)
A) GitHub: layihəni yeni repoya yükləyin → Actions → "Build APK" → bitəndə "Iticketcontrol-apk" artifact-ını endirin.
B) Android Studio: qovluğu açın → Build > Build APK(s) → app/build/outputs/apk/debug/app-debug.apk

## 3. Telefona qurun
app-debug.apk faylını telefona atın, "naməlum mənbələrdən quraşdırmaya" icazə verin.

## Qeyd
WebView-da Web Push (tətbiq bağlı olanda gələn bildiriş) işləmir. Tətbiq açıq olanda canlı bildirişlər (SSE) işləyir.
Bağlı olanda da bildiriş lazımdırsa: serveri HTTPS domenə qoyun və pwabuilder.com ilə APK yaradın (TWA).
