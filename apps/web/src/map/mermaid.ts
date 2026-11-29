import { type Graph, mermaidFlowchart } from '@systemscope/spec';

/**
 * The map as a fenced Mermaid block: what a README or an issue needs for GitHub to draw it.
 * It is drawn from the map on screen, so unsaved edits are in it.
 */
export function mermaidBlock(graph: Graph, title: string | undefined): string {
  return `\`\`\`mermaid\n${mermaidFlowchart(graph, title ? { title } : {})}\`\`\`\n`;
}

/** Copies the map as a Mermaid block, then says what happened. */
export async function copyMapAsMermaid(
  graph: Graph,
  title: string | undefined,
  say: (text: string) => void,
): Promise<void> {
  try {
    await navigator.clipboard.writeText(mermaidBlock(graph, title));
    say(
      'Copied the map as a Mermaid chart. Paste it into a README or an issue, and GitHub draws it.',
    );
  } catch {
    say('The browser did not let the page copy. systemscope export mermaid prints the same chart.');
  }
}
