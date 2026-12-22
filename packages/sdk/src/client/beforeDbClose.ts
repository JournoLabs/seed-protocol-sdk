import debug from 'debug'

const logger = debug('seedSdk:client:beforeDbClose')

type BeforeDbCloseHook = () => Promise<void>

const hooks = new Set<BeforeDbCloseHook>()

/**
 * Calls `hook` each time the client stops (`client.stop`, `client.unload`, a reset), while the app
 * database is still open, and closes the database once the hook's promise settles. For packages
 * built on the SDK that write to its database: `@seedprotocol/publish` finishes its queued
 * `publish_processes` writes here. A hook that rejects is logged and doesn't keep the client from
 * stopping; one that never settles does. Returns a function that removes the hook.
 */
export function beforeDbClose(hook: BeforeDbCloseHook): () => void {
  hooks.add(hook)
  return () => {
    hooks.delete(hook)
  }
}

/** Runs every hook and waits for all of them. Never rejects. */
export async function runBeforeDbCloseHooks(): Promise<void> {
  await Promise.all(
    [...hooks].map(async (hook) => {
      try {
        await hook()
      } catch (error) {
        logger('beforeDbClose hook failed:', error)
      }
    }),
  )
}
