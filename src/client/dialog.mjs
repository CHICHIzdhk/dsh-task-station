/** Return focus only to a still-connected opener; closing a dialog must not scroll the list. */
export function mountDialog(dialog, document) {
  const opener = document.activeElement;
  dialog.showModal();
  return () => {
    dialog.close();
    if (opener?.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
  };
}
