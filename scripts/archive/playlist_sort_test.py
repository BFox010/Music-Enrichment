"""Was each v1 mood playlist built by sorting on a Spotify feature? (plan Appendix D)

A sort-and-cut on feature f fills the top-N tracks by f almost entirely with
members. Reads the gitignored inputs/existing_audit.csv and inputs/exportify.csv.
"""
import csv, os, sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))
os.chdir(REPO_ROOT)
from pipeline.normalize import join_key, normalize_artist

feats = {}
with open("inputs/exportify.csv", encoding="utf-8-sig", newline="") as fh:
    for r in csv.DictReader(fh):
        first = r["Artist Name(s)"].split(";")[0].split(",")[0]
        try:
            v = {k: float(r[c]) for k, c in [("tempo","Tempo"),("energy","Energy"),("valence","Valence"),("dance","Danceability"),("loud","Loudness"),("acoustic","Acousticness")]}
        except ValueError:
            continue
        feats[join_key(first, r["Track Name"])] = v
        feats.setdefault(join_key(r["Artist Name(s)"], r["Track Name"]), v)

rows = []
with open("inputs/existing_audit.csv", encoding="utf-8-sig", newline="") as fh:
    for r in csv.DictReader(fh):
        k = join_key(r["artist"], r["track"])
        if k not in feats:
            k = join_key(r["artist"].split(",")[0].split(" & ")[0], r["track"])
        if k in feats:
            rows.append((set(t.strip() for t in r["mood_tags"].split(",") if t.strip()), feats[k]))
print(f"audit rows with Spotify features: {len(rows)} of 1324")

def auc(pos, neg):
    allv = sorted([(v,1) for v in pos]+[(v,0) for v in neg])
    # rank-sum with ties averaged
    ranks = {}; i = 0
    while i < len(allv):
        j = i
        while j < len(allv) and allv[j][0] == allv[i][0]: j += 1
        for t in range(i, j): ranks.setdefault(t, (i+j+1)/2)
        i = j
    rs = sum(ranks[t] for t,(v,l) in enumerate(allv) if l)
    n1, n0 = len(pos), len(neg)
    return (rs - n1*(n1+1)/2) / (n1*n0)

moods = sorted({m for s,_ in rows for m in s})
print(f"{'mood':11} {'n':>4}  best feature   AUC   | tempo p10/p50/p90 members")
for m in moods:
    pos = [f for s,f in rows if m in s]; neg = [f for s,f in rows if m not in s]
    best = max(((abs(auc([p[k] for p in pos],[q[k] for q in neg])-0.5)+0.5, k, auc([p[k] for p in pos],[q[k] for q in neg])) for k in pos[0]), key=lambda x:x[0])
    t = sorted(p["tempo"] for p in pos)
    q = lambda a: t[int(a*(len(t)-1))]
    print(f"{m:11} {len(pos):4}  {best[1]:9} {best[0]:.2f} ({'high' if best[2]>.5 else 'low'}) | {q(.1):5.0f} {q(.5):5.0f} {q(.9):5.0f}")

fast = [f for s,f in rows if "Fast" in s]; slow = [f for s,f in rows if "Slow" in s]
both = [f for s,f in rows if {"Fast","Slow"} <= s]
print(f"\nFast members under 100 BPM: {sum(f['tempo']<100 for f in fast)}/{len(fast)}")
print(f"Slow members over 130 BPM: {sum(f['tempo']>130 for f in slow)}/{len(slow)}")
print(f"In both Fast and Slow: {len(both)}; their Spotify tempo p10/p50/p90:",
      [round(sorted(f['tempo'] for f in both)[int(a*(len(both)-1))]) for a in (.1,.5,.9)])
hv = [s for s,f in rows if f["valence"] > 0.6]
print(f"valence>0.6 tracks in Dark/Sad/Heartbreak/Moody: {sum(bool(s & {'Dark','Sad','Heartbreak','Moody'}) for s in hv)}/{len(hv)}")

print("\nSort-and-cut test: take the top-|M| audit tracks by the best feature.")
print("A pure sort fills them ~100% with members; hand curation leaves many non-members.")
for m, k, hi in [("Dance","dance",1),("Hype","energy",1),("Sad","energy",0),("Dark","valence",0),
                 ("Sunny","valence",1),("Uplifting","valence",1),("Happy","valence",1),
                 ("Groove","dance",1),("Fast","tempo",1),("Slow","tempo",0)]:
    pool = sorted(rows, key=lambda r: r[1][k], reverse=bool(hi))
    n = sum(m in s for s,_ in rows)
    top = pool[:n]
    hit = sum(m in s for s,_ in top)
    cut = top[-1][1][k]
    outside = sum(m in s for s,f in pool[n:])
    print(f"{m:10} by {k:8}: top-{n:<3} holds {hit/n:4.0%} members; {outside} members sit past the cut ({cut:.2f})")
