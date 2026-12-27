#!/usr/bin/env bash
# Compila la app de Android de Daimon (APK firmado) con el SDK local. Spec 2026-11-24-movil-daimon, 5d.
#
#   apps/mobile/scripts/android-release.sh            # compila
#   apps/mobile/scripts/android-release.sh --install  # compila e instala por USB (adb)
#
# Qué hace, en orden, y por qué:
#   1. Revisa que estén el SDK (plataforma, NDK y build-tools que pide React Native), la clave de
#      firma (~/.config/daimon/android/signing.properties) y memoria libre: si falta algo, para antes.
#   2. Genera android/ desde cero con `expo prebuild --clean` (no se versiona: la verdad es app.json
#      más los plugins de plugins/).
#   3. Compila con Gradle sin demonio, con dos hilos y tope de memoria: Daimon sigue andando al lado.
#   4. Verifica cada APK (uno por arquitectura): que sea nuevo y que lo firme la clave de Daimon.
#      Un "BUILD SUCCESSFUL" no alcanza.
set -euo pipefail

HERE=$(cd "$(dirname "$0")/.." && pwd)
INSTALL=0
[[ "${1:-}" == "--install" ]] && INSTALL=1

export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
export ANDROID_SDK_ROOT=$ANDROID_HOME
SIGNING=${DAIMON_ANDROID_SIGNING:-$HOME/.config/daimon/android/signing.properties}
OUT_DIR=$HERE/build
# Lo que pide React Native, leído de su propio catálogo: si se actualiza, el chequeo sigue al día.
RN_DIR=$(cd "$HERE" && node -p 'require("path").dirname(require.resolve("react-native/package.json"))')
toml() { sed -nE "s/^$1 = \"([^\"]+)\"/\\1/p" "$RN_DIR/gradle/libs.versions.toml"; }
COMPILE_SDK=$(toml compileSdk)
BUILD_TOOLS=$(toml buildTools)
NDK=$(toml ndkVersion)

fail() { echo "android-release: $*" >&2; exit 1; }

# Desde la 36.1 el SDK nombra las plataformas con su versión menor (`android-37.0`).
[[ -d "$ANDROID_HOME/platforms/android-$COMPILE_SDK" || -d "$ANDROID_HOME/platforms/android-$COMPILE_SDK.0" ]] \
  || fail "falta la plataforma android-$COMPILE_SDK en $ANDROID_HOME"
[[ -d "$ANDROID_HOME/build-tools/$BUILD_TOOLS" ]] || fail "faltan las build-tools $BUILD_TOOLS"
[[ -d "$ANDROID_HOME/ndk/$NDK" ]] || fail "falta el NDK $NDK"
[[ -f "$SIGNING" ]] || fail "falta la clave de firma ($SIGNING); sin ella el APK no se puede actualizar encima del instalado"
java -version 2>&1 | grep -qE 'version "(17|21)' || fail "Gradle de Android necesita Java 17 o 21"

# Acuerdo de la máquina: lo pesado arranca con al menos 6 GB libres.
AVAILABLE_GB=$(awk '/MemAvailable/ {printf "%d", $2/1048576}' /proc/meminfo)
(( AVAILABLE_GB >= 6 )) || fail "hay $AVAILABLE_GB GB libres; Gradle necesita 6 (cerrá algo pesado y volvé a correrlo)"

STARTED=$(date +%s)
cd "$HERE"
mkdir -p "$OUT_DIR"
echo "==> xterm.js para la Terminal"
node scripts/gen-terminal-assets.mjs > /dev/null
echo "==> Generando android/ desde app.json"
# prebuild reescribe los scripts `android`/`ios` de package.json: se deja como estaba, pase lo que pase.
cp package.json "$OUT_DIR/package.json.antes"
trap 'cp "$OUT_DIR/package.json.antes" package.json' EXIT
CI=1 npx expo prebuild --platform android --clean --no-install > "$OUT_DIR/prebuild.log" 2>&1 \
  || { tail -30 "$OUT_DIR/prebuild.log" >&2; fail "falló expo prebuild (log: $OUT_DIR/prebuild.log)"; }
