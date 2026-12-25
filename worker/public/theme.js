// Mørk eller lys visning, som på hofstad.net: mørk er standard, og bare bryteren gir lys visning. Innstillingen i
// operativsystemet brukes ikke. Valget lagres bare i nettleseren. Lastes i <head> uten defer, og <html> har
// data-theme="dark" fra start, så siden ikke blinker lyst.
(function () {
  'use strict';
  var KEY = 'status.theme';
  function pref() { try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; } }
  function apply(t) {
    var root = document.documentElement;
    var changed = root.dataset.theme !== t;
    root.dataset.theme = t;
    var m = document.querySelector('meta[name=theme-color]');
    if (m) m.content = t === 'dark' ? '#0B141B' : '#F2F5F7';
    document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
      b.setAttribute('aria-checked', String(t === 'dark'));
      b.setAttribute('aria-label', t === 'dark' ? 'Bytt til lys visning' : 'Bytt til mørk visning');
    });
    if (changed) window.dispatchEvent(new CustomEvent('themechange', { detail: t }));
  }
  apply(pref());
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-theme-toggle]');
    if (!b) return;
    var t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(KEY, t); } catch (err) { /* gjelder til siden lukkes */ }
    apply(t);
  });
  document.addEventListener('DOMContentLoaded', function () { apply(pref()); });
})();
