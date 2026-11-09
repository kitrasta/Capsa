import { describe, expect, it } from 'vitest';
import { EventType } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, Room, RoomMember } from 'matrix-js-sdk';
import { getDmOtherUserId, isDirectRoom } from '../api/direct';

const MY_ID = '@me:example.org';
const ALICE_ID = '@alice:example.org';
const BOB_ID = '@bob:example.org';

interface MemberOptions {
    membership?: string;
    dmInviter?: string | null;
}

const makeMember = (userId: string, options: MemberOptions = {}): RoomMember => ({
    userId,
    membership: options.membership ?? 'join',
    getDMInviter: () => options.dmInviter ?? null,
}) as unknown as RoomMember;

const makeRoom = (roomId: string, members: RoomMember[]): Room => ({
    roomId,
    getMember: (userId: string) => members.find((member) => member.userId === userId) ?? null,
    getMembers: () => members,
}) as unknown as Room;

const makeClient = (directContent: unknown = {}): MatrixClient => ({
    getUserId: () => MY_ID,
    getAccountData: (eventType: string) => eventType === EventType.Direct
        ? { getContent: () => directContent } as MatrixEvent
        : null,
}) as unknown as MatrixClient;

describe('direct room helpers', () => {
    it('распознаёт canonical m.direct и возвращает другого joined участника', () => {
        const room = makeRoom('!dm:example.org', [makeMember(MY_ID), makeMember(ALICE_ID)]);
        const client = makeClient({ [ALICE_ID]: [room.roomId] });

        expect(isDirectRoom(room, client)).toBe(true);
        expect(getDmOtherUserId(room, client)).toBe(ALICE_ID);
    });

    it('сохраняет fallback, когда собеседник пригласил меня в DM', () => {
        const room = makeRoom('!invited-me:example.org', [
            makeMember(MY_ID, { dmInviter: ALICE_ID }),
            makeMember(ALICE_ID),
        ]);
        const client = makeClient();

        expect(isDirectRoom(room, client)).toBe(true);
        expect(getDmOtherUserId(room, client)).toBe(ALICE_ID);
    });

    it('сохраняет fallback, когда я пригласил собеседника в DM', () => {
        const room = makeRoom('!invited-by-me:example.org', [
            makeMember(MY_ID),
            makeMember(ALICE_ID, { dmInviter: MY_ID }),
        ]);
        const client = makeClient();

        expect(isDirectRoom(room, client)).toBe(true);
        expect(getDmOtherUserId(room, client)).toBe(ALICE_ID);
    });

    it('игнорирует malformed m.direct и не принимает обычную комнату за DM', () => {
        const room = makeRoom('!room:example.org', [makeMember(MY_ID), makeMember(ALICE_ID)]);
        const client = makeClient({ [ALICE_ID]: 'not-an-array', broken: [42, null] });

        expect(isDirectRoom(room, client)).toBe(false);
        expect(getDmOtherUserId(room, client)).toBeNull();
    });

    it('использует переданный directRoomIds без повторного чтения account data', () => {
        const room = makeRoom('!dm:example.org', [makeMember(MY_ID), makeMember(ALICE_ID)]);
        const client = makeClient();

        expect(isDirectRoom(room, client, new Set([room.roomId]))).toBe(true);
    });

    it('не возвращает собеседника для DM-группы с несколькими joined участниками', () => {
        const room = makeRoom('!group:example.org', [
            makeMember(MY_ID),
            makeMember(ALICE_ID),
            makeMember(BOB_ID),
        ]);
        const client = makeClient({ [ALICE_ID]: [room.roomId] });

        expect(isDirectRoom(room, client)).toBe(true);
        expect(getDmOtherUserId(room, client)).toBeNull();
    });

    it('не возвращает собеседника без другого joined участника', () => {
        const room = makeRoom('!empty-dm:example.org', [
            makeMember(MY_ID),
            makeMember(ALICE_ID, { membership: 'invite' }),
        ]);
        const client = makeClient({ [ALICE_ID]: [room.roomId] });

        expect(getDmOtherUserId(room, client)).toBeNull();
    });

    it('игнорирует приглашённых при подсчёте других joined участников', () => {
        const room = makeRoom('!dm-with-invite:example.org', [
            makeMember(MY_ID),
            makeMember(ALICE_ID),
            makeMember(BOB_ID, { membership: 'invite' }),
        ]);
        const client = makeClient({ [ALICE_ID]: [room.roomId] });

        expect(getDmOtherUserId(room, client)).toBe(ALICE_ID);
    });
});


describe('direct account-data cache', () => {
    it('переиспользует разбор того же MatrixEvent и инвалидирует его при замене объекта', () => {
        const firstRoom = makeRoom('!first:example.org', [makeMember(MY_ID), makeMember(ALICE_ID)]);
        const secondRoom = makeRoom('!second:example.org', [makeMember(MY_ID), makeMember(BOB_ID)]);
        let firstReads = 0;
        let secondReads = 0;
        const firstEvent = {
            getContent: () => {
                firstReads += 1;
                return { [ALICE_ID]: [firstRoom.roomId], [BOB_ID]: [secondRoom.roomId] };
            },
        } as unknown as MatrixEvent;
        const secondEvent = {
            getContent: () => {
                secondReads += 1;
                return { [BOB_ID]: [secondRoom.roomId] };
            },
        } as unknown as MatrixEvent;
        let currentEvent = firstEvent;
        const client = {
            getUserId: () => MY_ID,
            getAccountData: () => currentEvent,
        } as unknown as MatrixClient;

        expect(getDmOtherUserId(firstRoom, client)).toBe(ALICE_ID);
        expect(getDmOtherUserId(secondRoom, client)).toBe(BOB_ID);
        expect(firstReads).toBe(1);

        currentEvent = secondEvent;
        expect(getDmOtherUserId(firstRoom, client)).toBeNull();
        expect(getDmOtherUserId(secondRoom, client)).toBe(BOB_ID);
        expect(secondReads).toBe(1);
        expect(firstReads).toBe(1);
    });
});
