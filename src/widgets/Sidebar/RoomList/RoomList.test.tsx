// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { RoomEvent } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, Room } from 'matrix-js-sdk';
import type { PresenceSnapshot } from '../../../shared/lib/presence/PresenceStore';

const mocks = vi.hoisted(() => ({
    getClient: vi.fn(),
    getSpaceChildSummaries: vi.fn(),
    getDmOtherUserId: vi.fn(),
    usePresence: vi.fn(),
}));

vi.mock('../../../shared/lib/matrix', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../shared/lib/matrix')>()),
    getClient: mocks.getClient,
    getSpaceChildSummaries: mocks.getSpaceChildSummaries,
    getDmOtherUserId: mocks.getDmOtherUserId,
}));
vi.mock('../../../shared/lib/presence/usePresence', () => ({
    usePresence: mocks.usePresence,
}));
vi.mock('./RoomListItemContainer', () => ({
    default: ({ room }: { room: Room }) => (
        <button data-testid="joined-room">{room.name}</button>
    ),
}));

import RoomList from './RoomList';

const makeRoom = (
    roomId: string,
    name: string,
    timestamp: number,
    isSpace = false,
): Room =>
    ({
        roomId,
        name,
        isSpaceRoom: () => isSpace,
        getMyMembership: () => 'join',
        getLastActiveTimestamp: () => timestamp,
        getLastLiveEvent: () => null,
        getMxcAvatarUrl: () => null,
        getRoomUnreadNotificationCount: () => 0,
        getMember: () => undefined,
        getMembers: () => [],
        currentState: { getStateEvents: () => [] },
        on: vi.fn(),
        off: vi.fn(),
    }) as unknown as Room;

const childEvent = (roomId: string): MatrixEvent => ({
    getStateKey: () => roomId,
    getContent: () => ({ via: ['example.org'] }),
}) as unknown as MatrixEvent;

const setChildren = (space: Room, roomIds: string[]) => {
    Object.defineProperty(space.currentState, 'getStateEvents', {
        value: () => roomIds.map(childEvent),
    });
};

const setupClient = (rooms: Room[]) => {
    const client = {
        getRooms: () => rooms,
        getRoom: (roomId: string) => rooms.find((room) => room.roomId === roomId) ?? null,
        getUserId: () => '@me:example.org',
        getAccountData: () => null,
        on: vi.fn(),
        off: vi.fn(),
    };
    mocks.getClient.mockReturnValue(client as unknown as MatrixClient);
    mocks.getSpaceChildSummaries.mockResolvedValue(new Map());
    mocks.getDmOtherUserId.mockReturnValue(null);
    mocks.usePresence.mockReturnValue({
        kind: 'unknown',
        lastActiveTs: null,
        statusMessage: null,
    } satisfies PresenceSnapshot);
};

const LocationProbe = () => {
    const { pathname } = useLocation();
    return <output data-testid="location">{pathname}</output>;
};

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
});

