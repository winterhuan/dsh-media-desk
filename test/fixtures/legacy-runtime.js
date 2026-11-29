/** Explicit pre-upgrade admission for compatibility tests; current UI routes use nativeRuntime directly. */
import { fileURLToPath } from 'node:url'
import { nativeRuntime } from './native-runtime.js'

export async function legacyRuntime(t, options = {}) {
  const runtime = await nativeRuntime(t, options)
  const start = runtime.start
  runtime.start = (patch = [], env = {}) => start([{ insert: [{ id: 'legacy-media-desk-fixture', name: fileURLToPath(new URL('./legacy-driver.js', import.meta.url)) }] }, ...patch], env)
  const host = runtime.host
  runtime.host = (path, body, headers) => host(path === 'skills/learn' ? '../legacy-media-desk/' + path : path, body, headers)
  return runtime
}
