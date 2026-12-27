import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { readReceipt } from '@seedprotocol/verify'
import { SeedHtml } from '../src/SeedHtml'
import { SeedReceipt, type SeedReceiptData } from '../src/SeedReceipt'
import vector from '../../verify/__tests__/vectors/related.json'

const receipt = vector.receipt as SeedReceiptData
const sanitize = (s: string) => s
const BLOCK = 'script[type="application/seed-receipt+json"]'

describe('SeedReceipt', () => {
  it('embeds a receipt right after the SeedHtml container', () => {
    render(<SeedHtml html="<p>x</p>" sanitize={sanitize} receipt={receipt} data-testid="wrap" />)
    expect(readReceipt(document)).toEqual([receipt])
    const container = screen.getByTestId('wrap')
    expect(container.innerHTML).toBe('<p>x</p>')
    expect(container.nextElementSibling?.matches(BLOCK)).toBe(true)
  })

  it('follows the output of render', () => {
    render(
      <SeedHtml
        html="<p>x</p>"
        sanitize={sanitize}
        receipt={receipt}
        render={({ html }) => (
          <article data-testid="article" dangerouslySetInnerHTML={{ __html: html }} />
        )}
      />,
    )
    expect(screen.getByTestId('article').nextElementSibling?.matches(BLOCK)).toBe(true)
    expect(readReceipt(document)).toEqual([receipt])
  })

  it('embeds the receipt when there is no body to show', () => {
    const { container } = render(<SeedHtml html="" sanitize={sanitize} receipt={receipt} />)
    expect(container.children).toHaveLength(1)
    expect(readReceipt(document)).toEqual([receipt])
  })

  it('stays one script element when a key holds a closing script tag', () => {
    const hostile: SeedReceiptData = {
      ...receipt,
      properties: [{ ...receipt.properties[0]!, key: '</script><script>x</script>' }],
    }
    const { container } = render(<SeedReceipt receipt={hostile} />)
    expect(container.querySelectorAll('script')).toHaveLength(1)
    expect(readReceipt(document)).toEqual([hostile])

    // Server output is parsed as HTML, where an unescaped tag would end the block early
    const parsed = new DOMParser().parseFromString(
      renderToString(<SeedReceipt receipt={hostile} />),
      'text/html',
    )
    expect(parsed.querySelectorAll('script')).toHaveLength(1)
    expect(readReceipt(parsed)).toEqual([hostile])
  })

  it('is in server-rendered output once', () => {
    const out = renderToString(<SeedHtml html="<p>x</p>" sanitize={sanitize} receipt={receipt} />)
    expect(out.match(/application\/seed-receipt\+json/g)).toHaveLength(1)
    expect(readReceipt(new DOMParser().parseFromString(out, 'text/html'))).toEqual([receipt])
  })
})
