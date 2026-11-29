import type { LiveHopsEvent } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { onHops, publishHops } from './hops.ts';
import { exporterSetting, liveLabel } from './LivePill.tsx';

const event: LiveHopsEvent = {
  hops: [
    {
      traceId: 't',
      spanId: 's',
      from: 'web',
      to: 'api',
      edge: 'web->api',
      start: 0,
      durationMs: 4,
      error: false,
    },
  ],
};

describe('calls seen live', () => {
  it('reach every listener until it stops listening', () => {
    const heard: LiveHopsEvent[] = [];
    const stop = onHops((each) => heard.push(each));
    publishHops(event);
    stop();
    publishHops(event);
    expect(heard).toEqual([event]);
  });
});

describe('the live pill', () => {
  const payload = {
    receiving: true,
    spans: 71,
    traces: 14,
    endpoint: 'http://127.0.0.1:7357/v1/traces',
  };

  it('says whether traces are coming in', () => {
    expect(liveLabel(payload)).toBe('Traces');
    expect(liveLabel({ ...payload, receiving: false })).toBe('No traces');
    expect(liveLabel(undefined)).toBe('Traces');
  });

  it('gives the setting an exporter needs: the base, since exporters add /v1/traces', () => {
    expect(exporterSetting(payload)).toBe('OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:7357');
  });
});
