"""GitHub policy checks. No AWS access is necessary for these checks."""
import json
import os
from pathlib import Path
import re
import time
import urllib.request

REPO = "getkarta/activepieces"
REPO_ID = 1492458023
ENVIRONMENT = "activepieces-production"
DIWAS_ID = 6761167
SARANYU_ID = 39513222
AUTO_PR = 1
REVIEWERS = {1536275: "amitkr1729", 59091197: "prasrahul", DIWAS_ID: "diwasjoshi"}
REQUESTERS = {**REVIEWERS, SARANYU_ID: "saranyuavh"}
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


def environment(config):
    rules = [r for r in config["protection_rules"] if r["type"] == "required_reviewers"]
    require(config["name"] == ENVIRONMENT and len(rules) == 1,
            "Configure required reviewers on activepieces-production")
    rule = rules[0]
    require(isinstance(rule.get("prevent_self_review"), bool), "Missing self-review policy")
    reviewers = rule["reviewers"]
    require(len(reviewers) == len(REVIEWERS) and all(
        r["type"] == "User" and REVIEWERS.get(r["reviewer"]["id"]) == r["reviewer"]["login"]
        for r in reviewers) and {r["reviewer"]["id"] for r in reviewers} == set(REVIEWERS),
        "Unexpected production reviewers")
    require(config.get("deployment_branch_policy") == {
        "protected_branches": False, "custom_branch_policies": True}, "Restrict deployment to main")
    return {"environment": config["id"], "prevent_self_review": rule["prevent_self_review"]}


def eligible_reviewers(ctx):
    return {uid: login for uid, login in REVIEWERS.items()
            if uid != ctx["actor"] or (uid == DIWAS_ID and ctx["prevent_self_review"] is False)}


def reviewer(records, ctx):
    reviews = [r for r in records if any(
        e["id"] == ctx["environment"] and e["name"] == ENVIRONMENT for e in r["environments"])]
    require(len(reviews) == 1 and reviews[0]["state"] == "approved", "A fresh approval is required")
    user = reviews[0]["user"]
    eligible = eligible_reviewers(ctx)
    require(user["type"] == "User" and user["id"] in eligible and eligible[user["id"]] == user["login"],
            "Require one of the eligible reviewers listed in the release summary")
    return user["id"]


def current(env, event):
    who = int(env["GITHUB_ACTOR_ID"])
    trigger = env["GITHUB_EVENT_NAME"]
    require(env["AP_ENABLED"] == "true" and env["GITHUB_REPOSITORY"] == REPO
            and env["GITHUB_REPOSITORY_ID"] == str(REPO_ID)
            and env["GITHUB_REPOSITORY_OWNER_ID"] == "191397874"
            and env["GITHUB_REF"] == "refs/heads/main" and env["GITHUB_RUN_ATTEMPT"] == "1"
            and trigger in ("workflow_dispatch", "push"), "Require a fresh enabled main run")
    require(REQUESTERS.get(who) == env["GITHUB_ACTOR"] == env["GITHUB_TRIGGERING_ACTOR"]
            == event["sender"]["login"] and event["sender"]["id"] == who
            and event["sender"]["type"] == "User", "Unexpected requester")
    callers = {f"{REPO}/.github/workflows/{k}.yml@refs/heads/main": v for k, v in MODES.items()}
    mode = callers.get(env["GITHUB_WORKFLOW_REF"])
    require(mode in MODES.values(), "Unknown dispatcher")
    inputs = event.get("inputs") or {}
    if mode == "rollback":
        require(set(inputs) == {"revision"} and re.fullmatch("[1-9][0-9]{0,8}", inputs["revision"]),
                "Use only a verified earlier revision number")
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


def automatic_merge(*, sha, select):
    for attempt in range(4):
        pr = github(f"/pulls/{AUTO_PR}")
        if pr["merged_at"] or not select or attempt == 3:
            break
        time.sleep(3)
    if not (pr["merged"] is True and pr["merged_at"] and pr["merge_commit_sha"] == sha):
        require(select, "Automatic request no longer matches the merged integration")
        return None
    require(pr["number"] == AUTO_PR and pr["base"]["ref"] == "main"
            and all((pr[k]["repo"] or {}).get("id") == REPO_ID for k in ("base", "head"))
            and pr["user"]["id"] == SARANYU_ID and pr["user"]["login"] == REQUESTERS[SARANYU_ID]
            and pr["user"]["type"] == "User", "Unexpected integration pull request")
    return pr


def preflight(approve=False, *, select=False):
    automatic = os.environ["GITHUB_EVENT_NAME"] == "push"
    if automatic:
        pr = automatic_merge(sha=os.environ["GITHUB_SHA"], select=select and not approve)
        if pr is None:
            return None
    ctx = current(os.environ, json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()))
    if automatic:
        merger = pr["merged_by"] or {}
        require(merger.get("type") == "User" and merger.get("id") == ctx["actor"]
                and merger.get("login") == REQUESTERS[ctx["actor"]], "Unexpected integration merger")
    ctx.update(environment(github("/environments/" + ENVIRONMENT)))
    if ctx["action"] == "deploy":
        sha = ctx["sha"]
        prs = github(f"/commits/{sha}/pulls?per_page=100")
        merged = [p for p in prs if p["merged_at"] and p["merge_commit_sha"] == sha
                  and p["base"]["ref"] == "main" and all(
                      (p[k]["repo"] or {}).get("id") == REPO_ID for k in ("base","head"))]
        require(len(prs) < 100 and len(merged) == 1, "Select one merged same-repo PR at main HEAD")
        ctx["pr"] = merged[0]["number"]
        if automatic:
            require(ctx["pr"] == AUTO_PR, "Automatic request requires the integration merge")
        for path in REQUIRED:
            require(github("/contents/" + path + "?ref=" + sha)["type"] == "file",
                    "Karta integration missing on main")
    if approve:
        require(ctx["action"] in ("deploy","rollback"), "Verification cannot deploy")
        for i in range(6):
            history = github(f"/actions/runs/{ctx['run']}/approvals")
            if history or i == 5:
                break
            time.sleep(3)
        return ctx, reviewer(history, ctx)
    return ctx


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["approve"]:
        preflight(True)
    else:
        context = preflight(select=sys.argv[1:] == ["select"])
        if context is None:
            print(f"No production request for this push. It did not merge PR #{AUTO_PR}.")
        else:
            with open(os.environ["GITHUB_OUTPUT"], "a") as f:
                print("mode=" + context["action"], file=f)
