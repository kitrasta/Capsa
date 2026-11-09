import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { Search, X } from 'lucide-react';
import type { Room, RoomMember } from 'matrix-js-sdk';
import {
    banRoomMember,
    canBanMember,
    canChangeMemberPower,
    canInviteMembers,
    canKickMember,
    canUnbanMember,
    getClient,
    getRoomMemberRole,
    inviteRoomMember,
    kickRoomMember,
    memberActionErrorMessage,
    setRoomMemberPower,
    unbanRoomMember,
} from '../../shared/lib/matrix';
import type { RoomMemberRole } from '../../shared/lib/matrix';
import { getPresenceStore } from '../../shared/lib/presence/PresenceStore';
import { formatPresence } from '../../shared/lib/presence/formatPresence';
import { usePresence } from '../../shared/lib/presence/usePresence';
import { MemberActionConfirm } from './MemberActionConfirm';
import type { MemberModerationAction } from './MemberActionConfirm';
import { useRoomMembers } from './useRoomMembers';
import styles from './RoomMembersPanel.module.css';

interface Props {
    room: Room;
    onClose(): void;
}

const AVATAR_SIZE = 44;
const roleLabels: Record<RoomMemberRole, string> = {
    owner: 'Владелец',
    moderator: 'Модератор',
    member: 'Участник',
};
const membershipLabels = {
    join: 'В комнате',
    invite: 'Приглашён',
    ban: 'Заблокирован',
} as const;

type ListedMember = RoomMember & { membership: 'join' | 'invite' | 'ban' };
type MemberOperationAction = 'invite' | 'power' | MemberModerationAction;

interface MemberOperation {
    id: number;
    key: string;
    roomId: string;
    userId: string;
    action: MemberOperationAction;
    generation: number;
}

interface ActiveConfirmation {
    id: number;
    roomId: string;
    userId: string;
    action: MemberModerationAction;
    generation: number;
    error: string | null;
}

interface InviteFeedback {
    roomId: string;
    generation: number;
    type: 'error' | 'success';
    message: string;
}

interface ActionError {
    operationId: number;
    generation: number;
    message: string;
}

const operationKey = (roomId: string, userId: string, action: MemberOperationAction): string =>
    JSON.stringify([roomId, userId, action]);

const isValidPort = (value?: string): boolean => {
    if (value === undefined) return true;
    const port = Number(value);
    return /^\d+$/.test(value) && Number.isInteger(port) && port >= 1 && port <= 65535;
};

