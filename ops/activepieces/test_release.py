"""Offline release policy, provenance and rollout tests. Never contact AWS or GitHub."""
import json
import os
import unittest
from unittest.mock import patch

import gate
import release
import runtime as ecs

SHA = "a"*40
DIGEST = "sha256:" + "1"*64
OTHER = "sha256:" + "2"*64
ACCOUNT = "123456789012"
SARANYU = 39513222
AMIT = 1536275
PRASANNA = 59091197
DIWAS = 6761167


def user(uid):
    return {"type": "User", "id": uid, "login": gate.REQUESTERS[uid]}


HEAD = "b"*40
WHEN = "2026-10-10T15:05:00Z"
APPROVAL = {"reviewer":DIWAS, "review":738, "reviewed_sha":HEAD, "submitted_at":WHEN}


class Gate(unittest.TestCase):
    def setUp(self):
        repo = {"id":gate.REPO_ID}
        self.pr = {"number":1, "merged":True, "merged_at":"2026-10-10T16:00:00Z", "merge_commit_sha":SHA,
                   "base":{"ref":"main", "repo":repo}, "head":{"repo":repo, "sha":HEAD},
                   "user":user(SARANYU), "merged_by":user(DIWAS)}
        self.review = {"user":user(DIWAS), "state":"APPROVED", "submitted_at":WHEN, "commit_id":HEAD,"id":738}
        self.event = {"ref":"refs/heads/main", "after":SHA, "repository":repo, "sender":user(DIWAS),
                      "created":False, "deleted":False, "forced":False}
        self.env = {"AP_ENABLED":"true", "GITHUB_REPOSITORY":gate.REPO,
                    "GITHUB_REPOSITORY_ID":str(gate.REPO_ID), "GITHUB_REPOSITORY_OWNER_ID":"191397874",
                    "GITHUB_REF":"refs/heads/main", "GITHUB_RUN_ATTEMPT":"1", "GITHUB_EVENT_NAME":"push",
                    "GITHUB_ACTOR_ID":str(DIWAS), "GITHUB_ACTOR":"diwasjoshi",
                    "GITHUB_TRIGGERING_ACTOR":"diwasjoshi", "GITHUB_SHA":SHA, "GITHUB_WORKFLOW_SHA":SHA,
                    "GITHUB_WORKFLOW_REF":f"{gate.REPO}/.github/workflows/ap-production.yml@refs/heads/main",
                    "GITHUB_RUN_ID":"123", "GITHUB_EVENT_PATH":"event.json"}
        self.review_path = "/pulls/1/reviews?per_page=100&page=1"
        self.env_path = "/environments/" + gate.ENVIRONMENT
        self.branch_path = self.env_path + "/deployment-branch-policies?per_page=100"
        self.commits = f"/commits/{SHA}/pulls?per_page=100"
        self.api = {"/pulls/1":self.pr, "/branches/main":{"protected":True,"commit":{"sha":SHA}},
                    "":{"default_branch":"main"}, self.commits:[self.pr], self.review_path:[self.review],
                    self.env_path:{"id":3, "name":gate.ENVIRONMENT, "protection_rules":[{"type":"branch_policy"}],
                                   "deployment_branch_policy":{"protected_branches":False,"custom_branch_policies":True}},
                    self.branch_path:{"total_count":1, "branch_policies":[{"name":"main","type":"branch"}]}}
        for path in gate.REQUIRED:
            self.api[f"/contents/{path}?ref={SHA}"] = {"type":"file"}

    def check(self, **kwargs):
        with patch.dict(os.environ, self.env), patch("gate.Path.read_text", return_value=json.dumps(self.event)), \
                patch("gate.github", side_effect=self.api.__getitem__), patch("gate.time.sleep"):
            return gate.preflight(**kwargs)

    def dispatch(self, mode):
        self.env["GITHUB_EVENT_NAME"] = "workflow_dispatch"
        self.env["GITHUB_WORKFLOW_REF"] = f"{gate.REPO}/.github/workflows/ap-{mode}.yml@refs/heads/main"

    def test_merge_with_one_review_no_environment_approval(self):
        ctx = self.check(select=True)
        self.assertEqual((ctx["pr"], ctx["approval"],ctx["actor"]), (1, APPROVAL, DIWAS))
        self.assertEqual(ctx, self.check(promote=True))
        self.assertNotIn("/actions/runs/123/approvals", self.api)

    def test_saranyu_can_merge_after_diwas_approval(self):
        self.pr["merged_by"] = self.event["sender"] = user(SARANYU)
        self.env.update(GITHUB_ACTOR_ID=str(SARANYU), GITHUB_ACTOR="saranyuavh", GITHUB_TRIGGERING_ACTOR="saranyuavh")
        self.assertEqual(self.check()["approval"], APPROVAL)

    def test_later_merge_requires_its_own_approval_and_integration_ancestry(self):
        next_pr = dict(self.pr, number=8, user=user(AMIT), merged_at="2026-10-12T16:00:00Z")
        initial = "c"*40
        self.api["/pulls/1"] = dict(self.pr, merge_commit_sha=initial)
        self.api["/pulls/8"] = next_pr
        self.api[self.commits] = [next_pr]
        path = f"/compare/{initial}...{SHA}?per_page=1"
        self.api[path] = {"status":"ahead"}
        self.api["/pulls/8/reviews?per_page=100&page=1"] = []
        self.assertRaises(RuntimeError, self.check, select=True)
        self.api["/pulls/8/reviews?per_page=100&page=1"] = [dict(self.review,id=99)]
        self.assertEqual(self.check(select=True)["approval"]["review"], 99)
        self.api[path] = {"status":"diverged"}
        self.assertRaises(RuntimeError, self.check, promote=True)

    def test_merge_without_review_never_authorizes(self):
        self.api[self.review_path] = []
        for options in ({"select":True}, {}, {"promote":True}):
            self.assertRaises(RuntimeError, self.check, **options)
        self.dispatch("production")
        self.assertRaises(RuntimeError, self.check)

    def test_wrong_reviewer_or_time_or_commit(self):
        for changes in ({"user":user(AMIT)}, {"user":user(PRASANNA)}, {"user":user(SARANYU)},
                        {"user":dict(user(DIWAS), login="impostor")}, {"user":dict(user(DIWAS), type="Bot")},
                        {"commit_id":SHA}, {"state":"DISMISSED"}, {"submitted_at":None},
                        {"submitted_at":"2026-10-10T16:01:00Z"}):
            self.api[self.review_path] = [dict(self.review, **changes)]
            self.assertRaises(RuntimeError, self.check)

    def test_reviewer_cannot_approve_own_change(self):
        with patch("gate.github", return_value=[self.review]):
            self.assertRaises(RuntimeError, gate.approval, dict(self.pr, user=user(DIWAS)))

    def test_latest_decision_across_pages(self):
        self.api[self.review_path] = [self.review] + [dict(self.review,state="COMMENTED")]*99
        second = self.review_path[:-1] + "2"
        self.api[second] = [dict(self.review, state="COMMENTED")]
        self.assertEqual(self.check()["approval"], APPROVAL)
        for state in ("CHANGES_REQUESTED", "DISMISSED"):
            self.api[second] = [dict(self.review,state=state)]
            self.assertRaises(RuntimeError, self.check, promote=True)

    def test_review_is_rechecked(self):
        self.check(select=True)
        self.review["state"] = "DISMISSED"
        self.assertRaises(RuntimeError, self.check, promote=True)

    def test_before_first_merge_only_selection_skips(self):
        self.pr.update(merged=False, merged_at=None)
        self.assertIsNone(self.check(select=True))
        self.assertRaises(RuntimeError, self.check, promote=True)
        self.dispatch("production")
        self.assertRaises(RuntimeError, self.check, select=True)

    def test_wrong_integration_source_or_merger(self):
        for change in ({"number":2},{"user":user(AMIT)},{"merged_by":user(AMIT)},
                       {"head":{"repo":{"id":99}}},{"base":{"ref":"other","repo":{"id":gate.REPO_ID}}}):
            self.api["/pulls/1"] = dict(self.pr, **change)
            self.assertRaises(RuntimeError, self.check, select=True)

    def test_push_identity_and_branch(self):
        for change in ({"ref":"refs/heads/test"}, {"after":"b"*40}, {"repository":{"id":99}},
                       {"forced":True}, {"deleted":True}, {"created":True}, {"sender":user(AMIT)}):
            with patch.dict(self.event, change):
                self.assertRaises(RuntimeError, self.check, select=True)
        for change in ({"GITHUB_RUN_ATTEMPT":"2"}, {"AP_ENABLED":"false"}, {"GITHUB_WORKFLOW_SHA":"b"*40},
                       {"GITHUB_EVENT_NAME":"pull_request"}, {"GITHUB_REPOSITORY_ID":"2"},
                       {"GITHUB_TRIGGERING_ACTOR":"other"}, {"GITHUB_WORKFLOW_REF":"other"},
                       {"GITHUB_WORKFLOW_REF":self.env["GITHUB_WORKFLOW_REF"].replace("production","verify")}):
            with patch.dict(self.env, change):
                self.assertRaises(RuntimeError, self.check, select=True)

    def test_no_direct_push_or_ambiguous_merge_or_moved_main(self):
        for path, value in (("/branches/main", {"protected":True,"commit":{"sha":"b"*40}}),
                            ("/branches/main", {"protected":False,"commit":{"sha":SHA}}),
                            (self.commits, []), (self.commits, [dict(self.pr,merge_commit_sha=HEAD)]),
                            (self.commits, [self.pr,dict(self.pr,number=2)]),
                            (f"/contents/{gate.REQUIRED[0]}?ref={SHA}", {"type":"dir"})):
            with patch.dict(self.api, {path:value}):
                self.assertRaises(RuntimeError, self.check, select=True)

    def test_main_only_environment_without_second_gate(self):
        for path,value in ((self.env_path,dict(self.api[self.env_path],protection_rules=[{"type":"required_reviewers"}])),
                           (self.env_path,dict(self.api[self.env_path],deployment_branch_policy=None)),
                           (self.branch_path,dict(self.api[self.branch_path],total_count=2)),
                           (self.branch_path,dict(self.api[self.branch_path],branch_policies=[{"type":"tag","name":"main"}]))):
            with patch.dict(self.api, {path:value}):
                self.assertRaises(RuntimeError, self.check, promote=True)

    def test_dispatch_uses_same_review_no_inputs(self):
        self.dispatch("production")
        self.assertEqual(self.check()["approval"], APPROVAL)
        self.event["inputs"] = {"sha":SHA}
        self.assertRaises(RuntimeError, self.check)

    def test_verify_does_not_deploy(self):
        self.dispatch("verify")
        self.assertEqual(self.check()["action"], "verify")
        self.assertRaises(RuntimeError, self.check, promote=True)

    def test_rollback_diwas_only(self):
        self.dispatch("rollback")
        for value in ("1;ls", "0", "-3", "004"):
            self.event["inputs"] = {"revision":value}
            self.assertRaises(RuntimeError, self.check)
        self.event["inputs"] = {"revision":"19"}
        self.assertEqual(self.check(promote=True)["revision"], 19)
        self.event["sender"] = user(AMIT)
        self.env.update(GITHUB_ACTOR_ID=str(AMIT), GITHUB_ACTOR="amitkr1729", GITHUB_TRIGGERING_ACTOR="amitkr1729")
        self.assertRaises(RuntimeError, self.check)


