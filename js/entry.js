// This page runs only on the verified Render alias, before login.
(async () => {
  'use strict';
  const link = document.querySelector('a[data-primary]');
  const primary = link.dataset.primary;
  const destination = link.getAttribute('href');
  let target = destination;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(primary + '/api/health', {
      credentials:'omit', cache:'no-store', redirect:'error', signal:controller.signal
    });
    if (response.ok && (await response.json()).ok === true) target = primary + destination;
  } catch {
    // An unavailable primary host leaves the fixed same-origin link usable.
  } finally {
    clearTimeout(timer);
  }
  location.replace(target);
})();
