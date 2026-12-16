const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  candidateSpecPaths,
  isOpenApiDocument,
  syncOrganization,
} = require('../scripts/sync-openapi');

test('finds OpenAPI and Swagger files regardless of path and case', () => {
  const tree = [
    { type: 'blob', path: 'api/openapi.yaml' },
    { type: 'blob', path: 'specs/swagger-v2.json' },
    { type: 'blob', path: 'openapi.yml' },
    { type: 'blob', path: 'docs/API.yaml' },
    { type: 'tree', path: 'openapi.yaml' },
  ];

  assert.deepEqual(candidateSpecPaths(tree), [
    'api/openapi.yaml',
    'openapi.yml',
    'specs/swagger-v2.json',
  ]);
});

test('accepts OpenAPI YAML and JSON but rejects unrelated or malformed documents', () => {
  assert.equal(isOpenApiDocument('openapi.yaml', 'openapi: 3.0.3\ninfo:\n  title: API\n'), true);
  assert.equal(isOpenApiDocument('swagger.yml', 'swagger: "2.0"\ninfo:\n  title: API\n'), true);
  assert.equal(isOpenApiDocument('openapi.json', '{"openapi":"3.1.0"}'), true);
  assert.equal(isOpenApiDocument('swagger.json', '{"swagger":"2.0"}'), true);
  assert.equal(isOpenApiDocument('openapi.json', '{invalid json'), false);
  assert.equal(isOpenApiDocument('openapi.yaml', 'title: Not an OpenAPI document\n'), false);
});

test('syncs public schema files into a clean generated directory', async () => {
  const temporaryDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openapi-sync-test-'));
  const outputDir = path.join(temporaryDir, 'external-schemas');
  await fs.mkdir(outputDir);
  await fs.writeFile(path.join(outputDir, 'stale.txt'), 'stale');

  const fetchImpl = async (input) => {
    const url = new URL(input);
    let body;
    if (url.pathname === '/orgs/khulnasoft/repos') {
      assert.equal(url.searchParams.get('type'), 'public');
      body = [{
        name: 'sample-api',
        default_branch: 'main',
        full_name: 'khulnasoft/sample-api',
        html_url: 'https://github.com/khulnasoft/sample-api',
      }];
    } else if (url.pathname.endsWith('/git/trees/main')) {
      body = {
        truncated: false,
        tree: [
          { type: 'blob', path: 'spec/openapi.yaml', sha: 'schema-sha' },
          { type: 'blob', path: 'README.md', sha: 'readme-sha' },
        ],
      };
    } else if (url.pathname.endsWith('/git/blobs/schema-sha')) {
      body = {
        content: Buffer.from('openapi: 3.1.0\n').toString('base64'),
      };
    } else {
      throw new Error(`Unexpected request: ${url}`);
    }

    return { ok: true, json: async () => body };
  };

  try {
    await syncOrganization({
      org: 'khulnasoft',
      token: 'test-token',
      outputDir,
      fetchImpl,
    });

    assert.equal(
      await fs.readFile(path.join(outputDir, 'repositories/sample-api/spec/openapi.yaml'), 'utf8'),
      'openapi: 3.1.0\n',
    );
    await assert.rejects(fs.stat(path.join(outputDir, 'stale.txt')), { code: 'ENOENT' });
    const manifest = JSON.parse(await fs.readFile(path.join(outputDir, 'sources.json'), 'utf8'));
    assert.deepEqual(manifest, [{
      repository: 'sample-api',
      path: 'spec/openapi.yaml',
      sha: 'schema-sha',
      url: 'https://github.com/khulnasoft/sample-api/blob/main/spec/openapi.yaml',
    }]);
  } finally {
    await fs.rm(temporaryDir, { recursive: true, force: true });
  }
});
