"""Authorize a production release from a reviewed merge on protected main."""
import json
import os
from pathlib import Path
import re
import sys
import time
import urllib.request

REPO = "getkarta/activepieces"
REPO_ID = 1492458023
ENVIRONMENT = "activepieces-production"
DIWAS_ID = 6761167
SARANYU_ID = 39513222
FIRST_PR = 1
APPROVERS = {DIWAS_ID: "diwasjoshi"}
REQUESTERS = {**APPROVERS, 1536275: "amitkr1729", 59091197: "prasrahul", SARANYU_ID: "saranyuavh"}
MODES = {"ap-production": "deploy", "ap-rollback": "rollback", "ap-verify": "verify"}
REQUIRED = ("packages/pieces/custom/karta-voice-call/package.json",
            "packages/pieces/custom/karta-action/package.json",
            "packages/server/api/src/app/karta-voice/karta-client.ts")


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def github(path):
    req = urllib.request.Request("https://api.github.com/repos/" + REPO + path,
        headers={"Authorization": "Bearer " + os.environ["GH_TOKEN"],
                 "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=25) as response:
        return json.load(response)


def environment():
    path = "/environments/" + ENVIRONMENT
    config = github(path)
    require(config["name"] == ENVIRONMENT and config.get("deployment_branch_policy") == {
        "protected_branches": False, "custom_branch_policies": True}, "Restrict deployment to main")
    require(all(r["type"] == "branch_policy" for r in config["protection_rules"]),
            "Unexpected production environment gate")
    policies = github(path + "/deployment-branch-policies?per_page=100")
    require(policies["total_count"] == 1 and
            [(b["type"], b["name"]) for b in policies["branch_policies"]] == [("branch", "main")],
            "Require only the main branch on the production environment")
    return config["id"]


def identity(user, uid):
    return (user.get("type") == "User" and user.get("id") == uid
            and uid in REQUESTERS and user.get("login") == REQUESTERS[uid])


def approval(pr):
    head = pr["head"]["sha"]
    require(re.fullmatch("[a-f0-9]{40}", head), "Missing reviewed PR head")
    latest = {}
    for page in range(1, 11):
        reviews = github(f"/pulls/{pr['number']}/reviews?per_page=100&page={page}")
        for review in reviews:
            user = review.get("user") or {}
            uid = user.get("id")
            if uid in APPROVERS and review["state"] not in ("COMMENTED", "PENDING"):
                latest[uid] = review
        if len(reviews) < 100:
            break
    else:
        raise RuntimeError("Incomplete review history")
    for uid, review in latest.items():
        if (identity(review["user"], uid) and pr["user"]["id"] != uid and review["state"] == "APPROVED"
                and review["commit_id"] == head and review.get("submitted_at")
                and review["submitted_at"] <= pr["merged_at"]):
            return {"reviewer": uid, "review": review["id"], "reviewed_sha": head,
                    "submitted_at": review["submitted_at"]}
    raise RuntimeError("Missing eligible approval of the final PR head before merge")


def current(env, event):
    who = int(env["GITHUB_ACTOR_ID"])
    trigger = env["GITHUB_EVENT_NAME"]
    require(env["AP_ENABLED"] == "true" and env["GITHUB_REPOSITORY"] == REPO
            and env["GITHUB_REPOSITORY_ID"] == str(REPO_ID)
            and env["GITHUB_REPOSITORY_OWNER_ID"] == "191397874"
            and env["GITHUB_REF"] == "refs/heads/main" and env["GITHUB_RUN_ATTEMPT"] == "1"
            and trigger in ("workflow_dispatch", "push"), "Require a fresh enabled main run")
    require(identity(event["sender"], who) and REQUESTERS[who] == env["GITHUB_ACTOR"]
            == env["GITHUB_TRIGGERING_ACTOR"], "Unexpected requester")
    callers = {f"{REPO}/.github/workflows/{k}.yml@refs/heads/main": v for k, v in MODES.items()}
    mode = callers.get(env["GITHUB_WORKFLOW_REF"])
    require(mode in MODES.values(), "Unknown dispatcher")
    inputs = event.get("inputs") or {}
    if mode == "rollback":
        require(who == DIWAS_ID and set(inputs) == {"revision"}
                and re.fullmatch("[1-9][0-9]{0,8}", inputs["revision"]),
                "Only Diwas can request a previously verified rollback")
    else:
        require(not inputs, "No inputs accepted")
    sha = env["GITHUB_SHA"]
    require(re.fullmatch("[0-9a-f]{40}", sha) and env["GITHUB_WORKFLOW_SHA"] == sha, "Wrong source")
    if trigger == "push":
        require(mode == "deploy" and event.get("ref") == env["GITHUB_REF"]
                and event.get("after") == sha and event.get("repository", {}).get("id") == REPO_ID
                and all(event.get(k) is False for k in ("created", "deleted", "forced")),
                "Require a regular push to protected main for production")
    head = github("/branches/main")
    require(head["protected"] and head["commit"]["sha"] == sha and
            github("")["default_branch"] == "main", "Protected main moved or changed")
    return {"action": mode, "actor": who, "trigger": trigger, "sha": sha, "run": int(env["GITHUB_RUN_ID"]),
            "revision": int(inputs["revision"]) if inputs else None}


def same_repo_merge(pr):
    return (pr["merged_at"] and pr["base"]["ref"] == "main"
            and all((pr[k]["repo"] or {}).get("id") == REPO_ID for k in ("base", "head")))


def reviewed_merge(ctx, *, select):
    sha = ctx["sha"]
    for attempt in range(4):
        first = github(f"/pulls/{FIRST_PR}")
        if first["merged_at"] or not select or attempt == 3:
            break
        time.sleep(3)
    if not first["merged"] and select:
        return None
    require(first["merged"] is True and first["number"] == FIRST_PR and same_repo_merge(first)
            and identity(first["user"], SARANYU_ID), "Await Saranyu's integration merge")
    for attempt in range(4):
        prs = github(f"/commits/{sha}/pulls?per_page=100")
        require(len(prs) < 100, "Incomplete merge history")
        matched = [p for p in prs if same_repo_merge(p) and p["merge_commit_sha"] == sha]
        if matched or not select or attempt == 3:
            break
        time.sleep(3)
    require(len(matched) == 1, "Require exactly one merged same-repository PR at main HEAD")
    number = matched[0]["number"]
    pr = first if number == FIRST_PR else github(f"/pulls/{number}")
    require(pr["merged"] is True and pr["number"] == number and pr["merge_commit_sha"] == sha
            and same_repo_merge(pr) and pr["merged_at"] >= first["merged_at"],
            "Unexpected merge record")
    if number != FIRST_PR:
        ancestor = first["merge_commit_sha"]
        require(re.fullmatch("[a-f0-9]{40}", ancestor) and
                github(f"/compare/{ancestor}...{sha}?per_page=1")["status"] == "ahead",
                "Integration missing from main history")
    if ctx["trigger"] == "push":
        require(identity(pr["merged_by"] or {}, ctx["actor"]), "Unexpected merger")
    return {"pr": number, "approval": approval(pr)}


def preflight(*, select=False, promote=False):
    ctx = current(os.environ, json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()))
    require(not promote or ctx["action"] in ("deploy", "rollback"), "Verification cannot deploy")
    if ctx["action"] == "deploy":
        merged = reviewed_merge(ctx, select=select and not promote and ctx["trigger"] == "push")
        if merged is None:
            return None
        ctx.update(merged)
        for path in REQUIRED:
            require(github("/contents/" + path + "?ref=" + ctx["sha"])["type"] == "file",
                    "Karta integration missing on main")
    ctx["environment"] = environment()
    return ctx


if __name__ == "__main__":
    require(sys.argv[1:] in ([], ["select"], ["promote"]), "Unknown gate mode")
    context = preflight(select=sys.argv[1:] == ["select"], promote=sys.argv[1:] == ["promote"])
    if context is None:
        print(f"Waiting for the initial integration PR #{FIRST_PR}.")
    else:
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            print("mode=" + context["action"], file=f)
