"use strict";
// Bayrak Auftragsmappe – Seite (PWA). Plan: entwurf\PLAN.md Abschnitt 6.
// Sicherheit: nur textContent/createElement, nie innerHTML mit Daten. Keine Fremd-Skripte.
// Mock-Modus (nur localhost + ?mock=1): lädt mock.js statt den Server zu fragen.
(function () {
  // Schutz gegen Clickjacking: in einem fremden Rahmen (iframe) nichts anzeigen und nichts tun
  if (window.top !== window.self) {
    document.documentElement.classList.add("im-rahmen");
    try { document.body.textContent = ""; } catch (e) { /* egal */ }
    return;
  }
  var API = "https://tieypqqmdpzpxzxottik.supabase.co/functions/v1/mappe";
  var SEITE = location.origin + location.pathname.replace(/index\.html$/, "");
  var MOCK = (location.hostname === "localhost" || location.hostname === "127.0.0.1") && /[?&]mock=1(&|$)/.test(location.search);

  var K_SITZUNG = "mappe_sitzung";
  var K_ANMELDENAME = "mappe_anmeldename";
  var K_ANSICHT = "mappe_ansicht";
  var K_REITER = "mappe_reiter";
  var K_EINLADUNG = "mappe_einladung";      // sessionStorage
  var K_EINR_GEZEIGT = "mappe_einr_gezeigt"; // sessionStorage

  var $ = function (id) { return document.getElementById(id); };
  function el(tag, klasse, text) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function lsLesen(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function lsSetzen(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) { /* egal */ } }
  function ssLesen(k) { try { return sessionStorage.getItem(k) || ""; } catch (e) { return ""; } }
  function ssSetzen(k, v) { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch (e) { /* egal */ } }

  // ---------------- Zustand ----------------
  var z = {
    sitzung: lsLesen(K_SITZUNG),
    ich: null,              // Antwort von "ich"
    liste: [],
    heute: heuteLokal(),
    namen: {},              // konto_id -> Name
    darfAnlegen: false,
    // Ansicht: liste | tafel | kalender (nur Monat + Agenda). Unbekanntes (auch alte "woche") -> kalender
    ansicht: ["liste", "tafel", "kalender"].indexOf(lsLesen(K_ANSICHT)) >= 0 ? lsLesen(K_ANSICHT) : "kalender",
    reiter: lsLesen(K_REITER) || "alle",
    markiert: null,         // im Kalender angetippter Tag (Standard: heute)
    monat: 0,               // Monatsversatz im Kalender
    blatt: null,            // offenes Einplan-Blatt {tag, wahl}
    formularTag: null,      // Tag aus dem Blatt für "Ich mache es selbst"
    seite: "laden",
    auftrag: null,          // offener Auftrag (Antwort "auftrag")
    formularId: null,       // null = neu, sonst id
    einladung: "",          // Token aus #e=
    oeffneId: null,         // aus #a=17 oder Mitteilung
    pushStatus: "unbekannt",
    beschaeftigt: false,
    zuletztGeladen: 0,
    leisteWeg: false,       // Push-Leiste bis zum nächsten Start weggeklickt
    leute: []
  };

  // ---------------- Datum ----------------
  function heuteLokal() {
    var d = new Date();
    return d.getFullYear() + "-" + zwei(d.getMonth() + 1) + "-" + zwei(d.getDate());
  }
  function zwei(n) { return (n < 10 ? "0" : "") + n; }
  function alsDatum(iso) { // "2026-12-04" -> Date (12 Uhr UTC, damit keine Zeitzonen-Sprünge)
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)) : null;
  }
  function alsIso(d) { return d.toISOString().slice(0, 10); }
  function plusTage(iso, n) { var d = alsDatum(iso); d.setUTCDate(d.getUTCDate() + n); return alsIso(d); }
  var WT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  function tagText(iso) { var d = alsDatum(iso); return d ? WT[d.getUTCDay()] + " " + zwei(d.getUTCDate()) + "." + zwei(d.getUTCMonth() + 1) + "." : ""; }
  function kurzText(iso) { var d = alsDatum(iso); return d ? zwei(d.getUTCDate()) + "." + zwei(d.getUTCMonth() + 1) + "." : ""; }
  function zeitraumText(v, b) { return !v ? "" : (!b || b === v ? tagText(v) : tagText(v) + " – " + tagText(b)); }
  function zeitpunktText(ts) { // Zeitstempel -> "Mo 30.11. 08:12"
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "";
    var iso = d.getFullYear() + "-" + zwei(d.getMonth() + 1) + "-" + zwei(d.getDate());
    return tagText(iso) + " " + zwei(d.getHours()) + ":" + zwei(d.getMinutes());
  }
  function zeitpunktTag(ts) { var d = new Date(ts); return isNaN(d.getTime()) ? "" : d.getFullYear() + "-" + zwei(d.getMonth() + 1) + "-" + zwei(d.getDate()); }
  // Kalendertag eines Zeitstempels in deutscher Zeit (für "erledigt am")
  var BERLIN = null;
  function berlinTag(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "";
    try {
      if (!BERLIN) BERLIN = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });
      var t = {};
      BERLIN.formatToParts(d).forEach(function (p) { t[p.type] = p.value; });   // unabhängig vom Ausgabeformat
      return t.year + "-" + t.month + "-" + t.day;
    } catch (e) { return zeitpunktTag(ts); }
  }
  // Breite des Fensters in "em" der Grundschrift (große Schrift = weniger Platz)
  function platzInEm() {
    var px = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return window.innerWidth / px;
  }
  // gleiche Grenzen wie der Server: heute − 366 … heute + 731
  function datumGrenzen(input) {
    input.min = plusTage(z.heute, -366);
    input.max = plusTage(z.heute, 731);
  }
  function montag(iso) { var d = alsDatum(iso); var wt = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wt); return alsIso(d); }
  function kalenderwoche(iso) {
    var d = alsDatum(iso);
    var wt = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - wt + 3);
    var jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4, 12));
    return 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  }

  // ---------------- Hilfen ----------------
  function kuerzel(name) {
    var t = String(name || "?").trim().split(/\s+/);
    if (t.length > 1) return (t[0].charAt(0) + t[t.length - 1].charAt(0)).toUpperCase();
    return t[0].slice(0, 2).toUpperCase();
  }
  function avatar(name) { var a = el("span", "avatar", kuerzel(name)); a.title = name || ""; return a; }
  function nameVon(id) { return (id && z.namen[id]) || (id ? "Unbekannt" : ""); }
  function ichBinChef() { return !!(z.ich && z.ich.konto && z.ich.konto.rolle === "chef"); }
  function meineId() { return z.ich && z.ich.konto ? z.ich.konto.id : null; }

  var toastUhr = null;
  function toast(text) {
    var t = $("toast");
    t.textContent = text;
    t.classList.remove("versteckt");
    clearTimeout(toastUhr);
    toastUhr = setTimeout(function () { t.classList.add("versteckt"); }, 3800);
  }
  function meldung(id, text) {
    var m = $(id);
    m.textContent = text || "";
    m.classList.toggle("versteckt", !text);
  }

  // ---------------- Server ----------------
  // Antwort: {ok, status, daten}. Netzfehler -> Error mit .netz
  function api(aktion, daten) {
    var k = Object.assign({ aktion: aktion }, daten || {});
    if (z.sitzung && k.sitzung === undefined) k.sitzung = z.sitzung;
    if (MOCK) return window.MappeMock.api(k);
    return fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(k),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer"
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        return { ok: r.ok, status: r.status, daten: j || {} };
      });
    }, function () {
      var e = new Error("Keine Internetverbindung. Bitte Empfang prüfen und nochmal versuchen.");
      e.netz = true;
      throw e;
    });
  }

  // wie api(), aber: Netzleiste setzen, abgelaufene Sitzung -> zur Anmeldung
  function rufe(aktion, daten) {
    return api(aktion, daten).then(function (a) {
      netzLeiste(false);
      if (a.status === 401 && a.daten.art === "sitzung") {
        lokalAbmelden("Du wurdest abgemeldet. Bitte neu anmelden.");
        var e = new Error("abgemeldet");
        e.abgemeldet = true;
        throw e;
      }
      return a;
    }, function (e) {
      if (e && e.netz) netzLeiste(true);
      throw e;
    });
  }

  function netzLeiste(an) { $("leiste-netz").classList.toggle("versteckt", !an); }

  // ---------------- Seiten ----------------
  var SEITEN = ["laden", "fehler", "anmelden", "einladung", "safari", "einrichtung", "mappe", "auftrag", "formular", "ich", "leute", "archiv"];
  // Unterseiten bekommen einen echten Verlaufseintrag -> Zurück-Taste/Wischgeste geht eine Seite zurück
  // (Leute/Archiv -> Mein Bereich, Bearbeiten -> Auftrag, Auftrag -> Mappe).
  function zeige(name, verlauf) {
    SEITEN.forEach(function (s) { $("s-" + s).classList.toggle("versteckt", s !== name); });
    z.seite = name;
    if (verlauf) {
      try { history.pushState(Object.assign({ mappe: name }, verlauf), ""); } catch (e) { /* egal */ }
    }
    $("plus").classList.toggle("versteckt", !(name === "mappe" && z.darfAnlegen));
    kopfSetzen();
    pushLeiste();
    window.scrollTo(0, 0);
  }

  function zurueck() {
    if (history.state && history.state.mappe) { history.back(); return; }
    zeigeMappe();
  }
  function zeigeMappe() {
    z.auftrag = null;
    zeige("mappe");
    mappeZeichnen();
  }
  window.addEventListener("resize", function () { if (z.seite === "mappe" && z.ansicht === "kalender") chipsEinpassen(); });
  window.addEventListener("popstate", function (ev) {
    if (!z.sitzung || !z.ich) return;
    var st = ev.state || {};
    if (blattOffen()) blattVerstecken();
    if (st.mappe === "auftrag" && st.id) auftragOeffnen(st.id, true);
    else if (st.mappe === "ich") ichZeigen(true);
    else if (st.mappe === "leute") leuteZeigen(true);
    else if (st.mappe === "archiv") archivZeigen(true);
    else if (st.mappe === "einrichtung") einrichtungZeigen(true);
    else zeigeMappe();
  });

  function kopfSetzen() {
    var s = z.seite;
    var sichtbar = ["mappe", "auftrag", "formular", "ich", "leute", "archiv"].indexOf(s) >= 0;
    $("kopf").classList.toggle("versteckt", !sichtbar);
    $("zurueck").classList.toggle("versteckt", s === "mappe");
    var ich = $("kopf-ich");
    ich.classList.toggle("versteckt", s !== "mappe" || !z.ich);
    if (z.ich) ich.textContent = kuerzel(z.ich.konto.name);
    var t = "Auftragsmappe", u = "";
    if (s === "mappe") {
      if (z.ansicht === "kalender") {
        var erster = alsDatum(monatErster(z.monat));
        t = (platzInEm() >= 22 ? MONATE[erster.getUTCMonth()] : MONATE[erster.getUTCMonth()].slice(0, 3)) + " " + erster.getUTCFullYear();
        u = "Monat · Tag antippen für Details";
      } else {
        u = kopfZahlen();
      }
    } else if (s === "auftrag" && z.auftrag) {
      t = z.auftrag.ort; u = z.auftrag.titel;
    } else if (s === "formular") {
      t = z.formularId ? "Auftrag bearbeiten" : "Neuer Auftrag";
      u = "";
    } else if (s === "ich") {
      t = "Mein Bereich"; u = z.ich ? z.ich.konto.name : "";
    } else if (s === "leute") {
      t = "Leute"; u = "nur du als Chef siehst das";
    } else if (s === "archiv") {
      t = "Archiv"; u = "nur Chef";
    }
    $("kopf-titel").textContent = t;
    $("kopf-unter").textContent = u;
  }

  function kopfZahlen() {
    var offen = 0, faellig = 0;
    var sonntag = plusTage(montag(z.heute), 6);
    z.liste.forEach(function (a) {
      if (a.status === "erledigt") return;
      offen++;
      if (a.frist && a.frist <= sonntag) faellig++;
    });
    return offen + " offen · " + faellig + " diese Woche fällig";
  }

  // ---------------- Farben + Sortierung ----------------
  function farbe(a) {
    if (a.status === "erledigt") return "gruen";
    if (a.frist && a.frist <= plusTage(z.heute, 2)) return "rot";
    if (a.status === "dran") return "gelb";
    return "blau";
  }
  var RANG = { rot: 0, gelb: 1, blau: 2, gruen: 3 };
  function vergleich(a, b) {
    var fa = farbe(a), fb = farbe(b);
    if (fa !== fb) return RANG[fa] - RANG[fb];
    if (fa === "gruen") return String(b.erledigt_am || "").localeCompare(String(a.erledigt_am || ""));
    var xa = a.frist || "9999", xb = b.frist || "9999";
    if (xa !== xb) return xa < xb ? -1 : 1;
    if (fa === "gelb") { var pa = a.plan_von || "", pb = b.plan_von || ""; if (pa !== pb) return pa < pb ? -1 : 1; }
    return b.id - a.id;
  }
  function erledigtKuerzlich(a) { // in "Alle" und auf der Tafel nur die letzten 14 Tage
    return a.status === "erledigt" && zeitpunktTag(a.erledigt_am) >= plusTage(z.heute, -14);
  }

  function fristPille(a, gross) {
    if (!a.frist) return null;
    var f = farbe(a);
    var text;
    if (a.status !== "erledigt" && a.frist < z.heute) text = "Frist überfällig (" + tagText(a.frist) + ")";
    else if (a.status !== "erledigt" && a.frist === z.heute) text = "Frist heute";
    else text = "Frist " + (gross ? tagText(a.frist) : kurzText(a.frist));
    // Frist neutral grau, nur rot wenn knapp/überfällig – nie in der Gelb-Optik von „ist dran“
    return el("span", "pill " + (f === "rot" ? "p-rot" : "p-grau"), text);
  }

  // ---------------- Karten ----------------
  function karte(a) {
    var f = farbe(a);
    var k = el("button", "karte " + f);
    k.type = "button";
    var tt = el("span", "titel", a.ort + " · " + a.titel);
    if (hatNeues(a)) {
      var pkt = el("span", "neu-punkt");
      pkt.title = "Neuigkeiten seit dem letzten Ansehen";
      pkt.setAttribute("aria-label", "Neuigkeiten");
      tt.appendChild(pkt);
    }
    k.appendChild(tt);
    var m = el("div", "meta");
    if (a.status === "erledigt") {
      m.appendChild(el("span", "pill p-gruen", "erledigt " + kurzText(zeitpunktTag(a.erledigt_am))));
      if (a.erledigt_von) { m.appendChild(avatar(nameVon(a.erledigt_von))); m.appendChild(document.createTextNode(nameVon(a.erledigt_von))); }
    } else if (a.status === "dran") {
      if (f === "rot") m.appendChild(fristPille(a));
      else m.appendChild(el("span", "pill p-gelb", termineKurz(a)));
      m.appendChild(avatar(nameVon(a.dran_konto)));
      var dabeiN = (a.beteiligte || []).length;
      m.appendChild(el("span", "umbruch", nameVon(a.dran_konto) + " ist dran" + (dabeiN ? " (+" + dabeiN + ")" : "") + (f === "rot" ? " · " + termineKurz(a) : "")));
    } else {
      if (f === "rot") { m.appendChild(fristPille(a)); m.appendChild(el("span", "pill p-blau", "frei")); }
      else m.appendChild(el("span", "pill p-blau", "frei"));
      if (zuText(a)) m.appendChild(el("span", "pill p-zu", zuText(a)));
      var teile = [];
      if (f !== "rot") teile.push(a.frist ? "Frist " + kurzText(a.frist) : "ohne Frist");
      if (a.kommentare) teile.push(a.kommentare + (a.kommentare === 1 ? " Kommentar" : " Kommentare"));
      if (teile.length) m.appendChild(document.createTextNode(teile.join(" · ")));
    }
    if (a.status !== "frei" && a.kommentare) m.appendChild(document.createTextNode(" · " + a.kommentare + (a.kommentare === 1 ? " Kommentar" : " Kommentare")));
    k.appendChild(m);
    k.addEventListener("click", function () { auftragOeffnen(a.id); });
    return k;
  }

  // ---------------- Mappe zeichnen ----------------
  function mappeZeichnen() {
    document.querySelectorAll(".um").forEach(function (b) { b.classList.toggle("an", b.dataset.ansicht === z.ansicht); });
    document.querySelectorAll(".tab[data-reiter]").forEach(function (b) { b.classList.toggle("an", b.dataset.reiter === z.reiter); });
    $("v-liste").classList.toggle("versteckt", z.ansicht !== "liste");
    $("v-tafel").classList.toggle("versteckt", z.ansicht !== "tafel");
    $("v-kalender").classList.toggle("versteckt", z.ansicht !== "kalender");
    if (z.ansicht === "liste") listeZeichnen();
    else if (z.ansicht === "tafel") tafelZeichnen();
    else kalenderZeichnen();
    $("plus").classList.toggle("versteckt", !(z.seite === "mappe" && z.darfAnlegen));
    kopfSetzen();
  }

  function listeZeichnen() {
    var ich = meineId();
    var l = z.liste.filter(function (a) {
      if (z.reiter === "meine") return (a.status === "dran" && (a.dran_konto === ich || (a.beteiligte || []).indexOf(ich) >= 0)) ||
        (a.status === "frei" && a.zugewiesen_an === ich);
      if (z.reiter === "frei") return a.status === "frei";
      if (z.reiter === "arbeit") return a.status === "dran";
      if (z.reiter === "erledigt") return a.status === "erledigt";
      return a.status !== "erledigt" || erledigtKuerzlich(a);
    }).sort(vergleich);
    var box = $("liste");
    box.textContent = "";
    if (!l.length) {
      box.appendChild(el("div", "leer", z.reiter === "meine" ? "Du hast gerade nichts übernommen." :
        z.reiter === "frei" ? "Kein freier Auftrag." : z.reiter === "arbeit" ? "Gerade ist nichts in Arbeit." : z.reiter === "erledigt" ? "Noch nichts erledigt." : "Noch keine Aufträge."));
      return;
    }
    l.forEach(function (a) { box.appendChild(karte(a)); });
  }

  // ---------------- Kalender (Monat als Kacheln) ----------------
  var MONATE = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  function monatErster(versatz) { // ISO-Datum des 1. im Monat (heute + versatz Monate)
    var d = alsDatum(z.heute);
    return alsIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + versatz, 1, 12)));
  }
  function kurzOrt(ort) { // "Werk 2" -> "W2", "Gebäude 33" -> "G33", "Lager" -> "Lager"
    var t = String(ort || "").trim();
    var zahl = (t.match(/\d+/) || [""])[0];
    if (zahl && t.split(/\s+/).length > 1) return t.charAt(0).toUpperCase() + zahl;
    return t.length > 6 ? t.slice(0, 5) + "…" : t;
  }
  // eingeplant (gelb): im geplanten Zeitraum; erledigt (grün): NUR am Erledigt-Tag (deutsche Zeit)
  function amTag(tag) {
    return z.liste.filter(function (a) {
      if (a.status === "erledigt") return berlinTag(a.erledigt_am) === tag;
      if (a.status === "dran") return termineVon(a).some(function (t) { return t.von <= tag && t.bis >= tag; });   // nur an Termin-Tagen
      return false;
    }).sort(function (x, y) { return x.status === y.status ? x.id - y.id : (x.status === "dran" ? -1 : 1); });
  }
  function fristAm(tag) {
    return z.liste.filter(function (a) { return a.status !== "erledigt" && a.frist === tag; });
  }
  // Zuweisung ohne Termin: Text "→ Alp" bzw. "Dir zugewiesen"
  function zuText(a) {
    if (a.status !== "frei" || !a.zugewiesen_an) return "";
    return a.zugewiesen_an === meineId() ? "Dir zugewiesen" : "→ " + nameVon(a.zugewiesen_an);
  }
  function fremdZugewiesen(a) { return a.status === "frei" && !!a.zugewiesen_an && a.zugewiesen_an !== meineId(); }

  function freieAuftraege() {
    return z.liste.filter(function (a) { return a.status === "frei"; }).sort(vergleich);
  }
  function werMacht(a) { return nameVon(a.status === "erledigt" ? (a.erledigt_von || a.dran_konto) : a.dran_konto); }
  // Monats-Chip: nur Ort-Kürzel + Personenkürzel ("W2·MK"); wird es zu eng, nur "MK". Voller Text als title/aria-label.
  function chipKurz(a) {
    var c = el("button", "chip chip-kal " + (a.status === "erledigt" ? "c-gruen" : "c-gelb"));
    c.type = "button";
    c.appendChild(el("span", "chip-ort", kurzOrt(a.ort) + "·"));
    var dabei = (a.beteiligte || []).map(nameVon);
    c.appendChild(el("span", "chip-wer", kuerzel(werMacht(a)) + (dabei.length ? "+" + dabei.length : "")));
    var voll = a.ort + " · " + a.titel + " · " + werMacht(a) + (dabei.length ? " mit " + dabei.join(", ") : "") +
      (a.status === "erledigt" ? " (erledigt)" : " (eingeplant)");
    c.title = voll;
    c.setAttribute("aria-label", voll);
    c.addEventListener("click", function (e) { e.stopPropagation(); auftragOeffnen(a.id); });
    return c;
  }
  function chipsEinpassen() {
    document.querySelectorAll("#kalender .chip-kal").forEach(function (c) {
      c.classList.remove("eng");
      if (c.scrollWidth > c.clientWidth + 1) c.classList.add("eng");
    });
  }

  function kalenderZeichnen() {
    var erster = monatErster(z.monat);
    var monat = erster.slice(0, 7);
    var letzter = plusTage(monatErster(z.monat + 1), -1);
    var ende = plusTage(montag(letzter), 6);
    var box = $("kalender");
    box.textContent = "";
    box.appendChild(el("span", "kal-kopf kw-kopf", "KW"));
    ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].forEach(function (w) { box.appendChild(el("span", "kal-kopf", w)); });
    for (var tag = montag(erster); tag <= ende; tag = plusTage(tag, 1)) {
      var d = alsDatum(tag);
      var wt = (d.getUTCDay() + 6) % 7;
      if (wt === 0) box.appendChild(el("span", "kal-kw", kalenderwoche(tag)));
      box.appendChild(kalenderTag(tag, d, wt, monat));
    }
    $("kal-heute").classList.toggle("an", z.monat === 0);
    chipsEinpassen();

    var frei = freieAuftraege();
    var u = $("nicht-eingeplant");
    u.textContent = "";
    u.appendChild(el("span", "titel", "Noch nicht eingeplant: " + frei.length));
    if (!frei.length) u.appendChild(el("span", "leise klein", "Alles ist eingeplant."));
    frei.forEach(function (a) {
      var zz = eintrag(a, a.ort + " · " + a.titel + (a.frist ? " (Frist " + kurzText(a.frist) + ")" : ""), false);
      if (zuText(a)) { zz.appendChild(document.createTextNode(" ")); zz.appendChild(el("span", "zu-hinweis", zuText(a))); }
      u.appendChild(zz);
    });
    agendaZeichnen(erster, letzter);
  }

  // Monats-Agenda in voller Schrift: je Tag mit Einträgen oder Frist ein Block
  function agendaZeichnen(erster, letzter) {
    var box = $("agenda");
    box.textContent = "";
    var markiert = z.markiert || z.heute;
    var anzahl = 0;
    for (var tag = erster; tag <= letzter; tag = plusTage(tag, 1)) {
      var l = amTag(tag), fristen = fristAm(tag);
      if (!l.length && !fristen.length) continue;
      anzahl++;
      var blk = el("div", "agenda-tag" + (tag === markiert ? " markiert" : "") + (tag === z.heute ? " heute" : ""));
      blk.dataset.tag = tag;
      var kopf = el("div", "agenda-kopf");
      kopf.appendChild(el("b", null, tagText(tag)));
      var plus = el("button", "agenda-plus", "+ einplanen");
      plus.type = "button";
      plus.setAttribute("aria-label", "Am " + tagText(tag) + " einplanen");
      (function (t) { plus.addEventListener("click", function () { blattOeffnen(t); }); })(tag);
      kopf.appendChild(plus);
      blk.appendChild(kopf);
      fristen.forEach(function (a) {
        blk.appendChild(agendaEintrag(a, "rot", "Frist · " + a.ort + " · " + a.titel,
          a.status === "dran" ? werMacht(a) + " ist dran" : (zuText(a) ? "noch frei · " + zuText(a) : "noch frei")));
      });
      l.forEach(function (a) {
        var mit = (a.beteiligte || []).map(nameVon);
        var wer = werMacht(a) + (mit.length ? " + " + mit.join(", ") : "") + (a.weitere_personen ? " + " + a.weitere_personen : "");
        var t = termineVon(a), hinweis = "";
        if (a.status === "dran" && t.length > 1) {
          for (var i = 0; i < t.length; i++) if (t[i].von <= tag && t[i].bis >= tag) { hinweis = "Termin " + (i + 1) + " von " + t.length; break; }
        }
        blk.appendChild(agendaEintrag(a, a.status === "erledigt" ? "gruen" : "gelb",
          a.ort + " · " + a.titel + (a.status === "erledigt" ? " ✓" : ""), [wer, hinweis].filter(Boolean).join(" · ")));
        var mk = mitmachenKnopf(a, true);
        if (mk) blk.appendChild(mk);
      });
      box.appendChild(blk);
    }
    if (!anzahl) box.appendChild(el("p", "agenda-leer", "In diesem Monat ist noch nichts eingeplant. Tag oben antippen zum Einplanen."));
  }
  // "Ich bin auch dabei" / "Doch nicht dabei" – für Aufträge, die jemand anderes übernommen hat
  function mitmachenKnopf(a, klein) {
    var ich = meineId();
    if (a.status !== "dran" || !ich || a.dran_konto === ich || a.archiviert_am) return null;
    var dabei = (a.beteiligte || []).some(function (b) { return (b && b.id ? b.id : b) === ich; });
    var b = el("button", klein ? "mitmachen-klein" : "knopf leise", dabei ? "Doch nicht dabei" : "Ich bin auch dabei");
    b.type = "button";
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      b.disabled = true;
      rufe("mitmachen", { id: a.id, dabei: !dabei }).then(function (r) {
        toast(r.ok ? (dabei ? "Du bist nicht mehr dabei." : "Du bist dabei – " + nameVon(a.dran_konto) + " weiß Bescheid.") : (r.daten.fehler || "Hat nicht geklappt."));
        return listeLaden(true);
      }).then(function () {
        if (blattOffen() && z.blatt) blattOeffnen(z.blatt.tag, true);
        auftragNeuLaden();
      }).catch(function (e2) { if (!e2.abgemeldet) toast(e2.message); }).then(function () { b.disabled = false; });
    });
    return b;
  }

  function agendaEintrag(a, farbeKlasse, text, unter) {
    var b = el("button", "agenda-eintrag " + farbeKlasse);
    b.type = "button";
    b.appendChild(el("span", null, text));
    if (unter) b.appendChild(el("span", "klein", unter));
    b.addEventListener("click", function () { auftragOeffnen(a.id); });
    return b;
  }

  // ---------------- Tafel: Frei / In Arbeit / Erledigt ----------------
  function tafelZeichnen() {
    var spalten = { frei: $("tafel-frei"), dran: $("tafel-dran"), fertig: $("tafel-fertig") };
    Object.keys(spalten).forEach(function (k) { spalten[k].textContent = ""; });
    z.liste.slice().sort(vergleich).forEach(function (a) {
      if (a.status === "frei") spalten.frei.appendChild(miniKarte(a));
      else if (a.status === "dran") spalten.dran.appendChild(miniKarte(a));
      else if (erledigtKuerzlich(a)) spalten.fertig.appendChild(miniKarte(a));
    });
    Object.keys(spalten).forEach(function (k) {
      if (!spalten[k].childNodes.length) spalten[k].appendChild(el("div", "leise klein", "–"));
    });
  }
  function miniKarte(a) {
    var k = el("button", "mini " + farbe(a));
    k.type = "button";
    k.appendChild(document.createTextNode(a.ort + " · " + a.titel));
    if (hatNeues(a)) {
      var pkt = el("span", "neu-punkt");
      pkt.setAttribute("aria-label", "Neuigkeiten");
      k.appendChild(pkt);
    }
    var zeile = "";
    if (a.status === "frei") zeile = [zuText(a), a.frist ? "Frist " + kurzText(a.frist) : ""].filter(Boolean).join(" · ");
    else if (a.status === "dran") {
      var t = termineVon(a), n = (a.beteiligte || []).length;
      zeile = kuerzel(nameVon(a.dran_konto)) + (n ? "+" + n : "") + " · " +
        (t.length > 1 ? t.length + " Termine" : t.length ? WT[alsDatum(t[0].von).getUTCDay()] + " " + kurzText(t[0].von) : "");
      k.title = nameVon(a.dran_konto) + (n ? " mit " + a.beteiligte.map(nameVon).join(", ") : "") +
        (t.length ? " · " + t.map(function (x) { return zeitraumText(x.von, x.bis); }).join(", ") : "");
    } else zeile = nameVon(a.erledigt_von) + " ✓";
    if (zeile) { k.appendChild(el("br")); k.appendChild(el("b", null, zeile)); }
    k.addEventListener("click", function () { auftragOeffnen(a.id); });
    return k;
  }

  function kalenderTag(tag, d, wt, monat) {
    var aus = tag.slice(0, 7) !== monat;
    var k = el("div", "kal-tag" + (aus ? " aus" : "") + (wt >= 5 ? " we" : "") + (tag === z.heute ? " heute" : "") +
      (tag === (z.markiert || z.heute) ? " gewaehlt" : ""));
    k.setAttribute("role", "button");
    k.tabIndex = 0;
    k.dataset.tag = tag;
    var kopf = el("span", "kal-d", String(d.getUTCDate()));
    var fristen = fristAm(tag);
    if (fristen.length) {
      var p = el("span", "fristpunkt");
      p.title = "Frist: " + fristen.map(function (a) { return a.ort + " · " + a.titel; }).join(", ");
      kopf.appendChild(p);
    }
    k.appendChild(kopf);
    var l = amTag(tag);
    l.slice(0, 2).forEach(function (a) { k.appendChild(chipKurz(a)); });
    if (l.length > 2) k.appendChild(el("span", "chip-mehr", "+" + (l.length - 2)));
    k.setAttribute("aria-label", tagText(tag) + (l.length ? ", " + l.length + " Einträge – zur Liste darunter" : ", nichts eingeplant – einplanen") + (fristen.length ? ", Frist" : ""));
    var oeffnen = function () {
      if (aus) z.monat += tag < monat ? -1 : 1;   // grauer Nachbartag: erst in den Monat wechseln
      z.markiert = tag;
      mappeZeichnen();
      var zeile = document.querySelector('.agenda-tag[data-tag="' + tag + '"]');
      if (zeile) zeile.scrollIntoView({ behavior: "smooth", block: "start" });   // Tag mit Einträgen: Agenda zeigen
      else blattOeffnen(tag);                                                     // leerer Tag: gleich einplanen
    };
    k.addEventListener("click", oeffnen);
    k.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); oeffnen(); } });
    return k;
  }

  function eintrag(a, text, istFrist) {
    var b = el("button", "eintrag" + (istFrist ? " frist" : ""), text);
    b.type = "button";
    b.addEventListener("click", function () { auftragOeffnen(a.id); });
    return b;
  }

  // ---------------- Bausteine: Termine und Beteiligte ----------------
  // Termine-Liste: je Zeile Von/Bis/×, "+ weiteren Termin" (Mustafa 02.12.: kein "Wöchentlich wiederholen").
  // idVorsatz "blatt": erste Zeile bekommt die ids blatt-von/blatt-bis. beiAenderung(): z. B. Rückfrage zurücksetzen.
  function terminEditor(box, start, idVorsatz, beiAenderung) {
    box.textContent = "";
    box.appendChild(el("b", "klein", "Termine"));
    var liste = el("div", "stapel-eng");
    var hinweis = el("p", "leise klein versteckt", "Mindestens ein Termin bleibt. Wer den Auftrag nicht mehr machen will: „Abgeben“.");
    box.appendChild(liste);
    box.appendChild(hinweis);
    var zeilen = [];
    function geaendert() { if (beiAenderung) beiAenderung(); }
    function zeileNeu(t) {
      var zeile = el("div", "termin-zeile");
      var f1 = el("div", "feld"), f2 = el("div", "feld");
      var l1 = el("label", null, "von"), l2 = el("label", null, "bis");
      var v = el("input"), b = el("input");
      v.type = "date"; b.type = "date";
      datumGrenzen(v); datumGrenzen(b);
      v.value = t.von || z.heute; b.value = t.bis || v.value;
      v.addEventListener("change", function () { if (!b.value || b.value < v.value) b.value = v.value; geaendert(); });
      b.addEventListener("change", geaendert);
      f1.appendChild(l1); f1.appendChild(v); f2.appendChild(l2); f2.appendChild(b);
      var weg = el("button", "termin-weg", "×");
      weg.type = "button";
      weg.setAttribute("aria-label", "Termin löschen");
      weg.addEventListener("click", function () {
        if (zeilen.length <= 1) { hinweis.classList.remove("versteckt"); return; }
        zeilen.splice(zeilen.indexOf(eintragZ), 1);
        liste.removeChild(zeile);
        nummerieren(); geaendert();
      });
      zeile.appendChild(f1); zeile.appendChild(f2); zeile.appendChild(weg);
      var eintragZ = { zeile: zeile, von: v, bis: b, l1: l1, l2: l2 };
      zeilen.push(eintragZ);
      liste.appendChild(zeile);
      return eintragZ;
    }
    function nummerieren() {
      zeilen.forEach(function (x, i) {
        x.l1.textContent = (zeilen.length > 1 ? (i + 1) + ". " : "") + "von";
        var idv = i === 0 && idVorsatz ? idVorsatz + "-von" : "";
        var idb = i === 0 && idVorsatz ? idVorsatz + "-bis" : "";
        x.von.id = idv; x.bis.id = idb;
        if (idv) { x.l1.htmlFor = idv; x.l2.htmlFor = idb; }
      });
      hinweis.classList.add("versteckt");
    }
    (start && start.length ? start : [{ von: z.heute, bis: z.heute }]).forEach(zeileNeu);
    nummerieren();

    var werkzeug = el("div", "termin-werkzeug");
    var plus = el("button", "knopf leise", "+ weiteren Termin");
    plus.type = "button";
    plus.addEventListener("click", function () {
      if (zeilen.length >= 20) { toast("Höchstens 20 Termine."); return; }
      var letzte = zeilen[zeilen.length - 1];
      var von = letzte.von.value ? plusTage(letzte.von.value, 7) : z.heute;
      var dauer = letzte.von.value && letzte.bis.value ? tageZwischen(letzte.von.value, letzte.bis.value) : 0;
      zeileNeu({ von: von, bis: plusTage(von, dauer) });
      nummerieren(); geaendert();
    });
    werkzeug.appendChild(plus);
    box.appendChild(werkzeug);

    return {
      // [{von,bis}] oder {fehler}
      lesen: function () {
        var l = [];
        for (var i = 0; i < zeilen.length; i++) {
          var v = zeilen[i].von.value, b = zeilen[i].bis.value;
          if (!v || !b || b < v) return { fehler: "Termin " + (i + 1) + ": bitte einen gültigen Zeitraum wählen (Bis nicht vor Von)." };
          if (b > plusTage(v, 60)) return { fehler: "Termin " + (i + 1) + ": höchstens 60 Tage lang." };
          if (v < plusTage(z.heute, -366) || b > plusTage(z.heute, 731)) return { fehler: "Termin " + (i + 1) + ": Datum liegt zu weit weg." };
          l.push({ von: v, bis: b });
        }
        l.sort(function (x, y) { return x.von < y.von ? -1 : x.von > y.von ? 1 : 0; });
        for (var j = 1; j < l.length; j++) {
          if (l[j].von === l[j - 1].von && l[j].bis === l[j - 1].bis) return { fehler: "Ein Termin ist doppelt eingetragen (" + zeitraumText(l[j].von, l[j].bis) + ")." };
        }
        if (l[l.length - 1].bis > plusTage(l[0].von, 400)) return { fehler: "Alle Termine zusammen dürfen höchstens 400 Tage umfassen." };
        return { termine: l };
      }
    };
  }
  function tageZwischen(a, b) { return Math.round((alsDatum(b) - alsDatum(a)) / 86400000); }

  // Beteiligte: Haken für aktive Mitglieder (ohne den Verantwortlichen) + freies Feld
  // "Wer ist verantwortlich?" – nur für Chefs: "Ich" oder ein aktives Mitglied (vorbelegt "Ich")
  function werEditor(box, vorwahl, beiAenderung, ohneId) {
    box.textContent = "";
    var f = el("div", "feld wer-wahl");
    var l = el("label", null, "Wer ist verantwortlich?");
    var sel = el("select");
    sel.id = "wer-" + Math.floor(Math.random() * 1e6);
    l.htmlFor = sel.id;
    var ich = el("option", null, "Ich");
    ich.value = meineId() || "";
    sel.appendChild(ich);
    (z.konten || []).filter(function (k) { return k.aktiv === true && k.id !== meineId() && k.id !== ohneId; }).forEach(function (k) {
      var o = el("option", null, k.name);
      o.value = k.id;
      sel.appendChild(o);
    });
    sel.value = vorwahl && [].slice.call(sel.options).some(function (o) { return o.value === vorwahl; }) ? vorwahl : ich.value;
    sel.addEventListener("change", function () { if (beiAenderung) beiAenderung(sel.value); });
    f.appendChild(l); f.appendChild(sel);
    box.appendChild(f);
    return { lesen: function () { return sel.value; }, auswahl: sel };
  }

  // Personen-Auswahl (Zuweisen): aktive Konten inkl. mir; Mitglieder sehen keinen Status -> Server prüft
  function personenAuswahl(box, beschriftung, vorwahl, mitNiemand) {
    var f = el("div", "feld wer-wahl");
    var l = el("label", null, beschriftung);
    var sel = el("select");
    sel.id = "pers-" + Math.floor(Math.random() * 1e6);
    l.htmlFor = sel.id;
    personenOptionen(sel, vorwahl, mitNiemand);
    f.appendChild(l); f.appendChild(sel);
    box.appendChild(f);
    return sel;
  }
  function personenOptionen(sel, vorwahl, mitNiemand) {
    sel.textContent = "";
    var leer = el("option", null, mitNiemand ? "– niemand –" : "Bitte wählen …");
    leer.value = "";
    sel.appendChild(leer);
    var ich = el("option", null, "Ich (" + (z.ich ? z.ich.konto.name : "") + ")");
    ich.value = meineId() || "";
    sel.appendChild(ich);
    (z.konten || []).filter(function (k) { return k.aktiv !== false && k.id !== meineId(); }).forEach(function (k) {
      var o = el("option", null, k.name);
      o.value = k.id;
      sel.appendChild(o);
    });
    sel.value = vorwahl || "";
  }

  function dabeiEditor(box, ausgewaehlt, weitere, ausserId) {
    box.textContent = "";
    box.appendChild(el("b", "klein", "Wer ist noch dabei?"));
    var l = el("div", "dabei-liste");
    var haken = [];
    (z.konten || []).filter(function (k) { return k.aktiv !== false && k.id !== ausserId; }).forEach(function (k) {
      var lab = el("label");
      var c = el("input");
      c.type = "checkbox";
      c.value = k.id;
      c.checked = (ausgewaehlt || []).indexOf(k.id) >= 0;
      lab.appendChild(c);
      lab.appendChild(el("span", null, k.name));
      l.appendChild(lab);
      haken.push(c);
    });
    if (!haken.length) l.appendChild(el("span", "leise klein", "Keine weiteren Mitglieder in der Mappe."));
    box.appendChild(l);
    var f = el("div", "feld");
    var fl = el("label", null, "Weitere Personen (ohne App)");
    var fi = el("input");
    fi.type = "text"; fi.maxLength = 200; fi.placeholder = "Keine Namen nötig, z. B. ‚2 Leute von Mikdat‘"; fi.value = weitere || "";
    fi.id = "dabei-" + Math.floor(Math.random() * 1e6);
    fl.htmlFor = fi.id;
    f.appendChild(fl); f.appendChild(fi);
    f.appendChild(el("span", "leise klein", "Keine Namen nötig, z. B. ‚2 Leute von Mikdat‘."));
    box.appendChild(f);
    return {
      lesen: function () {
        return {
          beteiligte: haken.filter(function (c) { return c.checked; }).map(function (c) { return c.value; }),
          weitere: fi.value.trim()
        };
      }
    };
  }
  function termineVon(a) {
    if (a.termine && a.termine.length) return a.termine;
    return a.plan_von ? [{ von: a.plan_von, bis: a.plan_bis || a.plan_von }] : [];
  }
  function termineKurz(a) {
    var t = termineVon(a);
    if (!t.length) return "";
    return t.length === 1 ? "geplant " + zeitraumText(t[0].von, t[0].bis) : t.length + " Termine ab " + tagText(t[0].von);
  }

  // ---------------- Blatt: Tag einplanen (= Aktion "uebernehmen", jeder nur für sich) ----------------
  function blattOffen() { return !$("blatt").classList.contains("versteckt"); }
  function blattVerstecken() {
    $("blatt").classList.add("versteckt");
    $("blatt-hg").classList.add("versteckt");
    z.blatt = null;
  }
  function blattZu() {
    if (history.state && history.state.mappe === "blatt") history.back();
    else blattVerstecken();
  }

  // behalten: {von, bis, wahl} nach einem Fehler – Eingaben bleiben, es wird nie automatisch etwas anderes gewählt
  function blattOeffnen(tag, ohneVerlauf, behalten) {
    z.blatt = { tag: tag, wahl: null, vergangenOk: false };
    $("blatt-vergangen").classList.add("versteckt");
    $("blatt-titel").textContent = "Einplanen ab " + tagText(tag);
    meldung("blatt-meldung", "");

    var oben = $("blatt-tag");
    oben.textContent = "";
    var schon = amTag(tag), fristen = fristAm(tag);
    if (schon.length || fristen.length) {
      oben.appendChild(el("b", "klein", "An diesem Tag:"));
      fristen.forEach(function (a) { oben.appendChild(blattEintrag(a, "Frist · " + a.ort + " · " + a.titel, true)); });
      schon.forEach(function (a) {
        oben.appendChild(blattEintrag(a, a.ort + " · " + a.titel + " · " + werMacht(a) + (a.status === "erledigt" ? " ✓" : ""), false));
        var mk = mitmachenKnopf(a, true);
        if (mk) oben.appendChild(mk);
      });
    }

    var liste = $("blatt-frei");
    liste.textContent = "";
    var frei = freieAuftraege().filter(function (a) { return ichBinChef() || !fremdZugewiesen(a); });
    if (frei.length) {
      liste.appendChild(el("b", "klein", "Welcher Auftrag? (du planst ihn für dich ein)"));
      frei.forEach(function (a) {
        var w = el("button", "wahl");
        w.type = "button";
        w.dataset.id = String(a.id);
        w.setAttribute("aria-pressed", "false");
        w.appendChild(el("span", "punkt"));
        w.appendChild(el("span", "wahl-text", a.ort + " · " + a.titel));
        if (zuText(a)) w.appendChild(el("span", "pill p-zu", zuText(a)));
        if (a.frist) w.appendChild(el("span", "pill " + (farbe(a) === "rot" ? "p-rot" : "p-grau"), "Frist " + kurzText(a.frist)));
        w.addEventListener("click", function () {
          z.blatt.wahl = a.id;
          liste.querySelectorAll(".wahl").forEach(function (x) {
            var an = x.dataset.id === String(a.id);
            x.classList.toggle("an", an);
            x.setAttribute("aria-pressed", an ? "true" : "false");
          });
        });
        liste.appendChild(w);
      });
      if (behalten && behalten.wahl) {
        var alt = liste.querySelector('.wahl[data-id="' + String(behalten.wahl) + '"]');
        if (alt) alt.click();
      } else if (!behalten && frei.length === 1) liste.querySelector(".wahl").click();
    } else {
      liste.appendChild(el("p", "hinweis-box", z.darfAnlegen ? "Gerade gibt es keine freien Aufträge. Du kannst einen neuen anlegen."
        : "Gerade gibt es keine freien Aufträge."));
    }
    z.blatt.termine = terminEditor($("blatt-zeit"), behalten ? behalten.termine : [{ von: tag, bis: tag }], "blatt", function () {
      if (z.blatt) z.blatt.vergangenOk = false;
      $("blatt-vergangen").classList.add("versteckt");
    });
    var werStart = behalten && behalten.fuer ? behalten.fuer : meineId();
    z.blatt.dabei = dabeiEditor($("blatt-dabei"), behalten ? behalten.beteiligte : [], behalten ? behalten.weitere : "", werStart);
    z.blatt.wer = null;
    $("blatt-wer").classList.toggle("versteckt", !ichBinChef() || !frei.length);
    if (ichBinChef()) {
      z.blatt.wer = werEditor($("blatt-wer"), werStart, function (fuer) {
        var alt = z.blatt.dabei.lesen();   // Beteiligte neu aufbauen, ohne den Verantwortlichen
        z.blatt.dabei = dabeiEditor($("blatt-dabei"), alt.beteiligte.filter(function (x) { return x !== fuer; }), alt.weitere, fuer);
      });
    }
    $("blatt-zeit").classList.toggle("versteckt", !frei.length);
    $("blatt-dabei").classList.toggle("versteckt", !frei.length);
    $("blatt-einplanen").classList.toggle("versteckt", !frei.length);
    $("blatt-neu").classList.toggle("versteckt", !z.darfAnlegen);
    $("blatt-neu").classList.toggle("leise", !!frei.length);

    var warOffen = blattOffen();
    $("blatt").classList.remove("versteckt");
    $("blatt-hg").classList.remove("versteckt");
    if (!warOffen && !ohneVerlauf) {
      try { history.pushState({ mappe: "blatt" }, ""); } catch (e) { /* egal */ }
    }
  }
  function blattEintrag(a, text, istFrist) {
    var b = el("button", "tag-eintrag" + (istFrist ? " frist" : ""));
    b.type = "button";
    b.appendChild(el("span", "tag-eintrag-text", text));
    b.appendChild(el("span", "tag-eintrag-pfeil", "›"));
    b.addEventListener("click", function () {
      // Verlauf ("blatt" -> "auftrag") erst setzen, wenn der Auftrag wirklich geladen ist
      auftragOeffnen(a.id, true, function () {
        blattVerstecken();
        try { history.replaceState({ mappe: "auftrag", id: a.id }, ""); } catch (e) { /* egal */ }
      });
    });
    return b;
  }

  function blattEinplanen() {
    if (!z.blatt || z.beschaeftigt) return;
    if (!z.blatt.wahl) { meldung("blatt-meldung", "Bitte zuerst einen Auftrag antippen."); return; }
    var gel = z.blatt.termine.lesen();
    if (gel.fehler) { meldung("blatt-meldung", gel.fehler); return; }
    var dabei = z.blatt.dabei.lesen();
    if (gel.termine[0].von < z.heute && !z.blatt.vergangenOk) {
      meldung("blatt-meldung", "");
      $("blatt-vergangen").classList.remove("versteckt");   // Bestätigung im Blatt selbst
      return;
    }
    $("blatt-vergangen").classList.add("versteckt");
    z.beschaeftigt = true;
    $("blatt-einplanen").disabled = true;
    var fuer = z.blatt.wer ? z.blatt.wer.lesen() : meineId();
    var fuerName = fuer && fuer !== meineId() ? nameVon(fuer) : "";
    var daten = { id: z.blatt.wahl, termine: gel.termine, beteiligte: dabei.beteiligte, weitere: dabei.weitere };
    if (fuerName) daten.fuer = fuer;
    rufe(fuerName ? "zuteilen" : "uebernehmen", daten).then(function (a) {
      if (a.ok) {
        var eigeneId = z.blatt.wahl;
        blattZu();
        toast(fuerName ? "Für " + fuerName + " eingeplant – " + fuerName + " bekommt eine Mitteilung." : "Eingeplant – alle wissen jetzt Bescheid.");
        return listeLaden(true).then(function () {
          var x = z.liste.filter(function (y) { return y.id === eigeneId; })[0];
          if (x) { alsGesehen(x.id, signatur(x)); if (z.seite === "mappe") mappeZeichnen(); }
        });
      }
      var text = a.daten.fehler || ("Hat nicht geklappt (Fehler " + a.status + ").");
      var behalten = { termine: gel.termine, beteiligte: dabei.beteiligte, weitere: dabei.weitere, wahl: z.blatt.wahl, fuer: fuer };
      var tag = z.blatt.tag;
      meldung("blatt-meldung", text);
      return listeLaden(true).then(function () {
        if (blattOffen()) { blattOeffnen(tag, true, behalten); meldung("blatt-meldung", text); }
      });
    }).catch(function (e) {
      if (!e.abgemeldet) meldung("blatt-meldung", e.message);
    }).then(function () {
      z.beschaeftigt = false;
      $("blatt-einplanen").disabled = false;
    });
  }

  function blattNeuerAuftrag() {
    var tag = z.blatt ? z.blatt.tag : z.heute;
    blattVerstecken();
    try { history.replaceState({ mappe: "formular" }, ""); } catch (e) { /* egal */ }
    formularZeigen(null, tag, true);
  }

  // ---------------- Zahl am App-Symbol: beim Öffnen/Sichtbarwerden auf 0 ----------------
  // Zähler liegt in IndexedDB "mappe_badge" (schreibt der Service Worker bei jeder Mitteilung hoch).
  function badgeLoeschen() {
    if (MOCK && window.MappeMock && window.MappeMock.badge) { window.MappeMock.badge(0); return; }
    try {
      if (window.indexedDB) {
        var r = indexedDB.open("mappe_badge", 1);
        r.onupgradeneeded = function () { r.result.createObjectStore("zaehler"); };
        r.onsuccess = function () {
          try {
            var db = r.result;
            var tx = db.transaction("zaehler", "readwrite");
            tx.objectStore("zaehler").put(0, "ungelesen");
            tx.oncomplete = function () { db.close(); };
          } catch (e) { /* egal */ }
        };
      }
      if (navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {});
    } catch (e) { /* Gerät kann das nicht */ }
  }

  // ---------------- Neuigkeiten-Punkt in der Liste (nur lokal, je Person) ----------------
  // Merkt je Auftrag "version|Anzahl Kommentare" vom letzten Ansehen; weicht die Liste ab -> Punkt.
  function gesehenSchluessel() { return "mappe_gesehen_" + (meineId() || ""); }
  function gesehenLesen() { try { return JSON.parse(lsLesen(gesehenSchluessel()) || "null"); } catch (e) { return null; } }
  function gesehenSchreiben(m) { lsSetzen(gesehenSchluessel(), JSON.stringify(m)); }
  function signatur(a) { return (a.version || 0) + "|" + (a.kommentare || 0); }
  function gesehenAbgleichen() {   // erster Start: alles gilt als gesehen; Einträge gelöschter Aufträge weg
    var m = gesehenLesen();
    var neu = {};
    z.liste.forEach(function (a) { neu[a.id] = m ? m[a.id] : signatur(a); });
    gesehenSchreiben(neu);
  }
  function hatNeues(a) {
    var m = gesehenLesen();
    return !!m && m[a.id] !== signatur(a);
  }
  function alsGesehen(id, sig) {
    var m = gesehenLesen() || {};
    m[id] = sig;
    gesehenSchreiben(m);
  }

  // ---------------- Laden ----------------
  function listeLaden(still) {
    return rufe("liste").then(function (a) {
      if (!a.ok) { if (!still) toast(a.daten.fehler || "Liste konnte nicht geladen werden."); return false; }
      z.liste = a.daten.auftraege || [];
      z.heute = a.daten.heute || heuteLokal();
      z.namen = {};
      z.konten = a.daten.konten || [];
      (a.daten.konten || []).forEach(function (k) { z.namen[k.id] = k.name; });
      z.darfAnlegen = !!a.daten.darf_anlegen;
      z.zuletztGeladen = Date.now();
      gesehenAbgleichen();
      if (z.seite === "mappe") mappeZeichnen();
      return true;
    }).catch(function (e) {
      if (!e.abgemeldet && !still) toast(e.message);
      return false;
    });
  }

  function mappeStarten() {
    zeige("laden");
    return aktuellesAbo().then(function (abo) {
      return rufe("ich", abo ? { endpoint: abo.endpoint } : {});
    }).then(function (a) {
      if (!a.ok) throw new Error(a.daten.fehler || ("Fehler " + a.status));
      z.ich = a.daten;
      z.darfAnlegen = !!a.daten.darf_anlegen;
      lsSetzen(K_ANMELDENAME, a.daten.konto.anmeldename);
      return listeLaden();
    }).then(function () {
      zeigeMappe();
      badgeLoeschen();
      pushPruefen(true);
      if (z.oeffneId) { var id = z.oeffneId; z.oeffneId = null; auftragOeffnen(id); }
      return true;
    }).catch(function (e) {
      if (e.abgemeldet) return;
      fehlerSeite(e.message || "Unbekannter Fehler.", mappeStarten);
    });
  }

  var nochmal = null;
  function fehlerSeite(text, wiederholen) {
    $("fehler-text").textContent = text;
    nochmal = wiederholen || null;
    $("fehler-neu").classList.toggle("versteckt", !nochmal);
    zeige("fehler");
  }

  function lokalAbmelden(hinweis) {
    z.sitzung = "";
    z.ich = null;
    z.liste = [];
    lsSetzen(K_SITZUNG, "");
    anmeldenZeigen(hinweis);
  }

  // ---------------- Anmelden ----------------
  function anmeldenZeigen(hinweis) {
    meldung("an-meldung", "");
    var h = $("anmelden-hinweis");
    var g = geraet();
    var text = hinweis || "";
    if (!text && g.ios && g.standalone) text = "Willkommen in der Mappe-App! Bitte hier einmal neu anmelden. Deinen Anmeldenamen findest du in der Einladung.";
    h.textContent = text;
    h.classList.toggle("versteckt", !text);
    if (!$("an-name").value) $("an-name").value = lsLesen(K_ANMELDENAME);
    $("an-pw").value = "";
    zeige("anmelden");
  }

  function anmelden() {
    if (z.beschaeftigt) return;
    var name = $("an-name").value.trim().toLowerCase();
    var pw = $("an-pw").value;
    if (!name || !pw) { meldung("an-meldung", "Bitte Anmeldename und Passwort eingeben."); return; }
    z.beschaeftigt = true;
    $("an-knopf").disabled = true;
    $("an-knopf").textContent = "Wird geprüft …";
    meldung("an-meldung", "");
    api("anmelden", { anmeldename: name, passwort: pw, geraet: geraetName(), sitzung: null }).then(function (a) {
      if (!a.ok) { meldung("an-meldung", a.daten.fehler || ("Anmeldung fehlgeschlagen (Fehler " + a.status + ").")); return; }
      z.sitzung = a.daten.sitzung;
      lsSetzen(K_SITZUNG, z.sitzung);
      lsSetzen(K_ANMELDENAME, name);
      $("an-pw").value = "";
      return mappeStarten().then(function () { einrichtungEinmal(); });
    }).catch(function (e) {
      meldung("an-meldung", e.message);
    }).then(function () {
      z.beschaeftigt = false;
      $("an-knopf").disabled = false;
      $("an-knopf").textContent = "Anmelden";
    });
  }

  // ---------------- Einladung ----------------
  var einladungDaten = null;
  function einladungStarten() {
    var g = geraet();
    if (g.ios && g.fremd && ssLesen("mappe_safari_trotzdem") !== "1") { zeige("safari"); return; }
    zeige("laden");
    api("einladung_pruefen", { token: z.einladung, sitzung: null }).then(function (a) {
      if (!a.ok) {
        ssSetzen(K_EINLADUNG, "");
        z.einladung = "";
        fehlerSeite(a.daten.fehler || "Dieser Link ist ungültig.", null);
        return;
      }
      einladungDaten = a.daten;
      var pwLink = a.daten.art === "passwort";
      $("ein-titel").textContent = pwLink ? "Neues Passwort, " + vorname(a.daten.name) : "Willkommen, " + vorname(a.daten.name);
      $("ein-unter").textContent = pwLink ? "Leg ein neues Passwort fest. Alte Anmeldungen auf anderen Geräten werden dabei beendet."
        : a.daten.von + " hat dich zur Auftragsmappe eingeladen.";
      // Einladung: Anmeldename selbst wählen; Passwort-Link: bisheriger Name wird nur angezeigt
      $("ein-anmeldename").textContent = a.daten.anmeldename || "";
      $("ein-anm-feld").classList.toggle("versteckt", pwLink);
      $("ein-anm-box").classList.toggle("versteckt", !pwLink);
      $("ein-anm").value = "";
      $("ein-knopf").textContent = pwLink ? "Passwort speichern" : "Beitreten";
      $("ein-pw1").value = ""; $("ein-pw2").value = "";
      meldung("ein-meldung", "");
      zeige("einladung");
    }).catch(function (e) {
      fehlerSeite(e.message, einladungStarten);
    });
  }
  function vorname(n) { return String(n || "").split(" ")[0]; }

  // gleiche Regeln wie Server/SQL (mappe_anmeldename_art) – Rückgabe Fehlertext oder ""
  function anmeldenameFehler(anm, anzeigename) {
    if (!/^[a-z0-9._-]{6,30}$/.test(anm)) return "Anmeldename: 6 bis 30 Zeichen, nur kleine Buchstaben a–z, Ziffern, Punkt, Bindestrich, Unterstrich.";
    var kern = anm.replace(/[._-]/g, "");
    var klein = String(anzeigename).toLowerCase();
    var ae = klein.replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss");
    var a = klein.replace(/ä/g, "a").replace(/ö/g, "o").replace(/ü/g, "u").replace(/ß/g, "s");
    var nur = function (t) { return t.replace(/[^a-z0-9]/g, ""); };
    var woerter = [nur(ae.trim().split(" ")[0]), nur(a.trim().split(" ")[0]), nur(ae), nur(a)];
    for (var i = 0; i < woerter.length; i++) {
      var w = woerter[i];
      if (w && (kern === w || new RegExp("^" + w + "[0-9]{1,2}$").test(kern))) {
        return "Bitte nicht nur deinen Vornamen (oder Vorname + 1–2 Ziffern) nehmen, z. B. " + (woerter[0] || "alp") + ".b29.";
      }
    }
    return "";
  }

  function einladungAnnehmen() {
    if (z.beschaeftigt) return;
    var p1 = $("ein-pw1").value, p2 = $("ein-pw2").value;
    var pwLink = einladungDaten && einladungDaten.art === "passwort";
    var anm = $("ein-anm").value.trim().toLowerCase();
    if (!pwLink) {
      var fa = anmeldenameFehler(anm, (einladungDaten && einladungDaten.name) || "");
      if (fa) { meldung("ein-meldung", fa); return; }
    }
    if (p1.length < 8) { meldung("ein-meldung", "Das Passwort muss mindestens 8 Zeichen haben."); return; }
    if (p1 !== p2) { meldung("ein-meldung", "Die beiden Passwörter sind nicht gleich."); return; }
    z.beschaeftigt = true;
    $("ein-knopf").disabled = true;
    meldung("ein-meldung", "");
    api("einladung_einloesen", { token: z.einladung, anmeldename: pwLink ? null : anm, passwort: p1, geraet: geraetName(), sitzung: null }).then(function (a) {
      if (!a.ok) { meldung("ein-meldung", a.daten.fehler || ("Hat nicht geklappt (Fehler " + a.status + ").")); return; }
      ssSetzen(K_EINLADUNG, "");
      z.einladung = "";
      z.sitzung = a.daten.sitzung;
      lsSetzen(K_SITZUNG, z.sitzung);
      lsSetzen(K_ANMELDENAME, a.daten.anmeldename);
      $("ein-pw1").value = ""; $("ein-pw2").value = "";
      return mappeStarten().then(function () { toast("Willkommen in der Mappe!"); einrichtungEinmal(true); });
    }).catch(function (e) {
      meldung("ein-meldung", e.message);
    }).then(function () {
      z.beschaeftigt = false;
      $("ein-knopf").disabled = false;
    });
  }

  // ---------------- Gerät + Mitteilungen ----------------
  function geraet() {
    var ua = navigator.userAgent || "";
    var ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    var standalone = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
    return {
      ios: ios,
      android: /Android/.test(ua),
      standalone: !!standalone,
      fremd: ios && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|FBAN|FBAV|Instagram|WhatsApp|Line\//.test(ua),
      push: "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
    };
  }
  function geraetName() {
    var g = geraet();
    var n = g.ios ? (/iPad/.test(navigator.userAgent) ? "iPad" : "iPhone") : g.android ? "Android" : /Windows/.test(navigator.userAgent) ? "Windows" : "Computer";
    return n + (g.standalone ? " (App)" : " (Browser)");
  }

  function b64urlZuBytes(t) {
    var s = atob(t.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((t.length + 3) % 4));
    var b = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
  }
  function gleicheBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function swRegistrierung() {
    if (!("serviceWorker" in navigator)) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration().then(function (r) { return r || null; }).catch(function () { return null; });
  }
  function aktuellesAbo() {
    if (MOCK || !geraet().push) return Promise.resolve(null);
    return swRegistrierung().then(function (reg) {
      return reg ? reg.pushManager.getSubscription() : null;
    }).catch(function () { return null; });
  }

  function aboMelden(sub) {
    var j = sub.toJSON();
    return rufe("push_abo", { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } }).then(function (a) {
      if (!a.ok) throw new Error(a.daten.fehler || "Mitteilungen konnten nicht eingerichtet werden.");
      return a;
    });
  }

  // serviceWorker.ready mit Zeitlimit: hängt er (Privatmodus, gesperrt), gilt "geht nicht"
  function swBereit() {
    return new Promise(function (ok, nein) {
      var uhr = setTimeout(function () {
        var e = new Error("Mitteilungen gehen in diesem Browser gerade nicht (Hintergrunddienst startet nicht).");
        e.gehtNicht = true;
        nein(e);
      }, 5000);
      navigator.serviceWorker.ready.then(function (reg) { clearTimeout(uhr); ok(reg); }, function (e) { clearTimeout(uhr); nein(e); });
    });
  }

  // Abo holen; passt der Server-Schlüssel nicht (mehr), wird neu abonniert
  function aboSicherstellen() {
    if (!z.ich || !z.ich.vapid_public) return Promise.reject(new Error("Mitteilungen sind gerade nicht verfügbar."));
    var schluessel = b64urlZuBytes(z.ich.vapid_public);
    return swBereit().then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        if (sub && sub.options && sub.options.applicationServerKey &&
            !gleicheBytes(new Uint8Array(sub.options.applicationServerKey), schluessel)) {
          return sub.unsubscribe().then(function () { return null; });
        }
        return sub;
      }).then(function (sub) {
        return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: schluessel });
      });
    });
  }

  // Status: ok | installieren | erlauben | verweigert | kein_abo | geht_nicht | aus
  function pushStatusErmitteln() {
    if (MOCK) return Promise.resolve(window.MappeMock.pushStatus());
    var g = geraet();
    if (z.ich && z.ich.konto && !z.ich.konto.push_an) return Promise.resolve("aus");
    if (z.ich && !z.ich.vapid_public) return Promise.resolve("server");
    if (g.ios && !g.standalone) return Promise.resolve("installieren");
    if (!g.push) return Promise.resolve("geht_nicht");
    if (Notification.permission === "denied") return Promise.resolve("verweigert");
    if (Notification.permission !== "granted") return Promise.resolve("erlauben");
    return aktuellesAbo().then(function (sub) { return sub ? "ok" : "kein_abo"; });
  }

  // Beim Start: vorhandenes Abo still erneut melden (iOS verliert Abos manchmal), dann Leiste setzen
  function pushPruefen(stillMelden) {
    return pushStatusErmitteln().then(function (st) {
      if (!MOCK && stillMelden && z.ich && typeof Notification !== "undefined" && Notification.permission === "granted" && st !== "installieren" && st !== "aus") {
        return aboSicherstellen().then(aboMelden).then(function () { return "ok"; }, function (e) { return e && e.gehtNicht ? "geht_nicht" : st; });
      }
      return st;
    }).then(function (st) {
      z.pushStatus = st;
      pushLeiste();
      return st;
    }).catch(function () { z.pushStatus = "unbekannt"; pushLeiste(); });
  }

  var LEISTE = {
    installieren: ["Noch keine Mitteilungen auf diesem iPhone.", "Mitteilungen einrichten"],
    erlauben: ["Mitteilungen sind noch aus.", "Mitteilungen einschalten"],
    kein_abo: ["Mitteilungen sind auf diesem Gerät nicht eingerichtet.", "Mitteilungen einrichten"],
    verweigert: ["Mitteilungen sind blockiert.", "Mitteilungen freigeben"],
    geht_nicht: ["Dieser Browser kann keine Mitteilungen.", "Mehr dazu"],
    server: ["Mitteilungen sind gerade nicht verfügbar.", "Mehr dazu"],
    aus: ["Mitteilungen sind für dich ausgeschaltet.", "Mitteilungen einschalten"]
  };
  function pushLeiste() {
    var l = LEISTE[z.pushStatus];
    var sichtbar = !!l && !z.leisteWeg && !!z.ich && !!z.sitzung && (z.seite === "mappe" || z.seite === "auftrag");
    $("leiste-push").classList.toggle("versteckt", !sichtbar);
    if (l) { $("leiste-push-text").textContent = l[0]; $("leiste-push-knopf").textContent = l[1]; }
  }
  function pushLeisteGeklickt() {
    if (z.pushStatus === "erlauben" || z.pushStatus === "kein_abo") { mitteilungenErlauben(); return; }
    if (z.pushStatus === "aus") { ichZeigen(); return; }
    if (z.pushStatus === "server") { einrichtungZeigen(); return; }
    einrichtungZeigen();
  }

  function mitteilungenErlauben() {
    if (MOCK) {
      return window.MappeMock.pushErlauben().then(function () { return rufe("push_test"); }).then(function () {
        toast("Mitteilungen sind an. Eine Test-Mitteilung ist unterwegs.");
        return pushPruefen(false);
      }).then(function () { if (z.seite === "einrichtung") einrichtungZeigen(true); });
    }
    var g = geraet();
    if (!g.push) { toast("Dieser Browser kann keine Mitteilungen."); return Promise.resolve(); }
    if (g.ios && !g.standalone) { einrichtungZeigen(); return Promise.resolve(); }
    // requestPermission MUSS direkt im Tipp-Ereignis starten (iPhone)
    var frage = Notification.requestPermission();
    return Promise.resolve(frage).then(function (erlaubnis) {
      if (erlaubnis !== "granted") {
        z.pushStatus = erlaubnis === "denied" ? "verweigert" : "erlauben";
        pushLeiste();
        einrichtungZeigen();
        return;
      }
      return aboSicherstellen().then(aboMelden).then(function () {
        return rufe("push_test");
      }).then(function (a) {
        if (a.ok && a.daten.gesendet > 0) toast("Mitteilungen sind an. Eine Test-Mitteilung ist unterwegs.");
        else toast("Mitteilungen eingerichtet. Die Test-Mitteilung kam nicht durch – bitte später nochmal testen.");
        return pushPruefen(false);
      }).then(function () { if (z.seite === "einrichtung") einrichtungZeigen(true); });
    }).catch(function (e) {
      if (e && e.gehtNicht) { z.pushStatus = "geht_nicht"; pushLeiste(); }
      if (!e.abgemeldet) toast(e.message || "Mitteilungen konnten nicht eingerichtet werden.");
    });
  }

  // ---------------- Einrichtung (je Gerät) ----------------
  var installAufforderung = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    installAufforderung = e;
    if (z.seite === "einrichtung") einrichtungZeigen(true);
  });

  function einrichtungEinmal(sofort) {
    if (!sofort && ssLesen(K_EINR_GEZEIGT) === "1") return;
    pushStatusErmitteln().then(function (st) {
      if (st === "ok" || st === "aus" || st === "geht_nicht") return;
      ssSetzen(K_EINR_GEZEIGT, "1");
      einrichtungZeigen();
    });
  }

  function schritt(nr, teile) {
    var s = el("div", "schritt");
    s.appendChild(el("span", "nr", nr));
    var t = el("span");
    teile.forEach(function (x) { t.appendChild(typeof x === "string" ? document.createTextNode(x) : x); });
    s.appendChild(t);
    return s;
  }
  function bild(datei, alt) {
    var i = el("img", "anleitung-bild");
    i.src = "bilder/" + datei + "?v=1";
    i.alt = alt;
    return i;
  }
  function fett(t) { return el("b", null, t); }

  function einrichtungZeigen(ohneVerlauf) {
    var box = $("einr-inhalt");
    box.textContent = "";
    var g = geraet();
    var anm = (z.ich && z.ich.konto && z.ich.konto.anmeldename) || lsLesen(K_ANMELDENAME);
    pushStatusErmitteln().then(function (st) {
      z.pushStatus = st;
      if (st === "ok") {
        $("einr-titel").textContent = "Alles eingerichtet";
        box.appendChild(el("p", null, "Mitteilungen kommen auf diesem Gerät an."));
        var t = el("button", "knopf leise", "Test-Mitteilung schicken");
        t.type = "button";
        t.addEventListener("click", testMitteilung);
        box.appendChild(t);
      } else if (st === "installieren") {
        $("einr-titel").textContent = "Noch 2 Schritte, dann kommen Nachrichten an";
        box.appendChild(schritt(1, ["Die Seite muss in ", fett("Safari"), " offen sein. Unten rechts ein Kompass? Antippen → ", fett("„In Safari öffnen“"), "."]));
        box.appendChild(bild("ios-1-safari.svg", "In Safari öffnen"));
        box.appendChild(schritt(2, ["Unten auf ", fett("Teilen ⬆"), " tippen. Neues iPhone: erst auf ", fett("„…“"), ", dann ", fett("„Teilen“"), "."]));
        box.appendChild(bild("ios-2-teilen.svg", "Teilen-Symbol antippen"));
        box.appendChild(schritt(3, ["Nach unten wischen, ", fett("„Zum Home-Bildschirm“"), " wählen, dann ", fett("„Hinzufügen“"), "."]));
        box.appendChild(bild("ios-3-home.svg", "Zum Home-Bildschirm"));
        box.appendChild(schritt(4, ["Die Mappe über das neue Symbol ", fett("„Mappe“"), " öffnen und dort ", fett("„Mitteilungen erlauben“"), " tippen."]));
        box.appendChild(bild("ios-4-oeffnen.svg", "Symbol auf dem Home-Bildschirm"));
        var w = el("div", "wichtig");
        w.appendChild(el("b", null, "Wichtig: In der neuen App einmal neu anmelden."));
        w.appendChild(el("br"));
        w.appendChild(document.createTextNode("Anmeldename: "));
        w.appendChild(el("b", "anmeldename", anm || "–"));
        w.appendChild(el("br"));
        w.appendChild(document.createTextNode("und dein Passwort."));
        box.appendChild(w);
      } else if (st === "verweigert") {
        $("einr-titel").textContent = "Mitteilungen sind blockiert";
        if (g.ios) box.appendChild(el("p", null, "iPhone: Einstellungen → Mitteilungen → Mappe → „Mitteilungen erlauben“ einschalten. Danach die Mappe neu öffnen."));
        else box.appendChild(el("p", null, "Android/Chrome: Oben links neben der Adresse auf das Schloss/Regler-Symbol tippen → Berechtigungen → Benachrichtigungen → Zulassen. Bei der App: lange auf das Symbol drücken → App-Info → Benachrichtigungen."));
      } else if (st === "server") {
        $("einr-titel").textContent = "Mitteilungen gerade nicht verfügbar";
        box.appendChild(el("p", null, "Der Server kann gerade keine Mitteilungen einrichten. Die Mappe funktioniert trotzdem. Bitte später nochmal öffnen oder dem Chef Bescheid geben."));
      } else if (st === "geht_nicht") {
        $("einr-titel").textContent = "Keine Mitteilungen möglich";
        box.appendChild(el("p", null, g.ios ? "Bitte iOS auf Version 16.4 oder neuer aktualisieren und die Seite in Safari öffnen." :
          "Dieser Browser kann keine Mitteilungen. Bitte Chrome (Android) oder Safari (iPhone) nutzen."));
      } else if (st === "aus") {
        $("einr-titel").textContent = "Mitteilungen ausgeschaltet";
        box.appendChild(el("p", null, "Du hast Mitteilungen für dich ausgeschaltet. Einschalten unter „Mein Bereich“."));
      } else {
        $("einr-titel").textContent = "Mitteilungen einschalten";
        var nr = 1;
        if (installAufforderung && !g.standalone) {
          box.appendChild(schritt(nr++, ["Mappe als App auf den Startbildschirm legen (freiwillig, aber praktisch)."]));
          var inst = el("button", "knopf leise", "Zum Startbildschirm");
          inst.type = "button";
          inst.addEventListener("click", function () {
            var p = installAufforderung;
            installAufforderung = null;
            p.prompt();
            Promise.resolve(p.userChoice).then(function () { einrichtungZeigen(true); });
          });
          box.appendChild(inst);
        }
        box.appendChild(schritt(nr, ["Auf ", fett("„Mitteilungen erlauben“"), " tippen und im Fenster ", fett("„Erlauben“"), " wählen."]));
        var k = el("button", "knopf", "Mitteilungen erlauben");
        k.type = "button";
        k.addEventListener("click", mitteilungenErlauben);
        box.appendChild(k);
        if (g.android) box.appendChild(el("div", "trenn", "Auf Android geht das auch direkt im Browser."));
      }
      if (z.seite !== "einrichtung") zeige("einrichtung", ohneVerlauf ? null : {});
    });
  }

  function testMitteilung() {
    rufe("push_test").then(function (a) {
      if (!a.ok) { toast(a.daten.fehler || "Test hat nicht geklappt."); return; }
      if (!a.daten.geraete) toast("Auf keinem Gerät sind Mitteilungen eingerichtet.");
      else if (a.daten.gesendet) toast("Test-Mitteilung an " + a.daten.gesendet + " Gerät(e) geschickt.");
      else toast("Test-Mitteilung kam nicht durch. Bitte Mitteilungen neu einrichten.");
    }).catch(function (e) { if (!e.abgemeldet) toast(e.message); });
  }

  // ---------------- Auftrag ----------------
  function auftragOeffnen(id, ohneVerlauf, nachErfolg) {
    return rufe("auftrag", { id: id }).then(function (a) {
      if (!a.ok) { toast(a.daten.fehler || "Auftrag nicht gefunden."); listeLaden(true); return; }
      if (nachErfolg) nachErfolg();
      var gleicher = z.seite === "auftrag" && z.auftrag && z.auftrag.id === id;
      z.auftrag = a.daten.auftrag;
      if (a.daten.heute) z.heute = a.daten.heute;
      alsGesehen(z.auftrag.id, (z.auftrag.version || 0) + "|" + (a.daten.verlauf || []).filter(function (v) { return v.art === "kommentar"; }).length);
      auftragZeichnen(a.daten.verlauf || []);
      if (!gleicher) zeige("auftrag", ohneVerlauf ? null : { id: id });
      else kopfSetzen();
    }).catch(function (e) { if (!e.abgemeldet) toast(e.message); });
  }

  function auftragNeuLaden() {
    if (z.auftrag && z.seite === "auftrag") return auftragOeffnen(z.auftrag.id, true);
    return Promise.resolve();
  }

  function datumFeld(wert, beschriftung) {
    var f = el("div", "feld");
    var l = el("label", null, beschriftung);
    var i = el("input");
    i.type = "date";
    datumGrenzen(i);
    i.value = wert || "";
    f.appendChild(l);
    f.appendChild(i);
    return { feld: f, input: i };
  }
  function knopf(text, klasse, klick) {
    var b = el("button", "knopf" + (klasse ? " " + klasse : ""), text);
    b.type = "button";
    b.addEventListener("click", klick);
    return b;
  }

  // Aktion ausführen, Ergebnis melden, Auftrag + Liste neu laden
  function aktion(name, daten, erfolg, danach, ohneLaden) {
    if (z.beschaeftigt) return Promise.resolve(null);
    z.beschaeftigt = true;
    document.querySelectorAll("#s-auftrag button, #s-formular button").forEach(function (b) { b.disabled = true; });
    return rufe(name, daten).then(function (a) {
      if (a.ok) { if (erfolg) toast(erfolg); return a; }
      toast(a.daten.fehler || ("Hat nicht geklappt (Fehler " + a.status + ")."));
      return null;
    }).catch(function (e) {
      if (!e.abgemeldet) toast(e.message);
      return null;
    }).then(function (erg) {
      z.beschaeftigt = false;
      document.querySelectorAll("#s-auftrag button, #s-formular button").forEach(function (b) { b.disabled = false; });
      if (z.sitzung) {
        if (!ohneLaden || !erg) listeLaden(true);
        if (danach) danach(erg); else auftragNeuLaden();
      }
      return erg;
    });
  }

  function auftragZeichnen(verlauf) {
    var a = z.auftrag;
    var ich = meineId();
    var chef = ichBinChef();

    // Pillen
    var p = $("a-pillen");
    p.textContent = "";
    if (a.archiviert_am) p.appendChild(el("span", "pill p-grau", "archiviert"));
    if (a.status === "frei") p.appendChild(el("span", "pill p-blau", "noch frei"));
    if (a.status === "frei" && a.zugewiesen_an) {
      p.appendChild(el("span", "pill p-zu", a.zugewiesen_an === ich ? "Dir zugewiesen – bitte Termin eintragen"
        : (a.zugewiesen_name || nameVon(a.zugewiesen_an)) + " zugewiesen" + (a.zugewiesen_von_name ? " (von " + a.zugewiesen_von_name + ")" : "")));
    }
    if (a.status === "dran") {
      p.appendChild(el("span", "pill p-gelb", a.dran_konto === ich ? "Du bist dran" : a.dran_name + " ist dran"));
      p.appendChild(el("span", "pill p-grau", termineKurz(a)));
    }
    if (a.status === "erledigt") p.appendChild(el("span", "pill p-gruen", "erledigt " + kurzText(zeitpunktTag(a.erledigt_am)) + (a.erledigt_name ? " · " + a.erledigt_name : "")));
    var fp = fristPille(a, true);
    if (fp) p.appendChild(fp);
    if (!a.frist && a.status !== "erledigt") p.appendChild(el("span", "pill p-grau", "ohne Frist"));

    // Termine und Beteiligte ausgeschrieben
    var det = $("a-details");
    det.textContent = "";
    var tl = termineVon(a);
    var namen = (a.beteiligte || []).map(function (b) { return b.name; });
    if (a.status !== "frei" && (tl.length > 1 || namen.length || a.weitere_personen)) {
      var tu = el("div", "termin-uebersicht");
      if (tl.length) {
        tu.appendChild(el("b", "klein", tl.length === 1 ? "Termin" : tl.length + " Termine"));
        var ul = el("ul");
        tl.forEach(function (t) { ul.appendChild(el("li", null, zeitraumText(t.von, t.bis))); });
        tu.appendChild(ul);
      }
      var wer = [a.dran_name ? a.dran_name + " (verantwortlich)" : ""].concat(namen).filter(Boolean);
      if (namen.length || a.weitere_personen) {
        tu.appendChild(el("div", "klein", "Dabei: " + wer.join(", ") + (a.weitere_personen ? " · weitere: " + a.weitere_personen : "")));
      }
      det.appendChild(tu);
    }

    $("a-beschreibung").textContent = a.beschreibung || "";
    $("a-beschreibung").classList.toggle("versteckt", !a.beschreibung);

    // Knöpfe je Recht
    var box = $("a-aktionen");
    box.textContent = "";
    var aktiv = !a.archiviert_am;
    var meins = a.status === "dran" && a.dran_konto === ich;

    var fremdZu = a.status === "frei" && a.zugewiesen_an && a.zugewiesen_an !== ich && !chef;
    if (aktiv && fremdZu) {
      box.appendChild(el("p", "hinweis-box", "Dieser Auftrag ist " + (a.zugewiesen_name || nameVon(a.zugewiesen_an)) +
        " zugewiesen. Nur diese Person (oder ein Chef) trägt den Termin ein."));
    }
    if (aktiv && a.status === "frei" && !fremdZu) {
      var auf = el("div", "aufklapp");
      auf.appendChild(el("b", null, a.zugewiesen_an === ich ? "Dir zugewiesen – wann machst du es?" : "Wann machst du es?"));
      var tbox = el("div", "stapel-eng"), dbox = el("div", "stapel-eng");
      auf.appendChild(tbox); auf.appendChild(dbox);
      var te = terminEditor(tbox, [{ von: z.heute, bis: z.heute }], null, null);
      var de = dabeiEditor(dbox, [], "", ich);
      var we = null;
      var los = knopf("Ich übernehme das", "", function () {
        var g = te.lesen();
        if (g.fehler) { toast(g.fehler); return; }
        var dd = de.lesen();
        var fuer = we ? we.lesen() : ich;
        if (fuer && fuer !== ich) {
          aktion("zuteilen", { id: a.id, fuer: fuer, termine: g.termine, beteiligte: dd.beteiligte, weitere: dd.weitere }, "Für " + nameVon(fuer) + " eingeplant.");
        } else {
          aktion("uebernehmen", { id: a.id, termine: g.termine, beteiligte: dd.beteiligte, weitere: dd.weitere }, "Übernommen – alle wissen jetzt Bescheid.");
        }
      });
      if (chef) {
        var wbox = el("div", "stapel-eng");
        auf.insertBefore(wbox, dbox);
        we = werEditor(wbox, ich, function (fuer) {
          var alt = de.lesen();
          de = dabeiEditor(dbox, alt.beteiligte.filter(function (x) { return x !== fuer; }), alt.weitere, fuer);
          los.textContent = fuer && fuer !== ich ? "Für " + nameVon(fuer) + " einplanen" : "Ich übernehme das";
        });
      }
      auf.appendChild(los);
      box.appendChild(auf);
      box.appendChild(knopf("Ist schon erledigt", "leise", function () {
        if (confirm("Diesen Auftrag als erledigt melden? Er wird dir zugeordnet.")) aktion("erledigt", { id: a.id }, "Als erledigt gemeldet.");
      }));
    }
    // Zuweisen ohne Termin: frei + noch nicht zugewiesen -> jeder; schon zugewiesen -> Chef, Zuweisender, Zugewiesener
    if (aktiv && a.status === "frei") {
      var darfZu = !a.zugewiesen_an || chef || a.zugewiesen_von === ich || a.zugewiesen_an === ich;
      if (darfZu) box.appendChild(aufklappKnopf(a.zugewiesen_an ? "Zuweisung ändern/aufheben" : "Jemandem zuweisen", function (inhalt) {
        var zb = el("div", "stapel-eng");
        inhalt.appendChild(zb);
        var sel = personenAuswahl(zb, "Zuweisen an", a.zugewiesen_an || "", false);
        inhalt.appendChild(el("p", "leise klein", "Die Person bekommt eine Mitteilung und trägt den Termin selbst ein."));
        inhalt.appendChild(knopf("Zuweisen", "", function () {
          if (!sel.value) { toast("Bitte eine Person wählen."); return; }
          aktion("zuweisen", { id: a.id, an: sel.value }, "Zugewiesen an " + (sel.value === ich ? "dich" : nameVon(sel.value)) + ".");
        }));
        if (a.zugewiesen_an) inhalt.appendChild(knopf("Zuweisung aufheben", "leise", function () {
          aktion("zuweisen", { id: a.id, an: null }, "Zuweisung aufgehoben.");
        }));
      }));
    }

    var mkA = aktiv ? mitmachenKnopf(a, false) : null;
    if (mkA) box.appendChild(mkA);

    if (aktiv && a.status === "dran" && (meins || chef)) {
      var reihe = el("div", "knopf-reihe");
      reihe.appendChild(knopf("Abgeben", "leise", function () {
        if (confirm(meins ? "Auftrag abgeben? Er ist dann wieder frei." : "Auftrag für " + a.dran_name + " abgeben? Er ist dann wieder frei.")) {
          aktion("abgeben", { id: a.id }, "Abgegeben – der Auftrag ist wieder frei.");
        }
      }));
      reihe.appendChild(knopf("✓ Erledigt", "", function () {
        aktion("erledigt", { id: a.id }, "Erledigt – danke!");
      }));
      box.appendChild(reihe);
      box.appendChild(aufklappKnopf("Termine ändern", function (inhalt) {
        var tb = el("div", "stapel-eng");
        inhalt.appendChild(tb);
        var te2 = terminEditor(tb, termineVon(a), null, null);
        inhalt.appendChild(knopf("Termine speichern", "", function () {
          var g = te2.lesen();
          if (g.fehler) { toast(g.fehler); return; }
          aktion("plan", { id: a.id, termine: g.termine }, "Termine gespeichert.");
        }));
      }));
      if (chef) box.appendChild(aufklappKnopf("Verantwortlich ändern", function (inhalt) {
        var vb = el("div", "stapel-eng");
        inhalt.appendChild(vb);
        var ve = werEditor(vb, a.dran_konto, null, null);
        if (a.dran_konto !== meineId() && ![].slice.call(ve.auswahl.options).some(function (o) { return o.value === a.dran_konto; })) {
          var alt = el("option", null, a.dran_name + " (bisher)");
          alt.value = a.dran_konto;
          ve.auswahl.appendChild(alt);
        }
        ve.auswahl.value = a.dran_konto;
        inhalt.appendChild(el("p", "leise klein", "Der bisherige Verantwortliche wird nicht automatisch „dabei“."));
        inhalt.appendChild(knopf("Verantwortlich speichern", "", function () {
          var fuer = ve.lesen();
          if (fuer === a.dran_konto) { toast("Das ist schon der Verantwortliche."); return; }
          aktion("verantwortlich", { id: a.id, fuer: fuer }, "Verantwortlich ist jetzt " + nameVon(fuer) + ".");
        }));
      }));
      box.appendChild(aufklappKnopf("Wer ist dabei? ändern", function (inhalt) {
        var db = el("div", "stapel-eng");
        inhalt.appendChild(db);
        var de2 = dabeiEditor(db, (a.beteiligte || []).map(function (b) { return b.id; }), a.weitere_personen || "", a.dran_konto);
        inhalt.appendChild(knopf("Speichern", "", function () {
          var dd = de2.lesen();
          aktion("beteiligte", { id: a.id, beteiligte: dd.beteiligte, weitere: dd.weitere }, "Gespeichert.");
        }));
      }));
    }

    var ersteller = !!a.angelegt_von && a.angelegt_von === ich;
    if (!chef && ersteller && aktiv && a.status !== "erledigt") {
      box.appendChild(knopf("Bearbeiten", "leise", function () { formularZeigen(a); }));   // eigener Auftrag (z. B. Tippfehler)
    }
    if (aktiv && a.status !== "erledigt" && (meins || chef || ersteller)) {
      box.appendChild(aufklappKnopf(a.frist ? "Frist ändern" : "Frist setzen", function (inhalt) {
        var fr = datumFeld(a.frist, "Frist");
        inhalt.appendChild(fr.feld);
        inhalt.appendChild(knopf("Frist speichern", "", function () {
          if (!fr.input.value) { toast("Bitte ein Datum wählen."); return; }
          aktion("frist", { id: a.id, frist: fr.input.value }, "Frist gespeichert.");
        }));
        if (a.frist) inhalt.appendChild(knopf("Frist entfernen", "leise", function () {
          aktion("frist", { id: a.id, frist: null }, "Frist entfernt.");
        }));
      }));
    }

    if (chef) {
      if (aktiv) box.appendChild(knopf("Bearbeiten", "leise", function () { formularZeigen(a); }));
      if (aktiv && a.status === "erledigt") box.appendChild(knopf("Wieder öffnen", "leise", function () {
        if (confirm("Auftrag wieder öffnen? Er ist danach frei.")) aktion("wieder_offen", { id: a.id }, "Wieder geöffnet.");
      }));
      if (aktiv) box.appendChild(knopf("Archivieren", "gefahr", function () {
        if (confirm("Auftrag archivieren? Er verschwindet aus der Mappe, bleibt aber im Archiv (nur für Chef).")) {
          aktion("archivieren", { id: a.id }, "Archiviert.", function () { zurueck(); });
        }
      }));
      else box.appendChild(knopf("Zurückholen", "", function () { aktion("zurueckholen", { id: a.id }, "Zurückgeholt."); }));
    }
    box.classList.toggle("versteckt", !box.childNodes.length);

    // Verlauf
    var vl = $("a-verlauf");
    vl.textContent = "";
    verlauf.forEach(function (v) {
      var wer = v.name || (v.art === "erinnerung" ? "Erinnerung" : "Unbekannt");
      if (v.art === "kommentar") {
        var kom = el("div", "kom");
        kom.appendChild(avatar(wer));
        var blase = el("div", "blase");
        blase.appendChild(el("div", "wer", wer + " · " + zeitpunktText(v.am)));
        blase.appendChild(document.createTextNode(v.text || ""));
        kom.appendChild(blase);
        vl.appendChild(kom);
      } else {
        vl.appendChild(el("div", "ereignis", zeitpunktText(v.am) + " · " + ereignisText(v, wer)));
      }
    });
    if (!verlauf.length) vl.appendChild(el("div", "ereignis", "Noch nichts passiert."));
    $("a-kommentar-box").classList.toggle("versteckt", !aktiv);
    $("a-kommentar").value = $("a-kommentar").dataset.auftrag === String(a.id) ? $("a-kommentar").value : "";
    $("a-kommentar").dataset.auftrag = String(a.id);
  }

  function ereignisText(v, wer) {
    var t = v.text ? " (" + v.text + ")" : "";
    switch (v.art) {
      case "angelegt": return wer + " hat den Auftrag angelegt" + t;
      case "bearbeitet": return wer + " hat den Auftrag bearbeitet";
      case "uebernommen": return /^von .+ zugeteilt/.test(v.text || "") ? v.text : wer + " hat übernommen" + (v.text ? " – " + v.text : "");
      case "abgegeben": return wer + " hat abgegeben" + t;
      case "erledigt": return wer + " hat erledigt ✓" + t;
      case "wieder_offen": return wer + " hat wieder geöffnet";
      case "frist": return wer + ": " + (v.text || "Frist geändert");
      case "plan": return /^ist (nicht mehr )?dabei$/.test(v.text || "") ? wer + " " + v.text : wer + ": " + (v.text || "Termine geändert");
      case "archiviert": return wer + " hat archiviert";
      case "zurueckgeholt": return wer + " hat aus dem Archiv zurückgeholt";
      case "erinnerung": return v.text || "Erinnerung verschickt";
      default: return wer + ": " + (v.text || v.art);
    }
  }

  function aufklappKnopf(text, fuellen) {
    var huelle = el("div", "stapel-eng");
    var inhalt = el("div", "aufklapp versteckt");
    var b = knopf(text, "leise", function () {
      if (!inhalt.childNodes.length) fuellen(inhalt);
      inhalt.classList.toggle("versteckt");
    });
    huelle.appendChild(b);
    huelle.appendChild(inhalt);
    return huelle;
  }

  function kommentarSenden() {
    var t = $("a-kommentar").value.trim();
    if (!z.auftrag) return;
    if (!t) { toast("Bitte erst etwas schreiben."); $("a-kommentar").focus(); return; }
    if (t.length > 1000) { toast("Höchstens 1000 Zeichen."); return; }
    aktion("kommentar", { id: z.auftrag.id, text: t }, null).then(function (a) {
      if (a) $("a-kommentar").value = "";
    });
  }

  // ---------------- Formular ----------------
  function formularZeigen(a, tag, ohneVerlauf) {
    z.formularId = a ? a.id : null;
    // "Ich mache es selbst" nur beim Anlegen; aus dem Blatt mit dem Tag vorbelegt
    $("f-selbst-box").classList.toggle("versteckt", !!a);
    $("f-selbst").checked = !a && !!tag;
    ["f-von", "f-bis", "f-frist"].forEach(function (id) { datumGrenzen($(id)); });
    $("f-von").value = tag || z.heute;
    $("f-bis").value = tag || z.heute;
    $("f-selbst-zeit").classList.toggle("versteckt", !$("f-selbst").checked);
    $("f-zuweisen-box").classList.toggle("versteckt", !!a);
    personenOptionen($("f-zuweisen"), "", true);
    z.formularVersion = a ? a.version : null;
    $("f-ort").value = a ? a.ort : "";
    $("f-titel").value = a ? a.titel : "";
    $("f-beschreibung").value = a ? (a.beschreibung || "") : "";
    $("f-frist").value = a && a.frist ? a.frist : "";
    $("f-speichern").textContent = a ? "Speichern" : "Auftrag anlegen";
    meldung("f-meldung", "");
    zeige("formular", ohneVerlauf ? null : {});
    if (!a) $("f-ort").focus();
  }

  function formularSpeichern() {
    var daten = {
      ort: $("f-ort").value.trim(),
      titel: $("f-titel").value.trim(),
      beschreibung: $("f-beschreibung").value,
      frist: $("f-frist").value || null
    };
    if (!daten.ort) { meldung("f-meldung", "Bitte einen Ort angeben."); return; }
    if (!daten.titel) { meldung("f-meldung", "Bitte angeben, was zu tun ist."); return; }
    var neu = !z.formularId;
    var selbst = neu && $("f-selbst").checked;
    var zuAn = neu && !selbst ? $("f-zuweisen").value : "";   // "Ich mache es selbst" hat Vorrang
    var von = $("f-von").value, bis = $("f-bis").value;
    if (selbst) {
      if (!von || !bis || bis < von) { meldung("f-meldung", "„Ich mache es selbst“: bitte einen gültigen Zeitraum wählen (Bis nicht vor Von)."); return; }
      if (bis > plusTage(von, 60)) { meldung("f-meldung", "Der Zeitraum darf höchstens 60 Tage lang sein."); return; }
    }
    meldung("f-meldung", "");
    if (!neu) { daten.id = z.formularId; daten.version = z.formularVersion; }
    aktion(neu ? "anlegen" : "aendern", daten, neu ? (selbst || zuAn ? null : "Auftrag angelegt.") : "Gespeichert.", function (erg) {
      if (!erg) return;
      if (selbst && erg.daten && erg.daten.id) {
        // gleich für mich einplanen; scheitert das, bleibt der Auftrag frei
        rufe("uebernehmen", { id: erg.daten.id, termine: [{ von: von, bis: bis }] }).then(function (u) {
          if (u.ok) toast("Auftrag angelegt und für dich eingeplant.");
          else toast("Auftrag angelegt, aber das Einplanen hat nicht geklappt (" + (u.daten.fehler || u.status) + "). Er ist noch frei.");
        }, function (e) {
          toast("Auftrag angelegt, aber das Einplanen hat nicht geklappt (" + e.message + "). Er ist noch frei.");
        }).then(function () { listeLaden(true); });   // erst nach anlegen + uebernehmen einmal neu laden
      }
      if (zuAn && erg.daten && erg.daten.id) {
        rufe("zuweisen", { id: erg.daten.id, an: zuAn }).then(function (u) {
          if (u.ok) toast("Auftrag angelegt und " + (zuAn === meineId() ? "dir" : nameVon(zuAn)) + " zugewiesen.");
          else toast("Auftrag angelegt, aber das Zuweisen hat nicht geklappt (" + (u.daten.fehler || u.status) + ").");
        }, function (e) {
          toast("Auftrag angelegt, aber das Zuweisen hat nicht geklappt (" + e.message + ").");
        }).then(function () { listeLaden(true); });
      }
      // zurück dorthin, woher das Formular kam (neu: Mappe, bearbeiten: Auftrag – wird dabei frisch geladen)
      if (history.state && history.state.mappe === "formular") history.back();
      else if (neu) zeigeMappe();
      else auftragOeffnen(z.formularId, true);
    }, selbst || !!zuAn);
  }

  // ---------------- Mein Bereich ----------------
  function ichZeigen(ohneVerlauf) {
    if (!z.ich) return;
    var k = z.ich.konto;
    $("ich-avatar").textContent = kuerzel(k.name);
    $("ich-name").textContent = k.name;
    $("ich-rolle").textContent = k.rolle === "chef" ? "Chef" : "Mitarbeiter";
    $("ich-anmeldename").textContent = k.anmeldename;
    $("ich-push-an").checked = !!k.push_an;
    $("ich-chef").classList.toggle("versteckt", k.rolle !== "chef");
    if (z.seite !== "ich") zeige("ich", ohneVerlauf ? null : {});
    pushStatusErmitteln().then(function (st) {
      var t = {
        ok: "Auf diesem Gerät kommen Mitteilungen an.",
        installieren: "Auf dem iPhone kommen Mitteilungen nur über das Symbol auf dem Home-Bildschirm.",
        erlauben: "Auf diesem Gerät sind Mitteilungen noch nicht erlaubt.",
        kein_abo: "Auf diesem Gerät sind Mitteilungen noch nicht eingerichtet.",
        verweigert: "Mitteilungen sind in den Einstellungen blockiert.",
        geht_nicht: "Dieser Browser kann keine Mitteilungen.",
        aus: "Du hast Mitteilungen ausgeschaltet."
      }[st] || "";
      $("ich-push-status").textContent = t + " Geräte mit Mitteilungen: " + (z.ich.geraete || 0) + ".";
      $("ich-einrichten").classList.toggle("versteckt", st === "ok" || st === "aus");
    });
  }

  function pushAnUmschalten() {
    var an = $("ich-push-an").checked;
    rufe("push_an", { an: an }).then(function (a) {
      if (!a.ok) { toast(a.daten.fehler || "Hat nicht geklappt."); $("ich-push-an").checked = !an; return; }
      z.ich.konto.push_an = an;
      toast(an ? "Mitteilungen sind an." : "Mitteilungen sind aus.");
      pushPruefen(false).then(function () { ichZeigen(true); });
    }).catch(function (e) { $("ich-push-an").checked = !an; if (!e.abgemeldet) toast(e.message); });
  }

  function abmelden(alle) {
    if (alle && !confirm("Auf ALLEN Geräten abmelden? Mitteilungen gehen dann an kein Gerät mehr.")) return;
    aktuellesAbo().then(function (sub) {
      var schritte = Promise.resolve();
      if (sub && !alle) schritte = rufe("push_abo_weg", { endpoint: sub.endpoint }).then(function (a) {
        if (!a.ok) toast("Hinweis: Mitteilungen für dieses Gerät konnten nicht abgemeldet werden (" + (a.daten.fehler || a.status) + ").");
      }, function (e) {
        toast("Hinweis: Mitteilungen für dieses Gerät konnten nicht abgemeldet werden (" + (e && e.message ? e.message : "Fehler") + ").");
      });
      return schritte.then(function () { return rufe(alle ? "alle_abmelden" : "abmelden"); }).then(function () {
        if (sub) return sub.unsubscribe().catch(function () {});
      });
    }).catch(function () { /* trotzdem lokal abmelden */ }).then(function () {
      lokalAbmelden(alle ? "Du bist auf allen Geräten abgemeldet." : "Du bist abgemeldet.");
    });
  }

  // ---------------- Leute (Chef) ----------------
  var personOffen = null;
  function leuteZeigen(ohneVerlauf) {
    $("link-box").classList.add("versteckt");
    zeige("leute", ohneVerlauf ? null : {});
    leuteLaden();
  }

  function leuteLaden() {
    return rufe("leute").then(function (a) {
      if (!a.ok) { toast(a.daten.fehler || "Konnte Leute nicht laden."); return; }
      z.leute = a.daten.leute || [];
      leuteZeichnen(z.leute);
      protokollZeichnen(a.daten.protokoll || []);
      var e = a.daten.einstellungen || {};
      $("e-anlegen").checked = e.mitglieder_anlegen === "ja";
      $("e-push").value = e.push_modus || "nur_chef";
      $("e-erinnerung").value = e.erinnerung_an || "dran_und_chef";
    }).catch(function (e) { if (!e.abgemeldet) toast(e.message); });
  }

  function personInfo(p) {
    if (p.status === "gesperrt") return "gesperrt";
    if (p.status === "eingeladen") return p.link ? "eingeladen · Link gültig bis " + kurzText(zeitpunktTag(p.link.gueltig_bis)) : "eingeladen · Link abgelaufen oder zurückgezogen";
    var t = "aktiv · Mitteilungen " + (p.push_an ? "an" : "aus") + " · Geräte: " + p.geraete;
    if (p.gesperrt_bis) t += " · Anmeldung gesperrt bis " + zeitpunktText(p.gesperrt_bis).slice(-5);
    if (p.link && p.link.art === "passwort") t += " · Link für neues Passwort offen";
    return t;
  }

  function leuteZeichnen(leute) {
    var box = $("leute-liste");
    box.textContent = "";
    var ichSelbst = leute.filter(function (x) { return x.id === meineId(); })[0];
    var binInhaber = !!(ichSelbst && ichSelbst.inhaber);
    leute.forEach(function (p) {
      var karteP = el("div", "person");
      var kopf = el("div", "person-kopf");
      var n = el("span", "person-name");
      n.appendChild(avatar(p.name));
      var nt = el("span");
      nt.appendChild(el("b", null, p.name));
      nt.appendChild(el("span", "leise klein", " · " + (p.anmeldename || "wählt Anmeldenamen beim Beitreten")));
      n.appendChild(nt);
      kopf.appendChild(n);
      kopf.appendChild(el("span", "r klein leise", p.inhaber ? "Chef (Inhaber)" : p.rolle === "chef" ? "Chef" : "Mitarbeiter"));
      karteP.appendChild(kopf);
      karteP.appendChild(el("div", "person-info", personInfo(p)));
      var akt = el("div", "person-aktionen" + (personOffen === p.id ? "" : " versteckt"));
      var selbst = p.id === meineId();
      // Inhaber verwaltet niemand; andere Chefs nur der Inhaber (prüft auch der Server)
      var darf = !p.inhaber && (p.rolle !== "chef" || binInhaber);
      if (!darf) {
        akt.appendChild(el("div", "leise klein", selbst ? "Das bist du." : p.inhaber ? "Inhaber der Mappe – kann nicht verwaltet werden." : "Andere Chefs verwaltet nur der Inhaber."));
      } else if (p.status === "eingeladen") {
        akt.appendChild(knopf("Neuen Einladungslink erzeugen", "", function () { linkNeu(p); }));
        if (p.link) akt.appendChild(knopf("Einladung zurückziehen", "leise", function () { personAktion("link_zurueckziehen", p, "Einladung zurückgezogen."); }));
      }
      if (darf && p.status === "aktiv") {
        akt.appendChild(knopf("Link für neues Passwort", "leise", function () { linkNeu(p); }));
        if (p.link) akt.appendChild(knopf("Link für neues Passwort zurückziehen", "leise", function () { personAktion("link_zurueckziehen", p, "Link zurückgezogen."); }));
        if (p.rolle === "chef" && !selbst) akt.appendChild(knopf("Chef-Recht entziehen", "leise", function () {
          if (confirm(p.name + " das Chef-Recht entziehen?")) personAktion("rolle", p, "Ist jetzt Mitarbeiter.", { rolle: "mitglied" });
        }));
        if (p.rolle !== "chef" && binInhaber) akt.appendChild(knopf("Zum Chef machen", "leise", function () {
          if (confirm(p.name + " zum Chef machen? Darf dann einladen, sperren und alle Aufträge ändern.")) personAktion("rolle", p, "Ist jetzt Chef.", { rolle: "chef" });
        }));
      }
      if (darf && p.status !== "gesperrt" && !selbst) akt.appendChild(knopf("Sperren", "gefahr", function () {
        if (confirm(p.name + " sperren? Die Person ist sofort draußen, auf allen Geräten.")) personAktion("sperren", p, "Gesperrt.");
      }));
      if (darf && p.status === "gesperrt") akt.appendChild(knopf("Entsperren", "", function () { personAktion("entsperren", p, "Entsperrt."); }));
      if (!akt.childNodes.length) akt.appendChild(el("div", "leise klein", "Das bist du."));
      karteP.appendChild(akt);
      kopf.addEventListener("click", function () {
        personOffen = personOffen === p.id ? null : p.id;
        akt.classList.toggle("versteckt", personOffen !== p.id);
      });
      box.appendChild(karteP);
    });
  }

  var PROTOKOLL = {
    einladung: "Einladungslink für", passwort_link: "Link für neues Passwort für", link_zurueckgezogen: "Link zurückgezogen für",
    gesperrt: "gesperrt:", entsperrt: "entsperrt:", rolle: "Rolle geändert für", chef_eingerichtet: "Chef eingerichtet:",
    notfall_link: "Notfall-Link für"
  };
  function protokollZeichnen(liste) {
    var box = $("protokoll");
    box.textContent = "";
    if (!liste.length) { box.appendChild(el("div", "leise", "Noch keine Einträge.")); return; }
    liste.forEach(function (x) {
      var wer = x.von || "Koordinator (SQL)";
      var t = zeitpunktText(x.am) + " · " + wer + ": " + (PROTOKOLL[x.art] || x.art) + " " + (x.fuer || "–") +
        (x.art === "rolle" && x.text ? " (" + (x.text === "chef" ? "Chef" : "Mitarbeiter") + ")" : "");
      box.appendChild(el("div", "ereignis", t));
    });
  }

  function personAktion(name, p, erfolg, extra) {
    rufe(name, Object.assign({ ziel: p.id }, extra || {})).then(function (a) {
      toast(a.ok ? erfolg : (a.daten.fehler || "Hat nicht geklappt."));
      leuteLaden();
    }).catch(function (e) { if (!e.abgemeldet) toast(e.message); });
  }

  function linkNeu(p) {
    rufe("passwort_link", { ziel: p.id }).then(function (a) {
      if (!a.ok) { toast(a.daten.fehler || "Hat nicht geklappt."); return; }
      linkZeigen(a.daten, "");
      leuteLaden();
    }).catch(function (e) { if (!e.abgemeldet) toast(e.message); });
  }

  function telefonFuerWhatsapp(roh) {
    var t = String(roh || "").replace(/[^\d+]/g, "");
    if (!t) return "";
    if (t.indexOf("+") === 0) t = t.slice(1);
    else if (t.indexOf("00") === 0) t = t.slice(2);
    else if (t.indexOf("0") === 0) t = "49" + t.slice(1);
    return /^\d{8,15}$/.test(t) ? t : "";
  }

  function linkZeigen(d, nummer) {
    var link = SEITE + "#e=" + d.token;
    var pw = d.art === "passwort";
    $("link-titel").textContent = (pw ? "Link für neues Passwort – " : "Einladung für ") + d.name;
    $("link-text").value = link;
    $("link-info").textContent = (d.anmeldename ? "Anmeldename: " + d.anmeldename : "Anmeldename wählt " + vorname(d.name) + " selbst") +
      " · gilt 7 Tage und nur einmal. Der Link wird nur jetzt angezeigt.";
    var text = pw
      ? "Hallo " + vorname(d.name) + ", hier dein Link für ein neues Passwort in der Bayrak Auftragsmappe: " + link + " (Anmeldename: " + d.anmeldename + ", gilt 7 Tage und nur einmal)."
      : "Hallo " + vorname(d.name) + ", hier ist deine Einladung zur Bayrak Auftragsmappe: " + link +
        " – Deinen Anmeldenamen wählst du beim Öffnen selbst. Der Link gilt 7 Tage und nur einmal. Auf dem iPhone bitte in Safari öffnen.";
    var nr = telefonFuerWhatsapp(nummer);
    $("link-whatsapp").href = "https://wa.me/" + nr + "?text=" + encodeURIComponent(text);
    $("link-box").dataset.text = text;
    $("link-box").classList.remove("versteckt");
    $("link-box").scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function kopieren(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (ok, fehler) {
      var t = el("textarea");
      t.value = text;
      document.body.appendChild(t);
      t.select();
      try { document.execCommand("copy") ? ok() : fehler(new Error("kopieren")); } catch (e) { fehler(e); }
      document.body.removeChild(t);
    });
  }

  function einladen() {
    var name = $("n-name").value.trim();
    if (name.length < 2) { meldung("n-meldung", "Bitte einen Namen eingeben."); return; }
    meldung("n-meldung", "");
    $("n-knopf").disabled = true;
    rufe("einladen", { name: name }).then(function (a) {
      if (!a.ok) { meldung("n-meldung", a.daten.fehler || "Hat nicht geklappt."); return; }
      linkZeigen(a.daten, $("n-nummer").value);
      $("n-name").value = ""; $("n-nummer").value = "";
      leuteLaden();
    }).catch(function (e) { if (!e.abgemeldet) meldung("n-meldung", e.message); }).then(function () { $("n-knopf").disabled = false; });
  }

  function einstellungSetzen(schluessel, wert, zurueck) {
    rufe("einstellung", { schluessel: schluessel, wert: wert }).then(function (a) {
      if (!a.ok) { toast(a.daten.fehler || "Hat nicht geklappt."); zurueck(); return; }
      toast("Gespeichert.");
      if (schluessel === "mitglieder_anlegen") listeLaden(true);
    }).catch(function (e) { zurueck(); if (!e.abgemeldet) toast(e.message); });
  }

  // ---------------- Archiv (Chef) ----------------
  function archivZeigen(ohneVerlauf) {
    zeige("archiv", ohneVerlauf ? null : {});
    var box = $("archiv-liste");
    box.textContent = "";
    rufe("liste", { archiv: true }).then(function (a) {
      if (!a.ok) { toast(a.daten.fehler || "Archiv konnte nicht geladen werden."); return; }
      var l = (a.daten.auftraege || []).sort(function (x, y) { return String(y.archiviert_am).localeCompare(String(x.archiviert_am)); });
      if (!l.length) { box.appendChild(el("div", "leer", "Das Archiv ist leer.")); return; }
      l.forEach(function (x) {
        var k = karte(x);
        k.querySelector(".meta").appendChild(el("span", "pill p-grau", "archiviert " + kurzText(zeitpunktTag(x.archiviert_am))));
        box.appendChild(k);
      });
    }).catch(function (e) { if (!e.abgemeldet) toast(e.message); });
  }

  // ---------------- Start ----------------
  function linkLesen() {
    var roh = (location.hash || "").replace(/^#/, "");
    var m = /^e=([A-Za-z0-9_-]{40,64})$/.exec(roh);
    if (m) {
      z.einladung = m[1];
      ssSetzen(K_EINLADUNG, m[1]);
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* egal */ }
      return;
    }
    var a = /^a=(\d{1,12})$/.exec(roh);
    if (a) {
      z.oeffneId = parseInt(a[1], 10);
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* egal */ }
    }
    if (!z.einladung) z.einladung = ssLesen(K_EINLADUNG);
  }

  function start() {
    linkLesen();
    if (z.einladung) { einladungStarten(); return; }
    if (z.sitzung) { mappeStarten(); return; }
    anmeldenZeigen();
  }

  function swStarten() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("sw.js?v=1").catch(function () { /* ohne SW geht es auch */ });
    navigator.serviceWorker.addEventListener("message", function (ev) {
      var d = ev.data || {};
      if (d.oeffne && z.sitzung) { badgeLoeschen(); auftragOeffnen(d.oeffne); }
      if (d.neu && z.sitzung) { listeLaden(true); auftragNeuLaden(); }
    });
  }

  // ---------------- Ereignisse ----------------
  function verbinden() {
    $("zurueck").addEventListener("click", zurueck);
    $("leiste-push-weg").addEventListener("click", function () { z.leisteWeg = true; pushLeiste(); });
    $("kopf-ich").addEventListener("click", function () { ichZeigen(); });
    $("fehler-neu").addEventListener("click", function () { if (nochmal) nochmal(); });
    $("fehler-anmelden").addEventListener("click", function () { anmeldenZeigen(); });
    $("an-knopf").addEventListener("click", anmelden);
    $("an-name").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); $("an-pw").focus(); } });
    $("an-pw").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); anmelden(); } });
    $("ein-knopf").addEventListener("click", einladungAnnehmen);
    $("ein-pw2").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); einladungAnnehmen(); } });
    $("safari-kopieren").addEventListener("click", function () {
      kopieren(SEITE + "#e=" + z.einladung).then(function () {
        $("safari-meldung").textContent = "Kopiert. Jetzt Safari öffnen und den Link einsetzen.";
      }, function () {
        $("safari-meldung").textContent = "Kopieren ging nicht. Bitte den Link aus der Nachricht in Safari öffnen.";
      }).then(function () { $("safari-meldung").classList.remove("versteckt"); });
    });
    $("safari-trotzdem").addEventListener("click", function () { ssSetzen("mappe_safari_trotzdem", "1"); einladungStarten(); });
    $("einr-spaeter").addEventListener("click", function () { if (z.sitzung) zurueck(); else anmeldenZeigen(); });
    $("leiste-push-knopf").addEventListener("click", pushLeisteGeklickt);

    document.querySelectorAll(".um").forEach(function (b) {
      b.addEventListener("click", function () { z.ansicht = b.dataset.ansicht; lsSetzen(K_ANSICHT, z.ansicht); mappeZeichnen(); });
    });
    document.querySelectorAll(".tab[data-reiter]").forEach(function (b) {
      b.addEventListener("click", function () { z.reiter = b.dataset.reiter; lsSetzen(K_REITER, z.reiter); mappeZeichnen(); });
    });
    $("neu-laden").addEventListener("click", function () { listeLaden().then(function (ok) { if (ok) toast("Neu geladen."); }); });
    $("kal-zurueck").addEventListener("click", function () { z.monat--; mappeZeichnen(); });
    $("kal-vor").addEventListener("click", function () { z.monat++; mappeZeichnen(); });
    $("kal-heute").addEventListener("click", function () { z.monat = 0; z.markiert = null; mappeZeichnen(); });
    $("blatt-zu").addEventListener("click", blattZu);
    $("blatt-hg").addEventListener("click", blattZu);
    $("blatt-einplanen").addEventListener("click", blattEinplanen);
    $("blatt-vergangen-ja").addEventListener("click", function () { if (z.blatt) { z.blatt.vergangenOk = true; blattEinplanen(); } });
    $("blatt-vergangen-nein").addEventListener("click", function () {
      $("blatt-vergangen").classList.add("versteckt");
      if ($("blatt-von")) $("blatt-von").focus();
    });
    $("blatt-neu").addEventListener("click", blattNeuerAuftrag);
    $("f-selbst").addEventListener("change", function () { $("f-selbst-zeit").classList.toggle("versteckt", !$("f-selbst").checked); });
    $("f-von").addEventListener("change", function () { if (!$("f-bis").value || $("f-bis").value < $("f-von").value) $("f-bis").value = $("f-von").value; });
    $("plus").addEventListener("click", function () { formularZeigen(null, null); });

    $("a-senden").addEventListener("click", kommentarSenden);
    $("f-speichern").addEventListener("click", formularSpeichern);
    $("f-frist-weg").addEventListener("click", function () { $("f-frist").value = ""; });

    $("ich-push-an").addEventListener("change", pushAnUmschalten);
    $("ich-einrichten").addEventListener("click", function () {
      if (z.pushStatus === "erlauben" || z.pushStatus === "kein_abo") mitteilungenErlauben(); else einrichtungZeigen();
    });
    $("ich-test").addEventListener("click", testMitteilung);
    $("ich-leute").addEventListener("click", function () { leuteZeigen(); });
    $("ich-archiv").addEventListener("click", function () { archivZeigen(); });
    $("ich-abmelden").addEventListener("click", function () { abmelden(false); });
    $("ich-alle-abmelden").addEventListener("click", function () { abmelden(true); });

    $("n-knopf").addEventListener("click", einladen);
    $("link-kopieren").addEventListener("click", function () {
      kopieren($("link-text").value).then(function () { toast("Link kopiert."); }, function () {
        $("link-text").select();
        toast("Bitte den Link markieren und kopieren.");
      });
    });
    $("e-anlegen").addEventListener("change", function () {
      var an = $("e-anlegen").checked;
      einstellungSetzen("mitglieder_anlegen", an ? "ja" : "nein", function () { $("e-anlegen").checked = !an; });
    });
    $("e-push").addEventListener("change", function () { einstellungSetzen("push_modus", $("e-push").value, leuteLaden); });
    $("e-erinnerung").addEventListener("change", function () { einstellungSetzen("erinnerung_an", $("e-erinnerung").value, leuteLaden); });

    // Aktualisieren beim Zurückkommen in die App
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "visible" || !z.sitzung || !z.ich) return;
      badgeLoeschen();
      if (Date.now() - z.zuletztGeladen < 5000) return;
      listeLaden(true);
      auftragNeuLaden();
      pushPruefen(false);
    });
    window.addEventListener("online", function () { netzLeiste(false); if (z.sitzung && z.ich) listeLaden(true); });
    window.addEventListener("offline", function () { netzLeiste(true); });
    window.addEventListener("hashchange", function () {
      var vorher = z.einladung;
      linkLesen();
      if (z.einladung && z.einladung !== vorher) einladungStarten();
      else if (z.oeffneId && z.sitzung && z.ich) { var id = z.oeffneId; z.oeffneId = null; auftragOeffnen(id); }
    });
  }

  // ---------------- Los ----------------
  function los() {
    // Beim Neuladen behält der Browser history.state – alter Seitenstand darf nicht wieder auftauchen
    try { history.replaceState(null, ""); } catch (e) { /* egal */ }
    verbinden();
    swStarten();
    start();
  }

  if (MOCK) {
    var s = document.createElement("script");
    s.src = "mock.js?v=1";
    s.onload = los;
    s.onerror = function () { fehlerSeite("Mock-Modus: mock.js fehlt.", null); };
    document.head.appendChild(s);
  } else {
    los();
  }

  // nur für den Mock-Modus: Zugriff von mock.js auf das Neu-Laden
  if (MOCK) window.MappeApp = { neuLaden: function () { listeLaden(true); auftragNeuLaden(); } };
})();
