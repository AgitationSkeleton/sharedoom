// Injected into every test page before any page script runs.
// Headless Chromium on Windows still clips the REAL cursor when a page takes
// pointer lock, so tests must never lock the pointer, the keyboard, or go
// fullscreen. The page sees calls succeed; nothing reaches the OS.
(() => {
  const ok = () => Promise.resolve();
  Element.prototype.requestPointerLock = function () { window.__lockRequests = (window.__lockRequests || 0) + 1; return ok(); };
  Element.prototype.requestFullscreen = ok;
  Element.prototype.webkitRequestFullscreen = ok;
  if (navigator.keyboard) navigator.keyboard.lock = ok;
  window.__testNoLock = true;
})();
