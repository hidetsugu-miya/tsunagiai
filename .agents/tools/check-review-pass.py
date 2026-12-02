#!/usr/bin/env python3
"""review-pass.py の自己確認: 一時ディレクトリの git リポジトリ（main の checkout と worktree）と一時のサブエージェントのログで、通す（exit 0 と合格記録）・止める（exit 1 と記録なし）・使い方の誤り（exit 2）を確かめる。
本物のログ（~/.claude と ~/.gemini）と本物の記録（.claude/reviews/、.claude/ci/、.claude/e2e/）には触れない。この script と同じ checkout の review-pass.py と record-review.sh を検査する（pre-git.sh は、これらに触れる push でこれを走らせる）。
実行: python3 -I .agents/tools/check-review-pass.py
"""
import atexit
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone

tools = os.path.dirname(os.path.abspath(__file__))
tmp = os.path.realpath(tempfile.mkdtemp())
atexit.register(shutil.rmtree, tmp, ignore_errors=True)
env = {
    **os.environ,
    "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null",
    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.test", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.test",
    "CLAUDE_CONFIG_DIR": f"{tmp}/claude", "TSUNAGIAI_AGY_BRAIN_DIR": f"{tmp}/agy",
}
env.pop("CLAUDE_PROJECT_DIR", None)
fail = 0


def git(*args, cwd):
    return subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout.strip()


main, work = f"{tmp}/main", f"{tmp}/work"
git("init", "-q", main, cwd=tmp)
git("checkout", "-q", "-b", "main", cwd=main)
os.makedirs(f"{main}/src-tauri")
os.makedirs(f"{main}/.agents/tools")
os.makedirs(f"{main}/.agents/hooks")
os.makedirs(f"{main}/ts")
with open(f"{main}/src-tauri/Cargo.toml", "w") as f:
    f.write('[package]\nname = "x"\nversion = "0.0.0"\n')
for t in ("review-pass.py", "check-records.sh", "check-ci.sh", "check-e2e.sh", "release-only-diff.sh"):
    shutil.copy(f"{tools}/{t}", f"{main}/.agents/tools/{t}")
shutil.copy(f"{tools}/../hooks/record-review.sh", f"{main}/.agents/hooks/record-review.sh")
with open(f"{main}/ts/a.ts", "w") as f:
    f.write("one\n")
git("add", "-A", cwd=main)
git("commit", "-q", "-m", "init", cwd=main)
git("worktree", "add", "-q", "-b", "work", work, "main", cwd=main)
B = git("rev-parse", "HEAD", cwd=work)
git("update-ref", "refs/remotes/origin/main", B, cwd=main)
script = f"{main}/.agents/tools/review-pass.py"
reviews = f"{main}/.claude/reviews"
clock = [datetime(2026, 12, 2, tzinfo=timezone.utc)]


def commit(path="ts/a.ts"):
    """渡したファイルを書き換えてコミットし、新しい HEAD の SHA を返す。"""
    with open(f"{work}/{path}", "a") as f:
        f.write(f"{len(os.listdir(work))}{clock[0].timestamp()}\n")
    git("add", "-A", cwd=work)
    git("commit", "-q", "-m", f"change {path}", cwd=work)
    return git("rev-parse", "HEAD", cwd=work)


no_ci = [False]


def records(sha):
    for kind, extra in (("ci", {}), ("e2e", {"tests": {"passed": 1, "total": 1}})):
        if kind == "ci" and no_ci[0]:
            continue
        os.makedirs(f"{main}/.claude/{kind}", exist_ok=True)
        with open(f"{main}/.claude/{kind}/{sha}", "w") as f:
            json.dump({"sha": sha, "clean": True, "passed": True, "version": "0.0.0", **extra}, f)


def tick():
    clock[0] += timedelta(minutes=1)
    return clock[0].strftime("%Y-%m-%dT%H:%M:%SZ")


