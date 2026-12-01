"use strict";
// Stempeluhr MTU – Stempelseite (GitHub Pages /Bayrak-Portal/stempeluhr/). Schnittstelle: supabase\API.md, Kap. 1.
// Grundsaetze: keine PIN im Speicher des Handys (nur im Arbeitsspeicher, solange die Seite offen ist),
// keine Ausgaben in die Konsole, Chip-Code sofort aus der Adresszeile, credentials "omit".
// 24.11.2026: Unbekanntes Handy -> zwei Knoepfe „Mit Handynummer anmelden“ / „Ich bin neu“ (keine Namensliste, kein
// Startcode mehr). 25.11.2026: nie mehr automatisch stempeln – Zustand („Du bist gerade eingestempelt (seit 07:47)“)
// + Knopf Einstempeln/Ausstempeln, auch gleich nach der Anmeldung (dann ohne PIN-Feld). Sprache per Flagge oben rechts (de, tr, ro, ru, fa, prs; fa/prs rechts-nach-links), alle Texte
// aus texte.js; Fehler werden nur nach `code` uebersetzt.
// 26.11.2026 (PLAN-SICHERHEIT.md Kap. 7): Pflichthinweis mit Haken bei der Anmeldung, Live-Foto mit der Frontkamera
// (kein Datei-Feld, keine Galerie), wenn der Server es verlangt (foto/foto_bei_pin), Face ID / Fingerabdruck (Passkey,
// rpId bayrak29.github.io) einrichten und zum Stempeln benutzen; Rueckfall immer mit PIN. Kamera verweigert -> trotzdem
// stempeln (Server markiert). Ob und welche Geste: entscheidet NUR der Server.
// 02.12.2026 (PLAN-STABILISIERUNG.md Kap. 8): Face ID nach Telefon-Anmeldung erst NACH dem Stempeln anbieten
// (passkey_anbieten), „Du bist jetzt eingestempelt …“, „Dein Handy vergisst dich“ (vergisst), Kamera-Anleitung je
// Handy-Art, Ausstempeln < 10 Min. nach dem Kommen nur mit zweitem Tipp, Versuchsprotokoll (Aktion protokoll,
// fire-and-forget; alter Server antwortet 400 -> egal).
(function () {
  // B5: nie eingebettet (iframe) laufen – Schutz gegen Clickjacking (GitHub Pages kann kein frame-ancestors senden).
  // Nichts anzeigen, nichts senden, keinen Chip-Code lesen.
  var eingebettet;
  try { eingebettet = window.top !== window.self; } catch (e) { eingebettet = true; }
  if (eingebettet) {
    try { document.body.textContent = ""; } catch (e) { /* egal */ }
    return;
  }
  var L = window.StzLogik;
  var API = "https://vzrvncxmleshwgtbvrtc.supabase.co/functions/v1/stempel";
  var ZEITLIMIT_MS = 8000; // API 1.6: > 8 s = wie Netzfehler
  var GEHEN_SPERRE_MS = 1500; // Gehen-Rueckfrage: zweiter Tipp fruehestens nach 1,5 s (kein Doppeltippen)
  var PIN_MERKEN_MS = 10 * 60 * 1000; // nur fuer automatisches Nachsenden, solange die Seite offen ist
  var NACHSENDEN_ALLE_MS = 30 * 1000; // Bauplan 6.3
  var K_GERAET = "stz_geraet";
  var K_SCHLANGE = "stz_warteschlange";
  var K_NEU_CODE = "stz_neuer_code"; // nur sessionStorage, nur fuer den Neuladen nach erneutem Dranhalten
  var K_SPRACHE_WAHL = "stz_sprache_wahl"; // Flagge von Hand (Vorrang 1)
  var K_SPRACHE_PERSON = "stz_sprache_person"; // Sprache der erkannten Person aus der Server-Antwort (Vorrang 2)

  var $ = function (id) { return document.getElementById(id); };
  var BILDSCHIRME = ["s-laden", "s-start", "s-ok", "s-pin", "s-wer", "s-telefon", "s-neu", "s-offline", "s-fehler",
    "s-sprache", "s-kamera", "s-passkey"];
  var MIT_SCHLANGE = { "s-start": 1, "s-ok": 1, "s-fehler": 1 };
  var aktuell = "s-laden";

  function zeige(id) {
    aktuell = id;
    BILDSCHIRME.forEach(function (s) { $(s).classList.toggle("versteckt", s !== id); });
    schlangeAnzeigen();
    window.scrollTo(0, 0);
  }

  // ---------- Speicher im Handy ----------
  var speicherOk = (function () {
    try {
      localStorage.setItem("stz_probe", "1");
      localStorage.removeItem("stz_probe");
      return true;
    } catch (e) { return false; }
  })();
  var notSpeicher = {}; // privater Modus: nur solange die Seite offen ist
  function lies(k) {
    if (!speicherOk) return Object.prototype.hasOwnProperty.call(notSpeicher, k) ? notSpeicher[k] : null;
    try { return localStorage.getItem(k); } catch (e) { return null; }
  }
  function schreib(k, v) {
    if (!speicherOk) {
      if (v === null) delete notSpeicher[k]; else notSpeicher[k] = v;
      return true;
    }
    try {
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
      return true;
    } catch (e) { return false; }
  }
  function geraet() { var t = lies(K_GERAET); return L.tokenOk(t) ? t : null; }
  function geraetSetzen(t) { if (L.tokenOk(t)) schreib(K_GERAET, t); }
  function geraetLoeschen() { schreib(K_GERAET, null); }
  function schlange() { return L.schlangeLesen(lies(K_SCHLANGE)); }
  function schlangeSpeichern(l) { return schreib(K_SCHLANGE, l.length ? JSON.stringify(l) : null); }
  /** Eintraege, die jetzt gesendet werden duerfen (nach Funkloch bei "tippen" erst nach Ablauf der Reservierung). */
  function schlangeBereit() { return L.schlangeBereit(schlange(), Date.now()).bereit; }
  function vorgangInSchlange() {
    return !!v && schlange().some(function (e) { return e.vorgang === v.vorgang; });
  }
  /** Aktueller Vorgang ist doch noch online erledigt -> nicht mehr nachreichen. */
  function vorgangAusSchlange() {
    if (!vorgangInSchlange()) return;
    schlangeSpeichern(schlange().filter(function (e) { return e.vorgang !== v.vorgang; }));
  }

  var pinSpeicher = null; // { pin, bis } – nur Arbeitsspeicher
  // 26.11.2026c: Geraet mit Face ID / Fingerabdruck reicht nicht per PIN nach, sondern mit einer Bestaetigung. Der
  // Server meldet das (passkey_noetig) und schickt eine Challenge mit; die Bestaetigung startet im Klick auf die Karte.
  var pkNachNoetig = false; // dieses Handy braucht Face ID zum Nachreichen (nur Arbeitsspeicher)
  var pkNach = null; // { opt: {challenge, erlaubt}, zeit } – Challenge vom Server, einmal verwendbar
  var PK_NACH_MS = 240000; // Server: 300 s gueltig
  function pinMerken(pin) { pinSpeicher = { pin: pin, bis: Date.now() + PIN_MERKEN_MS }; }
  function pinGemerkt() {
    if (pinSpeicher && Date.now() < pinSpeicher.bis) return pinSpeicher.pin;
    pinSpeicher = null;
    return null;
  }

  // ---------- Sprache (E13: Flagge von Hand > Person > Handy-Sprache > Deutsch) ----------
  var sprache = "de";
  function T(k, w) { return L.t(sprache, k, w); }
  var dyn = {}; // id -> Funktion, die den Text in der aktuellen Sprache liefert (wird beim Sprachwechsel neu gerufen)

  /** Text eines Elements setzen und merken, damit er beim Sprachwechsel neu gebaut wird. fn = null -> leer. */
  function textSetzen(id, fn) {
    if (!fn) { delete dyn[id]; $(id).textContent = ""; return; }
    dyn[id] = fn;
    $(id).textContent = fn();
  }
  function handySprachen() {
    try {
      if (navigator.languages && navigator.languages.length) return Array.prototype.slice.call(navigator.languages);
      return [navigator.language];
    } catch (e) { return []; }
  }
  function sprachWahl() { var s = lies(K_SPRACHE_WAHL); return L.spracheOk(s) ? s : null; }
  function sprachPerson() { var s = lies(K_SPRACHE_PERSON); return L.spracheOk(s) ? s : null; }

  function alle(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

  function sprachAnwenden(code) {
    sprache = L.spracheOk(code) ? code : "de";
    var info = L.sprachInfo(sprache);
    var html = document.documentElement;
    if (html) {
      html.setAttribute("lang", info.lang);
      html.setAttribute("dir", info.dir); // fa/prs: rechts-nach-links; Flagge bleibt per CSS oben rechts
    }
    // feste Texte (ohne texte.js bleibt das Deutsch aus index.html stehen)
    alle("[data-t]").forEach(function (el) {
      var x = L.textRoh(sprache, el.getAttribute("data-t"));
      if (x !== null) el.textContent = x;
    });
    alle("[data-t-ph]").forEach(function (el) {
      var x = L.textRoh(sprache, el.getAttribute("data-t-ph"));
      // Beispielnummer links-nach-rechts isolieren (LRI … PDI), damit sie in fa/prs nicht vertauscht erscheint
      if (x !== null) el.setAttribute("placeholder", x.replace(/(\+?[0-9][0-9 ]*[0-9])/g, "⁦$1⁩"));
    });
    alle("[data-t-aria]").forEach(function (el) {
      var x = L.textRoh(sprache, el.getAttribute("data-t-aria"));
      if (x !== null) el.setAttribute("aria-label", x);
    });
    $("sprache-flagge").textContent = info.flagge;
    $("sprache-name").textContent = info.name;
    $("ds-massgeblich").classList.toggle("versteckt", sprache === "de");
    $("neu-hinweis-mg").classList.toggle("versteckt", sprache === "de");
    $("tel-hinweis-mg").classList.toggle("versteckt", sprache === "de");
    try { document.title = T("titel"); } catch (e) { /* egal */ }
    Object.keys(dyn).forEach(function (id) { $(id).textContent = dyn[id](); });
    schlangeAnzeigen();
  }

  function spracheBestimmen() {
    sprachAnwenden(L.spracheErmitteln(sprachWahl(), sprachPerson(), handySprachen()));
  }

  /** Antwort mit `sprache` (tippen/anmelden_telefon/registrieren): merken; anwenden, wenn keine Handwahl. */
  function personSprache(j) {
    if (!j || !L.spracheOk(j.sprache)) return;
    schreib(K_SPRACHE_PERSON, j.sprache);
    if (!sprachWahl() && j.sprache !== sprache) sprachAnwenden(j.sprache);
  }

  // ---------- Server ----------
  /** Liefert immer {status, j}; status 0 = kein Netz / Zeitueberschreitung. Wirft nie. */
  function senden(daten) {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var uhr;
    var zeitAus = new Promise(function (ok) {
      uhr = setTimeout(function () {
        if (ctrl) ctrl.abort();
        ok({ status: 0, j: {} });
      }, ZEITLIMIT_MS);
    });
    var anfrage = fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(daten),
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      mode: "cors",
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        return { status: r.status, j: j && typeof j === "object" ? j : {} };
      });
    }, function () { return { status: 0, j: {} }; });
    return Promise.race([anfrage, zeitAus]).then(function (e) { clearTimeout(uhr); return e; });
  }

  /** Wiederholt bei Funkloch/5xx mit DENSELBEN Daten (gleiche Vorgangsnummer bzw. gleiches Ticket). */
  function mitWiederholung(daten, versuche) {
    var n = 0;
    function los() {
      n++;
      return senden(daten).then(function (e) {
        if ((e.status === 0 || e.status >= 500) && n < versuche && navigator.onLine !== false) {
          return new Promise(function (w) { setTimeout(w, 1500); }).then(los);
        }
        e.wiederholt = n > 1;
        return e;
      });
    }
    return los();
  }

  function fehlerAus(e) { return L.fehlerAuswerten(e.status, e.j, sprache); }

  /**
   * 02.12.2026 Versuchsprotokoll (G): einen Schritt zum Ticket melden. Fire-and-forget (keepalive, auch wenn die Seite
   * gleich zugeht); Antwort und Fehler sind egal – alter Server antwortet 400, die Seite merkt davon nichts.
   */
  function protokoll(schritt, ticket) {
    if (!L.tokenOk(ticket)) return;
    try {
      var p = fetch(API, {
        method: "POST",
        // text/plain = „einfache“ Anfrage ohne CORS-Preflight (manche Chrome lehnen keepalive + Preflight ab);
        // der Server liest den Body unabhaengig vom Content-Type als JSON.
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ aktion: "protokoll", ticket: ticket, schritt: schritt }),
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        mode: "cors",
        keepalive: true
      });
      if (p && typeof p.then === "function") p.then(function () { /* egal */ }, function () { /* egal */ });
    } catch (e) { /* egal */ }
  }
  /** Handy-Art fuer Anleitungen: "iphone" | "android" | "andere". */
  function plattform() {
    try { return L.plattform(navigator.userAgent); } catch (e) { return "andere"; }
  }
  var ANLEITUNG = {
    passkey: { iphone: "passkey_anbieten", android: "passkey_anbieten_android", andere: "passkey_anbieten" },
    vergisst: { iphone: "vergisst_iphone", android: "vergisst_android", andere: "vergisst_andere" },
    kamera: { iphone: "kamera_iphone", android: "kamera_android", andere: "kamera_andere" }
  };
  /** Text-Schluessel der Anleitung (vergisst | kamera) fuer die Handy-Art. */
  function anleitung(art, pf) { return ANLEITUNG[art][pf] || ANLEITUNG[art].andere; }

  // ---------- Bedienung sperren waehrend einer Anfrage ----------
  var beschaeftigt = false;
  function sperren(an) {
    beschaeftigt = an;
    document.body.classList.toggle("sendet", an);
    Array.prototype.forEach.call(document.querySelectorAll("button"), function (b) { b.disabled = an; });
  }

  /** Fehlerzeile unter einem Formular: fn liefert den Text (in der aktuellen Sprache), null = ausblenden. */
  function feldFehler(id, fn) {
    textSetzen(id, fn);
    $(id).classList.toggle("versteckt", !fn);
  }
  function feldFehlerT(id, schluessel) { feldFehler(id, function () { return T(schluessel); }); }
  function feldFehlerF(id, f) { feldFehler(id, function () { return L.fehlerText(f, sprache); }); }

  /** Uhrzeit immer mit westlichen Ziffern (de-DE), auch auf persischen/arabischen Handys. */
  function uhrzeitJetzt(iso) {
    return new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  }

  // ---------- Aktueller Vorgang (ein Chip-Code) ----------
  // tipp = letzte Antwort mit Bildschirm (tippen "pin"/"anmelden" bzw. Anmeldung "bereit"): foto, foto_bei_pin, passkey …
  // foto = Ergebnis fuer DIESES Ticket: "ok" | "verweigert" | "fehler" | "fehlt" (null = noch keins gemacht)
  var v = null; // { p, m, vorgang, handyzeit, ticket, bis, timer, unsicher, versuche, tipp, ort, foto, fotoVerlangt, … }
  var nochmal = null;

  function vorgangEnde() {
    if (v && v.timer) clearTimeout(v.timer);
    if (v) {
      v.ticket = null; v.bis = 0; v.timer = null; v.pinAnmeldung = null;
      v.foto = null; v.fotoVerlangt = false; v.info = null; v.pinStatt = false;
      v.gehenOk = false; v.kameraHilfe = false;
    }
  }

  // ---------- Face ID / Fingerabdruck (Passkey) ----------
  var kannPk = false; // Handy hat Plattform-Passkey mit Nutzerpruefung (einmal beim Start ermittelt)
  var pkPruefung = L.kannPasskey(window, navigator).then(function (x) { kannPk = x === true; return kannPk; });

  function ablaufSetzen(sek) {
    if (v.timer) clearTimeout(v.timer);
    var ms = Math.max(5, Number(sek) || 120) * 1000;
    v.bis = Date.now() + ms;
    v.timer = setTimeout(ablaufPruefen, ms + 200);
  }

  /** true = Zeit vorbei (Meldung wird gezeigt). Auch nach dem Aufwachen (iPhone haelt Timer an). */
  function ablaufPruefen() {
    if (!v || !v.ticket || beschaeftigt) return false;
    if (Date.now() <= v.bis) return false;
    if (aktuell !== "s-pin" && aktuell !== "s-wer" && aktuell !== "s-telefon" && aktuell !== "s-neu" &&
        aktuell !== "s-fehler" && aktuell !== "s-passkey") return false;
    if (v.gehenOk) protokoll("gehen_abgebrochen", v.ticket); // Rueckfrage gesehen, nicht ausgestempelt
    zeigeFehler({ art: "neu_chip", code: "abgelaufen", rest: null, server: "" });
    return true;
  }

  function zeigeFehler(f, wiederholen) {
    if (f.art !== "netz" && f.art !== "eingabe") vorgangEnde();
    nochmal = wiederholen || null;
    textSetzen("fehler-titel", function () {
      return T(f.art === "neu_chip" ? "titel_nochmal" : f.art === "netz" ? "titel_netz" : "titel_fehler");
    });
    textSetzen("fehler-text", function () { return L.fehlerText(f, sprache); });
    $("fehler-nochmal").classList.toggle("versteckt", !wiederholen);
    zeige("s-fehler");
  }

  function zeigeOk(j) {
    // Foto war verlangt, kam aber nicht an (verweigert/Kamera kaputt/Netz) -> orange Zeile; der Server hat trotzdem gestempelt
    var ohneFoto = !!v && !!v.fotoVerlangt && (j.foto_ok === false || (j.foto_ok !== true && v.foto !== "ok"));
    // nach einem PIN-Stempel einmal je Seitenaufruf anbieten: „Face ID einrichten?“ (Kap. 7.3). Seit 02.12.2026 auch
    // gleich nach der Anmeldung mit Nummer + PIN (neuer Server: passkey_anbieten in „bereit“, v.weg ist dann "pin").
    var pkWunsch = !!v && v.weg === "pin" && !!v.tipp && v.tipp.passkey_anbieten === true && !pkAngeboten;
    var anbieten = pkWunsch && kannPk;
    // vor vorgangEnde merken (setzt foto/ticket zurueck)
    var verweigert = !!v && v.foto === "verweigert";
    var vergisst = !!v && !!v.tipp && v.tipp.vergisst === true;
    okTicket = v && L.tokenOk(v.ticket) ? v.ticket : null;
    vorgangEnde();
    vorgangAusSchlange();
    if (j.geraet) geraetSetzen(j.geraet);
    personSprache(j);
    var schon = !!j.schon;
    $("ok-symbol").textContent = schon ? "i" : "✓";
    $("ok-symbol").className = schon ? "haken blau" : "haken";
    textSetzen("ok-titel", function () { return L.fertigTitel(j, sprache); });
    var name = j.name || j.vorname || "";
    textSetzen("ok-text", function () {
      var hallo = name ? T("hallo_ausruf", { name: name }) : "";
      // schon = Knopf innerhalb von 1 Min. nach dem letzten Stempel (Schutz in der Datenbank) oder Wiederholung
      return schon ? T("schon_kurz") + (hallo ? " " + hallo : "") : hallo;
    });
    $("ok-wartet").classList.toggle("versteckt", !j.wartet);
    // 02.12.2026: nach dem Einstempeln deutlich: erst zum Feierabend wieder an den Chip
    $("ok-merke").classList.toggle("versteckt", !(j.art === "kommen" && !schon));
    var pf = plattform();
    textSetzen("ok-vergisst-text", vergisst ? function () { return T(anleitung("vergisst", pf)); } : null);
    $("ok-vergisst").classList.toggle("versteckt", !vergisst);
    textSetzen("ok-kamera", verweigert ? function () { return T(anleitung("kamera", pf)); } : null);
    $("ok-kamera").classList.toggle("versteckt", !verweigert);
    $("ok-ohne-foto").classList.toggle("versteckt", !ohneFoto);
    $("ok-freigabe").classList.toggle("versteckt", j.wartet_freigabe !== true);
    $("ok-passkey").classList.add("versteckt");
    feldFehler("ok-info", null);
    zeige("s-ok");
    if (vergisst) protokoll("vergisst_gezeigt", okTicket);
    if (anbieten) passkeyAnbieten();
    else if (pkWunsch) { pkAngeboten = true; protokoll("passkey_nicht_moeglich", okTicket); }
  }

  // ---------- 1. tippen ----------
  function tippen() {
    zeige("s-laden");
    if (navigator.onLine === false) { offlineSpeichern(false); return; } // nichts gesendet -> nichts reserviert
    var daten = { aktion: "tippen", p: v.p, m: v.m, vorgang: v.vorgang };
    var g = geraet();
    if (g) daten.geraet = g;
    sperren(true);
    mitWiederholung(daten, 2).then(function (e) {
      sperren(false);
      // erst wenn feststeht, ob das Handy Face ID / Fingerabdruck kann (dauert nur Millisekunden)
      if (e.status === 200) { pkPruefung.then(function () { tippenAntwort(e.j); }); return; }
      var f = fehlerAus(e);
      // Anfrage kam evtl. an (nur die Antwort fehlt) -> Code evtl. reserviert, erst nach Ablauf nachreichen
      if (f.art === "netz") { offlineSpeichern(true, !!g); return; }
      if (vorgangInSchlange()) f.zusatz = "bleibt_im_handy";
      zeigeFehler(f);
    });
  }

  /**
   * Pruefung A1 (23.11.2026): Der Server hat zu diesem Vorgang einen Bildschirm geliefert (pin/anmelden/bereit) –
   * der Nutzer hat ihn gesehen. Ab jetzt entscheidet NUR der Knopf; der Vorgang darf nicht mehr automatisch aus der
   * Warteschlange nachgereicht werden (frueher nur verschoben -> wurde spaeter trotzdem gestempelt).
   * Reine Offline-Antipper ohne jede Server-Antwort bleiben in der Schlange.
   */
  function bildschirmGesehen() { vorgangAusSchlange(); }

  /**
   * Stempel-Bildschirm (25.11.2026): „Hallo Vorname Nachname“, Zustand („Du bist gerade eingestempelt (seit 07:47)“ /
   * „Du bist nicht eingestempelt“), Knopf Einstempeln (gruen) / Ausstempeln (orange). Gestempelt wird erst per Knopf.
   * mitPin = bekanntes Handy (PIN-Feld); ohne = gleich nach der Anmeldung (PIN ist gerade eingegeben, v.pinAnmeldung).
   */
  var mitPinFeld = true;
  function stempelBildschirm(j, mitPin) {
    mitPinFeld = mitPin;
    v.tipp = j;
    var pk = knopfPlan().weg === "passkey"; // Face ID statt PIN (Rueckfall „Mit PIN stempeln“)
    var name = j.name || j.vorname || "";
    var z = L.zustand(j);
    textSetzen("pin-hallo", function () { return T("hallo", { name: name }); });
    textSetzen("pin-zustand", function () { return T(z.text, { zeit: z.seit }); });
    $("pin-zustand").className = "zustand mitte " + (z.ein ? "ein" : "aus");
    textSetzen("pin-los", function () { return T(z.knopf); });
    $("pin-los").className = "knopf gross-knopf" + (z.ein ? " aus" : "");
    $("pin-block").classList.toggle("versteckt", !mitPin || pk);
    $("pin-statt").classList.toggle("versteckt", !pk);
    $("pin-wartet").classList.toggle("versteckt", !(j.wartet_freigabe === true || j.freigabe === "wartet"));
    var info = v.info; // einmalige Meldung (z. B. „Ohne Foto weiter …“, „Face ID ist eingerichtet …“)
    v.info = null;
    feldFehler("pin-info", info ? function () { return T(info); } : null);
    // 02.12.2026: Kamera verweigert -> darunter, wie man die Kamera erlaubt (je Handy-Art)
    var pf = v.kameraHilfe ? plattform() : null;
    v.kameraHilfe = false;
    feldFehler("pin-kamera", pf ? function () { return T(anleitung("kamera", pf)); } : null);
    // Gehen-Rueckfrage (< 10 Min. nach dem Kommen) gilt nur fuer diesen Bildschirm
    v.gehenOk = false;
    feldFehler("pin-rueckfrage", null);
    $("pin").value = "";
    feldFehler("pin-fehler", null);
    var n = mitPin && !pk && geraet() ? schlangeBereit().length : 0;
    feldFehler("pin-schlange", n ? function () { return T("pin_schlange", { anzahl: L.anzahlText(n, sprache) }); } : null);
    zeige("s-pin");
    if (mitPin && !pk) $("pin").focus();
  }

  /** Was der Knopf auf dem Stempel-Bildschirm tut: weg passkey/pin/anmeldung/passkey_anmeldung + Geste (oder null). */
  function knopfPlan() {
    return L.naechsterSchritt(v.tipp, {
      knopf: true, kannPasskey: kannPk, pinStatt: !!v.pinStatt, passkeyAnmeldung: !!v.passkeyAnmeldung,
      mitPinFeld: mitPinFeld, fotoErledigt: !!v.foto
    });
  }

  function tippenAntwort(j) {
    if (j.schritt === "fertig") { zeigeOk(j); return; }
    if (j.schritt === "pin" && L.tokenOk(j.ticket)) {
      personSprache(j);
      v.ticket = j.ticket;
      v.pinAnmeldung = null;
      v.passkeyAnmeldung = false;
      v.foto = null;
      v.ort = typeof j.ort === "string" ? j.ort : "";
      ablaufSetzen(j.gueltig_sek);
      bildschirmGesehen();
      stempelBildschirm(j, true);
      return;
    }
    if (j.schritt === "anmelden" && L.tokenOk(j.ticket)) {
      // Seit 24.11.2026: keine Namensliste (Feld "namen" wird ignoriert), genau zwei Knoepfe
      v.tipp = j; // passkey_anmelden (Challenge fuer „Mit Face ID / Fingerabdruck anmelden“)
      v.ort = typeof j.ort === "string" ? j.ort : "";
      v.ticket = j.ticket;
      ablaufSetzen(j.gueltig_sek);
      bildschirmGesehen();
      zeige("s-wer");
      return;
    }
    zeigeFehler({ art: "ende", schluessel: "unerwartet" });
  }

  /** Antwort ging im Funkloch verloren, Ticket ist aber schon verbraucht -> gleiche Vorgangsnummer erneut "tippen". */
  function ergebnisNachholen(pin) {
    v.versuche = (v.versuche || 0) + 1;
    if (v.versuche > 2) {
      zeigeFehler({ art: "neu_chip", schluessel: "chip_nochmal" });
      return;
    }
    var daten = { aktion: "tippen", p: v.p, m: v.m, vorgang: v.vorgang };
    var g = geraet();
    if (g) daten.geraet = g;
    sperren(true);
    mitWiederholung(daten, 2).then(function (e) {
      sperren(false);
      if (e.status === 200 && e.j.schritt === "fertig") {
        zeigeOk(e.j);
        if (!geraet()) textSetzen("ok-text", function () { return T("naechstes_mal"); });
        return;
      }
      if (e.status === 200 && e.j.schritt === "pin" && pin && L.tokenOk(e.j.ticket)) {
        v.ticket = e.j.ticket;
        ablaufSetzen(e.j.gueltig_sek);
        bildschirmGesehen();
        stempeln({ pin: pin });
        return;
      }
      if (e.status === 200) { tippenAntwort(e.j); return; }
      var f = fehlerAus(e);
      zeigeFehler(f, f.art === "netz" ? function () { ergebnisNachholen(pin); } : null);
    });
  }

  // ---------- 2. stempeln per Knopf (bekanntes Handy mit PIN; gleich nach der Anmeldung ohne PIN-Feld) ----------
  function pinLos() {
    if (beschaeftigt || ablaufPruefen()) return;
    if (!v || !v.ticket) { zeigeFehler({ art: "neu_chip", schluessel: "chip_nochmal" }); return; }
    // 02.12.2026 (H): Ausstempeln weniger als 10 Min. nach dem Kommen -> erst fragen, der zweite Tipp stempelt.
    // Ganz vorne (vor Face ID): der zweite Tipp ist ein neuer Klick, Face ID bekommt dort seine Geste.
    // Zweiter Tipp erst ab 1,5 s nach der Rueckfrage – versehentliches Doppeltippen stempelt nicht aus.
    if (v.gehenOk && Date.now() < (v.gehenAb || 0)) return;
    if (!v.gehenOk && L.zustand(v.tipp).ein) {
      var min = L.minutenSeit(v.tipp && v.tipp.seit, new Date());
      if (min !== null && min < 10) {
        v.gehenOk = true;
        v.gehenAb = Date.now() + GEHEN_SPERRE_MS;
        feldFehler("pin-rueckfrage", function () { return T("gehen_rueckfrage", { n: min }); });
        textSetzen("pin-los", function () { return T("knopf_aus_wirklich"); });
        protokoll("gehen_rueckfrage", v.ticket);
        return;
      }
    }
    var plan = knopfPlan();
    // Face ID / Fingerabdruck: navigator.credentials.get MUSS direkt im Klick laufen (Safari verlangt die Geste)
    if (plan.weg === "passkey") { passkeyStempeln(plan.geste); return; }
    // nach „Mit Face ID anmelden“ (Speicher geloescht): keine PIN bekannt, Foto ist Pflicht (Server)
    if (plan.weg === "passkey_anmeldung") { fotoDann(plan.geste, function () { stempeln({}); }); return; }
    var pin;
    if (!mitPinFeld) {
      pin = v && v.pinAnmeldung;
      if (!L.pinFormatOk(pin)) { zeigeFehler({ art: "neu_chip", schluessel: "chip_nochmal" }); return; }
    } else {
      pin = L.ziffernWestlich($("pin").value.trim());
      if (!L.pinFormatOk(pin)) { feldFehlerT("pin-fehler", "pin_eingeben"); return; }
    }
    feldFehler("pin-fehler", null);
    // API 1.5: gespeicherte Offline-Stempel ZUERST senden (gleiche PIN), dann den aktuellen.
    // Bewusst so (Pruefung A1, 18.11.2026): reine Offline-Stempel (z. B. Kommen 7:00 ohne Netz) muessen VOR dem
    // aktuellen ankommen, sonst wird der aktuelle zum Kommen. Nachgeholte Tipps, die schon einen spaeteren Stempel
    // haben (Gehen 16:00 verloren, jetzt 16:06), erkennt der Server am noch laufenden Ticket dieses Tipps -> Pruefliste.
    var vorher = geraet() && schlangeBereit().length ? nachreichenAlles(pin) : Promise.resolve(null);
    sperren(true);
    vorher.then(function (r) {
      sperren(false);
      // passkey_noetig: gespeicherte Stempel warten auf Face ID (Karte danach), der aktuelle Stempel geht trotzdem
      if (r && r.fehler && r.fehler.art !== "netz" && r.fehler.code !== "passkey_noetig") {
        if (r.fehler.code === "pin_falsch") {
          pinFeldZeigen();
          $("pin").value = "";
          feldFehlerT("pin-fehler", "pin_falsch_nochmal");
          return;
        }
        zeigeFehler(r.fehler);
        return;
      }
      // Foto vor dem Stempeln (nur wenn der Server es verlangt: ohne Passkey immer, sonst Stichprobe/PIN-Rueckfall)
      fotoDann(plan.geste, function () { stempeln({ pin: pin }); });
    });
  }

  /** Knopf im Passkey-Modus: Face ID / Fingerabdruck -> (Foto) -> stempeln mit der Bestaetigung statt PIN. */
  function passkeyStempeln(geste) {
    var opt = L.anmeldeOptionenWandeln(v.tipp && v.tipp.passkey);
    var p;
    try { p = navigator.credentials.get({ publicKey: opt, mediation: "optional" }); } catch (e) { p = Promise.reject(e); }
    feldFehler("pin-fehler", null);
    sperren(true);
    Promise.resolve(p).then(function (cred) {
      sperren(false);
      var json = L.credentialZuJson(cred);
      if (!json) { feldFehlerT("pin-fehler", "passkey_abbruch"); protokoll("passkey_abbruch", v.ticket); return; }
      fotoDann(geste, function () { stempeln({ passkey: json }); });
    }, function () {
      // abgebrochen / nicht erkannt: gleicher Bildschirm, Knopf = nochmal, darunter „Mit PIN stempeln“
      sperren(false);
      feldFehlerT("pin-fehler", "passkey_abbruch");
      protokoll("passkey_abbruch", v.ticket);
    });
  }

  /** PIN wider Erwarten falsch (z. B. gerade geaendert): PIN-Feld doch zeigen, damit man sie eintippen kann. */
  function pinFeldZeigen() {
    if (mitPinFeld) return;
    mitPinFeld = true;
    if (v) v.pinAnmeldung = null;
    $("pin-block").classList.remove("versteckt");
  }

  /** auth = {pin} | {passkey: Bestaetigung als JSON} | {} (nach „Mit Face ID anmelden“). */
  function stempeln(auth) {
    if (ablaufPruefen()) return;
    var g = geraet();
    if (!g) { zeigeFehler({ art: "neu_chip", schluessel: "chip_nochmal" }); return; }
    var daten = { aktion: "stempeln", ticket: v.ticket, geraet: g };
    if (auth.pin) daten.pin = auth.pin;
    if (auth.passkey) daten.passkey = auth.passkey;
    // Kamera verweigert -> Server stempelt trotzdem und markiert „Foto verweigert“ (sonst „Foto fehlt“)
    if (v.foto === "verweigert") daten.foto_status = "verweigert";
    v.weg = auth.passkey ? "passkey" : auth.pin ? "pin" : "ohne";
    sperren(true);
    mitWiederholung(daten, 2).then(function (e) {
      sperren(false);
      if (e.status === 200) { if (auth.pin) pinMerken(auth.pin); zeigeOk(e.j); return; }
      var f = fehlerAus(e);
      if (f.art === "netz") {
        v.unsicher = true;
        zeigeFehler(f, function () { zeige("s-pin"); stempeln(auth); });
        return;
      }
      if (f.code === "verbraucht" && (v.unsicher || e.wiederholt)) { ergebnisNachholen(auth.pin || null); return; }
      if (f.art === "eingabe") {
        if (!auth.passkey) { pinFeldZeigen(); $("pin").value = ""; }
        feldFehlerF("pin-fehler", f);
        zeige("s-pin");
        return;
      }
      if (f.art === "geraet") geraetLoeschen();
      zeigeFehler(f);
    });
  }

  // ---------- 3. Mit Handynummer anmelden ----------
  function telefonLos() {
    if (beschaeftigt || ablaufPruefen()) return;
    var nummer = L.ziffernWestlich($("tel-nummer").value.trim());
    var pin = L.ziffernWestlich($("tel-pin").value.trim());
    if (!L.telefonNormalisieren(nummer)) { feldFehlerT("tel-fehler", "f_telefon_ungueltig"); return; }
    if (!L.pinFormatOk(pin)) { feldFehlerT("tel-fehler", "pin_eingeben"); return; }
    if (!$("tel-hinweis").checked) { feldFehlerT("tel-fehler", "hinweis_fehlt"); return; }
    feldFehler("tel-fehler", null);
    // ohne_stempel (25.11.2026): Anmelden stempelt nicht mehr – danach Zustand + Knopf (schritt "bereit")
    // hinweis_ok/hinweis_version (26.11.2026): Pflichthinweis Fotos/Fremdstempeln bestaetigt (Server speichert Fassung + Zeit)
    var daten = { aktion: "anmelden_telefon", ticket: v.ticket, telefon: nummer, pin: pin, ohne_stempel: true,
      hinweis_ok: true, hinweis_version: L.hinweisVersion() };
    var g = geraet();
    if (g) daten.geraet = g;
    sperren(true);
    senden(daten).then(function (e) {
      sperren(false);
      if (e.status === 200) { nachAnmeldung(e.j, pin); return; }
      var f = fehlerAus(e);
      if (f.art === "netz") {
        v.unsicher = true;
        zeigeFehler(f, function () { zeige("s-telefon"); telefonLos(); });
        return;
      }
      if (f.code === "verbraucht" && v.unsicher) { ergebnisNachholen(null); return; }
      if (f.art === "eingabe") {
        $("tel-pin").value = "";
        feldFehlerF("tel-fehler", f);
        zeige("s-telefon");
        return;
      }
      zeigeFehler(f);
    });
  }

  /**
   * Angemeldet. Neuer Server (25.11.2026): schritt "bereit" = Geraet gebunden, noch NICHT gestempelt -> gleicher
   * Bildschirm wie beim bekannten Handy, aber ohne PIN-Feld; der Knopf stempelt mit dem bisherigen Ticket, dem neuen
   * Geraet und der gerade eingegebenen PIN (nur im Arbeitsspeicher). Alter Server: schon gestempelt -> Ergebnis.
   */
  function nachAnmeldung(j, pin) {
    pinMerken(pin);
    if (j.schritt === "bereit" && L.tokenOk(j.geraet)) {
      geraetSetzen(j.geraet);
      personSprache(j);
      v.pinAnmeldung = pin;
      v.passkeyAnmeldung = false;
      ablaufSetzen(j.gueltig_sek);
      bildschirmGesehen();
      bereitAnnehmen(j);
    } else if (j.schritt === "bereit") {
      // Pruefung A4: "bereit" ohne gueltiges Geraete-Token ist NICHT gestempelt -> nie „Eingestempelt um …“ zeigen
      zeigeFehler({ art: "neu_chip", schluessel: "chip_nochmal" });
      return;
    } else {
      zeigeOk(j); // alter Server: schon gestempelt; speichert das neue Geraete-Token und die Sprache der Person
    }
    // Offline-Stempel von vor der Anmeldung jetzt mitsenden (vor dem Knopf; pinLos wartet ggf. darauf)
    if (geraet() && schlangeBereit().length) nachreichenAlles(pin);
  }

  /** Anmeldung angenommen ("bereit"): Einrichtung (Foto -> ggf. Face ID) und danach der Stempel-Bildschirm ohne PIN-Feld. */
  function bereitAnnehmen(j) {
    if (typeof j.ort === "string") v.ort = j.ort;
    v.tipp = j;
    v.foto = null;
    v.pkGefragt = false;
    mitPinFeld = false;
    einrichtungWeiter();
  }

  function einrichtungWeiter() {
    var s = L.naechsterSchritt(v.tipp, { fotoErledigt: !!v.foto, kannPasskey: kannPk, passkeyGefragt: !!v.pkGefragt });
    if (s.schritt === "foto") { fotoDann(s.geste, einrichtungWeiter); return; }
    if (s.schritt === "passkey") { passkeyEinrichtungZeigen(); return; }
    stempelBildschirm(v.tipp, false);
  }

  // ---------- Foto (Live-Kamera, Kap. 7.3) ----------
  /**
   * Foto zum aktuellen Ticket, wenn geste gesetzt und noch keins gemacht wurde; danach weiter(). Wirft nie.
   * Ergebnis in v.foto: "ok" | "verweigert" | "fehler" | "fehlt" (Hochladen ging nicht). Ohne Foto wird trotzdem
   * gestempelt – der Server markiert den Stempel fuer das Buero.
   */
  function fotoDann(geste, weiter) {
    if (!geste || v.foto) { weiter(); return; }
    v.fotoVerlangt = true;
    var ticket = v.ticket, g = geraet();
    sperren(true);
    fotoMachen(geste, v.ort).then(function (r) {
      zeige("s-laden");
      var daten = { aktion: "foto", ticket: ticket, geraet: g };
      if (r.bild) { daten.bild = r.bild; daten.geste = geste; } else daten.fehlt = r.fehlt;
      return senden(daten).then(function (e) {
        sperren(false);
        if (r.bild) {
          var code = e.j && e.j.code;
          // kein_foto_noetig (Fotos abgeschaltet) / foto_schon (schon eins zu diesem Ticket) = kein Mangel
          v.foto = e.status === 200 || code === "kein_foto_noetig" || code === "foto_schon" ? "ok" : "fehlt";
        } else {
          v.foto = r.fehlt === "verweigert" ? "verweigert" : "fehler";
        }
        if (v.foto !== "ok") v.info = v.foto === "verweigert" ? "kam_verweigert" : "kam_fehler";
        v.kameraHilfe = v.foto === "verweigert"; // 02.12.2026: Anleitung „Kamera erlauben“ darunter
        weiter();
      });
    });
  }

  /**
   * Frontkamera live: Vorschau, Geste, Countdown 3-2-1, Bild auf Canvas (480 px, NICHT gespiegelt), Band mit
   * Datum/Uhrzeit/Stempelpunkt/Geste, JPEG <= 110 KB. Kein Datei-Feld, keine Galerie. Promise {bild} | {fehlt}.
   */
  function fotoMachen(geste, ort) {
    return new Promise(function (fertig) {
      var md = navigator.mediaDevices;
      if (!md || typeof md.getUserMedia !== "function") { fertig({ fehlt: "fehler" }); return; }
      var video = $("kam-video");
      var strom = null, vorbei = false, uhr = null;
      function stoppen() {
        if (strom) {
          try { strom.getTracks().forEach(function (s) { s.stop(); }); } catch (e) { /* egal */ }
        }
        strom = null;
        try { video.srcObject = null; } catch (e) { /* egal */ }
      }
      function ende(r) {
        if (vorbei) return;
        vorbei = true;
        clearTimeout(uhr);
        stoppen();
        $("kam-zahl").textContent = "";
        fertig(r);
      }
      var gesteText = "geste_" + geste; // geste_daumen | geste_zwei | geste_hand | geste_finger
      textSetzen("kam-geste", function () { return T("kam_gleich", { geste: T(gesteText) }); });
      $("kam-zahl").textContent = "";
      zeige("s-kamera");
      // Erlaubnis-Frage des Handys: bis 30 s warten, danach ohne Foto weiter
      uhr = setTimeout(function () { ende({ fehlt: "fehler" }); }, 30000);
      var p;
      try {
        p = md.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      } catch (e) { p = Promise.reject(e); }
      Promise.resolve(p).then(function (s) {
        if (vorbei) {
          try { s.getTracks().forEach(function (x) { x.stop(); }); } catch (e) { /* egal */ }
          return;
        }
        strom = s;
        try { video.srcObject = s; } catch (e) { ende({ fehlt: "fehler" }); return; }
        try {
          var pl = video.play && video.play();
          if (pl && typeof pl.catch === "function") pl.catch(function () { /* autoplay: Bild kommt trotzdem */ });
        } catch (e) { /* egal */ }
        clearTimeout(uhr);
        uhr = setTimeout(function () { ende({ fehlt: "fehler" }); }, 10000); // 10 s ohne Bild -> fehler
        warteAufBild();
      }, function (e) {
        var n = e && e.name;
        ende({ fehlt: n === "NotAllowedError" || n === "SecurityError" ? "verweigert" : "fehler" });
      });
      function warteAufBild() {
        if (vorbei) return;
        if (video.readyState >= 2 && video.videoWidth > 0) { clearTimeout(uhr); zaehlen(3); return; }
        setTimeout(warteAufBild, 100);
      }
      function zaehlen(n) {
        if (vorbei) return;
        if (n === 0) { aufnehmen(); return; }
        $("kam-zahl").textContent = String(n);
        try { if (typeof navigator.vibrate === "function") navigator.vibrate(60); } catch (e) { /* egal */ }
        setTimeout(function () { zaehlen(n - 1); }, 1000);
      }
      function aufnehmen() {
        try {
          var vw = video.videoWidth, vh = video.videoHeight || Math.round(video.videoWidth * 0.75);
          var w = Math.min(L.FOTO_BREITE, vw), h = Math.max(1, Math.round(w * vh / vw));
          var c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          var ctx = c.getContext && c.getContext("2d");
          if (!ctx) { ende({ fehlt: "fehler" }); return; }
          ctx.drawImage(video, 0, 0, w, h);
          stoppen(); // Kamera sofort aus
          var band = Math.max(22, Math.round(h * 0.08));
          ctx.fillStyle = "rgba(0,0,0,0.6)";
          ctx.fillRect(0, h - band, w, band);
          ctx.fillStyle = "#fff";
          ctx.font = Math.round(band * 0.6) + "px sans-serif";
          ctx.textBaseline = "middle";
          ctx.fillText(L.bildText(new Date(), ort, geste), 8, h - band / 2, w - 16);
          var q = L.FOTO_QUALITAETEN[0];
          for (var i = 0; i < 6; i++) {
            var url = c.toDataURL("image/jpeg", q);
            if (typeof url !== "string" || url.indexOf("data:image/jpeg;base64,") !== 0) break;
            var b64 = url.slice(23);
            var r = L.fotoQualitaet(Math.floor(b64.length * 3 / 4), q);
            if (r.ok) { ende({ bild: b64 }); return; }
            if (r.aufgeben) break;
            q = r.q;
          }
          ende({ fehlt: "fehler" });
        } catch (e) { ende({ fehlt: "fehler" }); }
      }
    });
  }

  // ---------- Face ID / Fingerabdruck einrichten ----------
  /** Registrier-Optionen holen (Aktion passkey_optionen). fertig(publicKey-Objekt | null). */
  function passkeyOptionenHolen(fertig) {
    var g = geraet();
    if (!g) { fertig(null); return; }
    senden({ aktion: "passkey_optionen", geraet: g }).then(function (e) {
      fertig(e.status === 200 ? L.registrierOptionenWandeln(e.j) : null);
    });
  }

  /**
   * navigator.credentials.create – MUSS direkt im Klick aufgerufen werden (Optionen vorher geholt).
   * fertig("fertig" | "schon" | "abbruch" | "nicht"). "schon" = auf dem Handy liegt der Zugang einer anderen Person.
   */
  function passkeyErstellen(opt, fertig) {
    var p;
    try { p = navigator.credentials.create({ publicKey: opt }); } catch (e) { p = Promise.reject(e); }
    sperren(true);
    Promise.resolve(p).then(function (cred) {
      var json = L.credentialZuJson(cred);
      if (!json) return "nicht";
      return senden({ aktion: "passkey_speichern", geraet: geraet(), antwort: json }).then(function (e) {
        return e.status === 200 ? "fertig" : "nicht";
      });
    }, function (err) {
      var n = err && err.name;
      if (n === "InvalidStateError") {
        return senden({ aktion: "passkey_speichern", geraet: geraet(), fehler: "schon_vorhanden" })
          .then(function () { return "schon"; });
      }
      return n === "NotAllowedError" || n === "AbortError" ? "abbruch" : "nicht";
    }).then(function (r) {
      sperren(false);
      fertig(r);
    });
  }

  function passkeyMeldung(r) {
    return r === "fertig" ? "passkey_fertig" : r === "schon" ? "passkey_schon" : r === "nicht" ? "passkey_nicht" : null;
  }

  var pkOpt = null; // vorab geholte Optionen fuer den Einrichtungs-Bildschirm
  function passkeyEinrichtungZeigen() {
    v.pkGefragt = true;
    zeige("s-laden");
    sperren(true);
    passkeyOptionenHolen(function (opt) {
      sperren(false);
      pkOpt = opt;
      if (!opt) { einrichtungWeiter(); return; }
      zeige("s-passkey");
      protokoll("passkey_angeboten", v.ticket);
    });
  }

  // Nach einem PIN-Stempel: einmal „Face ID einrichten?“ anbieten (Knopf auf dem Ergebnis-Bildschirm)
  var pkAngeboten = false;
  var okPkOpt = null;
  var okTicket = null; // Ticket des Stempels auf dem Ergebnis-Bildschirm (fuer das Versuchsprotokoll)
  function passkeyAnbieten() {
    pkAngeboten = true;
    passkeyOptionenHolen(function (opt) {
      if (!opt || aktuell !== "s-ok") return;
      okPkOpt = opt;
      // Android: „Fingerabdruck einrichten?“ statt „Face ID einrichten?“
      var pf = plattform();
      textSetzen("ok-passkey", function () { return T(anleitung("passkey", pf)); });
      $("ok-passkey").classList.remove("versteckt");
      protokoll("passkey_angeboten", okTicket);
    });
  }

  // ---------- „Ich war schon angemeldet“ mit Face ID / Fingerabdruck (Speicher geloescht, gleiches Handy) ----------
  function telPasskeyLos() {
    if (beschaeftigt || ablaufPruefen() || !v || !v.ticket) return;
    var opt = L.anmeldeOptionenWandeln(v.tipp && v.tipp.passkey_anmelden);
    if (!opt) return;
    delete opt.allowCredentials; // das Handy bietet den eigenen Zugang selbst an
    var p;
    try { p = navigator.credentials.get({ publicKey: opt, mediation: "optional" }); } catch (e) { p = Promise.reject(e); }
    feldFehler("tel-fehler", null);
    sperren(true);
    Promise.resolve(p).then(function (cred) {
      var json = L.credentialZuJson(cred);
      if (!json) { sperren(false); feldFehlerT("tel-fehler", "passkey_abbruch"); return; }
      return senden({ aktion: "anmelden_passkey", ticket: v.ticket, antwort: json }).then(function (e) {
        sperren(false);
        if (e.status === 200 && e.j.schritt === "bereit" && L.tokenOk(e.j.geraet)) {
          geraetSetzen(e.j.geraet);
          personSprache(e.j);
          v.pinAnmeldung = null;
          v.passkeyAnmeldung = true;
          ablaufSetzen(e.j.gueltig_sek);
          bildschirmGesehen();
          bereitAnnehmen(e.j); // Foto ist hier Pflicht (Server: foto)
          return;
        }
        if (e.status === 200) { zeigeFehler({ art: "neu_chip", schluessel: "chip_nochmal" }); return; }
        var f = fehlerAus(e);
        if (f.art === "netz") { zeigeFehler(f, function () { zeige("s-telefon"); }); return; }
        if (f.art === "eingabe") { feldFehlerF("tel-fehler", f); return; }
        zeigeFehler(f);
      });
    }, function () {
      sperren(false);
      feldFehlerT("tel-fehler", "passkey_abbruch");
    });
  }

  // ---------- 4. Ich bin neu (auch: schon in der Liste, noch nie mit Nummer -> bisherige PIN) ----------
  var neuArt = null;
  function artWaehlen(a) {
    neuArt = a;
    $("neu-vz").setAttribute("aria-pressed", a === "vz" ? "true" : "false");
    $("neu-mj").setAttribute("aria-pressed", a === "mj" ? "true" : "false");
  }

  function neuLos() {
    if (beschaeftigt || ablaufPruefen()) return;
    var vorname = L.nameBereinigen($("neu-vorname").value);
    var nachname = L.nameBereinigen($("neu-nachname").value);
    var tel = L.ziffernWestlich($("neu-telefon").value.trim());
    var pin = L.ziffernWestlich($("neu-pin").value.trim());
    var pin2 = L.ziffernWestlich($("neu-pin2").value.trim());
    var fehlt = !vorname || !nachname ? "f_name" :
      !L.telefonNormalisieren(tel) ? "f_telefon_ungueltig" :
      !neuArt ? "f_art" :
      !$("neu-whatsapp").checked ? "e_whatsapp" :
      !$("neu-hinweis").checked ? "hinweis_fehlt" :
      !L.pinFormatOk(pin) ? "e_pin_festlegen" :
      pin !== pin2 ? "f_pin_ungleich" :
      !L.pinErlaubt(pin) ? "f_pin_einfach" : "";
    if (fehlt) { feldFehlerT("neu-fehler", fehlt); return; }
    feldFehler("neu-fehler", null);
    var daten = {
      aktion: "registrieren", ticket: v.ticket, vorname: vorname, nachname: nachname, art: neuArt,
      pin: pin, pin2: pin2, telefon: tel,
      whatsapp_ok: $("neu-whatsapp").checked === true, // Pflicht-Haekchen (oben geprueft), Server will genau true
      ohne_stempel: true, // 25.11.2026: erst per Knopf stempeln
      hinweis_ok: $("neu-hinweis").checked === true, // Pflicht-Haken (oben geprueft)
      hinweis_version: L.hinweisVersion()
    };
    // Sprache nur mitschicken, wenn der Mitarbeiter sie SELBST per Flagge gewaehlt hat (nicht nur Handy-Sprache)
    // -> Stammliste (nur wenn dort noch keine steht)
    if (sprachWahl()) daten.sprache = sprachWahl();
    var g = geraet();
    if (g) daten.geraet = g;
    sperren(true);
    senden(daten).then(function (e) {
      sperren(false);
      if (e.status === 200) { nachAnmeldung(e.j, pin); return; }
      var f = fehlerAus(e);
      if (f.art === "netz") {
        v.unsicher = true;
        zeigeFehler(f, function () { zeige("s-neu"); neuLos(); });
        return;
      }
      if (f.code === "verbraucht" && v.unsicher) { ergebnisNachholen(null); return; }
      if (f.art === "eingabe") {
        if (f.code === "pin_ungleich" || f.code === "pin_einfach") { $("neu-pin").value = ""; $("neu-pin2").value = ""; }
        feldFehlerF("neu-fehler", f);
        zeige("s-neu");
        return;
      }
      zeigeFehler(f);
    });
  }

  // ---------- 5. Offline ----------
  /**
   * vielleichtReserviert: "tippen" wurde gesendet, nur die Antwort fehlt -> der Code kann beim Server schon reserviert
   * sein (2 Min. bekanntes Handy, 10 Min. Anmeldung). Dann erst nach Ablauf nachreichen (API 1.5).
   */
  function offlineSpeichern(vielleichtReserviert, mitGeraet) {
    vorgangEnde();
    var e = { p: v.p, m: v.m, vorgang: v.vorgang, handyzeit: v.handyzeit };
    if (vielleichtReserviert) {
      var r = L.reservierungNachNetzfehler(Date.now(), mitGeraet);
      e.ab = r.ab;
      e.rbis = r.rbis;
    }
    var ok = schlangeSpeichern(L.schlangeHinzu(schlange(), e));
    if (!ok || !speicherOk) {
      zeigeFehler({ art: "ende", schluessel: "offline_privat" });
      return;
    }
    var zeit = uhrzeitJetzt(v.handyzeit);
    textSetzen("offline-titel", function () { return T("offline_titel", { zeit: zeit }); });
    $("offline-ohne-anmeldung").classList.toggle("versteckt", !!geraet());
    var ab = L.schlangeNaechsterVersuch(schlange().filter(function (x) { return x.vorgang === v.vorgang; }), Date.now());
    var abZeit = ab ? uhrzeitJetzt(ab) : "";
    textSetzen("offline-warten", ab ? function () { return T("offline_warten", { zeit: abZeit }); } : null);
    $("offline-warten").classList.toggle("versteckt", !ab);
    zeige("s-offline");
  }

  // ---------- 6. Nachreichen ----------
  var sendetSchlange = null; // laufendes Promise

  /**
   * Sendet die ganze Warteschlange (je 20). Ergebnis: {summe, fehler?}. Wirft nie.
   * bestaetigung = Face-ID-Antwort (JSON) statt PIN: gilt fuer genau EINE Anfrage (Challenge einmal verwendbar).
   * pin und bestaetigung leer: holt beim Server nur die Challenge (Antwort passkey_noetig).
   */
  function nachreichenAlles(pin, bestaetigung) {
    if (sendetSchlange) return sendetSchlange;
    var g = geraet();
    if (!g) return Promise.resolve({ summe: null });
    var summe = { gesendet: 0, pruefen: 0, verbraucht: 0, abgewiesen: 0, spaeter: 0 };
    var groesse = L.NACHREICHEN_JE_ANFRAGE;
    var runden = 0;
    function runde() {
      // nur Eintraege, deren moegliche Reservierung abgelaufen ist; Notbremse gegen Endlosschleife
      var liste = schlangeBereit();
      if (!liste.length || ++runden > (bestaetigung ? 1 : 10)) return Promise.resolve({ summe: summe });
      var stueck = L.schlangeStueck(liste, groesse);
      var daten = { aktion: "nachreichen", geraet: g, eintraege: stueck };
      if (bestaetigung) { daten.passkey = bestaetigung; pkNach = null; } else if (pin) daten.pin = pin;
      return mitWiederholung(daten, 2).then(function (e) {
        if (e.status === 200) {
          var r = L.schlangeNachErgebnis(schlange(), stueck, e.j.ergebnisse, Date.now());
          schlangeSpeichern(r.rest);
          Object.keys(summe).forEach(function (k) { summe[k] += r.zaehler[k] || 0; });
          return runde();
        }
        if (e.status === 413 && groesse > 1) { groesse = Math.max(1, Math.floor(groesse / 2)); return runde(); }
        var f = fehlerAus(e);
        if (f.art === "geraet") geraetLoeschen();
        if (f.code === "pin_falsch" || f.code === "gesperrt") pinSpeicher = null;
        if (f.code === "passkey_noetig") {
          pkNachNoetig = true;
          pkNach = e.j && e.j.passkey && typeof e.j.passkey.challenge === "string" ? { opt: e.j.passkey, zeit: Date.now() } : null;
        }
        return { summe: summe, fehler: f };
      });
    }
    sendetSchlange = runde().then(function (r) {
      sendetSchlange = null;
      schlangeMelden(r);
      return r;
    }, function () {
      sendetSchlange = null;
      return { summe: summe, fehler: { art: "netz", code: "server", server: "" } };
    });
    return sendetSchlange;
  }

  function schlangeMelden(r) {
    var rest = schlange().length;
    textSetzen("schlange-info", function () {
      var t = r.summe ? L.nachreichenText(r.summe, sprache) : "";
      if (r.fehler && rest && r.fehler.code !== "passkey_noetig") {
        var warum = r.fehler.code === "pin_falsch" ? T("melden_pin") :
          r.fehler.art === "netz" ? T("melden_netz") : L.fehlerText(r.fehler, sprache);
        t = (t ? t + " " : "") + warum + " " + T("noch_nicht_gesendet", { anzahl: L.anzahlText(rest, sprache) });
      }
      return t;
    });
    $("schlange-info").classList.toggle("versteckt", !$("schlange-info").textContent);
    schlangeAnzeigen();
  }

  /** Karte „gespeicherte Stempel senden – PIN“ nur auf Start/Ergebnis/Fehler und nur mit Netz + angemeldetem Handy. */
  function schlangeAnzeigen() {
    if (!L) return;
    var alleE = schlange();
    var jetzt = Date.now();
    var teil = L.schlangeBereit(alleE, jetzt);
    var n = teil.bereit.length;
    var zeigen = n > 0 && !!geraet() && !!MIT_SCHLANGE[aktuell] && navigator.onLine !== false && !sendetSchlange;
    $("schlange-titel").textContent = n ? T("schlange_titel", { anzahl: L.anzahlText(n, sprache) }) : "";
    $("s-schlange").classList.toggle("versteckt", !zeigen);
    // 26.11.2026c: Handy mit Face ID -> Knopf „Mit Face ID / Fingerabdruck senden“ statt PIN-Feld
    ["schlange-hinweis", "schlange-pin-name", "schlange-pin", "schlange-los"].forEach(function (id) {
      $(id).classList.toggle("versteckt", pkNachNoetig);
    });
    ["schlange-hinweis-pk", "schlange-passkey"].forEach(function (id) {
      $(id).classList.toggle("versteckt", !pkNachNoetig);
    });
    // Eintraege nach Funkloch beim "tippen": erst nach Ablauf der Reservierung sendbar
    var w = teil.warten.length;
    var wZeigen = w > 0 && !!geraet() && !!MIT_SCHLANGE[aktuell];
    $("schlange-warten").textContent = wZeigen
      ? T(w === 1 ? "warten_1" : "warten_n", {
        anzahl: L.anzahlText(w, sprache), zeit: uhrzeitJetzt(L.schlangeNaechsterVersuch(alleE, jetzt))
      })
      : "";
    $("schlange-warten").classList.toggle("versteckt", !wZeigen);
    if (alleE.length > 0 && !geraet() && aktuell === "s-start") {
      var info = $("schlange-info");
      if (!info.textContent || dyn["schlange-info"] && dyn["schlange-info"].ohneAnmeldung) {
        var anz = alleE.length;
        var fn = function () { return T(anz === 1 ? "info_ohne_1" : "info_ohne_n", { anzahl: L.anzahlText(anz, sprache) }); };
        fn.ohneAnmeldung = true;
        textSetzen("schlange-info", fn);
        info.classList.remove("versteckt");
      }
    }
  }

  function schlangeLos() {
    if (beschaeftigt) return;
    var pin = L.ziffernWestlich($("schlange-pin").value.trim());
    if (!L.pinFormatOk(pin)) { feldFehlerT("schlange-fehler", "pin_eingeben"); return; }
    feldFehler("schlange-fehler", null);
    sperren(true);
    nachreichenAlles(pin).then(function (r) {
      sperren(false);
      $("schlange-pin").value = "";
      if (!r.fehler) pinMerken(pin);
      else if (r.fehler.code === "pin_falsch") feldFehlerT("schlange-fehler", "pin_falsch_nochmal");
      else if (r.fehler.code === "passkey_noetig") feldFehlerT("schlange-fehler", "f_passkey_noetig");
      schlangeAnzeigen();
    });
  }

  /**
   * 26.11.2026c: gespeicherte Stempel mit Face ID / Fingerabdruck senden. navigator.credentials.get MUSS direkt im
   * Klick laufen -> nur mit einer schon geholten, frischen Challenge. Sonst erst holen und „noch einmal tippen“.
   */
  function schlangePasskeyLos() {
    if (beschaeftigt) return;
    feldFehler("schlange-fehler", null);
    var opt = pkNach && Date.now() - pkNach.zeit < PK_NACH_MS ? L.anmeldeOptionenWandeln(pkNach.opt) : null;
    if (!opt) {
      pkNach = null;
      sperren(true);
      nachreichenAlles(null, null).then(function (r) {
        sperren(false);
        if (pkNach) feldFehlerT("schlange-fehler", "schlange_pk_nochmal");
        else if (r.fehler && r.fehler.art !== "netz") feldFehlerF("schlange-fehler", r.fehler);
        schlangeAnzeigen();
      });
      return;
    }
    var p;
    try { p = navigator.credentials.get({ publicKey: opt, mediation: "optional" }); } catch (e) { p = Promise.reject(e); }
    sperren(true);
    Promise.resolve(p).then(function (cred) {
      var json = L.credentialZuJson(cred);
      if (!json) { sperren(false); feldFehlerT("schlange-fehler", "passkey_abbruch"); return; }
      return nachreichenAlles(null, json).then(function (r) {
        sperren(false);
        if (r.fehler && (r.fehler.code === "passkey_falsch" || r.fehler.code === "passkey_noetig")) {
          feldFehlerT("schlange-fehler", "passkey_abbruch");
        }
        schlangeAnzeigen();
      });
    }, function () {
      // abgebrochen: Challenge ist beim Server noch unbenutzt -> derselbe Knopf geht noch einmal
      sperren(false);
      feldFehlerT("schlange-fehler", "passkey_abbruch");
    });
  }

  /** Automatisch: beim Oeffnen, bei „online“, alle 30 s – aber nur, wenn die PIN gerade bekannt ist. */
  function automatischNachreichen() {
    if (beschaeftigt || navigator.onLine === false || !geraet() || !schlangeBereit().length) { schlangeAnzeigen(); return; }
    // Face ID noetig: nie automatisch (braucht den Klick), die Karte zeigt den Knopf
    if (pkNachNoetig) { schlangeAnzeigen(); return; }
    var pin = pinGemerkt();
    if (pin) nachreichenAlles(pin);
    else schlangeAnzeigen();
  }

  function zuAltePruefen() {
    var a = L.schlangeAussortieren(schlange(), Date.now());
    if (!a.zuAlt.length) return;
    schlangeSpeichern(a.behalten);
    var n = a.zuAlt.length;
    textSetzen("schlange-info", function () { return n === 1 ? T("zu_alt_1") : T("zu_alt_n", { n: n }); });
    $("schlange-info").classList.remove("versteckt");
  }

  // ---------- Start ----------
  function codeHolen() {
    var c = L.codeAusHash(location.hash || "");
    var handyzeit = new Date().toISOString();
    if (location.hash) { try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* egal */ } }
    if (c) return { p: c.p, m: c.m, handyzeit: handyzeit };
    // nach erneutem Dranhalten bei offener Seite (hashchange -> neu laden)
    try {
      var roh = sessionStorage.getItem(K_NEU_CODE);
      sessionStorage.removeItem(K_NEU_CODE);
      var s = roh ? JSON.parse(roh) : null;
      var c2 = s ? L.codeAusHash("p=" + s.p + "&m=" + s.m) : null;
      if (c2 && typeof s.handyzeit === "string" && Date.now() - Date.parse(s.handyzeit) < 60000) {
        return { p: c2.p, m: c2.m, handyzeit: s.handyzeit };
      }
    } catch (e) { /* egal */ }
    return null;
  }

  window.addEventListener("hashchange", function () {
    var c = L.codeAusHash(location.hash || "");
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* egal */ }
    if (!c) return;
    try {
      sessionStorage.setItem(K_NEU_CODE, JSON.stringify({ p: c.p, m: c.m, handyzeit: new Date().toISOString() }));
    } catch (e) { /* ohne sessionStorage: Code geht verloren, Nutzer haelt erneut dran */ }
    location.reload();
  });

  // B2: PIN verdeckt. Normal per CSS (-webkit-text-security, Feld bleibt type=text -> kein Angebot
  // "Passwort speichern"). Browser ohne text-security: type=password, Zifferntastatur bleibt (inputmode),
  // autocomplete one-time-code -> Passwort-Manager speichern/fuellen es nicht.
  var textSecurity = !(window.CSS && typeof window.CSS.supports === "function") ||
    window.CSS.supports("-webkit-text-security", "disc");
  function ziffernFeld(id, los) {
    var el = $(id);
    if (!textSecurity) {
      el.setAttribute("autocomplete", "one-time-code");
      el.setAttribute("inputmode", "numeric");
      el.type = "password";
    }
    el.addEventListener("input", function () {
      // persische/arabische Ziffern erst umsetzen, dann alles ausser 0-9 entfernen
      var z = L.ziffernWestlich(el.value).replace(/[^0-9]/g, "");
      if (z !== el.value) el.value = z;
    });
    if (los) el.addEventListener("keydown", function (ev) { if (ev.key === "Enter") los(); });
  }
  ziffernFeld("pin", pinLos);
  ziffernFeld("tel-pin", telefonLos);
  ziffernFeld("neu-pin");
  ziffernFeld("neu-pin2");
  ziffernFeld("schlange-pin", schlangeLos);

  $("pin-los").addEventListener("click", pinLos);
  $("wer-telefon").addEventListener("click", function () {
    if (ablaufPruefen()) return;
    feldFehler("tel-fehler", null);
    $("tel-pin").value = "";
    // „Mit Face ID / Fingerabdruck anmelden“ nur, wenn das Handy es kann und der Server eine Challenge geschickt hat
    $("tel-passkey").classList.toggle("versteckt",
      !(kannPk && v && v.tipp && L.anmeldeOptionenWandeln(v.tipp.passkey_anmelden)));
    zeige("s-telefon");
  });
  $("tel-passkey").addEventListener("click", telPasskeyLos);
  $("pin-statt").addEventListener("click", function () {
    if (beschaeftigt || ablaufPruefen() || !v || !v.tipp) return;
    v.pinStatt = true; // Rueckfall: PIN-Feld; Foto verlangt der Server dann immer (foto_bei_pin)
    stempelBildschirm(v.tipp, true);
  });
  $("passkey-los").addEventListener("click", function () {
    if (beschaeftigt || ablaufPruefen() || !pkOpt) return;
    var opt = pkOpt;
    pkOpt = null;
    passkeyErstellen(opt, function (r) {
      protokoll("passkey_" + r, v.ticket); // fertig | schon | abbruch | nicht
      v.info = passkeyMeldung(r);
      einrichtungWeiter();
    });
  });
  $("passkey-nein").addEventListener("click", function () {
    if (beschaeftigt || ablaufPruefen()) return;
    pkOpt = null;
    protokoll("passkey_nein", v && v.ticket); // „Geht nicht“ getippt (bewusst abgelehnt)
    einrichtungWeiter();
  });
  $("ok-passkey").addEventListener("click", function () {
    if (beschaeftigt || !okPkOpt) return;
    var opt = okPkOpt;
    okPkOpt = null;
    $("ok-passkey").classList.add("versteckt");
    passkeyErstellen(opt, function (r) {
      protokoll("passkey_" + r, okTicket); // fertig | schon | abbruch | nicht
      var k = passkeyMeldung(r);
      feldFehler("ok-info", k ? function () { return T(k); } : null);
    });
  });
  $("tel-los").addEventListener("click", telefonLos);
  $("tel-zurueck").addEventListener("click", function () { if (!ablaufPruefen()) zeige("s-wer"); });
  $("wer-neu").addEventListener("click", function () {
    if (ablaufPruefen()) return;
    feldFehler("neu-fehler", null);
    zeige("s-neu");
  });
  $("neu-zurueck").addEventListener("click", function () { if (!ablaufPruefen()) zeige("s-wer"); });
  $("neu-vz").addEventListener("click", function () { artWaehlen("vz"); });
  $("neu-mj").addEventListener("click", function () { artWaehlen("mj"); });
  $("neu-los").addEventListener("click", neuLos);
  $("schlange-los").addEventListener("click", schlangeLos);
  $("schlange-passkey").addEventListener("click", schlangePasskeyLos);
  // Nach Funkloch: denselben Vorgang (gleiche vorgang) noch einmal "tippen" -> neues Ticket statt Warten
  $("offline-nochmal").addEventListener("click", function () {
    if (beschaeftigt || !v) return;
    tippen();
  });
  $("fehler-nochmal").addEventListener("click", function () {
    var f = nochmal;
    nochmal = null;
    if (f) f();
  });

  // Flagge oben rechts: Sprache waehlen. Die Wahl merkt sich nur dieses Handy (nicht die Stammliste).
  var vorSprachwahl = null;
  $("sprache-knopf").addEventListener("click", function () {
    if (beschaeftigt) return;
    if (aktuell !== "s-sprache") vorSprachwahl = aktuell;
    zeige("s-sprache");
  });
  L.SPRACHEN.forEach(function (code) {
    $("sprache-" + code).addEventListener("click", function () {
      schreib(K_SPRACHE_WAHL, code);
      sprachAnwenden(code);
      zeige(vorSprachwahl || "s-start");
    });
  });
  $("sprache-zurueck").addEventListener("click", function () { zeige(vorSprachwahl || "s-start"); });

  window.addEventListener("online", automatischNachreichen);
  window.addEventListener("offline", schlangeAnzeigen);
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState !== "visible") return;
    if (!ablaufPruefen()) automatischNachreichen();
  });
  setInterval(automatischNachreichen, NACHSENDEN_ALLE_MS);

  // Offline-Huelle (nur Bereich /Bayrak-Portal/stempeluhr/). Kein Background Sync: Nachsenden braucht die PIN,
  // und die liegt nie im Speicher – darum sendet die Seite nur, wenn sie offen ist (iPhone kann es ohnehin nicht).
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(function () { /* Seite geht auch ohne */ });
  }

  function start() {
    spracheBestimmen();
    $("privat-hinweis").classList.toggle("versteckt", speicherOk);
    zuAltePruefen();
    var c = codeHolen();
    if (!c) {
      zeige("s-start");
      automatischNachreichen();
      return;
    }
    v = { p: c.p, m: c.m, handyzeit: c.handyzeit, vorgang: L.neueVorgangsId(window.crypto) };
    tippen();
  }

  start();
})();
