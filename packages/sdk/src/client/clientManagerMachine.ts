import { ClientManagerContext } from "@/types"
import { assign, fromPromise, setup } from "xstate"
import { platformClassesInit, type InitEvent } from "./actors/platformClassesInit"
import { fileSystemInit } from "./actors/fileSystemInit"
import { dbInit } from "./actors/dbInit"
import { ClientManagerEvents, ClientManagerState, INIT_TIMEOUT_MS, MachineIds } from "@/client/constants"
import { addModelsToDb } from "./actors/addModelsToDb"
import { saveConfig } from "./actors/saveConfig"
import { processSchemaFiles } from "./actors/processSchemaFiles"
import { startCanonicalizeModelTypes } from "@/db/canonicalizeModelTypes"
import { startItemOutbox } from "@/outbox"

const {
  UNINITIALIZED,
  PLATFORM_CLASSES_INIT,
  FILE_SYSTEM_INIT,
  DB_INIT,
  SAVE_CONFIG,
  PROCESS_SCHEMA_FILES,
  ADD_MODELS_TO_DB,
  IDLE,
  INIT_FAILED,
} = ClientManagerState

const {
  UPDATE_CONTEXT,
  INIT_TIMED_OUT,
} = ClientManagerEvents

type StepInput = { context: ClientManagerContext }

function errorFromEvent(event: unknown, fallbackMessage: string): Error {
  const error = (event as { error?: unknown })?.error
  if (error instanceof Error) {
    return error
  }
  return new Error(String(error ?? fallbackMessage))
}

const failInit = (fallbackMessage: string) => ({
  target: INIT_FAILED,
  actions: {
    type: "assignInitError" as const,
    params: { fallbackMessage },
  },
})

/** For every init step. */
const failOnInitTimeout = (step: ClientManagerState) => ({
  [INIT_TIMED_OUT]: failInit(`client.init timed out after ${INIT_TIMEOUT_MS}ms in ${step}`),
})

export const clientManagerMachine = setup({
  types: {
    context: {} as ClientManagerContext,
    input: {} as ClientManagerContext | undefined,
  },
  // Each init step is one awaited function; a rejection moves the client to INIT_FAILED.
  actors: {
    platformClassesInit: fromPromise<Partial<ClientManagerContext>, { event: InitEvent }>(({ input }) =>
      platformClassesInit(input),
    ),
    fileSystemInit: fromPromise<void, StepInput>(({ input }) => fileSystemInit(input.context)),
    dbInit: fromPromise<void, StepInput>(({ input }) => dbInit(input.context)),
    saveConfig: fromPromise<void, StepInput>(({ input }) => saveConfig(input.context)),
    processSchemaFiles: fromPromise<ClientManagerContext['models'], StepInput>(({ input }) =>
      processSchemaFiles(input.context),
    ),
    addModelsToDb: fromPromise<void, StepInput>(({ input }) => addModelsToDb(input.context)),
  },
  actions: {
    assignInitError: assign(({ event }, params: { fallbackMessage: string }) => ({
      initError: errorFromEvent(event, params.fallbackMessage),
      isInitialized: false,
    })),
  },
}).createMachine({
  id: MachineIds.CLIENT_MANAGER,
  initial: UNINITIALIZED,
  context: ({ input }) => input as ClientManagerContext,
  on: {
    [UPDATE_CONTEXT]: {
      actions: assign(({ event, context }) => {
        return {
          ...context,
          ...event.context,
        }
      }),
    },
    init: {
      target: `.${PLATFORM_CLASSES_INIT}`,
      actions: assign({
        isInitialized: false,
        initError: undefined,
        // Set again by the first step. If that step fails, client.resetLocalData() must not find
        // the folder of an earlier init here.
        filesDir: undefined,
      }),
    },
  },
  states: {
    [UNINITIALIZED]: {},
    [PLATFORM_CLASSES_INIT]: {
      on: failOnInitTimeout(PLATFORM_CLASSES_INIT),
      invoke: {
        src: 'platformClassesInit',
        input: ({ event }) => ({ event: event as InitEvent }),
        onDone: {
          target: FILE_SYSTEM_INIT,
          actions: assign(({ event }) => event.output),
        },
        onError: failInit('Platform classes initialization failed'),
      },
    },
    [FILE_SYSTEM_INIT]: {
      on: failOnInitTimeout(FILE_SYSTEM_INIT),
      invoke: {
        src: 'fileSystemInit',
        input: ({ context }) => ({ context }),
        onDone: DB_INIT,
        onError: failInit('File system initialization failed'),
      },
    },
    [DB_INIT]: {
      on: failOnInitTimeout(DB_INIT),
      invoke: {
        src: 'dbInit',
        input: ({ context }) => ({ context }),
        onDone: SAVE_CONFIG,
        onError: failInit('Database initialization failed'),
      },
    },
    [SAVE_CONFIG]: {
      on: failOnInitTimeout(SAVE_CONFIG),
      invoke: {
        src: 'saveConfig',
        input: ({ context }) => ({ context }),
        onDone: PROCESS_SCHEMA_FILES,
        onError: failInit('Saving config failed'),
      },
    },
    [PROCESS_SCHEMA_FILES]: {
      on: failOnInitTimeout(PROCESS_SCHEMA_FILES),
      invoke: {
        src: 'processSchemaFiles',
        input: ({ context }) => ({ context }),
        onDone: {
          target: ADD_MODELS_TO_DB,
          actions: assign({ models: ({ event }) => event.output }),
        },
        onError: failInit('Schema processing failed'),
      },
    },
    [ADD_MODELS_TO_DB]: {
      on: failOnInitTimeout(ADD_MODELS_TO_DB),
      invoke: {
        src: 'addModelsToDb',
        input: ({ context }) => ({ context }),
        onDone: IDLE,
        onError: failInit('Adding models to database failed'),
      },
    },
    [INIT_FAILED]: {
      entry: assign({
        isInitialized: false,
      }),
    },
    [IDLE]: {
      entry: [
        assign({
          isInitialized: true,
        }),
        // Stored model types to the ADR 0008 form (html_page), so exact type filters find old rows.
        () => startCanonicalizeModelTypes(),
        // Registers the item appliers and resumes outbox ops left pending (a reload, a closed
        // leader tab) once this tab leads
        () => startItemOutbox(),
      ],
    },
  },
})
