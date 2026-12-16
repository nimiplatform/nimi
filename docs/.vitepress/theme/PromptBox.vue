<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useData } from 'vitepress'

const props = defineProps<{
  label?: string
}>()

const { lang } = useData()
const isZh = computed(() => lang.value.startsWith('zh'))
const bodyRef = ref<HTMLElement | null>(null)
const copyState = ref<'idle' | 'copied' | 'failed'>('idle')
let resetTimer: ReturnType<typeof setTimeout> | undefined

const heading = computed(() => props.label || (isZh.value ? '提示词' : 'Prompt'))
const buttonText = computed(() => {
  if (copyState.value === 'copied') return isZh.value ? '已复制' : 'Copied'
  if (copyState.value === 'failed') {
    return isZh.value ? '复制失败，请手动复制' : 'Copy failed — select manually'
  }
  return isZh.value ? '复制提示词' : 'Copy prompt'
})

function extractPromptText(): string {
  const root = bodyRef.value
  if (!root) return ''
  const code = root.querySelector('pre code')
  if (code?.textContent) return code.textContent.trim()
  return root.innerText.trim()
}

async function copyPrompt() {
  const text = extractPromptText()
  if (!text) return
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      ok = true
    } else {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.setAttribute('readonly', '')
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      try {
        textarea.select()
        ok = document.execCommand('copy') === true
      } finally {
        document.body.removeChild(textarea)
      }
    }
  } catch {
    ok = false
  }
  copyState.value = ok ? 'copied' : 'failed'
  if (resetTimer) clearTimeout(resetTimer)
  resetTimer = setTimeout(() => {
    copyState.value = 'idle'
  }, ok ? 2000 : 3000)
}

onBeforeUnmount(() => {
  if (resetTimer) clearTimeout(resetTimer)
})
</script>

<template>
  <div class="nimi-prompt-box">
    <div class="nimi-prompt-bar">
      <span class="nimi-prompt-label">{{ heading }}</span>
      <button
        type="button"
        class="nimi-prompt-copy"
        :class="{ 'is-copied': copyState === 'copied', 'is-failed': copyState === 'failed' }"
        :aria-label="buttonText"
        aria-live="polite"
        @click="copyPrompt"
      >
        {{ buttonText }}
      </button>
    </div>
    <div ref="bodyRef" class="nimi-prompt-body">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.nimi-prompt-box {
  margin: 14px 0 18px;
  border: 1px solid var(--vp-c-divider);
  border-left: 3px solid var(--vp-c-brand-1);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
}

.nimi-prompt-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg-alt);
}

.nimi-prompt-label {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--vp-c-text-2);
}

.nimi-prompt-copy {
  appearance: none;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  padding: 5px 10px;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}

.nimi-prompt-copy:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.nimi-prompt-copy:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}

.nimi-prompt-copy.is-copied {
  border-color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
}

.nimi-prompt-copy.is-failed {
  border-color: var(--vp-c-danger-1);
  background: var(--vp-c-danger-soft);
  color: var(--vp-c-danger-1);
}

.nimi-prompt-body {
  padding: 14px 16px;
  user-select: text;
}

.nimi-prompt-body :deep(div[class*='language-']) {
  margin: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
}

.nimi-prompt-body :deep(div[class*='language-'] > button.copy),
.nimi-prompt-body :deep(div[class*='language-'] > span.lang) {
  display: none !important;
}

.nimi-prompt-body :deep(pre) {
  margin: 0 !important;
  padding: 0 !important;
  background: transparent !important;
  overflow-x: visible !important;
  white-space: pre-wrap !important;
  word-break: break-word !important;
  overflow-wrap: anywhere !important;
}

.nimi-prompt-body :deep(code) {
  display: block;
  padding: 0 !important;
  font-family: var(--vp-font-family-base) !important;
  font-size: 14.5px !important;
  line-height: 1.7 !important;
  color: var(--vp-c-text-1) !important;
  white-space: pre-wrap !important;
  word-break: break-word !important;
  overflow-wrap: anywhere !important;
}

.nimi-prompt-body :deep(p:first-child) {
  margin-top: 0;
}

.nimi-prompt-body :deep(p:last-child) {
  margin-bottom: 0;
}

@media (max-width: 640px) {
  .nimi-prompt-bar {
    padding: 8px 12px;
  }

  .nimi-prompt-body {
    padding: 12px;
  }

  .nimi-prompt-body :deep(code) {
    font-size: 14px !important;
  }
}
</style>
