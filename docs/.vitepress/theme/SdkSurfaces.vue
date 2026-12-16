<script setup lang="ts">
import { computed, ref } from 'vue'
import { useData } from 'vitepress'

interface Surface {
  slug: string
  zh: { title: string; desc: string }
  en: { title: string; desc: string }
}

const surfaces: Surface[] = [
  {
    slug: 'first-ai-call',
    zh: {
      title: '首次 AI 调用',
      desc: '通过宿主会话客户端调用用户选择的本地、外部或云端文本模型，支持流式输出与随时取消。',
    },
    en: {
      title: 'First AI Call',
      desc: 'Invoke user-selected local, external, or cloud text models through the App session client with streaming and cancellation.',
    },
  },
  {
    slug: 'tools-and-structured',
    zh: {
      title: '工具调用与结构化输出',
      desc: '使用工具循环、JSON Schema 约束输出、向量嵌入、相关性重排与结构化判定。',
    },
    en: {
      title: 'Tools & Structured Output',
      desc: 'Run caller-owned tool loops, JSON Schema outputs, embeddings, reranking, and calibrated decisions.',
    },
  },
  {
    slug: 'adapters',
    zh: {
      title: '框架适配器',
      desc: '通过独立适配包接入 Vercel AI SDK 7 等外部框架，同时保持 Nimi 的路由与权限边界。',
    },
    en: {
      title: 'Framework Adapters',
      desc: 'Connect frameworks such as Vercel AI SDK 7 through dedicated adapter packages while preserving Nimi routing boundaries.',
    },
  },
  {
    slug: 'ai-config-surface',
    zh: {
      title: 'AI 配置与槽位',
      desc: '声明 App 的 AI 能力槽位与路由策略，由 Nimi Center 管理用户选择并由 Runtime 执行。',
    },
    en: {
      title: 'AI Config & Slots',
      desc: 'Declare App AI slots and route policies; users choose models in Nimi Center while Runtime handles execution.',
    },
  },
  {
    slug: 'runtime-client',
    zh: {
      title: 'Runtime 与远程客户端',
      desc: '覆盖 29 项平台能力与 24 类持久异步任务（Scenario Jobs），支持浏览器与移动端的直连远程接入。',
    },
    en: {
      title: 'Runtime & Remote Client',
      desc: 'Dispatch all 29 capabilities and 24 durable Scenario Jobs, with direct remote WebRTC access from web or mobile.',
    },
  },
  {
    slug: 'realm-world-client',
    zh: {
      title: 'Realm 与世界数据',
      desc: '在受限权限范围内读取与编辑 Realm 维护的角色档案、世界核心与实体数据。',
    },
    en: {
      title: 'Realm & Worlds',
      desc: 'Read and edit Realm-owned persona characters, worlds, and entities within granted App access scopes.',
    },
  },
  {
    slug: 'transport-and-error',
    zh: {
      title: '传输与错误',
      desc: '强类型传输契约、中断恢复与跨端一致的结构化错误模型（Reason Code 与可重试语义）。',
    },
    en: {
      title: 'Transport & Errors',
      desc: 'Typed transport contracts, interruption recovery, and a consistent structured error model with reason codes and retry semantics.',
    },
  },
]

const { lang } = useData()
const isZh = computed(() => lang.value.startsWith('zh'))
const base = computed(() => (isZh.value ? '/zh/sdk/' : '/sdk/'))

const active = ref(0)
const current = computed(() => surfaces[active.value])

const copy = computed(() =>
  isZh.value
    ? { tagline: '面向应用的开源 AI 运行时。', cta: '查看 SDK 参考' }
    : { tagline: 'Open-source AI runtime for apps.', cta: 'View SDK reference' },
)

function tx(s: Surface) {
  return isZh.value ? s.zh : s.en
}
</script>

<template>
  <section class="sdk-surfaces">
    <ul class="sdk-list">
      <li
        v-for="(s, i) in surfaces"
        :key="s.slug"
        class="sdk-item"
        :class="{ 'is-active': i === active }"
        @mouseenter="active = i"
      >
        <a
          class="sdk-item-link"
          :href="base + s.slug"
          :aria-current="i === active ? 'true' : undefined"
          @focus="active = i"
          @click="active = i"
        >
          <span class="sdk-item-title">{{ tx(s).title }}</span>
          <span class="sdk-item-desc">{{ tx(s).desc }}</span>
        </a>
      </li>
    </ul>

    <div class="sdk-showcase" aria-live="polite">
      <div class="sdk-card">
        <div class="sdk-card-brand">
          <span class="sdk-card-mark">Nimi</span>
          <span class="sdk-card-tagline">{{ copy.tagline }}</span>
        </div>
        <div class="sdk-card-detail">
          <span class="sdk-card-name">{{ tx(current).title }}</span>
          <span class="sdk-card-desc">{{ tx(current).desc }}</span>
        </div>
      </div>
      <a class="sdk-card-cta" :href="base + current.slug">
        {{ copy.cta }} <span aria-hidden="true">→</span>
      </a>
    </div>
  </section>
