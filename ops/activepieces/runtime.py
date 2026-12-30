"""Only revision images and the initial scale-up may change in a release."""
import copy
import json
import os
import re
import subprocess
import time
from gate import require

PREFIX = "karta-activepieces-prod"
CLUSTER = PREFIX + "-cluster"
SERVICE = PREFIX + "-service"
FAMILY = PREFIX + "-task"
REGION = "ap-south-1"
EMPTY = "sha256:" + "0" * 64
COUNT = 2


def account():
    value = os.environ["AP_ACCOUNT"]
    require(re.fullmatch("[0-9]{12}", value), "Set AP_AWS_ACCOUNT_ID")
    return value


def registry():
    return f"{account()}.dkr.ecr.{REGION}.amazonaws.com/{PREFIX}"


def aws(*args):
    command = ["aws", "--no-cli-pager", "--output", "json", "--region", REGION, *args]
    result = subprocess.run(command, capture_output=True, text=True, timeout=75)
    require(result.returncode == 0, "AWS call failed: " + " ".join(args[:2]))
    return json.loads(result.stdout) if result.stdout.strip() else {}


def state():
    res = aws("ecs","describe-services","--cluster",CLUSTER,"--services",SERVICE)
    require(not res.get("failures") and len(res["services"]) == 1, "Service unavailable")
    service = res["services"][0]
    breaker = service["deploymentConfiguration"]["deploymentCircuitBreaker"]
    require(service["serviceArn"] == f"arn:aws:ecs:{REGION}:{account()}:service/{CLUSTER}/{SERVICE}"
            and service["networkConfiguration"]["awsvpcConfiguration"]["assignPublicIp"] == "DISABLED"
            and breaker.get("enable") is True and breaker.get("rollback") is True,
            "Production service differs from approved configuration")
    return service


def definition(arn):
    require(re.fullmatch(f"arn:aws:ecs:{REGION}:{account()}:task-definition/{FAMILY}:[1-9][0-9]*", arn),
            "Wrong task family")
    task = aws("ecs","describe-task-definition","--task-definition",arn)["taskDefinition"]
    require(task["taskDefinitionArn"] == arn and task["family"] == FAMILY
            and task["networkMode"] == "awsvpc" and task["requiresCompatibilities"] == ["FARGATE"]
            and not task.get("taskRoleArn") and task["executionRoleArn"] ==
                f"arn:aws:iam::{account()}:role/{PREFIX}-ecs-execution-role", "Unexpected task privileges")
    return task


def inspect(task):
    containers = task["containerDefinitions"]
    require(len(containers) == 2 and {c["name"] for c in containers} == {"app","worker"},
            "Expected an app and a worker")
    images = set()
    for c in containers:
        env = {v["name"]: v["value"] for v in c["environment"]}
        require(c["essential"] and not c.get("privileged") and c.get("healthCheck")
                and env["AP_CONTAINER_TYPE"] == c["name"].upper() and env["AP_ENVIRONMENT"] == "prod"
                and env["AP_NETWORK_MODE"] == "STRICT"
                and env["AP_EXECUTION_MODE"] == "SANDBOX_CODE_ONLY", "Unexpected container policy")
        keys = {s["name"] for s in c["secrets"]}
        expected = ({"AP_WORKER_TOKEN"} if c["name"] == "worker" else {
            "AP_POSTGRES_URL","AP_POSTGRES_SSL_CA","AP_REDIS_URL","AP_JWT_SECRET","AP_ENCRYPTION_KEY",
            "AP_KARTA_PROJECT_BINDINGS","AP_KARTA_SERVER_URL","AP_KARTA_VOICE_URL"})
        require(keys == expected and len(keys) == len(c["secrets"]) and all(
            s["valueFrom"] == f"arn:aws:ssm:{REGION}:{account()}:parameter/karta-activepieces/IndiaProd/{s['name']}"
            for s in c["secrets"]), "Unexpected secret references")
        images.add(c["image"])
    require(len(images) == 1 and re.fullmatch(re.escape(registry()) + "@sha256:[a-f0-9]{64}",
            containers[0]["image"]), "Image provenance mismatch")
    return containers[0]["image"].split("@")[1]


def render(task, digest):
    inspect(task)
    require(re.fullmatch(r"sha256:[0-9a-f]{64}",digest) and digest != EMPTY, "Invalid release digest")
    fields = ("family","executionRoleArn","networkMode","containerDefinitions","volumes","cpu",
              "memory","runtimePlatform","requiresCompatibilities","ephemeralStorage","placementConstraints",
              "proxyConfiguration","pidMode","ipcMode","inferenceAccelerators","enableFaultInjection")
    body = {k:copy.deepcopy(task[k]) for k in fields if k in task}
    for c in body["containerDefinitions"]:
        c["image"] = registry() + "@" + digest
    return body


