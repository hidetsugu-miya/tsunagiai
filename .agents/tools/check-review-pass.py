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
    """渡したファイルを書き換えてコミットし、新しい HEAD の SHA を返す。committer 時刻は時計の今（ログの開始時刻と比べるため）。"""
    with open(f"{work}/{path}", "a") as f:
        f.write(f"{len(os.listdir(work))}{clock[0].timestamp()}\n")
    git("add", "-A", cwd=work)
    env["GIT_COMMITTER_DATE"] = env["GIT_AUTHOR_DATE"] = tick()
    git("commit", "-q", "-m", f"change {path}", cwd=work)
    del env["GIT_COMMITTER_DATE"], env["GIT_AUTHOR_DATE"]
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


def claude_log(kind, text, finished=True, tail=None, work_kind=None, prompt=None):
    """Claude Code のサブエージェントのログ。text が list なら、発話を順に並べる。tail は "synthetic"（API エラーの行を後ろに足す）か "tool_use"（道具の呼び出しで終わる）。
    prompt の既定は、このワークツリーの絶対パスを含む依頼文。"""
    d = f"{tmp}/claude/projects/p/s/subagents"
    n = len(os.listdir(d)) if os.path.isdir(d) else 0
    os.makedirs(d, exist_ok=True)
    with open(f"{d}/agent-{n}.meta.json", "w") as f:
        json.dump({"agentType": work_kind or kind, "finished": finished}, f)
    rows = [{"type": "user", "message": {"role": "user", "content": prompt if prompt is not None else f"レビューしてください。ワークツリー: {work}"}, "timestamp": tick()}]
    for j, t in enumerate(text if isinstance(text, list) else [text]):
        last = j == len(text if isinstance(text, list) else [text]) - 1
        block = {"type": "tool_use", "id": "t", "name": "Read", "input": {}} if tail == "tool_use" and last else {"type": "text", "text": t}
        msg = {"id": f"msg_{n}_{j}", "role": "assistant", "model": "claude-opus-5-5", "stop_reason": "tool_use" if tail == "tool_use" and last else "end_turn"}
        rows.append({"type": "assistant", "message": {**msg, "content": [{"type": "thinking", "thinking": "..."}]}, "timestamp": tick()})
        rows.append({"type": "assistant", "message": {**msg, "content": [block]}, "timestamp": tick()})
    if tail == "synthetic":
        rows.append({"type": "assistant", "isApiErrorMessage": True, "message": {"id": "x", "role": "assistant", "model": "<synthetic>", "content": [{"type": "text", "text": "API Error"}]}, "timestamp": tick()})
    with open(f"{d}/agent-{n}.jsonl", "w") as f:
        f.write("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n")


def agy_log(kind, text, opener=None):
    """Antigravity のサブエージェントの transcript。返答は send_message の Message（JSON の文字列）。text が list なら、send_message を順に並べる。"""
    n = len(os.listdir(f"{tmp}/agy")) if os.path.isdir(f"{tmp}/agy") else 0
    d = f"{tmp}/agy/b{n}/.system_generated/logs"
    os.makedirs(d)
    opener = opener or f"あなたは {kind} です（Round 1）。\n作業ディレクトリ: {work}"
    rows = [{"step_index": 0, "source": "SYSTEM", "type": "SYSTEM_MESSAGE", "created_at": tick(),
             "content": f"The following is a <SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T00:00:00Z sender=abc priority=MESSAGE_PRIORITY_HIGH content={opener}"}]
    for i, t in enumerate(text if isinstance(text, list) else [text], 1):
        rows.append({"step_index": i, "source": "MODEL", "type": "PLANNER_RESPONSE", "created_at": tick(), "tool_calls": [{"name": "send_message", "args": {"Message": json.dumps(t, ensure_ascii=False)}}]})
    rows.append({"step_index": 99, "source": "MODEL", "type": "PLANNER_RESPONSE", "created_at": tick(), "content": "送信しました"})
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
    agy_log("performance-reviewer", rep(B, c1, finding("P-1", "Low", "ts/b.ts:3", "drop")), f"You are performance-reviewer. Follow the definition. Worktree: {work}")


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


