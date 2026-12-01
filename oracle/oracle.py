#!/usr/bin/env python3
"""Independent check of Railhead results, standard library only. Every algorithm here is written differently from the engine."""
import heapq, itertools, json, math, sys

data = json.load(open(sys.argv[1]))
fails = 0


def check(name, ok, detail=""):
    global fails
    if not ok:
        fails += 1
        print("FAIL", name, detail)


# 1. Reachable states of the guarded commands: frozensets and a plain worklist.
def ev(x, s):
    k = x["k"]
    if k == "c":
        return x["v"]
    if k == "v":
        return x["n"] in s
    if k == "not":
        return not ev(x["x"], s)
    return (all if k == "and" else any)(ev(y, s) for y in x["xs"])


for m in data["systems"]:
    start = frozenset(m["init"])
    seen, work = {start}, [start]
    bad = {l: False for l in m["labels"]}
    while work:
        s = work.pop()
        for l, x in m["labels"].items():
            if ev(x, s):
                bad[l] = True
        for e in m["events"]:
            if ev(e["guard"], s):
                t = (s | {v for v, b in e["set"] if b}) - {v for v, b in e["set"] if not b}
                if t not in seen:
                    seen.add(t)
                    work.append(t)
    check(m["name"] + " states", len(seen) == m["states"], (len(seen), m["states"]))
    check(m["name"] + " reachable labels", bad == m["reached"], (bad, m["reached"]))
print("state spaces:", len(data["systems"]))

# 2. PESP by enumeration.
for i, q in enumerate(data["pesp"]):
    T, n = q["T"], q["n"]
    best = None
    for pi in itertools.product(range(T), repeat=n - 1):
        pi = (0,) + pi
        c = 0
        for a in q["acts"]:
            s = (pi[a["to"]] - pi[a["from"]] - a["lo"]) % T
            if s > a["hi"] - a["lo"]:
                break
            c += a["w"] * s
        else:
            best = c if best is None else min(best, c)
    check(f"pesp {i}", best == q["cost"], (best, q["cost"]))
print("periodic timetables:", len(data["pesp"]))

# 3. Max-plus eigenvalue: largest mean over simple cycles, by depth-first enumeration.
for i, q in enumerate(data["maxplus"]):
    A, n = q["a"], len(q["a"])
    best = -math.inf

    def walk(root, u, seen, w, k):
        global best
        for v in range(n):
            x = A[v][u]
            if x is None or v < root:
                continue
            if v == root:
                best = max(best, (w + x) / (k + 1))
            elif v not in seen:
                walk(root, v, seen | {v}, w + x, k + 1)

    for r in range(n):
        walk(r, r, {r}, 0, 0)
    check(f"maxplus {i}", abs(best - q["lambda"]) < 1e-9, (best, q["lambda"]))
print("cycle times:", len(data["maxplus"]))

# 4. Alternative graph: recompute by trying every order of trains on every resource pair with Bellman-Ford.
for i, q in enumerate(data["alt"]):
    ops = [(a, b, o) for a, j in enumerate(q["jobs"]) for b, o in enumerate(j["ops"])]
    idx = {(a, b): k for k, (a, b, _) in enumerate(ops)}
    base = [(idx[a, b], idx[a, b + 1], o["run"]) for a, b, o in ops if (a, b + 1) in idx]
    pairs = [(x, y) for x, y in itertools.combinations(range(len(ops)), 2) if ops[x][0] != ops[y][0] and set(ops[x][2]["resources"]) & set(ops[y][2]["resources"])]

    def arc(x, y):
        a, b, o = ops[x]
        return (idx[a, b + 1], y, o["clear"]) if (a, b + 1) in idx else (x, y, o["run"] + o["clear"])

    best = math.inf
    for bits in itertools.product((0, 1), repeat=len(pairs)):
        arcs = base + [arc(x, y) if z else arc(y, x) for z, (x, y) in zip(bits, pairs)]
        s = [o["release"] for _, _, o in ops]
        for _ in range(len(ops) + 1):
            moved = False
            for u, v, w in arcs:
                if s[u] + w > s[v]:
                    s[v] = s[u] + w
                    moved = True
            if not moved:
                break
        else:
            continue
        d = [max(0, s[k] - o["due"]) * o.get("weight", 1) for k, (_, _, o) in enumerate(ops) if o.get("due") is not None]
        best = min(best, max(d, default=0) if q["objective"] == "max" else sum(d))
    want = math.inf if q["value"] is None else q["value"]
    check(f"alternative graph {i}", best == want or abs(best - want) < 1e-6, (best, want))
print("rescheduling cases:", len(data["alt"]))

# 5. Jerk-limited stops by fine integration, optimal driving by forward simulation of the reported phases.
for q in data["stops"]:
    v, x, t, dt = q["v"], 0.0, 0.0, 2e-4
    while v > 0:
        a = min(q["b"], q["j"] * (t + dt / 2)) + q["base"]
        x += v * dt - a * dt * dt / 2
        v -= a * dt
        t += dt
    check("jerk stop", abs(x - q["distance"]) < 0.02 + 2e-4 * x, (x, q["distance"]))
print("braking distances:", len(data["stops"]))