def claude_log(kind, text, finished=True, tail=None, work_kind=None):
    """Claude Code のサブエージェントのログ。tail は "synthetic"（API エラーの行を後ろに足す）か "tool_use"（道具の呼び出しで終わる）。"""
    n = len(os.listdir(f"{tmp}/claude/projects/p/s/subagents")) if os.path.isdir(f"{tmp}/claude/projects/p/s/subagents") else 0
    d = f"{tmp}/claude/projects/p/s/subagents"
    os.makedirs(d, exist_ok=True)
    with open(f"{d}/agent-{n}.meta.json", "w") as f:
        json.dump({"agentType": work_kind or kind, "finished": finished}, f)
    block = {"type": "tool_use", "id": "t", "name": "Read", "input": {}} if tail == "tool_use" else {"type": "text", "text": text}
    msg = {"id": f"msg_{n}", "role": "assistant", "model": "claude-opus-5-5", "stop_reason": "tool_use" if tail == "tool_use" else "end_turn"}
    rows = [
        {"type": "user", "message": {"role": "user", "content": "go"}, "timestamp": tick()},
        {"type": "assistant", "message": {**msg, "content": [{"type": "thinking", "thinking": "..."}]}, "timestamp": tick()},
        {"type": "assistant", "message": {**msg, "content": [block]}, "timestamp": tick()},
    ]
    if tail == "synthetic":
        rows.append({"type": "assistant", "isApiErrorMessage": True, "message": {"id": "x", "role": "assistant", "model": "<synthetic>", "content": [{"type": "text", "text": "API Error"}]}, "timestamp": tick()})
    with open(f"{d}/agent-{n}.jsonl", "w") as f:
        f.write("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n")


def agy_log(kind, text, opener=None):
    """Antigravity のサブエージェントの transcript。返答は最後の send_message の Message（JSON の文字列）。"""
    n = len(os.listdir(f"{tmp}/agy")) if os.path.isdir(f"{tmp}/agy") else 0
    d = f"{tmp}/agy/b{n}/.system_generated/logs"
    os.makedirs(d)
    opener = opener or f"あなたは {kind} です（Round 1）。\n作業ディレクトリ: /x"
    rows = [
        {"step_index": 0, "source": "SYSTEM", "type": "SYSTEM_MESSAGE", "content": f"The following is a <SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T00:00:00Z sender=abc priority=MESSAGE_PRIORITY_HIGH content={opener}"},
        {"step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "created_at": tick(), "tool_calls": [{"name": "send_message", "args": {"Message": json.dumps(text, ensure_ascii=False)}}]},
        {"step_index": 2, "source": "MODEL", "type": "PLANNER_RESPONSE", "created_at": tick(), "content": "送信しました"},
    ]
    with open(f"{d}/transcript.jsonl", "w") as f:
        f.write("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n")


def rng(b, h):
    return f"範囲: {b}..{h}"


def none(b, h, pre=""):
    return f"{pre}指摘なし\n\n{rng(b, h)}\n"


def finding(i, sev, loc, sort=None, reason="理由"):
    s = f"[{i}] {sev} {loc}\n問題: 何かが起きる\n根拠: コードの根拠\n直し方: 直す\n"
    return s + (f"振り分け: {sort}（{reason}）\n" if sort else "")


def rep(b, h, *parts):
    return "\n".join(parts) + f"\n{rng(b, h)}\n"


def reset():
    shutil.rmtree(f"{tmp}/claude", ignore_errors=True)
    shutil.rmtree(f"{tmp}/agy", ignore_errors=True)
    shutil.rmtree(f"{main}/.claude", ignore_errors=True)
    git("reset", "-q", "--hard", B, cwd=work)
    git("clean", "-q", "-fd", cwd=work)


def case(name, want, build, msg=None, args=()):
    """build() で作業ツリーとログを作り（HEAD の CI と E2E の記録は足す）、review-pass.py を走らせて、終了コード、合格記録、標準エラーか標準出力の文を確かめる。"""
    global fail
    reset()
    no_ci[0] = False
    build()
    records(git("rev-parse", "HEAD", cwd=work))
    p = subprocess.run([sys.executable, "-I", script, *args], cwd=work, env=env, capture_output=True, text=True)
    out = p.stdout + p.stderr
    rec = f"{reviews}/{git('rev-parse', 'HEAD', cwd=work)}"
    if p.returncode != want:
        print(f"FAIL {name} (期待 {want}、結果 {p.returncode}: {out.strip()})")
        fail = 1
    elif want == 0 and not (os.path.isfile(rec) and open(rec).read().startswith("判定: 合格（review-pass.py）")):
        print(f"FAIL {name} (合格記録が書かれていない)")
        fail = 1
    elif want != 0 and os.path.exists(rec):
        print(f"FAIL {name} (止めたのに合格記録が書かれた)")
        fail = 1
    elif missing := [m for m in ([msg] if isinstance(msg, str) else msg or ()) if m not in out]:
        print(f"FAIL {name} (文がない: {missing}、出力: {out.strip()})")
        fail = 1
    else:
        print(f"ok   {name}")


# ---- 通す ----
def b_clean():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))