case("code-reviewer の Critical は止める", 1, b_code_critical, "判定（解決済み・取り下げ・格下げ）がありません")


def b_no_range():
    c1 = commit()
    claude_log("code-reviewer", "指摘なし\n")
    claude_log("performance-reviewer", "指摘なし\n")


case("範囲の行がない返答は使わない", 1, b_no_range, ("返答がありません", "範囲の行がありません"))


def b_other_repo():
    commit()
    other = "0" * 40
    claude_log("code-reviewer", none(other, other))
    claude_log("performance-reviewer", none(other, other))


case("存在しないコミットの範囲（ほかのリポジトリ）は使わない", 1, b_other_repo, ("返答がありません", "コミットがこのリポジトリにありません"))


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


case("meta.json に finished: false のログは使わない", 1, b_unfinished, ("code-reviewer の返答がありません", "未完了"))


def b_tool_use():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1), tail="tool_use")
    claude_log("performance-reviewer", none(B, c1))


case("道具の呼び出しで終わったログは使わない", 1, b_tool_use, ("code-reviewer の返答がありません", "道具の呼び出しで終わっていて"))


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


case("Antigravity のログで切れた返答は使わない", 1, b_agy_truncated, ("performance-reviewer の返答がありません", "Antigravity のログで切れている"))
case("引数を渡すと使い方の誤り", 2, b_clean, "使い方", args=("x",))

# ---- 範囲の行の許す形と、使えない返答 ----
def b_range_decor():
    c1 = commit()
    claude_log("code-reviewer", f"指摘なし\n\n**範囲: {B}..{c1}**。\n")
    claude_log("performance-reviewer", f"指摘なし\n\n- 範囲: {B}..{c1}\n")


case("範囲の行の末尾の句読点と装飾は許す", 0, b_range_decor)


def sec_bad(text_fn, **kw):
    def build():
        c1 = commit()
        claude_log("code-reviewer", none(B, c1))
        claude_log("performance-reviewer", none(B, c1))
        claude_log("security-reviewer", text_fn(c1), **kw)
    return build


case("security だけの使えない返答: 範囲の行がない", 1, sec_bad(lambda c1: "指摘なし\n"), "範囲の行がありません")
case("security だけの使えない返答: 範囲の行が 2 種類", 1, sec_bad(lambda c1: f"指摘なし\n{rng(B, c1)}\n{rng(c1, c1)}\n"), "範囲の行が 2 種類あります")
case("security だけの使えない返答: 短い SHA の範囲", 1, sec_bad(lambda c1: f"指摘なし\n範囲: {B[:7]}..{c1[:7]}\n"), "40 桁の SHA の組ではありません")
case("security だけの使えない返答: 範囲の行の行末に余分", 1, sec_bad(lambda c1: f"指摘なし\n{rng(B, c1)} （origin/main..HEAD）\n"), "40 桁の SHA の組ではありません")
case("security だけの使えない返答: 道具の呼び出しで終わっている", 1, sec_bad(lambda c1: none(B, c1), tail="tool_use"), "道具の呼び出しで終わっていて")
case("security だけの使えない返答: 空", 1, sec_bad(lambda c1: ""), "最後の発話が空です")


def b_relaunch_same_head():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", none(c1, c2))
    claude_log("security-reviewer", "指摘なし\n")
    claude_log("security-reviewer", none(c1, c2))


case("同じ HEAD での起動し直しがあれば、使えない返答は止めない", 0, b_relaunch_same_head)


def b_relaunch_whole():
    c1 = commit()
    claude_log("code-reviewer", "指摘なし\n")
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", none(B, c2))
    claude_log("performance-reviewer", none(B, c2))


case("1 回目の全体の範囲の、より新しい返答があれば、使えない返答は止めない", 0, b_relaunch_whole)


