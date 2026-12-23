/**
 * Cert Buddy service worker: hands out turns to write.
 *
 * Every tab and the popup save to the same storage blob, and they share no
 * memory or origin, so only the extension's worker can order them. A page
 * connects, waits for 'go', saves, then disconnects. Closing the tab
 * disconnects too, so a turn can't be left held. store.js does the writing.
 */
let turn = Promise.resolve();

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'certbuddy.lock') return;
  let open = true;
  // Listen now, not when the turn comes: the page may be gone by then.
  const closed = new Promise((done) => port.onDisconnect.addListener(() => {
    open = false;
    done();
  }));
  turn = turn.then(() => {
    if (!open) return;
    port.postMessage('go');
    return closed;
  }).catch((e) => console.debug('[Cert Buddy] write turn failed', e));
});
