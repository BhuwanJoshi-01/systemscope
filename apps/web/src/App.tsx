import type { ReactNode } from 'react';
import { EmptyState } from './pages/EmptyState.tsx';
import { type PageId, useRoute } from './router.ts';
import { Shell } from './shell/Shell.tsx';

const PLACEHOLDERS: Record<PageId, { title: string; body: ReactNode }> = {
  map: {
    title: 'No map yet',
    body: (
      <>
        Run <code className="text-text">systemscope serve</code> in your project to draw its map.
      </>
    ),
  },
  endpoints: {
    title: 'No endpoints yet',
    body: 'Every endpoint of every service will be listed here.',
  },
  flows: {
    title: 'No flows yet',
    body: 'Journeys through your system, step by step, will appear here.',
  },
  tests: {
    title: 'No tests yet',
    body: 'Health, smoke, latency, flow and load tests will appear here.',
  },
  stack: {
    title: 'No stack yet',
    body: 'Languages, frameworks and datastores will be summarised here.',
  },
  issues: { title: 'No issues', body: 'Known risks pinned to nodes will be listed here.' },
  settings: {
    title: 'Settings',
    body: 'Environments, auth profiles and manifest problems will appear here.',
  },
};

export function App() {
  const page = useRoute((s) => s.page);
  const placeholder = PLACEHOLDERS[page];
  return (
    <Shell
      name="SystemScope"
      inspector={<p className="text-text-3">Select a node to see its details.</p>}
      bottom={null}
    >
      <EmptyState title={placeholder.title}>{placeholder.body}</EmptyState>
    </Shell>
  );
}