describe('RoomList', () => {
    it('показывает постоянные фильтры и Space как папку с числом комнат, unread и chevron', () => {
        const group = makeRoom('!group:example.org', 'Группа', 100);
        group.getRoomUnreadNotificationCount = () => 2;
        const space = makeRoom('!space:example.org', 'Space', 0, true);
        setChildren(space, [group.roomId]);
        const direct = makeRoom('!direct:example.org', 'Личный чат', 300);
        const channel = makeRoom('!channel:example.org', 'Канал', 200);
        setupClient([group, space, direct, channel]);

        render(
            <MemoryRouter initialEntries={['/chats']}>
                <RoomList />
            </MemoryRouter>,
        );

        const filters = screen.getByRole('group', { name: 'Фильтры чатов' });
        expect(within(filters).getAllByRole('button').map((button) => button.textContent)).toEqual([
            'Все',
            'Новые',
            'Личные',
        ]);
        expect(within(filters).queryByRole('button', { name: 'Space' })).toBeNull();
        const folder = screen.getByRole('button', { name: 'Space 2' });
        expect(within(folder).getByText('1 комната')).toBeTruthy();
        expect(within(folder).getByText('2')).toBeTruthy();
        expect(folder.querySelector('svg.lucide-chevron-right')).not.toBeNull();
        expect(screen.getAllByTestId('joined-room').map((button) => button.textContent)).toEqual([
            'Личный чат',
            'Канал',
        ]);
        expect(screen.queryByText('Группа')).toBeNull();
    });

    it('обновляет aggregate unread скрытого Space и показывает его в фильтре Новые', () => {
        let hiddenUnread = 0;
        let hiddenHandler: (() => void) | undefined;
        const hidden = makeRoom('!hidden:example.org', 'Скрытая', 10);
        hidden.getRoomUnreadNotificationCount = () => hiddenUnread;
        hidden.on = vi.fn((event: string, handler: () => void) => {
            if (event === RoomEvent.UnreadNotifications) hiddenHandler = handler;
        }) as never;
        hidden.off = vi.fn((event: string, handler: () => void) => {
            if (event === RoomEvent.UnreadNotifications && hiddenHandler === handler) {
                hiddenHandler = undefined;
            }
        }) as never;
        const root = makeRoom('!root:example.org', 'Сообщество', 0, true);
        setChildren(root, [hidden.roomId]);
        setupClient([hidden, root]);

        render(<MemoryRouter initialEntries={['/chats']}><RoomList /></MemoryRouter>);
        fireEvent.click(screen.getByRole('button', { name: 'Новые' }));
        expect(screen.queryByRole('button', { name: /Сообщество/ })).toBeNull();

        hiddenUnread = 2;
        act(() => hiddenHandler?.());

        expect(screen.getByRole('button', { name: 'Сообщество 2' })).toBeTruthy();
    });

    it('склоняет подпись числа комнат с учётом исключений', () => {
        const counts = [0, 2, 5, 11, 21, 22];
        const spaces = counts.map((count, index) => {
            const space = makeRoom(`!space-${index}:example.org`, `Space ${count}`, 0, true);
            setChildren(space, Array.from({ length: count }, (_, child) => `!child-${index}-${child}:example.org`));
            return space;
        });
        setupClient(spaces);

        render(<MemoryRouter initialEntries={['/chats']}><RoomList /></MemoryRouter>);

        for (const label of ['0 комнат', '2 комнаты', '5 комнат', '11 комнат', '21 комната', '22 комнаты']) {
            expect(screen.getByText(label)).toBeTruthy();
        }
    });

    it('открывает Space по URL, не заменяя корневой список его детьми', () => {
        const child = makeRoom('!child:example.org', 'Дочерняя', 20);
        const outside = makeRoom('!outside:example.org', 'Снаружи', 30);
        const root = makeRoom('!root:example.org', 'Компания', 0, true);
        setChildren(root, [child.roomId]);
        setupClient([root, child, outside]);

        render(
            <MemoryRouter initialEntries={['/chats']}>
                <RoomList />
                <LocationProbe />
            </MemoryRouter>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Компания' }));

        expect(screen.getByTestId('location').textContent).toBe('/spaces/!root%3Aexample.org');
        expect(screen.getByRole('button', { name: 'Компания' })).toBeTruthy();
        expect(screen.getByText('Снаружи')).toBeTruthy();
        expect(screen.queryByText('Дочерняя')).toBeNull();
        expect(screen.queryByRole('navigation', { name: 'Путь' })).toBeNull();
    });
});

describe('RoomListItemContainer: presence', () => {
    const ALICE_ID = '@alice:example.org';
    const snapshot = (kind: PresenceSnapshot['kind']): PresenceSnapshot => ({
        kind,
        lastActiveTs: null,
        statusMessage: null,
    });

    const renderPresenceContainer = async (presence: PresenceSnapshot) => {
        const direct = makeRoom('!direct:example.org', 'Alice', 300);
        direct.getRoomUnreadNotificationCount = () => 7;
        setupClient([direct]);
        mocks.getDmOtherUserId.mockReturnValue(ALICE_ID);
        mocks.usePresence.mockReturnValue(presence);
        const { default: Container } = await vi.importActual<
            typeof import('./RoomListItemContainer')
        >('./RoomListItemContainer');
        const onClick = vi.fn();
        const view = render(<Container room={direct} onClick={onClick} />);

        return { Container, direct, onClick, view };
    };

    it('показывает доступный online/away индикатор внутри аватара и обновляет его из snapshot', async () => {
        const { Container, direct, onClick, view } = await renderPresenceContainer(snapshot('online'));
        const online = screen.getByRole('img', { name: 'В сети' });

        expect(online.getAttribute('title')).toBe('В сети');
        expect(online.parentElement?.contains(screen.getByText('A'))).toBe(true);
        expect(screen.getByText('7')).toBeTruthy();
        expect(mocks.usePresence).toHaveBeenLastCalledWith(ALICE_ID);

        mocks.usePresence.mockReturnValue(snapshot('unavailable'));
        view.rerender(<Container room={direct} active onClick={onClick} />);

        const away = screen.getByRole('img', { name: 'Нет на месте' });
        expect(away.getAttribute('title')).toBe('Нет на месте');
        expect(screen.queryByRole('img', { name: 'В сети' })).toBeNull();
        expect(screen.getByText('7')).toBeTruthy();
    });

    it.each(['offline', 'unknown'] as const)('не рисует green indicator для %s', async (kind) => {
        const { view } = await renderPresenceContainer(snapshot(kind));

        expect(screen.queryByRole('img', { name: 'В сети' })).toBeNull();
        expect(screen.queryByRole('img', { name: 'Нет на месте' })).toBeNull();
        expect(view.container.querySelector('[class*="presenceIndicator"]')).toBeNull();
    });
});
