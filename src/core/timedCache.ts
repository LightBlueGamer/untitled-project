export function createTimedCache<K, V>(ttlMs: number, maxEntries: number) {
    const entries = new Map<K, { expiresAt: number; value: Promise<V> }>();

    return (key: K, load: () => Promise<V>): Promise<V> => {
        const now = Date.now();
        const existing = entries.get(key);
        if (existing && now < existing.expiresAt) {
            entries.delete(key);
            entries.set(key, existing);
            return existing.value;
        }
        entries.delete(key);
        const value = Promise.resolve().then(load);
        const entry = { expiresAt: Infinity, value };
        entries.set(key, entry);
        if (entries.size > maxEntries) {
            const oldest = entries.keys().next();
            if (!oldest.done) entries.delete(oldest.value);
        }
        void value.then(
            () => { entry.expiresAt = now + ttlMs; },
            () => { if (entries.get(key) === entry) entries.delete(key); },
        );
        return value;
    };
}
