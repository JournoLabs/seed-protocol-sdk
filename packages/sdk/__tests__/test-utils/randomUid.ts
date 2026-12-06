/**
 * A fresh attestation-style uid (`0x` + 64 hex chars). Browser test files on one worker share one
 * database, and `seeds.uid` and `versions.uid` are unique for attested values, so a test that writes
 * a uid into one of those tables must not use a constant another file may also write.
 */
export function randomUid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}
