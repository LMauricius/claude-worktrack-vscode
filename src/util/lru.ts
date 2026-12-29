/**
 * Bounded LRU map.
 * Why: every cache must have a size limit (pitfalls: caches keyed by disk content gain an entry per edit).
 * Map keeps insertion order, so re-inserting on `get` makes the first key the least recently used one.
 */
export class Lru<K, V> {
    private readonly map = new Map<K, V>();
    constructor(private readonly limit: number) {}

    get(key: K): V | undefined {
        const value = this.map.get(key);
        if (value === undefined) return undefined;
        // Move to the newest position.
        this.map.delete(key);
        this.map.set(key, value);
        return value;
    }

    set(key: K, value: V): void {
        this.map.delete(key);
        this.map.set(key, value);
        if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value as K);
    }

    clear(): void {
        this.map.clear();
    }
}
