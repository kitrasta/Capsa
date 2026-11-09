// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DevicesSettingsPage from './DevicesSettingsPage';

const mocks = vi.hoisted(() => ({
    getDevices: vi.fn(),
    getDeviceId: vi.fn(() => 'CURRENT'),
    setDeviceDetails: vi.fn(),
    deleteDeviceWithPassword: vi.fn(),
    deviceTerminationErrorMessage: vi.fn(),
}));

vi.mock('../shared/lib/matrix', () => ({
    getClient: () => ({
        getDevices: mocks.getDevices,
        getDeviceId: mocks.getDeviceId,
        setDeviceDetails: mocks.setDeviceDetails,
    }),
    deleteDeviceWithPassword: mocks.deleteDeviceWithPassword,
    deviceTerminationErrorMessage: mocks.deviceTerminationErrorMessage,
}));

const devices = [
    {
        device_id: 'OTHER',
        display_name: 'Element',
        last_seen_ip: '198.51.100.2',
        last_seen_ts: 1_700_000_000_000,
    },
    {
        device_id: 'CURRENT',
        display_name: 'Capsa Web',
        last_seen_ip: '192.0.2.1',
        last_seen_ts: 1_600_000_000_000,
    },
    {
        device_id: 'TABLET',
        display_name: 'Планшет',
        last_seen_ts: 1_500_000_000_000,
    },
];

const deferred = <T = void,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
};

const getDeviceRow = (deviceId: string) => screen.getByText(deviceId).closest('li')!;

const openTermination = (deviceId = 'OTHER') => {
    fireEvent.click(within(getDeviceRow(deviceId)).getByRole('button', { name: 'Завершить' }));
};

const getPasswordInput = () => screen.getByLabelText('Пароль') as HTMLInputElement;

const getSubmitButton = () => screen.getByRole('button', { name: 'Завершить сеанс' });