case("1 回目の 2 つが指摘なし", 0, b_clean, "範囲: " + B[:7])


def b_lows():
    c1 = commit()
    claude_log("code-reviewer", "I found two Low findings.\n\n" + finding("R-1", "Low", f"**{work}/ts/a.ts:12**", "issue", "要件と食い違う").replace("[R-1] Low", "**[R-1] Low**") + "\n" + rng(B, c1) + "\n")
    claude_log("performance-reviewer", rep(B, c1, finding("P-1", "Low", "ts/b.ts:3", "drop", "効果がない")))
    claude_log("security-reviewer", rep(B, c1, finding("S-1", "Medium", "src-tauri/x.rs:9", "local", "セキュリティ")))


case("装飾、絶対パス、Low と Medium の振り分けを読み、一覧に出す", 0, b_lows, ("- [R-1] issue ts/a.ts:12", "- [P-1] drop ts/b.ts:3", "- [S-1] local src-tauri/x.rs:9"))


def b_two_rounds():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-1] 解決済み ts/a.ts:1 直した"))


case("2 回目で High が解決済み", 0, b_two_rounds)


def b_three_rounds():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", rep(B, c1, finding("P-1", "High", "ts/a.ts:2")))
    claude_log("security-reviewer", rep(B, c1, finding("S-1", "Critical", "ts/a.ts:3")))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-1] 解決済み ts/a.ts:1 直した", finding("R2-1", "High", "ts/a.ts:5")))
    claude_log("performance-reviewer", rep(c1, c2, "[P-1] 解決済み ts/a.ts:2 直した"))
    claude_log("security-reviewer", rep(c1, c2, "[S-1] 解決済み ts/a.ts:3 直した"))
    c3 = commit()
    claude_log("code-reviewer", rep(c2, c3, "[R2-1] 取り下げ ts/a.ts:5 誤検知（呼び出しは 1 回だけ）"))


case("3 回で、新しい ID（R2-1）の High を 3 回目で取り下げ", 0, b_three_rounds)


def b_rerun():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-1] 未解決 ts/a.ts:1 まだある"))
    claude_log("code-reviewer", rep(c2, c2, "[R-1] 取り下げ ts/a.ts:1 証拠のとおり誤検知"))


case("base == head の見直しで、最後の判定が取り下げ", 0, b_rerun)


def b_new_cycle():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", none(B, c2))
    claude_log("performance-reviewer", none(B, c2))


case("作り直した 1 回目より前の回は数えない", 0, b_new_cycle)


def b_agy():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    agy_log("performance-reviewer", rep(B, c1, finding("P-1", "Low", "ts/b.ts:3", "drop")), "You are performance-reviewer. Follow the definition.")


case("Antigravity の返答（send_message）を読む", 0, b_agy, "- [P-1] drop ts/b.ts:3")


def b_synthetic():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1), tail="synthetic")
    claude_log("performance-reviewer", none(B, c1))


case("API エラーの行は返答にしない（その前の返答を読む）", 0, b_synthetic)

# ---- 止める ----


def b_dirty():
    b_clean()
    with open(f"{work}/dirty.ts", "w") as f:
        f.write("x")


case("作業ツリーが clean でない", 1, b_dirty, "コミットしていない変更")


def b_no_records():
    b_clean()
    no_ci[0] = True


case("返答がない", 1, lambda: commit(), "返答がありません")


def b_broken_heading():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, "### R-1 (High) ts/a.ts:1\n問題: 何か", finding("R-2", "Low", "ts/a.ts:2", "drop")))
    claude_log("performance-reviewer", none(B, c1))


case("見出しの形が崩れた High を読み落とさない", 1, b_broken_heading, "形式の崩れた")


def b_code_critical():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "Critical", "ts/a.ts:1", "drop")))
    claude_log("performance-reviewer", none(B, c1))


case("code-reviewer の Critical は止める", 1, b_code_critical, "判定（解決済み・取り下げ）がありません")


def b_no_range():
    c1 = commit()
    claude_log("code-reviewer", "指摘なし\n")
    claude_log("performance-reviewer", "指摘なし\n")


case("範囲の行がない返答は使わない", 1, b_no_range, "返答がありません")


def b_other_repo():
    commit()
    other = "0" * 40
    claude_log("code-reviewer", none(other, other))
    claude_log("performance-reviewer", none(other, other))


