# LOI Submission Service

Please refer to https://github.com/UKForeignOffice/loi-application-service for setup instructions

## Node.js

Use Node.js **26.13.1**, pinned in `.nvmrc` and used by CI:

```sh
nvm install
nvm use
npm ci --no-audit --no-fund
```

Docker uses `node:26-alpine` and installs its own dependencies.

## About

This repo complements the LOI Application Service by adding the ability to send applications to Casebook

Queued applications are processed only when their persisted application payment is complete and has status `AUTHORISED`. Unauthorised queued applications are marked failed without being sent downstream; payment lookup errors are logged without processing the application.

## Code Quality

This project uses **Biome** for formatting and linting.

**Available commands:**
- `npm run format` — Format and lint all files
- `npm run quality` — Check only changed files against the `develop` branch

**VSCode Setup:**

Install the [Biome extension](https://biomejs.dev/guides/editors/vscode/) (`biomejs.biome`), then add to `.vscode/settings.json`:

```jsonc
{
  "editor.defaultFormatter": "biomejs.biome",
  "editor.formatOnSave": true,
  "editor.codeActionsOnSave": {
    "source.fixAll.biome": "explicit",
    "source.organizeImports.biome": "explicit"
  }
}
```

For other IDE see https://biomejs.dev/guides/getting-started/#editor-integrations
