import type { Graph } from '@systemscope/spec';
import { useSelection } from '../state/selection.ts';
import { Section } from '../ui/parts.tsx';

/** A frame on the map and what is inside it. */
export function GroupInspector({ graph, id }: { graph: Graph; id: string }) {
  const select = useSelection((s) => s.select);
  const group = graph.groups.get(id);
  if (!group) return <p className="text-text-3">This group is no longer in the manifest.</p>;
  return (
    <div>
      <header className="mb-3">
        <h2 className="m-0 text-[17px] font-semibold leading-tight">{group.label}</h2>
        {group.description && <p className="mb-0 mt-2 text-text-2">{group.description}</p>}
      </header>
      <Section title="Nodes" count={group.nodes.length}>
        <ul className="m-0 list-none space-y-1 p-0">
          {group.nodes.map((nodeId) => (
            <li key={nodeId}>
              <button
                type="button"
                onClick={() => select({ kind: 'node', id: nodeId })}
                className="w-full rounded px-1 py-0.5 text-left hover:bg-raised"
              >
                {graph.nodes.get(nodeId)?.label ?? nodeId}
                <span className="ml-2 text-text-3">{graph.nodes.get(nodeId)?.kind}</span>
              </button>
            </li>
          ))}
        </ul>
      </Section>
      {group.groups.length > 0 && (
        <Section title="Nested groups" count={group.groups.length}>
          <ul className="m-0 list-none space-y-1 p-0">
            {group.groups.map((groupId) => (
              <li key={groupId}>
                <button
                  type="button"
                  onClick={() => select({ kind: 'group', id: groupId })}
                  className="w-full rounded px-1 py-0.5 text-left hover:bg-raised"
                >
                  {graph.groups.get(groupId)?.label ?? groupId}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
