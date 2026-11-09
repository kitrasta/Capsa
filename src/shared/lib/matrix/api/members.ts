import { ConnectionError, EventType, HTTPError } from 'matrix-js-sdk';
import type { Room, RoomMember } from 'matrix-js-sdk';
import { getClient } from '../client';

export type RoomMemberRole = 'owner' | 'moderator' | 'member';

interface PowerRequirements {
    invite: number;
    kick: number;
    ban: number;
}

const isPowerLevel = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);

const getCurrentMember = (room: Room): RoomMember | null => {
    const userId = getClient().getUserId();
    return userId ? room.getMember(userId) : null;
};

export const getRoomMemberRole = (powerLevel: number): RoomMemberRole => {
    if (powerLevel >= 100) return 'owner';
    if (powerLevel >= 50) return 'moderator';
    return 'member';
};

export const getPowerRequirements = (room: Room): PowerRequirements => {
    const content: unknown = room.currentState
        ?.getStateEvents(EventType.RoomPowerLevels, '')
        ?.getContent();
    const levels = content != null && typeof content === 'object'
        ? content as Record<string, unknown>
        : {};
    const levelOrDefault = (key: keyof PowerRequirements, fallback: number): number =>
        isPowerLevel(levels[key]) ? levels[key] : fallback;

    return {
        invite: levelOrDefault('invite', 0),
        kick: levelOrDefault('kick', 50),
        ban: levelOrDefault('ban', 50),
    };
};

export const canInviteMembers = (room: Room): boolean => {
    const currentPower = getCurrentMember(room)?.powerLevel;
    return isPowerLevel(currentPower) && currentPower >= getPowerRequirements(room).invite;
};

const canModerateMember = (
    room: Room,
    target: RoomMember,
    requiredPower: number,
    allowedMemberships: Array<RoomMember['membership']>,
): boolean => {
    const currentUserId = getClient().getUserId();
    const currentPower = currentUserId ? room.getMember(currentUserId)?.powerLevel : undefined;

    return currentUserId !== null &&
        target.userId !== currentUserId &&
        allowedMemberships.includes(target.membership) &&
        isPowerLevel(currentPower) &&
        isPowerLevel(target.powerLevel) &&
        target.powerLevel < 100 &&
        currentPower > target.powerLevel &&
        currentPower >= requiredPower;
};

export const canChangeMemberPower = (
    room: Room,
    target: RoomMember,
    nextPower: 0 | 50,
): boolean =>
    (nextPower === 0 || nextPower === 50) &&
    canModerateMember(room, target, nextPower, ['join']);

export const canKickMember = (room: Room, target: RoomMember): boolean =>
    canModerateMember(room, target, getPowerRequirements(room).kick, ['join']);

export const canBanMember = (room: Room, target: RoomMember): boolean =>
    canModerateMember(room, target, getPowerRequirements(room).ban, ['join', 'invite']);

export const canUnbanMember = (room: Room, target: RoomMember): boolean =>
    canModerateMember(room, target, getPowerRequirements(room).ban, ['ban']);

export const inviteRoomMember = async (roomId: string, userId: string): Promise<void> => {
    await getClient().invite(roomId, userId);
};

export const setRoomMemberPower = async (
    roomId: string,
    userId: string,
    nextPower: 0 | 50,
): Promise<void> => {
    await getClient().setPowerLevel(roomId, userId, nextPower);
};

export const kickRoomMember = async (roomId: string, userId: string): Promise<void> => {
    await getClient().kick(roomId, userId);
};

export const banRoomMember = async (roomId: string, userId: string): Promise<void> => {
    await getClient().ban(roomId, userId);
};

export const unbanRoomMember = async (roomId: string, userId: string): Promise<void> => {
    await getClient().unban(roomId, userId);
};

const hasErrcode = (error: unknown, ...codes: string[]): boolean =>
    error != null &&
    typeof error === 'object' &&
    'errcode' in error &&
    codes.includes((error as { errcode?: unknown }).errcode as string);

export const memberActionErrorMessage = (error: unknown): string => {
    if (hasErrcode(error, 'M_FORBIDDEN')) {
        return 'Недостаточно прав для выполнения действия.';
    }
    if (hasErrcode(error, 'M_NOT_FOUND', 'M_USER_NOT_FOUND')) {
        return 'Пользователь не найден.';
    }
    if (
        hasErrcode(error, 'M_RATE_LIMITED', 'M_LIMIT_EXCEEDED') ||
        (error instanceof HTTPError && error.isRateLimitError())
    ) {
        return 'Слишком много попыток. Попробуйте позже.';
    }
    if (error instanceof ConnectionError || error instanceof TypeError) {
        return 'Не удалось связаться с сервером. Проверьте соединение.';
    }
    return 'Не удалось выполнить действие. Попробуйте ещё раз.';
};
