# KhulnaSoft API Schemas

This repository contains OpenAPI schemas for the KhulnaSoft API.

## Sync schemas from the KhulnaSoft organization

The `Sync organization OpenAPI schemas` workflow scans all public repositories
in the `khulnasoft` organization for files named `openapi.*` or `swagger.*`
with a YAML, YML, or JSON extension. Private repositories are excluded. It
copies valid OpenAPI documents to
`external-schemas/repositories/<repository>/<original-path>` and opens or updates a pull
request; it does not overwrite this repository's `openapi.yaml` or
`openapi.json`.

The workflow runs daily and can also be started manually. Its workflow token
needs contents and pull-request write permissions to create the update PR.

Run the sync locally with `GITHUB_TOKEN=<token> npm run sync:openapi`. The
optional `GITHUB_ORG` environment variable overrides the organization name.
