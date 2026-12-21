# Workspace API walkthrough

A sandbox job from an empty database to a statement, with the commands an operator would type. It uses test doubles with simulated prices. Nothing here reaches a real provider.

The walkthrough runs on the Node server with the ledger in one SQLite file. The admin command and the server must use the same file, so set `DATABASE_PATH` to the same path in every terminal you use. The file is created on first use:

```bash
export DATABASE_PATH="${TMPDIR:-/tmp}/vesuna-walkthrough.db"
```

Create a workspace and two tokens:

```bash
node src/admin.ts workspace-create --id acme --name "Acme" --owner alice --operator bob
```

```bash
OPERATOR=$(node src/admin.ts token-issue --workspace acme --actor bob)
```

```bash
OWNER=$(node src/admin.ts token-issue --workspace acme --actor alice)
```

In a second terminal, set the same `DATABASE_PATH` and start the server:

```bash
export DATABASE_PATH="${TMPDIR:-/tmp}/vesuna-walkthrough.db"
```

```bash
npm start
```

It prints the address it listens on, `http://127.0.0.1:8787` unless `PORT` is set. Go back to the first terminal for the rest.

Create a job with a $0.50 limit. Amounts are integer microdollars as strings:

```bash
curl -s -X POST localhost:8787/v1/jobs -H "authorization: Bearer $OPERATOR" -H 'content-type: application/json' -d '{"policyId":"sandbox-market-brief","clientRef":"report-17","limitMicros":"500000"}'
```

Run the three requests of the market brief, each with its own idempotency key of 8 to 128 characters. Replace `JOB` with the `jobId` from the reply:

```bash
curl -s -X POST localhost:8787/v1/jobs/JOB/operations -H "authorization: Bearer $OPERATOR" -H 'content-type: application/json' -H 'idempotency-key: report-17-step-1' -d '{"provider":"sandbox-model","tool":"summarize","label":"Model step"}'
```

```bash
curl -s -X POST localhost:8787/v1/jobs/JOB/operations -H "authorization: Bearer $OPERATOR" -H 'content-type: application/json' -H 'idempotency-key: report-17-step-2' -d '{"provider":"sandbox-data","tool":"dataset-lookup","label":"Market data"}'
```

```bash
curl -s -X POST localhost:8787/v1/jobs/JOB/operations -H "authorization: Bearer $OPERATOR" -H 'content-type: application/json' -H 'idempotency-key: report-17-step-3' -d '{"provider":"sandbox-model","tool":"follow-up","label":"Additional request"}'
```

The third reply has `"decision":"blocked"` and `"reason":"over_limit"`: it could cost up to $0.10 and $0.07 is left. The operator asks for $0.53 and the owner approves. Replace `AMENDMENT` with the `amendmentId` from the first reply:

```bash
curl -s -X POST localhost:8787/v1/jobs/JOB/amendments -H "authorization: Bearer $OPERATOR" -H 'content-type: application/json' -d '{"limitMicros":"530000"}'
```

```bash
curl -s -X POST localhost:8787/v1/jobs/JOB/approvals -H "authorization: Bearer $OWNER" -H 'content-type: application/json' -d '{"amendmentId":"AMENDMENT","decision":"approve","expectedPolicyVersion":1}'
```

Send the request again under a new key, then read the statement:

```bash
curl -s -X POST localhost:8787/v1/jobs/JOB/operations -H "authorization: Bearer $OPERATOR" -H 'content-type: application/json' -H 'idempotency-key: report-17-step-3-approved' -d '{"provider":"sandbox-model","tool":"follow-up","label":"Additional request"}'
```

```bash
curl -s "localhost:8787/v1/jobs/JOB/statement?format=csv" -H "authorization: Bearer $OPERATOR"
```

The statement has four operation rows, one limit request row and a total row: confirmed $0.53, nothing on hold, $0.02 released, $0.00 available.

When you are done, stop the server with Ctrl+C and delete the file. SQLite may leave two files next to it, with `-wal` and `-shm` added to the name. Delete those too.

These commands were run as written on a developer machine against a temporary file, and gave the answers described here. That is a local result. The admin command cannot reach a Cloudflare deployment's database, so this walkthrough is for the Node server only.

The same sequence is checked by `tests/three-cent-approval.test.ts`: dispatch counts 1, 1, 0, 1 and a confirmed total of $0.53. A live job follows the same steps with the policy `live-model-brief`, the provider `anthropic` and the tool `budget-brief`, on a server where the live provider is enabled. See [../live-provider.md](../live-provider.md) first.
