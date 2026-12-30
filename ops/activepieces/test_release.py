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


def review(who=AMIT):
    return {"user":{"type":"User","login":gate.REQUESTERS[who],"id":who},
            "state":"approved","environments":[{"id":3,"name":gate.ENVIRONMENT}]}


def proposed(*, prevent_self_review=False, can_admins_bypass=True):
    return {"name":gate.ENVIRONMENT, "id":3, "can_admins_bypass":can_admins_bypass,
        "deployment_branch_policy":{"protected_branches":False,"custom_branch_policies":True},
        "protection_rules":[{"type":"required_reviewers","prevent_self_review":prevent_self_review,
              "reviewers":[{"type":"User","reviewer":review(i)["user"]} for i in gate.REVIEWERS]}]}


class Gate(unittest.TestCase):
    def setUp(self):
        self.ctx = dict(gate.environment(proposed()), actor=SARANYU)
        self.event = {"sender":review(SARANYU)["user"]}
        self.env = {"AP_ENABLED":"true","GITHUB_REPOSITORY":gate.REPO,"GITHUB_REPOSITORY_ID":"1492458023",
            "GITHUB_REPOSITORY_OWNER_ID":"191397874","GITHUB_REF":"refs/heads/main",
            "GITHUB_RUN_ATTEMPT":"1","GITHUB_EVENT_NAME":"workflow_dispatch",
            "GITHUB_ACTOR_ID":str(SARANYU),"GITHUB_ACTOR":"saranyuavh",
            "GITHUB_TRIGGERING_ACTOR":"saranyuavh","GITHUB_SHA":SHA,"GITHUB_WORKFLOW_SHA":SHA,
            "GITHUB_WORKFLOW_REF":f"{gate.REPO}/.github/workflows/ap-production.yml@refs/heads/main",
            "GITHUB_RUN_ID":"123"}

    def test_eligible_reviewers_match_approval_decisions(self):
        expected = {SARANYU: {AMIT, PRASANNA, DIWAS}, AMIT: {PRASANNA, DIWAS},
                    PRASANNA: {AMIT, DIWAS}, DIWAS: {AMIT, PRASANNA, DIWAS}}
        for actor, allowed in expected.items():
            ctx = dict(self.ctx, actor=actor)
            self.assertEqual(set(gate.eligible_reviewers(ctx)), allowed)
            for uid in expected:
                with self.subTest(actor=actor, reviewer=uid):
                    if uid in allowed:
                        self.assertEqual(gate.reviewer([review(uid)], ctx), uid)
                    else:
                        self.assertRaises(RuntimeError, gate.reviewer, [review(uid)], ctx)

    def test_stricter_environment_blocks_even_diwas_self_review(self):
        ctx = dict(gate.environment(proposed(prevent_self_review=True)), actor=DIWAS)
        self.assertRaises(RuntimeError, gate.reviewer, [review(DIWAS)], ctx)
        self.assertEqual(gate.reviewer([review(AMIT)], ctx), AMIT)

    def test_bypass_setting_never_grants_approval(self):
        for enabled in (True, False):
            ctx = dict(gate.environment(proposed(can_admins_bypass=enabled)), actor=DIWAS)
            self.assertEqual(gate.reviewer([review(DIWAS)], ctx), DIWAS)
            for history in ([], [dict(review(DIWAS), state="bypassed")], [review(), review()]):
                self.assertRaises(RuntimeError, gate.reviewer, history, ctx)

    def test_self_approval_requires_exact_diwas_identity(self):
        ctx = dict(self.ctx, actor=DIWAS)
        self.assertEqual(gate.eligible_reviewers(ctx)[DIWAS], "diwasjoshi")
        for overrides in ({"login":"another-admin"}, {"id":AMIT}, {"id":1234}, {"type":"Bot"}):
            item = review(DIWAS)
            item["user"].update(overrides)
            self.assertRaises(RuntimeError, gate.reviewer, [item], ctx)

    def test_binding(self):
        for item in (dict(review(),state="rejected"),dict(review(),environments=[]),
                     dict(review(),user=dict(review()["user"],login="impostor"))):
            self.assertRaises(RuntimeError,gate.reviewer,[item],self.ctx)
        self.assertRaises(RuntimeError,gate.reviewer,[review()],dict(self.ctx,environment=5))

    def test_environment(self):
        self.assertEqual(gate.environment(proposed()), {"environment":3, "prevent_self_review":False})
        for k,v in (("name","staging"),("protection_rules",[]),("deployment_branch_policy",None)):
            self.assertRaises(RuntimeError,gate.environment,{**proposed(),k:v})
        for k,v in (("reviewers",[]),("prevent_self_review",None),("prevent_self_review","false")):
            cfg=proposed()
            cfg["protection_rules"][0][k]=v
            self.assertRaises(RuntimeError,gate.environment,cfg)

    def test_named_users_cannot_be_replaced_by_team_or_duplicate(self):
        for replacement in ({"type":"Team","reviewer":review(AMIT)["user"]},
                            {"type":"User","reviewer":review(DIWAS)["user"]},
                            {"type":"User","reviewer":review(SARANYU)["user"]}):
            cfg = proposed()
            cfg["protection_rules"][0]["reviewers"][0] = replacement
            self.assertRaises(RuntimeError, gate.environment, cfg)

    @patch("gate.github")
    @patch("gate.Path.read_text")
    def test_diwas_preflight_uses_the_current_run_for_deploy_and_rollback(self, event, api):
        sender = review(DIWAS)["user"]
        repo = {"id":gate.REPO_ID}
        pr = {"number":1, "merged_at":"merged", "merge_commit_sha":SHA,
              "base":{"ref":"main", "repo":repo}, "head":{"repo":repo}}
        for workflow, inputs in (("production", {}), ("rollback", {"revision":"2"})):
            env = dict(self.env, GITHUB_ACTOR=sender["login"], GITHUB_TRIGGERING_ACTOR=sender["login"],
                       GITHUB_ACTOR_ID=str(DIWAS), GITHUB_EVENT_PATH="event.json",
                       GITHUB_WORKFLOW_REF=self.env["GITHUB_WORKFLOW_REF"].replace("production", workflow))
            event.return_value = json.dumps({"sender":sender, "inputs":inputs})
            answers = [{"protected":True,"commit":{"sha":SHA}}, {"default_branch":"main"}, proposed()]
            if workflow == "production":
                answers += [[pr]] + [{"type":"file"} for _ in gate.REQUIRED]
            api.side_effect = answers + [[review(DIWAS)]]
            with patch.dict(os.environ, env):
                ctx, approver = gate.preflight(approve=True)
            api.assert_called_with("/actions/runs/123/approvals")
            self.assertEqual((ctx["actor"], approver), (DIWAS, DIWAS))
            self.assertFalse(ctx["prevent_self_review"])

    @patch("gate.github")
    def test_dispatch(self,api):
        api.side_effect=[{"protected":True,"commit":{"sha":SHA}},{"default_branch":"main"}]
        self.assertEqual(gate.current(self.env,self.event)["action"],"deploy")
        for key,value in (("AP_ENABLED",""),("GITHUB_REF","refs/heads/other"),("GITHUB_RUN_ATTEMPT","2"),
                          ("GITHUB_REPOSITORY_ID","123"),("GITHUB_TRIGGERING_ACTOR","other"),
                          ("GITHUB_EVENT_NAME","pull_request"),("GITHUB_WORKFLOW_REF","other")):
            self.assertRaises(RuntimeError,gate.current,{**self.env,key:value},self.event)
        self.assertRaises(RuntimeError,gate.current,self.env,dict(self.event,inputs={"sha":SHA}))

    @patch("gate.github")
    def test_moved_main(self,api):
        api.side_effect=[{"protected":True,"commit":{"sha":"b"*40}}]
        self.assertRaises(RuntimeError,gate.current,self.env,self.event)

    @patch("gate.github")
    def test_rollback_revision_only(self,api):
        env=dict(self.env,GITHUB_WORKFLOW_REF=self.env["GITHUB_WORKFLOW_REF"].replace("production","rollback"))
        for revision in ["1;command","0","-3","latest",""]:
            self.assertRaises(RuntimeError,gate.current,env,dict(self.event,inputs={"revision":revision}))
        api.side_effect=[{"protected":True,"commit":{"sha":SHA}},{"default_branch":"main"}]
        self.assertEqual(gate.current(env,dict(self.event,inputs={"revision":"2"}))["revision"],2)


