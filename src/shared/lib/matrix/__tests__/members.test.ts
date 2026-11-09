import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionError, EventType, HTTPError, MatrixError } from 'matrix-js-sdk';
import type { MatrixClient, Room, RoomMember } from 'matrix-js-sdk';

const mocks = vi.hoisted(() => ({ getClient: vi.fn() }));
vi.mock('../client', () => ({ getClient: mocks.getClient }));

import {
    banRoomMember,
    canBanMember,
    canChangeMemberPower,
    canInviteMembers,
    canKickMember,
    canUnbanMember,
    getPowerRequirements,
    getRoomMemberRole,
    inviteRoomMember,
    kickRoomMember,
    memberActionErrorMessage,
    setRoomMemberPower,
    unbanRoomMember,
} from '../api/members';

const ROOM_ID = '!room:example.org';
const ME = '@me:example.org';
const TARGET = '@target:example.org';

type Membership = 'join' | 'invite' | 'ban' | 'leave';

const member = (
    userId = TARGET,
    powerLevel = 0,
    membership: Membership = 'join',
): RoomMember => ({ userId, powerLevel, membership }) as RoomMember;

const room = (
    myPower: number | null = 100,
    powerLevels?: unknown,
    target = member(),
): Room => {
    const self = myPower === null ? null : member(ME, myPower);
    return {
        roomId: ROOM_ID,
        getMember: vi.fn((userId: string) => {
            if (userId === ME) return self;
            if (userId === target.userId) return target;
            return null;
        }),
        ...(powerLevels === undefined ? {} : {
            currentState: {
                getStateEvents: vi.fn(() => ({
                    getContent: () => powerLevels,
                })),
            },
        }),
    } as unknown as Room;
};

const actionClient = () => {
    const client = {
        getUserId: vi.fn(() => ME),
        invite: vi.fn(async () => ({})),
        setPowerLevel: vi.fn(async () => ({ event_id: '$power' })),
        kick: vi.fn(async () => ({})),
        ban: vi.fn(async () => ({})),
        unban: vi.fn(async () => ({})),
    };
    mocks.getClient.mockReturnValue(client as unknown as MatrixClient);
    return client;
};

beforeEach(() => {
    mocks.getClient.mockReset();
    mocks.getClient.mockReturnValue({ getUserId: () => ME } as unknown as MatrixClient);
});

describe('getRoomMemberRole', () => {
    it.each([
        [-10, 'member'],
        [0, 'member'],
        [49, 'member'],
        [50, 'moderator'],
        [99, 'moderator'],
        [100, 'owner'],
        [150, 'owner'],
    ])('классифицирует power level %i как %s', (powerLevel, expected) => {
        expect(getRoomMemberRole(powerLevel)).toBe(expected);
    });
});

describe('getPowerRequirements', () => {
    it('использует безопасные defaults при отсутствии power-level state', () => {
        expect(getPowerRequirements(room())).toEqual({ invite: 0, kick: 50, ban: 50 });
    });

    it.each([
        [null, { invite: 0, kick: 50, ban: 50 }],
        ['invalid', { invite: 0, kick: 50, ban: 50 }],
        [{ invite: '25', kick: Number.NaN, ban: null }, { invite: 0, kick: 50, ban: 50 }],
        [{ invite: Number.POSITIVE_INFINITY, kick: {}, ban: [] }, { invite: 0, kick: 50, ban: 50 }],
    ])('валидирует malformed content %#', (content, expected) => {
        expect(getPowerRequirements(room(100, content))).toEqual(expected);
    });

    it('читает реальное m.room.power_levels и принимает custom thresholds', () => {
        const current = room(100, { invite: 25, kick: 60, ban: 75 });

        expect(getPowerRequirements(current)).toEqual({ invite: 25, kick: 60, ban: 75 });
        expect(current.currentState.getStateEvents).toHaveBeenCalledWith(EventType.RoomPowerLevels, '');
    });
});