for q in data["drives"]:
    tr = q["train"]
    M = tr["mass"] * (1 + tr["rotating"])
    g = 9.80665

    def adh(v):
        f = lambda z: 7.5 / (44 + 3.6 * z) + 0.161
        return tr["mu"] * f(v) / f(0)

    def effort(v):
        return min(tr["force"], tr["power"] / v if v > 0.1 else tr["force"], adh(v) * tr["adhesive"] * tr["mass"] * g)

    x, v, t, E, dt = 0.0, 0.0, 0.0, 0.0, 0.01
    for ph in q["phases"]:
        while x < ph["x1"] - 1e-9 and not (ph["mode"] == "brake" and v <= 0.01):
            r = tr["a"] + tr["b"] * v + tr["c"] * v * v
            if ph["mode"] == "power":
                f = effort(v)
            elif ph["mode"] == "cruise":
                f = r
            elif ph["mode"] == "coast":
                f = 0
            else:
                f = -tr["service"] * M
            a = (f - r) / M
            h = v * dt + a * dt * dt / 2
            if h <= 0:
                break
            if f > 0:
                E += f * h
            x += h
            v = max(0.0, v + a * dt)
            t += dt
    check("drive time", abs(t - q["time"]) < 0.004 * q["time"] + 0.5, (t, q["time"]))
    check("drive distance", abs(x - q["length"]) < 25, (x, q["length"]))
    check("drive energy", abs(E - q["energy"]) < 0.005 * q["energy"], (E, q["energy"]))
print("driving runs:", len(data["drives"]))

# 6. Crew: every legal duty by brute force, exact cover by memoised recursion.
for i, q in enumerate(data["crew"]):
    ts, R = q["tasks"], q["rules"]
    duties = {}

    def grow(seq, driving, stretch):
        mask = sum(1 << k for k in seq)
        c = R["fixed"] + R["perMinute"] * (ts[seq[-1]]["end"] - ts[seq[0]]["start"])
        duties[mask] = min(c, duties.get(mask, math.inf))
        a = ts[seq[-1]]
        for k, b in enumerate(ts):
            if b["from"] != a["to"] or b["start"] < a["end"] + R["change"]:
                continue
            d = b["end"] - b["start"]
            st = d if b["start"] - a["end"] >= R["breakLen"] else stretch + d
            if driving + d <= R["maxDriving"] and st <= R["maxStretch"] and b["end"] - ts[seq[0]]["start"] <= R["maxSpread"]:
                grow(seq + [k], driving + d, st)

    for k, b in enumerate(ts):
        d = b["end"] - b["start"]
        grow([k], d, d)
    full = (1 << len(ts)) - 1
    memo = {full: 0}

    def cover(s):
        if s not in memo:
            low = next(k for k in range(len(ts)) if not s >> k & 1)
            memo[s] = min(c + cover(s | m) for m, c in duties.items() if m >> low & 1)
        return memo[s]

    c = cover(0)
    check(f"crew {i}", q["lp"] <= c + 1e-6 and c <= q["cost"] + 1e-6 and (not q["proven"] or abs(c - q["cost"]) < 1e-6), (q["lp"], c, q["cost"]))
print("crew problems:", len(data["crew"]))

# 7. Journeys by label correcting over (stop, rides).
for i, q in enumerate(data["journeys"]):
    best = math.inf
    heap = [(q["at"], q["at"], "A", 0)]
    done = set()
    for w in q["walks"]:
        for a, b in ((w["a"], w["b"]), (w["b"], w["a"])):
            if a == "A":
                heapq.heappush(heap, (q["at"] + w["time"],) * 2 + (b, 0))
    while heap:
        t, ready, s, k = heapq.heappop(heap)
        if (s, k, ready) in done:
            continue
        done.add((s, k, ready))
        if s == "F":
            best = min(best, t)
        if k == 4:
            continue
        for sv in q["services"]:
            c = sv["calls"]
            for p in range(len(c)):
                if c[p]["stop"] == s and c[p]["dep"] >= ready:
                    for z in c[p + 1:]:
                        heapq.heappush(heap, (z["arr"], z["arr"] + (6 if z["stop"] == "C" else 3), z["stop"], k + 1))
                        for w in q["walks"]:
                            for a, b in ((w["a"], w["b"]), (w["b"], w["a"])):
                                if a == z["stop"]:
                                    heapq.heappush(heap, (z["arr"] + w["time"],) * 2 + (b, k + 1))
    check(f"journey {i}", best == (math.inf if q["arrive"] is None else q["arrive"]), (best, q["arrive"]))
print("journeys:", len(data["journeys"]))

# 8. Shunting by bidirectional-free plain breadth-first search on tuples.
for i, q in enumerate(data["yards"]):
    start = (tuple(map(tuple, q["start"])), ())
    goal = tuple(q["goal"]["order"])
    level, seen, depth, found = [start], {start}, 0, None
    while level and found is None:
        nxt = []
        for sid, head in level:
            if not head and sid[q["goal"]["siding"]] == goal:
                found = depth
                break
            for k, s in enumerate(sid):
                for c in range(1, len(s) + 1):
                    if len(head) + c <= q["head"]:
                        st = (sid[:k] + (s[:-c],) + sid[k + 1:], head + tuple(reversed(s[-c:])))
                        if st not in seen:
                            seen.add(st)
                            nxt.append(st)
                for c in range(1, len(head) + 1):
                    if len(s) + c <= q["caps"][k]:
                        st = (sid[:k] + (s + tuple(reversed(head[-c:])),) + sid[k + 1:], head[:-c])
                        if st not in seen:
                            seen.add(st)
                            nxt.append(st)
        level, depth = nxt, depth + 1
    check(f"yard {i}", found == q["moves"], (found, q["moves"]))
print("yards:", len(data["yards"]))

# 9. Simulation logs: no section held by two trains, rebuilt from positions only.
for q in data["runs"]:
    for frame in q["frames"]:
        owner = {}
        for train, secs in frame.items():
            for s in secs:
                check("separation", owner.setdefault(s, train) == train, (s, owner[s], train))
    check("run finished", q["finished"])
print("simulated runs:", len(data["runs"]))
print("oracle:", "all agree" if fails == 0 else f"{fails} disagreements")
sys.exit(1 if fails else 0)