const isValidServerName = (value: string): boolean => {
    if (!value || value.trim() !== value || /[\s@/?#]/.test(value)) return false;

    const ipv6 = /^\[([0-9a-f:.]+)\](?::(\d+))?$/i.exec(value);
    if (ipv6) return ipv6[1].includes(':') && isValidPort(ipv6[2]);
    if (value.startsWith('[') || value.includes(':') && !/:\d+$/.test(value)) return false;

    const match = /^([a-z0-9.-]+)(?::(\d+))?$/i.exec(value);
    if (!match || match[1].length > 253 || match[1].includes('..')) return false;
    const labelsValid = match[1].split('.').every((label) =>
        /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
    );
    return labelsValid && isValidPort(match[2]);
};

const isValidFullMatrixId = (value: string): boolean => {
    const match = /^@([^:@\s]+):(.+)$/.exec(value);
    return Boolean(match?.[1] && match[2] && isValidServerName(match[2]));
};

const useMemberAvatarUrl = (member: RoomMember): string | null => {
    const mxcUrl = member.getMxcAvatarUrl() ?? null;
    const [avatar, setAvatar] = useState<{ mxcUrl: string; url: string } | null>(null);

    useEffect(() => {
        if (!mxcUrl) return;

        let cancelled = false;
        let createdUrl: string | null = null;
        const load = async () => {
            const client = getClient();
            const httpUrl = client.mxcUrlToHttp(
                mxcUrl,
                AVATAR_SIZE,
                AVATAR_SIZE,
                'crop',
                false,
                false,
                true,
            );
            if (!httpUrl) return;
            try {
                const response = await fetch(httpUrl, {
                    headers: { Authorization: `Bearer ${client.getAccessToken()}` },
                });
                if (!response.ok) return;
                const blob = await response.blob();
                if (cancelled) return;
                createdUrl = URL.createObjectURL(blob);
                setAvatar({ mxcUrl, url: createdUrl });
            } catch (error) {
                console.error('Failed to load member avatar:', error);
            }
        };
        void load();

        return () => {
            cancelled = true;
            if (createdUrl) URL.revokeObjectURL(createdUrl);
        };
    }, [mxcUrl]);

    return avatar?.mxcUrl === mxcUrl ? avatar.url : null;
};

const MemberAvatar = ({ member }: { member: RoomMember }) => {
    const avatarUrl = useMemberAvatarUrl(member);
    if (avatarUrl) {
        return <img className={styles.avatar} src={avatarUrl} alt="" width={AVATAR_SIZE} height={AVATAR_SIZE} />;
    }
    return (
        <span className={`${styles.avatar} ${styles.avatarFallback}`} aria-hidden="true">
            {(member.name || member.userId || '?').charAt(0).toUpperCase()}
        </span>
    );
};

interface MemberRowProps {
    room: Room;
    member: ListedMember;
    confirmation: ActiveConfirmation | null;
    pendingActions: MemberOperationAction[];
    actionError: string | null;
    onPowerChange(member: RoomMember, nextPower: 0 | 50): void;
    onOpenConfirmation(member: RoomMember, action: MemberModerationAction): void;
    onConfirm(confirmation: ActiveConfirmation): void;
    onCancel(confirmation: ActiveConfirmation): void;
}

const MemberRow = ({
    room,
    member,
    confirmation,
    pendingActions,
    actionError,
    onPowerChange,
    onOpenConfirmation,
    onConfirm,
    onCancel,
}: MemberRowProps) => {
    const isJoined = member.membership === 'join';
    const presence = usePresence(isJoined ? member.userId : null);
    const role = getRoomMemberRole(member.powerLevel);
    const nextPower = member.powerLevel >= 50 ? 0 : 50;
    const canChangePower = canChangeMemberPower(room, member, nextPower);
    const canKick = canKickMember(room, member);
    const canBan = canBanMember(room, member);
    const canUnban = canUnbanMember(room, member);
    const rowPending = pendingActions.length > 0;

    return (
        <li className={styles.memberRow} data-user-id={member.userId}>
            <MemberAvatar member={member} />
            <div className={styles.memberInfo}>
                <span className={styles.memberName}>{member.name || member.userId}</span>
                <span className={styles.memberId}>{member.userId}</span>
                <span className={styles.memberMeta}>
                    <span>{membershipLabels[member.membership]}</span>
                    <span>{roleLabels[role]}</span>
                    <span>Уровень: {member.powerLevel}</span>
                </span>
                {isJoined && (
                    <span className={styles.presence}>
                        <span className={`${styles.presenceDot} ${styles[presence.kind]}`} aria-hidden="true" />
                        {formatPresence(presence)}
                    </span>
                )}
            </div>
            {(canChangePower || canKick || canBan || canUnban) && (
                <div className={styles.memberActions}>
                    {canChangePower && (
                        <button
                            className={styles.actionButton}
                            type="button"
                            onClick={() => onPowerChange(member, nextPower)}
                            disabled={rowPending}
                        >
                            {nextPower === 50 ? 'Сделать модератором' : 'Снять роль модератора'}
                        </button>
                    )}
                    {canKick && (
                        <button
                            className={styles.actionButton}
                            type="button"
                            onClick={() => onOpenConfirmation(member, 'kick')}
                            disabled={rowPending}
                        >
                            Исключить
                        </button>
                    )}
                    {canBan && (
                        <button
                            className={styles.actionButton}
                            type="button"
                            onClick={() => onOpenConfirmation(member, 'ban')}
                            disabled={rowPending}
                        >
                            Заблокировать
                        </button>
                    )}
                    {canUnban && (
                        <button
                            className={styles.actionButton}
                            type="button"
                            onClick={() => onOpenConfirmation(member, 'unban')}
                            disabled={rowPending}
                        >
                            Разблокировать
                        </button>
                    )}
                </div>
            )}
            {actionError && <p className={styles.rowError} role="alert">{actionError}</p>}
            {confirmation && (
                <MemberActionConfirm
                    key={confirmation.id}
                    userId={member.userId}
                    action={confirmation.action}
                    pending={pendingActions.includes(confirmation.action)}
                    error={confirmation.error}
                    onConfirm={() => onConfirm(confirmation)}
                    onCancel={() => onCancel(confirmation)}
                />
            )}
        </li>
    );
};

interface SectionProps {
    title: 'В комнате' | 'Приглашены' | 'Заблокированы';
    room: Room;
    members: ListedMember[];
    currentUserId: string | null;
    presenceStore: ReturnType<typeof getPresenceStore>;
    hasSearch: boolean;
    confirmation: ActiveConfirmation | null;
    pendingOperations: MemberOperation[];
    actionErrors: Record<string, ActionError>;
    generation: number;
    onPowerChange(member: RoomMember, nextPower: 0 | 50): void;
    onOpenConfirmation(member: RoomMember, action: MemberModerationAction): void;
    onConfirm(confirmation: ActiveConfirmation): void;
    onCancel(confirmation: ActiveConfirmation): void;
}

const MemberSection = ({
    title,
    room,
    members,
    currentUserId,
    presenceStore,
    hasSearch,
    confirmation,
    pendingOperations,
    actionErrors,
    generation,
    onPowerChange,
    onOpenConfirmation,
    onConfirm,
    onCancel,
}: SectionProps) => {
    const headingId = useId();
    const sorted = [...members].sort((a, b) => {
        if (a.userId === currentUserId) return -1;
        if (b.userId === currentUserId) return 1;
        if (a.membership === 'join' && b.membership === 'join') {
            const aPresence = presenceStore.getSnapshot(a.userId).kind;
            const bPresence = presenceStore.getSnapshot(b.userId).kind;
            const aRank = aPresence === 'online' || aPresence === 'unavailable' ? 0 : 1;
            const bRank = bPresence === 'online' || bPresence === 'unavailable' ? 0 : 1;
            if (aRank !== bRank) return aRank - bRank;
        }
        if (a.powerLevel !== b.powerLevel) return b.powerLevel - a.powerLevel;
        return (a.name || a.userId).localeCompare(b.name || b.userId, 'ru', { sensitivity: 'base' })
            || a.userId.localeCompare(b.userId);
    });

    return (
        <section className={styles.section} aria-labelledby={headingId}>
            <h3 className={styles.sectionTitle} id={headingId}>{title} <span>{members.length}</span></h3>
            {sorted.length > 0 ? (
                <ul className={styles.memberList}>
                    {sorted.map((member) => {
                        const error = actionErrors[operationKey(room.roomId, member.userId, 'power')];
                        return (
                            <MemberRow
                                key={member.userId}
                                room={room}
                                member={member}
                                confirmation={confirmation?.userId === member.userId ? confirmation : null}
                                pendingActions={pendingOperations
                                    .filter((operation) => operation.roomId === room.roomId && operation.userId === member.userId)
                                    .map((operation) => operation.action)}
                                actionError={error?.generation === generation ? error.message : null}
                                onPowerChange={onPowerChange}
                                onOpenConfirmation={onOpenConfirmation}
                                onConfirm={onConfirm}
                                onCancel={onCancel}
                            />
                        );
                    })}
                </ul>
            ) : (
                <p className={styles.empty}>{hasSearch ? 'Никого не найдено' : 'Нет участников в этой секции'}</p>
            )}
        </section>
    );
};

export const RoomMembersPanel = ({ room, onClose }: Props) => {
    const { members } = useRoomMembers(room);
    const [searchState, setSearchState] = useState({ roomId: room.roomId, value: '' });
    const [inviteInputState, setInviteInputState] = useState({ roomId: room.roomId, generation: 0, value: '' });
    const [inviteFeedback, setInviteFeedback] = useState<InviteFeedback | null>(null);
    const [confirmation, setConfirmation] = useState<ActiveConfirmation | null>(null);
    const [pendingOperations, setPendingOperations] = useState<MemberOperation[]>([]);
    const [actionErrors, setActionErrors] = useState<Record<string, ActionError>>({});
    const pendingOperationIds = useRef(new Map<string, number>());
    const operationCounter = useRef(0);
    const confirmationCounter = useRef(0);
    const panelRef = useRef<HTMLElement | null>(null);
    const previousFocus = useRef<HTMLElement | null>(
        document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );
    const lifecycle = useRef({ roomId: room.roomId, generation: 0, isOpen: true });
    if (lifecycle.current.roomId !== room.roomId) {
        lifecycle.current = {
            roomId: room.roomId,
            generation: lifecycle.current.generation + 1,
            isOpen: true,
        };
    }
    const generation = lifecycle.current.generation;
    const search = searchState.roomId === room.roomId ? searchState.value : '';
    const inviteInput = inviteInputState.roomId === room.roomId && inviteInputState.generation === generation
        ? inviteInputState.value
        : '';
    const client = getClient();
    const currentUserId = client.getUserId();
    const presenceStore = getPresenceStore(client);
    const joinedIds = useMemo(
        () => members.filter((member) => member.membership === 'join').map((member) => member.userId).sort(),
        [members],
    );
    const subscribeToPresence = useCallback((onChange: () => void) => {
        const unsubscribers = joinedIds.map((userId) => presenceStore.subscribe(userId, onChange));
        return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
    }, [joinedIds, presenceStore]);
    const getPresenceRevision = useCallback(
        () => joinedIds.map((userId) => presenceStore.getSnapshot(userId).kind).join('|'),
        [joinedIds, presenceStore],
    );
    useSyncExternalStore(subscribeToPresence, getPresenceRevision, getPresenceRevision);

    const handleClose = useCallback(() => {
        lifecycle.current.isOpen = false;
        lifecycle.current.generation += 1;
        setConfirmation(null);
        setInviteFeedback(null);
        onClose();
    }, [onClose]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                handleClose();
                return;
            }
            if (event.key !== 'Tab' || !panelRef.current) return;

            const focusable = Array.from(panelRef.current.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
            ));
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            const active = document.activeElement;
            const outsidePanel = !panelRef.current.contains(active);
            if (event.shiftKey && (active === first || outsidePanel)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && (active === last || outsidePanel)) {
                event.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [handleClose]);

    useEffect(() => {
        const target = previousFocus.current;
        return () => {
            if (target?.isConnected) target.focus();
        };
    }, []);

    useEffect(() => () => {
        lifecycle.current.isOpen = false;
        lifecycle.current.generation += 1;
    }, []);

    const isCurrentLifecycle = (operation: MemberOperation): boolean =>
        lifecycle.current.isOpen &&
        lifecycle.current.roomId === operation.roomId &&
        lifecycle.current.generation === operation.generation;

    const beginOperation = (userId: string, action: MemberOperationAction): MemberOperation | null => {
        const key = operationKey(room.roomId, userId, action);
        if (pendingOperationIds.current.has(key)) return null;
        const operation: MemberOperation = {
            id: ++operationCounter.current,
            key,
            roomId: room.roomId,
            userId,
            action,
            generation,
        };
        pendingOperationIds.current.set(key, operation.id);
        setPendingOperations((current) => [...current, operation]);
        return operation;
    };

    const isCurrentOperation = (operation: MemberOperation): boolean =>
        pendingOperationIds.current.get(operation.key) === operation.id && isCurrentLifecycle(operation);

    const finishOperation = (operation: MemberOperation) => {
        if (pendingOperationIds.current.get(operation.key) !== operation.id) return;
        pendingOperationIds.current.delete(operation.key);
        setPendingOperations((current) => current.filter((item) => item.id !== operation.id));
    };

    const submitInvite = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!canInviteMembers(room)) return;
        const userId = inviteInput.trim();
        if (!isValidFullMatrixId(userId)) {
            setInviteFeedback({
                roomId: room.roomId,
                generation,
                type: 'error',
                message: 'Введите полный Matrix ID в формате @user:server.',
            });
            return;
        }

        const operation = beginOperation(userId, 'invite');
        if (!operation) return;
        setInviteFeedback(null);
        try {
            await inviteRoomMember(room.roomId, userId);
            if (!isCurrentOperation(operation)) return;
            setInviteInputState({ roomId: room.roomId, generation, value: '' });
            setInviteFeedback({
                roomId: room.roomId,
                generation,
                type: 'success',
                message: 'Приглашение отправлено.',
            });
        } catch (error) {
            if (!isCurrentOperation(operation)) return;
            setInviteFeedback({
                roomId: room.roomId,
                generation,
                type: 'error',
                message: memberActionErrorMessage(error),
            });
        } finally {
            finishOperation(operation);
        }
    };

    const changePower = async (member: RoomMember, nextPower: 0 | 50) => {
        const target = members.find((item) => item.userId === member.userId);
        if (!target || !canChangeMemberPower(room, target, nextPower)) return;
        const operation = beginOperation(target.userId, 'power');
        if (!operation) return;
        setActionErrors((current) => {
            const next = { ...current };
            delete next[operation.key];
            return next;
        });
        try {
            await setRoomMemberPower(room.roomId, target.userId, nextPower);
        } catch (error) {
            if (!isCurrentOperation(operation)) return;
            setActionErrors((current) => ({
                ...current,
                [operation.key]: {
                    operationId: operation.id,
                    generation,
                    message: memberActionErrorMessage(error),
                },
            }));
        } finally {
            finishOperation(operation);
        }
    };

    const openConfirmation = (member: RoomMember, action: MemberModerationAction) => {
        setConfirmation({
            id: ++confirmationCounter.current,
            roomId: room.roomId,
            userId: member.userId,
            action,
            generation,
            error: null,
        });
    };

    const confirmModeration = async (requested: ActiveConfirmation) => {
        if (confirmation?.id !== requested.id || confirmation.generation !== generation) return;
        const target = members.find((member) => member.userId === requested.userId);
        if (!target) return;
        const allowed = requested.action === 'kick'
            ? canKickMember(room, target)
            : requested.action === 'ban'
                ? canBanMember(room, target)
                : canUnbanMember(room, target);
        if (!allowed) return;
        const operation = beginOperation(requested.userId, requested.action);
        if (!operation) return;
        setConfirmation((current) => current?.id === requested.id ? { ...current, error: null } : current);

        try {
            const action = requested.action === 'kick'
                ? kickRoomMember
                : requested.action === 'ban'
                    ? banRoomMember
                    : unbanRoomMember;
            await action(room.roomId, requested.userId);
            if (!isCurrentOperation(operation)) return;
            setConfirmation((current) => current?.id === requested.id ? null : current);
        } catch (error) {
            if (!isCurrentOperation(operation)) return;
            const message = memberActionErrorMessage(error);
            setConfirmation((current) => current?.id === requested.id ? { ...current, error: message } : current);
        } finally {
            finishOperation(operation);
        }
    };

    const cancelConfirmation = (requested: ActiveConfirmation) => {
        setConfirmation((current) => current?.id === requested.id ? null : current);
    };

    const query = search.trim().toLocaleLowerCase();
    const visible = members.filter((member): member is ListedMember => {
        if (member.membership !== 'join' && member.membership !== 'invite' && member.membership !== 'ban') {
            return false;
        }
        return !query
            || (member.name || '').toLocaleLowerCase().includes(query)
            || member.userId.toLocaleLowerCase().includes(query);
    });
    const activeConfirmation = confirmation?.roomId === room.roomId && confirmation.generation === generation
        ? confirmation
        : null;
    const activeInviteFeedback = inviteFeedback?.roomId === room.roomId && inviteFeedback.generation === generation
        ? inviteFeedback
        : null;
    const invitePending = pendingOperations.some((operation) =>
        operation.roomId === room.roomId && operation.action === 'invite',
    );
    const sectionProps = {
        room,
        currentUserId,
        presenceStore,
        hasSearch: Boolean(query),
        confirmation: activeConfirmation,
        pendingOperations,
        actionErrors,
        generation,
        onPowerChange: changePower,
        onOpenConfirmation: openConfirmation,
        onConfirm: confirmModeration,
        onCancel: cancelConfirmation,
    };

    return (
        <aside ref={panelRef} className={styles.panel} role="dialog" aria-modal="true" aria-label="Участники">
            <header className={styles.header}>
                <h2>Участники</h2>
                <button className={styles.closeButton} type="button" onClick={handleClose} aria-label="Закрыть панель участников">
                    <X size={20} />
                </button>
            </header>
            {canInviteMembers(room) && (
                <form className={styles.inviteForm} aria-label="Приглашение участника" onSubmit={submitInvite} noValidate>
                    <label className={styles.inviteLabel} htmlFor="room-member-invite">Matrix ID участника</label>
                    <div className={styles.inviteControls}>
                        <input
                            id="room-member-invite"
                            type="text"
                            value={inviteInput}
                            onChange={(event) => {
                                setInviteInputState({ roomId: room.roomId, generation, value: event.target.value });
                                setInviteFeedback(null);
                            }}
                            placeholder="@user:server"
                            autoComplete="off"
                            disabled={invitePending}
                        />
                        <button className={styles.primaryButton} type="submit" disabled={invitePending}>
                            Пригласить
                        </button>
                    </div>
                    {activeInviteFeedback && (
                        <p
                            className={activeInviteFeedback.type === 'error' ? styles.error : styles.success}
                            role={activeInviteFeedback.type === 'error' ? 'alert' : 'status'}
                        >
                            {activeInviteFeedback.message}
                        </p>
                    )}
                </form>
            )}
            <div className={styles.search}>
                <Search size={18} aria-hidden="true" />
                <input
                    type="text"
                    value={search}
                    onChange={(event) => setSearchState({ roomId: room.roomId, value: event.target.value })}
                    placeholder="Имя или Matrix ID"
                    aria-label="Поиск участников"
                    autoFocus
                />
            </div>
            <div className={styles.sections}>
                <MemberSection title="В комнате" members={visible.filter((member) => member.membership === 'join')} {...sectionProps} />
                <MemberSection title="Приглашены" members={visible.filter((member) => member.membership === 'invite')} {...sectionProps} />
                <MemberSection title="Заблокированы" members={visible.filter((member) => member.membership === 'ban')} {...sectionProps} />
            </div>
        </aside>
    );
};
