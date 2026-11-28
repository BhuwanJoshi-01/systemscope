import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  children: ReactNode;
}

/** What a page shows when it has nothing yet: what will appear, and how to get it. */
export function EmptyState({ title, children }: EmptyStateProps) {
  return (
    <div className="grid h-full place-items-center p-8">
      <div className="max-w-md text-center">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        <div className="mt-2 text-text-2">{children}</div>
      </div>
    </div>
  );
}
