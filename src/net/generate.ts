/** Invented networks of any size, written as DSL text. */
import { Rng } from '../core/util.js';

export interface GenOptions { stations: number; loops: number; double?: boolean; blocks?: number; seed?: number; token?: boolean }

const A = ['Alder', 'Bram', 'Cole', 'Dun', 'Elm', 'Fen', 'Gorse', 'Hazel', 'Iver', 'Kest', 'Larch', 'Moss', 'Nether', 'Orrin', 'Pell', 'Quill', 'Rook', 'Sedge', 'Tarn', 'Wych'];
const B = ['by', 'combe', 'dale', 'ford', 'garth', 'ham', 'ley', 'mere', 'stead', 'thwaite', 'wick', 'worth'];

export function stationNames(n: number, rng: Rng): string[] {
  const out: string[] = [];
  while (out.length < n) {
    const s = rng.pick(A) + rng.pick(B) + (out.length >= 200 ? String(out.length) : '');
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

export function generate(o: GenOptions): string {
  const rng = new Rng(o.seed ?? 1);
  const names = stationNames(o.stations, rng);
  return o.double ? doubleLine(o, names, rng) : singleLine(o, names, rng);
}

function lineTracks(out: string[], prefix: string, pieces: number, rng: Rng, both: boolean, dir: 'up' | 'down'): string[] {
  const ids: string[] = [];
  for (let k = 0; k < pieces; k++) {
    const id = pieces === 1 ? prefix : `${prefix}_${k + 1}`;
    const g = rng.int(-6, 6);
    out.push(`track ${id} length ${rng.int(8, 16) * 100} speed ${rng.int(8, 12) * 10}${g ? ` gradient ${g}` : ''}`);
    ids.push(id);
  }
  for (let k = 0; k < pieces - 1; k++) {
    if (both || dir === 'up') out.push(`signal ${ids[k]}u on ${ids[k]} up aspects 3 overlap 0`);
    if (both || dir === 'down') out.push(`signal ${ids[k + 1]}d on ${ids[k + 1]} down aspects 3 overlap 0`);
  }
  return ids;
}

function singleLine(o: GenOptions, names: string[], rng: Rng): string {
  const out = [`network ${names[0]} to ${names[names.length - 1]}`];
  const pieces = Math.max(1, o.blocks ?? 1);
  const m = Math.max(2, o.loops);
  let prev = lineTracks(out, 'L0', 1, rng, true, 'up');
  out.push(`boundary ${prev[0]}.a West`);
  for (let i = 0; i < o.stations; i++) {
    const n = i + 1;
    const next = lineTracks(out, `L${n}`, i === o.stations - 1 ? 1 : pieces, rng, true, 'up');
    const inT = prev[prev.length - 1]!;
    out.push(`signal H${n}u on ${inT} up aspects 3 overlap 0`, `signal H${n}d on ${next[0]} down aspects 3 overlap 0`);
    for (let k = 1; k < m; k++) out.push(`points W${n}${sfx(k)} length 40 speed 50`, `points E${n}${sfx(k)} length 40 speed 50`);
    for (let k = 1; k <= m; k++) {
      out.push(`track D${n}${sfx(k)} length ${300 + 20 * ((i + k) % 4)} speed ${k === 1 ? 80 : 50}`,
        `platform F${n}${sfx(k)} on D${n}${sfx(k)} station ${names[i]}`,
        `signal S${n}${sfx(k)}u on D${n}${sfx(k)} up aspects 3 overlap 40`,
        `signal S${n}${sfx(k)}d on D${n}${sfx(k)} down aspects 3 overlap 40`);
    }
    out.push(`chain ${inT} W${n}a:s>n D${n}a E${n}a:n>s ${next.join(' ')}`);
    for (let k = 2; k < m; k++) out.push(`chain W${n}${sfx(k - 1)}:>r W${n}${sfx(k)}:s>n D${n}${sfx(k)} E${n}${sfx(k)}:n>s E${n}${sfx(k - 1)}:r>`);
    out.push(`chain W${n}${sfx(m - 1)}:>r D${n}${sfx(m)} E${n}${sfx(m - 1)}:r>`);
    if (o.token && i < o.stations - 1) out.push(`block B${n} token ${next.join(' ')}`);
    else if (pieces > 1 && i < o.stations - 1) out.push(`block B${n} direction ${next.join(' ')}`);
    prev = next;
  }
  out.push(`boundary ${prev[0]}.b East`);
  return out.join('\n') + '\n';
}

function doubleLine(o: GenOptions, names: string[], rng: Rng): string {
  const out = [`network ${names[0]} to ${names[names.length - 1]} double`];
  const pieces = Math.max(1, o.blocks ?? 1);
  let pu = lineTracks(out, 'U0', 1, rng, false, 'up');
  let pd = lineTracks(out, 'V0', 1, rng, false, 'down');
  out.push(`boundary ${pu[0]}.a WestUp`, `boundary ${pd[0]}.a WestDown`);
  for (let i = 0; i < o.stations; i++) {
    const n = i + 1;
    const last = i === o.stations - 1;
    const u = lineTracks(out, `U${n}`, last ? 1 : pieces, rng, false, 'up');
    const d = lineTracks(out, `V${n}`, last ? 1 : pieces, rng, false, 'down');
    const iu = pu[pu.length - 1]!;
    const id = pd[pd.length - 1]!;
    out.push(`points P${n}u length 40 speed 50`);
    for (const t of ['u', 'd']) out.push(`track D${n}${t} length 320 speed 90`, `platform F${n}${t} on D${n}${t} station ${names[i]}`,
      `signal S${n}${t}u on D${n}${t} up aspects 4 overlap 40`, `signal S${n}${t}d on D${n}${t} down aspects 4 overlap 40`);
    out.push(`signal H${n}u on ${iu} up aspects 4 overlap 0`, `signal H${n}d on ${d[0]} down aspects 4 overlap 0`);
    // A crossover at the west end lets a train change line or turn back in either platform.
    out.push(`points R${n}d length 40 speed 50`);
    out.push(`chain ${iu} P${n}u:s>n D${n}u ${u.join(' ')}`);
    out.push(`chain ${id} R${n}d:n>s D${n}d ${d.join(' ')}`);
    out.push(`join P${n}u.r R${n}d.r`);
    pu = u; pd = d;
  }
  out.push(`boundary ${pu[0]}.b EastUp`, `boundary ${pd[0]}.b EastDown`);
  return out.join('\n') + '\n';
}
const sfx = (k: number): string => String.fromCharCode(96 + k);
