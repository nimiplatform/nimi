import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatMarkdownRenderer } from '../src/components/chat-markdown-renderer.js';
import { readMessageText } from '../src/components/message-text-selection.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function renderMarkdown(content: string) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<ChatMarkdownRenderer content={content} />);
  });
  return container;
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  container?.remove();
  root = null;
  container = null;
});

describe('ChatMarkdownRenderer image hardening', () => {
  it('blocks remote Markdown images while preserving alt text and quote-text parity', async () => {
    const el = await renderMarkdown(
      'Before ![probe](https://attacker.example/leak?x=1) after',
    );
    expect(el.querySelectorAll('img')).toHaveLength(0);
    expect(el.textContent).toBe('Before probe after');
    expect(readMessageText(el).text).toBe('Before  after');
  });

  it('blocks linked, reference-style, empty-alt, and raw HTML images', async () => {
    const el = await renderMarkdown([
      '[![badge](https://attacker.example/badge.png)](https://example.com)',
      '',
      '![ref alt][tracker]',
      '',
      '![](https://attacker.example/pixel.gif)',
      '',
      '<picture><source srcSet="https://attacker.example/pic.png"><img src="https://attacker.example/raw.png" /></picture>',
      '',
      '[tracker]: https://attacker.example/ref.png',
    ].join('\n'));

    expect(el.querySelectorAll('img')).toHaveLength(0);
    expect(el.querySelectorAll('picture')).toHaveLength(0);
    expect(el.querySelectorAll('source')).toHaveLength(0);
    const link = el.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://example.com');
    expect(link?.textContent).toBe('badge');
    expect(el.textContent).toContain('ref alt');
  });
});
