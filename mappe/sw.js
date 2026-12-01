"use strict";
// Service Worker der Auftragsmappe (Muster: Suite static\sw.js).
// - Hält nur die eigenen Dateien vor (Netz zuerst, Speicher nur ohne Verbindung).
// - Anfragen an Supabase (andere Herkunft) und alles außer GET werden NIE angefasst.
// - Zeigt Push-Mitteilungen an und öffnet beim Antippen den Auftrag.
// - Zahl am App-Symbol (Badging API): je Mitteilung +1 (Zähler in IndexedDB), beim Öffnen/Antippen 0.
//   Geräte ohne diese Funktion: still nichts (try/catch).
var CACHE = "mappe-v13";
var SHELL = ["./", "index.html", "app.js?v=12", "style.css?v=10", "manifest.webmanifest?v=1", "icon-192.png?v=1"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).catch(function () {}).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k.indexOf("mappe-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;               // Supabase & Co. nie anfassen
  if (url.pathname.indexOf(new URL("./", self.registration.scope).pathname) !== 0) return;
  if (/mock\.js$/.test(url.pathname)) return;                     // Mock nie vorhalten
  e.respondWith(
    fetch(req).then(function (r) {
      if (r && r.ok && r.type === "basic") {
        var kopie = r.clone();
        caches.open(CACHE).then(function (c) { return c.put(req, kopie); });
      }
      return r;
    }).catch(function () {
      return caches.match(req).then(function (r) {
        if (r) return r;
        return req.mode === "navigate" ? caches.match("./") : undefined;
      }).then(function (x) { return x || Response.error(); });
    })
  );
});

// ---------------- Zahl am App-Symbol ----------------
function badgeDb() {
  return new Promise(function (ok, nein) {
    var r = indexedDB.open("mappe_badge", 1);
    r.onupgradeneeded = function () { r.result.createObjectStore("zaehler"); };
    r.onsuccess = function () { ok(r.result); };
    r.onerror = function () { nein(r.error); };
  });
}
function zaehlerAendern(neu) {   // neu(altZahl) -> neue Zahl
  return badgeDb().then(function (db) {
    return new Promise(function (ok, nein) {
      var tx = db.transaction("zaehler", "readwrite");
      var st = tx.objectStore("zaehler");
      var n = 0;
      var g = st.get("ungelesen");
      g.onsuccess = function () { n = neu(Number(g.result) || 0); st.put(n, "ungelesen"); };
      tx.oncomplete = function () { db.close(); ok(n); };
      tx.onerror = function () { db.close(); nein(tx.error); };
    });
  });
}
function badgeSetzen(n) {
  try {
    var nav = self.navigator;
    if (n > 0 && nav && nav.setAppBadge) return nav.setAppBadge(n).catch(function () {});
    if (n === 0 && nav && nav.clearAppBadge) return nav.clearAppBadge().catch(function () {});
  } catch (x) { /* Gerät kann das nicht */ }
  return Promise.resolve();
}
function badgePlusEins() {
  try { return zaehlerAendern(function (n) { return n + 1; }).then(badgeSetzen).catch(function () {}); } catch (x) { return Promise.resolve(); }
}
function badgeNull() {
  try { return zaehlerAendern(function () { return 0; }).then(badgeSetzen).catch(function () {}); } catch (x) { return Promise.resolve(); }
}

// ---------------- Push ----------------
self.addEventListener("push", function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { text: e.data ? e.data.text() : "" }; }
  var titel = String(d.titel || "Auftragsmappe").slice(0, 120);
  var opts = {
    body: String(d.text || "").slice(0, 300),
    tag: String(d.tag || "mappe"),
    renotify: true,
    icon: "icon-192.png?v=1",
    badge: "icon-192.png?v=1",
    data: { url: typeof d.url === "string" ? d.url : "./" }
  };
  e.waitUntil(
    Promise.all([self.registration.showNotification(titel, opts), badgePlusEins()]).then(function () {
      // offene App neu laden lassen
      return self.clients.matchAll({ type: "window", includeUncontrolled: true });
    }).then(function (fenster) {
      fenster.forEach(function (f) { f.postMessage({ neu: true }); });
    })
  );
});

self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var roh = (e.notification.data && e.notification.data.url) || "./";
  var ziel = new URL(roh, self.registration.scope);
  if (ziel.origin !== self.location.origin) ziel = new URL("./", self.registration.scope);
  var m = /^#a=(\d+)$/.exec(ziel.hash);
  e.waitUntil(
    Promise.all([badgeNull(), self.clients.matchAll({ type: "window", includeUncontrolled: true })]).then(function (erg) {
      var fenster = erg[1];
      for (var i = 0; i < fenster.length; i++) {
        var f = fenster[i];
        if (f.url.indexOf(self.registration.scope) === 0 && "focus" in f) {
          if (m) f.postMessage({ oeffne: parseInt(m[1], 10) });
          return f.focus();
        }
      }
      return self.clients.openWindow(ziel.href);
    })
  );
});
