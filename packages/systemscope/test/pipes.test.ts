import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { exitQuietlyOnClosedPipe } from '../src/pipes.ts';

describe('exitQuietlyOnClosedPipe', () => {
  it('exits with 0 on EPIPE', () => {
    const stream = new PassThrough();
    const exit = vi.fn();
    exitQuietlyOnClosedPipe(stream, exit);
    stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('rethrows other stream errors', () => {
    const stream = new PassThrough();
    exitQuietlyOnClosedPipe(stream, vi.fn());
    expect(() => stream.emit('error', Object.assign(new Error('boom'), { code: 'EIO' }))).toThrow(
      'boom',
    );
  });
});
