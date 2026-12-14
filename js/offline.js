/* offline.js — task 17. Opened from disk (file://), the page cannot fetch, so
 * it takes every bank from banks/bundle.js. Online it loads nothing here: the
 * catalog, then only the banks and figures a learner actually opens. */
if (location.protocol === 'file:') document.write('<script src="banks/bundle.js"><\/script>');
