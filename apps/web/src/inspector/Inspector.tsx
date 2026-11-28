import type { Graph, WorkspacePayload } from '@systemscope/spec';
import { useSelection } from '../state/selection.ts';
import { EdgeInspector } from './EdgeInspector.tsx';
import { EndpointInspector } from './EndpointInspector.tsx';
import { GroupInspector } from './GroupInspector.tsx';
import { NodeInspector } from './NodeInspector.tsx';
import { Overview } from './Overview.tsx';

/** The right-hand panel: details of the selection, or an overview of the system. */
export function Inspector({ graph, workspace }: { graph: Graph; workspace: WorkspacePayload }) {
  const selected = useSelection((s) => s.selected);
  const manifest = workspace.manifest;
  switch (selected?.kind) {
    case 'node':
      return <NodeInspector graph={graph} id={selected.id} issues={manifest?.issues ?? {}} />;
    case 'edge':
      return <EdgeInspector graph={graph} id={selected.id} />;
    case 'endpoint':
      return <EndpointInspector graph={graph} id={selected.id} manifest={manifest} />;
    case 'group':
      return <GroupInspector graph={graph} id={selected.id} />;
    default:
      return <Overview graph={graph} workspace={workspace} />;
  }
}
