# Configuration

Everything is set through environment variables read once at start. There is no remote settings service. A value that fails validation stops the server with a message that names the variable and never prints its value.

The service runs in two places, and they take different settings. The Node server (local development, tests, optional self-hosting) reads the process environment. The Cloudflare Worker reads the variables and secrets of its deployment. The live provider group is the same in both.

## Node server

| Variable | Required | Default | Meaning |
| -------- | -------- | ------- | ------- |
| `DATABASE_PATH` | yes | none | Path of the SQLite file that holds the ledger, or `:memory:` for a database that lives only as long as the process. The schema in `src/ledger/schema.ts` is applied at start. `npm run dev` and `npm run preview` set `:memory:`. The admin command reads the same variable. |
| `PORT` | no | `8787` | Listening port. |
| `HOST` | no | `127.0.0.1` | Listening address. Loopback unless set. The container image sets `0.0.0.0`. |
| `PUBLIC_ORIGIN` | for a hosted server | none | Public address, scheme and host only, such as `https://example.com`. Makes link-preview addresses absolute and restricts state-changing example calls to that origin. |
| `SELF_SERVE` | no | off | Set to `on` to let anyone open a workspace with `POST /v1/workspaces`. Off, workspaces come from the admin command only. |
| `RECOVERY_KEY` | no | unset | Cloudflare only, and a secret. While it is set to 32 characters or more, `/_recovery/...` lets its holder restore the whole database to an earlier point. Set it for a restore and remove it afterwards. See [rollback.md](rollback.md). |
| `SECURE_COOKIES` | for a hosted server | off | Set to `1` behind TLS so the session cookie is marked `Secure`. |
| `TRUSTED_PROXY_HOPS` | behind a proxy | `0` | Number of reverse proxies that append to `X-Forwarded-For`. Rate limits use the entry that many places from the right. `0` uses the socket address and ignores the header. |
| `BUILD_ID` | in a container | Git commit | Build name shown on pages, statements and `/status`. The image stamps it at build time because it has no Git checkout. |
| `EVIDENCE_PATH` | no | `artifacts/evidence/latest.json` | Where `/api/proof` reads the evidence file. |

## Caps

Read by the Node server and by the Worker. Each is optional and must be a whole number.

| Variable | Default | Meaning |
| -------- | ------- | ------- |
| `SIGNUPS_PER_HOUR_PER_ADDRESS` | `5` | Workspaces one address may open in an hour. An IPv6 address counts by its /64. `0` closes sign-up. |
| `SIGNUPS_PER_DAY` | `500` | Workspaces accepted in any 24 hours from everyone together. `0` closes sign-up. |
| `V1_REQUESTS_PER_MINUTE` | `240` | Requests one token may make to `/v1` in a minute. |

Lower the two sign-up caps to slow abuse without a code change. `SELF_SERVE` set to anything but `on` switches sign-up off entirely. The load check needs them raised on the server it runs against, which must never be the public one.

On Cloudflare they are passed like the other variables, as `--var NAME:value` on the deploy command. A deploy without them returns to the defaults.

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

`.env.example` lists the Node variables. Copy it, fill it in and keep the copy out of Git.

## Cloudflare

The Worker has no listening port, no database path and no proxy setting. The database belongs to the Durable Object, the session cookie is always marked `Secure`, and the client address comes from the `CF-Connecting-IP` header, which the platform sets. `DATABASE_PATH`, `PORT`, `HOST`, `SECURE_COOKIES`, `TRUSTED_PROXY_HOPS` and `EVIDENCE_PATH` are not read there.

| Variable | Required | Default | Meaning |
| -------- | -------- | ------- | ------- |
| `BUILD_ID` | yes, at deploy | `unstamped` | The id printed by `npm run cf:build`. Shown on pages, statements and `/status`, and compared with the evidence file by `/proof`. |
| `PUBLIC_ORIGIN` | yes, at deploy | none | Same meaning as on Node. |

Both are passed on the deploy command, on every deploy, as shown in [deployment.md](deployment.md):

```bash
npx wrangler deploy --var BUILD_ID:<printed id> --var PUBLIC_ORIGIN:https://<domain>
```

The bindings (the Durable Object `LEDGER` and the asset store `ASSETS`) are fixed in `wrangler.jsonc` and are not settings.

### Live provider on Cloudflare

**Live mode has never been enabled, on Cloudflare or anywhere else.** No secret has been set and no deploy has been made. This is how it would be done.

The Worker reads the same live provider group as the Node server. The key is a secret, stored with:

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

The command asks for the value, so the key never appears in a file or in shell history. The other variables of the group are not secret. They would be passed as `--var NAME:value` on the deploy command, next to `BUILD_ID` and `PUBLIC_ORIGIN`.

A partial group makes the Durable Object refuse every request, the example pages included. That is the intended failure: a half-configured deployment must not serve anything. Follow "Before the first paid call" in [live-provider.md](live-provider.md) before setting any of it.

## What is not configurable

- Provider addresses. The registry names each destination in code.
- Prompts. A live tool is a fixed prompt in `src/adapters/live-tools.ts`.
- Job limits per policy. They are in `src/policies.ts` and change by code review.
