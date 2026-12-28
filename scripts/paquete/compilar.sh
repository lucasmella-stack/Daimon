#!/usr/bin/env bash
# Dentro del contenedor de armar-deb.sh: compila cada parte y arma el .deb en /trabajo.
set -euo pipefail
export CARGO_BUILD_JOBS="$NUCLEOS" CARGO_TARGET_DIR=/cache/target CARGO_HOME=/cache/cargo UV_CACHE_DIR=/cache/uv \
  UV_PYTHON_INSTALL_DIR=/cache/python UV_LINK_MODE=copy
# El oído: whisper.cpp fijado a un commit.
WHISPER_COMMIT=233fe1fc9b48a09e361d3594520838ca266537fe
PIPER="piper-tts==1.4.2"
PYTHON=3.12

SRC=/trabajo/fuente
RAIZ=/trabajo/raiz
APP="$RAIZ/usr/lib/daimon"
paso() { echo "==> [$(date +%H:%M:%S)] $*"; }

rm -rf "$SRC" "$RAIZ"
cp -r /fuente "$SRC"
mkdir -p "$APP/bin" "$APP/oido" "$APP/programa" "$RAIZ/DEBIAN"
cd "$SRC"
VERSION="$(python3 -c 'import json; print(json.load(open("apps/desktop/src-tauri/tauri.conf.json"))["version"])')"

paso "la ventana"
pnpm install --frozen-lockfile --store-dir /cache/pnpm --filter '@daimon/desktop...' --filter '@daimon/shell...' > /trabajo/pnpm.log \
  || { tail -n 30 /trabajo/pnpm.log; exit 1; }
# Los puertos de la app instalada (deb/daimon): si están ocupados, la ventana recibe otros al abrir.
export VITE_DAIMON_PROFILE=workbench VITE_HOST_URL=http://127.0.0.1:18180 VITE_DAIMON_PYTHON_URL=http://127.0.0.1:18082 \
  VITE_LOCAL_TTS_URL=http://127.0.0.1:17869 VITE_WHISPER_URL=http://127.0.0.1:18001 VITE_LLM_BASE_URL=http://127.0.0.1:18000/v1
# Identidad propia: ni la ventana ni lo que guarda se mezclan con un Daimon corrido desde el clon.
(cd apps/desktop && pnpm tauri build --no-bundle --config '{"identifier":"soy.daimon.app"}')
install -m 755 "$CARGO_TARGET_DIR/release/daimon-desktop" "$APP/bin/"

paso "el host de Rust"
(cd services/host-rs && cargo build --release --locked --bin host-rs)
install -m 755 "$CARGO_TARGET_DIR/release/host-rs" "$APP/bin/"
strip "$APP/bin/daimon-desktop" "$APP/bin/host-rs"

paso "el oído"
if [ ! -d /cache/whisper/.git ]; then git init -q /cache/whisper; fi
git -C /cache/whisper fetch -q --depth 1 https://github.com/ggml-org/whisper.cpp "$WHISPER_COMMIT"
git -C /cache/whisper checkout -q --force FETCH_HEAD
# Una variante por generación de procesador: elige la mejor al arrancar y también anda en uno viejo.
cmake -S /cache/whisper -B /cache/whisper-build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON \
  -DGGML_CPU_ALL_VARIANTS=ON -DWHISPER_BUILD_TESTS=OFF -DCMAKE_INSTALL_RPATH='$ORIGIN' -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON > /dev/null
cmake --build /cache/whisper-build -j "$NUCLEOS" > /trabajo/whisper.log || { tail -n 30 /trabajo/whisper.log; exit 1; }
install -m 755 /cache/whisper-build/bin/whisper-server "$APP/oido/"
find /cache/whisper-build \( -name 'lib*.so' -o -name 'lib*.so.*' \) -exec cp -Pn {} "$APP/oido/" \;
find "$APP/oido" -type f -exec strip {} +

paso "Python"
uv python install -q "$PYTHON"
cp -r "$(dirname "$(dirname "$(readlink -f "$(uv python find --managed-python "$PYTHON")")")")" "$APP/python"
rm -f "$APP"/python/lib/python*/EXTERNALLY-MANAGED
(cd services/host && uv export -q --frozen --extra workbench --no-dev --no-emit-project --no-hashes -o /trabajo/requisitos.txt)
echo "$PIPER" >> /trabajo/requisitos.txt
uv pip install -q --python "$APP/python/bin/python3" -r /trabajo/requisitos.txt
# Lo que un programa instalado no usa: pruebas, ventanas de Tk, instaladores y cabeceras.
rm -rf "$APP"/python/{include,share} "$APP"/python/lib/{pkgconfig,itcl*,tcl*,tk*,thread*,libtcl*,libtk*} \
  "$APP"/python/lib/python*/{test,idlelib,tkinter,turtledemo,ensurepip,lib2to3} "$APP"/python/lib/python*/site-packages/{pip,pip-*}
