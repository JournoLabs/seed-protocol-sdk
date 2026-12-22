import { assign } from 'xstate'

export const assignRestoreStatus = assign(({ event }) => ({
  restoreStatus: (event as unknown as { status: import('../actors/restoreFromDb').PublishRestoreStatus }).status,
}))
