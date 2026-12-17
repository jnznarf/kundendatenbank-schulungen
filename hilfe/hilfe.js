// Hilfe in der App: Suchleiste mit Trefferliste über der Anleitung.
// Läuft in einem Fenster der App (iframe) oder allein im Browser. Für das PDF ohne Bedeutung.
(function(){
  "use strict";
  const imFenster = window.parent !== window;
  const norm = s => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");
  const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const text = el => (el ? el.textContent : "").replace(/→ Seite /g, "→ ").replace(/\s+/g, " ").trim();

  // Zwei Dokumente: Nutzerhandbuch (Bedienung, handbuch.html) und Anleitung (Verwaltung, index.html)
  const istHandbuch = document.body.dataset.doc === "handbuch";
  const pdf = document.body.dataset.pdf || "Anleitung_Kundendatenbank.pdf";
  const anderes = istHandbuch ? "index.html" : "handbuch.html";
  const ver = new URLSearchParams(location.search).get("v");
  const andereUrl = (q, hash) => anderes + "?" + new URLSearchParams(Object.assign(ver ? {v: ver} : {}, q ? {q} : {})).toString() + (hash || "");

  // Verweise (Stichwortverzeichnis, FAQ): statt Seitenzahlen kurze Namen der Abschnitte
  const kurz = {};
  document.querySelectorAll(".toc a[href^='#']").forEach(a => { kurz[a.getAttribute("href").slice(1)] = text(a.querySelector(".l")).replace(/^\d+\s+/, ""); });
  document.querySelectorAll(istHandbuch ? "[data-ziel]" : ".idx .pg[data-ziel]").forEach(el => {
    if(el.closest(".toc")) return;
    const id = el.dataset.ziel, ziel = document.getElementById(id);
    el.textContent = /^faq\d+$/.test(id) ? "F" + id.slice(3)
      : kurz[id] || (ziel ? text(ziel.matches("section") ? ziel.querySelector("h2,h3") : ziel).replace(/^Schlagwörter:.*$/, "").slice(0, 40) : "→");
  });

  // Suchbare Abschnitte mit Überschrift und Bereich
  const haupt = [...document.querySelectorAll("h2[id]")].filter(h => !h.closest(".step, .suche, .short"));
  const bereichVon = el => { let r = ""; haupt.forEach(h => { if(h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) r = text(h); }); return r; };
  const bloecke = [];
  const add = (el, titel, bereich) => { const t = text(el); if(t) bloecke.push({el, titel, bereich, voll: norm(t), roh: t, nt: norm(titel)}); };
  document.querySelectorAll(".short").forEach(el => add(el, "Kurzfassung", "Überblick"));
  document.querySelectorAll(".step").forEach(el => add(el, text(el.querySelector("h2")), bereichVon(el)));
  document.querySelectorAll(".faq").forEach(el => add(el, text(el.querySelector("h3")), "Häufige Fragen"));
  document.querySelectorAll("table").forEach(tab => {
    const kat = tab.previousElementSibling && tab.previousElementSibling.matches(".errgroup") ? text(tab.previousElementSibling) : "";
    const ber = (tab.closest(".betrieb") ? "Laufender Betrieb" : bereichVon(tab)) + (kat ? " · " + kat : "");
    tab.querySelectorAll("tr").forEach(tr => { if(tr.querySelector("th")) return; add(tr, text(tr.querySelector("td")), ber); });
  });
  document.querySelectorAll("body > .box").forEach(el => add(el, text(el.querySelector("b")).replace(/:$/, ""), bereichVon(el)));
  // Nutzerhandbuch: je Zwischenüberschrift (h3) bzw. Kapitelanfang ein Treffer mit dem Text bis zur nächsten Überschrift
  if(istHandbuch){
    const ohneNr = h => text(h).slice(text(h.querySelector(".num")).length).trim();
    const kapitel = el => { const sec = el.closest("section"); let h = sec && sec.querySelector("h2"); 
      if(!h){ let p = sec && sec.previousElementSibling; while(p && !(h = p.querySelector("h2"))) p = p.previousElementSibling; }
      return h ? ohneNr(h) : ""; };
    document.querySelectorAll("section h2, section h3").forEach(h => {
      if(h.closest(".faq, .suche")) return;
      const teile = [h]; let n = h.nextElementSibling;
      while(n && !n.matches("h2, h3, .faq, .faqgrp") && !n.querySelector("h2, h3")){ if(!n.matches("table")) teile.push(n); n = n.nextElementSibling; }
      const t = teile.map(text).join(" ");
      const titel = ohneNr(h);
      if(t) bloecke.push({el: h, titel, bereich: h.matches("h2") ? "Nutzerhandbuch" : kapitel(h), voll: norm(t), roh: teile.slice(1).map(text).join(" ") || t, nt: norm(titel)});
    });
    // Tabellenzeilen tragen im Handbuch das Kapitel als Bereich
    bloecke.forEach(b => { if(b.el.matches("tr")) b.bereich = kapitel(b.el); });
  }

  // Leiste
  const bar = document.createElement("div");
  bar.className = "hl-bar";
  bar.innerHTML = `<div class="in">
      ${imFenster ? `<button class="hl-btn" type="button" id="hlZu" aria-label="Hilfe schließen">✕ <span class="lang">Schließen</span></button>`
                  : `<a class="hl-btn" href="../">← <span class="lang">Zur App</span></a>`}
      <input type="search" id="hlSuche" placeholder="${istHandbuch ? "Handbuch durchsuchen, z. B. Rechnung, Hotel, Code" : "Anleitung durchsuchen, z. B. Code, Backup, Papierkorb"}" autocomplete="off" enterkeyhint="search" aria-label="Hilfe durchsuchen">
      <a class="hl-btn" href="${pdf}" target="_blank" rel="noopener" title="${istHandbuch ? "Nutzerhandbuch" : "Anleitung"} als PDF öffnen oder sichern">PDF</a>
    </div>
    <div class="hl-doc" role="tablist" aria-label="Dokument">
      <a role="tab" ${istHandbuch ? 'aria-selected="true"' : `href="${andereUrl()}"`}>Nutzerhandbuch <small>Bedienung</small></a>
      <a role="tab" ${istHandbuch ? `href="${andereUrl()}"` : 'aria-selected="true"'}>Anleitung <small>Verwaltung &amp; Änderungen</small></a>
    </div>
    <div class="hl-erg" id="hlErg" hidden role="listbox"></div>`;
  document.body.prepend(bar);
  const feld = bar.querySelector("#hlSuche"), erg = bar.querySelector("#hlErg");
  const zu = () => { try { window.parent.postMessage({hilfe: "schliessen"}, location.origin); } catch(e){} };
  if(imFenster) bar.querySelector("#hlZu").onclick = zu;
  document.addEventListener("keydown", e => { if(e.key === "Escape"){ if(!erg.hidden){ erg.hidden = true; } else if(imFenster) zu(); } });

  const markieren = (roh, woerter) => {
    let s = esc(roh); const n = norm(roh);
    // Treffer über die normalisierte Fassung finden (gleiche Länge außer bei ß), dann im Original markieren
    if(n.length !== roh.length) return s;
    const stellen = [];
    woerter.forEach(w => { let i = 0; while((i = n.indexOf(w, i)) >= 0){ stellen.push([i, i + w.length]); i += w.length; } });
    if(!stellen.length) return s;
    stellen.sort((a, b) => a[0] - b[0]);
    let out = "", pos = 0;
    stellen.forEach(([a, b]) => { if(a < pos) return; out += esc(roh.slice(pos, a)) + "<mark>" + esc(roh.slice(a, b)) + "</mark>"; pos = b; });
    return out + esc(roh.slice(pos));
  };
  const ausschnitt = (b, woerter) => {
    const i = Math.max(0, b.voll.indexOf(woerter[0]));
    const start = Math.max(0, i - 50), ende = Math.min(b.roh.length, i + 110);
    return (start ? "… " : "") + markieren(b.roh.slice(start, ende), woerter) + (ende < b.roh.length ? " …" : "");
  };
  let treffer = [];
  function suchen(){
    const q = norm(feld.value).trim();
    if(q.length < 2){ erg.hidden = true; treffer = []; return; }
    const woerter = q.split(/\s+/).filter(Boolean);
    treffer = bloecke.filter(b => woerter.every(w => b.voll.includes(w)))
      .map(b => ({b, p: woerter.reduce((s, w) => s + (b.nt.includes(w) ? 10 : 0), 0) + (b.el.matches(".faq") ? 2 : 0) + (b.el.matches(".step") ? 3 : 0)}))
      .sort((x, y) => y.p - x.p).map(x => x.b);
    erg.innerHTML = treffer.length
      ? `<div class="kopf">${treffer.length} Treffer${treffer.length > 40 ? " · die ersten 40" : ""} · Enter öffnet den ersten</div>` +
        treffer.slice(0, 40).map((b, i) => `<button type="button" data-i="${i}" role="option">
          <small class="wo">${esc(b.bereich || (istHandbuch ? "Nutzerhandbuch" : "Anleitung"))}</small><b class="t">${markieren(b.titel, woerter)}</b><small>${ausschnitt(b, woerter)}</small></button>`).join("")
      : `<div class="hl-leer">Keine Treffer für „${esc(feld.value.trim())}“. Anderes Wort versuchen, z. B. einen Begriff aus dem Stichwortverzeichnis.</div>`;
    erg.innerHTML += `<a class="hl-anders" href="${esc(andereUrl(feld.value.trim()))}">„${esc(feld.value.trim())}“ in ${istHandbuch ? "der Anleitung (Verwaltung)" : "dem Nutzerhandbuch"} suchen →</a>`;
    erg.hidden = false; erg.scrollTop = 0;
  }
  function zeigen(el){
    erg.hidden = true; feld.blur();
    el.scrollIntoView({block: "start"});
    el.classList.remove("blink"); void el.offsetWidth; el.classList.add("blink");
  }
  feld.addEventListener("input", suchen);
  feld.addEventListener("focus", () => { if(feld.value.trim().length >= 2) suchen(); });
  feld.addEventListener("keydown", e => { if(e.key === "Enter"){ e.preventDefault(); if(treffer[0]) zeigen(treffer[0].el); } });
  erg.addEventListener("click", e => { const btn = e.target.closest("button[data-i]"); if(btn) zeigen(treffer[+btn.dataset.i].el); });
  document.addEventListener("click", e => { if(!bar.contains(e.target)) erg.hidden = true; });

  // Sprungziel aus der App (#abschnitt) und Suchbegriff (?q=…)
  const q = new URLSearchParams(location.search).get("q");
  if(q){ feld.value = q; suchen(); }
  if(location.hash){ const z = document.getElementById(location.hash.slice(1)); if(z) setTimeout(() => { zeigen(z); const blk = z.closest(".step, .faq"); if(blk){ z.classList.remove("blink"); blk.classList.add("blink"); } }, 60); }
})();
