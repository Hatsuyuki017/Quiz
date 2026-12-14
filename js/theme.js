/* Resolve the device preference before the body is painted. Only a user
   selection writes a palette to storage. */
(function (QL, el) {
  'use strict';
  var palettes = new Map(QL.PALETTES.map(function (p) { return [p.id, p]; }));
  // Capture the original default before a theme change updates data-palette.
  var fallback = palettes.get(el.getAttribute('data-palette'));

  QL.palette = function (id) { return palettes.get(id) || fallback; };
  QL.currentPalette = function () { return QL.palette(QL.store.pref('palette')); };
  QL.paintPalette = function (p) {
    ['--p-bg', '--p-ink', '--p-a', '--p-b', '--p-c', '--p-d', '--p-e'].forEach(function (k, i) {
      el.style.setProperty(k, i === 0 ? p.bg : i === 1 ? p.ink : p.cats[i - 2]);
    });
    el.setAttribute('data-palette', p.id);
    el.setAttribute('data-tex', p.tex);
    if (p.dark) el.setAttribute('data-paper', 'dark'); else el.removeAttribute('data-paper');
  };

  QL.paintPalette(QL.currentPalette());
})(window.QL, document.documentElement);
