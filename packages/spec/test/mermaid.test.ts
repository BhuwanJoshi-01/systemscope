import { describe, expect, it } from 'vitest';
import { buildGraph } from '../src/graph.ts';
import { Manifest } from '../src/index.ts';
import { mermaidFlowchart, mermaidText } from '../src/mermaid.ts';

function chart(input: unknown, options = {}): string {
  return mermaidFlowchart(buildGraph(Manifest.parse(input)), options);
}

const shop = {
  version: 1,
  name: 'shop',
  groups: { clients: { label: 'Clients' }, core: { label: 'Core' }, data: { label: 'Data' } },
  nodes: {
    web: {
      kind: 'frontend',
      label: 'Web shop',
      group: 'clients',
      tech: ['typescript', 'react'],
      uses: [{ to: 'api', protocol: 'http' }],
    },
    api: {
      kind: 'service',
      label: 'API',
      group: 'core',
      uses: [
        { to: 'db', protocol: 'sql', mode: 'readwrite' },
        { to: 'jobs', protocol: 'redis', mode: 'publish', topic: 'order.created' },
        { to: 'stripe', protocol: 'http', label: 'card payments' },
      ],
    },
    worker: {
      kind: 'worker',
      group: 'core',
      uses: [{ to: 'jobs', protocol: 'redis', mode: 'subscribe' }],
    },
    db: { kind: 'database', label: 'Postgres', group: 'data', tech: ['postgresql'] },
    jobs: { kind: 'queue', label: 'Order jobs', group: 'data' },
    stripe: { kind: 'external', label: 'Stripe' },
  },
};

describe('the map as a Mermaid flowchart', () => {
  it('draws every part in its group, with the protocol on every arrow', () => {
    expect(chart(shop, { title: 'Demo shop' })).toBe(
      [
        '---',
        'title: "Demo shop"',
        '---',
        'flowchart LR',
        '  subgraph g_clients["Clients"]',
        '    n_web(["Web shop<br/>TypeScript, React"])',
        '  end',
        '  subgraph g_core["Core"]',
        '    n_api["API"]',
        '    n_worker["worker"]',
        '  end',
        '  subgraph g_data["Data"]',
        '    n_db[("Postgres<br/>PostgreSQL")]',
        '    n_jobs>"Order jobs"]',
        '  end',
        '  n_stripe["Stripe"]',
        '  n_web -->|"HTTP"| n_api',
        '  n_api -->|"SQL"| n_db',
        '  n_api -.->|"Redis: order.created"| n_jobs',
        '  n_api -->|"HTTP: card payments"| n_stripe',
        // A subscriber's arrow comes from the queue: the way the jobs travel.
        '  n_jobs -.->|"Redis"| n_worker',
        '  classDef outside stroke-dasharray: 5 4',
        '  class n_stripe outside',
        '',
      ].join('\n'),
    );
  });

  it('leaves out tech that only repeats the name', () => {
    const text = chart({
      version: 1,
      name: 'same',
      nodes: { cache: { kind: 'cache', label: 'Redis', tech: ['redis', 'docker'] } },
    });
    expect(text).toContain('n_cache[("Redis<br/>Docker")]');
  });

  it('can leave the tech out, and read top to bottom', () => {
    const text = chart(shop, { tech: false, direction: 'TB' });
    expect(text.startsWith('flowchart TB\n')).toBe(true);
    expect(text).toContain('n_web(["Web shop"])');
    expect(text).not.toContain('<br/>');
  });

  it('nests groups, and leaves out groups with no parts', () => {
    const text = chart({
      version: 1,
      name: 'nested',
      groups: {
        platform: { label: 'Platform' },
        stores: { label: 'Stores', parent: 'platform' },
        empty: { label: 'Nothing here' },
        hollow: { label: 'Only an empty group' },
        inner: { label: 'Empty inside', parent: 'hollow' },
      },
      nodes: {
        api: { kind: 'service', group: 'platform' },
        db: { kind: 'database', group: 'stores' },
      },
    });
    expect(text).toBe(
      [
        'flowchart LR',
        '  subgraph g_platform["Platform"]',
        '    subgraph g_stores["Stores"]',
        '      n_db[("db")]',
        '    end',
        '    n_api["api"]',
        '  end',
        '',
      ].join('\n'),
    );
  });

  it('draws groups nested in a loop at the top, so no part goes missing', () => {
    const text = chart({
      version: 1,
      name: 'loop',
      groups: { a: { label: 'A', parent: 'b' }, b: { label: 'B', parent: 'a' } },
      nodes: { api: { kind: 'service', group: 'a' }, db: { kind: 'database', group: 'b' } },
    });
    expect(text).toContain('n_api["api"]');
    expect(text).toContain('n_db[("db")]');
    // Each group is drawn once.
    expect(text.match(/subgraph g_a\[/g)).toHaveLength(1);
    expect(text.match(/subgraph g_b\[/g)).toHaveLength(1);
  });

  it('keeps ids Mermaid reads as syntax apart', () => {
    const text = chart({
      version: 1,
      name: 'ids',
      nodes: {
        end: { kind: 'service', uses: [{ to: 'web-shop', protocol: 'http' }] },
        'web-shop': { kind: 'frontend' },
        web_shop: { kind: 'frontend' },
        o: { kind: 'service', uses: [{ to: 'x', protocol: 'tcp' }] },
        x: { kind: 'service' },
      },
    });
    expect(text).toContain('n_end["end"]');
    // web-shop and web_shop would both be n_web_shop: the later one gets a number.
    expect(text).toContain('n_web_shop(["web-shop"])');
    expect(text).toContain('n_web_shop_2(["web_shop"])');
    expect(text).toContain('n_end -->|"HTTP"| n_web_shop\n');
    expect(text).toContain('n_o -->|"TCP"| n_x\n');
  });

  it('leaves out arrows to parts that do not exist', () => {
    const text = chart({
      version: 1,
      name: 'dangling',
      nodes: { api: { kind: 'service', uses: [{ to: 'ghost', protocol: 'http' }] } },
    });
    expect(text).toBe('flowchart LR\n  n_api["api"]\n');
  });

  it('gives every kind of part a shape', () => {
    const kinds = [
      'mobile',
      'gateway',
      'job',
      'function',
      'cache',
      'stream',
      'storage',
      'search',
      'email',
      'other',
    ];
    const text = chart({
      version: 1,
      name: 'kinds',
      nodes: Object.fromEntries(kinds.map((kind) => [kind, { kind }])),
    });
    expect(text).toContain('n_mobile(["mobile"])');
    expect(text).toContain('n_gateway{{"gateway"}}');
    expect(text).toContain('n_cache[("cache")]');
    expect(text).toContain('n_stream>"stream"]');
    // Email is an outside service, dashed like the rest.
    expect(text).toContain('class n_email outside');
  });
});

describe('text inside a Mermaid label', () => {
  it('turns what Mermaid reads as syntax or markup into entity codes', () => {
    expect(mermaidText('Say "hi" #1 <b>&</b> `code`')).toBe(
      'Say #34;hi#34; #35;1 #60;b#62;#38;#60;/b#62; #96;code#96;',
    );
  });

  it('keeps labels on one line', () => {
    expect(mermaidText('  two\nlines\t ')).toBe('two lines');
  });
});
