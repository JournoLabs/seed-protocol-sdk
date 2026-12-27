import {
  KNOWN_ARWEAVE_GATEWAYS,
  parseArweaveTransactionLink,
  rehostArweaveLinksInHtml,
} from '@seedprotocol/arweave'
import { describe, expect, it } from 'vitest'
import { normalizeArweaveLinks } from '../src/html/links.js'

const TX = 'Ab3_-'.padEnd(43, 'x')
const TX2 = 'Zz9'.padEnd(43, 'y')

const LOCAL = ['http://localhost:8787']
const READER = ['https://reader.example', 'https://arweave.net', 'https://permagate.io']
const PROXY = 'https://app.example/api/seed-gateway'

/** The Html `packages/arweave/__tests__/htmlLinks.test.ts` re-hosts, then cases written here. */
const fixtures: Record<string, string> = {
  'src, href and poster':
    `<p><img src="https://ar.seedprotocol.io/raw/${TX}" alt="a"></p>` +
    `<a href="https://arweave.net/${TX2}">doc</a>` +
    `<video poster="ar://${TX}"></video>`,
  srcset: `<img srcset="https://ar.seedprotocol.io/raw/${TX} 1x, https://ar.seedprotocol.io/raw/${TX2} 2x">`,
  'comment, pre and a non-gateway link':
    `<!-- ar://${TX} -->\n<pre>\nhttps://arweave.net/raw/${TX}</pre>` +
    `<a HREF='https://blog.example/${TX}' class=x>keep</a><img src="ar://${TX2}">`,
  'raw link on another host': `<img src="https://elsewhere.example/a/raw/${TX}">`,
  'local, gateway and ar links':
    `<img src="http://127.0.0.1:1984/raw/${TX}">` +
    `<a href="https://ar.seedprotocol.io/${TX2}">doc</a>` +
    `<img src="ar://${TX2}">`,
  'bare link': `<img src="https://arweave.net/${TX}">`,
  'srcset with mixed candidates': `<img srcset="ar://${TX} 100w,\n  /local.png?a=1&b=2 200w, https://arweave.net/${TX2} 300w" sizes="50vw">`,
  'single-quoted and unquoted attributes': `<img SRC='https://arweave.net/raw/${TX}' alt='a "b"'><a href=ar://${TX2}>x</a><video poster = 'ar://${TX}'/>`,
  'link in script text': `<script>const a = '<img src="https://arweave.net/raw/${TX}">'</script><img src="ar://${TX2}">`,
  'link in other raw text': ['style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']
    .map((tag) => `<${tag}><a href="ar://${TX}"></${tag}>`)
    .join('') + `<a href="ar://${TX2}">x</a>`,
  'entities in a query': `<a href="https://arweave.net/raw/${TX}?a=1&amp;b=2">x</a><a href="ar://${TX}?a=1&b=2&c">y</a><a href="ar://${TX}?q=&quot;a&#39;&#x20;b&amp">z</a>`,
  'unencoded characters in the rest': `<a href="ar://${TX}/a b.html?q=é#t u">x</a><a href="  https://arweave.net/raw/${TX}?  ">y</a>`,
  'line endings in values': `<img\r\nsrc="https://arweave.net/raw/${TX}"\r\nsrcset="ar://${TX} 1x,\r\nar://${TX2} 2x">\r\n`,
  'tag-like text': `a < b <3 </ x> <a title="1 > 0" href="ar://${TX}">x</a><!--> <img src="ar://${TX2}">`,
  'duplicate attribute': `<a href="ar://${TX}" href="https://arweave.net/raw/${TX2}">x</a>`,
  'raw-text names inside svg and math':
    `<svg><style/></svg><a href="ar://${TX}">a</a><svg><title><a href="ar://${TX2}">b</a></title>` +
    `<style><a href="ar://${TX}"></a></style></svg><math><textarea><a href="ar://${TX2}"></a></textarea></math>`,
  'raw text again after svg': `<svg><p><title><a href="ar://${TX}"></title><a href="ar://${TX2}">x</a>`,
  'raw text in foreignObject': `<svg><foreignObject><textarea><a href="ar://${TX}"></textarea></foreignObject></svg><img src="ar://${TX2}">`,
  'CDATA in Html content': `<![CDATA[><a href="ar://${TX}">]]>`,
  'template and svg': `<template><img src="ar://${TX}"></template><svg><image href="ar://${TX}" xlink:href="ar://${TX2}"/></svg>`,
}

