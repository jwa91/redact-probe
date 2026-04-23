(() => {
  import(chrome.runtime.getURL('assets/extension-content.js')).catch((err) => {
    console.error('[redact-before-paste] failed to load content script', err);
  });
})();
