// La firma de la versión de Android (tanda 5d).
//
// La carpeta `android/` no se versiona: la genera `expo prebuild` cada vez (Continuous Native
// Generation). Por eso la firma no se escribe a mano en `android/app/build.gradle`, donde la
// próxima generación la borraría, sino acá: este plugin la vuelve a poner en cada prebuild.
//
// La clave vive fuera del repo, en `~/.config/daimon/android/signing.properties` (o donde diga
// `DAIMON_ANDROID_SIGNING`), con `storeFile`, `storePassword`, `keyAlias` y `keyPassword`. Sin ese
// archivo la versión NO se firma con la clave de depuración: falla al empaquetar. Una app firmada
// con otra clave no se puede actualizar encima de la instalada, y eso se tiene que ver al compilar,
// no en el teléfono.

const { withAppBuildGradle } = require("expo/config-plugins");

const MARK = "// daimon: firma de la versión";

const LOADER = `${MARK}
def daimonSigningFile = file(System.getenv("DAIMON_ANDROID_SIGNING") ?: "\${System.getProperty('user.home')}/.config/daimon/android/signing.properties")
def daimonSigning = new Properties()
if (daimonSigningFile.exists()) {
    daimonSigningFile.withInputStream { daimonSigning.load(it) }
}
`;

const RELEASE_CONFIG = `
        release {
            if (daimonSigningFile.exists()) {
                storeFile file(daimonSigning.getProperty("storeFile"))
                storePassword daimonSigning.getProperty("storePassword")
                keyAlias daimonSigning.getProperty("keyAlias")
                keyPassword daimonSigning.getProperty("keyPassword")
            }
        }`;

/** Cambia una sola vez `anchor` por `replacement`; si la plantilla cambió y no está, falla el prebuild. */
function replaceOnce(source, anchor, replacement, what) {
  const at = source.indexOf(anchor);
  if (at === -1) {
    throw new Error(`with-release-signing: la plantilla de build.gradle cambió, no encontré ${what}.`);
  }
  return source.slice(0, at) + replacement + source.slice(at + anchor.length);
}

function addReleaseSigning(gradle) {
  if (gradle.includes(MARK)) return gradle;
  let out = replaceOnce(gradle, "android {", `${LOADER}\nandroid {`, "el bloque android");
  out = replaceOnce(out, "signingConfigs {", `signingConfigs {${RELEASE_CONFIG}`, "signingConfigs");
  // La plantilla de Expo firma la versión con la clave de depuración: se cambia sólo en `release`.
  const release = out.indexOf("release {", out.indexOf("buildTypes {"));
  if (release === -1) throw new Error("with-release-signing: no encontré buildTypes.release.");
  const debugSigning = "signingConfig signingConfigs.debug";
  const at = out.indexOf(debugSigning, release);
  if (at === -1) throw new Error("with-release-signing: buildTypes.release no firma con debug como esperaba.");
  return out.slice(0, at) + "signingConfig signingConfigs.release" + out.slice(at + debugSigning.length);
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy") {
      throw new Error("with-release-signing: se esperaba android/app/build.gradle en Groovy.");
    }
    mod.modResults.contents = addReleaseSigning(mod.modResults.contents);
    return mod;
  });
};

module.exports.addReleaseSigning = addReleaseSigning;
