import { describe, expect, it } from 'vitest'
import { createFeed } from '../src/index'

const post = {
  id: '0xseed1',
  guid: 'urn:example:post-1',
  title: 'Post 1',
  link: 'https://example.com/posts/1',
  description: 'A short summary',
  content: '<p>Body &amp; more</p>',
  pubDate: 'Tue, 21 Oct 2026 12:00:00 GMT',
}

const entryOf = (xml: string) => xml.slice(xml.indexOf('<entry>'), xml.indexOf('</entry>'))

describe('createFeed Atom text', () => {
  it("writes each entry's title, summary and content", async () => {
    const entry = entryOf(await createFeed([post as any], 'post', 'atom'))
    expect(entry).toMatch(/<title>(<!\[CDATA\[)?Post 1(\]\]>)?<\/title>/)
    expect(entry).toMatch(/<summary>(<!\[CDATA\[)?A short summary(\]\]>)?<\/summary>/)
    expect(entry).toContain('<content type="html">')
    expect(entry).toContain('Body &amp; more')
  })

  it("writes the feed's title, subtitle and author", async () => {
    const xml = await createFeed([post as any], 'post', 'atom', undefined, undefined, undefined, undefined, undefined, {
      title: 'My Site',
      description: 'About my site',
      author: { name: 'Editor', email: 'editor@example.com' },
    })
    const head = xml.slice(0, xml.indexOf('<entry>'))
    expect(head).toMatch(/<title>(<!\[CDATA\[)?My Site - Posts(\]\]>)?<\/title>/)
    expect(head).toMatch(/<subtitle>(<!\[CDATA\[)?About my site(\]\]>)?<\/subtitle>/)
    expect(head).toMatch(/<author>\s*<name>(<!\[CDATA\[)?Editor(\]\]>)?<\/name>/)
  })
})
