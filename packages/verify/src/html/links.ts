/**
 * Compare Html a reader shows with the stored body. Readers re-host Arweave links before showing
 * Html (ADR 0025, `rehostArweaveLinksInHtml` in `@seedprotocol/arweave`), so the two differ in link
 * hosts and in how the rewritten attributes are written. `normalizeArweaveLinks` removes both
 * differences: run it on the stored body as `side: 'stored'` and on the shown body as
 * `side: 'shown'`, both with the base URLs the reader re-hosts onto.
 *
 * A scanner, not a parser. Where it can't tell that the parser would read an attribute, it leaves
 * the bytes as written, which can only make two bodies compare different.
 */

const TX_ID = '[A-Za-z0-9_-]{43}'
const AR_URL = new RegExp(`^ar://(${TX_ID})([/?#].*)?$`)
const RAW_PATH = new RegExp(`/raw/(${TX_ID})(/.*)?$`)
const BARE_PATH = new RegExp(`^/(${TX_ID})(/.*)?$`)
const RAW_UNDER_BASE = new RegExp(`^/raw/(${TX_ID})(/.*)?$`)

/** `KNOWN_ARWEAVE_GATEWAYS` in `@seedprotocol/arweave`; links.test.ts holds the two in step. */
const GATEWAYS = ['arweave.net', 'zigza.xyz', 'ar.seedprotocol.io', 'permagate.io']

/** `isKnownArweaveGatewayHostname` in `@seedprotocol/arweave`. */
function isGatewayHostname(hostname: string): boolean {
  if (hostname.endsWith('arweave.net') || hostname.endsWith('ar-io.net')) return true
  return GATEWAYS.some((gateway) => hostname === gateway || hostname.endsWith(`.${gateway}`))
}

type Base = { origin: string; path: string }

/** Which body is being normalized, and the reader's base URLs. */
type Links = { side: 'stored' | 'shown'; bases: readonly Base[] }

/** Base URLs as origin and path prefix (no trailing slash); ones that don't parse are dropped. */
function parseBases(bases: readonly string[]): Base[] {
  return bases.flatMap((base) => {
    try {
      const url = new URL(base)
      return [{ origin: url.origin, path: url.pathname.replace(/\/+$/, '') }]
    } catch {
      return []
    }
  })
}

function token(form: 'raw' | 'bare', match: RegExpExecArray, suffix: string): string {
  return `ar+${form}://${match[1]}${match[2] ?? ''}${suffix}`
}

/** The token for `/raw/<id>` or `/<id>` directly under one of `bases`. */
function baseToken(url: URL, bases: readonly Base[]): string | undefined {
  const suffix = url.search + url.hash
  for (const base of bases) {
    if (url.origin !== base.origin || !url.pathname.startsWith(`${base.path}/`)) continue
    const path = url.pathname.slice(base.path.length)
    const raw = RAW_UNDER_BASE.exec(path)
    if (raw) return token('raw', raw, suffix)
    const bare = BARE_PATH.exec(path)
    if (bare) return token('bare', bare, suffix)
  }
  return undefined
}

/**
 * The token for a link in the stored body, in the order `parseArweaveTransactionLink` reads one:
 * `/raw/<id>` on any host, `/<id>` under one of `bases`, `/<id>` on a gateway.
 */
function storedToken(url: URL, bases: readonly Base[]): string | undefined {
  const suffix = url.search + url.hash
  const raw = RAW_PATH.exec(url.pathname)
  if (raw) return token('raw', raw, suffix)
  const based = baseToken(url, bases)
  if (based) return based
  const bare = isGatewayHostname(url.hostname) ? BARE_PATH.exec(url.pathname) : null
  return bare ? token('bare', bare, suffix) : undefined
}

/** `ar+raw://<id><rest>` or `ar+bare://<id><rest>`; undefined when `url` isn't a link to replace. */
function linkToken(url: string, links: Links): string | undefined {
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
  return ar || links.side === 'stored' ? storedToken(parsed, links.bases) : baseToken(parsed, links.bases)
}