def b_not_excused_later_round():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    claude_log("security-reviewer", "指摘なし\n")
    c2 = commit()
    claude_log("code-reviewer", none(c1, c2))
    claude_log("security-reviewer", none(c1, c2))


case("後の回の返答では、使えない返答を許さない", 1, b_not_excused_later_round, "範囲の行がありません")


def b_other_kind_not_excused():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    claude_log("security-reviewer", "指摘なし\n")
    claude_log("code-reviewer", none(B, c1))


case("ほかの種類の新しい返答では、使えない返答を許さない", 1, b_other_kind_not_excused, "security-reviewer の返答が使えません")


def b_before_oldest_commit():
    c1 = commit()
    saved = clock[0]
    clock[0] -= timedelta(hours=1)
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    clock[0] = saved


case("最古のコミットより前に始まったログは使わない", 1, b_before_oldest_commit, "返答がありません")


def b_no_path_in_prompt():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1), prompt="レビューしてください")
    claude_log("performance-reviewer", none(B, c1), prompt=f"ワークツリー: {work}-2")


case("依頼文にこのワークツリーの絶対パスがないログは使わない", 1, b_no_path_in_prompt, "返答がありません")

# ---- 読み方 ----


def b_mid_utterance():
    c1 = commit()
    claude_log("code-reviewer", [rep(B, c1, finding("R-1", "High", "ts/a.ts:1")), none(B, c1)])
    claude_log("performance-reviewer", none(B, c1))


case("途中の発話の止める指摘も読む（Claude Code）", 1, b_mid_utterance, "[R-1] High ts/a.ts:1")


def b_mid_utterance_agy():
    c1 = commit()
    agy_log("code-reviewer", [rep(B, c1, finding("R-1", "High", "ts/a.ts:1")), none(B, c1)])
    claude_log("performance-reviewer", none(B, c1))


case("途中の send_message の止める指摘も読む（Antigravity）", 1, b_mid_utterance_agy, "[R-1] High ts/a.ts:1")


def b_mid_chatter():
    c1 = commit()
    claude_log("code-reviewer", ["差分を読みます。範囲: origin/main..HEAD を見ます。", none(B, c1)])
    claude_log("performance-reviewer", none(B, c1))


case("範囲の行のない途中の発話は返答にしない", 0, b_mid_chatter)


def b_same_head_other_base():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("performance-reviewer", rep(B, c2, finding("P-1", "High", "ts/a.ts:2")))
    claude_log("code-reviewer", none(c1, c2))


case("同じ HEAD の返答は、base が違っても、その回の指摘に入れる", 1, b_same_head_other_base, "[P-1] High ts/a.ts:2")


def b_uncounted_security():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    claude_log("security-reviewer", rep(B, c1, finding("S-1", "High", "ts/a.ts:3")))
    c2 = commit()
    claude_log("code-reviewer", none(B, c2))
    claude_log("performance-reviewer", none(B, c2))


case("数えない回で止める指摘を出した種類は、新しい 1 回目にも返答が要る", 1, b_uncounted_security, "数えない回の security-reviewer が止める指摘 [S-1] High")


def b_uncounted_security_again():
    b_uncounted_security()
    claude_log("security-reviewer", none(B, git("rev-parse", "HEAD", cwd=work)))


case("数えない回の種類が新しい 1 回目にも返答すれば通る", 0, b_uncounted_security_again)


def b_downgrade():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-1] 格下げ ts/a.ts:1 実害が小さい 振り分け: drop"))


case("格下げは振り分けの一覧に出る", 0, b_downgrade, "- [R-1] drop ts/a.ts:1 実害が小さい（格下げ）")


def downgrade_bad(verdict, kind="code-reviewer", sev="High"):
    def build():
        c1 = commit()
        claude_log("code-reviewer", none(B, c1) if kind != "code-reviewer" else rep(B, c1, finding("R-1", sev, "ts/a.ts:1")))
        claude_log("performance-reviewer", none(B, c1))
        if kind == "security-reviewer":
            claude_log("security-reviewer", rep(B, c1, finding("S-1", sev, "ts/a.ts:1")))
        c2 = commit()
        claude_log("code-reviewer", none(c1, c2) if kind != "code-reviewer" else rep(c1, c2, verdict))
        if kind == "security-reviewer":
            claude_log("security-reviewer", rep(c1, c2, verdict))
    return build


