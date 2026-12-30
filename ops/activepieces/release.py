"""Persist an immutable plan before the environment gate and consume it once."""
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
import gate
from gate import require
from runtime import PREFIX, REGION, COUNT, MODE, account, aws, snapshot, rollout

TTL = 86400


def bucket():
    return f"{PREFIX}-evidence-{account()}-{REGION}"


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",",":")).encode()).hexdigest()


def record(key, data):
    with tempfile.TemporaryDirectory() as directory:
        file = Path(directory)/"record.json"
        file.write_text(json.dumps(data, sort_keys=True))
        answer = aws("s3api","put-object","--bucket",bucket(),"--key","v1/" + key + ".json",
                     "--if-none-match","*","--server-side-encryption","AES256","--checksum-algorithm","SHA256",
                     "--body",str(file))
        require(answer.get("VersionId") not in (None,"null",""), "Evidence versioning required")


def read(key):
    with tempfile.TemporaryDirectory() as directory:
        file = Path(directory)/"record.json"
        answer = aws("s3api","get-object","--bucket",bucket(),"--key","v1/" + key + ".json",
                     "--checksum-mode","ENABLED",str(file))
        require(answer.get("VersionId") not in (None,"null","") and answer.get("ChecksumSHA256"),
                "Missing version or checksum")
        return json.loads(file.read_text())


def summary(line):
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as output:
        print(line, file=output)


def image(tag):
    rows = aws("ecr","describe-images","--repository-name",PREFIX,"--image-ids","imageTag="+tag)["imageDetails"]
    require(len(rows)==1 and tag in rows[0]["imageTags"] and
            re.fullmatch("sha256:[0-9a-f]{64}",rows[0]["imageDigest"]), "Missing immutable ECR candidate")
    return rows[0]["imageDigest"]


def candidate(ctx, base):
    if ctx["action"] == "rollback":
        target = ctx["revision"]
        require(1 < target < base["revision"] and base["count"] == COUNT, "Select an earlier release")
        receipt = read("verified/"+str(target))
        c = receipt["candidate"]
        require(receipt["live"]["revision"] == target and receipt["live"]["count"] == COUNT
                and receipt["live"]["digest"] == c["digest"] and receipt["live"]["target"] == base["target"]
                and c.get("smoke") == MODE and c["digest"] != base["digest"], "Invalid or identical rollback")
        return c
    require(ctx["action"] == "deploy", "Invalid request")
    tag = f"main-{ctx['sha']}-{ctx['run']}"
    archive = os.environ["ARCHIVE"]
    require(re.fullmatch("[a-f0-9]{64}",archive) and os.environ["SCANNED"] == archive,
            "A clean scan of this exact image is required")
    return {"sha":ctx["sha"], "tag":tag, "digest":image(tag), "archive":archive, "pr":ctx["pr"],
            "scan":"grype-0.124.0", "high":0, "critical":0, "smoke":MODE}


def validate(plan, ctx, digest, live, now):
    require(plan["context"] == ctx and fingerprint(plan) == digest, "Plan or source changed")
    require(plan["created"] <= now < plan["created"] + TTL, "Plan expired")
    require(live == plan["base"], "Service changed after request")
    c = plan["candidate"]
    require(c["high"] == 0 and c["critical"] == 0 and c["smoke"] == MODE
            and image(c["tag"]) == c["digest"], "Image or evidence changed")
    if ctx["action"] == "deploy":
        require(c["sha"] == ctx["sha"] and c["pr"] == ctx["pr"] and
                c["tag"] == f"main-{ctx['sha']}-{ctx['run']}", "Wrong build")
    else:
        require(ctx["action"] == "rollback" and c == candidate(ctx,live), "Rollback receipt changed")


def plan_release():
    ctx = gate.preflight()
    require(aws("sts","get-caller-identity")["Account"] == account(), "Wrong production account")
    live = snapshot()
    if ctx["action"] == "verify":
        if live["count"]:
            receipt = read("verified/" + str(live["revision"]))
            require(receipt["live"]["digest"] == live["digest"] == receipt["candidate"]["digest"]
                    and receipt["live"]["count"] == COUNT and receipt["candidate"]["smoke"] == MODE,
                    "Unverified combined deployment")
            summary(f"Healthy revision {live['revision']} with one combined container and one healthy target.")
        else:
            summary("Empty bootstrap verified. No tasks are serving traffic.")
        return
    build = candidate(ctx,live)
    plan = {"context":ctx, "base":live, "candidate":build, "created":int(time.time())}
    record("plans/"+str(ctx["run"]),plan)
    digest = fingerprint(plan)
    with open(os.environ["GITHUB_OUTPUT"],"a") as output:
        print("plan="+digest,file=output)
    expiry = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(plan["created"]+TTL))
    eligible = ", ".join("@" + login for login in gate.eligible_reviewers(ctx).values())
    source = "Automatic request after merge by" if ctx.get("trigger") == "push" else "Requested by"
    summary(f"""## Activepieces production · {ctx['action']}

{source} @{gate.REQUESTERS[ctx['actor']]} for **one ECS task with one combined app and worker container**.
Review [PR #{build['pr']}](https://github.com/{gate.REPO}/pull/{build['pr']}) and confirm database and in-flight job compatibility before approving.

| Check | Evidence |
|---|---|
| Source | `{build['sha']}` |
| Candidate | `{build['digest']}` |
| Current revision | {live['revision']} ({live['count']} tasks) |
| Requested earlier revision | {ctx['revision'] or '—'} |
| Original image checks | Combined app healthy and worker polling, zero high or critical Grype results |
| Expires | {expiry} |
| Plan | `{digest}` |

**Eligible reviewers**  {eligible}

One listed reviewer must use **Review deployments → Approve and deploy**. The release requires a recorded approval even when admin bypass is available. Approval starts the rollout immediately. An image rollback does not undo migrations.""")


def promote():
    ctx, approver = gate.preflight(approve=True)
    require(aws("sts","get-caller-identity")["Account"] == account(),"Wrong production account")
    run = str(ctx["run"])
    plan = read("plans/"+run)
    live = snapshot()
    validate(plan, ctx, os.environ["PLAN"], live, time.time())
    require(gate.preflight(approve=True) == (ctx,approver), "Approval changed")
    decision = {"run":ctx["run"], "actor":ctx["actor"], "reviewer":approver,
                "self_approved":ctx["actor"] == approver,
                "plan":fingerprint(plan), "time":int(time.time())}
    require(decision["time"] < plan["created"] + TTL, "Approval expired")
    record("decisions/"+run,decision)
    result = rollout(live,plan["candidate"]["digest"])
    record("verified/"+str(result["revision"]),{
        "live":result, "candidate":plan["candidate"], "decision":decision})
    summary(f"Verified revision {result['revision']} on one combined task at `{result['digest']}`.")


if __name__ == "__main__":
    if sys.argv[1:] == ["promote"]:
        promote()
    elif sys.argv[1:] == ["plan"]:
        plan_release()
    else:
        raise SystemExit("Use plan or promote")
