// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RoomMemberEvent } from 'matrix-js-sdk';
import type { MatrixClient, MatrixEvent, Room, RoomMember } from 'matrix-js-sdk';
import { getClient } from '../../shared/lib/matrix';
import { getPresenceStore } from '../../shared/lib/presence/PresenceStore';
import type { PresenceSnapshot } from '../../shared/lib/presence/PresenceStore';
import { usePresence } from '../../shared/lib/presence/usePresence';
import { RoomMembersPanel } from './RoomMembersPanel';

const matrixMocks = vi.hoisted(() => ({ getClient: vi.fn() }));
vi.mock('../../shared/lib/matrix', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../shared/lib/matrix')>()),
    getClient: matrixMocks.getClient,
}));
vi.mock('../../shared/lib/matrix/client', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../shared/lib/matrix/client')>()),
    getClient: matrixMocks.getClient,
}));
vi.mock('../../shared/lib/presence/PresenceStore', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../shared/lib/presence/PresenceStore')>()),
    getPresenceStore: vi.fn(),
}));
vi.mock('../../shared/lib/presence/usePresence', () => ({ usePresence: vi.fn() }));

const MY_ID = '@me:example.org';
const ROOM_ID = '!room:example.org';
const unknownPresence: PresenceSnapshot = {
    kind: 'unknown',
    lastActiveTs: null,
    statusMessage: null,
};
const presence = new Map<string, PresenceSnapshot>();
const matrixActions = {
    invite: vi.fn(),
    setPowerLevel: vi.fn(),
    kick: vi.fn(),
    ban: vi.fn(),
    unban: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
};

interface RoomOptions {
    roomId?: string;
    powerLevels?: { invite?: number; kick?: number; ban?: number };
}

const makeMember = (
    userId: string,
    name: string,
    membership: RoomMember['membership'] = 'join',
    powerLevel = 0,
): RoomMember => ({
    roomId: ROOM_ID,
    userId,
    name,
    membership,
    powerLevel,
    getMxcAvatarUrl: () => null,
}) as unknown as RoomMember;

const makeRoom = (members: RoomMember[], options: RoomOptions = {}): Room => ({
    roomId: options.roomId ?? ROOM_ID,
    getMembers: () => members,
    getMember: (userId: string) => members.find((member) => member.userId === userId) ?? null,
    currentState: {
        getStateEvents: () => ({ getContent: () => options.powerLevels ?? {} }),
    },
}) as unknown as Room;

const renderPanel = (room: Room, onClose = vi.fn()) => {
    const view = render(<RoomMembersPanel room={room} onClose={onClose} />);
    return { ...view, onClose };
};

const deferred = () => {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
};

