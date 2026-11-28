import type { ReactNode } from 'react';
import { OfflineError, SessionError } from './api/client.ts';
import { useRunnerEvents } from './api/events.ts';
import { useGraph, useWorkspace } from './api/workspace.ts';
import { Inspector } from './inspector/Inspector.tsx';
import { MapView } from './map/MapView.tsx';
import { EmptyState } from './pages/EmptyState.tsx';
import { EndpointsPage } from './pages/EndpointsPage.tsx';
import { IssuesPage } from './pages/IssuesPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { StackPage } from './pages/StackPage.tsx';
import { CommandPalette } from './palette/CommandPalette.tsx';
import { type PageId, useRoute } from './router.ts';
import { BrokenManifest, ProblemsBanner } from './shell/ProblemsBanner.tsx';
import { Shell } from './shell/Shell.tsx';
import { StatusPill } from './shell/StatusPill.tsx';

const PLACEHOLDERS: Record<PageId, { title: string; body: ReactNode }> = {
  map: { title: 'The map is on its way', body: 'Nodes and edges will be drawn here.' },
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
  const workspace = useWorkspace();
  useRunnerEvents(workspace.isSuccess);
  const graph = useGraph(workspace.data);

  if (workspace.error instanceof SessionError) {
    return (
      <EmptyState title="Open SystemScope from your terminal">
        This browser is not signed in. Use the link that{' '}
        <code className="text-text">systemscope serve</code> printed; it signs you in and works only
        on this machine.
      </EmptyState>
    );
  }
  if (workspace.error instanceof OfflineError) {
    return (
      <EmptyState title="The SystemScope runner is not running">
        Start it in your project with <code className="text-text">systemscope serve</code>, then
        reload this page.
      </EmptyState>
    );
  }

  const data = workspace.data;
  const name = data?.manifest?.name ?? (workspace.isLoading ? 'Loading…' : 'SystemScope');
  const placeholder = PLACEHOLDERS[page];
  return (
    <Shell
      name={name}
      detail={data?.files[0]}
      status={<StatusPill />}
      inspector={
        graph && data ? (
          <Inspector graph={graph} workspace={data} />
        ) : (
          <p className="text-text-3">
            {data ? 'Nothing to inspect until the manifest loads.' : 'Loading the manifest…'}
          </p>
        )
      }
      bottom={null}
      notice={data ? <ProblemsBanner workspace={data} /> : null}
    >
      {data && !data.manifest ? (
        <BrokenManifest workspace={data} />
      ) : page === 'map' && graph ? (
        <MapView graph={graph} issues={data?.manifest?.issues} />
      ) : page === 'endpoints' && graph ? (
        <EndpointsPage graph={graph} />
      ) : page === 'stack' && graph ? (
        <StackPage graph={graph} />
      ) : page === 'issues' && graph ? (
        <IssuesPage graph={graph} issues={data?.manifest?.issues ?? {}} />
      ) : page === 'settings' && graph && data ? (
        <SettingsPage graph={graph} workspace={data} />
      ) : (
        <EmptyState title={placeholder.title}>{placeholder.body}</EmptyState>
      )}
      <CommandPalette graph={graph} />
    </Shell>
  );
}