def snapshot():
    service = state()
    count = service["desiredCount"]
    deployments = service["deployments"]
    require(count in (0, COUNT) and service["runningCount"] == count and service["pendingCount"] == 0
            and len(deployments) == 1 and deployments[0]["status"] == "PRIMARY"
            and deployments[0]["rolloutState"] == "COMPLETED"
            and deployments[0]["taskDefinition"] == service["taskDefinition"], "Service not stable")
    task = definition(service["taskDefinition"])
    digest = inspect(task)
    require((count == 0) == (digest == EMPTY), "Expected empty bootstrap or healthy running tasks")
    lbs = service["loadBalancers"]
    require(len(lbs) == 1 and lbs[0]["containerName"] == "app" and lbs[0]["containerPort"] == 8080
            and lbs[0]["targetGroupArn"].startswith(
                f"arn:aws:elasticloadbalancing:{REGION}:{account()}:targetgroup/{PREFIX}-tg/"),
            "Wrong load balancer")
    if count:
        ids = aws("ecs","list-tasks","--cluster",CLUSTER,"--service-name",SERVICE)["taskArns"]
        require(len(ids) == count, "Task count drift")
        tasks = aws("ecs","describe-tasks","--cluster",CLUSTER,"--tasks",*ids)["tasks"]
        require(len(tasks) == count, "Missing task")
        ips = set()
        for t in tasks:
            require(t["taskDefinitionArn"] == service["taskDefinition"] and t["lastStatus"] == "RUNNING"
                    and t["healthStatus"] == "HEALTHY", "Task unhealthy or replaced")
            containers = {c["name"]:c for c in t["containers"]}
            for name in ("app","worker"):
                c = containers[name]
                require(c["imageDigest"] == digest and c["healthStatus"] == "HEALTHY"
                        and c["lastStatus"] == "RUNNING", "Container health or digest mismatch")
            ips.add(containers["app"]["networkInterfaces"][0]["privateIpv4Address"])
        targets = aws("elbv2","describe-target-health","--target-group-arn",
                      lbs[0]["targetGroupArn"])["TargetHealthDescriptions"]
        healthy = {d["Target"]["Id"] for d in targets
                   if d["Target"]["Port"] == 8080 and d["TargetHealth"]["State"] == "healthy"}
        require(len(ips) == count and ips == healthy, "Unhealthy or unexpected targets")
    return {"arn":task["taskDefinitionArn"],"revision":task["revision"],"digest":digest,"count":count,
            "deployment":deployments[0]["id"],"target":lbs[0]["targetGroupArn"],
            "network":service["networkConfiguration"]}


def update(arn, count):
    result = aws("ecs","update-service","--cluster",CLUSTER,"--service",SERVICE,
                 "--task-definition",arn,"--desired-count",str(count))["service"]
    primary = [d for d in result["deployments"] if d["status"] == "PRIMARY"]
    require(len(primary) == 1 and primary[0]["taskDefinition"] == arn, "Unexpected ECS update")
    return primary[0]["id"]


def wait(arn, deployment, digest):
    for attempt in range(90):
        time.sleep(10)
        s = state()
        current = [d for d in s["deployments"] if d["id"] == deployment]
        if not current and attempt < 3:
            continue
        require(len(current) == 1 and current[0]["status"] == "PRIMARY" and s["taskDefinition"] == arn
                and current[0]["rolloutState"] in ("IN_PROGRESS","COMPLETED"), "Rollout failed or superseded")
        if current[0]["rolloutState"] == "COMPLETED" and len(s["deployments"]) == 1 and not s["pendingCount"]:
            verified = snapshot()
            require(verified["arn"] == arn and verified["digest"] == digest
                    and verified["count"] == COUNT and verified["deployment"] == deployment,
                    "Approved deployment changed")
            return verified
    raise TimeoutError("Timed out waiting for the approved ECS deployment")


def rollout(base, digest):
    body = render(definition(base["arn"]),digest)
    new = aws("ecs","register-task-definition","--cli-input-json",json.dumps(body))["taskDefinition"]
    arn = new["taskDefinitionArn"]
    require(inspect(new) == digest and new["family"] == FAMILY, "Unexpected registered revision")
    require(snapshot() == base, "Service drifted during registration")
    deployment = update(arn,COUNT)
    try:
        return wait(arn,deployment,digest)
    except Exception:
        # Never overwrite an intervening deployment or an ECS circuit-breaker recovery.
        s = state()
        ours = s["taskDefinition"] == arn and any(
            d["id"] == deployment and d["status"] == "PRIMARY" for d in s["deployments"])
        # ECS can return to the empty template without undoing the first scale-up.
        empty = (base["count"] == 0 and base["digest"] == EMPTY and s["taskDefinition"] == base["arn"]
                 and s["desiredCount"] == COUNT)
        if ours or empty:
            previous = update(base["arn"],base["count"])
            if base["count"]:
                wait(base["arn"],previous,base["digest"])
            else:
                for _ in range(60):
                    time.sleep(10)
                    check = state()
                    if (check["taskDefinition"] == base["arn"] and check["desiredCount"] ==
                            check["runningCount"] == check["pendingCount"] == 0):
                        break
                else:
                    raise RuntimeError("Confirm bootstrap recovery manually")
        raise
