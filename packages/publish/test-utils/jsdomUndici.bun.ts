// jsdom 28 and later build their resource loader on undici's interceptors. Bun answers
// `require('undici')` with its own built-in module, which has no `interceptors.decompress`, so
// `new JSDOM()` throws. Point the specifier at the undici package jsdom depends on.
import { mock } from 'bun:test'
import { createRequire } from 'node:module'

const requireFromJsdom = createRequire(import.meta.resolve('jsdom'))
const undiciEntry = requireFromJsdom.resolve('undici/package.json').replace(/package\.json$/, 'index.js')
const undici = requireFromJsdom(undiciEntry)
mock.module('undici', () => undici)