describe('canInviteMembers', () => {
    it('разрешает invite на default threshold 0', () => {
        expect(canInviteMembers(room(0))).toBe(true);
    });

    it('применяет custom invite threshold', () => {
        expect(canInviteMembers(room(24, { invite: 25 }))).toBe(false);
        expect(canInviteMembers(room(25, { invite: 25 }))).toBe(true);
    });

    it('запрещает invite без известного текущего участника', () => {
        expect(canInviteMembers(room(null))).toBe(false);
    });
});

describe('canChangeMemberPower', () => {
    it.each([0, 50] as const)('разрешает назначение power %i при достаточных правах', (nextPower) => {
        expect(canChangeMemberPower(room(50), member(), nextPower)).toBe(true);
    });

    it('требует power текущего пользователя не ниже назначаемого', () => {
        expect(canChangeMemberPower(room(49), member(), 50)).toBe(false);
        expect(canChangeMemberPower(room(1), member(), 0)).toBe(true);
    });

    it.each([
        ['join', true],
        ['invite', false],
        ['ban', false],
        ['leave', false],
    ] as const)('для membership %s возвращает %s', (membership, expected) => {
        expect(canChangeMemberPower(room(), member(TARGET, 0, membership), 50)).toBe(expected);
    });

    it('не разрешает arbitrary power level во время выполнения', () => {
        expect(canChangeMemberPower(room(), member(), 25 as 0 | 50)).toBe(false);
    });
});

describe('moderation permissions', () => {
    const cases = [
        ['kick', canKickMember, 'join'],
        ['ban', canBanMember, 'join'],
        ['unban', canUnbanMember, 'ban'],
    ] as const;

    it.each([
        [canKickMember, 'join', true],
        [canKickMember, 'invite', false],
        [canKickMember, 'ban', false],
        [canKickMember, 'leave', false],
        [canBanMember, 'join', true],
        [canBanMember, 'invite', true],
        [canBanMember, 'ban', false],
        [canBanMember, 'leave', false],
        [canUnbanMember, 'join', false],
        [canUnbanMember, 'invite', false],
        [canUnbanMember, 'ban', true],
        [canUnbanMember, 'leave', false],
    ] as const)('проверяет membership %s для действия %#', (permission, membership, expected) => {
        expect(permission(room(), member(TARGET, 0, membership))).toBe(expected);
    });

    it.each(cases)('%s запрещает self-action', (_name, permission, membership) => {
        expect(permission(room(), member(ME, 0, membership))).toBe(false);
    });

    it.each(cases)('%s запрещает действие над равным по power', (_name, permission, membership) => {
        expect(permission(room(50), member(TARGET, 50, membership))).toBe(false);
    });

    it.each(cases)('%s запрещает действие над более сильным пользователем', (_name, permission, membership) => {
        expect(permission(room(50), member(TARGET, 100, membership))).toBe(false);
    });

    it.each(cases)('%s защищает владельца даже от пользователя с большим power', (_name, permission, membership) => {
        expect(permission(room(150), member(TARGET, 100, membership))).toBe(false);
    });

    it.each([
        [canKickMember, 'join', { kick: 60 }, 59, false],
        [canKickMember, 'join', { kick: 60 }, 60, true],
        [canBanMember, 'join', { ban: 75 }, 74, false],
        [canBanMember, 'join', { ban: 75 }, 75, true],
        [canUnbanMember, 'ban', { ban: 75 }, 74, false],
        [canUnbanMember, 'ban', { ban: 75 }, 75, true],
    ] as const)('применяет custom moderation threshold %#', (permission, membership, levels, power, expected) => {
        expect(permission(room(power, levels), member(TARGET, 0, membership))).toBe(expected);
    });

    it.each(cases)('%s использует default threshold 50', (_name, permission, membership) => {
        expect(permission(room(49), member(TARGET, 0, membership))).toBe(false);
        expect(permission(room(50), member(TARGET, 0, membership))).toBe(true);
    });
});

