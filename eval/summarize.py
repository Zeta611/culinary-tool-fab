import json, os, statistics as st
from collections import Counter
from datetime import datetime
HERE = os.path.dirname(os.path.abspath(__file__))
runs = json.load(open(os.path.join(HERE, 'runs.json')))
steps = [json.loads(l) for l in open(os.path.join(HERE, 'steps.jsonl')) if l.strip()]
for s in steps:
    s['end'] = datetime.fromisoformat(s['t'].replace('Z', '+00:00')).timestamp() * 1000
for r in runs:
    w = [s for s in steps if r['t0'] <= s['end'] <= r['t1'] + 1500]
    r['calls'] = len(w); r['tokens'] = sum(s['tokens'] or 0 for s in w)
    r['wall'] = (max(s['end'] for s in w) - r['t0']) / 1000  # last model step = end of tool design
out = {}
for mode in ['full', '2.5d']:
    rs = [r for r in runs if r['mode'] == mode]
    kinds = Counter(k for r in rs for k in r['kinds'])
    tools = sum(len(r['kinds']) for r in rs)
    out[mode] = dict(
        dishes=len(rs), finished=sum(r['fin'] for r in rs),
        complete=sum(r['tooled'] == r['parts'] and r['finalW'] == 0 for r in rs),
        parts=sum(r['parts'] for r in rs), layered=sum(r['layered'] for r in rs),
        first_clean=sum(r['runs'][0] == 0 for r in rs),
        cad_runs_mean=st.mean(len(r['runs']) for r in rs), cad_runs_max=max(len(r['runs']) for r in rs),
        first_problems=sum(max(r['runs'][0], 0) for r in rs), final_problems=sum(r['finalW'] for r in rs),
        tools=tools, tools_per_part=tools / sum(r['parts'] for r in rs),
        kinds=dict(kinds), tools_clean=tools - sum(len(r['toolWarn']) for r in rs),
        tool_runs_mean=st.mean(x for r in rs for x in r['toolRuns']),
        max_tool_mm=max(r['maxTool'] for r in rs),
        wall_median=st.median(r['wall'] for r in rs), wall_min=min(r['wall'] for r in rs), wall_max=max(r['wall'] for r in rs),
        parts_sec_median=st.median(r['partsSec'] for r in rs),
        calls_mean=st.mean(r['calls'] for r in rs), tokens_median=st.median(r['tokens'] for r in rs),
        tokens_total=sum(r['tokens'] for r in rs))
json.dump({'by_mode': out, 'runs': runs}, open(os.path.join(HERE, 'summary.json'), 'w'), indent=1)
print(json.dumps(out, indent=1))
for r in runs: print(r['mode'], r['id'], r['parts'], r['runs'], len(r['kinds']), round(r['wall']), r['calls'], r['tokens'])
