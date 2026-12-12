// jsdom has the element but no modal methods. Unit tests dispatch the native
// cancel event explicitly. Actual top-layer focus is exercised in Chromium.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
}
