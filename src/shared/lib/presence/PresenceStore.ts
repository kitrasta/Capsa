import { UserEvent } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, User } from 'matrix-js-sdk';

export type PresenceKind = 'online' | 'unavailable' | 'offline' | 'unknown';

export interface PresenceSnapshot {
    readonly kind: PresenceKind;
    readonly lastActiveTs: number | null;
    readonly statusMessage: string | null;
}

const UNKNOWN_SNAPSHOT: PresenceSnapshot = Object.freeze({
    kind: 'unknown',
    lastActiveTs: null,
    statusMessage: null,
});

const presenceKind = (presence: unknown): PresenceKind => {
    if (presence === 'online' || presence === 'unavailable' || presence === 'offline') {
        return presence;
    }
    return 'unknown';
};

const lastActiveTs = (lastPresenceTs: unknown, lastActiveAgo: unknown): number | null => {
    if (typeof lastPresenceTs !== 'number' || !Number.isFinite(lastPresenceTs)) return null;
    if (typeof lastActiveAgo !== 'number' || !Number.isFinite(lastActiveAgo)) return null;
    return lastPresenceTs - lastActiveAgo;
};

const snapshotFromUser = (user: User): PresenceSnapshot => Object.freeze({
    kind: user.currentlyActive ? 'online' : presenceKind(user.presence),
    lastActiveTs: lastActiveTs(user.lastPresenceTs, user.lastActiveAgo),
    statusMessage: typeof user.presenceStatusMsg === 'string' ? user.presenceStatusMsg : null,
});

const hasLocalPresence = (user: User | null): user is User => {
    if (!user) return false;
    if (user.events) return Boolean(user.events.presence);
    return typeof user.presence === 'string' && user.presence.length > 0;
};

const sameSnapshot = (a: PresenceSnapshot, b: PresenceSnapshot): boolean => (
    a.kind === b.kind
    && a.lastActiveTs === b.lastActiveTs
    && a.statusMessage === b.statusMessage
);

export class PresenceStore {
    private readonly snapshots = new Map<string, PresenceSnapshot>();
    private readonly listeners = new Map<string, Set<() => void>>();
    private readonly requested = new Set<string>();
    private readonly pending = new Map<string, Promise<void>>();
    private readonly revisions = new Map<string, number>();
    private readonly client: MatrixClient;
    private ticker: ReturnType<typeof setInterval> | null = null;

    public constructor(client: MatrixClient) {
        this.client = client;
        client.on(UserEvent.Presence, this.handleUserEvent);
        client.on(UserEvent.CurrentlyActive, this.handleUserEvent);
        client.on(UserEvent.LastPresenceTs, this.handleUserEvent);
    }

    private readonly handleUserEvent = (_event: MatrixEvent | undefined, user: User): void => {
        this.revisions.set(user.userId, (this.revisions.get(user.userId) ?? 0) + 1);
        this.setSnapshot(user.userId, snapshotFromUser(user));
    };

    private setSnapshot(userId: string, snapshot: PresenceSnapshot): void {
        const previous = this.snapshots.get(userId) ?? UNKNOWN_SNAPSHOT;
        if (sameSnapshot(previous, snapshot)) return;
        this.snapshots.set(userId, snapshot);
        this.listeners.get(userId)?.forEach((listener) => listener());
    }

    public getSnapshot = (userId: string | null | undefined): PresenceSnapshot => {
        if (!userId) return UNKNOWN_SNAPSHOT;
        const cached = this.snapshots.get(userId);
        if (cached) return cached;

        const user = this.client.getUser(userId);
        if (hasLocalPresence(user)) {
            const snapshot = snapshotFromUser(user);
            this.snapshots.set(userId, snapshot);
            return snapshot;
        }
        return UNKNOWN_SNAPSHOT;
    };

    public subscribe = (userId: string, listener: () => void): (() => void) => {
        if (!this.listeners.has(userId)) this.listeners.set(userId, new Set());
        this.listeners.get(userId)!.add(listener);
        if (this.ticker === null) {
            this.ticker = setInterval(() => this.tick(), 60_000);
        }

        return () => {
            const userListeners = this.listeners.get(userId);
            userListeners?.delete(listener);
            if (userListeners?.size === 0) this.listeners.delete(userId);
            if (this.listeners.size === 0 && this.ticker !== null) {
                clearInterval(this.ticker);
                this.ticker = null;
            }
        };
    };

    private tick(): void {
        for (const [userId, listeners] of this.listeners) {
            const snapshot = Object.freeze({ ...this.getSnapshot(userId) });
            this.snapshots.set(userId, snapshot);
            listeners.forEach((listener) => listener());
        }
    }

    public ensurePresence = (userId: string): Promise<void> => {
        const pending = this.pending.get(userId);
        if (pending) return pending;
        if (this.requested.has(userId)) return Promise.resolve();
        this.requested.add(userId);

        const user = this.client.getUser(userId);
        if (hasLocalPresence(user)) {
            this.setSnapshot(userId, snapshotFromUser(user));
            return Promise.resolve();
        }

        const revision = this.revisions.get(userId) ?? 0;
        let request: ReturnType<MatrixClient['getPresence']>;
        try {
            request = this.client.getPresence(userId);
        } catch {
            this.setSnapshot(userId, UNKNOWN_SNAPSHOT);
            return Promise.resolve();
        }

        const ensure = request.then((response) => {
            if ((this.revisions.get(userId) ?? 0) !== revision) return;
            this.setSnapshot(userId, Object.freeze({
                kind: response.currently_active ? 'online' : presenceKind(response.presence),
                lastActiveTs: typeof response.last_active_ago === 'number'
                    ? Date.now() - response.last_active_ago
                    : null,
                statusMessage: typeof response.status_msg === 'string' ? response.status_msg : null,
            }));
        }).catch(() => {
            if ((this.revisions.get(userId) ?? 0) === revision) {
                this.setSnapshot(userId, UNKNOWN_SNAPSHOT);
            }
        }).finally(() => {
            this.pending.delete(userId);
        });
        this.pending.set(userId, ensure);
        return ensure;
    };
}

const stores = new WeakMap<MatrixClient, PresenceStore>();

export const getPresenceStore = (client: MatrixClient): PresenceStore => {
    let store = stores.get(client);
    if (!store) {
        store = new PresenceStore(client);
        stores.set(client, store);
    }
    return store;
};
