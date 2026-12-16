const fs = require('node:fs/promises');
const path = require('node:path');

const API_ROOT = 'https://api.github.com';
const PAGE_SIZE = 100;
const SPEC_FILENAME = /^(openapi|swagger)(?:[-_.].*)?\.(yaml|yml|json)$/i;

async function githubJson(url, token, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'khulnasoft-api-schemas-sync',
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub API request failed (${response.status}): ${url}`);
  }

  return response.json();
}

async function listRepositories(org, token, fetchImpl) {
  const repositories = [];

  for (let page = 1; ; page += 1) {
    const url = new URL(`${API_ROOT}/orgs/${encodeURIComponent(org)}/repos`);
    url.searchParams.set('type', 'public');
    url.searchParams.set('per_page', String(PAGE_SIZE));
    url.searchParams.set('page', String(page));

    const batch = await githubJson(url, token, fetchImpl);
    repositories.push(...batch);
    if (batch.length < PAGE_SIZE) return repositories;
  }
}

function isOpenApiDocument(filePath, content) {
  if (filePath.toLowerCase().endsWith('.json')) {
    try {
      const document = JSON.parse(content);
      return typeof document.openapi === 'string' || typeof document.swagger === 'string';
    } catch {
      return false;
    }
  }

  return /^\s*(?:openapi|swagger)\s*:/m.test(content);
}

function candidateSpecPaths(tree) {
  return tree
    .filter((entry) => {
      if (entry.type !== 'blob') return false;
      const basename = path.posix.basename(entry.path);
      return SPEC_FILENAME.test(basename);
    })
    .map((entry) => entry.path)
    .sort();
}

function outputPathFor(outputDir, repository, specPath) {
  const destination = path.resolve(outputDir, 'repositories', repository, specPath);
  const root = `${path.resolve(outputDir)}${path.sep}`;
  if (!destination.startsWith(root)) {
    throw new Error(`Invalid schema path: ${repository}/${specPath}`);
  }
  return destination;
}

async function syncOrganization({
  org,
  token,
  outputDir,
  fetchImpl = fetch,
}) {
  if (!token) throw new Error('GITHUB_TOKEN is required to scan the organization');

  const repositories = (await listRepositories(org, token, fetchImpl))
    .filter((repository) => repository.default_branch)
    .sort((left, right) => left.name.localeCompare(right.name));
  const schemas = [];

  for (const repository of repositories) {
    const treeUrl = new URL(
      `${API_ROOT}/repos/${encodeURIComponent(org)}/${encodeURIComponent(repository.name)}/git/trees/${encodeURIComponent(repository.default_branch)}`,
    );
    treeUrl.searchParams.set('recursive', '1');
    const treeResponse = await githubJson(treeUrl, token, fetchImpl);
    if (treeResponse.truncated) {
      throw new Error(`Repository tree was truncated: ${repository.full_name}`);
    }

    for (const specPath of candidateSpecPaths(treeResponse.tree)) {
      const blob = treeResponse.tree.find((entry) => entry.path === specPath);
      const blobUrl = `${API_ROOT}/repos/${encodeURIComponent(org)}/${encodeURIComponent(repository.name)}/git/blobs/${blob.sha}`;
      const blobResponse = await githubJson(blobUrl, token, fetchImpl);
      const content = Buffer.from(blobResponse.content, 'base64').toString('utf8');

      if (!isOpenApiDocument(specPath, content)) continue;

      schemas.push({
        repository: repository.name,
        path: specPath,
        sha: blob.sha,
        url: `${repository.html_url}/blob/${repository.default_branch
          .split('/')
          .map(encodeURIComponent)
          .join('/')}/${specPath.split('/').map(encodeURIComponent).join('/')}`,
        content,
      });
    }
  }

  await writeSchemas(outputDir, schemas);
  console.log(`Synced ${schemas.length} OpenAPI schema(s) from ${repositories.length} repository(ies).`);
}

async function writeSchemas(outputDir, schemas) {
  const resolvedOutputDir = path.resolve(outputDir);
  const parentDir = path.dirname(resolvedOutputDir);
  await fs.mkdir(parentDir, { recursive: true });

  const stagingDir = await fs.mkdtemp(path.join(parentDir, '.external-schemas-'));
  try {
    for (const schema of schemas) {
      const destination = outputPathFor(stagingDir, schema.repository, schema.path);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, schema.content);
    }

    const manifest = schemas
      .map(({ content, ...source }) => source)
      .sort((left, right) =>
        `${left.repository}/${left.path}`.localeCompare(`${right.repository}/${right.path}`),
      );
    await fs.writeFile(
      path.join(stagingDir, 'sources.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );

    const backupDir = `${resolvedOutputDir}.backup-${process.pid}`;
    let movedOldOutput = false;
    try {
      await fs.rename(resolvedOutputDir, backupDir);
      movedOldOutput = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    try {
      await fs.rename(stagingDir, resolvedOutputDir);
    } catch (error) {
      if (movedOldOutput) await fs.rename(backupDir, resolvedOutputDir);
      throw error;
    }

    if (movedOldOutput) await fs.rm(backupDir, { recursive: true, force: true });
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const org = process.env.GITHUB_ORG || 'khulnasoft';
  const outputDir = process.env.OPENAPI_OUTPUT_DIR || path.join(__dirname, '..', 'external-schemas');

  syncOrganization({ org, token, outputDir }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  candidateSpecPaths,
  isOpenApiDocument,
  syncOrganization,
};