find "$APP/python" -depth -type d -name tests -path '*site-packages*' -exec rm -rf {} +
find "$APP/python" -name '*.a' -delete

paso "el programa"
for parte in scripts corpora package.json LICENSE voice-packs services/bot-computer services/host/daimon_host \
  services/host/pyproject.toml services/host/monkeygrab.pin services/host/monkeygrab-lite.pin services/host-rs/spores; do
  mkdir -p "$APP/programa/$(dirname "$parte")"
  cp -r "$SRC/$parte" "$APP/programa/$parte"
done
mv "$APP/programa/voice-packs" "$APP/voice-packs"
rm -rf "$APP/programa/scripts/paquete"
find "$APP/programa/scripts" -name '*.ps1' -delete
# Compilado de antemano: el primer arranque no espera a Python, y /usr/lib no se puede escribir después.
"$APP/python/bin/python3" -m compileall -q -j "$NUCLEOS" --invalidation-mode unchecked-hash \
  "$APP/python/lib" "$APP/programa/services/host/daimon_host" || true
# Con el Python ya recortado: que arranque el host y que cada voz hable. Si el recorte se llevó algo, se corta acá.
(cd "$APP/programa/services/host" && PYTHONDONTWRITEBYTECODE=1 DAIMON_DATA_DIR=/trabajo/datos DAIMON_CONFIG_DIR=/trabajo/config \
  "$APP/python/bin/python3" - "$APP/voice-packs" <<'PY'
import sys
from pathlib import Path

import daimon_host.server  # noqa: F401
import playwright.async_api  # noqa: F401
from piper import PiperVoice

models = sorted(Path(sys.argv[1]).glob("*/*.onnx"))
assert models, "el paquete no trae ninguna voz"
for model in models:
    spoken = sum(len(chunk.audio_int16_bytes) for chunk in PiperVoice.load(model).synthesize("Hola, soy Daimon."))
    assert spoken > 10_000, f"{model.parent.name} no habla"
print("voces que hablan:", len(models))
PY
)
echo "$VERSION $COMMIT" > "$APP/VERSION"

paso "el paquete"
install -Dm 755 scripts/paquete/deb/daimon "$RAIZ/usr/bin/daimon"
install -Dm 644 scripts/paquete/deb/soy.daimon.app.desktop "$RAIZ/usr/share/applications/soy.daimon.app.desktop"
install -Dm 644 LICENSE "$RAIZ/usr/share/doc/daimon/copyright"
for lado in 32x32 128x128; do
  install -Dm 644 "apps/desktop/src-tauri/icons/$lado.png" "$RAIZ/usr/share/icons/hicolor/$lado/apps/soy.daimon.app.png"
done
install -Dm 644 "apps/desktop/src-tauri/icons/128x128@2x.png" "$RAIZ/usr/share/icons/hicolor/256x256/apps/soy.daimon.app.png"
install -m 755 scripts/paquete/deb/prerm scripts/paquete/deb/postinst "$RAIZ/DEBIAN/"
install -Dm 644 scripts/paquete/deb/apparmor "$APP/encierro/apparmor"
cat > "$RAIZ/DEBIAN/control" <<CONTROL
Package: daimon
Version: ${VERSION/-/\~}
Architecture: amd64
Maintainer: Lucas Mella <143255029+lucasmella-stack@users.noreply.github.com>
Installed-Size: $(du -sk "$RAIZ/usr" | cut -f1)
Homepage: https://daimon.soy
Section: utils
Priority: optional
Depends: libwebkit2gtk-4.1-0, libgtk-3-0t64 | libgtk-3-0, libayatana-appindicator3-1, libssl3t64 | libssl3, libstdc++6, libgomp1, python3, curl, git, procps, iproute2, util-linux, tar, xz-utils, bubblewrap, python3-gi, python3-gi-cairo, python3-cairo, gir1.2-gtk-3.0, gir1.2-pango-1.0, gir1.2-gstreamer-1.0, gir1.2-atspi-2.0, gstreamer1.0-plugins-base, gstreamer1.0-plugins-good, libnss3, libgbm1, libasound2t64 | libasound2, libatspi2.0-0t64 | libatspi2.0-0, libxcomposite1, libxdamage1, libxkbcommon0
Recommends: pkexec, gstreamer1.0-plugins-bad, gstreamer1.0-libav, gstreamer1.0-pipewire | gstreamer1.0-pulseaudio, xdg-desktop-portal, zenity
Description: Daimon, tu asistente en tu computadora
 Charla, voz, agentes y memoria. Piensa con la nube o con un modelo que se baja
 desde la propia app y corre en la computadora.
CONTROL
find "$RAIZ" -type d -exec chmod 755 {} +
chmod -R u+w,go-w,a+rX "$RAIZ/usr"
dpkg-deb --root-owner-group -Zzstd -z19 --build "$RAIZ" "/trabajo/daimon_${VERSION/-/\~}_amd64.deb" > /dev/null
paso "listo"
du -sh "$APP"/* | sort -h
