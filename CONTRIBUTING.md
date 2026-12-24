# Contributing

Reports and pull requests are welcome in English or Russian. Use synthetic mailboxes, contacts and events. Never attach profiles, live credentials or user data. Report security issues [privately](SECURITY.md).

## Local checks

Use Node 22.18+, npm and Python 3.11+. For document tests follow [the worker setup](docs/documents.md).

```sh
npm ci --ignore-scripts
node scripts/everyday.mjs --check
npm test
node scripts/package.mjs
python scripts/bundle.py
python test/bundle.py
```

The Node packager assembles the Thunderbird Experiment, stamps the version from package.json and produces the XPI and a minimal source ZIP. The bundle builder installs the production lockfile in a temporary directory. Never point a real MCP client at the development build.

When tool schemas change, regenerate the everyday catalog with `node scripts/everyday.mjs`. Keep the [skill](skills/gzx-mail/SKILL.md), [agent guide](docs/agents.md), both READMEs and tests in sync. Cover successful reads, partial results, denied access and offline startup. Test mutations only against isolated fixtures. Keep stdout reserved for stdio JSON-RPC.

## Distribution

The release workflow publishes a matching tag after tests. Preserve the two-file SHA256SUMS format for previous updaters. Publish the exact tested MCPB using the manual MCP Registry workflow with a released version and the reviewed SHA-256 of its server.json. See [add-on review preparation](docs/addons.md) for store requirements.
