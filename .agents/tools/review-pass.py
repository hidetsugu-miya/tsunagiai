#!/usr/bin/env python3
"""レビューの合格確認（.agents/rules/review.md）。リードが引数なしで呼ぶ。

レビュアー（code-reviewer、performance-reviewer、security-reviewer）の返答をサブエージェントのログから自分で探して読み、止める指摘が残っていないかを決まった処理で確かめる。
すべて通れば HEAD の合格記録を record-review.sh で書き、止めない指摘と振り分けの一覧を標準出力に出す。止めたときは理由を標準エラーに出して exit 1。
確かめること:
- 作業ツリーが clean で、check-records.sh（CI と E2E の記録か免除）が通る。
- HEAD を範囲の終わりとする返答の列（「範囲: {base の SHA}..{head の SHA}」の行）が、1 回目（base が origin/main の祖先）までつながる。2 回目以降の base は前の回の HEAD。base と head が同じ回（コードを変えずに指摘だけ見直す回）も許す。
- 1 回目は code-reviewer と performance-reviewer、2 回目以降の各回は code-reviewer の返答がある。
- 各返答は「指摘なし」か、形式どおりの指摘か、指摘の判定の行を含む。
- 止める重大度（security は Critical と High、performance と code は High）の指摘ごとに、後の回の同じ種類のレビュアーの返答に「[ID] 解決済み」か「[ID] 取り下げ（path:line つき）」が最後の判定としてある。
- 止めない指摘は「振り分け: issue|drop|local」の行を持つ（security は local だけ、ほかは issue か drop）。
ログの置き場所は CLAUDE_CONFIG_DIR（なければ ~/.claude）の projects/*/*/subagents/ と、Antigravity の TSUNAGIAI_AGY_BRAIN_DIR（なければ ~/.gemini/antigravity-cli/brain）の */.system_generated/logs/transcript.jsonl。
終了コード: 0 は合格（記録を書いた）、1 は止めた、2 は使い方か環境の誤り。
"""
import glob
import json
import os
import re
import subprocess
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
# 止める重大度。これ以外は止めない指摘。
# code と performance の定義に Critical はないが、書かれたら止める側に倒す。
BLOCKING = {
    "code-reviewer": {"Critical", "High"},
    "performance-reviewer": {"Critical", "High"},
    "security-reviewer": {"Critical", "High"},
}

RANGE = re.compile(r"^範囲\s*[:：]\s*([0-9a-f]{40})\s*\.\.\s*([0-9a-f]{40})$")
HEADING = re.compile(r"^\[([A-Z]+\d*-\d+)\]\s*[:：]?\s*(Critical|High|Medium|Low)\b(.*)$")
# 見出しの形が崩れた止める指摘（「R-1 (High)」「[R-1]（High）」など）。読み落とさないよう止める。
BROKEN = re.compile(r"^\[?[A-Z]+\d*-\d+\]?[\s:：()（）\[\]|—-]{1,5}(Critical|High)\b")
VERDICT = re.compile(r"^\[([A-Z]+\d*-\d+)\]\s*[:：]?\s*(解決済み|取り下げ|未解決)(.*)$")
# Antigravity のログは長い道具の引数を「<truncated N bytes>」で切る。切れた返答は読まない（指摘を落とすおそれがある）。
TRUNCATED_MARK = re.compile(r"<truncated \d+ bytes>")
TRUNCATED = []
SORTING = re.compile(r"振り分け\s*[:：]\s*(issue|drop|local)\b(.*)")


class Stop(Exception):
    pass


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True)


def is_commit(sha):
    return git("cat-file", "-e", sha + "^{commit}").returncode == 0


def is_ancestor(a, b):
    return git("merge-base", "--is-ancestor", a, b).returncode == 0


def stamp_of(s):
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def read_lines(path):
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []


class Reply:
    def __init__(self, kind, log, text, stamp):
        self.kind, self.log, self.text, self.stamp = kind, log, text, stamp
        self.base = self.head = None
        self.findings, self.verdicts, self.broken, self.no_finding = [], [], [], False
        self.parse()

    def parse(self):
        ranges, cur = set(), None
        for raw in self.text.split("\n"):
            # 装飾（** と backtick、行頭の箇条書きや引用の印）は読める程度に落とす。
            s = re.sub(r"^[\s>#*\-•]+", "", raw.strip().replace("**", "").replace("`", ""))
            if m := RANGE.match(s):
                ranges.add((m.group(1), m.group(2)))
                cur = None
            elif m := HEADING.match(s):
                cur = {"id": m.group(1), "sev": m.group(2), "rest": m.group(3).strip(), "block": [s]}
                self.findings.append(cur)
            elif m := VERDICT.match(s):
                self.verdicts.append({"id": m.group(1), "word": m.group(2), "rest": m.group(3)})
                cur = None
            elif BROKEN.match(s):
                self.broken.append(s[:100])
                cur = None
            elif s.startswith("指摘なし"):
                self.no_finding = True
                cur = None
            elif cur is not None:
                cur["block"].append(s)
        if len(ranges) == 1:
            self.base, self.head = next(iter(ranges))

    @property
    def readable(self):
        return self.no_finding or bool(self.findings) or bool(self.verdicts)


