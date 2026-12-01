# Layout language

One statement per line. `#` starts a comment. Names are letters, digits, `_` and `-`, starting with a letter.

| Statement | Meaning |
| --- | --- |
| `network Any words` | name of the network |
| `track ID length M speed KMH gradient G radius M section S` | plain track with ports `a` and `b`; all options may be left out |
| `points ID length M speed KMH` | ports `s` (stem), `n` (normal), `r` (reverse) |
| `crossing ID length M` | fixed diamond, ways `a`-`b` and `c`-`d` |
| `join A.b P.s` | joins two ports |
| `chain A P:s>n B P2:n>s C` | joins consecutive elements; `X:>r` and `X:r>` leave out the first or last port of a chain |
| `signal ID on TRACK up\|down kind main\|shunt aspects 2\|3\|4 overlap M` | at the `b` end (up) or `a` end (down) of the track |
| `platform ID on TRACK station NAME` | a platform |
| `boundary A.a NAME` / `buffer B.b NAME` | ends of the network |
| `block ID token\|direction SECTION...` | one train at a time, or one direction at a time |

`gradient 5` is 5 in 1000 rising from `a` to `b`. `gradient 0:4,300:-2` changes at 300 m. Every element is its own
train-detection section unless `section` names a shared one. Points always have a section of their own.

`railhead check` reports grammar errors with line numbers, then structural ones: open ports, signals away from plain
track, sections in pieces, signals in the middle of a section, networks in pieces.

# Timetable file

```json
{ "trains": [ { "id": "1A01", "type": "local", "from": "West", "to": "East", "enter": "08:00",
  "stops": [ { "station": "Sedgewick", "dep": "08:03", "dwell": 40 } ], "due": "08:05" } ] }
```

Types are `local`, `express` and `freight`. `from` and `to` name boundaries. `due` is when the train should leave.
The other JSON inputs are shown by `examples/pesp.json`, `crew.json`, `trips.json`, `services.json` and `yard.json`.
