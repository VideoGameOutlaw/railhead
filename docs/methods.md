# Methods

## Interlocking (`src/ixl`)

Routes run from each main signal to the next main signal in the same direction, or to an end of the network. The control
table of a route holds the points to set and detect, the sections to prove clear, flank points (found by walking out of
every unused leg until a signal or a set of points stops a train coming the other way), the possible overlaps (one per way
over facing points: a swinging overlap), conflicting routes and the approach section.

`logic.ts` turns the table into guarded commands whose effects are constant assignments:

- `SET` locks every section of the route, throws points, and takes an overlap, a token or a block direction.
- `CLEAR` needs every lock, detection of points and flank, and vacant path and overlap.
- `HOLD`, `TIMEOUT` and `CANCEL` implement approach locking. `SWING` moves an overlap.
- `RELEASE` frees section *i* when the train has used the route, *i* is vacant, and *i - 1* is free.
- `UNLAP` frees the overlap once the train stands in the last section. `RETURN` gives back a token or direction.

The simulator executes the same commands, so what is proved is what runs.

## Model checking (`src/mc`)

Trains are added as variables. A train is away, wholly in one element, across two neighbouring elements, or derailed.
It moves at any time that no signal forbids, may pass a signal whose route is timing out, may enter at any boundary and
may reverse in a platform. Commands may come in any order.

- The explicit checker packs states into words, compiles guards to predicates and searches breadth first, so its
  counterexamples are shortest. Nested formulas use predecessor lists.
- The symbolic checker uses its own decision diagrams. As effects are constants, no primed variables are needed:
  the image is `(exists W. S and guard) and W=c`, the preimage is `guard and S[W:=c]`. Reachability applies one event until
  nothing new appears, then the next. A violation is searched for again with every step kept, to rebuild a run.
- Formulas are CTL: `! & | ->`, `EX AX EF AF EG AG`, `E[p U q]`, `A[p U q]`. A state without events repeats for ever.

The eight properties are stated over the layout: no shared section, no run-through of points, no points moved under a
train or in a locked route, no signal clear without route, flank and overlap, no section locked twice, no release in the
face of a train.

## Trains (`src/train`, `src/signal`)

Davis resistance, effort as the least of starting force, power over speed and adhesion (falling with speed), gradient and
curve forces averaged over the train length. RK4 in time with events located by bisection.

Optimal driving follows the maximum principle. With theta the costate of speed divided by speed,
`d theta/dx = theta r'(v)/v - lambda/v^3`. Full power above 1, steady speed at 1 (`V^2 r'(V) = lambda`), coasting down to
the recovery share rho, then braking. One bisection on where coasting begins makes theta reach rho exactly on the braking
curve. On level track braking then begins at `lambda V/(lambda + V r(V))`. A wanted time is met by a secant iteration on
lambda. If steady speed cannot be held on a gradient the result is marked as not exact.

Supervision gives permitted, warning, service and emergency speeds from a jerk-limited stopping distance in closed form.
Headways of 2, 3 and 4 aspects, cab signalling and moving block are closed forms confirmed by a following-train run.

## Timetables (`src/tt`)

- Periodic: domain propagation with sliding windows, branch and bound; modulo network simplex that shifts one side of a
  fundamental cut of a spanning tree, with random cuts as escape.
- Paths: prices on (section, minute), a shortest path per train, subgradient steps, greedy repair and reinsertion.
- Capacity: blocking-time stairways, minimum headways, compression.
- Max-plus: Karp, Howard and simulation for the cycle time; recovery matrix; seeded delay propagation.
- Rescheduling: alternative graph with blocking. Pairs are probed in both orders; impossible or too costly orders are fixed;
  the pair with most regret branches. First incumbents come from inserting trains one by one. When the node limit stops
  the search, the bound comes from open nodes and from exact optima of disjoint groups of two or three trains.

## Resources (`src/res`)

Minimum-cost flow with potentials (the reduced costs certify optimality), crew duties by column generation with
label-setting pricing and branch and bound on the generated columns, journeys by rounds with delays, shunting by A*.

## Simulation (`src/sim`)

Fixed step with constant acceleration in each step; element boundaries are crossed at the exact solution of the motion
equation. Route setting obeys the orders from the alternative graph, and the rest of the problem is solved again at a
chosen interval. Failures: sections stuck occupied, points without detection, stopped trains, inattentive drivers. The
monitor rebuilds every check from train bodies, points and signals alone.
