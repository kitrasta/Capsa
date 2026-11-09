import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserEvent } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, User } from 'matrix-js-sdk';
import { getPresenceStore } from '../PresenceStore';

const USER_ID = '@alice:example.org';

type UserHandler = (event: MatrixEvent | undefined, user: User) => void;

const makeUser = (values: Partial<User> = {}): User => ({
    userId: USER_ID,
    presence: 'offline',
    currentlyActive: false,
    lastActiveAgo: 0,
    lastPresenceTs: 0,
    presenceStatusMsg: undefined,
    ...values,
}) as User;

const makeClient = (initialUser: User | null = null) => {
    let user = initialUser;
    const handlers = new Map<string, Set<UserHandler>>();
    const getPresence = vi.fn();
    const client = {
        getUser: () => user,
        getPresence,
        on: (event: string, handler: UserHandler) => {
            if (!handlers.has(event)) handlers.set(event, new Set());
            handlers.get(event)!.add(handler);
        },
        off: (event: string, handler: UserHandler) => handlers.get(event)?.delete(handler),
    } as unknown as MatrixClient;

    return {
        client,
        getPresence,
        setUser: (nextUser: User | null) => { user = nextUser; },
        emit: (event: UserEvent, nextUser: User) => {
            user = nextUser;
            handlers.get(event)?.forEach((handler) => handler(undefined, nextUser));
        },
    };
};

