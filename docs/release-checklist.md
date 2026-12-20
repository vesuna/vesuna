# Release checklist

Three gates. A box is ticked only from an observed result, with the commit it was observed on.

## Local candidate

- [ ] `npm ci && npm run check` passes from a clean clone with zero skipped tests
- [ ] `npm run evidence` reports 34 of 34 cases for the candidate commit
- [ ] `/proof` on the candidate commit shows the pass, and shows stale after any further commit
- [ ] The sandbox gives blocked, completed, blocked, completed at $0.50, $0.53, $0.44 and $0.60 at all five widths
- [ ] Web, command-line replay and statement export agree on every figure
- [ ] `npm run scan` finds no secret, private path or planning note in tracked files
- [ ] README, status page, limitations and changelog describe the same capabilities
- [ ] Someone who did not write the code has followed the README from a clean clone and their findings are resolved or listed

## Public sandbox

Needs the owner's approval for each item marked (owner).

- [x] Product name chosen by the owner: Vesuna. Package name, cookie names and API fields keep their technical identifiers
- [ ] Trademark, domain and account availability for the name confirmed (owner)
- [ ] License chosen (owner) and `LICENSE` added
- [ ] `SECURITY.md` has a monitored contact address (owner)
- [ ] Commit author identity decided (owner). The local history uses a placeholder identity
- [ ] Repository published (owner) and CI has passed there, including on Linux
- [ ] Hosting chosen (owner). TLS, `Secure` cookies, allowed origins and proxy-aware client addresses configured and tested
- [ ] Rate limits moved out of process memory, or the single-process limit accepted in writing
- [ ] Backup, restore and rollback rehearsed as described in `docs/rollback.md`
- [ ] Data retention for sandbox sessions stated on the site
- [ ] The hosted sandbox passes the same four-amount check signed out, from a clean browser
- [ ] Evidence for the hosted commit is published with the release

## Public promotion

- [ ] Repository scan by an external tool run on the published repository, result and date recorded as observed
- [ ] External check of the product link or post run, result recorded as observed
- [ ] Every sentence in every draft post matched to evidence in this repository
- [ ] No claim of live providers, customers, savings, privacy guarantees or uptime without a recorded result

## Paid pilot

- [ ] A live provider adapter that meets `docs/live-adapter-requirements.md`
- [ ] A team-funded live run reconciled against the provider's bill, with an approved spending cap
- [ ] Incident procedure written and rehearsed
- [ ] An independent operator has reproduced a job statement
