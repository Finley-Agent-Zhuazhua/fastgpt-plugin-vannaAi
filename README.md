# FastGPT Vanna.AI Plugin

Vanna.AI is a FastGPT community toolset plugin for Text2SQL workflows. It connects FastGPT to a public HTTPS Vanna-compatible server so agents can generate SQL from natural-language questions and optionally execute the generated SQL through Vanna.

## Tools

### `generateSql`

Sends a natural-language analytics question to `/api/v0/generate_sql` and returns the generated SQL plus the raw Vanna response.

### `runSql`

Sends SQL to `/api/v0/run_sql` and normalizes common Vanna response shapes into `columns`, `rows`, and `rowCount`.

### `askQuestion`

Runs `generateSql` and, when `executeSql` is `true`, follows with `runSql` in a single workflow.

## Secrets

- `baseUrl`: public HTTPS base URL for a Vanna-compatible server, such as `https://vanna.example.com`.
- `apiKey`: optional bearer token for protected Vanna deployments.

## Security

- The plugin never accepts endpoint overrides from tool input.
- `extraPayload` is allowed for Vanna-specific fields, but URL, endpoint, auth, header, token, and API-key override fields are ignored.
- `baseUrl` must use HTTPS and must not contain credentials.
- DNS names are resolved before requests, and loopback/private/link-local/multicast/non-public addresses are blocked.
- Redirects are not followed.
- No real credentials are included in tests or source code.

## Example

```json
{
  "question": "What were total orders by month in 2026?",
  "executeSql": true,
  "timeoutMs": 15000
}
```

## Development

```bash
pnpm install --ignore-workspace
pnpm run type-check
pnpm test
pnpm build
pnpm check
pnpm run pack
```

Use `pnpm run pack` for FastGPT `.pkg` generation; do not use bare `pnpm pack`.
