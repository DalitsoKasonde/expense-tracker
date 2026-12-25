/**
 * A key naming one save, so the server can tell a retry from a second entry.
 *
 * `crypto.randomUUID` exists only on secure origins; the app is also opened over
 * plain http on a home network, so the bytes are drawn directly.
 */
export function newIdempotencyKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `entry:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
