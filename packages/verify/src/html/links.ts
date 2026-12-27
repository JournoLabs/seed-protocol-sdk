/**
 * Compare Html a reader shows with the stored body. Readers re-host Arweave links before showing
 * Html (ADR 0025, `rehostArweaveLinksInHtml` in `@seedprotocol/arweave`), so the two differ in link
 * hosts and in how the rewritten attributes are written. `normalizeArweaveLinks` removes both
 * differences; run it on both sides.
 *
 * A scanner, not a parser. Where it can't tell that the parser would read an attribute, it leaves
 * the bytes as written, which can only make two bodies compare different.
 */

const TX_ID = '[A-Za-z0-9_-]{43}'
const AR_URL = new RegExp(`^ar://(${TX_ID})([/?#].*)?$`)
const RAW_PATH = new RegExp(`/raw/(${TX_ID})(/.*)?$`)
const BARE_PATH = new RegExp(`^/(${TX_ID})(/.*)?$`)

/** `ar+raw://<id><rest>` or `ar+bare://<id><rest>`; undefined when `url` isn't an Arweave link. */
function linkToken(url: string): string | undefined {
  let raw = url.trim()
  const ar = AR_URL.exec(raw)
  // Re-hosting turns ar://<id> into <base>/raw/<id>, so read it as that URL: same rest encoding.
  if (ar) raw = `http://ar.invalid/raw/${ar[1]}${ar[2] ?? ''}`
  if (!/^https?:\/\//i.test(raw)) return undefined
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return undefined
  }
  const rawPath = RAW_PATH.exec(parsed.pathname)
  const match = rawPath ?? BARE_PATH.exec(parsed.pathname)
  if (!match) return undefined
  return `ar+${rawPath ? 'raw' : 'bare'}://${match[1]}${match[2] ?? ''}${parsed.search}${parsed.hash}`
}

/**
 * One URL's new value: its token when it is a link. A value that already starts with `ar+` is marked,
 * so Html that spells out a token doesn't compare equal to Html with the link.
 */
function canonicalUrl(url: string): string | undefined {
  const token = linkToken(url)
  if (token !== undefined) return token
  const trimmed = url.trim()
  return trimmed.startsWith('ar+') ? `ar+literal:${trimmed}` : undefined
}

function canonicalSrcset(value: string): string | undefined {
  let changed = false
  const out = value.split(',').map((candidate) => {
    const match = /^(\s*)(\S+)(.*)$/s.exec(candidate)
    const next = match ? canonicalUrl(match[2]!) : undefined
    if (!match || next === undefined) return candidate
    changed = true
    return `${match[1]}${next}${match[3]}`
  })
  return changed ? out.join(',') : undefined
}

const URL_ATTRIBUTES = new Set(['href', 'src', 'srcset', 'poster', 'data', 'action'])

const NAMED_REFERENCES: Record<string, string> = {
  amp: '&',
  AMP: '&',
  lt: '<',
  LT: '<',
  gt: '>',
  GT: '>',
  quot: '"',
  QUOT: '"',
  apos: "'",
  nbsp: '\u00a0',
}

/**
 * An attribute value as the parser reads it, for the references a URL is written with. Undefined
 * when it holds any other reference: the attribute is then left as written.
 */
function decodeAttributeValue(value: string): string | undefined {
  let unreadable = false
  const decoded = value.replace(/\r\n?/g, '\n').replace(
    /&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([A-Za-z][A-Za-z0-9]*)(;?))/g,
    (match: string, hex?: string, dec?: string, name?: string, semi?: string, offset?: number, all?: string) => {
      if (name === undefined) {
        const code = hex === undefined ? Number.parseInt(dec!, 10) : Number.parseInt(hex, 16)
        // NUL, C1 controls, surrogates and out-of-range numbers are replaced by the parser.
        if (code === 0 || (code >= 0x80 && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) {
          unreadable = true
          return match
        }
        return String.fromCodePoint(code)
      }
      const char = Object.hasOwn(NAMED_REFERENCES, name) ? NAMED_REFERENCES[name] : undefined
      if (semi) {
        if (char === undefined) unreadable = true
        return char ?? match
      }
      // Without `;` only the old names decode, and not before `=`.
      if (char === undefined || name === 'apos' || all![offset! + match.length] === '=') return match
      return char
    },
  )
  return unreadable ? undefined : decoded
}

