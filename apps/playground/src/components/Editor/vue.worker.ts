// https://github.com/vuejs/repl/blob/f2b38cf978abb9c21c6c788589b4599b4ff85a7d/src/monaco/vue.worker.ts

import type {
  LanguageServiceEnvironment,
} from '@volar/monaco/worker'
import type { VueCompilerOptions } from '@vue/language-core'
import type {
  LanguageService,
} from '@vue/language-service'
import type * as monaco from 'monaco-editor-core'

import type { WorkerHost, WorkerMessage } from './env'

import { createNpmFileSystem } from '@volar/jsdelivr'
import {
  createTypeScriptWorkerLanguageService,
} from '@volar/monaco/worker'
import { createServiceScripts } from '@volar/typescript'
import {
  createVueLanguagePlugin,
  getDefaultCompilerOptions,

  VueVirtualCode,
} from '@vue/language-core'
import {
  createVueLanguageServicePlugins,
} from '@vue/language-service'
import { postprocessLanguageService } from '@vue/typescript-plugin/lib/common'
import { getComponentDirectives } from '@vue/typescript-plugin/lib/requests/getComponentDirectives'
import { getComponentMeta } from '@vue/typescript-plugin/lib/requests/getComponentMeta'
import { getComponentNames } from '@vue/typescript-plugin/lib/requests/getComponentNames'
import { getComponentProps } from '@vue/typescript-plugin/lib/requests/getComponentProps'
import { getComponentSlots } from '@vue/typescript-plugin/lib/requests/getComponentSlots'
import { getElementAttrs } from '@vue/typescript-plugin/lib/requests/getElementAttrs'
import { getElementNames } from '@vue/typescript-plugin/lib/requests/getElementNames'
import { isRefAtPosition } from '@vue/typescript-plugin/lib/requests/isRefAtPosition'
import { resolveModuleName } from '@vue/typescript-plugin/lib/requests/resolveModuleName'
import { start } from 'monaco-editor-core/esm/vs/editor/editor.worker.start'
import { create as createTypeScriptDirectiveCommentPlugin } from 'volar-service-typescript/lib/plugins/directiveComment'
import { create as createTypeScriptSemanticPlugin } from 'volar-service-typescript/lib/plugins/semantic'
import { URI } from 'vscode-uri'

export interface CreateData {
  tsconfig: {
    compilerOptions?: import('typescript').CompilerOptions
    vueCompilerOptions?: Partial<VueCompilerOptions>
  }
  dependencies: Record<string, string>
}

const asFileName = (uri: URI) => uri.path
const asUri = (fileName: string): URI => URI.file(fileName)

let ts: typeof import('typescript')
let locale: string | undefined

