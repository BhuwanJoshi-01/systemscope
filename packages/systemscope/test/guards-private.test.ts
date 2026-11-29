import { describe, expect, it } from 'vitest';
import { hostsArePrivate, isPrivateAddress } from '../src/guards/hosts.ts';

describe('private hosts', () => {
  it('knows loopback and private network addresses from public ones', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.5',
      '192.168.1.1',
      '::1',
      'fd12::1',
      '::ffff:10.0.0.1',
    ]) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ['8.8.8.8', '172.32.0.1', '2001:4860::8888', 'example.com']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it('looks names up, and takes a name that does not resolve for public', async () => {
    const lookup = async (host: string) => {
      if (host === 'api') return [{ address: '172.18.0.2' }];
      if (host === 'shop.example.com')
        return [{ address: '10.0.0.4' }, { address: '93.184.216.34' }];
      throw new Error('ENOTFOUND');
    };
    expect(await hostsArePrivate(['localhost', '127.0.0.1', 'api'], lookup)).toBe(true);
    expect(await hostsArePrivate(['api', 'shop.example.com'], lookup)).toBe(false);
    expect(await hostsArePrivate(['nowhere'], lookup)).toBe(false);
  });
});