describe('normalizeArweaveLinks', () => {
  it.each(Object.entries(fixtures))('compares equal after re-hosting: %s', (_name, stored) => {
    for (const baseUrls of [LOCAL, READER]) {
      const shown = rehostArweaveLinksInHtml(stored, { baseUrls })
      expect(shown).not.toBe(stored)
      expect(normalizeArweaveLinks(shown, { side: 'shown', bases: baseUrls })).toBe(normalizeArweaveLinks(stored))
    }
  })

  it.each([
    ['raw', `<img src="ar://${TX}">`],
    ['bare', `<img src="https://arweave.net/${TX}">`],
  ])('compares a %s link equal on a base with a path prefix', (_form, stored) => {
    const shown = rehostArweaveLinksInHtml(stored, { baseUrls: [PROXY] })
    expect(shown).not.toBe(stored)
    for (const base of [PROXY, `${PROXY}/`]) {
      expect(normalizeArweaveLinks(shown, { side: 'shown', bases: [base] })).toBe(normalizeArweaveLinks(stored))
    }
  })

  it.each([
    ['another host', `https://evil.example/raw/${TX}`],
    ['another host, bare', `https://evil.example/${TX}`],
    ['a gateway outside the bases', `https://arweave.net/raw/${TX}`],
    ['the base host over another scheme', `https://localhost:8787/raw/${TX}`],
    ['a path under the base', `http://localhost:8787/other/raw/${TX}`],
    ['a protocol-relative URL', `//localhost:8787/raw/${TX}`],
  ])('differs when the shown link is on %s', (_name, url) => {
    const stored = `<script src="https://arweave.net/raw/${TX}"></script>`
    const shown = `<script src="${url}"></script>`
    expect(normalizeArweaveLinks(shown, { side: 'shown', bases: LOCAL })).not.toBe(normalizeArweaveLinks(stored))
  })

  it('differs when the shown link is outside the path prefix of its base', () => {
    const stored = `<img src="https://arweave.net/raw/${TX}">`
    for (const url of [`https://app.example/raw/${TX}`, `https://app.example/api/seed-gateway-2/raw/${TX}`]) {
      expect(normalizeArweaveLinks(`<img src="${url}">`, { side: 'shown', bases: [PROXY] })).not.toBe(normalizeArweaveLinks(stored))
    }
  })

  it('compares a bare link on one of the reader bases equal on both sides', () => {
    const bases = ['https://reader.example', 'https://media.example/ar']
    const stored = `<img src="https://media.example/ar/${TX}/i.png?v=1">`
    const shown = rehostArweaveLinksInHtml(stored, { baseUrls: bases })
    expect(shown).not.toBe(stored)
    const normalized = normalizeArweaveLinks(stored, { side: 'stored', bases })
    expect(normalized).toBe(`<img src="ar+bare://${TX}/i.png?v=1">`)
    expect(normalizeArweaveLinks(shown, { side: 'shown', bases })).toBe(normalized)
  })

  it('tokenises a shown /raw/ link only when it is first under the base', () => {
    const html = `<a href="https://app.example/raw/evil.html/raw/${TX}">x</a>`
    expect(normalizeArweaveLinks(html, { side: 'shown', bases: ['https://app.example'] })).toBe(html)
  })

  it('takes unmatched end tags inside many open <svg> in linear time', () => {
    const html = `${'<svg>'.repeat(40_000)}${'</a>'.repeat(40_000)}`
    const started = performance.now()
    expect(normalizeArweaveLinks(html)).toBe(html)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('reads the same stored links as the re-host function with no base URLs', () => {
    const hosts = [...KNOWN_ARWEAVE_GATEWAYS, 'evil.example', 'x.arweave.net', 'g8way.ar-io.net', 'arweave.net.evil.example']
    const urls = hosts.flatMap((host) => [
      `https://${host}/${TX}`,
      `https://${host}:8443/${TX}/i.html?v=1`,
      `https://sub.${host}/${TX}`,
      `https://${host}/p/${TX}`,
      `https://${host}/p/raw/${TX}`,
    ])
    for (const url of urls) {
      const html = `<a href="${url}">x</a>`
      expect([url, normalizeArweaveLinks(html) !== html]).toEqual([
        url,
        parseArweaveTransactionLink(url, { baseUrls: [] }) !== undefined,
      ])
    }
  })

  it('keeps a legacy entity without `;` different from the literal text', () => {
    for (const name of ['copy', 'reg', 'sect', 'not']) {
      expect(normalizeArweaveLinks(`<a href="ar://${TX}?q=&${name} ">d</a>`)).not.toBe(
        normalizeArweaveLinks(`<a href="ar://${TX}?q=&amp;${name} ">d</a>`),
      )
    }
  })

  it('takes a script full of `<!--` in linear time', () => {
    const html = `<script>${'<!--'.repeat(20_000)}</script><a href="ar://${TX}">x</a>`
    const started = performance.now()
    expect(normalizeArweaveLinks(html)).toContain(`ar+raw://${TX}`)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('writes the form, id and rest, and no host', () => {
    expect(
      normalizeArweaveLinks(`<a href='https://app.example/proxy/raw/${TX}?v=2#top'>a</a><a href="https://arweave.net/${TX2}/i.html">b</a>`),
    ).toBe(`<a href="ar+raw://${TX}?v=2#top">a</a><a href="ar+bare://${TX2}/i.html">b</a>`)
    expect(normalizeArweaveLinks(`<img src="ar://${TX}">`)).toBe(`<img src="ar+raw://${TX}">`)
  })

  const stored = `<p>Text</p><a href="https://arweave.net/raw/${TX}?v=1">doc</a>`

  it.each([
    ['transaction id', stored.replace(TX, TX2)],
    ['query', stored.replace('v=1', 'v=2')],
    ['form', stored.replace('/raw/', '/')],
    ['text', stored.replace('Text', 'Test')],
    ['link text', stored.replace('>doc<', '>dog<')],
    ['attribute name', stored.replace('href=', 'src=')],
    ['element', stored.replace('<p>Text</p>', '<div>Text</div>')],
    ['a hand-written token', stored.replace(`https://arweave.net/raw/${TX}`, `ar+raw://${TX}`)],
  ])('differs when the %s changes', (_name, changed) => {
    expect(changed).not.toBe(stored)
    expect(normalizeArweaveLinks(changed)).not.toBe(normalizeArweaveLinks(stored))
  })

  it.each([
    ['a comment', (url: string) => `<!-- <a href="${url}"> -->`],
    ['a script', (url: string) => `<script><a href="${url}"></script>`],
    ['a script with a nested script tag', (url: string) => `<script><!--<script></script><a href="${url}">`],
    ['plaintext', (url: string) => `<plaintext><a href="${url}">`],
    ['CDATA', (url: string) => `<svg><![CDATA[><a href="${url}">]]></svg>`],
    ['an unclosed tag', (url: string) => `<a href="${url}"`],
    ['another attribute', (url: string) => `<a title='href="${url}"'>x</a>`],
    ['text', (url: string) => `<p>href="${url}"</p>`],
    ['an ignored duplicate', (url: string) => `<a href="/x" href="${url}">x</a>`],
    ['xlink:href', (url: string) => `<svg><image xlink:href="${url}"/></svg>`],
    ['an end tag', (url: string) => `<a></a href="${url}">`],
  ])('leaves a link in %s as written', (_name, wrap) => {
    const html = wrap(`https://arweave.net/raw/${TX}`)
    expect(normalizeArweaveLinks(html)).toBe(html)
  })

  it('leaves links it cannot read as written', () => {
    const html =
      `<a href="ar://my-name">a</a><a href="/raw/${TX}">b</a><a href="https://h.example/x/${TX}">c</a>` +
      `<a href="ar://${TX}?q=&eacute;">d</a><a href="ar://${TX}?q=&#x80;">e</a>`
    expect(normalizeArweaveLinks(html)).toBe(html)
  })

  it('keeps a literal entity name different from the reference', () => {
    expect(normalizeArweaveLinks(`<a href="ar://${TX}?q=&amp;eacute;">d</a>`)).not.toBe(
      normalizeArweaveLinks(`<a href="ar://${TX}?q=&eacute;">d</a>`),
    )
  })
})
