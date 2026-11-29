import type { LiveHopsEvent } from '@systemscope/spec';

type Listener = (event: LiveHopsEvent) => void;

const listeners = new Set<Listener>();

/**
 * Calls seen live, as the runner sends them a quarter second at a time. They are animation, not
 * state: listeners such as the map's packets act on them as they come, and nothing keeps them.
 */
export function onHops(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishHops(event: LiveHopsEvent): void {
  for (const listener of listeners) listener(event);
}