class IntegrationMerge(unittest.TestCase):
    def setUp(self):
        repo = {"id":gate.REPO_ID}
        author = review(SARANYU)["user"]
        self.pr = {"number":1, "merged":True, "merged_at":"merged", "merge_commit_sha":SHA,
                   "base":{"ref":"main", "repo":repo}, "head":{"repo":repo},
                   "user":author, "merged_by":author}
        self.event = {"ref":"refs/heads/main", "after":SHA, "repository":repo, "sender":author,
                      "created":False, "deleted":False, "forced":False}
        self.env = {"AP_ENABLED":"true", "GITHUB_REPOSITORY":gate.REPO,
                    "GITHUB_REPOSITORY_ID":str(gate.REPO_ID), "GITHUB_REPOSITORY_OWNER_ID":"191397874",
                    "GITHUB_REF":"refs/heads/main", "GITHUB_RUN_ATTEMPT":"1", "GITHUB_EVENT_NAME":"push",
                    "GITHUB_ACTOR_ID":str(SARANYU), "GITHUB_ACTOR":"saranyuavh",
                    "GITHUB_TRIGGERING_ACTOR":"saranyuavh", "GITHUB_SHA":SHA, "GITHUB_WORKFLOW_SHA":SHA,
                    "GITHUB_WORKFLOW_REF":f"{gate.REPO}/.github/workflows/ap-production.yml@refs/heads/main",
                    "GITHUB_RUN_ID":"123", "GITHUB_EVENT_PATH":"event.json"}
        self.api = {"/pulls/1":self.pr, "/branches/main":{"protected":True,"commit":{"sha":SHA}},
                    "":{"default_branch":"main"}, "/environments/" + gate.ENVIRONMENT:proposed(),
                    f"/commits/{SHA}/pulls?per_page=100":[self.pr], "/actions/runs/123/approvals":[review()]}
        for path in gate.REQUIRED:
            self.api[f"/contents/{path}?ref={SHA}"] = {"type":"file"}

    def check(self, *, approve=False, select=False):
        with patch.dict(os.environ, self.env), patch("gate.Path.read_text", return_value=json.dumps(self.event)), \
                patch("gate.github", side_effect=self.api.__getitem__), patch("gate.time.sleep"):
            return gate.preflight(approve, select=select)

    def test_exact_merge_requires_a_separate_recorded_approval(self):
        ctx = self.check(select=True)
        self.assertEqual((ctx["action"], ctx["pr"], ctx["trigger"], ctx["actor"]), ("deploy", 1, "push", SARANYU))
        self.assertEqual(self.check(), ctx)
        for uid in (AMIT, PRASANNA, DIWAS):
            self.api["/actions/runs/123/approvals"] = [review(uid)]
            self.assertEqual(self.check(approve=True), (ctx, uid))
        for history in ([], [review(SARANYU)], [dict(review(), state="bypassed")]):
            self.api["/actions/runs/123/approvals"] = history
            self.assertRaises(RuntimeError, self.check, approve=True)

    def test_merging_reviewer_is_the_requester(self):
        for uid in (AMIT, DIWAS):
            actor = review(uid)["user"]
            self.event["sender"] = self.pr["merged_by"] = actor
            self.env.update(GITHUB_ACTOR_ID=str(uid), GITHUB_ACTOR=actor["login"],
                            GITHUB_TRIGGERING_ACTOR=actor["login"])
            self.api["/actions/runs/123/approvals"] = [review(uid)]
            self.assertEqual(self.check()["actor"], uid)
            if uid == DIWAS:
                self.assertEqual(self.check(approve=True)[1], DIWAS)
            else:
                self.assertRaises(RuntimeError, self.check, approve=True)

    def test_unrelated_push_or_unmerged_pr_skips_only_during_selection(self):
        for change in ({"merge_commit_sha":"b"*40}, {"merged":False, "merged_at":None}):
            self.api["/pulls/1"] = dict(self.pr, **change)
            self.assertIsNone(self.check(select=True))
            self.assertRaises(RuntimeError, self.check)
            self.assertRaises(RuntimeError, self.check, approve=True)

    def test_delayed_github_merge_record(self):
        with patch("gate.github", side_effect=[dict(self.pr, merged=False, merged_at=None), self.pr]), \
                patch("gate.time.sleep") as sleep:
            self.assertEqual(gate.automatic_merge(sha=SHA, select=True), self.pr)
            sleep.assert_called_once()

    def test_reject_wrong_pull_request_author_source_or_merger(self):
        for change in ({"number":2}, {"user":review(AMIT)["user"]}, {"merged_by":review(DIWAS)["user"]},
                       {"head":{"repo":{"id":99}}}, {"base":{"ref":"other","repo":{"id":gate.REPO_ID}}}):
            self.api["/pulls/1"] = dict(self.pr, **change)
            self.assertRaises(RuntimeError, self.check, select=True)

    def test_push_cannot_request_other_modes_or_change_the_source(self):
        for change in ({"ref":"refs/heads/test"}, {"after":"b"*40}, {"repository":{"id":99}},
                       {"forced":True}, {"deleted":True}, {"created":True}, {"sender":review(AMIT)["user"]}):
            with patch.dict(self.event, change):
                self.assertRaises(RuntimeError, self.check, select=True)
        for change in ({"GITHUB_RUN_ATTEMPT":"2"}, {"AP_ENABLED":"false"}, {"GITHUB_WORKFLOW_SHA":"b"*40},
                       {"GITHUB_WORKFLOW_REF":self.env["GITHUB_WORKFLOW_REF"].replace("production","verify")}):
            with patch.dict(self.env, change):
                self.assertRaises(RuntimeError, self.check, select=True)
        self.env["GITHUB_WORKFLOW_REF"] = self.env["GITHUB_WORKFLOW_REF"].replace("production","rollback")
        self.event["inputs"] = {"revision":"2"}
        self.assertRaises(RuntimeError, self.check, select=True)

    def test_merge_rechecked_before_deploy(self):
        self.check(select=True)
        for path, value in (("/branches/main", {"protected":True,"commit":{"sha":"b"*40}}),
                            ("/environments/" + gate.ENVIRONMENT, dict(proposed(), protection_rules=[])),
                            (f"/commits/{SHA}/pulls?per_page=100", [dict(self.pr, number=2)]),
                            (f"/commits/{SHA}/pulls?per_page=100", [self.pr, dict(self.pr, number=2)]),
                            (f"/contents/{gate.REQUIRED[0]}?ref={SHA}", {"type":"dir"})):
            with patch.dict(self.api, {path:value}):
                self.assertRaises(RuntimeError, self.check, approve=True)


class Evidence(unittest.TestCase):
    def setUp(self):
        self.ctx = {"sha":SHA,"pr":1,"run":123,"action":"deploy","actor":SARANYU}
        self.base = {"revision":4,"count":1,"digest":OTHER,"target":"tg"}
        self.candidate = {"digest":DIGEST,"tag":"main-"+SHA+"-123","high":0,"critical":0,
                          "sha":SHA,"pr":1,"smoke":"WORKER_AND_APP"}
        self.plan = {"base":self.base,"context":self.ctx,"candidate":self.candidate,"created":100}
        self.fp = release.fingerprint(self.plan)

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
        for actor, approver in ((SARANYU, AMIT), (DIWAS, DIWAS)):
            with self.subTest(actor=actor, reviewer=approver):
                ctx = dict(self.ctx, actor=actor, **gate.environment(proposed()))
                plan = dict(self.plan, context=ctx)
                gatecheck.return_value = (ctx, approver)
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
                self.assertEqual((decision["actor"], decision["reviewer"]), (actor, approver))
                self.assertIs(decision["self_approved"], actor == approver)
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
