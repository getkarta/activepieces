"""Offline release policy, provenance and rollout tests. Never contact AWS or GitHub."""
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


def review(who=AMIT):
    return {"user":{"type":"User","login":gate.REQUESTERS[who],"id":who},
            "state":"approved","environments":[{"id":3,"name":gate.ENVIRONMENT}]}


def proposed():
    return {"name":gate.ENVIRONMENT, "id":3, "can_admins_bypass":False,
        "deployment_branch_policy":{"protected_branches":False,"custom_branch_policies":True},
        "protection_rules":[{"type":"required_reviewers","prevent_self_review":True,
              "reviewers":[{"type":"User","reviewer":review(i)["user"]} for i in gate.REVIEWERS]}]}


class Gate(unittest.TestCase):
    def setUp(self):
        self.event = {"sender":review(SARANYU)["user"]}
        self.env = {"AP_ENABLED":"true","GITHUB_REPOSITORY":gate.REPO,"GITHUB_REPOSITORY_ID":"1492458023",
            "GITHUB_REPOSITORY_OWNER_ID":"191397874","GITHUB_REF":"refs/heads/main",
            "GITHUB_RUN_ATTEMPT":"1","GITHUB_EVENT_NAME":"workflow_dispatch",
            "GITHUB_ACTOR_ID":str(SARANYU),"GITHUB_ACTOR":"saranyuavh",
            "GITHUB_TRIGGERING_ACTOR":"saranyuavh","GITHUB_SHA":SHA,"GITHUB_WORKFLOW_SHA":SHA,
            "GITHUB_WORKFLOW_REF":f"{gate.REPO}/.github/workflows/ap-production.yml@refs/heads/main",
            "GITHUB_RUN_ID":"123"}

    def test_all_reviewers(self):
        for i in gate.REVIEWERS:
            self.assertEqual(gate.reviewer([review(i)],3,SARANYU), i)

    def test_developer_cannot_approve(self):
        self.assertRaises(RuntimeError,gate.reviewer,[review(SARANYU)],3,AMIT)

    def test_no_self_approval_or_bypass(self):
        for history in ([],[review()],[review(),review()]):
            self.assertRaises(RuntimeError,gate.reviewer,history,3,AMIT)

    def test_binding(self):
        for item in (dict(review(),state="rejected"),dict(review(),environments=[]),
                     dict(review(),user=dict(review()["user"],login="impostor"))):
            self.assertRaises(RuntimeError,gate.reviewer,[item],3,SARANYU)
        self.assertRaises(RuntimeError,gate.reviewer,[review()],5,SARANYU)

    def test_environment(self):
        self.assertEqual(gate.environment(proposed()),3)
        for k,v in (("can_admins_bypass",True),("protection_rules",[]),("deployment_branch_policy",None)):
            self.assertRaises(RuntimeError,gate.environment,{**proposed(),k:v})
        for k,v in (("reviewers",[]),("prevent_self_review",False)):
            cfg=proposed()
            cfg["protection_rules"][0][k]=v
            self.assertRaises(RuntimeError,gate.environment,cfg)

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


class Evidence(unittest.TestCase):
    def setUp(self):
        self.ctx = {"sha":SHA,"pr":1,"run":123,"action":"deploy","actor":SARANYU}
        self.base = {"revision":4,"count":2,"digest":OTHER,"target":"tg"}
        self.candidate = {"digest":DIGEST,"tag":"main-"+SHA+"-123","high":0,"critical":0,
                          "sha":SHA,"pr":1,"smoke":"app+worker"}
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
        read.return_value["live"]["count"]=0
        self.assertRaises(RuntimeError,release.candidate,ctx,self.base)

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
    def test_once_only(self,summary,rollout,record,snapshot,image,read,aws,gatecheck):
        gatecheck.return_value=(self.ctx,AMIT)
        snapshot.return_value=self.base
        read.return_value=self.plan
        rollout.return_value={"revision":5,"digest":DIGEST}
        record.side_effect=[None,None,RuntimeError("already consumed")]
        with patch.dict(os.environ,AP_ACCOUNT=ACCOUNT,PLAN=self.fp),patch("release.time.time",return_value=101):
            release.promote()
            self.assertRaises(RuntimeError,release.promote)
        rollout.assert_called_once_with(self.base,DIGEST)
        self.assertEqual(record.call_args_list[0].args[0],"decisions/123")
        self.assertEqual(record.call_args_list[1].args[0],"verified/5")


@patch.dict(os.environ,AP_ACCOUNT=ACCOUNT)
class Rollout(unittest.TestCase):
    def task(self):
        def container(name):
            keys = ["AP_WORKER_TOKEN"] if name=="worker" else [
                "AP_POSTGRES_URL","AP_POSTGRES_SSL_CA","AP_REDIS_URL","AP_JWT_SECRET","AP_ENCRYPTION_KEY",
                "AP_KARTA_PROJECT_BINDINGS","AP_KARTA_SERVER_URL","AP_KARTA_VOICE_URL"]
            return dict(name=name,essential=True,image=ecs.registry()+"@"+OTHER,healthCheck={"command":["CMD"]},
                environment=[dict(name=k,value=v) for k,v in dict(AP_CONTAINER_TYPE=name.upper(),
                    AP_NETWORK_MODE="STRICT",AP_EXECUTION_MODE="SANDBOX_CODE_ONLY",AP_ENVIRONMENT="prod").items()],
                secrets=[{"name":k,"valueFrom":f"arn:aws:ssm:{ecs.REGION}:{ACCOUNT}:parameter/karta-activepieces/IndiaProd/{k}"} for k in keys])
        return dict(family=ecs.FAMILY,containerDefinitions=[container("app"),container("worker")])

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
        state.side_effect=[dict(taskDefinition="template",desiredCount=2),
                           dict(taskDefinition="template",desiredCount=0,runningCount=0,pendingCount=0)]
        self.assertRaises(RuntimeError,ecs.rollout,base,DIGEST)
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
        snapshot.return_value=dict(arn="new",deployment="d",count=2,digest=DIGEST)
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
        snapshot.return_value=base=dict(arn="old",count=2,digest=OTHER)
        update.return_value="d"
        wait.side_effect=[RuntimeError(),None,RuntimeError()]
        state.return_value=dict(taskDefinition="new",deployments=[dict(id="d",status="PRIMARY")])
        self.assertRaises(RuntimeError,ecs.rollout,base,DIGEST)
        self.assertEqual(update.call_args.args,("old",2))
        state.return_value=dict(taskDefinition="another")
        update.reset_mock()
        self.assertRaises(RuntimeError,ecs.rollout,base,DIGEST)
        update.assert_called_once_with("new",2)


if __name__ == "__main__":
    unittest.main()
