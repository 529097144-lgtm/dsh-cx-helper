# -*- coding: utf-8 -*-
"""带自纠错的章节测验：LLM 先答，提交后读 ✓/✗，再改错题重提。"""
import time

import quiz_web


def read_marks(page):
    """返回 [(题号, 是否正确), ...]，从 review 页的 i.fr.dui / i.fr.cuo 读。"""
    return page.eval(quiz_web.js("""
    const qs = Array.from(DOC.querySelectorAll('.TiMu'));
    return qs.map(function(q, i){
      const dui = q.querySelector('i.fr.dui');
      const cuo = q.querySelector('i.fr.cuo');
      return {idx: i, ok: !!dui, wrong: !!cuo};
    });
    """))


def page_state_text(page):
    try:
        return page.eval("""
        (() => {
          try {
            const l1 = document.getElementById('iframe');
            const l2 = l1.contentDocument.querySelector('iframe');
            const l3 = l2.contentDocument.querySelector('iframe');
            return (l3.contentDocument.body.innerText||'').slice(0, 600);
          } catch(e) { return ''; }
        })()
        """) or ""
    except Exception:
        return ""


def click_submit(page):
    """真实点击可见的 提交 按钮，再点确认弹窗的 确定。"""
    pos = page.eval("""
    (() => {
      const l1 = document.getElementById('iframe');
      const l2 = l1.contentDocument.querySelector('iframe');
      const l3 = l2.contentDocument.querySelector('iframe');
      const d = l3.contentDocument;
      const cands = Array.from(d.querySelectorAll('a')).filter(function(el){
        const t = (el.innerText||'').trim();
        const r = el.getBoundingClientRect();
        return t === '提交' && r.width > 0 && r.height > 0;
      });
      if (!cands.length) return null;
      const el = cands[cands.length-1];
      el.scrollIntoView({block:'center'});
      const r1 = l1.getBoundingClientRect(), r2 = l2.getBoundingClientRect(), r3 = l3.getBoundingClientRect();
      const rr = el.getBoundingClientRect();
      return {x: r1.x+r2.x+r3.x+rr.x+rr.width/2, y: r1.y+r2.y+r3.y+rr.y+rr.height/2};
    })()
    """)
    if not pos:
        return False
    quiz_web.real_click(page, pos["x"], pos["y"])
    time.sleep(1.8)
    # 确认弹窗
    for _ in range(3):
        conf = page.eval("""
        (() => {
          const l1 = document.getElementById('iframe');
          const l2 = l1.contentDocument.querySelector('iframe');
          const l3 = l2.contentDocument.querySelector('iframe');
          const d = l3.contentDocument;
          const cands = Array.from(d.querySelectorAll('a')).filter(function(el){
            const t = (el.innerText||'').trim();
            const r = el.getBoundingClientRect();
            return t === '确定' && r.width > 0 && r.height > 0;
          });
          if (!cands.length) return null;
          const el = cands[cands.length-1];
          const r1 = l1.getBoundingClientRect(), r2 = l2.getBoundingClientRect(), r3 = l3.getBoundingClientRect();
          const rr = el.getBoundingClientRect();
          return {x: r1.x+r2.x+r3.x+rr.x+rr.width/2, y: r1.y+r2.y+r3.y+rr.y+rr.height/2};
        })()
        """)
        if not conf:
            break
        quiz_web.real_click(page, conf["x"], conf["y"])
        time.sleep(1.5)
    return True


_TRIES = {}


def _combo_seq(n):
    """n 个选项的所有非空组合，按选项个数从多到少。"""
    import itertools
    out = []
    for k in range(n, 0, -1):
        for comb in itertools.combinations(range(n), k):
            out.append(list(comb))
    return out


def adjust_wrong(page, questions, marks):
    """按 ✓/✗ 改错题：判断翻转；单选换下一个选项；多选按组合表轮换。"""
    changed = 0
    for m in marks:
        if m["ok"]:
            continue
        q = questions[m["idx"]]
        opts = q["opts"]
        if not opts:
            continue
        key = q["idx"]
        _TRIES[key] = _TRIES.get(key, 0) + 1
        tries = _TRIES[key]
        if all(o["type"] == "radio" and o["label"] in ("对", "错") for o in opts):
            cur = [o["label"] for o in opts if o["checked"]]
            target = [o for o in opts if o["label"] not in cur]
            if target:
                quiz_web.click_option_real(page, q["idx"], target[0]["j"])
                changed += 1
            continue
        if opts[0]["type"] == "checkbox":
            n = len(opts)
            combos = _combo_seq(n)
            idx = tries % len(combos)
            want = set(combos[idx])
            for j, o in enumerate(opts):
                should = j in want
                if o["checked"] != should:
                    quiz_web.click_option_real(page, q["idx"], o["j"])
                    changed += 1
            continue
        # 单选：轮换到下一个选项
        cur = [o["j"] for o in opts if o["checked"]]
        n = len(opts)
        nxt = ((cur[0] + 1) if cur else 0) % n
        quiz_web.click_option_real(page, q["idx"], nxt)
        changed += 1
    return changed


def do_quiz_smart(page, tag="", max_attempts=3, log=None):
    """返回 (ok, score, note)。ok=已完成/通过。"""
    log = log or (lambda m: None)
    for attempt in range(max_attempts):
        if attempt == 0:
            ok, info = quiz_web.solve_quiz(page, tag=f"{tag}_a{attempt}")
            if not ok:
                return False, None, f"solve failed: {info}"
        else:
            dismiss_modal(page)
            time.sleep(0.8)
            qs = quiz_web.get_questions(page)
            marks = read_marks(page)
            if not marks:
                return False, None, "no marks after attempt"
            n = adjust_wrong(page, qs, marks)
            log(f"{tag} 第{attempt+1}次：按对错标记调整了 {n} 个选项")
            time.sleep(0.8)
        if not click_submit(page):
            return False, None, "no submit button"
        time.sleep(4)
        text = page_state_text(page)
        if "已完成" in text:
            return True, None, "已完成"
        if "未达到及格线" in text or "请重做" in text:
            log(f"{tag} 第{attempt+1}次未通过，准备改错题")
            dismiss_modal(page)
            time.sleep(1)
            continue
        return True, None, "submitted"
    return False, None, "attempts exhausted"


def dismiss_modal(page):
    """关掉“未达到及格线，请重做”弹窗（点确定）。"""
    for _ in range(2):
        txt = page_state_text(page)
        if "未达到及格线" not in txt and "请重做" not in txt:
            return False
        p2 = page.eval("""
        (() => {
          try {
            const l1 = document.getElementById('iframe');
            const l2 = l1.contentDocument.querySelector('iframe');
            const l3 = l2.contentDocument.querySelector('iframe');
            const d = l3.contentDocument;
            const cands = Array.from(d.querySelectorAll('a')).filter(function(el){
              const t = (el.innerText||'').trim();
              const r = el.getBoundingClientRect();
              return t === '确定' && r.width > 0 && r.height > 0;
            });
            if (!cands.length) return null;
            const el = cands[cands.length-1];
            const r1 = l1.getBoundingClientRect(), r2 = l2.getBoundingClientRect(), r3 = l3.getBoundingClientRect();
            const rr = el.getBoundingClientRect();
            return {x: r1.x+r2.x+r3.x+rr.x+rr.width/2, y: r1.y+r2.y+r3.y+rr.y+rr.height/2};
          } catch(e) { return null; }
        })()
        """)
        if not p2:
            return False
        quiz_web.real_click(page, p2["x"], p2["y"])
        time.sleep(1.5)
    return True