// eslint-disable-next-line no-restricted-globals
self.onmessage = async (msg: MessageEvent<WorkerMessage>) => {
  const { tsconfig, dependencies, tsVersion, tsLocale } = msg.data
  locale = tsLocale
  ts = await importTsFromCdn(tsVersion)
  // Monaco attaches the model server after start returns. Volar queries it during setup.
  let ready = false
  start((ctx: monaco.worker.IWorkerContext<WorkerHost>) => {
    const env: LanguageServiceEnvironment = {
      workspaceFolders: [
        URI.file('/'),
      ],
      locale,
      fs: createNpmFileSystem(
        (uri) => {
          if (uri.scheme === 'file') {
            if (uri.path === '/node_modules') {
              return ''
            }
            else if (uri.path.startsWith('/node_modules/')) {
              return uri.path.slice('/node_modules/'.length)
            }
          }
        },
        pkgName => dependencies[pkgName],
        (path, content) => {
          ctx.host.onFetchCdnFile(
            asUri(`/node_modules/${path}`).toString(),
            content,
          )
        },
      ),
    }

    const { options: compilerOptions } = ts.convertCompilerOptionsFromJson(
      tsconfig?.compilerOptions || {},
      '',
    )
    const vueCompilerOptions: VueCompilerOptions = {
      ...getDefaultCompilerOptions(),
      ...tsconfig.vueCompilerOptions,
    }
    const languagePlugins = [
      createVueLanguagePlugin(ts, compilerOptions, vueCompilerOptions),
    ]
    const scripts = createServiceScripts(languagePlugins, fileName =>
      getLanguageService().context.getScript(asUri(fileName))?.snapshot, true)

    const workerService = createTypeScriptWorkerLanguageService({
      typescript: ts,
      compilerOptions,
      workerContext: {
        host: ctx.host,
        getMirrorModels: () => ready
          ? ctx.getMirrorModels()
          : [],
      },
      env,
      uriConverter: {
        asFileName,
        asUri,
      },
      languagePlugins,
      languageServicePlugins: [
        ...getTsLanguageServicePlugins(),
        ...getVueLanguageServicePlugins(),
      ],
    })

    return workerService

    function getTsLanguageServicePlugins() {
      const semanticPlugin = createTypeScriptSemanticPlugin(ts)
      const { create } = semanticPlugin
      semanticPlugin.create = (context) => {
        const created = create(context)
        const ls = created.provide?.['typescript/languageService']() as import('typescript').LanguageService | undefined
        if (ls) {
          const proxy = postprocessLanguageService(ts, scripts, ls, vueCompilerOptions)
          ls.getCompletionsAtPosition = proxy.getCompletionsAtPosition
          ls.getCompletionEntryDetails = proxy.getCompletionEntryDetails
          ls.getCodeFixesAtPosition = proxy.getCodeFixesAtPosition
          ls.getDefinitionAndBoundSpan = proxy.getDefinitionAndBoundSpan
          ls.getQuickInfoAtPosition = proxy.getQuickInfoAtPosition
        }
        return created
      }
      return [
        semanticPlugin,
        createTypeScriptDirectiveCommentPlugin(),
      ]
    }

    function getVueLanguageServicePlugins() {
      const plugins = createVueLanguageServicePlugins(ts, {
        getComponentDirectives(fileName) {
          return getComponentDirectives(ts, getProgram(), fileName)
        },
        getComponentMeta(fileName, tag) {
          const program = getProgram()
          const source = program.getSourceFile(fileName)
          if (source)
            return getComponentMeta(ts, program, scripts.getScript, source, getVirtualCode(fileName), tag)
        },
        getComponentNames(fileName) {
          return getComponentNames(ts, getProgram(), getVirtualCode(fileName))
        },
        getComponentProps(fileName, position) {
          return getComponentProps(ts, getTsService(), getProgram(), scripts.getServiceScript, getVirtualCode(fileName), position)
        },
        getComponentSlots(fileName) {
          const virtualCode = getVirtualCode(fileName)
          return getComponentSlots(ts, getProgram(), virtualCode)
        },
        getElementAttrs(fileName, tag) {
          return getElementAttrs(ts, getProgram(), fileName, tag)
        },
        getElementNames(fileName) {
          return getElementNames(ts, getProgram(), fileName)
        },
        isRefAtPosition(fileName, position) {
          return isRefAtPosition(ts, scripts.getServiceScript, getProgram(), getVirtualCode(fileName), position)
        },
        resolveModuleName(fileName, moduleName, allowNonExistent) {
          const host = getLanguageService().context.project.typescript!.languageServiceHost
          return resolveModuleName(ts, host, fileName, moduleName, allowNonExistent)
        },
        getAutoImportSuggestions() {},
        resolveAutoImportCompletionEntry() {},
        async getQuickInfoAtPosition(fileName, position) {
          const uri = asUri(fileName)
          const sourceScript
            = getLanguageService().context.getScript(uri)
          if (!sourceScript) {
            return
          }
          const hover = await getLanguageService().getHover(uri, position)
          let text = ''
          if (typeof hover?.contents === 'string') {
            text = hover.contents
          }
          else if (Array.isArray(hover?.contents)) {
            text = hover.contents
              .map(c => (typeof c === 'string'
                ? c
                : c.value))
              .join('\n')
          }
          else if (hover) {
            text = hover.contents.value
          }
          text = text.replace(/```typescript/g, '')
          text = text.replace(/```/g, '')
          text = text.replace(/---/g, '')
          text = text.trim()
          while (true) {
            const newText = text.replace(/\n\n/g, '\n')
            if (newText === text) {
              break
            }
            text = newText
          }
          text = text.replace(/\n/g, ' | ')
          return text
        },
        collectExtractProps() {
          throw new Error('Not implemented')
        },
        getImportPathForFile() {
          throw new Error('Not implemented')
        },
        getDocumentHighlights() {
          throw new Error('Not implemented')
        },
        getEncodedSemanticClassifications() {
          throw new Error('Not implemented')
        },
      })
      const ignoreVueServicePlugins = new Set([
        // The browser build of volar-service-pug has no HTML provider.
        'vue-template (jade)',
        'vue-extract-file',
        'vue-document-drop',
        'vue-document-highlights',
        'typescript-semantic-tokens',
      ])
      return plugins.filter(
        plugin => !ignoreVueServicePlugins.has(plugin.name!),
      )

      function getVirtualCode(fileName: string) {
        const uri = asUri(fileName)
        const sourceScript
          = getLanguageService().context.getScript(uri)
        if (!sourceScript) {
          throw new Error(`No source script found for file: ${fileName}`)
        }
        const virtualCode = sourceScript.generated?.root
        if (!(virtualCode instanceof VueVirtualCode)) {
          throw new TypeError(`No virtual code found for file: ${fileName}`)
        }
        return virtualCode
      }

      function getTsService(): import('typescript').LanguageService {
        return getLanguageService().context.inject('typescript/languageService')!
      }

      function getProgram() {
        return getTsService().getProgram()!
      }
    }

    function getLanguageService(): LanguageService {
      return workerService.languageService
    }
  })
  ready = true
  globalThis.postMessage('inited')
}

async function importTsFromCdn(tsVersion: string) {
  const _module = (globalThis as any).module
  ;(globalThis as any).module = { exports: {} }
  const tsUrl = `https://cdn.jsdelivr.net/npm/typescript@${tsVersion}/lib/typescript.js`
  await import(/* @vite-ignore */ tsUrl)
  const ts = (globalThis as any).module.exports
  ;(globalThis as any).module = _module
  return ts as typeof import('typescript')
}
