import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { EventType, RoomMemberEvent, RoomStateEvent } from 'matrix-js-sdk';
import type { MatrixEvent, Room, RoomMember } from 'matrix-js-sdk';
import { getClient } from '../../shared/lib/matrix';

const readMembers = (room: Room | null | undefined): RoomMember[] => {
    if (!room) return [];
    return [...new Map(room.getMembers().map((member) => [member.userId, member])).values()];
};

class RoomMembersStore {
    private readonly room: Room | null | undefined;
    private members: RoomMember[];

    public constructor(room: Room | null | undefined) {
        this.room = room;
        this.members = readMembers(room);
    }

    public getSnapshot = (): RoomMember[] => this.members;

    public refresh = (): void => {
        this.members = readMembers(this.room);
    };
}

export const useRoomMembers = (room: Room | null | undefined): { members: RoomMember[] } => {
    const client = getClient();
    const store = useMemo(() => new RoomMembersStore(room), [room]);
    const subscribe = useCallback((onStoreChange: () => void) => {
        if (!room) return () => {};

        const roomId = room.roomId;
        const refresh = () => {
            store.refresh();
            onStoreChange();
        };
        const isCurrentRoom = (event: MatrixEvent, member?: RoomMember) => (
            (member?.roomId ?? event.getRoomId()) === roomId
        );
        const onMemberEvent = (event: MatrixEvent, member: RoomMember) => {
            if (isCurrentRoom(event, member)) refresh();
        };
        const onStateEvent = (event: MatrixEvent) => {
            if (event.getType() === EventType.RoomPowerLevels && isCurrentRoom(event)) refresh();
        };

        store.refresh();
        client.on(RoomMemberEvent.Membership, onMemberEvent);
        client.on(RoomMemberEvent.Name, onMemberEvent);
        client.on(RoomMemberEvent.PowerLevel, onMemberEvent);
        client.on(RoomStateEvent.Events, onStateEvent);

        return () => {
            client.off(RoomMemberEvent.Membership, onMemberEvent);
            client.off(RoomMemberEvent.Name, onMemberEvent);
            client.off(RoomMemberEvent.PowerLevel, onMemberEvent);
            client.off(RoomStateEvent.Events, onStateEvent);
        };
    }, [client, room, store]);
    const members = useSyncExternalStore(subscribe, store.getSnapshot, store.getSnapshot);

    return { members };
};
