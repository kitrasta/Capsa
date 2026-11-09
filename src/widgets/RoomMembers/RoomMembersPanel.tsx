import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { Search, X } from 'lucide-react';
import type { Room, RoomMember } from 'matrix-js-sdk';
import { getClient, getRoomMemberRole } from '../../shared/lib/matrix';
import type { RoomMemberRole } from '../../shared/lib/matrix';
import { getPresenceStore } from '../../shared/lib/presence/PresenceStore';
import { formatPresence } from '../../shared/lib/presence/formatPresence';
import { usePresence } from '../../shared/lib/presence/usePresence';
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

const MemberRow = ({ member }: { member: ListedMember }) => {
    const isJoined = member.membership === 'join';
    const presence = usePresence(isJoined ? member.userId : null);
    const role = getRoomMemberRole(member.powerLevel);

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
        </li>
    );
};

interface SectionProps {
    title: 'В комнате' | 'Приглашены' | 'Заблокированы';
    members: ListedMember[];
    currentUserId: string | null;
    presenceStore: ReturnType<typeof getPresenceStore>;
    hasSearch: boolean;
}

const MemberSection = ({ title, members, currentUserId, presenceStore, hasSearch }: SectionProps) => {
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
                    {sorted.map((member) => <MemberRow key={member.userId} member={member} />)}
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
    const search = searchState.roomId === room.roomId ? searchState.value : '';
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

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    const query = search.trim().toLocaleLowerCase();
    const visible = members.filter((member): member is ListedMember => {
        if (member.membership !== 'join' && member.membership !== 'invite' && member.membership !== 'ban') {
            return false;
        }
        return !query
            || (member.name || '').toLocaleLowerCase().includes(query)
            || member.userId.toLocaleLowerCase().includes(query);
    });

    return (
        <aside className={styles.panel} role="dialog" aria-modal="true" aria-label="Участники">
            <header className={styles.header}>
                <h2>Участники</h2>
                <button className={styles.closeButton} type="button" onClick={onClose} aria-label="Закрыть панель участников">
                    <X size={20} />
                </button>
            </header>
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
                <MemberSection title="В комнате" members={visible.filter((member) => member.membership === 'join')} currentUserId={currentUserId} presenceStore={presenceStore} hasSearch={Boolean(query)} />
                <MemberSection title="Приглашены" members={visible.filter((member) => member.membership === 'invite')} currentUserId={currentUserId} presenceStore={presenceStore} hasSearch={Boolean(query)} />
                <MemberSection title="Заблокированы" members={visible.filter((member) => member.membership === 'ban')} currentUserId={currentUserId} presenceStore={presenceStore} hasSearch={Boolean(query)} />
            </div>
        </aside>
    );
};
