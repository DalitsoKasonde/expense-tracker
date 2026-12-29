/** Full page loads, so nothing held in memory for the last person survives them. */
export function replaceWithLogin() {
  window.location.replace("/login");
}

export function reloadPage() {
  window.location.reload();
}
