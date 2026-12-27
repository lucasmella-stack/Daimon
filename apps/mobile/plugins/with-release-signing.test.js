// node --test plugins/ — la firma de la versión se inyecta en cada prebuild (with-release-signing.js).
const assert = require("node:assert/strict");
const test = require("node:test");

const { addReleaseSigning } = require("./with-release-signing");

// Lo que importa de la plantilla de `android/app/build.gradle` de Expo.
const TEMPLATE = `apply plugin: "com.android.application"

android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            signingConfig signingConfigs.debug
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}
`;

test("la versión firma con la clave de Daimon y la depuración sigue con la suya", () => {
  const out = addReleaseSigning(TEMPLATE);
  const release = out.slice(out.indexOf("buildTypes {"));
  assert.match(release, /debug \{\n\s+signingConfig signingConfigs\.debug/);
  assert.match(release, /release \{[^}]*signingConfig signingConfigs\.release/);
  assert.doesNotMatch(release.slice(release.indexOf("release {")), /signingConfigs\.debug/);
  assert.match(out, /signingConfigs \{\n\s+release \{\n\s+if \(daimonSigningFile\.exists\(\)\)/);
  assert.ok(out.indexOf("def daimonSigningFile") < out.indexOf("android {"));
});

test("correrlo dos veces no duplica nada", () => {
  const once = addReleaseSigning(TEMPLATE);
  assert.equal(addReleaseSigning(once), once);
});

test("si la plantilla cambia, el prebuild falla en vez de firmar con depuración", () => {
  assert.throws(() => addReleaseSigning(TEMPLATE.replace("signingConfigs {", "signing {")), /signingConfigs/);
  const sinDebug = TEMPLATE.replace(
    "// Caution! In production, you need to generate your own keystore file.\n            signingConfig signingConfigs.debug",
    "",
  );
  assert.throws(() => addReleaseSigning(sinDebug), /buildTypes\.release/);
});
