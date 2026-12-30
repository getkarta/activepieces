# Activepieces production

## One review on the pull request

Diwas reviews the final code under **Files changed → Review changes → Approve → Submit review**. Use a merge commit to preserve the pinned workflow revisions. An authorized maintainer then merges the reviewed PR into protected `main`. Merely merging a PR, administrator bypass, a comment, and approval of an earlier head cannot authorize a deployment.

The initial release is Saranyu's #1. Merge the workflow change first. Pushes before #1 stop during selection. After the first release, each eligible same-repository merge to main triggers the same checks. The workflow checks the push actor against the merger, requires the current main SHA to match exactly one merged PR, and records the review ID, authorizing reviewer, approved head and submission time. The final decisive review from Diwas must be an approval on the PR head at or before merge. GitHub PR authors cannot approve their own changes.

With the switch on and cloud access ready, the run builds once, checks API health and worker polling, scans, publishes the immutable digest, records the plan, rechecks approval and deploys. The reviewer authorizes source code before the image exists. Inspect the resulting digest, task health, load balancer target and verified revision in the run summary. A later merge supersedes an older run that has yet to clear its source checks.

## Setup and recovery

- Keep the main ruleset requiring one independent review, dismiss stale approvals and enforce code owner review. Request Diwas on #1 and PRs outside the fork's owned paths. Keep the production environment restricted to the single branch `main`. Leave its required reviewers, wait timers and custom gates unset. The environment still scopes the deployment identity.
- Confirm the reviewed runner pin on both role trusts, the nine runtime parameters, idle task and dashboard route before merging #1. `AP_PRODUCTION_ENABLED=true` allows new runs. The switch alone cannot grant cloud access. Use **Verify Activepieces production** before the first application merge.
- If an eligible run was missed, use **Actions → Request Activepieces production → Run workflow** on the current reviewed main merge. Manual runs enforce the same source and review checks. A disabled switch does not queue a release. Keep #1 at main HEAD until its first successful rollout. If that source needs correction, review a recovery plan before advancing main.
- If a request fails or expires, inspect the active revision and evidence before starting a fresh run. Reruns are rejected. Pause new runs by setting the switch to false. Cancel pending runs separately and avoid interrupting an active rollout.
- For manual recovery, only Diwas can dispatch **Request Activepieces rollback** with a previous verified revision. The workflow rechecks the prior receipt, immutable digest and current baseline. It cannot deploy arbitrary images. Check migration and in-flight job compatibility first. Rollback does not reverse database changes.
- To add other PR approvers, update the reviewed `APPROVERS` identities, relevant code owner entries and tests together, then refresh both pins and role trusts. Keep the policy at one eligible PR approval.

## Single-task launch

The steady state is one Fargate task running one essential container named `app`. The initial release moves from zero to one. A failed first deployment returns to zero. Later releases and image rollbacks keep the desired count at one. ECS may overlap the retiring and replacement tasks during a rolling deployment. The workflow does not manage autoscaling.

Before activation, prepare a separately reviewed idle task revision with the following settings and associate it with the service at desired count zero. The release controller rejects the old split template and changes only the image of a compatible revision.

- Keep the image entrypoint. Set `AP_CONTAINER_TYPE=WORKER_AND_APP`, `AP_PORT=8080` and `AP_WORKER_CONCURRENCY=1`. The worker uses the local app port. Publish only TCP 8080. Remove the worker sidecar and its startup dependency.
- Assign the nine existing parameter references, including the worker token, to the one container. Both processes now share the container environment and resource limits. Keep the execution role and task-level CPU and memory unchanged.
- Define the ECS health command as `["CMD","curl","-fsS","--max-time","4","http://127.0.0.1:8080/api/v1/health"]`. The image entrypoint supervises both processes. Combined mode has no standalone worker health listener. The disposable smoke test also requires the worker's polling start message after connecting. API health alone does not establish that jobs are progressing.
- Confirm dashboard routing and the runtime frontend URL separately.

## Dashboard routing

Use the existing dashboard entry point. These workflows require no separate hostname, DNS record or certificate. Before enabling releases, attach the approved dashboard route and associate the `app` container on port `8080` with `karta-activepieces-prod-tg` in the production account and region. A detached service fails verification even at zero tasks. The workflow checks the ECS association and target health. It makes no routing changes.

## Maintainers

Keep both immutable dependencies reachable. The dispatcher pins the reusable workflow, which pins the reviewed controller. Change the controller first, commit, update the reusable workflow pin to the new controller commit, commit again, then update the dispatchers and the matching AWS trust in a separate reviewed activation. Preserve those commits through a merge commit or a retained ref. Keep protected main, independent code owner review and environment protection enabled. Do not store production credentials here. Set `AP_PRODUCTION_ENABLED` to `false` to block new runs and cancel any pending reviews.

Run `python3 -m unittest discover -s ops/activepieces -v` and `actionlint .github/workflows/ap-*.yml`. The build uses disposable PostgreSQL and Redis to check the Karta migration and worker health. It requires no AWS credentials. The gate reads GitHub PR reviews and the live main SHA. The deployment role cannot publish images or fetch runtime secret values.
