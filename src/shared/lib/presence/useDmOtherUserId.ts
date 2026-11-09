import { useCallback, useSyncExternalStore } from 'react';
import { ClientEvent, EventType, RoomEvent, RoomStateEvent } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk';
import { getDmOtherUserId } from '../matrix';

export const useDmOtherUserId = (
    room: Room | null | undefined,
    client: MatrixClient,
): string | null => {
    const subscribe = useCallback((onStoreChange: () => void) => {
        if (!room) return () => {};

        const onAccountData = (event: MatrixEvent) => {
            if (event.getType() === EventType.Direct) onStoreChange();
        };
        const onMyMembership = (changedRoom: Room) => {
            if (changedRoom.roomId === room.roomId) onStoreChange();
        };
        const onStateEvent = (event: MatrixEvent) => {
            if (event.getType() === EventType.RoomMember) onStoreChange();
        };
        const onMembers = () => onStoreChange();

        client.on(ClientEvent.AccountData, onAccountData);
        client.on(RoomEvent.MyMembership, onMyMembership);
        room.on(RoomStateEvent.Events, onStateEvent);
        room.on(RoomStateEvent.Members, onMembers);

        return () => {
            client.off(ClientEvent.AccountData, onAccountData);
            client.off(RoomEvent.MyMembership, onMyMembership);
            room.off(RoomStateEvent.Events, onStateEvent);
            room.off(RoomStateEvent.Members, onMembers);
        };
    }, [room, client]);

    const getSnapshot = useCallback(
        () => room ? getDmOtherUserId(room, client) : null,
        [room, client],
    );

    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};
