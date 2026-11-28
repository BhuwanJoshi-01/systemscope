import { MANIFEST_FILE } from '@systemscope/spec';

/** Placeholder until the shell lands; already uses the design tokens. */
export function App() {
  return (
    <main className="grid h-full place-items-center bg-bg">
      <div className="max-w-md rounded-lg border border-line bg-panel p-6">
        <h1 className="m-0 text-xl font-semibold text-accent">SystemScope</h1>
        <p className="mt-2 text-text-2">
          Open a project with <code>systemscope serve</code> to see its architecture from{' '}
          <code className="text-text">{MANIFEST_FILE}</code>.
        </p>
      </div>
    </main>
  );
}
