// Erzeugt Anleitung_Kundendatenbank.pdf aus index.html (Playwright + Python mit pypdf).
// Aufruf im Ordner hilfe:  node render.js
// Zwei Durchgänge: erst Platzhalter, dann die echten Seitenzahlen aus den Sprungzielen des PDFs.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
(async () => {
  const D = __dirname, ziel = path.join(D, 'Anleitung_Kundendatenbank.pdf'), tmp = path.join(D, '_durchgang1.pdf');
  const b = await chromium.launch(); const pg = await b.newPage();
  await pg.goto('file://' + path.join(D, 'index.html')); await pg.evaluate(() => document.fonts.ready);
  const version = await pg.evaluate(() => (document.body.textContent.match(/App-Version (\d+\.\d+\.\d+)/) || [])[1] || '');
  const opts = p => ({ path: p, format: 'A4', printBackground: true, preferCSSPageSize: true, outline: true, tagged: true,
    displayHeaderFooter: true, headerTemplate: '<div></div>',
    footerTemplate: `<div style="width:100%;font-family:Inter,sans-serif;font-size:7.5pt;color:#5d6676;padding:0 17mm;display:flex;justify-content:space-between"><span>Kundendatenbank Schulungen · Anleitung · Version ${version}</span><span>Seite <span class="pageNumber"></span> von <span class="totalPages"></span></span></div>` });
  await pg.evaluate(() => document.querySelectorAll('[data-ziel]').forEach(e => e.textContent = '00'));
  await pg.pdf(opts(tmp));
  const seiten = JSON.parse(execFileSync('python3', ['-I', path.join(D, 'seiten.py'), tmp]).toString());
  const fehlt = await pg.evaluate(s => { const f = new Set();
    document.querySelectorAll('[data-ziel]').forEach(e => { const n = s[e.dataset.ziel]; if(!n) f.add(e.dataset.ziel); e.textContent = n ? String(n) : '?'; });
    return [...f]; }, seiten);
  if (fehlt.length) console.log('ohne Seite:', fehlt.join(', '));
  await pg.pdf(opts(ziel)); fs.unlinkSync(tmp); await b.close();
  execFileSync('python3', ['-I', path.join(D, 'seiten.py'), ziel, '--metadaten', version]);
  console.log('fertig:', ziel);
})();