</template>

<style scoped>
.sdk-surfaces {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
  gap: 40px;
  align-items: start;
  margin: 28px 0 44px;
}

/* On wide viewports the docs prose column is capped at 688px. The SDK
   landing is a hero, so let it break out rightward into the space freed
   by `aside: false`. Left edge stays aligned with the prose; the width
   is bounded so it never overlaps the sidebar or overflows the viewport. */
@media (min-width: 960px) {
  .sdk-surfaces {
    width: min(1040px, calc(100vw - 420px));
  }
}

/* Left: feature list */
.sdk-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sdk-item {
  border: 1px solid transparent;
  border-radius: 12px;
  transition: background-color 0.18s ease, border-color 0.18s ease,
    box-shadow 0.18s ease, transform 0.18s ease;
  position: relative;
  cursor: pointer;
}
.sdk-item-link {
  display: block;
  padding: 14px 18px 14px 20px;
  border-radius: 12px;
  text-decoration: none;
  color: inherit;
  font-weight: inherit;
}
.sdk-item-link:focus-visible {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}
.sdk-item-title {
  display: block;
  font-size: 16px;
  font-weight: 600;
  color: var(--vp-c-text-2);
  transition: color 0.18s ease;
  line-height: 1.4;
}
.sdk-item-desc {
  display: block;
  margin-top: 6px;
  font-size: 13.5px;
  line-height: 1.6;
  color: var(--vp-c-text-2);
}
.sdk-item:hover .sdk-item-title,
.sdk-item.is-active .sdk-item-title {
  color: var(--vp-c-text-1);
}
.sdk-item.is-active {
  background: var(--vp-c-bg);
  border-color: var(--vp-c-divider);
  box-shadow: 0 6px 24px -12px rgba(0, 0, 0, 0.25);
}
.sdk-item.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 14px;
  bottom: 14px;
  width: 3px;
  border-radius: 3px;
  background: var(--vp-c-brand-1);
}

/* Right: showcase */
.sdk-showcase {
  position: sticky;
  top: 96px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 16px;
}
.sdk-card {
  width: 100%;
  border-radius: 18px;
  padding: 14px;
  background: linear-gradient(180deg, #11161d 0%, #0a0d12 100%);
  border: 1px solid rgba(255, 255, 255, 0.06);
  box-shadow: 0 30px 60px -30px rgba(8, 12, 18, 0.7);
}
.sdk-card-brand {
  border-radius: 12px;
  padding: 56px 24px 64px;
  text-align: center;
  background: radial-gradient(
    120% 90% at 50% 0%,
    rgba(255, 255, 255, 0.05) 0%,
    rgba(255, 255, 255, 0) 60%
  );
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.04);
}
.sdk-card-mark {
  display: block;
  font-family: var(--vp-font-family-mono);
  font-size: 34px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #f2f5f8;
}
.sdk-card-tagline {
  display: block;
  margin-top: 14px;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  letter-spacing: 0.02em;
  color: var(--vp-c-brand-1);
  opacity: 0.85;
}
.sdk-card-detail {
  padding: 16px 12px 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sdk-card-name {
  font-size: 16px;
  font-weight: 600;
  color: #eef2f6;
}
.sdk-card-desc {
  font-size: 13px;
  line-height: 1.65;
  color: #9aa7b4;
}
.sdk-card-cta {
  font-size: 14px;
  font-weight: 600;
  color: var(--vp-c-brand-1);
  text-decoration: none;
  transition: color 0.18s ease;
}
.sdk-card-cta:hover {
  color: var(--vp-c-brand-2);
}
.sdk-card-cta span {
  display: inline-block;
  transition: transform 0.18s ease;
}
.sdk-card-cta:hover span {
  transform: translateX(3px);
}

@media (max-width: 768px) {
  .sdk-surfaces {
    grid-template-columns: 1fr;
    gap: 24px;
  }
  .sdk-showcase {
    position: static;
    order: -1;
    align-items: stretch;
  }
  .sdk-card-brand {
    padding: 40px 20px 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sdk-item,
  .sdk-item-title,
  .sdk-card-cta,
  .sdk-card-cta span {
    transition: none;
  }
  .sdk-card-cta:hover span {
    transform: none;
  }
}

@media (prefers-contrast: more) {
  .sdk-card {
    border-color: rgba(255, 255, 255, 0.55);
  }
  .sdk-card-brand {
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.32);
  }
  .sdk-item.is-active {
    border-color: var(--vp-c-text-1);
  }
}
</style>