beforeEach(() => {
    vi.clearAllMocks();
    presence.clear();
    matrixActions.invite.mockResolvedValue(undefined);
    matrixActions.setPowerLevel.mockResolvedValue(undefined);
    matrixActions.kick.mockResolvedValue(undefined);
    matrixActions.ban.mockResolvedValue(undefined);
    matrixActions.unban.mockResolvedValue(undefined);
    const client = {
        getUserId: () => MY_ID,
        ...matrixActions,
    } as unknown as MatrixClient;
    vi.mocked(getClient).mockReturnValue(client);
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


const memberRow = (userId: string): HTMLLIElement => {
    const row = document.querySelector<HTMLLIElement>(`li[data-user-id="${userId}"]`);
    if (!row) throw new Error(`Member row not found: ${userId}`);
    return row;
};

const submitInvite = (userId: string) => {
    fireEvent.change(screen.getByRole('textbox', { name: 'Matrix ID участника' }), {
        target: { value: userId },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Пригласить' }));
};

const openConfirmation = (userId: string, action: string) => {
    fireEvent.click(within(memberRow(userId)).getByRole('button', { name: action }));
    return screen.getByRole('alertdialog', { name: 'Подтверждение действия' });
};

describe('RoomMembersPanel invitations', () => {
    it('hides the invite form below the configured threshold and shows it at the threshold', () => {
        const onClose = vi.fn();
        const { rerender } = renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 49),
        ], { powerLevels: { invite: 50 } }), onClose);
        expect(screen.queryByRole('textbox', { name: 'Matrix ID участника' })).toBeNull();

        rerender(<RoomMembersPanel room={makeRoom([
            makeMember(MY_ID, 'Я', 'join', 50),
        ], { powerLevels: { invite: 50 } })} onClose={onClose} />);
        expect(screen.getByRole('form', { name: 'Приглашение участника' })).toBeTruthy();
        expect(screen.getByRole('textbox', { name: 'Matrix ID участника' })).toBeTruthy();
    });

    it.each([
        'alice:example.org',
        '@alice',
        '@:example.org',
        '@alice:',
        '@alice:bad server',
        '@alice@example.org:example.org',
        '@alice:bad_server',
    ])('rejects malformed full Matrix ID %s without calling invite', (userId) => {
        renderPanel(makeRoom([makeMember(MY_ID, 'Я')]));
        submitInvite(userId);

        expect(matrixActions.invite).not.toHaveBeenCalled();
        expect(screen.getByRole('alert').textContent).toContain('Введите полный Matrix ID в формате @user:server.');
        expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Matrix ID участника' }).value).toBe(userId);
    });

    it.each(['@alice:example.org', '@alice:[2001:DB8::1]'])(
        'trims valid Matrix ID %s, invites the exact user and clears only after success',
        async (userId) => {
            renderPanel(makeRoom([makeMember(MY_ID, 'Я')]));
            submitInvite(`  ${userId}  `);

            await waitFor(() => expect(matrixActions.invite).toHaveBeenCalledWith(ROOM_ID, userId));
            expect(await screen.findByText('Приглашение отправлено.')).toBeTruthy();
            expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Matrix ID участника' }).value).toBe('');
        },
    );

    it('keeps the entered ID and shows a safe forbidden error', async () => {
        matrixActions.invite.mockRejectedValue({ errcode: 'M_FORBIDDEN', error: 'token=secret' });
        renderPanel(makeRoom([makeMember(MY_ID, 'Я')]));
        submitInvite('@alice:example.org');

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('Недостаточно прав для выполнения действия.');
        expect(alert.textContent).not.toContain('token=secret');
        expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Matrix ID участника' }).value).toBe('@alice:example.org');
    });

    it('blocks duplicate submits while pending and preserves the value until completion', async () => {
        const request = deferred();
        matrixActions.invite.mockReturnValue(request.promise);
        renderPanel(makeRoom([makeMember(MY_ID, 'Я')]));
        submitInvite('@alice:example.org');

        const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Пригласить' });
        expect(submit.disabled).toBe(true);
        fireEvent.submit(screen.getByRole('form', { name: 'Приглашение участника' }));
        expect(matrixActions.invite).toHaveBeenCalledTimes(1);
        expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Matrix ID участника' }).value).toBe('@alice:example.org');

        await act(async () => {
            request.resolve();
            await request.promise;
        });
        expect(await screen.findByText('Приглашение отправлено.')).toBeTruthy();
    });
});

