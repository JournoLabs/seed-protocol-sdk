const MACHINE_ID_SCOPE = '@seedSdk'

export enum MachineIds {
  CLIENT_MANAGER = `${MACHINE_ID_SCOPE}/clientManager`,
  EAS_SYNC_MANAGER = `${MACHINE_ID_SCOPE}/easSyncManager`,
  ITEM = `${MACHINE_ID_SCOPE}/item`,
}

export enum ClientManagerState {
  UNINITIALIZED = 'uninitialized',
  PLATFORM_CLASSES_INIT = 'platformClassesInit',
  FILE_SYSTEM_INIT = 'fileSystemInit',
  DB_INIT = 'dbInit',
  SAVE_CONFIG = 'saveConfig',
  ADD_MODELS_TO_DB = 'addModelsToDb',
  PROCESS_SCHEMA_FILES = 'processSchemaFiles',
  IDLE = 'idle',
  INIT_FAILED = 'initFailed',
}

export enum ClientManagerEvents {
  UPDATE_CONTEXT = 'updateContext',
  SAVE_APP_STATE_SUCCESS = 'saveAppStateSuccess',
  SAVE_APP_STATE_ERROR = 'saveAppStateError',
  SET_ADDRESSES = 'setAddresses',
  /** `client.init` passed {@link INIT_TIMEOUT_MS}: a running init step fails. Ignored in other states. */
  INIT_TIMED_OUT = 'initTimedOut',
}

/** How long `client.init` may take. Schema processing and OPFS file I/O can be slow. */
export const INIT_TIMEOUT_MS = 120_000
