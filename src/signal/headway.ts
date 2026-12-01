/**
 * Minimum line headway on plain track: closed forms for fixed block with 2, 3 or 4 aspects, cab signalling and
 * moving block, and a following-train simulation that confirms that the closed form is exactly sufficient.
 */
import { stopDistance } from './braking.js';

export type System = 'two' | 'three' | 'four' | 'cab' | 'moving';
export interface Line { v: number; length: number; block: number; overlap: number; brake: number; sight: number; setup: number; reaction: number; margin: number }

/** Distance from the front of the leader to the front of the closest follower that never has to brake. */
export function spacing(sys: System, l: Line): number {
  const bd = stopDistance(l.v, l.brake);
  const sighting = l.v * (l.sight + l.setup);
  switch (sys) {
    // A distant signal at braking distance, then the block with its overlap behind the leader's tail.
    case 'two': return sighting + bd + l.block + l.overlap + l.length;
    case 'three': return sighting + 2 * Math.max(l.block, bd) + l.overlap + l.length;
    case 'four': return sighting + 3 * Math.max(l.block, bd / 2) + l.overlap + l.length;
    case 'cab': return l.v * (l.reaction + l.setup) + bd + l.block + l.overlap + l.length;
    case 'moving': return l.v * l.reaction + bd + l.margin + l.length;
  }
}
export const headway = (sys: System, l: Line): number => spacing(sys, l) / l.v;

/** True when a follower `gap` seconds behind keeps full speed all along a line of blocks. */
export function runsFree(sys: System, l: Line, gap: number, dt = 0.05): boolean {
  const bd = stopDistance(l.v, l.brake);
  const blk = sys === 'three' ? Math.max(l.block, bd) : sys === 'four' ? Math.max(l.block, bd / 2) : l.block;
  const T = (20 * blk) / l.v;
  for (let t = 0; t < T; t += dt) {
    const front = l.v * t; // follower
    const tail = l.v * (t + gap) - l.length;
    if (sys === 'moving') {
      if (tail - l.v * l.reaction - l.margin - bd < front - 1e-9) return false;
      continue;
    }
    // Blocks k occupy [k blk, (k+1) blk); a signal at k blk protects block k and its overlap into k+1.
    const clearAt = (k: number): boolean => tail - l.v * l.setup >= (k + 1) * blk + l.overlap - 1e-9;
    if (sys === 'cab') {
      // Movement authority must always reach a braking distance ahead of the reaction point.
      const reach = front + l.v * l.reaction + bd;
      const k = Math.floor(reach / blk);
      // The authority ends at the first block not clear; it must lie at or beyond `reach`.
      for (let j = Math.floor(front / blk); j < k; j++) if (!clearAt(j)) return false;
      if (!clearAt(k) && reach > k * blk + 1e-9) return false;
      continue;
    }
    // Colour lights: the driver must see a full-speed aspect `sight` seconds before each signal.
    const before = Math.floor((front + l.v * l.sight) / blk);
    const seen = before * blk - l.v * l.sight;
    if (sys !== 'two' && front >= seen - l.v * dt / 2 && front <= seen + l.v * dt / 2) {
      const ahead = sys === 'three' ? 2 : 3;
      for (let j = 0; j < ahead; j++) if (!clearAt(before + j)) return false;
    }
    if (sys === 'two') {
      const k = Math.floor((front + l.v * l.sight + bd) / blk);
      const at = k * blk - bd - l.v * l.sight;
      if (Math.abs(front - at) <= l.v * dt / 2 && !clearAt(k)) return false;
    }
  }
  return true;
}
