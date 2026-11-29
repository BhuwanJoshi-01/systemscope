import { type ReactNode, useEffect } from 'react';
import { OfflineError, SessionError } from './api/client.ts';
import { useRunnerEvents } from './api/events.ts';
import { useTrust } from './api/trust.ts';
import { useWorkspace } from './api/workspace.ts';
import { ConsolePage } from './console/ConsolePage.tsx';
import { EditControls } from './edit/EditControls.tsx';
import { useDraft } from './edit/store.ts';
import { FlowsPage } from './flows/FlowsPage.tsx';
import { Inspector } from './inspector/Inspector.tsx';
import { LivePill } from './live/LivePill.tsx';
import { LoadPage } from './load/LoadPage.tsx';
import { MapView } from './map/MapView.tsx';
import { EmptyState } from './pages/EmptyState.tsx';
import { EndpointsPage } from './pages/EndpointsPage.tsx';
import { IssuesPage } from './pages/IssuesPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { StackPage } from './pages/StackPage.tsx';
import { CommandPalette } from './palette/CommandPalette.tsx';
import { type PageId, useRoute } from './router.ts';
import { RunsPanel } from './runs/RunsPanel.tsx';
import { DemoBanner } from './shell/DemoBanner.tsx';
import { EnvironmentPicker } from './shell/EnvironmentPicker.tsx';
import { BrokenManifest, ProblemsBanner } from './shell/ProblemsBanner.tsx';
import { Shell } from './shell/Shell.tsx';
import { SnapshotBanner } from './shell/SnapshotBanner.tsx';
import { StatusPill } from './shell/StatusPill.tsx';
import { Toast } from './shell/Toast.tsx';
import { TrustBanner } from './shell/TrustBanner.tsx';
import { SnapshotError } from './snapshot/snapshot.ts';
import { useRunner, useSource } from './state/source.ts';
import { RunSmoke } from './tests/RunSmoke.tsx';
import { TestGuards } from './tests/TestGuards.tsx';
import { TestsPage } from './tests/TestsPage.tsx';

const PLACEHOLDERS: Record<PageId, { title: string; body: ReactNode }> = {
  map: { title: 'The map is on its way', body: 'Nodes and edges will be drawn here.' },
  endpoints: {
    title: 'No endpoints yet',
    body: 'Every endpoint of every service will be listed here.',
  },
  console: {
    title: 'The console is on its way',
    body: 'Call any endpoint and see the answer with its timings.',
  },
  flows: {
    title: 'No flows yet',
    body: 'Journeys through your system, step by step, will appear here.',
  },
  tests: {
    title: 'No tests yet',
    body: 'Health, smoke, latency, flow and load tests will appear here.',
  },
  load: {
    title: 'No load tests yet',
    body: 'Load tests, run second by second against their limits, will appear here.',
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
  const runner = useRunner();
  useRunnerEvents(workspace.isSuccess && runner);
  // While editing, the page shows the manifest with the unsaved changes.
  const { workspace: draft, graph } = useDraft(workspace.data);
  // Only a runner can call anything, and only for a manifest that loaded.
  const trust = useTrust(runner && workspace.data?.manifest !== undefined);
  // With no runner behind the page (a static copy of the UI, or the dev server on its own),
  // show the bundled demo rather than a dead end. The banner says what happened.
  const offline = workspace.error instanceof OfflineError;
  useEffect(() => {
    if (offline && runner) useSource.getState().noRunner();
  }, [offline, runner]);

  if (workspace.error instanceof SnapshotError) {
    return (
      <EmptyState title="This map could not be read">
        {workspace.error.message} Export it again with{' '}
        <code className="text-text">systemscope export static</code>.
      </EmptyState>
    );
  }

  if (workspace.error instanceof SessionError) {
    return (
      <EmptyState title="Open SystemScope from your terminal">
        This browser is not signed in. Use the link that{' '}
        <code className="text-text">systemscope serve</code> printed; it signs you in and works only
        on this machine.
      </EmptyState>
    );
  }

  const data = draft;
  const name = data?.manifest?.name ?? (workspace.isLoading ? 'Loading…' : 'SystemScope');
  const placeholder = PLACEHOLDERS[page];
  return (
    <Shell
      name={name}
      detail={data?.files[0]}
      status={
        <>
          <LivePill />
          <StatusPill />
        </>
      }
      controls={
        data?.manifest ? (
          <>
            <EditControls
              workspace={workspace.data}
              available={runner && workspace.data?.stale === false}
            />
            <EnvironmentPicker manifest={data.manifest} manifestPath={data.path} />
          </>
        ) : null
      }
      action={<RunSmoke enabled={runner && data?.manifest !== undefined} />}
      inspector={
        graph && data ? (
          <Inspector graph={graph} workspace={data} />
        ) : (
          <p className="text-text-3">
            {data ? 'Nothing to inspect until the manifest loads.' : 'Loading the manifest…'}
          </p>
        )
      }
      bottom={
        runner && data?.manifest ? (
          <RunsPanel />
        ) : (
          <p className="m-0 px-4 py-3 text-text-3">
            Runs appear here when a SystemScope runner serves this page.
          </p>
        )
      }
      notice={
        <>
          <DemoBanner />
          <SnapshotBanner name={data?.manifest?.name} />
          {trust.data ? <TrustBanner trust={trust.data} /> : null}
          {data ? <ProblemsBanner workspace={data} /> : null}
        </>
      }
    >
      {data && !data.manifest ? (
        <BrokenManifest workspace={data} />
      ) : page === 'map' && graph ? (
        <MapView graph={graph} issues={data?.manifest?.issues} flows={data?.manifest?.flows} />
      ) : page === 'endpoints' && graph ? (
        <EndpointsPage graph={graph} />
      ) : page === 'console' && graph && data?.manifest ? (
        <ConsolePage graph={graph} manifest={data.manifest} />
      ) : page === 'flows' && graph && data?.manifest ? (
        <FlowsPage graph={graph} manifest={data.manifest} />
      ) : page === 'tests' && data?.manifest ? (
        <TestsPage manifest={data.manifest} />
      ) : page === 'load' && graph && data?.manifest ? (
        <LoadPage graph={graph} manifest={data.manifest} />
      ) : page === 'stack' && graph ? (
        <StackPage graph={graph} />
      ) : page === 'issues' && graph ? (
        <IssuesPage graph={graph} issues={data?.manifest?.issues ?? {}} />
      ) : page === 'settings' && graph && data ? (
        <SettingsPage graph={graph} workspace={data} />
      ) : (
        <EmptyState title={placeholder.title}>{placeholder.body}</EmptyState>
      )}
      <CommandPalette graph={graph} title={data?.manifest?.name} />
      <TestGuards />
      <Toast />
    </Shell>
  );
}