/**
 * One URL's new value: its token when it is a link. A value that already starts with `ar+` is marked,
 * so Html that spells out a token doesn't compare equal to Html with the link.
 */
function canonicalUrl(url: string, links: Links): string | undefined {
  const link = linkToken(url, links)
  if (link !== undefined) return link
  const trimmed = url.trim()
  return trimmed.startsWith('ar+') ? `ar+literal:${trimmed}` : undefined
}

function canonicalSrcset(value: string, links: Links): string | undefined {
  let changed = false
  const out = value.split(',').map((candidate) => {
    const match = /^(\s*)(\S+)(.*)$/s.exec(candidate)
    const next = match ? canonicalUrl(match[2]!, links) : undefined
    if (!match || next === undefined) return candidate
    changed = true
    return `${match[1]}${next}${match[3]}`
  })
  return changed ? out.join(',') : undefined
}

const URL_ATTRIBUTES = new Set(['href', 'src', 'srcset', 'poster'])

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

/** The other names the parser also reads without `;`. */
const LEGACY_REFERENCES = new Set(
  (
    'AElig Aacute Acirc Agrave Aring Atilde Auml COPY Ccedil ETH Eacute Ecirc Egrave Euml Iacute Icirc ' +
    'Igrave Iuml Ntilde Oacute Ocirc Ograve Oslash Otilde Ouml REG THORN Uacute Ucirc Ugrave Uuml ' +
    'Yacute aacute acirc acute aelig agrave aring atilde auml brvbar ccedil cedil cent copy curren deg ' +
    'divide eacute ecirc egrave eth euml frac12 frac14 frac34 iacute icirc iexcl igrave iquest iuml ' +
    'laquo macr micro middot not ntilde oacute ocirc ograve ordf ordm oslash otilde ouml para plusmn ' +
    'pound raquo reg sect shy sup1 sup2 sup3 szlig thorn times uacute ucirc ugrave uml uuml yacute yen yuml'
  ).split(' '),
)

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
      if (name === 'apos' || all![offset! + match.length] === '=') return match
      if (char === undefined && LEGACY_REFERENCES.has(name)) unreadable = true
      return char ?? match
    },
  )
  return unreadable ? undefined : decoded
}

