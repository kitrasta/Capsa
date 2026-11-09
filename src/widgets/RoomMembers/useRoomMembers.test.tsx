// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { EventType, RoomMemberEvent, RoomStateEvent } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, Room, RoomMember } from 'matrix-js-sdk';
import { getClient } from '../../shared/lib/matrix';
import { useRoomMembers } from './useRoomMembers';

vi.mock('../../shared/lib/matrix', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../shared/lib/matrix')>()),
    getClient: vi.fn(),
}));

type Handler = (...args: unknown[]) => void;

const makeEmitter = () => {
    const handlers = new Map<string, Set<Handler>>();
    return {
        on: (event: string, handler: Handler) => {
            if (!handlers.has(event)) handlers.set(event, new Set());
            handlers.get(event)!.add(handler);
        },
        off: (event: string, handler: Handler) => handlers.get(event)?.delete(handler),
        emit: (event: string, ...args: unknown[]) => {
            handlers.get(event)?.forEach((handler) => handler(...args));
        },
        count: (event: string) => handlers.get(event)?.size ?? 0,
    };
};

const makeMember = (roomId: string, userId: string): RoomMember => ({
    roomId,
    userId,
    name: userId,
    membership: 'join',
    powerLevel: 0,
}) as unknown as RoomMember;

const makeEvent = (roomId: string, type = EventType.RoomMember): MatrixEvent => ({
    getRoomId: () => roomId,
    getType: () => type,
}) as unknown as MatrixEvent;

const setup = (roomId: string, initialMembers: RoomMember[]) => {
    const emitter = makeEmitter();
    const members = [...initialMembers];
    const room = { roomId, getMembers: () => members } as unknown as Room;
    const client = { on: emitter.on, off: emitter.off } as unknown as MatrixClient;
    return { room, client, members, emitter };
};

const memberEvents = [
    RoomMemberEvent.Membership,
    RoomMemberEvent.Name,
    RoomMemberEvent.PowerLevel,
    RoomStateEvent.Events,
];

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('useRoomMembers', () => {
    it('returns initial members deduplicated by user ID and handles an absent room', () => {
        const first = makeMember('!room:example.org', '@alice:example.org');
        const second = makeMember('!room:example.org', '@bob:example.org');
        const target = setup('!room:example.org', [first, first, second]);
        vi.mocked(getClient).mockReturnValue(target.client);

        const { result, rerender } = renderHook(({ room }) => useRoomMembers(room), {
            initialProps: { room: target.room as Room | null },
        });
        expect(result.current.members.map((member) => member.userId)).toEqual([
            '@alice:example.org',
            '@bob:example.org',
        ]);

        rerender({ room: null });
        expect(result.current.members).toEqual([]);
        expect(memberEvents.every((event) => target.emitter.count(event) === 0)).toBe(true);
    });

    it('refreshes membership, name and power changes only for the current room', () => {
        const alice = makeMember('!room:example.org', '@alice:example.org');
        const other = makeMember('!other:example.org', '@other:example.org');
        const target = setup('!room:example.org', [alice]);
        vi.mocked(getClient).mockReturnValue(target.client);
        const { result } = renderHook(() => useRoomMembers(target.room));

        alice.membership = 'invite';
        act(() => target.emitter.emit(
            RoomMemberEvent.Membership,
            makeEvent(target.room.roomId),
            alice,
        ));
        expect(result.current.members[0].membership).toBe('invite');

        alice.name = 'Алиса';
        act(() => target.emitter.emit(RoomMemberEvent.Name, makeEvent(target.room.roomId), alice));
        expect(result.current.members[0].name).toBe('Алиса');

        alice.powerLevel = 50;
        act(() => target.emitter.emit(
            RoomMemberEvent.PowerLevel,
            makeEvent(target.room.roomId),
            alice,
        ));
        expect(result.current.members[0].powerLevel).toBe(50);

        const beforeOtherRoomEvent = result.current.members;
        act(() => target.emitter.emit(RoomMemberEvent.Name, makeEvent(other.roomId), other));
        expect(result.current.members).toBe(beforeOtherRoomEvent);

        alice.powerLevel = 100;
        act(() => target.emitter.emit(
            RoomStateEvent.Events,
            makeEvent(target.room.roomId, EventType.RoomPowerLevels),
        ));
        expect(result.current.members[0].powerLevel).toBe(100);

        const beforeOtherPowerEvent = result.current.members;
        act(() => target.emitter.emit(
            RoomStateEvent.Events,
            makeEvent(other.roomId, EventType.RoomPowerLevels),
        ));
        expect(result.current.members).toBe(beforeOtherPowerEvent);
    });

    it('ignores unrelated state events', () => {
        const alice = makeMember('!room:example.org', '@alice:example.org');
        const target = setup('!room:example.org', [alice]);
        vi.mocked(getClient).mockReturnValue(target.client);
        const { result } = renderHook(() => useRoomMembers(target.room));
        const initial = result.current.members;

        act(() => target.emitter.emit(
            RoomStateEvent.Events,
            makeEvent(target.room.roomId, EventType.RoomName),
        ));

        expect(result.current.members).toBe(initial);
    });

    it('detaches old listeners on room replacement and all listeners on unmount', () => {
        const first = setup('!first:example.org', [
            makeMember('!first:example.org', '@alice:example.org'),
        ]);
        const second = setup('!second:example.org', [
            makeMember('!second:example.org', '@bob:example.org'),
        ]);
        vi.mocked(getClient).mockReturnValue(first.client);
        const { result, rerender, unmount } = renderHook(({ room }) => useRoomMembers(room), {
            initialProps: { room: first.room },
        });
        expect(memberEvents.every((event) => first.emitter.count(event) === 1)).toBe(true);

        vi.mocked(getClient).mockReturnValue(second.client);
        rerender({ room: second.room });

        expect(result.current.members.map((member) => member.userId)).toEqual(['@bob:example.org']);
        expect(memberEvents.every((event) => first.emitter.count(event) === 0)).toBe(true);
        expect(memberEvents.every((event) => second.emitter.count(event) === 1)).toBe(true);

        unmount();
        expect(memberEvents.every((event) => second.emitter.count(event) === 0)).toBe(true);
    });
});