describe('RoomMembersPanel roles and moderation', () => {
    it.each([
        { power: 0, label: 'Сделать модератором', nextPower: 50 },
        { power: 50, label: 'Снять роль модератора', nextPower: 0 },
    ])('changes role from $power to $nextPower with exact IDs and no optimistic power update', async ({ power, label, nextPower }) => {
        const targetId = '@target:example.org';
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember(targetId, 'Участник', 'join', power),
        ]));

        fireEvent.click(within(memberRow(targetId)).getByRole('button', { name: label }));
        await waitFor(() => expect(matrixActions.setPowerLevel).toHaveBeenCalledWith(ROOM_ID, targetId, nextPower));
        expect(within(memberRow(targetId)).getByText(`Уровень: ${power}`)).toBeTruthy();
    });

    it('keeps self, equal, higher and owner targets protected while allowing a lower member', () => {
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 50),
            makeMember('@equal:example.org', 'Равный', 'join', 50),
            makeMember('@higher:example.org', 'Выше', 'join', 75),
            makeMember('@owner:example.org', 'Владелец', 'join', 100),
            makeMember('@lower:example.org', 'Ниже', 'join', 0),
        ]));

        for (const userId of [MY_ID, '@equal:example.org', '@higher:example.org', '@owner:example.org']) {
            expect(within(memberRow(userId)).queryByRole('button')).toBeNull();
        }
        expect(within(memberRow('@lower:example.org')).getByRole('button', { name: 'Сделать модератором' })).toBeTruthy();
        expect(within(memberRow('@lower:example.org')).getByRole('button', { name: 'Исключить' })).toBeTruthy();
        expect(within(memberRow('@lower:example.org')).getByRole('button', { name: 'Заблокировать' })).toBeTruthy();
    });

    it('blocks duplicate role submits and scopes pending to the target row', async () => {
        const request = deferred();
        matrixActions.setPowerLevel.mockReturnValue(request.promise);
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember('@alice:example.org', 'Алиса'),
            makeMember('@bob:example.org', 'Боб'),
        ]));

        const aliceButton = within(memberRow('@alice:example.org')).getByRole<HTMLButtonElement>('button', { name: 'Сделать модератором' });
        fireEvent.click(aliceButton);
        fireEvent.click(aliceButton);
        expect(aliceButton.disabled).toBe(true);
        expect(matrixActions.setPowerLevel).toHaveBeenCalledTimes(1);

        const bobButton = within(memberRow('@bob:example.org')).getByRole<HTMLButtonElement>('button', { name: 'Сделать модератором' });
        expect(bobButton.disabled).toBe(false);
        fireEvent.click(bobButton);
        expect(matrixActions.setPowerLevel).toHaveBeenCalledTimes(2);

        await act(async () => {
            request.resolve();
            await request.promise;
        });
    });

    it.each([
        { membership: 'join' as const, label: 'Исключить', confirm: 'Подтвердить исключение', action: matrixActions.kick },
        { membership: 'invite' as const, label: 'Заблокировать', confirm: 'Подтвердить блокировку', action: matrixActions.ban },
        { membership: 'ban' as const, label: 'Разблокировать', confirm: 'Подтвердить разблокировку', action: matrixActions.unban },
    ])('confirms $label for $membership membership and calls the exact action', async ({ membership, label, confirm, action }) => {
        const targetId = '@target:example.org';
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember(targetId, 'Цель', membership),
        ]));

        const dialog = openConfirmation(targetId, label);
        expect(within(dialog).queryByRole('textbox')).toBeNull();
        expect(action).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole('button', { name: confirm }));
        fireEvent.click(within(dialog).getByRole('button', { name: confirm }));

        await waitFor(() => expect(action).toHaveBeenCalledWith(ROOM_ID, targetId));
        expect(action).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });

    it('cancels moderation without calling the API', () => {
        const targetId = '@target:example.org';
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember(targetId, 'Цель'),
        ]));
        const dialog = openConfirmation(targetId, 'Исключить');

        fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(matrixActions.kick).not.toHaveBeenCalled();
    });

    it('shows a safe moderation error and keeps the confirmation open', async () => {
        matrixActions.kick.mockRejectedValue({ errcode: 'M_FORBIDDEN', error: 'private details' });
        const targetId = '@target:example.org';
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember(targetId, 'Цель'),
        ]));
        const dialog = openConfirmation(targetId, 'Исключить');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Подтвердить исключение' }));

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('Недостаточно прав для выполнения действия.');
        expect(alert.textContent).not.toContain('private details');
        expect(screen.getByRole('alertdialog')).toBeTruthy();
    });

    it('waits for a live membership event instead of removing a kicked member optimistically', async () => {
        const target = makeMember('@target:example.org', 'Цель');
        const members = [makeMember(MY_ID, 'Я', 'join', 100), target];
        const room = makeRoom(members);
        renderPanel(room);
        const dialog = openConfirmation(target.userId, 'Исключить');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Подтвердить исключение' }));
        await waitFor(() => expect(matrixActions.kick).toHaveBeenCalledOnce());
        expect(memberRow(target.userId)).toBeTruthy();

        const membershipCall = matrixActions.on.mock.calls.find(([event]) => event === RoomMemberEvent.Membership);
        expect(membershipCall).toBeDefined();
        const listener = membershipCall?.[1] as (event: MatrixEvent, member: RoomMember) => void;
        act(() => {
            members.splice(members.indexOf(target), 1);
            listener({ getRoomId: () => ROOM_ID } as MatrixEvent, { ...target, membership: 'leave' } as RoomMember);
        });
        expect(screen.queryByText(target.userId)).toBeNull();
    });
});

