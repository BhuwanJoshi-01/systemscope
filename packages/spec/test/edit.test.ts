import { describe, expect, it } from 'vitest';
import { additionEdit, applyOps, EditError } from '../src/edit.ts';

const manifest = () => ({
  version: 1,
  name: 'Shop',
  nodes: {
    web: { kind: 'frontend', uses: [{ to: 'api', protocol: 'http' }] },
    api: {
      kind: 'service',
      label: 'API',
      endpoints: { health: { method: 'GET', path: '/health' } },
    },
  },
});

describe('applyOps', () => {
  it('sets values, adds keys and leaves its input alone', () => {
    const before = manifest();
    const after = applyOps(before, [
      { op: 'set', path: ['nodes', 'api', 'label'], value: 'Shop API' },
      { op: 'set', path: ['nodes', 'api', 'health'], value: { path: '/health' } },
      { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } },
      { op: 'set', path: ['nodes', 'web', 'uses', 0, 'protocol'], value: 'websocket' },
    ]);
    expect(after.nodes.api).toMatchObject({ label: 'Shop API', health: { path: '/health' } });
    expect(after.nodes).toHaveProperty('db', { kind: 'database' });
    expect(after.nodes.web.uses[0]?.protocol).toBe('websocket');
    expect(before).toEqual(manifest());
  });

  it('appends to a list, and makes the list when there is none', () => {
    const after = applyOps(manifest(), [
      { op: 'append', path: ['nodes', 'web', 'uses'], value: { to: 'cdn' } },
      { op: 'append', path: ['nodes', 'api', 'uses'], value: { to: 'db', protocol: 'sql' } },
    ]);
    expect(after.nodes.web.uses).toEqual([{ to: 'api', protocol: 'http' }, { to: 'cdn' }]);
    expect(after.nodes.api).toHaveProperty('uses', [{ to: 'db', protocol: 'sql' }]);
  });

  it('removes keys and list items', () => {
    const after = applyOps(manifest(), [
      { op: 'remove', path: ['nodes', 'api', 'endpoints', 'health'] },
      { op: 'remove', path: ['nodes', 'web', 'uses', 0] },
    ]);
    expect(after.nodes.api.endpoints).toEqual({});
    expect(after.nodes.web.uses).toEqual([]);
  });

  it('applies edits in order, each on the result of the last', () => {
    const after = applyOps(manifest(), [
      { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } },
      { op: 'set', path: ['nodes', 'db', 'label'], value: 'Orders DB' },
    ]);
    expect(after.nodes).toHaveProperty('db', { kind: 'database', label: 'Orders DB' });
  });

  it('says which edit does not fit, and where', () => {
    const fails = (edit: Parameters<typeof applyOps>[1][number]) => {
      try {
        applyOps(manifest(), [edit]);
      } catch (error) {
        expect(error).toBeInstanceOf(EditError);
        return [(error as EditError).message, (error as EditError).path];
      }
      return 'no error';
    };
    expect(fails({ op: 'set', path: ['nodes', 'db', 'label'], value: 'x' })).toEqual([
      'nodes.db.label: there is nothing at db.',
      ['nodes', 'db', 'label'],
    ]);
    expect(fails({ op: 'set', path: ['nodes', 'web', 'uses', 3], value: {} })[0]).toBe(
      'nodes.web.uses.3: the list has no item 3.',
    );
    expect(fails({ op: 'remove', path: ['nodes', 'api', 'owner'] })[0]).toBe(
      'nodes.api.owner does not exist.',
    );
    expect(fails({ op: 'append', path: ['nodes', 'api', 'label'], value: 'x' })[0]).toBe(
      'nodes.api.label is not a list.',
    );
    expect(fails({ op: 'set', path: ['nodes', 'api', 'label', 'x'], value: 1 })[0]).toBe(
      'nodes.api.label.x: nodes.api.label is not a map or a list.',
    );
    expect(fails({ op: 'set', path: ['nodes', 0], value: 1 })[0]).toBe(
      "nodes.0: a map's keys are names, not numbers.",
    );
    expect(fails({ op: 'set', path: ['vars', '__proto__', 'polluted'], value: 1 })[0]).toBe(
      'vars.__proto__.polluted: __proto__ is not a key.',
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('additionEdit', () => {
  const current = {
    nodes: {
      api: { kind: 'service', endpoints: { health: { method: 'GET' } } },
      web: { kind: 'frontend' },
    },
  };
  it('sets an entry in its map, or the map itself when it is missing', () => {
    expect(
      additionEdit(current, {
        path: ['nodes', 'api', 'endpoints', 'users'],
        value: { method: 'GET' },
      }),
    ).toEqual({
      op: 'set',
      path: ['nodes', 'api', 'endpoints', 'users'],
      value: { method: 'GET' },
    });
    const first = additionEdit(current, {
      path: ['nodes', 'web', 'endpoints', 'home'],
      value: { method: 'GET' },
    });
    expect(first).toEqual({
      op: 'set',
      path: ['nodes', 'web', 'endpoints'],
      value: { home: { method: 'GET' } },
    });
    // A second addition to the same new map goes inside it, not over it.
    const after = applyOps(current, [first]);
    expect(
      additionEdit(after, {
        path: ['nodes', 'web', 'endpoints', 'about'],
        value: { method: 'GET' },
      }),
    ).toEqual({
      op: 'set',
      path: ['nodes', 'web', 'endpoints', 'about'],
      value: { method: 'GET' },
    });
  });

  it('appends an item to its list', () => {
    expect(
      additionEdit(current, { path: ['nodes', 'web', 'uses'], value: { to: 'api' }, append: true }),
    ).toEqual({
      op: 'append',
      path: ['nodes', 'web', 'uses'],
      value: { to: 'api' },
    });
  });
});
