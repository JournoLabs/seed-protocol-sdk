/** A record value that is a link to stored content. */

const TX_ID = '[A-Za-z0-9_-]{43}'
/** Query builds a legacy item's URL from its attested bytes32 word. */
const TARGET = `(${TX_ID}|0x[0-9a-fA-F]{64})`

export type ArweaveUrl = {
  /** The transaction id, or a lowercase bytes32 word. */
  target: string
  /** `ar://`, or directly under a gateway or link base. */
  trusted: boolean
  host: string
}

const word = (target: string): string => (target.startsWith('0x') ? target.toLowerCase() : target)

/** Whether `url` is `/raw/<target>` or `/<id>` directly under `base`. */
function under(url: URL, base: string): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(base)
  } catch {
    return undefined
  }
  const prefix = parsed.pathname.replace(/\/+$/, '')
  if (url.origin !== parsed.origin || !url.pathname.startsWith(`${prefix}/`)) return undefined
  const path = url.pathname.slice(prefix.length)
  return (new RegExp(`^/raw/${TARGET}$`).exec(path) ?? new RegExp(`^/(${TX_ID})$`).exec(path))?.[1]
}

/** Undefined when `value` isn't a link naming stored content. */
export function arweaveUrl(value: string, bases: readonly string[]): ArweaveUrl | undefined {
  const ar = new RegExp(`^ar://(${TX_ID})$`).exec(value)
  if (ar) return { target: ar[1]!, trusted: true, host: 'ar://' }
  if (!/^https?:\/\/\S+$/i.test(value)) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  const { host } = url
  if (!url.search && !url.hash) {
    for (const base of bases) {
      const target = under(url, base)
      if (target) return { target: word(target), trusted: true, host }
    }
  }
  const target = (new RegExp(`/raw/${TARGET}$`).exec(url.pathname) ?? new RegExp(`/(${TX_ID})$`).exec(url.pathname))?.[1]
  if (!target) return undefined
  // Under a base but with a query or fragment: left to be compared as text.
  const onBase = bases.some((base) => under(url, base) !== undefined)
  return onBase ? undefined : { target: word(target), trusted: false, host }
}

export const untrusted = ({ host }: ArweaveUrl): string => `links to ${host}, not a trusted gateway or linkBase`
