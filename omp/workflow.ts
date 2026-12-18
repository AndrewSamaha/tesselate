import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

type NodeLabel = { id: string; role: string; brief: string; model?: string; role_preset?: string };
export type WorkflowNode = NodeLabel & (
  | { kind: "advisory"; after?: string[] }
  | { kind: "code"; after?: string[]; base?: string; combine?: string[]; reviews?: "independent" | "none" }
  | { kind: "review"; subject: string }
  | { kind: "choose"; after?: string[]; alternatives: string[]; owner: "driver" | "human" | "worker" }
);
export type WorkflowGraph = { format: 1; nodes: WorkflowNode[]; output?: string };

const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const nodeFields = ["id", "kind", "role", "brief", "model", "role_preset"];

function isKebab(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && kebab.test(value);
}

function invalid(message: string): never {
  throw new Error(`Invalid workflow graph: ${message}`);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    invalid(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function onlyFields(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const field of Reflect.ownKeys(value)) {
    if (typeof field !== "string" || !allowed.includes(field)) invalid(`${label} has unknown field ${String(field)}.`);
  }
}

function identifier(value: unknown, label: string): string {
  if (!isKebab(value) || Object.hasOwn(Object.prototype, value)) {
    invalid(`${label} must be a lowercase kebab-case identifier of at most 64 characters.`);
  }
  return value;
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string" || value.length > maximum || !value.trim() || value.includes("\0")) {
    invalid(`${label} must be a nonempty string of at most ${maximum} characters without NULs.`);
  }
  return value.trim();
}

function edges(value: unknown, label: string, minimum = 0): string[] {
  if (!Array.isArray(value) || value.length < minimum) {
    invalid(`${label} must be an array of node identifiers${minimum ? ` with at least ${minimum} entries` : ""}.`);
  }
  return Array.from(value, (entry, index) => identifier(entry, `${label}[${index}]`));
}

function parseNode(value: unknown, index: number): WorkflowNode {
  const raw = object(value, `nodes[${index}]`);
  const id = identifier(raw.id, `nodes[${index}].id`);
  const label = `node ${id}`;
  const common: NodeLabel = { id, role: text(raw.role, `${label}.role`, 128), brief: text(raw.brief, `${label}.brief`, 32_768) };
  if (raw.model !== undefined) common.model = text(raw.model, `${label}.model`, 256);
  if (raw.role_preset !== undefined) common.role_preset = identifier(raw.role_preset, `${label}.role_preset`);
  switch (raw.kind) {
    case "advisory": {
      onlyFields(raw, [...nodeFields, "after"], label);
      const node: WorkflowNode = { kind: "advisory", ...common };
      if (raw.after !== undefined) node.after = edges(raw.after, `${label}.after`);
      return node;
    }
    case "code": {
      onlyFields(raw, [...nodeFields, "after", "base", "combine", "reviews"], label);
      const node: WorkflowNode = { kind: "code", ...common };
      if (raw.reviews !== undefined) {
        if (raw.reviews !== "independent" && raw.reviews !== "none") throw new Error(`${label}.reviews must be "independent" or "none"`);
        node.reviews = raw.reviews;
      }
      if (raw.after !== undefined) node.after = edges(raw.after, `${label}.after`);
      if (raw.base !== undefined) node.base = identifier(raw.base, `${label}.base`);
      if (raw.combine !== undefined) node.combine = edges(raw.combine, `${label}.combine`, 2);
      return node;
    }
    case "review":
      onlyFields(raw, [...nodeFields, "subject"], label);
      return { kind: "review", ...common, subject: identifier(raw.subject, `${label}.subject`) };
    case "choose": {
      onlyFields(raw, [...nodeFields, "after", "alternatives", "owner"], label);
      const owner = raw.owner;
      if (owner !== "driver" && owner !== "human" && owner !== "worker") {
        invalid(`${label}.owner must be driver, human, or worker.`);
      }
      const node: WorkflowNode = { kind: "choose", ...common, alternatives: edges(raw.alternatives, `${label}.alternatives`, 2), owner };
      if (raw.after !== undefined) node.after = edges(raw.after, `${label}.after`);
      return node;
    }
    default:
      return invalid(`${label}.kind must be advisory, code, review, or choose.`);
  }
}

export function workflowDependencies(node: WorkflowNode): string[] {
  switch (node.kind) {
    case "advisory": return [...node.after ?? []];
    case "code": return [...node.after ?? [], ...(node.base === undefined ? [] : [node.base]), ...node.combine ?? []];
    case "review": return [node.subject];
    case "choose": return [...node.after ?? [], ...node.alternatives];
  }
}