describe('member target protections for role changes', () => {
    it('запрещает self-action', () => {
        expect(canChangeMemberPower(room(), member(ME, 0), 50)).toBe(false);
    });

    it('запрещает equal/higher power и owner target', () => {
        expect(canChangeMemberPower(room(50), member(TARGET, 50), 0)).toBe(false);
        expect(canChangeMemberPower(room(50), member(TARGET, 100), 0)).toBe(false);
        expect(canChangeMemberPower(room(150), member(TARGET, 100), 0)).toBe(false);
    });

    it('запрещает действие при malformed power', () => {
        expect(canChangeMemberPower(room(Number.NaN), member(), 0)).toBe(false);
        expect(canChangeMemberPower(room(), member(TARGET, Number.NaN), 0)).toBe(false);
    });
});

describe('member actions', () => {
    it('вызывает invite с точными roomId и userId', async () => {
        const client = actionClient();

        await expect(inviteRoomMember(ROOM_ID, TARGET)).resolves.toBeUndefined();

        expect(client.invite).toHaveBeenCalledExactlyOnceWith(ROOM_ID, TARGET);
    });

    it.each([0, 50] as const)('вызывает setPowerLevel с точными IDs и power %i', async (power) => {
        const client = actionClient();

        await expect(setRoomMemberPower(ROOM_ID, TARGET, power)).resolves.toBeUndefined();

        expect(client.setPowerLevel).toHaveBeenCalledExactlyOnceWith(ROOM_ID, TARGET, power);
    });

    it('вызывает kick без reason и с точными IDs', async () => {
        const client = actionClient();

        await expect(kickRoomMember(ROOM_ID, TARGET)).resolves.toBeUndefined();

        expect(client.kick).toHaveBeenCalledExactlyOnceWith(ROOM_ID, TARGET);
    });

    it('вызывает ban без reason и с точными IDs', async () => {
        const client = actionClient();

        await expect(banRoomMember(ROOM_ID, TARGET)).resolves.toBeUndefined();

        expect(client.ban).toHaveBeenCalledExactlyOnceWith(ROOM_ID, TARGET);
    });

    it('вызывает unban с точными IDs', async () => {
        const client = actionClient();

        await expect(unbanRoomMember(ROOM_ID, TARGET)).resolves.toBeUndefined();

        expect(client.unban).toHaveBeenCalledExactlyOnceWith(ROOM_ID, TARGET);
    });
});

describe('memberActionErrorMessage', () => {
    it.each([
        [{ errcode: 'M_FORBIDDEN', error: 'token=secret' }, 'Недостаточно прав для выполнения действия.'],
        [new MatrixError({ errcode: 'M_FORBIDDEN' }, 403), 'Недостаточно прав для выполнения действия.'],
        [{ errcode: 'M_NOT_FOUND' }, 'Пользователь не найден.'],
        [{ errcode: 'M_USER_NOT_FOUND' }, 'Пользователь не найден.'],
        [{ errcode: 'M_RATE_LIMITED' }, 'Слишком много попыток. Попробуйте позже.'],
        [{ errcode: 'M_LIMIT_EXCEEDED' }, 'Слишком много попыток. Попробуйте позже.'],
        [new HTTPError('Too many requests', 429), 'Слишком много попыток. Попробуйте позже.'],
        [new ConnectionError('fetch failed'), 'Не удалось связаться с сервером. Проверьте соединение.'],
        [new TypeError('fetch failed'), 'Не удалось связаться с сервером. Проверьте соединение.'],
        [new Error('token=secret'), 'Не удалось выполнить действие. Попробуйте ещё раз.'],
        [null, 'Не удалось выполнить действие. Попробуйте ещё раз.'],
    ])('безопасно классифицирует ошибку %#', (error, expected) => {
        expect(memberActionErrorMessage(error)).toBe(expected);
    });

    it('не раскрывает raw текст неизвестной ошибки', () => {
        const message = memberActionErrorMessage(new Error('token=secret password=secret-password'));

        expect(message).not.toContain('secret');
        expect(message).not.toContain('secret-password');
    });
});
