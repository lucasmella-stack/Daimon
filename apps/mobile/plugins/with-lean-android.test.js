// node --test plugins/ — la app liviana se inyecta en cada prebuild (with-lean-android.js).
const assert = require("node:assert/strict");
const test = require("node:test");

const { addLeanBuild, addScannerModelRequest } = require("./with-lean-android");

const TEMPLATE = `apply plugin: "com.android.application"

android {
    ndkVersion rootProject.ext.ndkVersion
    buildTypes {
        release {
            minifyEnabled enableMinifyInReleaseBuilds
        }
    }
}

dependencies {
    implementation("com.facebook.react:react-android")
}
`;

test("un APK por arquitectura, con la de 32 bits para los teléfonos viejos", () => {
  const out = addLeanBuild(TEMPLATE);
  assert.match(out, /android \{\n[\s\S]*splits \{\n\s*abi \{\n\s*enable true/);
  assert.match(out, /include\(\*\(findProperty\("reactNativeArchitectures"\) \?: "armeabi-v7a,arm64-v8a"\)/);
  assert.match(out, /universalApk false/);
});

test("el lector empaquetado sale y entra el de Play Services", () => {
  const out = addLeanBuild(TEMPLATE);
  assert.match(out, /exclude group: "com\.google\.mlkit", module: "barcode-scanning"/);
  assert.match(out, /implementation "com\.google\.android\.gms:play-services-mlkit-barcode-scanning:/);
});

test("dos prebuilds seguidos no duplican nada", () => {
  const once = addLeanBuild(TEMPLATE);
  assert.equal(addLeanBuild(once), once);
});

test("si la plantilla cambió, el prebuild falla en vez de compilar la app pesada", () => {
  assert.throws(() => addLeanBuild("apply plugin: 'x'\n"), /plantilla de build\.gradle cambió/);
});

test("el manifiesto pide el modelo del lector al instalar, una sola vez", () => {
  const manifest = { manifest: { $: {}, application: [{ $: {}, "meta-data": [] }] } };
  addScannerModelRequest(manifest);
  addScannerModelRequest(manifest);
  const meta = manifest.manifest.application[0]["meta-data"];
  // Pisa el "barcode_ui" de expo-camera sin perderlo: si no, la unión de manifiestos falla.
  assert.deepEqual(meta, [
    {
      $: {
        "android:name": "com.google.mlkit.vision.DEPENDENCIES",
        "android:value": "barcode,barcode_ui",
        "tools:replace": "android:value",
      },
    },
  ]);
  assert.equal(manifest.manifest.$["xmlns:tools"], "http://schemas.android.com/tools");
});
