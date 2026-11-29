import { Send } from 'lucide-react';
import { hrefFor, useRoute } from '../router.ts';

/** The Console address that opens an endpoint, ready to send. */
export const tryHref = (endpointRef: string) =>
  `/console?endpoint=${encodeURIComponent(endpointRef)}`;

/**
 * Opens an endpoint in the Console. A real link, so it can also be opened in a new tab; a plain
 * click stays in the app.
 */
export function TryLink({ endpointRef, label }: { endpointRef: string; label: string }) {
  const navigate = useRoute((s) => s.navigate);
  const href = tryHref(endpointRef);
  return (
    <a
      href={hrefFor(href)}
      aria-label={`${label}: ${endpointRef}`}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        navigate(href);
      }}
      className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-[12px] text-text-2 no-underline hover:border-accent hover:text-accent"
    >
      <Send size={11} aria-hidden />
      {label}
    </a>
  );
}