case("格下げに振り分けがない", 1, downgrade_bad("[R-1] 格下げ ts/a.ts:1 実害が小さい"), "格下げに根拠")
case("格下げに path:line がない", 1, downgrade_bad("[R-1] 格下げ 実害が小さい 振り分け: drop"), "格下げに根拠")
case("security の格下げが local でない", 1, downgrade_bad("[S-1] 格下げ ts/a.ts:1 実害が小さい 振り分け: issue", "security-reviewer"), "security は local だけ")
case("security の格下げが local なら通る", 0, downgrade_bad("[S-1] 格下げ ts/a.ts:1 実害が小さい 振り分け: local", "security-reviewer"), "- [S-1] local")


def b_heading_forms():
    c1 = commit()
    blocks = [
        "1. [R-1] Low ts/a.ts:1\n問題: a\n振り分け: drop（x）",
        "【R-2】Low ts/a.ts:2\n問題: b\n振り分け: drop（x）",
        "[R-3] 重大度: Low ts/a.ts:3\n問題: c\n振り分け: issue（x）",
        "[R-4] ts/a.ts:4\n重大度: Low\n問題: d\n振り分け: drop（x）",
    ]
    claude_log("code-reviewer", rep(B, c1, *blocks))
    claude_log("performance-reviewer", none(B, c1))


case("番号つき、【】、「重大度:」つきの見出しを読む", 0, b_heading_forms, ("- [R-1] drop ts/a.ts:1", "- [R-2] drop ts/a.ts:2", "- [R-3] issue ts/a.ts:3", "- [R-4] drop ts/a.ts:4"))


def b_heading_forms_high():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, "[R-1] ts/a.ts:1\n重大度: High\n問題: a"))
    claude_log("performance-reviewer", none(B, c1))


case("「重大度:」が次の行にある High も読んで止める", 1, b_heading_forms_high, "[R-1] High ts/a.ts:1")


def b_prose():
    c1 = commit()
    claude_log("code-reviewer", f"指摘なし\nR-1 は Low です。\nR-1 は High ではありません。\n{rng(B, c1)}\n")
    claude_log("performance-reviewer", none(B, c1))


case("散文の「R-1 は Low です」「R-1 は High ではありません」では止めない", 0, b_prose)


def b_problem_count():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "Low", "ts/a.ts:1", "drop"), "問題: 見出しのない指摘"))
    claude_log("performance-reviewer", none(B, c1))


case("「問題:」の行の数が見出しの数と違う", 1, b_problem_count, "数が合いません")


def b_none_and_heading():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, "指摘なし", finding("R-1", "Low", "ts/a.ts:1", "drop")))
    claude_log("performance-reviewer", none(B, c1))


case("「指摘なし」と指摘の見出しが両方ある", 1, b_none_and_heading, "両方あります")


def b_unknown_unresolved():
    c1 = commit()
    claude_log("code-reviewer", none(B, c1))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-9] 未解決 ts/a.ts:1 新しく見つけた"))


case("知らない ID への未解決", 1, b_unknown_unresolved, "知らない ID")


def b_duplicate_id():
    c1 = commit()
    claude_log("code-reviewer", rep(B, c1, finding("R-1", "High", "ts/a.ts:1")))
    claude_log("performance-reviewer", none(B, c1))
    c2 = commit()
    claude_log("code-reviewer", rep(c1, c2, "[R-1] 解決済み ts/a.ts:1 直した", finding("R-1", "High", "ts/b.ts:9")))


case("同じ種類の止める指摘の ID が別の指摘で重なる", 1, b_duplicate_id, "重なっています")


sys.exit(fail)
