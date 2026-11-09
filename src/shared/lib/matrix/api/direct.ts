import { EventType } from 'matrix-js-sdk';
import type { MatrixClient, Room } from 'matrix-js-sdk';

export const getDirectRoomIds = (client: MatrixClient): Set<string> => {
    const content = client.getAccountData(EventType.Direct)?.getContent<Record<string, unknown>>();
    if (!content || typeof content !== 'object' || Array.isArray(content)) return new Set();

    const roomIds = new Set<string>();
    for (const value of Object.values(content)) {
        if (!Array.isArray(value)) continue;
        for (const roomId of value) {
            if (typeof roomId === 'string') roomIds.add(roomId);
        }
    }
    return roomIds;
};

export const isDirectRoom = (
    room: Room,
    client: MatrixClient,
    directRoomIds?: ReadonlySet<string>,
): boolean => {
    if ((directRoomIds ?? getDirectRoomIds(client)).has(room.roomId)) return true;

    const myUserId = client.getUserId();
    if (!myUserId) return false;
    if (room.getMember(myUserId)?.getDMInviter()) return true;
    return room.getMembers().some(
        (member) => member.userId !== myUserId && member.getDMInviter() === myUserId,
    );
};

export const getDmOtherUserId = (room: Room, client: MatrixClient): string | null => {
    if (!isDirectRoom(room, client)) return null;

    const myUserId = client.getUserId();
    if (!myUserId) return null;
    const otherJoinedMembers = room.getMembers().filter(
        (member) => member.userId !== myUserId && member.membership === 'join',
    );
    return otherJoinedMembers.length === 1 ? otherJoinedMembers[0].userId : null;
};
