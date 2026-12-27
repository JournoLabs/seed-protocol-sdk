import React from 'react'
import { SEED_RECEIPT_TYPE, seedReceiptJson, type SeedReceipt as SeedReceiptData } from '@seedprotocol/eas/lite'

export type { SeedReceiptData }

/**
 * Embeds a verification receipt as a `<script type="application/seed-receipt+json">` data block.
 * Put it beside the content the receipt describes; `readReceipt` of `@seedprotocol/verify` reads it.
 * @throws ReceiptError naming the first field that is missing or wrongly encoded
 */
export function SeedReceipt({ receipt }: { receipt: SeedReceiptData }): React.ReactNode {
  return (
    <script
      type={SEED_RECEIPT_TYPE}
      // seedReceiptJson escapes every character that could end the element
      dangerouslySetInnerHTML={{ __html: seedReceiptJson(receipt) }}
    />
  )
}