export function parseWorkflowGraph(input: unknown): WorkflowGraph {
  const raw = object(input, "graph");
  onlyFields(raw, ["format", "nodes", "output"], "graph");
  if (raw.format !== 1) invalid("format must be 1.");
  if (!Array.isArray(raw.nodes)) invalid("nodes must be an array.");
  const graph: WorkflowGraph = { format: 1, nodes: Array.from(raw.nodes, parseNode) };
  if (raw.output !== undefined) graph.output = identifier(raw.output, "output");

  const nodes = new Map<string, WorkflowNode>();
  for (const node of graph.nodes) {
    if (nodes.has(node.id)) invalid(`duplicate node ID ${node.id}.`);
    nodes.set(node.id, node);
  }
  const dependents = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  const reviewCounts = new Map<string, number>();
  const ready: WorkflowNode[] = [];
  for (const node of graph.nodes) {
    const dependencies = workflowDependencies(node);
    if (new Set(dependencies).size !== dependencies.length) invalid(`node ${node.id} has duplicate dependencies.`);
    for (const dependency of dependencies) {
      if (!nodes.has(dependency)) invalid(`node ${node.id} references unknown node ${dependency}.`);
      const children = dependents.get(dependency);
      if (children) children.push(node.id);
      else dependents.set(dependency, [node.id]);
    }
    if (node.kind === "review") {
      if (nodes.get(node.subject)?.kind !== "code") invalid(`review ${node.id} must reference a code node.`);
      reviewCounts.set(node.subject, (reviewCounts.get(node.subject) ?? 0) + 1);
    }
    remaining.set(node.id, dependencies.length);
    if (dependencies.length === 0) ready.push(node);
  }

  const commits = new Set<string>();
  for (let index = 0; index < ready.length; index++) {
    const node = ready[index];
    if (node.kind === "code") {
      if (node.reviews === "none") {
        if ((reviewCounts.get(node.id) ?? 0) > 0) invalid(`code node ${node.id} declares no reviews, so it cannot carry review nodes.`);
      } else if ((reviewCounts.get(node.id) ?? 0) < 2) invalid(`code node ${node.id} needs at least two reviews.`);
      if ((node.base !== undefined && !commits.has(node.base)) || node.combine?.some(id => !commits.has(id))) {
        invalid(`code node ${node.id} must use commit-producing nodes for base and combine.`);
      }
      commits.add(node.id);
    } else if (node.kind === "choose") {
      const commit = commits.has(node.alternatives[0]);
      if (node.alternatives.some(id => commits.has(id) !== commit)) {
        invalid(`choose node ${node.id} cannot mix commit-producing and result-producing alternatives.`);
      }
      if (commit) commits.add(node.id);
    }
    for (const dependent of dependents.get(node.id) ?? []) {
      const count = remaining.get(dependent)! - 1;
      remaining.set(dependent, count);
      if (count === 0) ready.push(nodes.get(dependent)!);
    }
  }
  if (ready.length !== graph.nodes.length) invalid("dependencies contain a cycle.");
  if (graph.output !== undefined && !commits.has(graph.output)) invalid(`output ${graph.output} must reference a commit-producing node.`);
  return graph;
}

export function producesCommit(graph: WorkflowGraph, id: string): boolean {
  let node = graph.nodes.find(node => node.id === id);
  if (node?.kind !== "choose") return node?.kind === "code";
  // A validated choose node has homogeneous alternatives, so just follow the first.
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  for (let hops = 0; node?.kind === "choose" && hops < nodes.size; hops++) node = nodes.get(node.alternatives[0]);
  return node?.kind === "code";
}

function validName(name: unknown): name is string {
  return isKebab(name) && name !== "standard" && name !== "compare";
}

function parseReference(reference: string): { name: string; revision?: number } {
  if (typeof reference !== "string") throw new Error("Workflow template reference must be a string.");
  const [name, rawRevision, extra] = reference.split("@");
  if (!validName(name)) throw new Error(`Invalid or reserved workflow template name: ${name}`);
  if (rawRevision === undefined) return { name };
  const revision = Number(rawRevision);
  if (extra !== undefined || !/^[1-9][0-9]*$/.test(rawRevision) || !Number.isSafeInteger(revision)) {
    throw new Error(`Invalid workflow template revision: ${reference}`);
  }
  return { name, revision };
}

