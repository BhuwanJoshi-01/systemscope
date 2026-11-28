import { describe, expect, it } from 'vitest';
import { describePolicy } from './SettingsPage.tsx';

describe('describePolicy', () => {
  it('explains a production environment', () => {
    expect(describePolicy({ kind: 'production' })).toEqual([
      'Locked: nothing runs until you unlock it by typing its name.',
      'Read-only: only calls that cannot change data are allowed.',
      'Calls that change data ask for confirmation first.',
      'Load tests are not allowed.',
    ]);
  });

  it('explains a local environment', () => {
    expect(describePolicy({ kind: 'local' })).toEqual([
      'Calls that change data are allowed.',
      'No confirmation is asked.',
      'Load tests are allowed only when every address is on this machine or a private network.',
    ]);
  });

  it('follows explicit settings', () => {
    expect(describePolicy({ kind: 'staging', confirm: 'all', allowLoad: true })).toContain(
      'Every call asks for confirmation.',
    );
  });
});
