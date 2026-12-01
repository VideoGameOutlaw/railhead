# Railhead

Railhead is a railway operations engine and signal-box workbench in strict TypeScript: it lays out invented networks,
generates and formally verifies their interlocking, plans and reschedules trains, and runs them under the verified logic.

**[Open the live demo](https://videogameoutlaw.github.io/railhead/)**

![A signal-box diagram of a single line with three stations](docs/panel.svg)

> Built by Claude Opus 5.5, published as an experiment.

## What it does

- **Networks**: a text language for tracks, points, crossings, signals, sections, platforms, gradients and blocks; a
  validator with line numbers; generated single and double lines of any length; automatic schematic drawing.
- **Interlocking**: control tables from the layout with flank protection, swinging overlaps, sequential release, approach
  locking, token and direction blocks.
- **Proof**: explicit-state and decision-diagram model checkers for a small temporal logic, with replayable
  counterexamples, and deliberate control-table faults for them to find.
- **Trains**: Davis resistance, adhesion, gradients, curves, regenerative braking; jerk-limited supervision curves; 2, 3
  and 4 aspect, cab and moving-block headways; energy-optimal driving by the maximum principle with exact switching points.
- **Timetables**: periodic scheduling, path allocation with Lagrangian bounds, platforming, blocking times and compression,
  max-plus cycle times and delay propagation, rescheduling with retiming, reordering and rerouting.
- **Resources**: rolling-stock rotations, crew duties by column generation, passenger journeys with delays, shunting.
- **Simulation**: seeded runs with delays, failed sections, points and trains, written authority at caution, careless
  drivers, and an independent safety monitor.
- **Workbench**: a signal box worked by entrance and exit, a train graph with draggable trains, blocking-time stairways,
  a model explorer, a driving profile and a shunting puzzle. No runtime dependencies; drawn in SVG.

## How it works

The control table becomes guarded commands such as `SET`, `CLEAR`, `RELEASE` and `CANCEL`. Each command assigns only
constants. For the proof, trains are added that move whenever no signal forbids it, and both checkers explore every order of
commands and movements. Because effects are constants, the symbolic checker needs no second copy of the variables: an image
is a quantification followed by a conjunction. The simulator runs the very same commands.

Rescheduling is a job shop with blocking on an alternative graph, solved by branch and bound; its train orders steer the
simulator and are solved again while it runs. Optimal driving integrates the costate along the coasting arc and bisects on
where coasting begins. [docs/methods.md](docs/methods.md) has the details and
[docs/layout-language.md](docs/layout-language.md) the input formats.

![A train graph with five trains on a single line](docs/graph.svg)

## Use

Node 22 or newer.

```sh
npm ci
npm run build                 # compiles, and writes the page to site/
npm run serve                 # http://127.0.0.1:8080/

node build/src/cli/main.js check examples/sedgewick-loop.rail
node build/src/cli/main.js verify examples/fold-junction.rail --engine both
node build/src/cli/main.js verify examples/fold-junction.rail --faults
node build/src/cli/main.js verify examples/fold-junction.rail --property 'AG !cleared_A1_East'
node build/src/cli/main.js dispatch examples/sedgewick-loop.rail examples/sedgewick-timetable.json --reroute
node build/src/cli/main.js simulate examples/sedgewick-loop.rail examples/sedgewick-timetable.json --reroute --disturb --failures --log
node build/src/cli/main.js timetable examples/pesp.json
node build/src/cli/main.js crew examples/crew.json
node build/src/cli/main.js draw examples/fold-junction.rail -o fold.svg
node build/src/cli/main.js --help
```

Every command takes `--json`. Exit codes: 0 fine, 1 findings, 2 wrong usage.

## Checks

```sh
npm run typecheck
npm test            # unit, differential, fuzz, simulation, command-line and page-logic tests
npm run oracle      # independent Python (standard library) recomputation
npm run planted     # 30 one-line bugs, each of which a test must catch
npm run bench
node scripts/e2e.mjs  # browser checks, needs Playwright and a built site; run in CI
```

What is compared with what: decision diagrams with truth tables; both checkers with a naive one on random systems; the state
space of the junction with brute force in TypeScript and Python; periodic timetables with enumeration; cycle times with
simulation; rescheduling with every order; flows, duties and platforms with brute force; linear programs with their duals;
journeys with a label search; braking with integration; optimal driving with dynamic programming; a single simulated
train with the analytic time; the page's views with a small stand-in document at phone and tablet width.

## Measured

Node 22 on an Intel Mac, busy with other work, one run of `npm run bench`:

| Case | Result | Time |
| --- | --- | --- |
| Junction, 2 trains, explicit / symbolic | 4,168 states | 140 / 79 ms |
| Loop, 2 trains, explicit / symbolic | 74,912 states | 855 / 811 ms |
| 120 stations: parse, draw, control table | 961 elements, 1,440 routes | 18 / 625 / 880 ms |
| Rescheduling, 7 trains on 6 sections | proven optimum | 29 ms |
| Rescheduling, 9 trains on 7 sections, 3,000 nodes | delay 2,179 s, bound 596 s | 3.6 s |
| 20 path requests on 5 sections | 13.4% gap | 2.0 s |
| Crew, 40 tasks | cost 4,708, bound 4,627 | 124 ms |
| Shunting, 8 wagons, A* | 13 moves, 111,163 positions | 1.8 s |
| Optimal driving for a wanted time, 9 km | | 99 ms |

## Limitations

- Verification is for small layouts. A four-road station with one train did not finish within 400,000 explicit states or two
  million decision-diagram nodes. Larger networks are simulated with the monitor, not proved.
- In the proof a train covers at most two neighbouring elements, drivers never overrun a red signal (so overlaps are proved
  clear but overruns into them are not explored), and equipment does not fail. Failures occur only in the simulator.
- Some planted control-table faults are harmless because another lock covers them; the fault report counts these separately.
  Dropping only occupation locking of points is the standard example.
- Section failures can put a signal back in front of a train. It then passes under the still locked route; the run
  counts this as a reversion and the monitor accepts it as authorised.
- Optimal driving covers one speed limit per run and gradients on which steady speed can be held; steeper runs are marked as
  not exact. Energy is at the wheel there, and includes traction efficiency in the simulator.
- The moving-block system is a headway model for plain line. The microsimulator works fixed sections with lineside or cab signals.
- Trains in the simulator run from boundary to boundary and do not reverse. The proof does include reversing.
- Rescheduling bounds on larger cases can be far from the best plan found, rerouting is exhaustive only when there are few
  choices, and the job-shop running times are coarse. Crew optimality is proven only when the cost meets the linear bound.
- Times in the periodic scheduler are whole units. The larger example there is not proven optimal.

## License

MIT
