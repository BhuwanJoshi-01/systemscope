import {
  type Environment,
  environmentPolicy,
  type Graph,
  sortDiagnostics,
  type WorkspacePayload,
} from '@systemscope/spec';
import type { ReactNode } from 'react';
import { environmentHeading } from '../ui/environments.ts';
import { Facts } from '../ui/parts.tsx';

/** One environment's safety rules, in plain words. */
export function describePolicy(env: Environment): string[] {
  const policy = environmentPolicy(env);
  const lines: string[] = [];
  if (policy.locked) lines.push('Locked: nothing runs until you unlock it by typing its name.');
  lines.push(
    policy.readOnly
      ? 'Read-only: only calls that cannot change data are allowed.'
      : 'Calls that change data are allowed.',
  );
  lines.push(
    policy.confirm === 'none'
      ? 'No confirmation is asked.'
      : policy.confirm === 'all'
        ? 'Every call asks for confirmation.'
        : 'Calls that change data ask for confirmation first.',
  );
  lines.push(
    policy.allowLoad === true
      ? 'Load tests are allowed.'
      : policy.allowLoad === false
        ? 'Load tests are not allowed.'
        : 'Load tests are allowed only when every address is on this machine or a private network.',
  );
  return lines;
}

function EnvironmentTitle({ id, env }: { id: string; env: Environment }) {
  const heading = environmentHeading(id, env);
  return (
    <div className="flex flex-wrap items-baseline gap-2">
      <span className="font-semibold">{heading.title}</span>
      {heading.id && <code className="text-text-3">{heading.id}</code>}
      {heading.kind && <span className="text-text-3">{heading.kind}</span>}
      {env.default && <span className="text-accent">default</span>}
    </div>
  );
}

function Block({ title, children, count }: { title: string; children: ReactNode; count?: number }) {
  return (
    <section className="mt-6">
      <h2 className="m-0 mb-2 text-[13px] font-semibold text-text-2">
        {title}
        {count !== undefined && <span className="ml-1.5 font-normal text-text-3">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

const SEVERITY_COLOR = {
  error: 'var(--err)',
  warning: 'var(--warn)',
  info: 'var(--info)',
} as const;

/** Environments, auth, files and manifest problems. */
export function SettingsPage({ graph, workspace }: { graph: Graph; workspace: WorkspacePayload }) {
  const manifest = workspace.manifest;
  const environments = Object.entries(manifest?.environments ?? {});
  const auth = Object.entries(manifest?.auth ?? {});
  const problems = sortDiagnostics(workspace.diagnostics);
  const label = (id: string) => graph.nodes.get(id)?.label ?? id;

  return (
    <div className="h-full overflow-auto px-6 py-5">
      <h1 className="m-0 text-[15px] font-semibold">Settings</h1>
      <p className="mb-0 mt-1 max-w-[64ch] text-text-2">
        Everything here comes from your manifest. Edit the file to change it; this page updates when
        you save.
      </p>

      <Block title="Problems" count={problems.length}>
        {problems.length === 0 ? (
          <p className="m-0 text-text-3">The manifest has no problems.</p>
        ) : (
          <ul className="m-0 max-w-[90ch] list-none space-y-2 p-0">
            {problems.map((d) => (
              <li
                key={`${d.code}:${d.file}:${d.line}:${d.column}:${d.message}`}
                className="rounded-lg border border-line bg-panel p-3"
              >
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-semibold" style={{ color: SEVERITY_COLOR[d.severity] }}>
                    {d.severity}
                  </span>
                  <code className="text-text-3">{d.code}</code>
                  <span>{d.message}</span>
                </div>
                {d.hint && <div className="mt-1 text-text-2">{d.hint}</div>}
                {d.file && (
                  <code className="mt-1 block text-[11.5px] text-text-3">
                    {d.file.split('/').pop()}
                    {d.line ? `:${d.line}:${d.column ?? 1}` : ''}
                  </code>
                )}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title="Environments" count={environments.length}>
        {environments.length === 0 && (
          <p className="m-0 text-text-3">
            No environments yet. Add one under <code className="text-text">environments</code> with
            the address of each service.
          </p>
        )}
        <div className="grid max-w-[90ch] gap-3">
          {environments.map(([id, env]) => (
            <article key={id} className="rounded-lg border border-line bg-panel p-3">
              <EnvironmentTitle id={id} env={env} />
              <ul className="m-0 mt-2 list-disc space-y-0.5 pl-5 text-text-2">
                {describePolicy(env).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {(Object.keys(env.urls ?? {}).length > 0 ||
                Object.keys(env.connections ?? {}).length > 0) && (
                <div className="mt-3">
                  <Facts
                    rows={[
                      ...Object.entries(env.urls ?? {}).map(
                        ([node, url]) =>
                          [label(node), <code key={`u-${node}`}>{url}</code>] as [
                            string,
                            ReactNode,
                          ],
                      ),
                      ...Object.entries(env.connections ?? {}).map(
                        ([node, url]) =>
                          [label(node), <code key={`c-${node}`}>{url}</code>] as [
                            string,
                            ReactNode,
                          ],
                      ),
                    ]}
                  />
                </div>
              )}
            </article>
          ))}
        </div>
      </Block>

      <Block title="Auth profiles" count={auth.length}>
        {auth.length === 0 && (
          <p className="m-0 text-text-3">
            No auth profiles. Every endpoint is called without credentials.
          </p>
        )}
        <ul className="m-0 max-w-[90ch] list-none space-y-2 p-0">
          {auth.map(([id, profile]) => {
            const users = [...graph.endpoints.values()].filter(
              (e) => e.endpoint.auth === id,
            ).length;
            return (
              <li key={id} className="rounded-lg border border-line bg-panel p-3">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-semibold">{id}</span>
                  <span className="text-text-3">{profile.type}</span>
                  <span className="ml-auto text-text-3">
                    used by {users} endpoint{users === 1 ? '' : 's'}
                  </span>
                </div>
                {profile.description && (
                  <div className="mt-1 text-text-2">{profile.description}</div>
                )}
                {profile.type === 'login' && (
                  <div className="mt-1 text-text-3">
                    Signs in with {profile.steps.map((s) => s.call).join(', then ')}.
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Block>

      <Block title="Manifest">
        <Facts
          rows={[
            ['File', <code key="path">{workspace.path}</code>],
            ['Project folder', <code key="root">{workspace.projectRoot}</code>],
            [
              'Included files',
              workspace.files.length > 1 ? workspace.files.slice(1).join(', ') : 'none',
            ],
            ['Version', <code key="version">{workspace.version}</code>],
          ]}
        />
      </Block>
    </div>
  );
}
