// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { MatrixClient, Room, RoomMember } from 'matrix-js-sdk';
import { getClient } from '../../shared/lib/matrix';
import { getPresenceStore } from '../../shared/lib/presence/PresenceStore';
import type { PresenceSnapshot } from '../../shared/lib/presence/PresenceStore';
import { usePresence } from '../../shared/lib/presence/usePresence';
import { RoomMembersPanel } from './RoomMembersPanel';

vi.mock('../../shared/lib/matrix', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../shared/lib/matrix')>()),
    getClient: vi.fn(),
}));
vi.mock('../../shared/lib/presence/PresenceStore', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../shared/lib/presence/PresenceStore')>()),
    getPresenceStore: vi.fn(),
}));
vi.mock('../../shared/lib/presence/usePresence', () => ({ usePresence: vi.fn() }));

const MY_ID = '@me:example.org';
const unknownPresence: PresenceSnapshot = {
    kind: 'unknown',
    lastActiveTs: null,
    statusMessage: null,
};
const presence = new Map<string, PresenceSnapshot>();

const makeMember = (
    userId: string,
    name: string,
    membership: RoomMember['membership'] = 'join',
    powerLevel = 0,
): RoomMember => ({
    roomId: '!room:example.org',
    userId,
    name,
    membership,
    powerLevel,
    getMxcAvatarUrl: () => null,
}) as unknown as RoomMember;

const makeRoom = (members: RoomMember[]): Room => ({
    roomId: '!room:example.org',
    getMembers: () => members,
}) as unknown as Room;

const renderPanel = (room: Room, onClose = vi.fn()) => {
    const view = render(<RoomMembersPanel room={room} onClose={onClose} />);
    return { ...view, onClose };
};

beforeEach(() => {
    vi.clearAllMocks();
    presence.clear();
    vi.mocked(getClient).mockReturnValue({
        getUserId: () => MY_ID,
        on: vi.fn(),
        off: vi.fn(),
    } as unknown as MatrixClient);
    vi.mocked(getPresenceStore).mockReturnValue({
        getSnapshot: (userId: string) => presence.get(userId) ?? unknownPresence,
        subscribe: () => () => undefined,
    } as unknown as ReturnType<typeof getPresenceStore>);
    vi.mocked(usePresence).mockImplementation((userId) => (
        userId ? presence.get(userId) ?? unknownPresence : unknownPresence
    ));
});

afterEach(cleanup);

describe('RoomMembersPanel', () => {
    it('groups joined, invited and banned members with identity and role copy', () => {
        renderPanel(makeRoom([
            makeMember('@owner:example.org', 'Олег', 'join', 100),
            makeMember('@mod:example.org', 'Мария', 'join', 50),
            makeMember('@invited:example.org', 'Иван', 'invite'),
            makeMember('@banned:example.org', 'Борис', 'ban'),
        ]));

        const joined = screen.getByRole('region', { name: /^В комнате/ });
        expect(within(joined).getByText('Олег')).toBeTruthy();
        expect(within(joined).getByText('@owner:example.org')).toBeTruthy();
        expect(within(joined).getByText('Владелец')).toBeTruthy();
        expect(within(joined).getByText('Уровень: 100')).toBeTruthy();
        expect(within(joined).getByText('Модератор')).toBeTruthy();
        expect(within(screen.getByRole('region', { name: /^Приглашены/ })).getByText('Иван')).toBeTruthy();
        expect(within(screen.getByRole('region', { name: /^Заблокированы/ })).getByText('Борис')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Исключить' })).toBeNull();
    });

    it('searches case-insensitively by localized name and full Matrix ID', () => {
        renderPanel(makeRoom([
            makeMember('@alice:example.org', 'Алиса'),
            makeMember('@bob:example.org', 'Боб'),
        ]));
        const search = screen.getByRole('textbox', { name: 'Поиск участников' });

        fireEvent.change(search, { target: { value: 'али' } });
        expect(screen.getByText('Алиса')).toBeTruthy();
        expect(screen.queryByText('Боб')).toBeNull();

        fireEvent.change(search, { target: { value: '@BOB:EXAMPLE.ORG' } });
        expect(screen.getByText('Боб')).toBeTruthy();
        expect(screen.queryByText('Алиса')).toBeNull();
    });

    it('shows presence for joined users and no membership presence for other sections', () => {
        presence.set('@online:example.org', { ...unknownPresence, kind: 'online' });
        presence.set('@away:example.org', { ...unknownPresence, kind: 'unavailable' });
        renderPanel(makeRoom([
            makeMember('@online:example.org', 'Онлайн'),
            makeMember('@away:example.org', 'Отошёл'),
            makeMember('@invited:example.org', 'Приглашён', 'invite'),
        ]));

        expect(screen.getByText('онлайн')).toBeTruthy();
        expect(screen.getByText('нет на месте')).toBeTruthy();
        expect(screen.queryByText('Статус неизвестен')).toBeNull();
        expect(usePresence).toHaveBeenCalledWith('@online:example.org');
        expect(usePresence).toHaveBeenCalledWith('@away:example.org');
        expect(usePresence).toHaveBeenCalledWith(null);
    });

    it('sorts current user, online/away, descending power and localized name', () => {
        const ids = ['@me:example.org', '@alice:example.org', '@bob:example.org', '@carol:example.org', '@dave:example.org'];
        presence.set('@me:example.org', { ...unknownPresence, kind: 'offline' });
        presence.set('@alice:example.org', { ...unknownPresence, kind: 'offline' });
        presence.set('@bob:example.org', { ...unknownPresence, kind: 'online' });
        presence.set('@carol:example.org', { ...unknownPresence, kind: 'unavailable' });
        presence.set('@dave:example.org', { ...unknownPresence, kind: 'online' });
        renderPanel(makeRoom([
            makeMember(ids[1], 'Алиса', 'join', 100),
            makeMember(ids[0], 'Я'),
            makeMember(ids[2], 'Боб', 'join', 50),
            makeMember(ids[3], 'Каролина'),
            makeMember(ids[4], 'Дейв', 'join', 100),
        ]));

        const rows = within(screen.getByRole('region', { name: /^В комнате/ })).getAllByRole('listitem');
        expect(rows.map((row) => row.getAttribute('data-user-id'))).toEqual([
            '@me:example.org',
            '@dave:example.org',
            '@bob:example.org',
            '@carol:example.org',
            '@alice:example.org',
        ]);
    });

    it('shows empty joined and search states', () => {
        renderPanel(makeRoom([]));
        expect(screen.getAllByText('Нет участников в этой секции')).toHaveLength(3);

        fireEvent.change(screen.getByRole('textbox', { name: 'Поиск участников' }), {
            target: { value: 'никого' },
        });
        expect(screen.getAllByText('Никого не найдено')).toHaveLength(3);
    });

    it('closes from the close button and Escape', () => {
        const { onClose } = renderPanel(makeRoom([]));
        fireEvent.click(screen.getByRole('button', { name: 'Закрыть панель участников' }));
        expect(onClose).toHaveBeenCalledTimes(1);

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(2);
    });
});