function requireDirectory(path: string, create = false): boolean {
  let metadata = lstatSync(path, { throwIfNoEntry: false });
  if (!metadata && create) {
    try { mkdirSync(path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    metadata = lstatSync(path);
  }
  if (!metadata) return false;
  if (!metadata.isDirectory()) throw new Error(`Workflow template directory must not be a symlink or non-directory: ${path}`);
  return true;
}

function templateRoot(repo: string, create = false): string | undefined {
  const root = resolve(repo);
  if (!requireDirectory(root)) {
    if (create) throw new Error(`Workflow template repository does not exist: ${root}`);
    return undefined;
  }
  const state = join(root, ".tesselate"), workflows = join(state, "workflows");
  return requireDirectory(state, create) && requireDirectory(workflows, create) ? workflows : undefined;
}

function regularFile(path: string): boolean {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (!metadata) return false;
  if (!metadata.isFile()) throw new Error(`Workflow template revision must be a regular file without symlinks: ${path}`);
  return true;
}

function revisions(directory: string): number[] {
  const found: number[] = [];
  for (const filename of readdirSync(directory).sort()) {
    const match = /^([1-9][0-9]*)\.json$/.exec(filename);
    if (!match) continue;
    const revision = Number(match[1]);
    if (!Number.isSafeInteger(revision)) throw new Error(`Invalid workflow template revision: ${join(directory, filename)}`);
    if (regularFile(join(directory, filename))) found.push(revision);
  }
  return found;
}

function latestRevision(directory: string): number {
  let latest = 0;
  for (const revision of revisions(directory)) if (revision > latest) latest = revision;
  return latest;
}

export function readWorkflowTemplate(repo: string, reference: string): { reference: string; graph: WorkflowGraph } | undefined {
  const { name, revision: requested } = parseReference(reference);
  const root = templateRoot(repo);
  if (!root) return undefined;
  const directory = join(root, name);
  if (!requireDirectory(directory)) return undefined;
  const revision = requested ?? latestRevision(directory);
  if (!revision) return undefined;
  const path = join(directory, `${revision}.json`);
  if (!regularFile(path)) return undefined;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) throw new Error("expected a regular file");
      const json = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd));
      return { reference: `${name}@${revision}`, graph: parseWorkflowGraph(JSON.parse(json)) };
    } finally { closeSync(fd); }
  } catch (error) {
    throw new Error(`Cannot read workflow template ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function listWorkflowTemplates(repo: string): string[] {
  const root = templateRoot(repo);
  if (!root) return [];
  const references: string[] = [];
  for (const name of readdirSync(root).sort()) {
    if (!validName(name)) continue;
    const directory = join(root, name);
    if (!requireDirectory(directory)) continue;
    for (const revision of revisions(directory)) references.push(`${name}@${revision}`);
  }
  return references.sort();
}

export function saveWorkflowTemplate(repo: string, name: string, graph: WorkflowGraph, previous?: string): string {
  if (!validName(name)) throw new Error(`Invalid or reserved workflow template name: ${name}`);
  const expected = previous === undefined ? undefined : parseReference(previous);
  if (expected && (expected.name !== name || expected.revision === undefined)) {
    throw new Error(`Previous workflow template must be an exact revision of ${name}.`);
  }
  const normalized = parseWorkflowGraph(graph);
  const root = templateRoot(repo, !expected);
  const directory = root && join(root, name);
  if (!directory || !requireDirectory(directory, !expected)) throw new Error(`Workflow template ${name} has no revisions.`);

  const latest = latestRevision(directory);
  if (!expected && latest !== 0) throw new Error(`Workflow template ${name} already exists at ${name}@${latest}; specify its exact previous revision.`);
  if (expected && expected.revision !== latest) {
    throw new Error(`Workflow template ${previous} is not the latest revision${latest ? ` (${name}@${latest})` : ""}.`);
  }
  const revision = latest + 1;
  if (!Number.isSafeInteger(revision)) throw new Error(`Workflow template ${name} has reached the revision limit.`);
  const destination = join(directory, `${revision}.json`);
  const temporary = join(directory, `.tesselate-${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o666);
  try {
    try {
      writeFileSync(fd, `${JSON.stringify(normalized, null, 2)}\n`);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    linkSync(temporary, destination); // Publish exclusively; another writer may have won this revision.
  } finally { unlinkSync(temporary); }
  return `${name}@${revision}`;
}
