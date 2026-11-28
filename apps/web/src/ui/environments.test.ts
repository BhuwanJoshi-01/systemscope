import { describe, expect, it } from 'vitest';
import { environmentHeading } from './environments.ts';

describe('environmentHeading', () => {
  it('says a plain name once', () => {
    expect(environmentHeading('staging', { kind: 'staging' })).toEqual({ title: 'staging' });
    expect(environmentHeading('production', { kind: 'production' })).toEqual({
      title: 'production',
    });
  });

  it('keeps the id when a label hides it, and drops a kind the id already says', () => {
    expect(environmentHeading('local', { label: 'Local demo', kind: 'local' })).toEqual({
      title: 'Local demo',
      id: 'local',
    });
  });

  it('keeps a kind that adds information', () => {
    expect(environmentHeading('qa', { kind: 'staging' })).toEqual({ title: 'qa', kind: 'staging' });
    expect(environmentHeading('eu', { label: 'Europe', kind: 'production' })).toEqual({
      title: 'Europe',
      id: 'eu',
      kind: 'production',
    });
  });

  it('ignores case and spaces when comparing', () => {
    expect(environmentHeading('prod', { label: 'PROD ', kind: 'production' })).toEqual({
      title: 'PROD ',
      kind: 'production',
    });
  });
});