/** The attribute rewritten as `rehostArweaveLinksInHtml` writes one, or undefined to keep it. */
function canonicalAttribute(name: string, rawValue: string, links: Links): string | undefined {
  const value = decodeAttributeValue(rawValue)
  if (value === undefined) return undefined
  const next = name === 'srcset' ? canonicalSrcset(value, links) : canonicalUrl(value, links)
  if (next === undefined) return undefined
  return `${name}="${next.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
}

type Attribute = { name: string; start: number; end: number; value: string }
type Tag = { name: string; end: number; selfClosing: boolean; attributes: Attribute[] }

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
    if (html[i] === '>') return { name, end: i + 1, selfClosing: html[i - 1] === '/', attributes }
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

/** Elements inside `<svg>` and `<math>` whose content is read as Html again. */
const HTML_INSIDE_FOREIGN = new Set(['foreignobject', 'desc', 'title', 'mi', 'mo', 'mn', 'ms', 'mtext'])

/** Start tags that end `<svg>` and `<math>` content. */
const BREAKOUT_TAGS = new Set(
  'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var'.split(
    ' ',
  ),
)

/**
 * Open `<svg>`, `<math>` and Html-inside-them elements; `foreign` is how their content is read.
 * `open` counts them by name, so an end tag that matches none costs no search.
 */
type Scopes = { stack: { name: string; foreign: boolean }[]; open: Map<string, number> }

const inForeignContent = (scopes: Scopes): boolean => scopes.stack.at(-1)?.foreign === true

function popScope(scopes: Scopes): string | undefined {
  const name = scopes.stack.pop()?.name
  if (name !== undefined) scopes.open.set(name, scopes.open.get(name)! - 1)
  return name
}

function updateScopes(scopes: Scopes, tag: Tag, isEndTag: boolean): void {
  if (isEndTag) {
    if (!scopes.open.get(tag.name)) return
    while (popScope(scopes) !== tag.name);
    return
  }
  const inForeign = inForeignContent(scopes)
  if (inForeign && BREAKOUT_TAGS.has(tag.name)) {
    while (inForeignContent(scopes)) popScope(scopes)
    return
  }
  if (tag.selfClosing) return
  const foreign = tag.name === 'svg' || tag.name === 'math'
  if (foreign || (inForeign && HTML_INSIDE_FOREIGN.has(tag.name))) {
    scopes.stack.push({ name: tag.name, foreign })
    scopes.open.set(tag.name, (scopes.open.get(tag.name) ?? 0) + 1)
  }
}

/** The index after the first match of `pattern` at or after `from`, else the end of `html`. */
function skipPast(html: string, pattern: RegExp, from: number): number {
  pattern.lastIndex = from
  return pattern.exec(html) ? pattern.lastIndex : html.length
}

/** Whether a script's text holds `<!--` then `<script`, which moves its end past `</script>`. */
function hasNestedScript(text: string): boolean {
  const comment = text.indexOf('<!--')
  return comment !== -1 && /<script[\t\n\f\r />]/i.test(text.slice(comment + 4))
}

/**
 * `html` with each Arweave link in an `href`, `src`, `srcset` or `poster` attribute replaced by its
 * form, transaction id and rest, dropping scheme, host and path prefix. An attribute holding a link
 * is rewritten as `name="value"`; all other bytes are kept. The result is for comparing, not showing.
 *
 * With `side: 'shown'`, a link is `ar://<id>` (the `raw` form), or `/raw/<id>` or `/<id>` directly
 * under one of `bases` (origin and optional path prefix), so a link moved to any other host stays as
 * written. With `side: 'stored'` (the default), it is also what `rehostArweaveLinksInHtml` reads
 * whatever its base URLs: `/raw/<id>` on any host, `/<id>` on an Arweave gateway.
 */
export function normalizeArweaveLinks(
  html: string,
  options: { side: 'stored' | 'shown'; bases?: readonly string[] } = { side: 'stored' },
): string {
  const links: Links = { side: options.side, bases: parseBases(options.bases ?? []) }
  const scopes: Scopes = { stack: [], open: new Map() }
  let out = ''
  let copied = 0
  let i = 0
  while ((i = html.indexOf('<', i)) !== -1) {
    if (html.startsWith('<!--', i)) {
      // `<!-->` and `<!--->` are whole comments, so the search starts on the opening dashes.
      i = skipPast(html, /--!?>/g, i + 2)
      continue
    }
    // CDATA only exists in `<svg>` and `<math>`; in Html it is a comment ending at the first `>`.
    if (inForeignContent(scopes) && html.startsWith('<![CDATA[', i)) {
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
    // How this tag was read, before it opens a scope of its own.
    const inForeign = inForeignContent(scopes)
    updateScopes(scopes, tag, isEndTag)
    if (isEndTag) continue
    for (const attr of tag.attributes) {
      if (!URL_ATTRIBUTES.has(attr.name)) continue
      const next = canonicalAttribute(attr.name, attr.value, links)
      if (next === undefined) continue
      out += html.slice(copied, attr.start) + next
      copied = attr.end
    }
    // Inside `<svg>` and `<math>` these names are ordinary elements.
    if (inForeign) continue
    if (tag.name === 'plaintext') break
    if (TEXT_ELEMENTS.has(tag.name)) {
      const close = new RegExp(`</${tag.name}(?=[\\t\\n\\f\\r />])`, 'gi')
      close.lastIndex = i
      const end = close.exec(html)?.index ?? html.length
      if (tag.name === 'script' && hasNestedScript(html.slice(i, end))) break
      i = end
    }
  }
  return out + html.slice(copied)
}
