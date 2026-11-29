import { randomUUID } from 'node:crypto';
import {
  type Placeholder,
  parseTemplate,
  renderTemplate,
  type TemplateFn,
} from '@systemscope/spec';
import {
  fnValue,
  missingStepValue,
  type RenderContext,
  RenderError,
  resolverFor,
} from './render.ts';

/** A piece of a string with holes: fixed text, a value an earlier step saved, or a function. */
export type Piece = { text: string } | { step: string; name: string } | { fn: TemplateFn };

/** A place in a value that is filled in again each time a load runs its flow. */
export interface Hole {
  /** Keys from the value's root, such as `['params', 'id']`; empty for the value itself. */
  path: (string | number)[];
  pieces: Piece[];
  /** The string was one placeholder alone, so the value keeps its type, as `render` does. */
  whole: boolean;
}

/** What changes from one run of a flow to the next. */
function changes(token: {
  type: string;
}): token is Placeholder & ({ type: 'step' } | { type: 'fn' }) {
  return token.type === 'step' || token.type === 'fn';
}

/** A value joined into text, as `renderTemplate` joins it. */
function asText(value: unknown): string {
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value ?? '');
}

/**
 * Renders a value as `render` does, except that values saved by earlier flow steps, and
 * functions such as `${uuid()}`, are left as holes. Secrets and variables are filled in now,
 * once; the holes are filled in each time a load runs the flow. They are filled in where they
 * are, never by reading rendered text again, so a secret that holds "${" stays plain text.
 */
export async function renderWithHoles(
  value: unknown,
  ctx: RenderContext,
): Promise<{ value: unknown; holes: Hole[] }> {
  const problems: string[] = [];
  const resolve = await resolverFor(value, ctx, problems);
  const holes: Hole[] = [];
  const walk = (item: unknown, path: (string | number)[]): unknown => {
    if (typeof item === 'string') {
      const tokens = parseTemplate(item);
      if (!tokens.some(changes)) return renderTemplate(item, resolve);
      const pieces: Piece[] = [];
      for (const token of tokens) {
        const piece: Piece =
          token.type === 'text'
            ? { text: token.value }
            : token.type === 'step'
              ? { step: token.step, name: token.name }
              : token.type === 'fn'
                ? { fn: token.fn }
                : { text: asText(resolve(token)) };
        const last = pieces.at(-1);
        // Fixed text next to fixed text is one piece.
        if (last && 'text' in last && 'text' in piece) last.text += piece.text;
        else pieces.push(piece);
      }
      holes.push({ path, pieces, whole: tokens.length === 1 });
      return '';
    }
    if (Array.isArray(item)) return item.map((entry, index) => walk(entry, [...path, index]));
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [key, walk(entry, [...path, key])]),
      );
    }
    return item;
  };
  const rendered = walk(value, []);
  if (problems.length > 0) throw new RenderError(problems);
  return { value: rendered, holes };
}

/** What fills the holes in one run of a flow. */
export interface FillContext {
  /** Values each earlier step of this run saved, by step id. */
  steps: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  now?: () => Date;
  uuid?: () => string;
}

/** A hole that cannot be filled in this run: a step before it did not save what it needs. */
export class FillError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FillError';
  }
}

/** Fills a value's holes for one run of a flow, in a copy: the value itself never changes. */
export function fillHoles(value: unknown, holes: readonly Hole[], ctx: FillContext): unknown {
  if (holes.length === 0) return value;
  const now = ctx.now ?? (() => new Date());
  const uuid = ctx.uuid ?? randomUUID;
  const pieceValue = (piece: Piece): unknown => {
    if ('text' in piece) return piece.text;
    if ('fn' in piece) return fnValue(piece.fn, now, uuid);
    const raw = `\${steps.${piece.step}.${piece.name}}`;
    const missing = missingStepValue(ctx.steps, { ...piece, raw });
    if (missing !== undefined) throw new FillError(missing);
    return ctx.steps[piece.step]?.[piece.name];
  };
  let copy = structuredClone(value);
  for (const hole of holes) {
    const filled = hole.whole
      ? pieceValue(hole.pieces[0] as Piece)
      : hole.pieces
          .map((piece) => ('text' in piece ? piece.text : asText(pieceValue(piece))))
          .join('');
    if (hole.path.length === 0) {
      copy = filled;
      continue;
    }
    let parent = copy as Record<string | number, unknown>;
    for (const key of hole.path.slice(0, -1))
      parent = parent[key] as Record<string | number, unknown>;
    parent[hole.path.at(-1) as string | number] = filled;
  }
  return copy;
}
