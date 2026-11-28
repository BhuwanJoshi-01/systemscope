import type { Graph, WorkspacePayload } from '@systemscope/spec';
import { useSelection } from '../state/selection.ts';
import { NodeInspector } from './NodeInspector.tsx';
import { Overview } from './Overview.tsx';

/** The right-hand panel: details of the selection, or an overview of the system. */
export function Inspector({ graph, workspace }: { graph: Graph; workspace: WorkspacePayload }) {
  const selected = useSelection((s) => s.selected);
  const issues = workspace.manifest?.issues ?? {};
  if (selected?.kind === 'node')
    return <NodeInspector graph={graph} id={selected.id} issues={issues} />;
  return <Overview graph={graph} workspace={workspace} />;
}