class Evidence(unittest.TestCase):
    def setUp(self):
        self.ctx = {"sha":SHA,"pr":1,"run":123,"action":"deploy","actor":SARANYU}
        self.base = {"revision":4,"count":1,"digest":OTHER,"target":"tg"}
        self.candidate = {"digest":DIGEST,"tag":"main-"+SHA+"-123","high":0,"critical":0,
                          "sha":SHA,"pr":1,"smoke":"WORKER_AND_APP"}
        self.plan = {"base":self.base,"context":self.ctx,"candidate":self.candidate,"created":100}
        self.fp = release.fingerprint(self.plan)

    @patch.dict(os.environ, AP_ACCOUNT=ACCOUNT)
    @patch("release.gate.preflight")
    @patch("release.aws",return_value={"Account":ACCOUNT})
    @patch("release.snapshot",return_value={"count":0})
    @patch("release.record")
    def test_first_rollout_rejects_a_later_pr(self, record, snapshot, aws, check):
        check.return_value = dict(self.ctx, pr=8, approval=APPROVAL)
        self.assertRaisesRegex(RuntimeError, "first rollout", release.plan_release)
        record.assert_not_called()

    @patch.dict(os.environ, AP_ACCOUNT=ACCOUNT)
    @patch("release.gate.preflight")
    @patch("release.aws",return_value={"Account":ACCOUNT})
    @patch("release.snapshot")
    @patch("release.read")
    @patch("release.image",return_value=DIGEST)
    @patch("release.time.time",return_value=101)
    @patch("release.rollout")
    def test_review_change_during_promotion_prevents_rollout(self, rollout, clock, image, read, snapshot, aws, check):
        ctx = dict(self.ctx, approval=APPROVAL)
        check.side_effect = [ctx, dict(ctx, approval=dict(APPROVAL, review=101))]
        snapshot.return_value = self.base
        read.return_value = dict(self.plan, context=ctx)
        with patch.dict(os.environ, PLAN=release.fingerprint(read.return_value)):
            self.assertRaisesRegex(RuntimeError, "authorization changed", release.promote)
        rollout.assert_not_called()

    @patch("release.image",return_value=DIGEST)
    def test_expiry_and_drift(self,_):
        release.validate(self.plan,self.ctx,self.fp,self.base,101)
        for field,value in (("ctx",{}),("live",{}),("now",86500),("now",99),("digest","edited")):
            args=dict(plan=self.plan,ctx=self.ctx,digest=self.fp,live=self.base,now=101)
            args[field]=value
            self.assertRaises(RuntimeError,release.validate,**args)

    @patch("release.image",return_value=OTHER)
    def test_changed_ecr(self,_):
        self.assertRaises(RuntimeError,release.validate,self.plan,self.ctx,self.fp,self.base,101)

    @patch("release.image",return_value=DIGEST)
    def test_scan_rejected(self,_):
        self.candidate["critical"]=1
        self.assertRaises(RuntimeError,release.validate,self.plan,self.ctx,release.fingerprint(self.plan),self.base,101)

    @patch("release.read")
    def test_verified_rollback(self,read):
        ctx=dict(self.ctx,action="rollback",revision=3)
        read.return_value={"live":dict(self.base,revision=3,digest=DIGEST),"candidate":self.candidate}
        self.assertEqual(release.candidate(ctx,self.base),self.candidate)
        for invalid in (1,4,5):
            self.assertRaises(RuntimeError,release.candidate,dict(ctx,revision=invalid),self.base)
        for invalid in (0, 2):
            read.return_value["live"]["count"] = invalid
            self.assertRaises(RuntimeError,release.candidate,ctx,self.base)
        read.return_value["live"]["count"] = 1
        read.return_value["candidate"] = dict(self.candidate, smoke="app+worker")
        self.assertRaises(RuntimeError, release.candidate, ctx, self.base)

    @patch("release.image", return_value=DIGEST)
    def test_candidate_records_combined_smoke_only(self, image):
        with patch.dict(os.environ, ARCHIVE="b"*64, SCANNED="b"*64):
            candidate = release.candidate(self.ctx, self.base)
        self.assertEqual(candidate["smoke"], "WORKER_AND_APP")
        old = dict(self.plan, candidate=dict(candidate, smoke="app+worker"))
        self.assertRaises(RuntimeError, release.validate, old, self.ctx, release.fingerprint(old), self.base, 101)

    @patch.dict(os.environ, AP_ACCOUNT=ACCOUNT)
    @patch("release.gate.preflight", return_value={"action":"verify"})
    @patch("release.aws", return_value={"Account":ACCOUNT})
    @patch("release.snapshot")
    @patch("release.read")
    @patch("release.summary")
    def test_verify_requires_one_combined_receipt_when_live(self, summary, read, snapshot, aws, gatecheck):
        snapshot.return_value = {"count":0}
        release.plan_release()
        read.assert_not_called()
        snapshot.return_value = self.base
        read.return_value = {"live":self.base, "candidate":dict(self.candidate, digest=OTHER)}
        release.plan_release()
        read.assert_called_once_with("verified/4")
        self.assertIn("one healthy target", summary.call_args.args[0])
        read.return_value["live"] = dict(self.base, count=2)
        self.assertRaises(RuntimeError, release.plan_release)
        read.return_value["live"] = self.base
        read.return_value["candidate"]["smoke"] = "app+worker"
        self.assertRaises(RuntimeError, release.plan_release)

    @patch.dict(os.environ,{"AP_ACCOUNT":ACCOUNT})
    @patch("release.aws",return_value={"VersionId":"v1"})
    def test_create_only(self,aws):
        release.record("decisions/123",{})
        self.assertIn("--if-none-match",aws.call_args.args)
        self.assertIn("*",aws.call_args.args)

    @patch("release.gate.preflight")
    @patch("release.aws",return_value={"Account":ACCOUNT})
    @patch("release.read")
    @patch("release.image",return_value=DIGEST)
    @patch("release.snapshot")
    @patch("release.record")
    @patch("release.rollout")
    @patch("release.summary")
    def test_single_use_and_approval_evidence(self,summary,rollout,record,snapshot,image,read,aws,gatecheck):
        snapshot.return_value = self.base
        rollout.return_value = {"revision":5, "digest":DIGEST}
        for actor, approver in ((SARANYU, DIWAS), (DIWAS, DIWAS)):
            with self.subTest(actor=actor, reviewer=approver):
                ctx = dict(self.ctx, actor=actor, approval=APPROVAL)
                plan = dict(self.plan, context=ctx)
                gatecheck.return_value = ctx
                read.return_value = plan
                rollout.reset_mock()
                record.reset_mock()
                record.side_effect = [None, None, RuntimeError("already consumed")]
                with patch.dict(os.environ, AP_ACCOUNT=ACCOUNT, PLAN=release.fingerprint(plan)), \
                     patch("release.time.time", return_value=101):
                    release.promote()
                    self.assertRaisesRegex(RuntimeError, "already consumed", release.promote)
                rollout.assert_called_once_with(self.base, DIGEST)
                decision_key, decision = record.call_args_list[0].args
                verified_key, verified = record.call_args_list[1].args
                self.assertEqual((decision_key, verified_key), ("decisions/123", "verified/5"))
                self.assertEqual((decision["actor"], decision["approval"]["reviewer"]), (actor, approver))
                self.assertEqual(decision["approval"], APPROVAL)
                self.assertEqual(verified["decision"], decision)