cp "$OUT_DIR/package.json.antes" package.json
printf 'sdk.dir=%s\n' "$ANDROID_HOME" > android/local.properties

echo "==> Compilando (Gradle, 2 hilos, tope de memoria)"
GRADLE=(./gradlew assembleRelease --no-daemon --max-workers=2
  "-Dorg.gradle.jvmargs=-Xmx3g -XX:MaxMetaspaceSize=1g -Dfile.encoding=UTF-8"
  -Pkotlin.compiler.execution.strategy=in-process
  # ARM de 64 bits (los teléfonos de hoy) y de 32 (los viejos): with-lean-android saca un APK por
  # arquitectura, así cada uno lleva sólo sus librerías. Con las cuatro en uno pesaba 139 MB.
  "-PreactNativeArchitectures=${DAIMON_ANDROID_ABIS:-armeabi-v7a,arm64-v8a}")
# En su propio scope con tope, como Daimon: si Gradle se pasa, cae él y no la máquina.
SCOPE=()
command -v systemd-run > /dev/null && SCOPE=(systemd-run --user --scope --quiet -p MemoryMax=8G --)
(cd android && "${SCOPE[@]}" nice -n 10 "${GRADLE[@]}")

shopt -s nullglob
APKS=(android/app/build/outputs/apk/release/app-*-release.apk)
(( ${#APKS[@]} > 0 )) || fail "Gradle terminó pero no hay APKs en android/app/build/outputs/apk/release"

# La firma: el certificado de cada APK tiene que ser el de la clave de Daimon.
APKSIGNER=$ANDROID_HOME/build-tools/$BUILD_TOOLS/apksigner
EXPECTED=$(keytool -list -v -keystore "$(sed -n 's/^storeFile=//p' "$SIGNING")" \
  -storepass "$(sed -n 's/^storePassword=//p' "$SIGNING")" -alias "$(sed -n 's/^keyAlias=//p' "$SIGNING")" 2>/dev/null \
  | sed -nE 's/.*SHA256: *([0-9A-F:]+).*/\1/p' | tr -d ':' | tr 'A-F' 'a-f')
[[ -n "$EXPECTED" ]] || fail "no pude leer el certificado de la clave de Daimon"

VERSION=$(node -p 'require("./app.json").expo.version')
FINALS=()
for APK in "${APKS[@]}"; do
  (( $(stat -c %Y "$APK") >= STARTED )) || fail "$APK es de antes de esta compilación"
  ACTUAL=$("$APKSIGNER" verify --print-certs "$APK" | sed -nE 's/.*certificate SHA-256 digest: ([0-9a-f]+).*/\1/p' | head -1)
  [[ "$EXPECTED" == "$ACTUAL" ]] || fail "$APK no está firmado con la clave de Daimon"
  ABI=$(basename "$APK" | sed -E 's/^app-(.*)-release\.apk$/\1/')
  FINAL=$OUT_DIR/daimon-$VERSION-$ABI.apk
  cp "$APK" "$FINAL"
  FINALS+=("$FINAL")
  echo "==> Listo: $FINAL ($(du -h "$FINAL" | cut -f1)), firmado con la clave de Daimon"
done

if (( INSTALL )); then
  adb get-state > /dev/null 2>&1 || fail "no hay teléfono conectado por USB con la depuración activada"
  # El APK de la arquitectura del teléfono: la primera que anuncie y tengamos.
  for PHONE_ABI in $(adb shell getprop ro.product.cpu.abilist | tr ',' ' '); do
    for FINAL in "${FINALS[@]}"; do
      [[ "$FINAL" == *"-$PHONE_ABI.apk" ]] && { adb install -r "$FINAL"; exit 0; }
    done
  done
  fail "no hay APK para la arquitectura de este teléfono"
fi