case("存在しないコミットの範囲（ほかのリポジトリ）は使わない", 1, b_other_repo, "返答がありません")


def b_head_moved():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    commit()


case("レビューのあとに HEAD が進んだ", 1, b_head_moved, "返答がありません")


def b_base_not_main():
    c1 = commit()
    c2 = commit()
    claude_log("code-reviewer", none(c1, c2))
    claude_log("performance-reviewer", none(c1, c2))


case("1 回目の base が origin/main の祖先でない", 1, b_base_not_main, "返答がありません")


def b_gap():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    c3 = commit()
    claude_log("code-reviewer", none(c2, c3))


case("2 回目の base が前の回の HEAD でない", 1, b_gap, "返答がありません")


def b_no_perf():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))


case("1 回目に performance-reviewer の返答がない", 1, b_no_perf, "performance-reviewer の返答がありません")


def b_no_code2():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("performance-reviewer", none(c1, c2))


case("2 回目に code-reviewer の返答がない", 1, b_no_code2, "code-reviewer の返答がありません")


def b_unreadable():
    c1 = commit()
    claude_log("code-reviewer", f"問題はなさそうです。\n{rng(B, c1)}\n")
    claude_log("performance-reviewer", none(B, c1))


case("範囲の行はあるが読めない返答", 1, b_unreadable, "読めません")


def b_unresolved_none():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", none(c1, c2))


case("止める指摘に、後の回の判定がない", 1, b_unresolved_none, "[R-1] High ts/a.ts:1")


def b_final_high():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))


case("最後の回の High", 1, b_final_high, "判定")


def b_verdict_open():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-1] 未解決 ts/a.ts:1 まだある"))


case("最後の判定が未解決", 1, b_verdict_open, "未解決")


def b_withdraw_no_basis():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-1] 取り下げ 誤検知でした"))


case("取り下げに path:line がない", 1, b_withdraw_no_basis, "path:line")


def b_other_kind_verdict():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", rep(B, c1, finding("P-1", "High", "ts/a.ts:2")))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[P-1] 解決済み ts/a.ts:2 直した"))


case("ほかの種類のレビュアーの判定は数えない", 1, b_other_kind_verdict, "[P-1] High")


def b_security_no_second():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    claude_log("security-reviewer", rep(B, c1, finding("S-1", "High", "ts/a.ts:3")))
    c2 = commit()
    claude_log("code-reviewer", none(c1, c2))


case("security の High に、後の回の security の判定がない", 1, b_security_no_second, "security-reviewer")


def b_no_sorting():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "Low", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))


case("止めない指摘に振り分けがない", 1, b_no_sorting, "振り分け")


def b_sec_issue():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    claude_log("security-reviewer", rep(B, c1, finding("S-1", "Low", "ts/a.ts:1", "issue")))


case("security の振り分けが local でない", 1, b_sec_issue, "security は local だけ")


def b_code_local():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "Low", "ts/a.ts:1", "local")))
    claude_log("performance-reviewer", none(B, c1))


case("code の振り分けが local", 1, b_code_local, "使えません")


def b_unfinished():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1), finished=False)
    claude_log("performance-reviewer", none(B, c1))


case("meta.json に finished: false のログは使わない", 1, b_unfinished, "返答がありません")


def b_tool_use():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1), tail="tool_use")
    claude_log("performance-reviewer", none(B, c1))


case("道具の呼び出しで終わったログは使わない", 1, b_tool_use, "返答がありません")


def b_other_agent():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1), work_kind="code-implementer")
    claude_log("performance-reviewer", none(B, c1))


case("レビュアー以外のサブエージェントのログは使わない", 1, b_other_agent, "返答がありません")


def b_agy_other():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    agy_log("performance-reviewer", none(B, c1), "あなたは code-implementer です。レビューの performance-reviewer へ渡します。")


case("Antigravity の実装者の依頼文にレビュアーの名前があっても使わない", 1, b_agy_other, "performance-reviewer の返答がありません")

case("CI の記録がない", 1, b_no_records, "CI")
def b_agy_truncated():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    agy_log("performance-reviewer", none(B, c1) + "x" * 20 + "\n<truncated 753 bytes>")


case("Antigravity のログで切れた返答は使わない", 1, b_agy_truncated, "切れていて読めない返答が 1 件")
case("引数を渡すと使い方の誤り", 2, b_clean, "使い方", args=("x",))

sys.exit(fail)
