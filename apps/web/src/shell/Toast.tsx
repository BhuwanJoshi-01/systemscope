import { useToast } from '../state/toast.ts';

/**
 * Says what an action did, at the bottom of the window. The live region is always there, so
 * screen readers announce each message as it arrives.
 */
export function Toast() {
  const message = useToast((s) => s.message);
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-16 z-50 flex justify-center px-4"
    >
      {message ? (
        <p
          key={message.id}
          data-testid="toast"
          className="toast m-0 max-w-[34rem] rounded-lg border border-line bg-panel px-3.5 py-2 text-[12.5px] leading-snug text-text shadow-md"
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