@patch.dict(os.environ,AP_ACCOUNT=ACCOUNT)
class Rollout(unittest.TestCase):
    def task(self):
        keys = ["AP_POSTGRES_URL","AP_POSTGRES_SSL_CA","AP_REDIS_URL","AP_JWT_SECRET","AP_ENCRYPTION_KEY",
                "AP_KARTA_PROJECT_BINDINGS","AP_KARTA_SERVER_URL","AP_KARTA_VOICE_URL","AP_WORKER_TOKEN"]
        env = dict(AP_CONTAINER_TYPE="WORKER_AND_APP", AP_PORT="8080", AP_WORKER_CONCURRENCY="1",
                   AP_NETWORK_MODE="STRICT", AP_EXECUTION_MODE="SANDBOX_CODE_ONLY", AP_ENVIRONMENT="prod",
                   AP_DB_TYPE="POSTGRES", AP_POSTGRES_USE_SSL="true", AP_REDIS_TYPE="STANDALONE")
        container = dict(name="app", essential=True, image=ecs.registry()+"@"+OTHER,
            portMappings=[{"containerPort":8080, "protocol":"tcp"}],
            healthCheck={"command":["CMD","curl","-fsS","--max-time","4","http://127.0.0.1:8080/api/v1/health"]},
            environment=[dict(name=k,value=v) for k,v in env.items()],
            secrets=[{"name":k,"valueFrom":f"arn:aws:ssm:{ecs.REGION}:{ACCOUNT}:parameter/karta-activepieces/IndiaProd/{k}"} for k in keys])
        return dict(family=ecs.FAMILY, containerDefinitions=[container])

    def test_combined_container_contract(self):
        task = self.task()
        app = task["containerDefinitions"][0]
        self.assertEqual(ecs.COUNT, 1)
        self.assertEqual(len(app["secrets"]), 9)
        self.assertEqual(ecs.inspect(task), OTHER)
        for value in ([], [app, dict(app, name="worker")], [app, app]):
            self.assertRaises(RuntimeError, ecs.inspect, dict(task, containerDefinitions=value))
        for k, value in (("AP_CONTAINER_TYPE", "APP"), ("AP_CONTAINER_TYPE", "WORKER"),
                         ("AP_PORT", "8081"), ("AP_WORKER_CONCURRENCY", "2"), ("AP_POSTGRES_USE_SSL", "false")):
            invalid = self.task()
            entry = next(e for e in invalid["containerDefinitions"][0]["environment"] if e["name"] == k)
            entry["value"] = value
            self.assertRaises(RuntimeError, ecs.inspect, invalid)
        for override in (dict(command=["node"]), dict(entryPoint=["sh"]), dict(dependsOn=[{}]),
                         dict(healthCheck={"command":["CMD","true"]}), dict(portMappings=[]),
                         dict(secrets=app["secrets"][:-1]), dict(secrets=app["secrets"] + [app["secrets"][-1]]),
                         dict(secrets=app["secrets"][:-1]+[dict(app["secrets"][-1],valueFrom="elsewhere")]),
                         dict(environment=app["environment"]+[dict(name="AP_WORKER_TOKEN",value="invalid")])):
            self.assertRaises(RuntimeError, ecs.inspect, dict(task, containerDefinitions=[dict(app, **override)]))

    @patch("runtime.aws")
    def test_update_allows_only_zero_or_one_task(self, aws):
        aws.return_value = {"service":{"deployments":[{"status":"PRIMARY", "taskDefinition":"new", "id":"d"}]}}
        for count in (0,1):
            self.assertEqual(ecs.update("new", count), "d")
            self.assertEqual(aws.call_args.args[-2:], ("--desired-count", str(count)))
        aws.reset_mock()
        self.assertRaises(RuntimeError, ecs.update, "new", 2)
        aws.assert_not_called()

    @patch("runtime.aws")
    @patch("runtime.definition")
    @patch("runtime.state")
    def test_combined_live_task_and_target(self, state, definition, aws):
        definition.return_value = dict(self.task(), taskDefinitionArn="live", revision=2)
        tg = f"arn:aws:elasticloadbalancing:ap-south-1:{ACCOUNT}:targetgroup/karta-activepieces-prod-tg/abc"
        deployment = dict(id="d", status="PRIMARY", rolloutState="COMPLETED", taskDefinition="live")
        service = dict(desiredCount=1, runningCount=1, pendingCount=0, deployments=[deployment],
                       taskDefinition="live", networkConfiguration={},
                       loadBalancers=[dict(containerName="app", containerPort=8080, targetGroupArn=tg)])
        state.return_value = service
        app = dict(name="app", imageDigest=OTHER, healthStatus="HEALTHY", lastStatus="RUNNING",
                   networkInterfaces=[{"privateIpv4Address":"10.0.0.5"}])
        task = dict(taskDefinitionArn="live", lastStatus="RUNNING", healthStatus="HEALTHY", containers=[app])
        target = dict(Target={"Id":"10.0.0.5","Port":8080}, TargetHealth={"State":"healthy"})
        responses = {"list-tasks":{"taskArns":["a"]}, "describe-tasks":{"tasks":[task]},
                     "describe-target-health":{"TargetHealthDescriptions":[target]}}
        aws.side_effect = lambda service, action, *args: responses[action]
        self.assertEqual(ecs.snapshot()["count"], 1)
        for containers in ([], [app,dict(app,name="worker")], [dict(app,name="worker")],
                           [dict(app,imageDigest=DIGEST)], [dict(app,healthStatus="UNHEALTHY")]):
            task["containers"] = containers
            self.assertRaises(RuntimeError, ecs.snapshot)
        task["containers"] = [app]
        target["Target"]["Id"] = "10.0.0.6"
        self.assertRaises(RuntimeError, ecs.snapshot)
        target["Target"]["Id"] = "10.0.0.5"
        target["TargetHealth"]["State"] = "unhealthy"
        self.assertRaises(RuntimeError, ecs.snapshot)
        target["TargetHealth"]["State"] = "healthy"
        state.return_value = dict(service, desiredCount=2, runningCount=2)
        self.assertRaisesRegex(RuntimeError, "Service not stable", ecs.snapshot)

    @patch("runtime.aws")
    def test_service_circuit_breaker_fields(self, aws):
        breaker = {"enable": True, "rollback": True}
        network = {"assignPublicIp": "DISABLED"}
        service = {
            "serviceArn": f"arn:aws:ecs:{ecs.REGION}:{ACCOUNT}:service/{ecs.CLUSTER}/{ecs.SERVICE}",
            "networkConfiguration": {"awsvpcConfiguration": network},
            "deploymentConfiguration": {"deploymentCircuitBreaker": breaker},
        }
        aws.return_value = {"services": [service], "failures": []}
        self.assertIs(ecs.state(), service)
        breaker.update(resetOnHealthyTask=True,
                       thresholdConfiguration={"type": "BOUNDED_PERCENT", "value": 50})
        self.assertIs(ecs.state(), service)
        for key in ("enable", "rollback"):
            for invalid in (False, "true", 1, None):
                with self.subTest(key=key, value=invalid):
                    breaker[key] = invalid
                    self.assertRaises(RuntimeError, ecs.state)
            del breaker[key]
            self.assertRaises(RuntimeError, ecs.state)
            breaker[key] = True
        network["assignPublicIp"] = "ENABLED"
        self.assertRaises(RuntimeError, ecs.state)

    @patch("runtime.definition")
    @patch("runtime.state")
    def test_snapshot_requires_production_target_group(self, state, definition):
        task = self.task()
        for container in task["containerDefinitions"]:
            container["image"] = ecs.registry() + "@" + ecs.EMPTY
        definition.return_value = dict(task, taskDefinitionArn="template", revision=1)
        deployment = dict(id="d", status="PRIMARY", rolloutState="COMPLETED", taskDefinition="template")
        service = dict(desiredCount=0, runningCount=0, pendingCount=0, deployments=[deployment],
                       taskDefinition="template", networkConfiguration={})
        prefix = f"arn:aws:elasticloadbalancing:ap-south-1:{ACCOUNT}:targetgroup/"
        target = prefix + "karta-activepieces-prod-tg/1234567890abcdef"
        binding = dict(containerName="app", containerPort=8080, targetGroupArn=target)
        state.return_value = dict(service, loadBalancers=[binding])
        self.assertEqual(ecs.snapshot()["target"], target)

        for bindings in ([], [binding, binding], [dict(binding, containerPort=8081)],
                         [dict(binding, containerName="worker")],
                         [dict(binding, targetGroupArn=target.replace("-tg/", "-tg-alt/"))],
                         [dict(binding, targetGroupArn=target.replace(ACCOUNT, "000000000000"))],
                         [dict(binding, targetGroupArn=target.replace("ap-south-1", "us-east-1"))]):
            with self.subTest(bindings=bindings):
                state.return_value = dict(service, loadBalancers=bindings)
                with self.assertRaisesRegex(RuntimeError, "Wrong load balancer"):
                    ecs.snapshot()

    @patch("runtime.time.sleep")
    @patch("runtime.definition")
    @patch("runtime.aws")
    @patch("runtime.snapshot")
    @patch("runtime.update")
    @patch("runtime.wait")
    @patch("runtime.state")
    def test_first_release_recovery_scales_back_to_zero(self,state,wait,update,snapshot,aws,definition,sleep):
        definition.return_value=self.task()
        for container in definition.return_value["containerDefinitions"]:
            container["image"]=ecs.registry()+"@"+ecs.EMPTY
        aws.return_value={"taskDefinition":dict(ecs.render(self.task(),DIGEST),taskDefinitionArn="new")}
        snapshot.return_value=base=dict(arn="template",count=0,digest=ecs.EMPTY)
        update.return_value="first"
        wait.side_effect=RuntimeError("failed")
        state.side_effect=[dict(taskDefinition="template",desiredCount=1),
                           dict(taskDefinition="template",desiredCount=0,runningCount=0,pendingCount=0)]
        self.assertRaises(RuntimeError,ecs.rollout,base,DIGEST)
        self.assertEqual(update.call_args_list[0].args, ("new",1))
        self.assertEqual(update.call_args.args,("template",0))

    def test_only_images_change(self):
        old=self.task()
        new=ecs.render(old,DIGEST)
        self.assertEqual(ecs.inspect(new),DIGEST)
        self.assertEqual(ecs.inspect(old),OTHER)
        self.assertEqual(ecs.render(new,OTHER),old)

    def test_no_template_or_tag(self):
        for image in ("latest",ecs.EMPTY,"sha256:bad"):
            self.assertRaises(RuntimeError,ecs.render,self.task(),image)

    def test_no_extra_container_or_secrets(self):
        for key,value in (("privileged",True),("secrets",[]),("name","unexpected"),("image","evil")):
            task=self.task()
            task["containerDefinitions"][0][key]=value
            self.assertRaises(RuntimeError,ecs.render,task,DIGEST)

    @patch("runtime.time.sleep")
    @patch("runtime.state")
    @patch("runtime.snapshot")
    def test_exact_deployment(self,snapshot,state,sleep):
        def status(value):
            return dict(taskDefinition="new",pendingCount=0,
                  deployments=[dict(id="d",status="PRIMARY",rolloutState=value)])
        state.side_effect=[status("IN_PROGRESS"),status("COMPLETED")]
        snapshot.return_value=dict(arn="new",deployment="d",count=1,digest=DIGEST)
        self.assertEqual(ecs.wait("new","d",DIGEST),snapshot.return_value)
        self.assertEqual(state.call_count,2)
        state.side_effect=[status("FAILED")]
        self.assertRaises(RuntimeError,ecs.wait,"new","d",DIGEST)

    @patch("runtime.definition")
    @patch("runtime.aws")
    @patch("runtime.snapshot")
    @patch("runtime.update")
    @patch("runtime.wait")
    @patch("runtime.state")
    def test_recovery_does_not_overwrite_another_deployment(self,state,wait,update,snapshot,aws,definition):
        definition.return_value=self.task()
        aws.return_value={"taskDefinition":dict(ecs.render(self.task(),DIGEST),taskDefinitionArn="new")}
        snapshot.return_value=base=dict(arn="old",count=1,digest=OTHER)
        update.return_value="d"
        wait.side_effect=[RuntimeError(),None,RuntimeError()]
        state.return_value=dict(taskDefinition="new",deployments=[dict(id="d",status="PRIMARY")])
        self.assertRaises(RuntimeError,ecs.rollout,base,DIGEST)
        self.assertEqual(update.call_args.args,("old",1))
        state.return_value=dict(taskDefinition="another")
        update.reset_mock()
        self.assertRaises(RuntimeError,ecs.rollout,base,DIGEST)
        update.assert_called_once_with("new",1)


if __name__ == "__main__":
    unittest.main()
