/** Reading the receipts a page embeds. The format and its writer are in `@seedprotocol/eas/lite`. */
import { parseReceipt, ReceiptError, SEED_RECEIPT_TYPE, type SeedReceipt } from '@seedprotocol/eas/lite'

export { parseReceipt, ReceiptError, type SeedReceipt }

const SELECTOR = `script[type="${SEED_RECEIPT_TYPE}"]`

/**
 * Every receipt block of a document, in document order, or the receipt one JSON string holds.
 * @throws ReceiptError naming the block (from 0) that isn't a receipt
 */
export function readReceipt(source: Document | string): SeedReceipt[] {
  const texts =
    typeof source === 'string'
      ? [source]
      : Array.from(source.querySelectorAll(SELECTOR), (block) => block.textContent ?? '')
  return texts.map((text, i) => {
    try {
      return parseReceipt(JSON.parse(text))
    } catch (error) {
      const path = error instanceof ReceiptError ? error.path : ''
      throw new ReceiptError(path, `receipt block ${i}: ${(error as Error).message}`, { cause: error })
    }
  })
}
