import type { TrustPayload } from '@systemscope/spec';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deleteJson, getJson, postJson } from './client.ts';

export const TRUST_KEY = ['trust'] as const;

/** Whether the workspace is trusted, and what trusting it allows. Kept fresh by live events. */
export function useTrust(enabled: boolean) {
  return useQuery({
    queryKey: TRUST_KEY,
    queryFn: () => getJson<TrustPayload>('/api/trust'),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** Trusts the workspace (true) or forgets it (false). */
export function useSetTrust() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (trusted: boolean) =>
      trusted ? postJson<TrustPayload>('/api/trust') : deleteJson<TrustPayload>('/api/trust'),
    onSuccess: (payload) => queryClient.setQueryData(TRUST_KEY, payload),
  });
}

/** "7 hosts, 2 files and 3 environment variables": what trust allows, in words. */
export function describeReach(reach: TrustPayload['reach']): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    count(reach.hosts.length + reach.hiddenAddresses.length, 'address', 'addresses'),
    reach.files.length > 0 ? count(reach.files.length, 'file', 'files') : '',
    reach.envVars.length > 0
      ? count(reach.envVars.length, 'environment variable', 'environment variables')
      : '',
  ].filter(Boolean);
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
    : (parts[0] ?? '');
}
