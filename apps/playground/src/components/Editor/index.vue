<script setup lang="ts">
// https://github.com/vuejs/repl/blob/5e092b6111118f5bb5fc419f0f8f3f84cd539366/src/monaco/Monaco.vue
import type { EditorMode } from '../../types/vue-repl'

import { KeyCode, KeyMod, editor as monacoEditor, Uri } from 'monaco-editor-core'
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  onWatcherCleanup,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue'

import { injectKeyProps } from '../../types/vue-repl'
import { initMonaco } from './env'
import { registerHighlighter } from './highlight'
import { getOrCreateModel } from './monaco/utils'

const props = withDefaults(
  defineProps<{
    filename: string
    value?: string
    readonly?: boolean
    mode?: EditorMode
  }>(),
  {
    readonly: false,
    value: '',
    mode: undefined,
  },
)

const emit = defineEmits<{
  (e: 'change', value: string): void
}>()

const containerRef = useTemplateRef<HTMLDivElement>('container')
const editor = shallowRef<monacoEditor.IStandaloneCodeEditor>()
const {
  store,
  autoSave,
  theme: replTheme,
  editorOptions,
} = inject(injectKeyProps)!

initMonaco(store.value)

const lang = computed(() => (props.mode === 'css'
  ? 'css'
  : 'javascript'))

let editorInstance: monacoEditor.IStandaloneCodeEditor
function emitChangeEvent() {
  emit('change', editorInstance.getValue())
}

onMounted(() => {
  const theme = registerHighlighter()
  if (!containerRef.value) {
    throw new Error('Cannot find containerRef')
  }

  editorInstance = monacoEditor.create(containerRef.value, {
    ...(props.readonly
      ? { value: props.value, language: lang.value }
      : { model: null }),
    fontSize: 13,
    tabSize: 2,
    theme: replTheme.value === 'light'
      ? theme.light
      : theme.dark,
    readOnly: props.readonly,
    automaticLayout: true,
    scrollBeyondLastLine: false,
    minimap: {
      enabled: false,
    },
    inlineSuggest: {
      enabled: false,
    },
    fixedOverflowWidgets: true,
    ...editorOptions.value.monacoOptions,
  })

  editor.value = editorInstance

  // Support for semantic highlighting
  const t = (editorInstance as any)._themeService._theme
  t.semanticHighlighting = true
  t.getTokenStyleMetadata = (
    type: string,
    modifiers: string[],
    _language: string,
  ) => {
    const _readonly = modifiers.includes('readonly')
    switch (type) {
      case 'function':
      case 'method':
        return { foreground: 12 }
      case 'class':
        return { foreground: 11 }
      case 'variable':
      case 'property':
        return {
          foreground: _readonly ? 19 : 9,
        }
      default:
        return { foreground: 0 }
    }
  }

  watch(
    () => props.value,
    (value) => {
      if (editorInstance.getValue() === value)
        return
      editorInstance.setValue(value || '')
    },
    { immediate: true },
  )

  watch(lang, lang =>
    monacoEditor.setModelLanguage(editorInstance.getModel()!, lang))

  if (!props.readonly) {
    watch(
      () => props.filename,
      (_, oldFilename) => {
        if (!editorInstance)
          return
        const file = store.value.files[props.filename]
        if (!file)
          return null
        const model = getOrCreateModel(
          Uri.parse(`file:///${props.filename}`),
          file.language,
          file.code,
        )

        const oldFile = oldFilename ? store.value.files[oldFilename] : null
        if (oldFile) {
          oldFile.editorViewState = editorInstance.saveViewState()
        }

        editorInstance.setModel(model)

        if (file.editorViewState) {
          editorInstance.restoreViewState(file.editorViewState)
          editorInstance.focus()
        }
      },
      { immediate: true },
    )
  }

  editorInstance.addCommand(KeyMod.CtrlCmd | KeyCode.KeyS, () => {
    // ignore save event
  })

  watch(
    autoSave,
    (autoSave) => {
      if (autoSave) {
        const disposable
          = editorInstance.onDidChangeModelContent(emitChangeEvent)
        onWatcherCleanup(() => disposable.dispose())
      }
    },
    { immediate: true },
  )

  // update theme
  watch(replTheme, (n) => {
    editorInstance.updateOptions({
      theme: n === 'light'
        ? theme.light
        : theme.dark,
    })
  })
})

onBeforeUnmount(() => {
  editor.value?.dispose()
})
</script>

<template>
  <div
    ref="container"
    relative w-full h-full overflow-hidden
    @keydown.ctrl.s.prevent="emitChangeEvent"
    @keydown.meta.s.prevent="emitChangeEvent"
  />
</template>

<style>
.monaco-editor {
  border-radius: 0.5rem;
  overflow: hidden;
  outline: none;
  --at-apply: border-2 border-solid border-gray-100 dark:border-gray-900 shadow-sm;
}

.dark .monaco-editor {
  border: none;
}

.monaco-editor .slider {
  border-radius: 999px;
}
</style>
