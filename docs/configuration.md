# Configuration

Everything is set through environment variables read once at start. There is no configuration file and no remote settings service. A value that fails validation stops the server with a message that names the variable and never prints its value.

## Server

| Variable | Required | Default | Meaning |
| -------- | -------- | ------- | ------- |
| `DATABASE_URL` | yes | none | Postgres connection string. Migrations in `migrations/` are applied at start. |
| `PORT` | no | `8787` | Listening port. |
| `HOST` | no | `127.0.0.1` | Listening address. Loopback unless set. The container image sets `0.0.0.0`. |
| `PUBLIC_ORIGIN` | for a hosted server | none | Public address, scheme and host only, such as `https://example.com`. Makes link-preview addresses absolute and restricts state-changing sandbox calls to that origin. |
| `SECURE_COOKIES` | for a hosted server | off | Set to `1` behind TLS so the sandbox cookie is marked `Secure`. |
| `TRUSTED_PROXY_HOPS` | behind a proxy | `0` | Number of reverse proxies that append to `X-Forwarded-For`. Rate limits use the entry that many places from the right. `0` uses the socket address and ignores the header. |
| `BUILD_ID` | in a container | Git commit | Build name shown on pages, statements and `/status`. The image stamps it at build time because it has no Git checkout. |
| `EVIDENCE_PATH` | no | `artifacts/evidence/latest.json` | Where `/api/proof` reads the evidence file. |

## Live provider

All of these are empty by default, and then every provider is an in-process test double. Setting `LIVE_PROVIDER` makes real, billed requests possible, so the server refuses to start unless the whole group is valid. See [live-provider.md](live-provider.md) before filling them in.

| Variable | Required | Default | Meaning |
| -------- | -------- | ------- | ------- |
| `LIVE_PROVIDER` | to enable | none | Only `anthropic` is accepted. |
| `LIVE_PROVIDER_ACK` | yes | none | Must be exactly `real-charges-approved`. A second, deliberate step so a copied variable cannot enable spending by accident. |
| `ANTHROPIC_API_KEY` | yes | none | The provider key. Keep it in the host's secret store. It is sent only to `api.anthropic.com`, which is fixed in code and cannot be redirected by another variable. |
| `LIVE_PRICE_INPUT_USD_PER_MTOK` | yes | none | Input price in US dollars per million tokens, copied from the provider's price page. |
| `LIVE_PRICE_OUTPUT_USD_PER_MTOK` | yes | none | Output price in US dollars per million tokens. |
| `LIVE_PRICE_CHECKED_ON` | yes | none | The date a person checked those prices, as `YYYY-MM-DD`. It is logged at start. |
| `LIVE_SPEND_CAP_USD` | yes | none | The most this database may ever hold in confirmed charges plus open holds for the provider, across all jobs. Up to six decimals. |
| `LIVE_MODEL` | no | `claude-opus-5-5` | Model identifier. The price table must describe this model. |
| `LIVE_EFFORT` | no | `low` | `low`, `medium` or `high`. |
| `LIVE_TIMEOUT_MS` | no | `60000` | How long to wait for a reply before the outcome is treated as unknown. |

There are no default prices on purpose. A built-in price would go stale silently, and a stale price makes every ceiling wrong.

## Staging compose file

`compose.staging.yml` also reads `POSTGRES_PASSWORD`, which sets the password of its own Postgres container. Copy `.env.example`, fill it in and keep the copy out of Git.

## What is not configurable

- Provider addresses. The registry names each destination in code.
- Prompts. A live tool is a fixed prompt in `src/adapters/live-tools.ts`.
- Job limits per policy. They are in `src/policies.ts` and change by code review.
