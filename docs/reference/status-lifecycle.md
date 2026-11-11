# Status Lifecycle

Every deployment in DAG progresses through a series of statuses. These statuses are reported in real time via the SSE events stream.

## Statuses

| Status       | Description                                                                  |
| ------------ | ---------------------------------------------------------------------------- |
| `pending`    | Deployment created and queued for processing                                 |
| `validating` | Job token has been verified; deployment is starting                          |
| `pushing`    | Cloning/updating the IAC repo, extracting the chart, committing, and pushing |
| `pushed`     | Chart successfully committed to the IAC repository                           |
| `monitoring` | Polling every configured Kubernetes target for deployment status             |
| `deployed`   | Deployment completed successfully (terminal)                                 |
| `failed`     | Deployment failed at any stage (terminal)                                    |

## Flow

```text
pending → validating → pushing → pushed → monitoring → deployed
                 │           │                  │
                 └───────────┴──────────────────┴──→ failed
```

A deployment can transition to `failed` from any non-terminal status.

## Re-running a Deployment

Deploying a chart that is identical to what is already in the IaC repository is not an error. DAG skips the commit, reports `pushed` with the current IaC commit, and then verifies each target has converged on the deploy version instead of waiting for a new revision:

- **Flux:** waits for the HelmRelease's `lastAttemptedRevision` to reach the deploy version, then for `Ready=True`.
- **Plain Helm:** waits for the latest release to be `deployed` with that chart version.

Plain Helm versions must match exactly. Flux versions are compared as semver, so a leading `v` and missing minor/patch parts are tolerated. Flux may replace build metadata with its own (`+<digest>` or `+<generation>`), so that is accepted too. Any other differing build metadata, such as `1.0.0+<old-sha>`, does not match. This makes re-running a deploy idempotent: it succeeds once the cluster reflects the chart, and still fails if the release failed or never reaches that version within the target's budget. If the chart has no `version` line for DAG to stamp, the re-run only checks readiness.

Use a unique `--deploy-version` for each distinct chart. By default, Flux caches charts by name and version, so a reused version with different content may never be applied, yet a re-run would still find the HelmRelease at that version.

## Multi-cluster Deployments

An environment can contain multiple cluster targets. DAG monitors them in parallel and records an independent `pending`, `monitoring`, `deployed`, or `failed` outcome for each target. The parent deployment remains `monitoring` until every target is terminal; it is `deployed` only when all targets succeeded, otherwise it is `failed` with the failed-target summary.

Each target uses its own snapshotted `monitorTimeoutSecs` budget. One target timing out does not shorten another target's monitor. The CLI waits for the parent terminal result without an overall deadline; 15-second SSE heartbeats keep the connection alive during quiet rollout periods. A 30-second silence produces a connection error with an unknown outcome, leaving server-side monitoring running.

## Terminal States

The two terminal states are `deployed` and `failed`. Once a deployment reaches a terminal state:

- The SSE connection is closed
- The `dag-deploy` CLI exits (code 0 for `deployed`, code 1 for `failed`)
- No further status changes occur

## Status Messages

Each status event includes a human-readable `message` field. On failure, the message describes what went wrong:

| Failure Point      | Example Message                                                        |
| ------------------ | ---------------------------------------------------------------------- |
| Token verification | `Job token verification failed`                                        |
| IAC push           | `Failed to push chart to IAC repo`                                     |
| K8s monitoring     | `HelmRelease reconciliation failed: chart values validation error`     |
| Timeout            | `Timeout waiting for HelmRelease my-app on cluster 1 (...) after 300s` |
