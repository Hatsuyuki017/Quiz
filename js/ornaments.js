/* Title rules and the small divider previews on Deluxe cards. */
(function (QL) {
  'use strict';

  // One half of each engraved frame. The other half is reflected in CSS.
  // paletteRule shifts the stroke to y=14.5 to meet the CSS line on a full pixel.
  var frames = {
    ledger: '<path d="M0 14h29m9 0h8M16 11h11m-11 6h11"/><path class="inlay" d="m29 14 5-4 5 4-5 4z"/><circle cx="46" cy="14" r="1.5"/>',
    rock: '<path d="M0 14h14"/><path d="M18 12v4m4-7v10m4-8v6m4-13v20m4-16v12m4-9v6m4-10v14m4-9v4" stroke-width="1.7"/>',
    anime: '<path d="M0 14h23m14 0h8M13 10h12m-5 8h8"/><path class="inlay" d="M32 6q1 7 6 8-5 1-6 8-1-7-6-8 5-1 6-8zm10-2 1.2 3L46 8l-2.8 1-1.2 3-1.2-3L38 8l2.8-1z"/>',
    classical: '<path d="M0 14h9V9h11v7h-6v-3h2m-3 6h11V9h11v7h-6v-3h2m-3 6h11V9h8M7 6h33M17 22h30" stroke-linejoin="miter"/>',
    renaissance: '<path d="M0 14h8C20 14 20 5 13 8S24 28 35 14Q41 7 47 13M24 14q9-2 9-6t-5 0m8 6q7 8 10 3"/><path class="inlay" d="M34 14Q20 16 20 6q7 2 14 8m-3 6q8-5 12 2-6 2-12-2"/>',
    film: '<path d="M0 14h9m0-6h37v12H9zM21 8v12M34 8v12"/><path stroke-dasharray="1 3" stroke-width="2" d="M11 5h35M11 23h35"/><path class="inlay" d="M23 10h9v8h-9z"/>',
    china: '<path d="M0 14h18c5 0 5-5 1-5s-5 9 3 9h21c7 0 5-8 1-8q-1-6-7-3c-6-5-12 6-5 6h6m-13-2q-4 5 3 5m-16 5h22"/><circle class="inlay" cx="41" cy="13" r="1.3"/>',
    japan: '<path d="M0 14h5a8 8 0 0 1 16 0 8 8 0 0 1 16 0M8 14a5 5 0 0 1 10 0m6 0a5 5 0 0 1 10 0M13 20a8 8 0 0 1 16 0 8 8 0 0 1 16 0m-29 0a5 5 0 0 1 10 0m6 0a5 5 0 0 1 10 0"/>',
    place: '<path d="M0 14h10l6-6 6 7m-7 5L29 5l13 15m-18-9 4 2 3-2 4 1M9 20h38m-19 3h8"/><circle class="inlay" cx="41" cy="8" r="3.1"/>',
    book: '<path d="M0 14h8C22 14 21 4 29 7s-6 16-12 6m-3 5c15 6 20-16 33-7M32 16q10-7 15 1"/><path class="inlay" d="M33 16q8 0 12 4-8 2-12-4"/>',
    game: '<path d="M0 14h8v-3h6v6H8v-3m10 0h7m13 0h9" stroke-linejoin="miter"/><path class="inlay" d="M25 9h3V6h7v3h3v10h-3v3h-7v-3h-3zm4 3v4h5v-4z" fill-rule="evenodd"/>',
    people: '<path d="M0 14h9q22 10 38-3"/><path class="inlay" d="M21 17Q10 17 10 9q7 1 11 8m10 0Q20 17 21 7q7 3 10 10m9-2Q30 15 32 6q7 2 8 9M24 18q-4 7-13 4 7-6 13-4m11-1q-1 7-12 6 4-6 12-6m10-4q0 8-9 9 2-7 9-9"/>'
  };

  function drawing(width, body) {
    return '<svg width="' + width + '" height="28" viewBox="0 0 ' + width + ' 28" fill="none" focusable="false">' + body + '</svg>';
  }

  // Align the fine pulse traces to half pixels so the gaps survive at 1×.
  var pulsar = drawing(158,
    '<g stroke="currentColor" stroke-width="1" stroke-linejoin="round" transform="translate(0 .5)">' +
    '<path d="M37 5H59l4-1 3 1 4-1 3 1 6-4 4 3 3-1 4 2h31"/>' +
    '<path d="M32 8H55l4-1 3 1 4-2 4 2 4-1 5-3 4 3 4-1 4 2h35"/>' +
    '<path d="M27 11H52l5-1 4 1 4-2 5 2 5-3 3 1 3-2 6 3 3-1 4 2h37"/>' +
    '<path d="M0 14H55l4-1 4 1 3-2 5 2 5-3 3 1 3-1 4 2 5-1 4 2H158"/>' +
    '<path d="M27 17H53l5-1 4 1 4-2 4 2 6-3 3 1 4-1 4 2 4-1 5 2h35"/>' +
    '<path d="M32 20H55l6-1 3 1 4-2 3 1 4-2 5 1 3-1 5 2 4-1 4 2h30"/>' +
    '<path d="M37 23H61l6-2 4 1 4-2 4 1 4-1 5 2 4-1 5 2h24"/></g>');

  var circuit = drawing(198,
    '<path stroke="currentColor" d="M0 14.5h25l6-6h32l6 6h13m34 0h14l7 6h32l6-6h23"/>' +
    '<path stroke="var(--p-c)" d="M12 18h22l5-5h19m82 2h19l6-5h21"/>' +
    '<path fill="currentColor" d="M52 21h14l-3-3H49zM146 7h-14l3 3h14zM76 10l7-7h38l-3 5h5l-3 10-7 7H76l3-5h-6z"/>' +
    '<path fill="var(--p-bg)" d="m87 8-7 12h5l7-12zm9 0-7 12h8l7-12zm12 0-7 12h3l7-12z"/>' +
    '<path fill="var(--p-c)" d="M114 8h12l-3 4h-12zM72 16h9l-3 4h-9z"/>' +
    '<path fill="#51F4ED" d="M104 16h14l-1 2h-14zM85 5h10l-1 1H84z"/>' +
    '<g fill="var(--p-c)"><circle cx="58" cy="13" r="2"/><circle cx="140" cy="15" r="2"/></g>');

  var fuji = drawing(184,
    '<circle cx="108" cy="9" r="6.5" fill="#CE503B"/>' +
    '<path fill="currentColor" d="m60 19 15-5L87 4l5 1 3-1 12 11 17 5z"/>' +
    '<path fill="#FFF9E9" d="M79 12l8-8 5 1 3-1 7 7-6-2 2 4-6-5-2 3-2-3-6 6 2-5z"/>' +
    '<path stroke="currentColor" d="M0 14.5h36m106 0h42"/>' +
    '<path fill="var(--p-b)" d="M20 14C49 14 48-2 67 6 49 4 52 23 82 18c16-3 27 2 41-3s21 0 41-1q-20 1-38 7c-18 6-40-2-54 1S37 14 20 14Z"/>' +
    '<path stroke="#FFFBED" stroke-width="1.2" d="M37 14q9-1 15-6-5 6 9 11m-8-9q1 12 25 10t31 1q18 0 27-5"/>' +
    '<path stroke="currentColor" d="M30 17c14 1 20 9 40 7s38 6 64-3l19-4m-32-5h12m-9-3h19"/>' +
    '<path stroke="var(--p-b)" stroke-linecap="round" stroke-width="1.6" d="M66 6q4 1 3 3m-6-2 2 2m-6-1 2 2m12-4h.1M69 3h.1M40 9h.1M44 6h.1"/>');

  var lightning = drawing(126,
    '<path stroke="var(--p-b)" d="M0 14.5h41l6-5h7M72 19.5h7l6-5h41"/>' +
    '<path fill="var(--p-c)" d="M19 17h31l-5 2H25zM76 11h31l-6-2H81z"/>' +
    '<path fill="var(--p-b)" d="M62 1h10L60 12h8L53 27l6-12h-7z"/>' +
    '<path fill="currentColor" d="M65 1h10L63 12h8L56 27l6-12h-7z"/>');

  // The thin beam on the left spreads into the spectrum on the right.
  var prism = drawing(146,
    '<path d="M0 14.5H43L66 12" stroke="var(--p-ink)"/>' +
    '<path d="m66 12 11-3 5 9Z" fill="var(--p-ink)" opacity=".4"/>' +
    '<g stroke-width="1.6" transform="translate(0 -.25)"><path stroke="#F0473E" d="M77 9.5l26 1.5h43"/>' +
    '<path stroke="#F28C28" d="M78 11l25 1.5h43"/><path stroke="#F2C230" d="M79 12.5l24 1.5h43"/>' +
    '<path stroke="#4CB86B" d="M80 14l23 1.5h43"/><path stroke="#4DA6F5" d="M81 15.5l22 1.5h43"/>' +
    '<path stroke="#A774E0" d="M82 17l21 1.5h43"/></g>' +
    '<path d="M59 24 73 2l14 22Z" fill="var(--p-ink)" fill-opacity=".08" stroke="var(--p-ink)" stroke-width="1.4"/>');

  // Zima's portrait sits between the cosmic murals and the pool cleaner.
  // Centre the 24-unit palette icon at (114, 14) without stretching it.
  var zima = drawing(228,
    '<g fill="var(--p-ink)">' +
    '<path d="M0 14h20v-3.5h10V7h20V4h44v20H50v-3H30v-3H20v-3H0z"/>' +
    '<path fill="var(--p-bg)" d="M53 12h4v4h-4zm10-2h8v8h-8zm14-3h14v14H77z"/>' +
    '<path fill="white" d="m35 9 .8 1.7 1.7.8-1.7.7L35 14l-.8-1.8-1.7-.7 1.7-.8zM51 7h1.3v1.3H51zM60 19h1.6v1.6H60zM73 6h1.3v1.3H73zM27 13h1v1h-1z"/>' +
    '<circle cx="44" cy="15" r="3.5" fill="var(--p-bg)"/>' +
    '<ellipse cx="44" cy="15" rx="6" ry="1.3" transform="rotate(-24 44 15)" fill="none" stroke="white" stroke-width=".8"/>' +
    '<g class="zima-portrait" transform="translate(96 -4) scale(1.5)">' + QL.palette('zima-blue').icon + '</g>' +
    '<path fill="var(--p-bg)" d="M134 5h11v3h20v3h30v2h33v2h-24v3h-10v3h-20v3h-40z"/>' +
    '<path stroke="white" d="M134 14.5h63M145 8v16m10-16v16m10-13v13m10-13v10m10-10v10" stroke-width=".9"/>' +
    '<path fill="none" stroke="var(--p-bg)" d="M148 8a2 2 0 1 0 0-4 2 2 0 1 0 0 4m9-3a1 1 0 1 0 0-2 1 1 0 1 0 0 2m14 3a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 1 0 0 2.8"/>' +
    '<path d="M153 18v-4l4-5h9l4 4v5z"/><rect x="150" y="16" width="23" height="7" rx="3.5"/>' +
    '<path stroke="white" stroke-width="1.1" d="M155 15h13m-13 4.5h13"/>' +
    '<circle fill="var(--p-a)" cx="164" cy="12" r="1.7"/>' +
    '<path stroke="var(--p-ink)" d="M151 24h21m-18-1-1 3m5-3-1 3m5-3-1 3m5-3-1 3m5-3-1 3"/></g>');

  // Leave a 28-unit square at the centre for the same art used in the palette picker.
  function crestRule(id, sides) {
    return '<span class="crest-rule">' + drawing(232, sides) + QL.icon(QL.palette(id)) + '</span>';
  }

  // The wings share a silhouette, but the two sides of the insignia have opposite colours.
  var wing =
    '<path stroke="var(--p-b)" d="M0 14.5H48"/>' +
    '<path fill="#8CA5B9" d="M12 15v-3h3v2h3v-2h3v2h3V9h3v2h3V9h3v6h4v-2h3v2h15l-2 3H24v-1H12z"/>' +
    '<path stroke="var(--p-b)" d="M11 17.5h36m-23 3h17m-15-7h5m-2 0v3"/>' +
    '<path fill="var(--p-a)" d="M27 4q4-1 6 1 1-3 6-3-4 1-6 5-2-2-6-3zM13 7q3-.5 4 1 1-2 4-2-2 1-4 4z"/>' +
    '<path stroke="var(--p-a)" stroke-linejoin="round" d="M99 14Q82 6 44 3q10 8 39 10l16 4z' +
    'M97 19 56 12q7 7 31 8l10 1zM91 22l-23-2q7 6 23 2z"/>';
  var wings = crestRule('attack-on-titan',
    '<g fill="var(--p-a)">' + wing + '</g><g transform="translate(232 0) scale(-1 1)" fill="white">' + wing + '</g>');

  // A gust through the pampas carries the maple leaves to the right of the crest.
  var maple = '<path fill="var(--p-a)" d="M0-8 1.5-3 5-5 4-1 8-2 5 1 6 2 1 3 0 6-1 3-6 2-5 1-8-2-4-1-5-5-1.5-3Z"/>';
  var tsushima = crestRule('ghost-of-tsushima',
    '<path fill="var(--p-b)" d="M0 14c31 1 44-8 69-2s25 6 29 6C67 18 78 8 32 15Q10 16 0 14z' +
    'M134 9c25-1 26 16 65 7l33-2c-33 3-45 12-68 5-17-5-17-9-30-10z"/>' +
    '<path stroke="var(--p-b)" stroke-linecap="round" d="M0 14.5h16m12 4c31-8 48 5 64 2m-36-14q13-1 26 4' +
    'M138 14c17 2 24 14 44 9m-13-11c20 8 29-2 43-2m4 4.5h16"/>' +
    '<path fill="var(--p-c)" d="M13 24Q23 8 40 6 22 11 13 24zm9 1Q38 9 57 11 38 13 22 25zm6-1q16-8 28-5-12-1-28 5zM15 22q2-11 13-18-8 8-13 18Z"/>' +
    '<path fill="white" stroke="var(--p-c)" stroke-width=".8" d="M27 10Q37 1 53 3L42 5l3 1-10 1 2 1zM38 15q13-8 28-5l-8 1 2 1-11 1 2 1z"/>' +
    '<g transform="translate(88 9) rotate(32) scale(.76)">' + maple + '</g>' +
    '<g transform="translate(151 9) rotate(65)">' + maple + '</g>' +
    '<g transform="translate(187 16) rotate(120) scale(.75)">' + maple + '</g>' +
    '<path fill="var(--p-a)" d="M63 21q3-4 9-3-3 4-9 3zm110-14q4-5 10-3-4 3-10 3zm30 2q4-4 7-3-3 3-7 3z"/>');

  // A jump shot arcs past the number 11 jersey into the hoop.
  var shohoku = crestRule('slam-dunk',
    '<path stroke="var(--p-a)" d="M0 14.5h49m138 0h45"/>' +
    '<path fill="var(--p-a)" d="M9 10h39l-2 2H22zm170 7h39l-13 2h-28zM36 20l13 1-3 2H21zM187 7h24l-11 2h-15z"/>' +
    '<path stroke="var(--p-b)" stroke-width="1.5" d="M24 17.5h21M181 11.5h21"/>' +
    '<path stroke="var(--p-a)" stroke-width="1.6" stroke-dasharray="4 4" stroke-linecap="round" d="M70 12Q84 6 99 5m34 0q15 .5 25 6"/>' +
    '<g stroke="var(--p-b)" stroke-width="1.2" transform="translate(57 15) rotate(-26)">' +
    '<circle r="9.7" fill="#E58439"/><path d="M-9.5 0h19M0-9.5v19M-6-7.5q6 7.5 0 15M6-7.5q-6 7.5 0 15"/></g>' +
    '<path fill="white" stroke="var(--p-b)" stroke-width="1.3" d="M175 3h4v16h-4zM150 13l5 12h11l5-12z"/>' +
    '<path stroke="var(--p-b)" stroke-width=".9" d="m151 15 9 10m-4-12 10 12m-4-12 6 7m2-5-9 10m4-12-10 12m4-12-6 7"/>' +
    '<path stroke="var(--p-a)" stroke-width="2.6" stroke-linecap="round" d="M149 13h25"/>' +
    '<path stroke="var(--p-a)" stroke-width="1.5" d="m144 11-5-2m5 6h-7m8 4-4 3"/>');

  // The two-state chain on the Quiz Ledger cover (STATX 303, MC01).
  var markov = '<svg class="markov-chain" width="228" height="44" viewBox="0 0 228 44" fill="none" focusable="false">' +
    '<path stroke="var(--p-a)" d="M0 22.5h19m190 0h19"/><path fill="var(--p-a)" d="m19 19.5 3 3-3 3-3-3zm190 0 3 3-3 3-3-3z"/>' +
    '<g stroke="var(--p-e)" stroke-width="1.25" stroke-linecap="round">' +
    '<path d="M89 15Q114 7 139 15M139 29Q114 37 89 29M70 14C47-5 47 49 70 30M158 14C181-5 181 49 158 30"/>' +
    '<circle cx="80" cy="22" r="12"/><circle cx="148" cy="22" r="12" stroke="var(--p-b)"/></g>' +
    '<path fill="var(--p-e)" d="m140 16-5-1 2-4zM88 28l5 1-2 4zM71 29l-2 5-3-3zM157 29l2 5 3-3z"/>' +
    '<circle fill="var(--p-ink)" cx="80" cy="22" r="10"/><circle fill="var(--p-b)" cx="148" cy="22" r="10"/>' +
    '<g font-family="Georgia, serif" text-anchor="middle" font-weight="bold">' +
    '<g fill="var(--p-bg)" font-size="14" font-style="italic"><text x="80" y="26.5">1</text><text x="148" y="26.5">2</text></g>' +
    '<g fill="var(--p-ink)" font-size="10"><text x="37" y="25">0.5</text><text x="114" y="8">0.5</text>' +
    '<text x="114" y="43">0.2</text><text x="191" y="25">0.8</text></g></g></svg>';

  // This order also determines the pinned Deluxe collection.
  var scenes = {
    'markov-blackboard': markov,
    'zima-blue': zima,
    'attack-on-titan': wings,
    'ghost-of-tsushima': tsushima,
    'slam-dunk': shohoku,
    'guns-n-roses': '', // Existing CSS rose and gold rule.
    'unknown-pleasures': pulsar,
    'cyberpunk-edgerunners': circuit,
    'kanagawa': fuji,
    'aladdin-sane': lightning,
    'dark-side-of-the-moon': prism
  };

  QL.DELUXE_IDS = Object.keys(scenes);
  QL.isDeluxe = function (p) { return Object.hasOwn(scenes, p.id); };
  QL.paletteRule = function (p) {
    if (QL.isDeluxe(p)) return scenes[p.id];
    var side = drawing(52, '<g transform="translate(0 .5)" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round">' +
      frames[p.g] + '</g>');
    return side + QL.icon(p) + side;
  };
})(window.QL);
