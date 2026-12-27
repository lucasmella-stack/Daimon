// La app de Android liviana y para teléfonos viejos (20/12). Sólo toca Android: iOS no cambia.
//
// Como la firma (with-release-signing.js), esto vive en un plugin porque `android/` lo regenera
// `expo prebuild` en cada compilación. Hace dos cosas:
//
// 1. El lector de QR sale de Play Services en vez de venir adentro. expo-camera trae el modelo de
//    ML Kit empaquetado (libbarhopper_v3.so, 4,7 MB); la versión "fina" usa la misma API y baja el
//    modelo una sola vez por Play Services. El aviso en el manifiesto pide esa bajada al instalar,
//    así el QR ya anda cuando se abre la app por primera vez.
// 2. Un APK por arquitectura: arm64 para los teléfonos de hoy y armeabi-v7a para los viejos de
//    32 bits, donde el APK de sólo arm64 ni se instalaba. Cada uno lleva sólo sus librerías.
//
// R8 (minificado y recorte de recursos) se prende en app.json con expo-build-properties.

const { withAndroidManifest, withAppBuildGradle } = require("expo/config-plugins");

const MARK = "// daimon: app liviana";

const ABIS = ["armeabi-v7a", "arm64-v8a"];

const BUNDLED_SCANNER = { group: "com.google.mlkit", module: "barcode-scanning" };
const THIN_SCANNER = "com.google.android.gms:play-services-mlkit-barcode-scanning:18.3.1";

const SPLITS = `
    ${MARK}: un APK por arquitectura
    splits {
        abi {
            enable true
            reset()
            // Las mismas arquitecturas que compila React Native: un APK sin sus librerías no arranca.
            include(*(findProperty("reactNativeArchitectures") ?: "${ABIS.join(",")}").split(","))
            universalApk false
        }
    }
`;

const SCANNER = `
${MARK}: el lector de QR de Play Services en vez del empaquetado (misma API)
configurations.all {
    exclude group: "${BUNDLED_SCANNER.group}", module: "${BUNDLED_SCANNER.module}"
}
dependencies {
    implementation "${THIN_SCANNER}"
}
`;

/** Suma los APK por arquitectura y el lector fino a `android/app/build.gradle`. Idempotente. */
function addLeanBuild(gradle) {
  if (gradle.includes(MARK)) return gradle;
  const anchor = /^android \{\n/m;
  if (!anchor.test(gradle)) {
    throw new Error("with-lean-android: la plantilla de build.gradle cambió, no encontré `android {`.");
  }
  return gradle.replace(anchor, (line) => line + SPLITS) + SCANNER;
}

/** Pide a Play Services el modelo del lector al instalar la app. Idempotente. */
function addScannerModelRequest(manifest) {
  const app = manifest.manifest.application?.[0];
  if (!app) throw new Error("with-lean-android: el manifiesto no tiene <application>.");
  // expo-camera ya declara este aviso con "barcode_ui" (su lector de pantalla completa): se pide
  // también "barcode", el que usa la cámara de la app, y se pisa el suyo al unir los manifiestos.
  manifest.manifest.$["xmlns:tools"] ??= "http://schemas.android.com/tools";
  const meta = (app["meta-data"] ??= []);
  const name = "com.google.mlkit.vision.DEPENDENCIES";
  if (!meta.some((m) => m.$["android:name"] === name)) {
    meta.push({
      $: { "android:name": name, "android:value": "barcode,barcode_ui", "tools:replace": "android:value" },
    });
  }
  return manifest;
}

function withLeanAndroid(config) {
  config = withAppBuildGradle(config, (c) => {
    c.modResults.contents = addLeanBuild(c.modResults.contents);
    return c;
  });
  return withAndroidManifest(config, (c) => {
    c.modResults = addScannerModelRequest(c.modResults);
    return c;
  });
}

module.exports = withLeanAndroid;
module.exports.addLeanBuild = addLeanBuild;
module.exports.addScannerModelRequest = addScannerModelRequest;
module.exports.ABIS = ABIS;
