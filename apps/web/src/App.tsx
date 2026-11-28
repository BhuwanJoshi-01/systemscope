import { MANIFEST_FILE } from '@systemscope/spec';

/** Placeholder shell; the map, inspector and panels arrive in the next milestones. */
export function App() {
  return (
    <main className="placeholder">
      <h1>SystemScope</h1>
      <p>
        Open a project with <code>systemscope serve</code> to see its architecture from{' '}
        <code>{MANIFEST_FILE}</code>.
      </p>
    </main>
  );
}
