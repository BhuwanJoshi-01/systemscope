import type { ScanWorkload } from '@systemscope/spec';
import { LineCounter, parseAllDocuments } from 'yaml';
import { hostsIn, imageParts, isComposeFile } from './compose.ts';
import type { Detector, ScannedFile } from './scan.ts';
import type { TechDetector } from './tech.ts';
import { SERVICE_IMAGES } from './tech-map.ts';

/** Kinds that run pods, and where each keeps its pod template. */
const WORKLOADS: Record<string, (spec: Record<string, unknown>) => unknown> = {
  Deployment: (spec) => spec.template,
  StatefulSet: (spec) => spec.template,
  DaemonSet: (spec) => spec.template,
  ReplicaSet: (spec) => spec.template,
  Job: (spec) => spec.template,
  CronJob: (spec) =>
    ((spec.jobTemplate as { spec?: Record<string, unknown> } | undefined)?.spec ?? {}).template,
};

/** Aliases a manifest may use; past this it is not read. */
const MAX_ALIASES = 100;
/** Documents a file may hold; past this the rest are left out. */
const MAX_DOCUMENTS = 500;

type Labels = Record<string, string>;

/** A workload as one document has it, before Services and Ingresses are matched to it. */
interface Found {
  workload: Omit<ScanWorkload, 'services' | 'routes'>;
  labels: Labels;
  namespace: string;
}

interface FoundService {
  name: string;
  namespace: string;
  selector: Labels;
}

interface FoundRoute {
  namespace: string;
  service: string;
  route: string;
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** Labels as strings, ignoring anything else a manifest puts there. */
function labelsOf(value: unknown): Labels {
  const labels: Labels = {};
  for (const [key, label] of Object.entries(object(value))) {
    if (typeof label === 'string' || typeof label === 'number' || typeof label === 'boolean') {
      labels[key] = String(label);
    }
  }
  return labels;
}

/** A Service's name as an environment names it: `api`, `api.shop`, `api.shop.svc.cluster.local`. */
const serviceName = (host: string) => host.split('.')[0] ?? host;

/**
 * Workloads that Kubernetes manifests run: what each runs (its images, and the tech they are),
 * the Services that send it traffic, the hosts and paths Ingresses route to it, and the other
 * Services its environment names. Values in an environment are read for host names, then
 * dropped. Helm templates, which are not YAML until they are rendered, are skipped.
 */
export class KubernetesDetector implements Detector {
  readonly #tech: TechDetector | undefined;
  readonly #workloads: Found[] = [];
  readonly #services: FoundService[] = [];
  readonly #routes: FoundRoute[] = [];

  constructor(tech?: TechDetector) {
    this.#tech = tech;
  }

  wants(path: string): boolean {
    return /\.ya?ml$/.test(path) && !isComposeFile(path);
  }

  file({ path, text: source }: ScannedFile): void {
    // Most YAML in a project is not a Kubernetes manifest: those that are say what they are.
    if (!/^kind:\s/m.test(source) || !/^apiVersion:\s/m.test(source)) return;
    if (source.includes('{{')) return;
    const lines = new LineCounter();
    let documents: ReturnType<typeof parseAllDocuments>;
    try {
      documents = parseAllDocuments(source, { lineCounter: lines, prettyErrors: false });
    } catch {
      return;
    }
    if (!Array.isArray(documents)) return;
    for (const document of documents.slice(0, MAX_DOCUMENTS)) {
      if (document.errors.length > 0) continue;
      let data: Record<string, unknown>;
      try {
        data = object(document.toJS({ maxAliasCount: MAX_ALIASES }));
      } catch {
        continue;
      }
      const kind = text(data.kind);
      const metadata = object(data.metadata);
      const name = text(metadata.name);
      if (!kind || !name) continue;
      const namespace = text(metadata.namespace) ?? 'default';
      const spec = object(data.spec);
      // Where the document's content starts, after any `---` before it.
      const start = (document.contents as { range?: number[] } | null)?.range?.[0] ?? 0;
      const evidence = `${path}:${lines.linePos(start).line}`;
      const template = WORKLOADS[kind];
      if (template) this.#workload(kind, name, namespace, evidence, object(template(spec)), path);
      else if (kind === 'Service') {
        this.#services.push({ name, namespace, selector: labelsOf(spec.selector) });
      } else if (kind === 'Ingress') {
        this.#ingress(namespace, spec);
      }
    }
  }

  #workload(
    kind: string,
    name: string,
    namespace: string,
    evidence: string,
    template: Record<string, unknown>,
    path: string,
  ): void {
    const pod = object(template.spec);
    const containers = [...list(pod.containers), ...list(pod.initContainers)].map(object);
    const images = [
      ...new Set(containers.map((c) => text(c.image)).filter((i) => i !== undefined)),
    ];
    let tech: string | undefined;
    for (const image of images) {
      const parts = imageParts(image);
      const id = SERVICE_IMAGES[parts.name];
      if (!id) continue;
      tech ??= id;
      this.#tech?.found(id, parts.name, parts.tag, path);
    }
    const env = new Set<string>();
    const hosts = new Set<string>();
    for (const container of containers) {
      for (const variable of list(container.env).map(object)) {
        const variableName = text(variable.name);
        if (!variableName || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(variableName)) continue;
        env.add(variableName);
        const value = text(variable.value);
        if (value) for (const host of hostsIn(value)) hosts.add(serviceName(host));
      }
    }
    this.#workloads.push({
      workload: {
        name,
        kind,
        evidence,
        ...(namespace !== 'default' ? { namespace } : {}),
        images: images.sort(),
        ...(tech ? { tech } : {}),
        talksTo: [...hosts],
        env: [...env].sort(),
      },
      labels: labelsOf(object(template.metadata).labels),
      namespace,
    });
  }

  #ingress(namespace: string, spec: Record<string, unknown>): void {
    for (const rule of list(spec.rules).map(object)) {
      const host = text(rule.host) ?? '*';
      for (const entry of list(object(rule.http).paths).map(object)) {
        const backend = object(entry.backend);
        // networking.k8s.io/v1, and the older extensions/v1beta1 form.
        const service = text(object(backend.service).name) ?? text(backend.serviceName);
        if (!service) continue;
        const path = text(entry.path) ?? '/';
        this.#routes.push({
          namespace,
          service,
          route: `${host}${path.startsWith('/') ? '' : '/'}${path}`,
        });
      }
    }
  }

  /** Every workload, with the Services that select it and the routes Ingresses give it. */
  workloads(): ScanWorkload[] {
    const known = new Set(this.#services.map((service) => service.name));
    return this.#workloads
      .map(({ workload, labels, namespace }) => {
        const services = this.#services
          .filter(
            (service) =>
              service.namespace === namespace &&
              Object.keys(service.selector).length > 0 &&
              Object.entries(service.selector).every(([key, value]) => labels[key] === value),
          )
          .map((service) => service.name);
        const routes = this.#routes
          .filter((route) => route.namespace === namespace && services.includes(route.service))
          .map((route) => route.route);
        // In the order the type gives, so `scan --json` reads the same way.
        return {
          name: workload.name,
          kind: workload.kind,
          evidence: workload.evidence,
          ...(workload.namespace ? { namespace: workload.namespace } : {}),
          images: workload.images,
          ...(workload.tech ? { tech: workload.tech } : {}),
          services: [...new Set(services)].sort(),
          talksTo: workload.talksTo
            .filter((host) => known.has(host) && !services.includes(host))
            .sort(),
          env: workload.env,
          routes: [...new Set(routes)].sort(),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.evidence.localeCompare(b.evidence));
  }
}
