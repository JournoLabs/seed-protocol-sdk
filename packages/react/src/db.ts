import { isDbOpenState } from '@seedprotocol/sdk'
import { useClientSelector } from './client'

/**
 * Whether the app database is open. True once the client has opened it, false again if init
 * fails or restarts, or after `client.stop()`.
 */
export const useDbsAreReady = () => {
  const dbsAreReady = useClientSelector(
    (snapshot) => snapshot.status === 'active' && isDbOpenState(snapshot.value),
  )
  return {
    dbsAreReady,
  }
}
