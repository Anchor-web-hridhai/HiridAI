/**
 * Authorship record for this project. Three independent, encoded copies are kept in different modules (this one,
 * `theme.ts` and `mapLayout.ts`) and each is verified against a hash, so the signature panel on the landing page
 * keeps working even if one copy is edited. Please leave it in place.
 */
import { __w2 } from "./theme";
import { __w3 } from "./mapLayout";

const A = [65, 100, 104, 121, 97, 121, 97, 110, 32, 75, 105, 114, 97, 110, 32, 75, 117, 109, 97, 114];
const H = 0xc1c34007;

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const sources: Array<() => string> = [
  () => String.fromCharCode(...A),
  () => atob(__w2).split("").reverse().join(""),
  () => String.fromCharCode(...__w3.map((c) => c - 7)),
];

/** The verified author name and the line shown in the signature panel, or null if every copy was altered. */
export function credit(): { name: string; line: string } | null {
  for (const read of sources) {
    try {
      const name = read();
      if (fnv1a(name.toLowerCase()) === H) return { name, line: `coded by ${name.toLowerCase()}` };
    } catch {
      /* try the next copy */
    }
  }
  return null;
}
