import { Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { pickEnvironment } from './environment.ts';

const manifest = Manifest.parse({
  version: 1,
  name: 'envs',
  nodes: { api: { kind: 'service' } },
  environments: {
    staging: { kind: 'staging' },
    local: { kind: 'local', default: true },
    production: { kind: 'production' },
  },
});

describe('pickEnvironment', () => {
  it("keeps this browser's last choice while it exists", () => {
    expect(pickEnvironment(manifest, 'production')).toBe('production');
  });

  it('falls back to the default, then to the first environment', () => {
    expect(pickEnvironment(manifest, 'gone')).toBe('local');
    expect(pickEnvironment(manifest, null)).toBe('local');
    const noDefault = Manifest.parse({
      version: 1,
      name: 'x',
      nodes: { api: { kind: 'service' } },
      environments: { qa: {}, prod: { kind: 'production' } },
    });
    expect(pickEnvironment(noDefault)).toBe('qa');
  });

  it('is null without environments', () => {
    expect(pickEnvironment(undefined)).toBeNull();
    expect(
      pickEnvironment(
        Manifest.parse({ version: 1, name: 'x', nodes: { api: { kind: 'service' } } }),
      ),
    ).toBeNull();
  });
});
