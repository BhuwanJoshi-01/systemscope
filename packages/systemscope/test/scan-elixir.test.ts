import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scanProject } from '../src/scan/scan.ts';

const shop = fileURLToPath(new URL('./fixtures/scan/phoenix', import.meta.url));
const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('Elixir projects in a scan', () => {
  it('finds the mix project, the packages it uses and the Elixir it asks for', async () => {
    const result = await scanProject(shop);
    expect(result.modules).toEqual([{ path: '.', files: ['mix.exs'], name: 'shop' }]);
    expect(result.tech).toEqual([
      {
        id: 'phoenix',
        packages: [{ name: 'phoenix', versions: ['1.7.14', '~>1.7.14'] }],
        where: ['mix.exs', 'mix.lock'],
      },
      {
        id: 'postgresql',
        packages: [{ name: 'postgrex', versions: ['0.19.1', '>=0.0.0'] }],
        where: ['mix.exs', 'mix.lock'],
      },
      {
        id: 'redis',
        packages: [{ name: 'redix', versions: ['1.5.2', '~>1.5'] }],
        where: ['mix.exs', 'mix.lock'],
      },
    ]);
    expect(result.runtimes).toEqual([
      { id: 'elixir', versions: ['1.15', '1.16.2-otp-26'], where: ['.tool-versions', 'mix.exs'] },
    ]);
  });

  it('reads only the deps list, and the Elixir image a Dockerfile builds from', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-elixir-'));
    made.push(dir);
    await mkdir(join(dir, 'apps', 'worker'), { recursive: true });
    await writeFile(
      join(dir, 'apps', 'worker', 'mix.exs'),
      [
        'defmodule Worker.MixProject do',
        '  def project, do: [app: :worker, releases: [{:redix, "not a dep"}], deps: deps()]',
        '  defp deps, do: [{:amqp, "~> 3.3"}, {:brod, github: "kafka4beam/brod"}]',
        'end',
      ].join('\n'),
    );
    await writeFile(
      join(dir, 'Dockerfile'),
      'FROM hexpm/elixir:1.16.2-erlang-26.2.5-alpine AS build\n',
    );
    const result = await scanProject(dir);
    expect(result.modules).toEqual([{ path: 'apps/worker', files: ['mix.exs'], name: 'worker' }]);
    expect(result.tech.map((t) => [t.id, t.packages])).toEqual([
      ['kafka', [{ name: 'brod', versions: [] }]],
      ['rabbitmq', [{ name: 'amqp', versions: ['~>3.3'] }]],
    ]);
    expect(result.runtimes).toEqual([
      { id: 'elixir', versions: ['1.16.2'], where: ['Dockerfile'] },
    ]);
  });
});
