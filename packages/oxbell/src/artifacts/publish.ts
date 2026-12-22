import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { ArtifactError, type ArtifactRecord, oxbellHome, readRecord, writeRecord } from './record.js';
import { ensureVercel, outputTail, runFailure, runVercel, type Vercel, VercelError } from './vercel.js';

export interface ArtifactOptions {
  /** OxBell home; `oxbellHome(env)` when not given. */
  home?: string;
  /** Environment for `vercel` (PATH and the user's own sign-in); `process.env` when not given. */
  env?: NodeJS.ProcessEnv;
  /** Base for relative paths; `process.cwd()` when not given. */
  cwd?: string;
  now?: () => Date;
}

export interface PublishResult {
  artifact: ArtifactRecord;
  /** True when this publish created the artifact. */
  created: boolean;
}

interface Deployed {
  url: string;
  id: string;
  target: string | undefined;
}

const HTML_FILE = /\.html?$/i;
// Never uploaded from a folder: Git history, and Vercel links that would pick another project.
const NOT_UPLOADED = new Set(['.git', '.vercel']);
const PLACEHOLDER = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>OxBell</title>
<p>This project holds OxBell previews. Open the preview link that OxBell printed.</p>
</html>
`;

function slug(text: string): string {
  const value = text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '').slice(0, 40).replace(/-+$/, '');
  return value || 'artifact';
}

function uniqueName(base: string, taken: ReadonlySet<string>): string {
  let name = base;
  for (let number = 2; taken.has(name); number += 1) name = `${base}-${number}`;
  return name;
}

/** Reads `vercel deploy` output: the JSON document of `--json`, or else the deployment link. */
export function parseDeployOutput(stdout: string): Deployed | undefined {
  let url: string | undefined;
  let id: string | undefined;
  let target: string | undefined;
  try {
    const document = JSON.parse(stdout.trim()) as Record<string, unknown>;
    const deployment = (document.deployment ?? document) as Record<string, unknown>;
    if (typeof deployment.url === 'string') url = deployment.url;
    if (typeof deployment.id === 'string') id = deployment.id;
    const environment = deployment.environment ?? deployment.target;
    if (typeof environment === 'string') target = environment;
  } catch {
    // Plain output: the link is on stdout.
  }
  url ??= stdout.match(/https:\/\/[^\s"'<>]+/g)?.at(-1);
  if (url === undefined) return undefined;
  const link = (/^https?:\/\//.test(url) ? url : `https://${url}`).replace(/\/+$/, '');
  return { url: link, id: id ?? new URL(link).host, target };
}

async function deploy(vercel: Vercel, directory: string): Promise<Deployed> {
  const run = await runVercel(vercel, ['deploy', '--yes', '--json'], { cwd: directory });
  if (run.exitCode !== 0) throw runFailure(run, '`vercel deploy`');
  const deployed = parseDeployOutput(run.stdout);
  if (deployed === undefined) {
    throw new VercelError('failed', '`vercel deploy` printed no deployment link.', outputTail(run));
  }
  return deployed;
}

async function readLink(directory: string): Promise<{ projectId: string; orgId: string }> {
  try {
    const link = JSON.parse(await readFile(join(directory, '.vercel', 'project.json'), 'utf8')) as Record<string, unknown>;
    if (typeof link.projectId === 'string' && typeof link.orgId === 'string') {
      return { projectId: link.projectId, orgId: link.orgId };
    }
  } catch {
    // Reported below.
  }
  throw new VercelError('failed', '`vercel deploy` did not link the upload to a Vercel project.');
}

async function sourceKind(source: string): Promise<'file' | 'folder'> {
  const info = await stat(source).catch(() => undefined);
  if (info?.isDirectory()) return 'folder';
  if (info?.isFile()) {
    if (HTML_FILE.test(source)) return 'file';
    throw new ArtifactError('invalid', `${basename(source)} is not an HTML file. Publish an .html file, or a folder with an index.html.`);
  }
  throw new ArtifactError('not-found', `${source} does not exist.`);
}

/**
 * Publishes a file or folder as a preview deployment in the user's own Vercel account,
 * with the user's own `vercel`, and keeps it in the local record. Nothing else uploads.
 *
 * Each artifact has its own Vercel project, `oxbell-<name>`, so its comments are that
 * project's comments. Vercel makes a new project's first deployment a production one,
 * served on a public domain, so a new artifact first deploys a placeholder page; the
 * artifact itself is always a preview.
 */
export async function publishArtifact(path: string, options: ArtifactOptions = {}): Promise<PublishResult> {
  const source = resolve(options.cwd ?? process.cwd(), path);
  const kind = await sourceKind(source);
  const home = options.home ?? oxbellHome(options.env);
  const artifacts = await readRecord(home);
  const vercel = await ensureVercel(options.env);

  const existing = artifacts.find((artifact) => artifact.source === source);
  const name = existing?.name ?? uniqueName(
    slug(kind === 'file' ? basename(source, extname(source)) : basename(source)),
    new Set(artifacts.map((artifact) => artifact.name)),
  );
  const projectName = existing?.project.name ?? `oxbell-${name}`;
  const staging = await mkdtemp(join(tmpdir(), 'oxbell-artifact-'));
  try {
    let project = existing?.project;
    if (project === undefined) {
      // Without --prod: on a project that already has deployments this is only a preview.
      const placeholder = join(staging, 'placeholder', projectName);
      await mkdir(placeholder, { recursive: true });
      await writeFile(join(placeholder, 'index.html'), PLACEHOLDER);
      await deploy(vercel, placeholder);
      const link = await readLink(placeholder);
      project = { id: link.projectId, orgId: link.orgId, name: projectName };
    }

    const upload = join(staging, 'artifact', projectName);
    if (kind === 'file') {
      await mkdir(upload, { recursive: true });
      await cp(source, join(upload, 'index.html'));
    } else {
      await cp(source, upload, {
        recursive: true,
        filter: (from) => from === source || !NOT_UPLOADED.has(basename(from)),
      });
    }
    await mkdir(join(upload, '.vercel'), { recursive: true });
    await writeFile(join(upload, '.vercel', 'project.json'), JSON.stringify({ projectId: project.id, orgId: project.orgId }));
    const deployed = await deploy(vercel, upload);
    if (deployed.target === 'production') {
      throw new VercelError(
        'failed',
        `Vercel made ${deployed.url} a production deployment, which can be public. Remove it with \`vercel remove ${deployed.url}\`, then publish again.`,
      );
    }

    // Read again: what another OxBell run recorded while this one deployed stays, both other
    // artifacts and comments that a poll of this artifact returned meanwhile.
    const latest = await readRecord(home);
    const current = latest.find((item) => item.name === name) ?? existing;
    const artifact: ArtifactRecord = {
      name,
      source,
      kind,
      url: deployed.url,
      deployment: deployed.id,
      project,
      publishedAt: (options.now?.() ?? new Date()).toISOString(),
      seen: current?.seen ?? {},
      ...(current?.checked === undefined ? {} : { checked: current.checked }),
    };
    await writeRecord(home, [...latest.filter((item) => item.name !== name), artifact]);
    return { artifact, created: existing === undefined };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
