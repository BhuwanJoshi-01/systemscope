import { describe, expect, it } from 'vitest';
import { bezierPoint, edgeStyle } from './ProtocolEdge.tsx';

describe('edgeStyle', () => {
  it.each([
    [{ protocol: 'http', async: false }, 'call'],
    [{ protocol: 'grpc', async: false }, 'call'],
    [{ protocol: 'sql', async: false }, 'data'],
    [{ protocol: 'redis', async: false }, 'data'],
    [{ protocol: 'redis', async: true }, 'async'],
    [{ protocol: 'amqp', async: true }, 'async'],
  ] as const)('%j is drawn as %s', (edge, style) => {
    expect(edgeStyle(edge)).toBe(style);
  });
});

describe('bezierPoint', () => {
  it('starts at the source, ends at the target and passes the middle', () => {
    expect(bezierPoint(0, 0, 100, 40, 0)).toEqual([0, 0]);
    expect(bezierPoint(0, 0, 100, 40, 1)).toEqual([100, 40]);
    const [x, y] = bezierPoint(0, 0, 100, 40, 0.5);
    expect(x).toBeCloseTo(50);
    expect(y).toBeCloseTo(20);
  });

  it('puts labels nearer the target than the middle', () => {
    const [x] = bezierPoint(0, 0, 100, 40, 0.7);
    expect(x).toBeGreaterThan(60);
  });
});
