// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { MatrixClient, MatrixEvent, User } from 'matrix-js-sdk';

const mocks = vi.hoisted(() => ({
    getClient: vi.fn(),
}));

vi.mock('../../matrix', () => ({ getClient: mocks.getClient }));

import { usePresence } from '../usePresence';

const USER_ID = '@alice:example.org';
type UserHandler = (event: MatrixEvent | undefined, user: User) => void;

const makeClient = (user: User | null) => {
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
    return { client, getPresence, handlers };
};

const makeUser = (presence: string): User => ({
    userId: USER_ID,
    presence,
    currentlyActive: presence === 'online',
    lastPresenceTs: 100_000,
    lastActiveAgo: 0,
}) as User;

beforeEach(() => {
    mocks.getClient.mockReset();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('usePresence', () => {
    it('возвращает unknown без подписки и запроса для пустого userId', () => {
        const { client, getPresence, handlers } = makeClient(null);
        mocks.getClient.mockReturnValue(client);

        const { result, rerender } = renderHook(({ userId }) => usePresence(userId), {
            initialProps: { userId: null as string | null | undefined },
        });
        const snapshot = result.current;
        rerender({ userId: undefined });

        expect(result.current).toEqual({
            kind: 'unknown',
            lastActiveTs: null,
            statusMessage: null,
        });
        expect(result.current).toBe(snapshot);
        expect(getPresence).not.toHaveBeenCalled();
        expect(handlers.get('User.presence')?.size).toBe(1);
        expect(handlers.get('User.currentlyActive')?.size).toBe(1);
        expect(handlers.get('User.lastPresenceTs')?.size).toBe(1);
    });

    it('вызывает ensure из effect и делит один GET между подписчиками', async () => {
        let resolvePresence!: (value: {
            presence: string;
            currently_active: boolean;
            last_active_ago: number;
        }) => void;
        const { client, getPresence } = makeClient(null);
        getPresence.mockImplementation(() => new Promise((resolve) => { resolvePresence = resolve; }));
        mocks.getClient.mockReturnValue(client);

        const first = renderHook(() => usePresence(USER_ID));
        const second = renderHook(() => usePresence(USER_ID));

        expect(getPresence).toHaveBeenCalledTimes(1);
        await act(async () => {
            resolvePresence({ presence: 'online', currently_active: true, last_active_ago: 0 });
            await Promise.resolve();
        });

        expect(first.result.current.kind).toBe('online');
        expect(second.result.current.kind).toBe('online');
        expect(first.result.current).toBe(second.result.current);
    });

    it('пересоздаёт snapshot на minute tick без дополнительных HTTP запросов', () => {
        vi.useFakeTimers();
        const { client, getPresence } = makeClient(makeUser('offline'));
        mocks.getClient.mockReturnValue(client);

        const { result } = renderHook(() => usePresence(USER_ID));
        const previous = result.current;
        expect(previous.kind).toBe('offline');

        act(() => {
            vi.advanceTimersByTime(60_000);
        });

        expect(result.current).not.toBe(previous);
        expect(result.current).toEqual(previous);
        expect(getPresence).not.toHaveBeenCalled();
    });

    it('отписывается от store при unmount', () => {
        vi.useFakeTimers();
        const { client } = makeClient(makeUser('online'));
        mocks.getClient.mockReturnValue(client);

        const { unmount } = renderHook(() => usePresence(USER_ID));
        expect(vi.getTimerCount()).toBe(1);
        unmount();

        expect(vi.getTimerCount()).toBe(0);
    });
});