describe('RoomMembersPanel stale action guards', () => {
    it('does not surface an invite failure after the panel closes', async () => {
        const request = deferred();
        matrixActions.invite.mockReturnValue(request.promise);
        const { onClose } = renderPanel(makeRoom([makeMember(MY_ID, 'Я')]));
        submitInvite('@alice:example.org');
        fireEvent.click(screen.getByRole('button', { name: 'Закрыть панель участников' }));
        expect(onClose).toHaveBeenCalledOnce();

        await act(async () => {
            request.reject({ errcode: 'M_FORBIDDEN' });
            await Promise.resolve();
        });
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByText('Приглашение отправлено.')).toBeNull();
    });

    it('ignores an old room completion and keeps the new room invite pending', async () => {
        const first = deferred();
        const second = deferred();
        matrixActions.invite.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        const onClose = vi.fn();
        const { rerender } = renderPanel(makeRoom([makeMember(MY_ID, 'Я')]), onClose);
        submitInvite('@alice:example.org');

        rerender(<RoomMembersPanel room={makeRoom([makeMember(MY_ID, 'Я')], {
            roomId: '!other:example.org',
        })} onClose={onClose} />);
        expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Matrix ID участника' }).value).toBe('');
        submitInvite('@bob:example.org');
        expect(matrixActions.invite).toHaveBeenNthCalledWith(2, '!other:example.org', '@bob:example.org');

        await act(async () => {
            first.resolve();
            await first.promise;
        });
        expect(screen.queryByText('Приглашение отправлено.')).toBeNull();
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Пригласить' }).disabled).toBe(true);

        await act(async () => {
            second.resolve();
            await second.promise;
        });
        expect(await screen.findByText('Приглашение отправлено.')).toBeTruthy();
    });

    it('does not show an old confirmation error or clear a new target pending operation', async () => {
        const first = deferred();
        const second = deferred();
        matrixActions.kick.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember('@alice:example.org', 'Алиса'),
            makeMember('@bob:example.org', 'Боб'),
        ]));

        const firstDialog = openConfirmation('@alice:example.org', 'Исключить');
        fireEvent.click(within(firstDialog).getByRole('button', { name: 'Подтвердить исключение' }));
        const secondDialog = openConfirmation('@bob:example.org', 'Исключить');
        fireEvent.click(within(secondDialog).getByRole('button', { name: 'Подтвердить исключение' }));
        expect(matrixActions.kick).toHaveBeenCalledTimes(2);

        await act(async () => {
            first.reject({ errcode: 'M_FORBIDDEN' });
            await Promise.resolve();
        });
        expect(screen.queryByRole('alert')).toBeNull();
        expect(within(screen.getByRole('alertdialog')).getByRole<HTMLButtonElement>('button', {
            name: 'Подтвердить исключение',
        }).disabled).toBe(true);

        await act(async () => {
            second.resolve();
            await second.promise;
        });
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });

    it('does not let an old success close another confirmation', async () => {
        const request = deferred();
        matrixActions.kick.mockReturnValue(request.promise);
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember('@alice:example.org', 'Алиса'),
            makeMember('@bob:example.org', 'Боб'),
        ]));
        const firstDialog = openConfirmation('@alice:example.org', 'Исключить');
        fireEvent.click(within(firstDialog).getByRole('button', { name: 'Подтвердить исключение' }));
        openConfirmation('@bob:example.org', 'Исключить');

        await act(async () => {
            request.resolve();
            await request.promise;
        });
        expect(screen.getByRole('alertdialog').textContent).toContain('@bob:example.org');
        expect(matrixActions.kick).toHaveBeenCalledTimes(1);
    });
});


const FocusHarness = ({ room }: { room: Room }) => {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>Открыть участников</button>
            {open && <RoomMembersPanel room={room} onClose={() => setOpen(false)} />}
        </>
    );
};

describe('RoomMembersPanel focus accessibility', () => {
    it('contains forward Tab inside the panel when dynamic confirmation controls are rendered', () => {
        const targetId = '@target:example.org';
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember(targetId, 'Цель'),
        ]));
        const close = screen.getByRole('button', { name: 'Закрыть панель участников' });
        const lastRowAction = within(memberRow(targetId)).getByRole('button', { name: 'Заблокировать' });
        lastRowAction.focus();
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(document.activeElement).toBe(close);

        const dialog = openConfirmation(targetId, 'Исключить');
        const confirm = within(dialog).getByRole('button', { name: 'Подтвердить исключение' });
        confirm.focus();
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(document.activeElement).toBe(close);
    });

    it('contains backward Shift+Tab inside the panel when dynamic confirmation controls are rendered', () => {
        const targetId = '@target:example.org';
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember(targetId, 'Цель'),
        ]));
        const close = screen.getByRole('button', { name: 'Закрыть панель участников' });
        close.focus();
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(within(memberRow(targetId)).getByRole('button', { name: 'Заблокировать' }));

        const dialog = openConfirmation(targetId, 'Исключить');
        close.focus();
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
        expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Подтвердить исключение' }));
    });

    it('returns focus to the opening control after closing the panel', () => {
        render(<FocusHarness room={makeRoom([makeMember(MY_ID, 'Я')])} />);
        const opener = screen.getByRole('button', { name: 'Открыть участников' });
        opener.focus();
        fireEvent.click(opener);
        expect(screen.getByRole('dialog', { name: 'Участники' })).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Закрыть панель участников' }));
        expect(screen.queryByRole('dialog', { name: 'Участники' })).toBeNull();
        expect(document.activeElement).toBe(opener);
    });

    it('focuses confirmation cancel on open and returns focus to the member action on close', () => {
        const targetId = '@target:example.org';
        renderPanel(makeRoom([
            makeMember(MY_ID, 'Я', 'join', 100),
            makeMember(targetId, 'Цель'),
        ]));
        const trigger = within(memberRow(targetId)).getByRole('button', { name: 'Исключить' });
        trigger.focus();
        fireEvent.click(trigger);

        const dialog = screen.getByRole('alertdialog', { name: 'Подтверждение действия' });
        const cancel = within(dialog).getByRole('button', { name: 'Отмена' });
        expect(document.activeElement).toBe(cancel);
        fireEvent.click(cancel);
        expect(screen.queryByRole('alertdialog')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });
});
