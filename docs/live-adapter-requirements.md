# Requirements for a live provider adapter

This is the checklist a provider must pass before an adapter for it is written. One adapter has been written against it and is described in [live-provider.md](live-provider.md); it has not yet made a real call. Each answer needs a link to the provider's current official documentation and the date it was checked.

## What the adapter must implement

The interface is in `src/adapters/provider.ts`.

| Method | Requirement |
|---|---|
| `quote` | Returns a hard upper bound for one request and an expiry. If the provider cannot bound the cost, return a null maximum and the request is refused. An estimate is not a bound. |
| `dispatch` | Sends the request once with the operation ID as the provider's idempotency key. Throws `ProviderTimeout` when the outcome is not known. |
| `lookup` | Reports what happened to an earlier request by that key: billed with an amount, failed with no charge, or no record. |

## Questions to answer first

1. Pricing. What are all billable components of one request, including minimums, fees and taxes? Can every one be capped before sending, for example with an output token ceiling?
2. Billing granularity. Is usage reported per request, and with what delay? Can a single request be matched to a single line on the bill?
3. Idempotency. Does the provider deduplicate on a client key, and for how long? If not, the adapter must never retry, and a lost reply stays on hold until the bill is checked by hand.
4. Usage lookup. Is there an API to fetch the outcome and cost of one request afterwards? Without it, `lookup` cannot be implemented and timeouts cannot be resolved automatically.
5. Cancellation. Can an in-flight request be canceled, and is a canceled request billed?
6. Data policy. Where is request data processed and stored, for how long, and is it used for training? Which data classes does that permit?
7. Budget authorization. Does the account have its own spending cap, and who can change it? The account cap must be at or below the approved test spend.
8. Price changes. How are price changes announced? A change that the adapter cannot detect means quotes are stale, so affected jobs go on hold.

## Before any paid call

- The owner approves a maximum test spend and a time window in writing.
- Credentials are stored in the hosting platform's secret store, read only by the server, and never written to logs, statements or the repository.
- The provider is added to the registry by name with its data destination described. Callers still cannot supply a URL.
- The first paid test covers one real model and one separate paid tool, each matched to the provider's own usage record.
- Any integration that is still simulated is labeled as simulated on every result.
