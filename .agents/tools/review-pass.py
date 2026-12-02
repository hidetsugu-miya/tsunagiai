#!/usr/bin/env python3
"""レビューの合格確認（.agents/rules/review.md）。リードが引数なしで呼ぶ。

レビュアー（code-reviewer、performance-reviewer、security-reviewer）の返答をサブエージェントのログから自分で探して読み、止める指摘が残っていないかを決まった処理で確かめる。
すべて通れば HEAD の合格記録を record-review.sh で書き、止めない指摘と振り分けの一覧を標準出力に出す。止めたときは理由を標準エラーに出して exit 1。
どのログを読むか: 最初の依頼文にこのワークツリーの絶対パスがあり、開始時刻が origin/main..HEAD の最古のコミットの committer 時刻以降のレビュアーのログ。1 つのログの、範囲の行を持つ発話はすべて時刻順の返答として読む。
確かめること:
- 作業ツリーが clean で、check-records.sh（CI と E2E の記録か免除）が通る。
- 使えない返答（範囲の行がない・2 種類ある・40 桁の SHA の組でない、未完了、空、Antigravity で切れている、読めない、「問題:」の数と見出しの数が違う、「指摘なし」と見出しが両方ある、形の崩れた止める指摘）は黙って捨てず止める。
  同じ種類のより新しい使える返答が、1 回目の全体の範囲であるか、head のコミット時刻が使えないログの開始時刻以前（同じ HEAD での起動し直し）であれば、止めない。
- HEAD を範囲の終わりとする返答の列（「範囲: {base の 40 桁の SHA}..{head の 40 桁の SHA}」の行）が、1 回目（base が origin/main の祖先）までつながる。2 回目以降の base は前の回の HEAD。base と head が同じ回（コードを変えずに指摘だけ見直す回）も許す。同じ head の返答は base が違っても、その回の返答に入れる。
- 1 回目は code-reviewer と performance-reviewer、2 回目以降の各回は code-reviewer の返答がある。数えない回（origin/main..HEAD のコミットを head とする、連なりの外の返答）で止める指摘を出した種類は、1 回目にも返答がある。
- 止める重大度（Critical と High）の指摘ごとに、後の回の同じ種類のレビュアーの返答に「[ID] 解決済み」「[ID] 取り下げ（誤検知。path:line つき）」「[ID] 格下げ（path:line と振り分けつき）」のどれかが最後の判定としてある。未解決と、知らない ID への未解決は止める。同じ種類の止める指摘の ID が別の指摘で重なったら止める。
- 止めない指摘と格下げは「振り分け: issue|drop|local」を持つ（security は local だけ、ほかは issue か drop）。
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
from functools import lru_cache
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
# 止める重大度。これ以外は止めない指摘。
# code と performance の定義に Critical はないが、書かれたら止める側に倒す。
BLOCKING = {
    "code-reviewer": {"Critical", "High"},
    "performance-reviewer": {"Critical", "High"},
    "security-reviewer": {"Critical", "High"},
}

SEV = "Critical|High|Medium|Low"
ID = r"[A-Z]+\d*-\d+"
RANGE_LINE = re.compile(r"^範囲\s*[:：]")
RANGE = re.compile(r"^範囲\s*[:：]\s*([0-9a-f]{40})\s*\.\.\s*([0-9a-f]{40})$")
HEADING = re.compile(rf"^\[({ID})\]\s*[:：]?\s*({SEV})\b(.*)$")
# 「[R-1] 重大度: High path:1」の形
HEADING_SEV = re.compile(rf"^\[({ID})\]\s*[:：]?(.*?)重大度\s*[:：]\s*({SEV})\b(.*)$")
BRACKET_ID = re.compile(rf"^\[({ID})\](.*)$")
SEV_LINE = re.compile(rf"^重大度\s*[:：]\s*({SEV})\b")
# 見出しの形が崩れた止める指摘（「R-1 (High)」「[R-1]（High）」など）。読み落とさないよう止める。
BROKEN = re.compile(r"^\[?[A-Z]+\d*-\d+\]?[\s:：()（）\[\]|—-]{1,5}(Critical|High)\b")
VERDICT = re.compile(rf"^\[({ID})\]\s*[:：]?\s*(解決済み|取り下げ|格下げ|未解決)(.*)$")
PROBLEM = re.compile(r"^問題\s*[:：]")
SORTING = re.compile(r"振り分け\s*[:：]\s*(issue|drop|local)\b(.*)")
LOCATION = re.compile(r"[\w./\-]:\d+")
# Antigravity のログは長い道具の引数を「<truncated N bytes>」で切る。切れた返答は読まない（指摘を落とすおそれがある）。
TRUNCATED_MARK = re.compile(r"<truncated \d+ bytes>")


class Stop(Exception):
    pass


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True)


@lru_cache(maxsize=None)
def is_commit(sha):
    return git("cat-file", "-e", sha + "^{commit}").returncode == 0


@lru_cache(maxsize=None)
def is_ancestor(a, b):
    return git("merge-base", "--is-ancestor", a, b).returncode == 0


@lru_cache(maxsize=None)
def commit_time(sha):
    out = git("log", "-1", "--format=%ct", sha).stdout.strip()
    return float(out) if out else float("inf")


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


def jloads(line):
    try:
        return json.loads(line)
    except ValueError:
        return None


def clean(raw):
    """装飾（** と backtick、行頭の箇条書き・引用・見出し・番号、【】）は読める程度に落とす。"""
    s = raw.strip().replace("**", "").replace("`", "").replace("【", "[").replace("】", "]")
    s = re.sub(r"^[\s>#*\-•]+", "", s)
    s = re.sub(r"^\d+[.)．]\s*", "", s)
    return re.sub(r"^[\s>#*\-•]+", "", s)


def has_range_line(text):
    return any(RANGE.match(re.sub(r"[\s。.、,;；)）]+$", "", clean(x))) for x in text.split("\n"))


class Reply:
    """返答 1 つ（ログの 1 つの発話）。defects が空でなければ使えない返答で、log と start（ログの開始時刻）だけが意味を持つこともある。"""

    def __init__(self, kind, log, start, text=None, stamp=None, defects=(), require_range=True):
        self.kind, self.log, self.start = kind, log, start
        self.text = text or ""
        self.stamp = start if stamp is None else stamp
        self.defects = list(defects)
        self.base = self.head = None
        self.findings, self.verdicts, self.broken, self.no_finding = [], [], [], False
        if text is not None:
            self.parse(require_range)

    def parse(self, require_range):
        valid, invalid, cur, n_problem = set(), [], None, 0
        lines = [clean(x) for x in self.text.split("\n")]
        for i, s in enumerate(lines):
            if RANGE_LINE.match(s):
                m = RANGE.match(re.sub(r"[\s。.、,;；)）]+$", "", s))
                if m:
                    valid.add((m.group(1), m.group(2)))
                else:
                    invalid.append(s[:80])
                cur = None
                continue
            if PROBLEM.match(s):
                n_problem += 1
            if m := HEADING.match(s):
                cur = {"id": m.group(1), "sev": m.group(2), "rest": m.group(3).strip(), "block": [s]}
                self.findings.append(cur)
            elif m := HEADING_SEV.match(s):
                cur = {"id": m.group(1), "sev": m.group(3), "rest": (m.group(2) + m.group(4)).strip(), "block": [s]}
                self.findings.append(cur)
            elif m := VERDICT.match(s):
                self.verdicts.append({"id": m.group(1), "word": m.group(2), "rest": m.group(3)})
                cur = None
            elif (m := BRACKET_ID.match(s)) and any(SEV_LINE.match(x) for x in lines[i + 1:i + 3]):
                sev = next(SEV_LINE.match(x).group(1) for x in lines[i + 1:i + 3] if SEV_LINE.match(x))
                cur = {"id": m.group(1), "sev": sev, "rest": m.group(2).strip(), "block": [s]}
                self.findings.append(cur)
            elif BROKEN.match(s):
                self.broken.append(s[:100])
                cur = None
            elif s.startswith("指摘なし"):
                self.no_finding = True
                cur = None
            elif cur is not None:
                cur["block"].append(s)
        if len(valid) == 1 and not invalid:
            self.base, self.head = next(iter(valid))
        d = self.defects
        d += [f"範囲の行が 40 桁の SHA の組ではありません: {x}" for x in invalid]
        if len(valid) > 1:
            d.append("範囲の行が 2 種類あります")
        if not valid and not invalid and require_range:
            d.append("範囲の行がありません")
        if not (self.no_finding or self.findings or self.verdicts):
            d.append("指摘なし・形式どおりの指摘・判定のどれも読めません")
        d += [f"形式の崩れた止める指摘の見出しがあります: {x}" for x in self.broken]
        if n_problem != len(self.findings):
            d.append(f"「問題:」の行が {n_problem} 行、読めた見出しが {len(self.findings)} 個で、数が合いません")
        if self.no_finding and self.findings:
            d.append("「指摘なし」と指摘の見出しが両方あります")


def scoped(prompt, start, top, t0):
    """最初の依頼文にこのワークツリーの絶対パスがあり、開始時刻が origin/main..HEAD の最古のコミット以降のログか。"""
    return bool(re.search(re.escape(str(top)) + r"(?![\w.\-])", prompt or "")) and start >= t0


def claude_replies(root, top, t0):
    for log in glob.glob(f"{root}/projects/*/*/subagents/agent-*.jsonl"):
        try:
            meta = json.loads(Path(log[: -len(".jsonl")] + ".meta.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        kind = meta.get("agentType")
        if kind not in BLOCKING:
            continue
        lines = read_lines(log)
        start, prompt = 0.0, None
        for line in lines[:20]:
            e = jloads(line) or {}
            start = start or stamp_of(e.get("timestamp"))
            if e.get("type") == "user" and prompt is None:
                c = (e.get("message") or {}).get("content")
                prompt = c if isinstance(c, str) else " ".join(b.get("text", "") for b in c or [] if isinstance(b, dict))
        if not scoped(prompt, start, top, t0):
            continue
        yield from claude_log_replies(kind, log, [e for e in map(jloads, lines) if e], start, meta.get("finished") is False)


def claude_log_replies(kind, log, rows, start, unfinished):
    """assistant の発話（同じ message.id の連続した行は束ねる）を時刻順に読む。API エラーと <synthetic> は返答にしない。最後の発話は範囲の行を要り、途中の発話は範囲の行があるものだけを返答にする。"""
    if unfinished:
        return [Reply(kind, log, start, defects=["meta.json の finished が false で、未完了です"])]
    groups = []
    for e in rows:
        m = e.get("message") or {}
        if e.get("type") != "assistant" or e.get("isApiErrorMessage") or m.get("model") == "<synthetic>":
            continue
        content = m.get("content")
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else (content or [])
        tool = m.get("stop_reason") == "tool_use" or any(b.get("type") == "tool_use" for b in blocks)
        texts = [b.get("text", "") for b in blocks if b.get("type") == "text"]
        if groups and m.get("id") is not None and groups[-1]["id"] == m.get("id"):
            g = groups[-1]
            g["texts"] += texts
            g["tool"] = g["tool"] or tool
            g["stamp"] = stamp_of(e.get("timestamp"))
        else:
            groups.append({"id": m.get("id"), "texts": texts, "tool": tool, "stamp": stamp_of(e.get("timestamp"))})
    if not groups:
        return [Reply(kind, log, start, defects=["返答がありません"])]
    if groups[-1]["tool"]:
        return [Reply(kind, log, start, defects=["道具の呼び出しで終わっていて、未完了です"])]
    out = []
    for g in groups:
        text = "\n".join(g["texts"]).strip()
        final = g is groups[-1]
        if final and not text:
            out.append(Reply(kind, log, start, defects=["最後の発話が空です"]))
        elif text and (final or has_range_line(text)):
            out.append(Reply(kind, log, start, text, g["stamp"], require_range=final))
    return out


def agy_replies(root, top, t0):
    """Antigravity のサブエージェントは step 0 の SYSTEM_MESSAGE の依頼文でレビュアーの種類が分かり、返答は send_message の呼び出しの Message にある。"""
    head = re.compile(r"\[Message\] timestamp=\S+ sender=\S+ priority=\S+ content=(?:You are|あなたは)\s*`?((?:code|performance|security)-reviewer)\b")
    for log in glob.glob(f"{root}/*/.system_generated/logs/transcript.jsonl"):
        lines = read_lines(log)
        first = jloads(lines[0]) if lines else None
        if not first or first.get("type") != "SYSTEM_MESSAGE":
            continue
        content = first.get("content") or ""
        start = stamp_of(first.get("created_at"))
        m = head.search(content)
        if not m or not scoped(content, start, top, t0):
            continue
        kind, msgs, truncated = m.group(1), [], False
        for line in lines[1:]:
            if "send_message" not in line:
                continue
            e = jloads(line) or {}
            for c in e.get("tool_calls") or []:
                msg = (c.get("args") or {}).get("Message") if c.get("name") == "send_message" else None
                if not isinstance(msg, str):
                    continue
                if TRUNCATED_MARK.search(msg):
                    truncated = True
                    continue
                try:
                    decoded = json.loads(msg, strict=False)
                    msg = decoded if isinstance(decoded, str) else msg
                except ValueError:
                    pass
                msgs.append((msg.strip(), stamp_of(e.get("created_at"))))
        if truncated:
            yield Reply(kind, log, start, defects=["Antigravity のログで切れている返答があります"])
        elif not msgs:
            yield Reply(kind, log, start, defects=["send_message による返答がありません"])
        for i, (text, stamp) in enumerate(msgs):
            final = i == len(msgs) - 1 and not truncated
            if text and (final or has_range_line(text)):
                yield Reply(kind, log, start, text, stamp, require_range=final)


def all_replies(top, t0):
    root = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    agy = os.environ.get("TSUNAGIAI_AGY_BRAIN_DIR") or os.path.expanduser("~/.gemini/antigravity-cli/brain")
    replies = [*claude_replies(root, top, t0), *agy_replies(agy, top, t0)]
    for r in replies:
        if not r.defects and not (is_commit(r.base) and is_commit(r.head)):
            r.defects.append("範囲のコミットがこのリポジトリにありません")
    return replies


def excused(d, usable, origin_main):
    """使えない返答 d は、同じ種類のより新しい使える返答が、1 回目の全体の範囲であるか、head のコミット時刻が d のログの開始時刻以前（同じ HEAD での起動し直し）であれば、止めない。"""
    return any(
        v.kind == d.kind and v.start > d.start
        and ((is_ancestor(v.base, origin_main) and is_ancestor(v.base, v.head)) or commit_time(v.head) <= d.start)
        for v in usable)


def find_chain(head, by_head, origin_main):
    """head を範囲の終わりとする回から 1 回目までの、回の列（古い順）。つながらなければ None。同じ head の返答は、base が違っても、その回の返答に入れる。"""
    replies = by_head.get(head, [])
    keys = sorted({r.base for r in replies if r.base != head},
                  key=lambda b: -max(r.stamp for r in replies if r.base == b))
    for base in keys:
        if not is_ancestor(base, head):
            continue
        rounds = [] if is_ancestor(base, origin_main) else find_chain(base, by_head, origin_main)
        if rounds is None:
            continue
        return [*rounds, {"base": base, "head": head, "replies": sorted(replies, key=lambda r: r.stamp)}]
    return None


def shorten(text, top, main):
    text = text.replace(str(top) + "/", "").replace(str(main) + "/", "")
    return re.sub(r"/\S*?/\.claude/worktrees/[^/\s]+/", "", text)


def sorting_problem(kind, word):
    if (word == "local") != (kind == "security-reviewer"):
        return f"振り分け {word} は {kind} には使えません（security は local だけ、ほかは issue か drop）"
    return None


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
    times = git("log", "--format=%ct", "origin/main..HEAD").stdout.split()
    t0 = float(min(times)) if times else commit_time(head)

    replies = all_replies(top, t0)
    usable = [r for r in replies if not r.defects]
    problems = [f"{r.kind} の返答が使えません（{'、'.join(r.defects)}）: {r.log}"
                for r in replies if r.defects and not excused(r, usable, origin_main)]
    by_head = defaultdict(list)
    for r in usable:
        by_head[r.head].append(r)
    chain = find_chain(head, by_head, origin_main)
    if chain is None:
        raise Stop("\n" + "\n".join(f"- {p}" for p in [
            f"HEAD {head[:7]} を範囲の終わりとし、1 回目（base が origin/main の祖先）までつながるレビュアーの返答がありません。"
            "返答に「範囲: {base の 40 桁の SHA}..{head の 40 桁の SHA}」の行があるか、依頼文にこのワークツリーの絶対パスがあるか、"
            "2 回目以降の base が前の回の HEAD かを確かめてください", *problems]))

    seq = [r for rnd in chain for r in rnd["replies"]]
    # 数えない回（origin/main..HEAD のコミットを head とする、連なりの外の返答）で止める指摘を出した種類は、1 回目にも返答が要る。
    in_chain = {id(r) for r in seq}
    in_range = set(git("rev-list", "origin/main..HEAD").stdout.split())
    uncounted = {}
    for r in usable:
        if id(r) not in in_chain and r.head in in_range:
            for f in r.findings:
                if f["sev"] in BLOCKING[r.kind]:
                    uncounted.setdefault(r.kind, f"[{f['id']}] {f['sev']}")
    for i, rnd in enumerate(chain):
        covered = {r.kind for r in rnd["replies"]
                   if r.base in (rnd["base"], rnd["head"]) or (i == 0 and is_ancestor(r.base, origin_main) and is_ancestor(r.base, rnd["head"]))}
        need = {"code-reviewer", "performance-reviewer", *uncounted} if i == 0 else {"code-reviewer"}
        label = f"{i + 1} 回目（{rnd['base'][:7]}..{rnd['head'][:7]}）"
        for k in sorted(need - covered):
            why = f"（数えない回の {k} が止める指摘 {uncounted[k]} を出しています）" if k in uncounted else ""
            problems.append(f"{label}に {k} の返答がありません{why}")

    # 同じ種類の止める指摘の ID が、別の指摘（path か見出しが違う）で重なっていないか。
    ids = defaultdict(set)
    for r in seq:
        for f in r.findings:
            if f["sev"] in BLOCKING[r.kind]:
                path = shorten(f["rest"].split()[0], top, main).split(":")[0] if f["rest"].split() else ""
                ids[(r.kind, f["id"])].add((path, shorten(f["block"][0], top, main)))
    problems += [f"[{i}] が {k} の別の止める指摘に重なっています: {sorted(v)}" for (k, i), v in ids.items() if len(v) > 1]

    listed = []
    for i, r in enumerate(seq):
        for v in r.verdicts:
            if v["word"] == "未解決" and not any(f["id"] == v["id"] for rr in seq[:i] if rr.kind == r.kind for f in rr.findings):
                problems.append(f"[{v['id']}] 未解決: 知らない ID です（前の回の {r.kind} の返答に、この ID の指摘がありません）")
        for f in r.findings:
            where = shorten(f["rest"].split()[0] if f["rest"].split() else "", top, main)
            title = f"[{f['id']}] {f['sev']} {where}".strip()
            if f["sev"] in BLOCKING[r.kind]:
                later = [v for rr in seq[i + 1:] if rr.kind == r.kind for v in rr.verdicts if v["id"] == f["id"]]
                if not later:
                    problems.append(f"{title}: 止める指摘に、後の回の {r.kind} の判定（解決済み・取り下げ・格下げ）がありません")
                    continue
                last = later[-1]
                if last["word"] == "未解決":
                    problems.append(f"{title}: {r.kind} の最後の判定が未解決です")
                elif last["word"] == "取り下げ" and not LOCATION.search(last["rest"]):
                    problems.append(f"{title}: 取り下げに根拠の path:line がありません")
                elif last["word"] == "格下げ":
                    m = SORTING.search(last["rest"])
                    if not LOCATION.search(last["rest"]) or not m:
                        problems.append(f"{title}: 格下げに根拠の path:line と「振り分け: issue|drop|local」がありません")
                    elif bad := sorting_problem(r.kind, m.group(1)):
                        problems.append(f"{title}: {bad}")
                    else:
                        body = last["rest"][:m.start()].strip()
                        listed.append(f"- [{f['id']}] {m.group(1)} {shorten(body, top, main)[:100]}（格下げ）")
                continue
            m = SORTING.search("\n".join(f["block"]))
            if not m:
                problems.append(f"{title}: 止めない指摘に「振り分け: issue|drop|local」の行がありません")
            elif bad := sorting_problem(r.kind, m.group(1)):
                problems.append(f"{title}: {bad}")
            else:
                gist = next((b.split(":", 1)[-1].split("：", 1)[-1].strip() for b in f["block"] if PROBLEM.match(b)), f["rest"])
                reason = m.group(2).strip().strip("（）() :：")
                listed.append(f"- [{f['id']}] {m.group(1)} {where} {shorten(gist, top, main)[:100]}" + (f"（{reason}）" if reason else ""))
    if problems:
        raise Stop("\n" + "\n".join(f"- {p}" for p in problems))

    out = ["判定: 合格（review-pass.py）", f"範囲: {chain[0]['base'][:7]}..{head[:7]}", rec.stdout.strip()]
    out.append("止めない指摘（報告のみ）:" + ("" if listed else " なし"))
    return "\n".join(out + listed) + "\n"


if __name__ == "__main__":
    sys.exit(run())
