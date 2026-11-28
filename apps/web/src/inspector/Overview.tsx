import { countBySeverity, type Graph, type WorkspacePayload } from '@systemscope/spec';
import { environmentHeading } from '../ui/environments.ts';
import { Facts, Section } from '../ui/parts.tsx';

/** What the inspector shows when nothing is selected: the system in numbers. */
export function Overview({ graph, workspace }: { graph: Graph; workspace: WorkspacePayload }) {
  const manifest = workspace.manifest;
  const counts = countBySeverity(workspace.diagnostics);
  const environments = Object.entries(manifest?.environments ?? {});
  return (
    <div>
      <header className="mb-3">
        <h2 className="m-0 text-[17px] font-semibold leading-tight">{manifest?.name}</h2>
        {manifest?.description && <p className="mb-0 mt-2 text-text-2">{manifest.description}</p>}
        <p className="mb-0 mt-2 text-text-3">
          Select a node or an arrow on the map to see its details.
        </p>
      </header>
      <Section title="In this manifest">
        <Facts
          rows={[
            ['Nodes', graph.nodes.size],
            ['Connections', graph.edges.length],
            ['Endpoints', graph.endpoints.size],
            ['Flows', Object.keys(manifest?.flows ?? {}).length],
            ['Tests', Object.keys(manifest?.tests ?? {}).length],
            [
              'Known issues',
              Object.values(manifest?.issues ?? {}).filter((i) => i.status !== 'resolved').length,
            ],
          ]}
        />
      </Section>
      {environments.length > 0 && (
        <Section title="Environments" count={environments.length}>
          <ul className="m-0 list-none space-y-1 p-0">
            {environments.map(([id, env]) => (
              <li key={id} className="flex items-baseline gap-2">
                <span className="font-medium">{env.label ?? id}</span>
                <span className="text-text-3">
                  {[environmentHeading(id, env).kind, env.default ? 'default' : '']
                    .filter(Boolean)
                    .join(', ')}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Manifest">
        <Facts
          rows={[
            ['Files', workspace.files.length],
            [
              'Problems',
              counts.error + counts.warning === 0
                ? 'none'
                : `${counts.error} errors, ${counts.warning} warnings`,
            ],
          ]}
        />
      </Section>
    </div>
  );
}
