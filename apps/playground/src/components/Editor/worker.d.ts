declare module 'monaco-editor-core/esm/vs/editor/editor.worker.start' {
  import type { worker } from 'monaco-editor-core'

  export function start<H, T>(createClient: (context: worker.IWorkerContext<H>) => T): T
}
