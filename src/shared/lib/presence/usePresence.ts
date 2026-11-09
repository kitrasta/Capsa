import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getClient } from '../matrix';
import { getPresenceStore } from './PresenceStore';
import type { PresenceSnapshot } from './PresenceStore';

export const usePresence = (userId: string | null | undefined): PresenceSnapshot => {
    const store = getPresenceStore(getClient());
    const subscribe = useCallback(
        (listener: () => void) => userId ? store.subscribe(userId, listener) : () => {},
        [store, userId],
    );
    const getSnapshot = useCallback(() => store.getSnapshot(userId), [store, userId]);

    useEffect(() => {
        if (userId) void store.ensurePresence(userId);
    }, [store, userId]);

    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};
