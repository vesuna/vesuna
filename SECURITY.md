# Security

## Current state

This is a local sandbox. It holds no real money, no real provider credentials and no customer data. By default every provider is an in-process test double. A live provider adapter exists behind an explicit opt-in and has never been run with a real key. It has not had an independent security audit.

## Reporting a problem

Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. The report goes to the maintainers only and stays private until a fix is ready. There is no security email address.

Do not open a public issue for a security problem.

GitHub offers private reporting on public repositories only. While this repository is private, report problems directly to the repository owner.

When you report, include the commit, the steps, and what you expected. Do not include real credentials or client documents.

## What counts

- Any way to get a request dispatched after the ledger blocked it, or to spend past a job's limit through this service.
- Any way to make a live provider call without the full opt-in, from a public sandbox page, or past the provider spend cap.
- Any log line, error message, statement or response that contains a provider key.
- Any way to read or change a job from another workspace or another sandbox session.
- Any export or log line that contains a prompt, a credential, a provider's free-text failure message or a formula a spreadsheet would run.
- Any state where the proof page shows a pass for a build whose record is stale, incomplete, duplicated or failing.

## Out of scope

- Spending that never passes through this service, such as a call made with a separate provider key.
- Denial of service against a local development server.

More detail is in [docs/threat-model.md](docs/threat-model.md).
