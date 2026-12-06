// Kopiert die Capacitor-Bibliotheken (fertige Browser-Dateien) nach vendor/capacitor/.
// Die Web-App lädt sie nur, wenn sie in der installierten App läuft.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const nm = "node_modules/";
const dateien = {
  "capacitor.js": "@capacitor/core/dist/capacitor.js",
  "synapse.js": "@capacitor/synapse/dist/synapse.js",
  "app.js": "@capacitor/app/dist/plugin.js",
  "app-launcher.js": "@capacitor/app-launcher/dist/plugin.js",
  "filesystem.js": "@capacitor/filesystem/dist/plugin.js",
  "local-notifications.js": "@capacitor/local-notifications/dist/plugin.js",
  "share.js": "@capacitor/share/dist/plugin.js",
  "splash-screen.js": "@capacitor/splash-screen/dist/plugin.js",
  "biometric.js": "@capgo/capacitor-native-biometric/dist/plugin.js",
  "calendar.js": "@ebarooni/capacitor-calendar/dist/plugin.js"
};
mkdirSync("vendor/capacitor", { recursive: true });
for (const [ziel, quelle] of Object.entries(dateien)) 
  writeFileSync("vendor/capacitor/" + ziel, readFileSync(nm + quelle, "utf8").replace(/\/\/# sourceMappingURL=.*$/m, ""));
console.log("vendor/capacitor aktualisiert:", Object.keys(dateien).join(", "));
