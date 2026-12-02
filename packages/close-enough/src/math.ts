import type { Vector } from '@core/types';

const NUMBER_RE = /\d+(?:\.\d+)?/g;

export function defaultNormalize(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Convert any numeric vector to a unit-length Float32Array (L2 normalized). */
export function toUnitFloat32(vector: Vector): Float32Array {
  const len = vector.length;
  const out = new Float32Array(len);
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const v = vector[i];
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 0 && Math.abs(norm - 1) > 1e-6) {
    const inv = 1 / norm;
    for (let i = 0; i < len; i++) {
      out[i] *= inv;
    }
  }
  return out;
}

/** Fast dot product for two pre-normalized Float32Array vectors (= cosine similarity). */
export function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = a.length < b.length ? a.length : b.length;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

/** Cosine similarity between two arbitrary vectors. */
export function cosineSimilarity(a: Vector, b: Vector): number {
  const len = a.length < b.length ? a.length : b.length;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/** Extract normalized numeric tokens from a query (e.g. "iPhone 15 Pro" -> ["15"]). */
export function extractNumbers(text: string): string[] {
  const matches = text.match(NUMBER_RE);
  if (!matches) return [];
  return matches.map((n) => String(Number(n))).sort();
}

/**
 * Returns true if either query contains numbers and their numeric tokens do not match.
 * Prevents false semantic hits like "iPhone 15" matching "iPhone 16" or "USB 3" matching "USB 2".
 */
export function hasNumericMismatch(a: string, b: string): boolean {
  const numsA = extractNumbers(a);
  const numsB = extractNumbers(b);
  if (numsA.length === 0 && numsB.length === 0) return false;
  if (numsA.length !== numsB.length) return true;
  for (let i = 0; i < numsA.length; i++) {
    if (numsA[i] !== numsB[i]) return true;
  }
  return false;
}