describe('DevicesSettingsPage', () => {
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getDeviceId.mockReturnValue('CURRENT');
        mocks.getDevices.mockResolvedValue({ devices });
        mocks.setDeviceDetails.mockResolvedValue({});
        mocks.deleteDeviceWithPassword.mockReset();
        mocks.deleteDeviceWithPassword.mockResolvedValue(undefined);
        mocks.deviceTerminationErrorMessage.mockReset();
        mocks.deviceTerminationErrorMessage.mockReturnValue('Не удалось удалить устройство.');
    });

    it('показывает загрузку до ответа Matrix', () => {
        mocks.getDevices.mockReturnValue(new Promise(() => undefined));

        render(<DevicesSettingsPage />);

        expect(screen.getByText('Загрузка устройств…')).toBeTruthy();
    });

    it('отмечает текущее устройство, показывает метаданные и ставит его первым', async () => {
        render(<DevicesSettingsPage />);

        const current = await screen.findByText('CURRENT');
        const rows = screen.getAllByRole('listitem');
        expect(rows[0].textContent).toContain('CURRENT');
        expect(within(rows[0]).getByText('Это устройство')).toBeTruthy();
        expect(current).toBeTruthy();
        expect(rows[0].textContent).toContain('192.0.2.1');
        expect(rows[1].textContent).toContain('198.51.100.2');
    });

    it('переименовывает устройство через Matrix и обновляет список', async () => {
        render(<DevicesSettingsPage />);
        const currentId = await screen.findByText('CURRENT');
        const row = currentId.closest('li')!;

        fireEvent.click(within(row).getByRole('button', { name: 'Переименовать' }));
        fireEvent.change(screen.getByDisplayValue('Capsa Web'), {
            target: { value: 'Рабочий браузер' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

        await waitFor(() => expect(mocks.setDeviceDetails).toHaveBeenCalledWith(
            'CURRENT',
            { display_name: 'Рабочий браузер' },
        ));
        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(2));
    });

    it('обновляет список вручную', async () => {
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');

        fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(2));
    });

    it('показывает ошибку загрузки вместо пустого списка', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        mocks.getDevices.mockRejectedValue(new Error('network'));

        render(<DevicesSettingsPage />);

        expect((await screen.findByRole('alert')).textContent).toContain(
            'Не удалось загрузить устройства',
        );
    });

    it('предлагает завершение только для нетекущих устройств', async () => {
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');

        expect(within(getDeviceRow('CURRENT')).queryByRole('button', { name: 'Завершить' })).toBeNull();
        expect(within(getDeviceRow('OTHER')).getByRole('button', { name: 'Завершить' })).toBeTruthy();
        expect(within(getDeviceRow('TABLET')).getByRole('button', { name: 'Завершить' })).toBeTruthy();
    });

    it('показывает устройство в подтверждении и не отправляет пустой пароль', async () => {
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        openTermination();

        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('Element')).toBeTruthy();
        expect(within(dialog).getByText('OTHER')).toBeTruthy();
        expect(getPasswordInput()).toHaveProperty('type', 'password');
        expect(getPasswordInput()).toHaveProperty('autocomplete', 'current-password');
        expect(getSubmitButton()).toHaveProperty('disabled', true);

        fireEvent.click(getSubmitButton());

        expect(mocks.deleteDeviceWithPassword).not.toHaveBeenCalled();
    });

    it('удаляет устройство с паролем один раз и обновляет список', async () => {
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'secret' } });

        fireEvent.click(getSubmitButton());

        await waitFor(() => expect(mocks.deleteDeviceWithPassword).toHaveBeenCalledWith('OTHER', 'secret'));
        expect(mocks.deleteDeviceWithPassword).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it.each([
        ['Неверный пароль.'],
        ['Не удалось связаться с сервером. Проверьте соединение.'],
    ])('показывает ошибку удаления: %s', async (message) => {
        mocks.deleteDeviceWithPassword.mockRejectedValue(new Error(message));
        mocks.deviceTerminationErrorMessage.mockReturnValue(message);
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'wrong' } });

        fireEvent.click(getSubmitButton());

        const dialog = screen.getByRole('dialog');
        expect((await within(dialog).findByRole('alert')).textContent).toBe(message);
        expect(getSubmitButton()).toHaveProperty('disabled', false);
        expect(mocks.getDevices).toHaveBeenCalledTimes(1);
    });

    it('не отправляет повторное удаление во время pending-запроса', async () => {
        const request = deferred();
        mocks.deleteDeviceWithPassword.mockReturnValue(request.promise);
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'secret' } });

        const submitButton = getSubmitButton();
        fireEvent.click(submitButton);
        fireEvent.click(submitButton);
        fireEvent.submit(submitButton.closest('form')!);

        expect(mocks.deleteDeviceWithPassword).toHaveBeenCalledTimes(1);
        expect(getPasswordInput()).toHaveProperty('disabled', true);

        await act(async () => {
            request.resolve();
            await request.promise;
        });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('очищает пароль при закрытии и повторном открытии', async () => {
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'secret' } });

        fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
        openTermination();

        expect(getPasswordInput()).toHaveProperty('value', '');
        expect(getSubmitButton()).toHaveProperty('disabled', true);
    });

    it('игнорирует устаревшую ошибку после закрытия и выбора другого устройства', async () => {
        const request = deferred();
        mocks.deleteDeviceWithPassword.mockReturnValue(request.promise);
        mocks.deviceTerminationErrorMessage.mockReturnValue('Неверный пароль.');
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'old-password' } });
        fireEvent.click(getSubmitButton());
        fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
        openTermination('TABLET');
        fireEvent.change(getPasswordInput(), { target: { value: 'new-password' } });

        await act(async () => {
            request.reject(new Error('wrong password'));
            await request.promise.catch(() => undefined);
        });

        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('TABLET')).toBeTruthy();
        expect(within(dialog).queryByRole('alert')).toBeNull();
        expect(getPasswordInput()).toHaveProperty('value', 'new-password');
    });

    it('обновляет список после устаревшего успеха без закрытия новой модалки', async () => {
        const request = deferred();
        mocks.deleteDeviceWithPassword.mockReturnValue(request.promise);
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'old-password' } });
        fireEvent.click(getSubmitButton());
        fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
        openTermination('TABLET');
        fireEvent.change(getPasswordInput(), { target: { value: 'new-password' } });

        await act(async () => {
            request.resolve();
            await request.promise;
        });

        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(2));
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByText('TABLET')).toBeTruthy();
        expect(within(dialog).queryByRole('alert')).toBeNull();
        expect(getPasswordInput()).toHaveProperty('value', 'new-password');
    });

    it('не позволяет старой загрузке восстановить список после успешного удаления', async () => {
        const olderLoad = deferred<{ devices: typeof devices }>();
        const deletionLoad = deferred<{ devices: typeof devices }>();
        mocks.getDevices
            .mockResolvedValueOnce({ devices })
            .mockReturnValueOnce(olderLoad.promise)
            .mockReturnValueOnce(deletionLoad.promise);
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(2));
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'secret' } });
        fireEvent.click(getSubmitButton());
        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(3));

        await act(async () => {
            deletionLoad.resolve({ devices: devices.filter((device) => device.device_id !== 'OTHER') });
            await deletionLoad.promise;
        });
        await waitFor(() => expect(screen.queryByText('OTHER')).toBeNull());

        await act(async () => {
            olderLoad.resolve({ devices });
            await olderLoad.promise;
        });

        expect(screen.queryByText('OTHER')).toBeNull();
        expect(screen.getByText('TABLET')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Обновить' })).toHaveProperty('disabled', false);
    });

    it('игнорирует устаревшую ошибку загрузки после успешного обновления удалением', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const olderLoad = deferred<{ devices: typeof devices }>();
        const deletionLoad = deferred<{ devices: typeof devices }>();
        mocks.getDevices
            .mockResolvedValueOnce({ devices })
            .mockReturnValueOnce(olderLoad.promise)
            .mockReturnValueOnce(deletionLoad.promise);
        render(<DevicesSettingsPage />);
        await screen.findByText('CURRENT');
        fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(2));
        openTermination();
        fireEvent.change(getPasswordInput(), { target: { value: 'secret' } });
        fireEvent.click(getSubmitButton());
        await waitFor(() => expect(mocks.getDevices).toHaveBeenCalledTimes(3));

        await act(async () => {
            deletionLoad.resolve({ devices: devices.filter((device) => device.device_id !== 'OTHER') });
            await deletionLoad.promise;
        });
        await waitFor(() => expect(screen.queryByText('OTHER')).toBeNull());

        await act(async () => {
            olderLoad.reject(new Error('stale network failure'));
            await olderLoad.promise.catch(() => undefined);
        });

        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByText('OTHER')).toBeNull();
        expect(screen.getByRole('button', { name: 'Обновить' })).toHaveProperty('disabled', false);
    });
});
