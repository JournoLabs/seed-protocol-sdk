import { mock } from 'bun:test'

export const CLIENT_ID = 'test-client'
export const BARE_KEY = `walletToken-${CLIENT_ID}`
export const MANAGED = '0x00000000000000000000000000000000000000cc'
export const ADMIN = '0x00000000000000000000000000000000000000ad'

type InAppOptions = {
  storage: { getItem: (key: string) => Promise<string | null> }
  executionMode: { mode: string }
}

/**
 * Replaces thirdweb's `inAppWallet` with one that, like the real one, restores a session only from
 * the token in the storage it was given. Import the module under test after calling this.
 */
export async function mockInAppWallet(): Promise<void> {
  const realWallets = await import('thirdweb/wallets')
  mock.module('thirdweb/wallets', () => ({
    ...realWallets,
    inAppWallet: ({ storage, executionMode }: InAppOptions) => {
      let account: { address: string } | undefined
      return {
        id: 'inApp',
        autoConnect: async () => {
          if (!(await storage.getItem(BARE_KEY))) throw new Error('No session')
          account = { address: executionMode.mode === 'EIP4337' ? MANAGED : ADMIN }
          return account
        },
        getAccount: () => account,
      }
    },
  }))
}

/** In-memory Web Storage; bun has no localStorage or sessionStorage. */
export function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  }
}
