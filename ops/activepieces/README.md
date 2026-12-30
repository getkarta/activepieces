# Activepieces production

These controls run only in `getkarta/activepieces` from protected `main`. Merging a PR does not request a release.

1. Merge the reviewed same-repository PR. Saranyu, Amit, Prasanna or Diwas opens **Actions → Request Activepieces production → Run workflow** on main. No inputs are needed.
2. Wait for both container health checks and the Grype scan to pass. A separate job publishes the scanned archive to immutable ECR and records the source, digest, task baseline and 24-hour expiry. There is no production update yet.
3. Compare the source, baseline and proposed digest in the run summary. Review migration compatibility, worker drain and recovery impact. One eligible reviewer selects **Review deployments → activepieces-production → Approve and deploy**. Approval starts the rollout without a second dispatch.
4. Check the verified revision in the summary. **Verify Activepieces production** is a read-only check. Compare app and worker health, load balancer targets and the first safe workflow execution. Dashboard access is configured separately.

Reject or cancel before approval to withdraw. Use a fresh dispatch if the run fails or expires, main moves or the service changes. Reruns cannot release. A consumed approval cannot be reused. Do not cancel an active deployment to roll it back.

For an image rollback use **Request Activepieces rollback** with an earlier verified production revision. Confirm the current schema and in-flight work are compatible. The same reviewer rules apply to each new rollback request. Both containers get the previous verified image with the current runtime configuration. No database changes are reversed. A rollout failure can trigger ECS recovery, so confirm the active revision before intervening. A failure recording a receipt after success requires operator reconciliation.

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
