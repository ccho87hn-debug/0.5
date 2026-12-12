#!/usr/bin/env bash
# APK 빌드: aapt + javac + dx + zipalign + apksigner (Ubuntu 패키지)
# 사용법: ANDROID_JAR=/path/to/android-34.jar ./build.sh
set -euo pipefail
cd "$(dirname "$0")"
: "${ANDROID_JAR:?ANDROID_JAR 경로를 지정하세요 (API 34 android.jar)}"
KS="${KEYSTORE:-release.keystore}"
rm -rf build gen && mkdir -p build/classes gen

aapt package -f -M AndroidManifest.xml -S res -I "$ANDROID_JAR" -J gen -F build/unsigned.apk
javac -nowarn -Xlint:-options -source 8 -target 8 -encoding UTF-8 \
  -bootclasspath "$ANDROID_JAR" -d build/classes $(find src gen -name '*.java')
dalvik-exchange --dex --min-sdk-version=21 --output=build/classes.dex build/classes
(cd build && aapt add unsigned.apk classes.dex >/dev/null)
zipalign -f -p 4 build/unsigned.apk build/aligned.apk

if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -storepass android -keypass android -alias app \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Phone Monitor" >/dev/null 2>&1
fi
apksigner sign --ks "$KS" --ks-pass pass:android --ks-key-alias app \
  --min-sdk-version 21 --out build/phone-monitor.apk build/aligned.apk
apksigner verify --print-certs build/phone-monitor.apk | head -1
ls -l build/phone-monitor.apk
