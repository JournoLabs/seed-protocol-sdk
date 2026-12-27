import { beforeEach, describe, expect, mock, test } from 'bun:test'

const calls: Array<{ owned: string[]; watched: string[] }> = []
const stored = { owned: ['0x0000000000000000000000000000000000000001'], watched: ['0x00000000000000000000000000000000000000ee'] }
const claimed: string[] = []
let initialized = true
let ready: Array<() => void> = []
/** Runs inside the next setAddresses, before it resolves. */
let duringSetAddresses: (() => void) | undefined

mock.module('@seedprotocol/sdk', () => ({
  client: {
    isInitialized: () => initialized,
    onReady: (cb: () => void) => (initialized ? cb() : ready.push(cb)),
    getAddresses: async () => ({ ...stored }),
    setAddresses: async (next: { owned: string[]; watched: string[] }) => {
      calls.push(next)
      duringSetAddresses?.()
      duringSetAddresses = undefined
    },
    claimUnpublishedDrafts: async (address: string) => {
      claimed.push(address)
    },
  },
}))

const { clearPublishWallet, getPublishWallet, setPublishWallet } = await import('./publishWalletRegistry')

const A = '0x00000000000000000000000000000000000000aa'
const B = '0x00000000000000000000000000000000000000bb'
const walletOf = (address: string) => ({ signer: { address }, txSender: { address } }) as never

const finishInit = () => {
  initialized = true
  for (const cb of ready.splice(0)) cb()
}

beforeEach(() => {
  calls.length = 0
  claimed.length = 0
  initialized = true
  ready = []
  duringSetAddresses = undefined
})

describe('setPublishWallet', () => {
  test('replaces owned addresses with the wallet and keeps watched ones', async () => {
    const wallet = '0x00000000000000000000000000000000000000aa'
    await setPublishWallet({
      signer: { address: wallet },
      txSender: { address: wallet },
    } as never)
    expect(calls).toEqual([{ owned: [wallet], watched: stored.watched }])
    expect(claimed).toEqual([wallet])
  })

  test('disconnecting clears owned addresses and keeps watched ones', async () => {
    await clearPublishWallet()
    expect(getPublishWallet()).toBeNull()
    expect(calls).toEqual([{ owned: [], watched: stored.watched }])
  })

  test('a disconnect while the client initializes leaves nothing owned and claims no drafts', async () => {
    initialized = false
    const registering = setPublishWallet(walletOf(A))
    await clearPublishWallet()
    finishInit()
    await registering
    expect(getPublishWallet()).toBeNull()
    expect(calls).toEqual([])
    expect(claimed).toEqual([])
  })

  test('a second wallet registered while the client initializes is the only one saved', async () => {
    initialized = false
    const first = setPublishWallet(walletOf(A))
    await clearPublishWallet()
    const second = setPublishWallet(walletOf(B))
    finishInit()
    await Promise.all([first, second])
    expect(calls).toEqual([{ owned: [B], watched: stored.watched }])
    expect(claimed).toEqual([B])
  })

  test('a disconnect while the addresses are read saves nothing for the wallet', async () => {
    const registering = setPublishWallet(walletOf(A))
    await Promise.all([registering, clearPublishWallet()])
    expect(calls).toEqual([{ owned: [], watched: stored.watched }])
    expect(claimed).toEqual([])
  })

  test('a disconnect while the addresses are saved claims no drafts and ends with nothing owned', async () => {
    let cleared: Promise<void> | undefined
    duringSetAddresses = () => {
      cleared = clearPublishWallet()
    }
    await setPublishWallet(walletOf(A))
    await cleared
    expect(claimed).toEqual([])
    expect(calls.at(-1)).toEqual({ owned: [], watched: stored.watched })
  })
})
