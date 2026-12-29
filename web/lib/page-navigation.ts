/** Full page loads, so nothing held in memory for the last person survives them. */
export function replaceWithLogin() {
  window.location.replace("/login");
}

export function reloadPage() {
  window.location.reload();
}

const PUBLIC_PAGES = ["/", "/login", "/register", "/invite", "/forgot-password", "/reset-password", "/verify-email", "/privacy"];

/** Pages meant for people who are not signed in, and so showing nobody's figures. */
export function onPublicPage() {
  return PUBLIC_PAGES.includes(window.location.pathname);
}
