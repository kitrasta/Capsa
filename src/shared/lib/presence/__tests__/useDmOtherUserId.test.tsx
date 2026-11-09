// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { ClientEvent, EventType, RoomEvent, RoomStateEvent } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, Room, RoomMember } from 'matrix-js-sdk';
import { useDmOtherUserId } from '../useDmOtherUserId';

const MY_ID = '@me:example.org';
const ALICE_ID = '@alice:example.org';
const BOB_ID = '@bob:example.org';
type Handler = (...args: unknown[]) => void;

const makeEmitter = () => {
    const handlers = new Map<string, Set<Handler>>();
    return {
        handlers,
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

const makeMember = (userId: string): RoomMember => ({
    userId,
    membership: 'join',
    getDMInviter: () => null,
}) as unknown as RoomMember;

const accountDataEvent = (content: unknown, type: string = EventType.Direct): MatrixEvent => ({
    getType: () => type,
    getContent: () => content,
}) as unknown as MatrixEvent;

const setup = (roomId: string, otherUserId: string, initiallyDirect = true) => {
    const roomEmitter = makeEmitter();
    const clientEmitter = makeEmitter();
    const members = [makeMember(MY_ID), makeMember(otherUserId)];
    let directEvent: MatrixEvent | null = accountDataEvent(
        initiallyDirect ? { [otherUserId]: [roomId] } : {},
    );
    const room = {
        roomId,
        on: roomEmitter.on,
        off: roomEmitter.off,
        getMember: (userId: string) => members.find((member) => member.userId === userId) ?? null,
        getMembers: () => members,
    } as unknown as Room;
    const client = {
        getUserId: () => MY_ID,
        getAccountData: () => directEvent,
        on: clientEmitter.on,
        off: clientEmitter.off,
    } as unknown as MatrixClient;

    return {
        room,
        client,
        members,
        roomEmitter,
        clientEmitter,
        setDirectEvent: (event: MatrixEvent | null) => { directEvent = event; },
    };
};

afterEach(cleanup);

describe('useDmOtherUserId', () => {
    it('запускает и останавливает DM derivation при замене только m.direct без timeline событий', () => {
        const target = setup('!room:example.org', ALICE_ID, false);
        const { result } = renderHook(() => useDmOtherUserId(target.room, target.client));
        expect(result.current).toBeNull();

        target.setDirectEvent(accountDataEvent({ [ALICE_ID]: [target.room.roomId] }));
        act(() => target.clientEmitter.emit(
            ClientEvent.AccountData,
            accountDataEvent({ [ALICE_ID]: [target.room.roomId] }),
        ));
        expect(result.current).toBe(ALICE_ID);

        target.setDirectEvent(accountDataEvent({}));
        act(() => target.clientEmitter.emit(ClientEvent.AccountData, accountDataEvent({})));
        expect(result.current).toBeNull();
    });

    it('игнорирует AccountData других типов', () => {
        const target = setup('!room:example.org', ALICE_ID, false);
        const { result } = renderHook(() => useDmOtherUserId(target.room, target.client));

        target.setDirectEvent(accountDataEvent({ [ALICE_ID]: [target.room.roomId] }));
        act(() => target.clientEmitter.emit(
            ClientEvent.AccountData,
            accountDataEvent({}, 'm.other_account_data'),
        ));

        expect(result.current).toBeNull();
    });

    it('пересчитывает другого участника после membership/state событий комнаты', () => {
        const target = setup('!room:example.org', ALICE_ID);
        target.members.push(makeMember(BOB_ID));
        const { result } = renderHook(() => useDmOtherUserId(target.room, target.client));
        expect(result.current).toBeNull();

        target.members.pop();
        act(() => target.roomEmitter.emit(RoomStateEvent.Members));
        expect(result.current).toBe(ALICE_ID);

        target.members.push(makeMember(BOB_ID));
        act(() => target.roomEmitter.emit(
            RoomStateEvent.Events,
            accountDataEvent({}, EventType.RoomMember),
        ));
        expect(result.current).toBeNull();
    });

    it('отписывается от старых room/client и очищает новые подписки при unmount', () => {
        const first = setup('!first:example.org', ALICE_ID);
        const second = setup('!second:example.org', BOB_ID);
        const { result, rerender, unmount } = renderHook(
            ({ target }) => useDmOtherUserId(target.room, target.client),
            { initialProps: { target: first } },
        );
        expect(result.current).toBe(ALICE_ID);
        expect(first.clientEmitter.count(ClientEvent.AccountData)).toBe(1);
        expect(first.clientEmitter.count(RoomEvent.MyMembership)).toBe(1);
        expect(first.roomEmitter.count(RoomStateEvent.Members)).toBe(1);
        expect(first.roomEmitter.count(RoomStateEvent.Events)).toBe(1);

        rerender({ target: second });

        expect(result.current).toBe(BOB_ID);
        expect(first.clientEmitter.count(ClientEvent.AccountData)).toBe(0);
        expect(first.clientEmitter.count(RoomEvent.MyMembership)).toBe(0);
        expect(first.roomEmitter.count(RoomStateEvent.Members)).toBe(0);
        expect(first.roomEmitter.count(RoomStateEvent.Events)).toBe(0);
        expect(second.clientEmitter.count(ClientEvent.AccountData)).toBe(1);
        expect(second.roomEmitter.count(RoomStateEvent.Members)).toBe(1);

        unmount();
        expect(second.clientEmitter.count(ClientEvent.AccountData)).toBe(0);
        expect(second.clientEmitter.count(RoomEvent.MyMembership)).toBe(0);
        expect(second.roomEmitter.count(RoomStateEvent.Members)).toBe(0);
        expect(second.roomEmitter.count(RoomStateEvent.Events)).toBe(0);
    });
});
