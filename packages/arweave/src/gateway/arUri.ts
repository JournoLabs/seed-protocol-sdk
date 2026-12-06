/**
 * The transaction id in an `ar://<tx>` URI, or undefined when `id` isn't one. A path, query or
 * fragment after the id (`ar://<tx>/index.html`) makes it not an id: it names something inside the
 * transaction, which a `/raw/<tx>` URL doesn't address.
 */
export function arUriTxId(id: string): string | undefined {
  return /^ar:\/\/([^/?#]+)$/i.exec(id.trim())?.[1]
}