def claude_replies(root):
    for log in glob.glob(f"{root}/projects/*/*/subagents/agent-*.jsonl"):
        try:
            meta = json.loads(Path(log[: -len(".jsonl")] + ".meta.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        kind = meta.get("agentType")
        if kind not in BLOCKING or meta.get("finished") is False:
            continue
        found = claude_last_reply(log)
        if found:
            yield Reply(kind, log, *found)


def claude_last_reply(log):
    """最後の assistant の発話（同じ message.id の行は束ねる）のテキスト。API エラーと <synthetic> は返答にしない。道具の呼び出しで終わっているものは未完了。"""
    texts, msg_id, stamp = [], None, None
    for line in reversed(read_lines(log)):
        if '"assistant"' not in line:
            continue
        try:
            e = json.loads(line)
        except ValueError:
            continue
        m = e.get("message") or {}
        if e.get("type") != "assistant" or e.get("isApiErrorMessage") or m.get("model") == "<synthetic>":
            continue
        if texts or msg_id is not None:
            if m.get("id") is None or m.get("id") != msg_id:
                break
        else:
            msg_id, stamp = m.get("id"), e.get("timestamp")
            if m.get("stop_reason") == "tool_use":
                return None
        content = m.get("content")
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else (content or [])
        if any(b.get("type") == "tool_use" for b in blocks):
            return None
        texts[:0] = [b.get("text", "") for b in blocks if b.get("type") == "text"]
        if msg_id is None:
            break
    text = "\n".join(texts).strip()
    return (text, stamp_of(stamp)) if text else None


def agy_replies(root):
    """Antigravity のサブエージェントは step 0 の SYSTEM_MESSAGE の依頼文でレビュアーの種類が分かり、返答は最後の send_message の呼び出しの Message にある。"""
    head = re.compile(r"\[Message\] timestamp=\S+ sender=\S+ priority=\S+ content=(?:You are|あなたは)\s*`?((?:code|performance|security)-reviewer)\b")
    for log in glob.glob(f"{root}/*/.system_generated/logs/transcript.jsonl"):
        lines = read_lines(log)
        try:
            first = json.loads(lines[0])
        except (IndexError, ValueError):
            continue
        m = head.search(first.get("content") or "") if first.get("type") == "SYSTEM_MESSAGE" else None
        if not m:
            continue
        for line in reversed(lines):
            if "send_message" not in line:
                continue
            try:
                e = json.loads(line)
            except ValueError:
                continue
            calls = [c for c in e.get("tool_calls") or [] if c.get("name") == "send_message"]
            if not calls:
                continue
            msg = (calls[-1].get("args") or {}).get("Message")
            if isinstance(msg, str):
                if TRUNCATED_MARK.search(msg):
                    TRUNCATED.append(log)
                    break
                try:
                    decoded = json.loads(msg, strict=False)
                    msg = decoded if isinstance(decoded, str) else msg
                except ValueError:
                    pass
                yield Reply(m.group(1), log, msg.strip(), stamp_of(e.get("created_at")))
            break


def all_replies():
    root = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    agy = os.environ.get("TSUNAGIAI_AGY_BRAIN_DIR") or os.path.expanduser("~/.gemini/antigravity-cli/brain")
    for r in [*claude_replies(root), *agy_replies(agy)]:
        if r.base and is_commit(r.base) and is_commit(r.head):
            yield r


def find_chain(head, by_head, origin_main):
    """head を範囲の終わりとする回から 1 回目までの、回の列（古い順）。つながらなければ None。同じ head の base == head の返答は、その回の返答に足す。"""
    keys = sorted({(r.base, r.head) for r in by_head.get(head, []) if r.base != head},
                  key=lambda k: -max(r.stamp for r in by_head[head] if (r.base, r.head) == k))
    for base, _ in keys:
        if not is_ancestor(base, head):
            continue
        rounds = [] if is_ancestor(base, origin_main) else find_chain(base, by_head, origin_main)
        if rounds is None:
            continue
        replies = [r for r in by_head[head] if r.base == base or r.base == head]
        return [*rounds, {"base": base, "head": head, "replies": sorted(replies, key=lambda r: r.stamp)}]
    return None


def truncated_hint():
    return f"（Antigravity のログで切れていて読めない返答が {len(TRUNCATED)} 件あります）" if TRUNCATED else ""


def shorten(text, top, main):
    text = text.replace(str(top) + "/", "").replace(str(main) + "/", "")
    return re.sub(r"/\S*?/\.claude/worktrees/[^/\s]+/", "", text)


def run():
    if len(sys.argv) != 1:
        print("使い方: review-pass.py（引数なし）", file=sys.stderr)
        return 2
    top = git("rev-parse", "--show-toplevel")
    if top.returncode != 0:
        print("git のリポジトリの中で呼んでください", file=sys.stderr)
        return 2
    top = Path(top.stdout.strip())
    main = Path(git("rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()) / ".."
    head = git("rev-parse", "HEAD").stdout.strip()
    try:
        verdict = check(top, main, head)
    except Stop as e:
        print(f"レビューの合格確認で止めました: {e}", file=sys.stderr)
        return 1
    rec = subprocess.run([str(TOOLS / ".." / "hooks" / "record-review.sh")], input=verdict, text=True,
                         capture_output=True, env={**os.environ, "CLAUDE_PROJECT_DIR": str(top)})
    if rec.returncode != 0:
        print(f"レビューの合格確認で止めました: 合格記録を書けませんでした\n{rec.stderr}{rec.stdout}", file=sys.stderr)
        return 1
    print(verdict, end="")
    print(rec.stdout, end="")
    return 0


def check(top, main, head):
    if git("status", "--porcelain").stdout.strip():
        raise Stop("コミットしていない変更があります。HEAD と作業ツリーが一致しません")
    rec = subprocess.run([str(TOOLS / "check-records.sh")], capture_output=True, text=True)
    if rec.returncode != 0:
        raise Stop(rec.stderr.strip() or rec.stdout.strip())
    origin_main = git("rev-parse", "--verify", "-q", "origin/main^{commit}").stdout.strip()
    if not origin_main:
        raise Stop("origin/main を解決できません")

    by_head = defaultdict(list)
    for r in all_replies():
        by_head[r.head].append(r)
    chain = find_chain(head, by_head, origin_main)
    if chain is None:
        raise Stop(f"HEAD {head[:7]} を範囲の終わりとし、1 回目（base が origin/main の祖先）までつながるレビュアーの返答がありません。"
                   "返答に「範囲: {base の 40 桁の SHA}..{head の 40 桁の SHA}」の行があるか、2 回目以降の base が前の回の HEAD かを確かめてください"
                   + truncated_hint())

    problems = []
    seq = []
    for i, rnd in enumerate(chain):
        kinds = {r.kind for r in rnd["replies"]}
        need = ["code-reviewer", "performance-reviewer"] if i == 0 else ["code-reviewer"]
        label = f"{i + 1} 回目（{rnd['base'][:7]}..{rnd['head'][:7]}）"
        problems += [f"{label}に {k} の返答がありません" + truncated_hint() for k in need if k not in kinds]
        seq += rnd["replies"]
    for r in seq:
        if not r.readable:
            problems.append(f"{r.kind} の返答が読めません（指摘なし、形式どおりの指摘、判定のどれもない）: {r.log}")

        problems += [f"{r.kind} の返答に、形式の崩れた止める指摘の見出しがあります: {b}" for b in r.broken]

    listed = []
    for i, r in enumerate(seq):
        for f in r.findings:
            where = shorten(f["rest"].split()[0] if f["rest"].split() else "", top, main)
            title = f"[{f['id']}] {f['sev']} {where}".strip()
            if f["sev"] in BLOCKING[r.kind]:
                later = [v for rr in seq[i + 1:] if rr.kind == r.kind for v in rr.verdicts if v["id"] == f["id"]]
                if not later:
                    problems.append(f"{title}: 止める指摘に、後の回の {r.kind} の判定（解決済み・取り下げ）がありません")
                elif later[-1]["word"] == "未解決":
                    problems.append(f"{title}: {r.kind} の最後の判定が未解決です")
                elif later[-1]["word"] == "取り下げ" and not re.search(r"[\w./\-]:\d+", later[-1]["rest"]):
                    problems.append(f"{title}: 取り下げに根拠の path:line がありません")
                continue
            m = SORTING.search("\n".join(f["block"]))
            if not m:
                problems.append(f"{title}: 止めない指摘に「振り分け: issue|drop|local」の行がありません")
            elif (m.group(1) == "local") != (r.kind == "security-reviewer"):
                problems.append(f"{title}: 振り分け {m.group(1)} は {r.kind} には使えません（security は local だけ、ほかは issue か drop）")
            else:
                gist = next((b.split(":", 1)[-1].split("：", 1)[-1].strip() for b in f["block"] if re.match(r"問題\s*[:：]", b)), f["rest"])
                reason = m.group(2).strip().strip("（）() :：")
                listed.append(f"- [{f['id']}] {m.group(1)} {where} {shorten(gist, top, main)[:100]}" + (f"（{reason}）" if reason else ""))
    if problems:
        raise Stop("\n" + "\n".join(f"- {p}" for p in problems))

    out = [f"判定: 合格（review-pass.py）", f"範囲: {chain[0]['base'][:7]}..{head[:7]}", rec.stdout.strip()]
    out.append("止めない指摘（報告のみ）:" + ("" if listed else " なし"))
    return "\n".join(out + listed) + "\n"


if __name__ == "__main__":
    sys.exit(run())
