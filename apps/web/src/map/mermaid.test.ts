import { buildGraph, Manifest } from '@systemscope/spec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyMapAsMermaid, mermaidBlock } from './mermaid.ts';

const graph = buildGraph(
  Manifest.parse({
    version: 1,
    name: 'shop',
    nodes: {
      api: { kind: 'service', uses: [{ to: 'db', protocol: 'sql' }] },
      db: { kind: 'database' },
    },
  }),
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the map as a Mermaid block', () => {
  it('is fenced for Markdown, with the title when there is one', () => {
    expect(mermaidBlock(graph, 'Shop')).toBe(
      [
        '```mermaid',
        '---',
        'title: "Shop"',
        '---',
        'flowchart LR',
        '  n_api["api"]',
        '  n_db[("db")]',
        '  n_api -->|"SQL"| n_db',
        '```',
        '',
      ].join('\n'),
    );
    expect(mermaidBlock(graph, undefined).startsWith('```mermaid\nflowchart LR\n')).toBe(true);
  });

  it('is copied, and says so', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const said: string[] = [];
    await copyMapAsMermaid(graph, 'Shop', (text) => said.push(text));
    expect(writeText).toHaveBeenCalledWith(mermaidBlock(graph, 'Shop'));
    expect(said).toEqual([
      'Copied the map as a Mermaid chart. Paste it into a README or an issue, and GitHub draws it.',
    ]);
  });

  it('says what to do instead when the browser refuses', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async () => {
          throw new DOMException('Document is not focused.', 'NotAllowedError');
        },
      },
    });
    const said: string[] = [];
    await copyMapAsMermaid(graph, 'Shop', (text) => said.push(text));
    expect(said[0]).toContain('systemscope export mermaid');
  });
});
