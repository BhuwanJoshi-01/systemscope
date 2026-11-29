import useSWR from 'swr';
import { client } from './client';

export function Profile() {
  const { data } = useSWR('/api/me', (url: string) => fetch(url).then((r) => r.json()));
  client.put('/api/me', { name: data?.name });
  return null;
}
