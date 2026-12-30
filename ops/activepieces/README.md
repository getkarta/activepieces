# Activepieces production

These controls run only in `getkarta/activepieces` from protected `main`. A production rollout always requires a separate environment approval.

1. For the first release, merge the pipeline before [Saranyu's PR #1](https://github.com/getkarta/activepieces/pull/1). Complete the activation steps below before merging #1. Its merge automatically requests production. For subsequent releases an authorized requester with write access opens **Actions → Request Activepieces production → Run workflow** on main. No inputs are needed.
2. Wait for the combined container to pass its API health and worker polling checks, followed by the Grype scan. A separate job publishes the scanned archive to immutable ECR and records the source, digest, task baseline and 24-hour expiry. There is no production update yet.
3. Compare the source, baseline and proposed digest in the run summary. Review migration compatibility, worker drain and recovery impact. One eligible reviewer selects **Review deployments → activepieces-production → Approve and deploy**. Approval starts the rollout without a second dispatch.
4. Check the verified revision in the summary. **Verify Activepieces production** is a read-only check. Confirm the healthy task, image digest and load balancer target. Check worker activity separately on the first safe workflow execution. Dashboard access is configured separately.

Reject or cancel before approval to withdraw. Use a fresh dispatch if the run fails or expires, main moves or the service changes. Reruns cannot release. A consumed approval cannot be reused. Do not cancel an active deployment to roll it back.

For an image rollback use **Request Activepieces rollback** with an earlier verified production revision. Confirm the current schema and in-flight work are compatible. The same reviewer rules apply to each new rollback request. The combined container gets the previous verified image with the current runtime configuration. Only one-task releases that passed the combined smoke test are eligible. No database changes are reversed. A rollout failure can trigger ECS recovery, so confirm the active revision before intervening. A failure recording a receipt after success requires operator reconciliation.

## First release

Keep `AP_PRODUCTION_ENABLED=false` while preparing infrastructure. Confirm the three environment reviewers, all nine runtime parameters, dashboard routing, idle task and both role trusts against the reviewed runner pin. Enable the GitHub switch only after separate activation approval, then run **Verify Activepieces production** before merging #1.

Have an authorized requester merge #1 directly in GitHub. The merger is the requester for the review table below. The controller checks the push actor, Saranyu's identity as author, the repository, PR number and GitHub's recorded merge commit against the current protected main commit. Other pushes stop before building or requesting cloud credentials. Forced pushes, bots and reruns cannot release.

If #1 merges before the workflow or switch is ready, nothing is queued for later. Check for an existing run before using the manual request on the reviewed main commit. Manual requests, verification and rollback remain available after activation.

## Single-task launch

The steady state is one Fargate task running one essential container named `app`. The initial release moves from zero to one. A failed first deployment returns to zero. Later releases and image rollbacks keep the desired count at one. ECS may overlap the retiring and replacement tasks during a rolling deployment. The workflow does not manage autoscaling.

Before activation, prepare a separately reviewed idle task revision with the following settings and associate it with the service at desired count zero. The release controller rejects the old split template and changes only the image of a compatible revision.

- Keep the image entrypoint. Set `AP_CONTAINER_TYPE=WORKER_AND_APP`, `AP_PORT=8080` and `AP_WORKER_CONCURRENCY=1`. The worker uses the local app port. Publish only TCP 8080. Remove the worker sidecar and its startup dependency.
- Assign the nine existing parameter references, including the worker token, to the one container. Both processes now share the container environment and resource limits. Keep the execution role and task-level CPU and memory unchanged.
- Define the ECS health command as `["CMD","curl","-fsS","--max-time","4","http://127.0.0.1:8080/api/v1/health"]`. The image entrypoint supervises both processes. Combined mode has no standalone worker health listener. The disposable smoke test also requires the worker's polling start message after connecting. API health alone does not establish that jobs are progressing.
- Confirm dashboard routing and the runtime frontend URL separately. Keep `AP_PRODUCTION_ENABLED=false` until activation is approved.

## Production reviewers

| Requester | One eligible approval |
|---|---|
| Saranyu | Amit, Prasanna or Diwas |
| Amit | Prasanna or Diwas |
| Prasanna | Amit or Diwas |
| Diwas | Amit, Prasanna or Diwas himself |

Only Diwas can approve his own request. He must still explicitly approve that run. GitHub's self-review setting applies to the whole environment, so Amit and Prasanna may see the approval button on their own requests. Using it will fail the release. The summary lists the eligible reviewers for each run. A stricter GitHub self-review rule also removes Diwas from his own list.

### Configure the existing environment

1. Open [Settings → Environments](https://github.com/getkarta/activepieces/settings/environments) and select **activepieces-production**.
2. Enable **Required reviewers** and add **amitkr1729**, **prasrahul** and **diwasjoshi** as three individual users. The controller checks the three GitHub IDs and logins returned by the environment API. Branch review rules or a team entry cannot supply those identities.
3. Clear **Prevent self-review** and leave **Allow administrators to bypass configured protection rules** checked. Select **Save protection rules**.
4. Under **Deployment branches and tags**, keep **Selected branches and tags** with just the branch `main` and no tags. Reopen the environment and verify the saved settings.

Admin bypass alone cannot authorize a release. Before taking the deployment role, the controller checks the run's review history for one approved review by an eligible user on this environment. It rechecks before rollout and records the requester, reviewer and self-approval status. The same checks apply if the environment is provisioned centrally.

## Dashboard routing

Use the existing dashboard entry point. These workflows require no separate hostname, DNS record or certificate. Before enabling releases, attach the approved dashboard route and associate the `app` container on port `8080` with `karta-activepieces-prod-tg` in the production account and region. A detached service fails verification even at zero tasks. The workflow checks the ECS association and target health. It makes no routing changes.

## Maintainers

Keep both immutable dependencies reachable. The dispatcher pins the reusable workflow, which pins the reviewed controller. Change the controller first, commit, update the reusable workflow pin to the new controller commit, commit again, then update the dispatchers and the matching AWS trust in a separate reviewed activation. Preserve those commits through a merge commit or a retained ref. Keep protected main, independent code owner review and environment protection enabled. Do not store production credentials here. Set `AP_PRODUCTION_ENABLED` to `false` to block new runs and cancel any pending reviews.

Run `python3 -m unittest discover -s ops/activepieces -v` and `actionlint .github/workflows/ap-*.yml`. The build uses disposable PostgreSQL and Redis to check the Karta migration and worker health. It requires no AWS credentials. The approval check reads the authenticated environment review history and the live main SHA. The deployment role cannot publish images or fetch runtime secret values.