/** The attribute rewritten as `rehostArweaveLinksInHtml` writes one, or undefined to keep it. */
function canonicalAttribute(name: string, rawValue: string): string | undefined {
  const value = decodeAttributeValue(rawValue)
  if (value === undefined) return undefined
  const next = name === 'srcset' ? canonicalSrcset(value) : canonicalUrl(value)
  if (next === undefined) return undefined
  return `${name}="${next.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
}

type Attribute = { name: string; start: number; end: number; value: string }
type Tag = { name: string; end: number; attributes: Attribute[] }

const SPACE = /[\t\n\f\r ]/

/** The tag whose name starts at `from`; undefined when the input ends inside it. */
function readTag(html: string, from: number): Tag | undefined {
  let i = from
  const at = (pattern: RegExp): boolean => i < html.length && pattern.test(html[i]!)
  const skipSpace = (): void => {
    while (at(SPACE)) i++
  }
  while (i < html.length && !at(/[\t\n\f\r />]/)) i++
  const name = html.slice(from, i).toLowerCase()
  const attributes: Attribute[] = []
  const seen = new Set<string>()
  for (;;) {
    while (at(/[\t\n\f\r /]/)) i++
    if (i >= html.length) return undefined
    if (html[i] === '>') return { name, end: i + 1, attributes }
    const start = i
    i++ // a leading `=` is part of the name
    while (i < html.length && !at(/[\t\n\f\r />=]/)) i++
    const attrName = html.slice(start, i).toLowerCase()
    const nameEnd = i
    skipSpace()
    let value = ''
    let end = nameEnd
    if (html[i] === '=') {
      i++
      skipSpace()
      const quote = html[i]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1)
        if (close === -1) return undefined
        value = html.slice(i + 1, close)
        i = close + 1
      } else {
        const valueStart = i
        while (i < html.length && !at(/[\t\n\f\r >]/)) i++
        value = html.slice(valueStart, i)
      }
      end = i
    }
    // The parser keeps the first of two attributes with one name.
    if (!seen.has(attrName)) attributes.push({ name: attrName, start, end, value })
    seen.add(attrName)
  }
}

/** Elements whose content is text, not markup. */
const TEXT_ELEMENTS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
])

/** The index after the first match of `pattern` at or after `from`, else the end of `html`. */
function skipPast(html: string, pattern: RegExp, from: number): number {
  pattern.lastIndex = from
  return pattern.exec(html) ? pattern.lastIndex : html.length
}

/**
 * `html` with each Arweave link in an `href`, `src`, `srcset`, `poster`, `data` or `action`
 * attribute replaced by its form, transaction id and rest, dropping scheme and host (for `/raw/<id>`,
 * any path before it too). `ar://<id>` is the `raw` form. An attribute holding a link is rewritten as
 * `name="value"`; all other bytes are kept. The result is for comparing, not for showing.
 */
export function normalizeArweaveLinks(html: string): string {
  let out = ''
  let copied = 0
  let i = 0
  while ((i = html.indexOf('<', i)) !== -1) {
    if (html.startsWith('<!--', i)) {
      // `<!-->` and `<!--->` are whole comments, so the search starts on the opening dashes.
      i = skipPast(html, /--!?>/g, i + 2)
      continue
    }
    if (html.startsWith('<![CDATA[', i)) {
      i = skipPast(html, /\]\]>/g, i + 9)
      continue
    }
    const isEndTag = html[i + 1] === '/'
    const nameStart = i + (isEndTag ? 2 : 1)
    if (!/[A-Za-z]/.test(html[nameStart] ?? '')) {
      // `<!doctype>`, `<?…>` and `</ …>` run to the next `>`; any other `<` is text.
      i = isEndTag || html[i + 1] === '!' || html[i + 1] === '?' ? skipPast(html, />/g, i + 2) : i + 1
      continue
    }
    const tag = readTag(html, nameStart)
    if (!tag) break
    i = tag.end
    if (isEndTag) continue
    for (const attr of tag.attributes) {
      if (!URL_ATTRIBUTES.has(attr.name)) continue
      const next = canonicalAttribute(attr.name, attr.value)
      if (next === undefined) continue
      out += html.slice(copied, attr.start) + next
      copied = attr.end
    }
    if (tag.name === 'plaintext') break
    if (TEXT_ELEMENTS.has(tag.name)) {
      const close = new RegExp(`</${tag.name}(?=[\\t\\n\\f\\r />])`, 'gi')
      close.lastIndex = i
      const end = close.exec(html)?.index ?? html.length
      // `<!--<script` in a script moves its real end past this `</script>`; stop rewriting.
      if (tag.name === 'script' && /<!--[\s\S]*<script[\t\n\f\r />]/i.test(html.slice(i, end))) break
      i = end
    }
  }
  return out + html.slice(copied)
}
