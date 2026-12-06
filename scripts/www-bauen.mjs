// Ordner www/ für die iOS-App: Die App lädt die Kundendatenbank direkt von der Webadresse
// (capacitor.config.json → server.url), damit jede Veröffentlichung sofort auch in der App gilt.
// In www/ liegt nur die Seite, die ohne Internetverbindung angezeigt wird.
import { cpSync, rmSync, mkdirSync } from "node:fs";
rmSync("www", { recursive: true, force: true });
mkdirSync("www/icons", { recursive: true });
cpSync("offline.html", "www/index.html");
cpSync("offline.html", "www/offline.html");
cpSync("icons/logo.png", "www/icons/logo.png");
console.log("www/ erstellt (Offline-Seite)");
