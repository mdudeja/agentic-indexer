/** Content hash stored in `files.hash`: 64-bit wyhash, hex. Used only to detect changes, never for security. */
export function hashContent(bytes: Uint8Array): string {
  return Bun.hash.wyhash(bytes).toString(16).padStart(16, '0')
}
