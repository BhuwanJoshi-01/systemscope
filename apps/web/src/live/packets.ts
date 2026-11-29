import type { LiveHopsEvent } from '@systemscope/spec';
import { create } from 'zustand';
import { pointOn, trackOf } from './track.ts';

const SVG = 'http://www.w3.org/2000/svg';
/** Most packets on the map at once; past that, the oldest go. */
export const MAX_PACKETS = 150;
/** How long a packet takes to cross an edge, in ms: real calls are too quick to see. */
const TRAVEL_MS = 700;
/** How long an edge stays lit for a call when motion is reduced. */
const FLASH_MS = 600;
/** A part is busy with this many calls in the last two seconds. */
const BUSY_CALLS = 4;
const BUSY_WINDOW_MS = 2000;

/** The parts busy with live calls just now, for their cards to glow. */
export const useBusy = create<{ busy: ReadonlySet<string> }>(() => ({ busy: new Set() }));

interface Packet {
  edge: string;
  /** When it sets off, on the performance clock. */
  start: number;
  error: boolean;
  dot?: SVGCircleElement;
}

/**
 * Moves a dot along an edge for every call seen live. One animation loop runs for the whole map,
 * and only while dots move. Each edge's path is measured once into a table of points (again only
 * when the path changes), and dots are moved on the page directly: React draws nothing per frame.
 * With reduced motion, the edge lights up briefly instead.
 */
export class PacketEngine {
  readonly #root: ParentNode;
  readonly #packets: Packet[] = [];
  readonly #tracks = new Map<string, { d: string; track: Float32Array }>();
  /** When each part was last in a call, for the busy glow. */
  readonly #calls = new Map<string, number[]>();
  #frame: number | undefined;
  #busyTimer: ReturnType<typeof setInterval> | undefined;

  constructor(root: ParentNode) {
    this.#root = root;
  }

  #reduced(): boolean {
    return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  }

  #group(edge: string): SVGGElement | null {
    return this.#root.querySelector(`g[data-packets="${CSS.escape(edge)}"]`);
  }

  /** Takes a quarter second of calls: a dot for each, spread over the quarter second. */
  add(event: LiveHopsEvent): void {
    const calls: { edge: string | undefined; from: string; to: string; error: boolean }[] = [
      ...event.hops.map((hop) => ({
        edge: hop.edge,
        from: hop.from,
        to: hop.to,
        error: hop.error,
      })),
      // Calls past what was sent one by one: a few dots each, enough to show the edge is busy.
      ...(event.more ?? []).flatMap((group) =>
        Array.from({ length: Math.min(group.count, 3) }, (_, n) => ({
          edge: group.edge,
          from: group.from,
          to: group.to,
          error: n < group.errors,
        })),
      ),
    ];
    const now = performance.now();
    this.#busy(calls, now);
    const reduced = this.#reduced();
    calls.forEach((call, n) => {
      if (!call.edge) return;
      if (reduced) {
        this.#flash(call.edge);
        return;
      }
      this.#packets.push({
        edge: call.edge,
        start: now + (n * 250) / calls.length,
        error: call.error,
      });
    });
    while (this.#packets.length > MAX_PACKETS) this.#packets.shift()?.dot?.remove();
    if (this.#packets.length > 0) this.#frame ??= requestAnimationFrame(this.#tick);
  }

  #flash(edge: string): void {
    const path = this.#group(edge)?.parentElement?.querySelector('.react-flow__edge-path');
    if (!path) return;
    path.classList.add('protocol-edge--live');
    setTimeout(() => path.classList.remove('protocol-edge--live'), FLASH_MS);
  }

  /** The edge's track, measured again only when its path changed: a part was moved. */
  #track(edge: string, group: SVGGElement): Float32Array | undefined {
    const path = group.querySelector<SVGPathElement>('path.packet-track');
    const d = path?.getAttribute('d');
    if (!path || !d) return undefined;
    const known = this.#tracks.get(edge);
    if (known?.d === d) return known.track;
    const track = trackOf(path);
    this.#tracks.set(edge, { d, track });
    return track;
  }

  /**
   * A dot's radius in map units for about the same size on screen at any zoom: React Flow keeps
   * its zoom in the viewport's transform.
   */
  #radius(): string {
    const viewport = this.#root.querySelector<HTMLElement>('.react-flow__viewport');
    const zoom = Number(/scale\(([\d.]+)\)/.exec(viewport?.style.transform ?? '')?.[1] ?? 1) || 1;
    return Math.min(12, Math.max(3, 4.5 / zoom)).toFixed(2);
  }

  #tick = (now: number): void => {
    this.#frame = undefined;
    const radius = this.#radius();
    for (let i = this.#packets.length - 1; i >= 0; i--) {
      const packet = this.#packets[i] as Packet;
      const t = (now - packet.start) / TRAVEL_MS;
      if (t < 0) continue;
      const group = this.#group(packet.edge);
      if (t >= 1 || !group) {
        packet.dot?.remove();
        this.#packets.splice(i, 1);
        continue;
      }
      const track = this.#track(packet.edge, group);
      if (!track) continue;
      if (!packet.dot) {
        packet.dot = document.createElementNS(SVG, 'circle');
        packet.dot.setAttribute('class', packet.error ? 'packet packet--error' : 'packet');
        group.append(packet.dot);
      }
      const [x, y] = pointOn(track, t);
      packet.dot.setAttribute('r', radius);
      packet.dot.setAttribute('cx', x.toFixed(1));
      packet.dot.setAttribute('cy', y.toFixed(1));
    }
    if (this.#packets.length > 0) this.#frame = requestAnimationFrame(this.#tick);
  };

  /** Counts calls per part, and says which parts are busy, at most twice a second. */
  #busy(calls: readonly { from: string; to: string }[], now: number): void {
    for (const call of calls) {
      for (const part of [call.from, call.to]) {
        this.#calls.set(part, [...(this.#calls.get(part) ?? []), now]);
      }
    }
    this.#busyTimer ??= setInterval(() => {
      const since = performance.now() - BUSY_WINDOW_MS;
      const busy = new Set<string>();
      for (const [part, times] of this.#calls) {
        const recent = times.filter((time) => time >= since);
        if (recent.length === 0) this.#calls.delete(part);
        else this.#calls.set(part, recent);
        if (recent.length >= BUSY_CALLS) busy.add(part);
      }
      const before = useBusy.getState().busy;
      if (busy.size !== before.size || [...busy].some((part) => !before.has(part))) {
        useBusy.setState({ busy });
      }
      if (this.#calls.size === 0 && this.#busyTimer) {
        clearInterval(this.#busyTimer);
        this.#busyTimer = undefined;
      }
    }, 500);
  }

  stop(): void {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
    if (this.#busyTimer) clearInterval(this.#busyTimer);
    this.#busyTimer = undefined;
    for (const packet of this.#packets.splice(0)) packet.dot?.remove();
    useBusy.setState({ busy: new Set() });
  }
}
