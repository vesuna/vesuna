# Vesuna registration records

The [daily registry check](https://github.com/vesuna/vesuna/actions/workflows/identity.yml) compares the public MCP listing, the server’s tool descriptions and the agent metadata on Robinhood Chain. Its badge reports the last workflow result. A network failure can also cause a failed check.

| Record | What to compare |
| --- | --- |
| [Official MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/app.vesuna%2Fvesuna/versions/latest) | The active entry for `app.vesuna/vesuna` points to `https://vesuna.app/mcp` over Streamable HTTP. |
| [ERC-8004 registration transaction](https://robinhoodchain.blockscout.com/tx/0x604593d2b3dabbf7eb6df7b36ad71bc36fd40d746e064b049f5596c290610a94) | See the Registered event for agent 28834 on Robinhood Chain, chain ID 4663. |
| [Domain record](https://vesuna.app/.well-known/agent-registration.json) | The registry is `eip155:4663:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`. The agent metadata matches the registry’s tokenURI on two RPC endpoints. |

Run `node scripts/check-identity.mjs` with Node.js 24+ to repeat these read-only checks. The script lists MCP tools and checks their read-only annotations. It needs no wallet or API key. The checks establish consistency between public records. They provide no security audit or financial endorsement.

The three npm badges show the packages’ latest versions independently of the MCP server version. [Vesuna Proof](https://vesuna.app/proof) reports the test evidence for the deployed build, which can differ from the latest commit on GitHub.

## Where to try Vesuna

[Glama](https://glama.ai/mcp/connectors/app.vesuna/vesuna) verifies control of the hosted connector and tests its connection. [MCPtry](https://mcptry.com/servers/app.vesuna/vesuna) checks the remote server and lists its verified maintainer. Its README badge shows the directory score. The security check has a separate grade.

The [ClawHub listing](https://clawhub.ai/vesuna/skills/vesuna) publishes the skill under the Vesuna organization. The badge reads the publisher handle from the [public skill record](https://clawhub.ai/api/v1/skills/vesuna).

Try the [local budget skill](../skills/vesuna/SKILL.md) or call `check_job_budget` on the public MCP endpoint with `{"limitMicros":530000,"spentMicros":430000,"heldMicros":10000,"maxRequestMicros":100000}`. Expect `blocked` with a $0.01 shortfall. Set the limit to 540000 for `fits`. Both previews leave the ledger unchanged.

## Adding a registration

1. Confirm the public record identifies Vesuna and links to its official domain or package.
2. Add the record, its scope and its public verification link here. Add the linked badge in the corresponding README row.
3. For a machine-readable record, extend the check with the expected identifier and endpoint. Use the provider’s exact status and keep registration separate from certification.