const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
};

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('PresenceStore', () => {
    it.each([
        ['online', 'online'],
        ['unavailable', 'unavailable'],
        ['offline', 'offline'],
    ] as const)('читает локальный %s snapshot без fallback GET', (presence, kind) => {
        const { client, getPresence } = makeClient(makeUser({
            presence,
            lastPresenceTs: 100_000,
            lastActiveAgo: 2_500,
            presenceStatusMsg: 'На встрече',
        }));
        const store = getPresenceStore(client);

        const snapshot = store.getSnapshot(USER_ID);

        expect(snapshot).toEqual({
            kind,
            lastActiveTs: 97_500,
            statusMessage: 'На встрече',
        });
        expect(Object.isFrozen(snapshot)).toBe(true);
        expect(getPresence).not.toHaveBeenCalled();
    });

    it('вычисляет fallback lastActiveTs относительно времени прибытия ответа', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(200_000);
        const { client, getPresence } = makeClient();
        getPresence.mockResolvedValue({
            presence: 'unavailable',
            status_msg: 'Отошла',
            currently_active: false,
            last_active_ago: 7_000,
        });
        const store = getPresenceStore(client);

        await store.ensurePresence(USER_ID);

        expect(getPresence).toHaveBeenCalledWith(USER_ID);
        expect(store.getSnapshot(USER_ID)).toEqual({
            kind: 'unavailable',
            lastActiveTs: 193_000,
            statusMessage: 'Отошла',
        });
    });

    it('делает один deduplicated GET для повторных подписчиков и не повторяет его после ответа', async () => {
        const response = deferred<{
            presence: string;
            status_msg?: string;
            currently_active: boolean;
            last_active_ago: number;
        }>();
        const { client, getPresence } = makeClient();
        getPresence.mockReturnValue(response.promise);
        const store = getPresenceStore(client);
        const first = store.subscribe(USER_ID, vi.fn());
        const second = store.subscribe(USER_ID, vi.fn());

        const firstEnsure = store.ensurePresence(USER_ID);
        const secondEnsure = store.ensurePresence(USER_ID);
        response.resolve({
            presence: 'online',
            currently_active: true,
            last_active_ago: 0,
        });
        await Promise.all([firstEnsure, secondEnsure]);
        await store.ensurePresence(USER_ID);

        expect(getPresence).toHaveBeenCalledTimes(1);
        expect(store.getSnapshot(USER_ID).kind).toBe('online');
        first();
        second();
    });

    it('оставляет unknown после сбоя GET и не запускает повторный запрос', async () => {
        const { client, getPresence } = makeClient();
        getPresence.mockRejectedValue(new Error('network'));
        const store = getPresenceStore(client);

        await store.ensurePresence(USER_ID);
        await store.ensurePresence(USER_ID);

        expect(store.getSnapshot(USER_ID)).toEqual({
            kind: 'unknown',
            lastActiveTs: null,
            statusMessage: null,
        });
        expect(getPresence).toHaveBeenCalledTimes(1);
    });

    it.each([
        [UserEvent.Presence, { presence: 'unavailable' }, 'unavailable'],
        [UserEvent.CurrentlyActive, { presence: 'offline', currentlyActive: true }, 'online'],
        [UserEvent.LastPresenceTs, { presence: 'offline' }, 'offline'],
    ] as const)('обновляет snapshot по событию %s', (event, values, kind) => {
        const { client, emit } = makeClient(makeUser({ presence: 'online' }));
        const store = getPresenceStore(client);
        const listener = vi.fn();
        store.subscribe(USER_ID, listener);
        const previous = store.getSnapshot(USER_ID);

        emit(event, makeUser({ lastPresenceTs: 50_000, lastActiveAgo: 1_000, ...values }));

        expect(store.getSnapshot(USER_ID)).toEqual({
            kind,
            lastActiveTs: 49_000,
            statusMessage: null,
        });
        expect(store.getSnapshot(USER_ID)).not.toBe(previous);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    it('сохраняет ссылку на immutable snapshot при событии без изменений', () => {
        const { client, emit } = makeClient(makeUser({
            presence: 'online',
            lastPresenceTs: 100_000,
            lastActiveAgo: 1_000,
        }));
        const store = getPresenceStore(client);
        const listener = vi.fn();
        store.subscribe(USER_ID, listener);
        const previous = store.getSnapshot(USER_ID);

        emit(UserEvent.Presence, makeUser({
            presence: 'online',
            lastPresenceTs: 100_000,
            lastActiveAgo: 1_000,
        }));

        expect(store.getSnapshot(USER_ID)).toBe(previous);
        expect(listener).not.toHaveBeenCalled();
    });

    it('обновляет snapshot раз в минуту без HTTP и останавливает ticker после отписки', () => {
        vi.useFakeTimers();
        const { client, getPresence } = makeClient(makeUser({ presence: 'offline' }));
        const store = getPresenceStore(client);
        const listener = vi.fn();
        const unsubscribe = store.subscribe(USER_ID, listener);
        const previous = store.getSnapshot(USER_ID);

        vi.advanceTimersByTime(60_000);

        expect(store.getSnapshot(USER_ID)).not.toBe(previous);
        expect(store.getSnapshot(USER_ID)).toEqual(previous);
        expect(listener).toHaveBeenCalledTimes(1);
        expect(getPresence).not.toHaveBeenCalled();

        unsubscribe();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('изолирует клиенты и игнорирует старый pending response другого клиента', async () => {
        const oldResponse = deferred<{
            presence: string;
            currently_active: boolean;
            last_active_ago: number;
        }>();
        const newResponse = deferred<{
            presence: string;
            currently_active: boolean;
            last_active_ago: number;
        }>();
        const oldClient = makeClient();
        const newClient = makeClient();
        oldClient.getPresence.mockReturnValue(oldResponse.promise);
        newClient.getPresence.mockReturnValue(newResponse.promise);
        const oldStore = getPresenceStore(oldClient.client);
        const newStore = getPresenceStore(newClient.client);

        expect(getPresenceStore(oldClient.client)).toBe(oldStore);
        expect(newStore).not.toBe(oldStore);

        const oldEnsure = oldStore.ensurePresence(USER_ID);
        const newEnsure = newStore.ensurePresence(USER_ID);
        newResponse.resolve({ presence: 'online', currently_active: true, last_active_ago: 0 });
        await newEnsure;
        oldResponse.resolve({ presence: 'offline', currently_active: false, last_active_ago: 0 });
        await oldEnsure;

        expect(newStore.getSnapshot(USER_ID).kind).toBe('online');
        expect(oldStore.getSnapshot(USER_ID).kind).toBe('offline');
    });

    it('не перезаписывает более свежее live событие старым fallback response', async () => {
        const response = deferred<{
            presence: string;
            currently_active: boolean;
            last_active_ago: number;
        }>();
        const { client, getPresence, emit } = makeClient();
        getPresence.mockReturnValue(response.promise);
        const store = getPresenceStore(client);
        const ensure = store.ensurePresence(USER_ID);

        emit(UserEvent.Presence, makeUser({ presence: 'online', currentlyActive: true }));
        response.resolve({ presence: 'offline', currently_active: false, last_active_ago: 0 });
        await ensure;

        expect(store.getSnapshot(USER_ID).kind).toBe('online');
    });

    it('не перезаписывает более свежее live событие сбоем старого fallback response', async () => {
        const response = deferred<{
            presence: string;
            currently_active: boolean;
            last_active_ago: number;
        }>();
        const { client, getPresence, emit } = makeClient();
        getPresence.mockReturnValue(response.promise);
        const store = getPresenceStore(client);
        const ensure = store.ensurePresence(USER_ID);

        emit(UserEvent.Presence, makeUser({ presence: 'online', currentlyActive: true }));
        response.reject(new Error('network'));
        await ensure;

        expect(store.getSnapshot(USER_ID).kind).toBe('online');
    });
});
