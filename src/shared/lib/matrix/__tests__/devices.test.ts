import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AuthType,
    ConnectionError,
    HTTPError,
    MatrixError,
} from 'matrix-js-sdk';
import type { MatrixClient } from 'matrix-js-sdk';

vi.mock('../client', () => ({ getClient: vi.fn() }));

import { getClient } from '../client';
import {
    deleteDeviceWithPassword,
    deviceTerminationErrorMessage,
} from '../api/devices';

const DEVICE_ID = 'DEVICE_TO_DELETE';
const PASSWORD = 'correct horse battery staple';
const SESSION = 'uia-session';
const ME = '@me:example.org';

const makeClient = () => {
    const client = {
        deleteDevice: vi.fn(),
        getUserId: vi.fn(() => ME),
    };
    vi.mocked(getClient).mockReturnValue(client as unknown as MatrixClient);
    return client;
};

const passwordChallenge = (overrides: Record<string, unknown> = {}) => new MatrixError({
    errcode: 'M_UNAUTHORIZED',
    error: 'Additional authentication required',
    session: SESSION,
    flows: [{ stages: [AuthType.Password] }],
    ...overrides,
}, 401);

beforeEach(() => {
    vi.mocked(getClient).mockReset();
});

describe('deleteDeviceWithPassword', () => {
    it('принимает немедленный успех без UIA и повторного запроса', async () => {
        const client = makeClient();
        client.deleteDevice.mockResolvedValue({});

        await expect(deleteDeviceWithPassword(DEVICE_ID, PASSWORD)).resolves.toBeUndefined();

        expect(client.deleteDevice).toHaveBeenCalledTimes(1);
        expect(client.deleteDevice).toHaveBeenCalledWith(DEVICE_ID);
        expect(client.getUserId).not.toHaveBeenCalled();
    });

    it('повторяет запрос один раз с точным password UIA payload', async () => {
        const client = makeClient();
        client.deleteDevice
            .mockRejectedValueOnce(passwordChallenge())
            .mockResolvedValueOnce({});

        await expect(deleteDeviceWithPassword(DEVICE_ID, PASSWORD)).resolves.toBeUndefined();

        expect(client.deleteDevice).toHaveBeenCalledTimes(2);
        expect(client.deleteDevice).toHaveBeenNthCalledWith(1, DEVICE_ID);
        expect(client.deleteDevice).toHaveBeenNthCalledWith(2, DEVICE_ID, {
            type: AuthType.Password,
            identifier: {
                type: 'm.id.user',
                user: '@me:example.org',
            },
            password: PASSWORD,
            session: SESSION,
        });
    });

    it.each([
        ['отсутствует', undefined],
        ['пустая', ''],
        ['состоит из пробелов', '   '],
        ['не строка', 42],
    ])('не повторяет запрос, если UIA session %s', async (_case, session) => {
        const client = makeClient();
        client.deleteDevice.mockRejectedValue(passwordChallenge({ session }));

        await expect(deleteDeviceWithPassword(DEVICE_ID, PASSWORD)).rejects.toThrow(
            'Сервер не поддерживает удаление устройства с подтверждением паролем.',
        );

        expect(client.deleteDevice).toHaveBeenCalledTimes(1);
        expect(client.getUserId).not.toHaveBeenCalled();
    });

    it('не отправляет пароль при SSO-only flow', async () => {
        const client = makeClient();
        client.deleteDevice.mockRejectedValue(passwordChallenge({
            flows: [{ stages: [AuthType.Sso] }],
        }));

        await expect(deleteDeviceWithPassword(DEVICE_ID, PASSWORD)).rejects.toThrow(
            'Сервер не поддерживает удаление устройства с подтверждением паролем.',
        );

        expect(client.deleteDevice).toHaveBeenCalledTimes(1);
        expect(client.getUserId).not.toHaveBeenCalled();
    });

    it('не считает начальный M_FORBIDDEN ошибкой пароля и не раскрывает raw ошибку', async () => {
        const client = makeClient();
        client.deleteDevice.mockRejectedValue(new MatrixError({
            errcode: 'M_FORBIDDEN',
            error: `Forbidden password=${PASSWORD} token=secret-token`,
        }, 403));
        let thrown: unknown;

        try {
            await deleteDeviceWithPassword(DEVICE_ID, PASSWORD);
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toBe('Не удалось удалить устройство. Попробуйте ещё раз.');
        expect(`${String(thrown)} ${JSON.stringify(thrown)}`).not.toContain(PASSWORD);
        expect(`${String(thrown)} ${JSON.stringify(thrown)}`).not.toContain('secret-token');
        expect(client.deleteDevice).toHaveBeenCalledTimes(1);
        expect(client.getUserId).not.toHaveBeenCalled();
    });

    it('не повторяет неверный пароль и возвращает безопасную ошибку', async () => {
        const client = makeClient();
        client.deleteDevice
            .mockRejectedValueOnce(passwordChallenge())
            .mockRejectedValueOnce(new MatrixError({
                errcode: 'M_FORBIDDEN',
                error: 'Invalid password',
            }, 403));

        await expect(deleteDeviceWithPassword(DEVICE_ID, PASSWORD)).rejects.toThrow(
            'Неверный пароль.',
        );

        expect(client.deleteDevice).toHaveBeenCalledTimes(2);
    });

    it.each([
        [
            'rate limit',
            new MatrixError({ errcode: 'M_LIMIT_EXCEEDED', error: 'Too many requests' }, 429),
            'Слишком много попыток. Попробуйте позже.',
        ],
        [
            'network',
            new ConnectionError('fetch failed'),
            'Не удалось связаться с сервером. Проверьте соединение.',
        ],
    ])('безопасно возвращает %s без повтора', async (_case, failure, expected) => {
        const client = makeClient();
        client.deleteDevice.mockRejectedValue(failure);

        await expect(deleteDeviceWithPassword(DEVICE_ID, PASSWORD)).rejects.toThrow(expected);

        expect(client.deleteDevice).toHaveBeenCalledTimes(1);
    });

    it('не включает пароль или token в выброшенную ошибку и логи', async () => {
        const client = makeClient();
        client.deleteDevice.mockRejectedValue(passwordChallenge({
            session: '',
            error: `password=${PASSWORD} token=secret-token`,
            password: PASSWORD,
            token: 'secret-token',
        }));
        const spies = [
            vi.spyOn(console, 'log').mockImplementation(() => {}),
            vi.spyOn(console, 'info').mockImplementation(() => {}),
            vi.spyOn(console, 'warn').mockImplementation(() => {}),
            vi.spyOn(console, 'error').mockImplementation(() => {}),
            vi.spyOn(console, 'debug').mockImplementation(() => {}),
        ];
        let thrown: unknown;

        try {
            await deleteDeviceWithPassword(DEVICE_ID, PASSWORD);
        } catch (error) {
            thrown = error;
        } finally {
            const logOutput = spies.flatMap((spy) => spy.mock.calls.flat()).join(' ');
            expect(logOutput).not.toContain(PASSWORD);
            expect(logOutput).not.toContain('secret-token');
            spies.forEach((spy) => spy.mockRestore());
        }

        const errorOutput = `${String(thrown)} ${JSON.stringify(thrown)}`;
        expect(errorOutput).not.toContain(PASSWORD);
        expect(errorOutput).not.toContain('secret-token');
        expect(thrown).toBeInstanceOf(Error);
    });
});

describe('deviceTerminationErrorMessage', () => {
    it.each([
        [{ errcode: 'M_FORBIDDEN', error: 'Invalid password' }, 'Не удалось удалить устройство. Попробуйте ещё раз.'],
        [new MatrixError({ errcode: 'M_FORBIDDEN' }, 403), 'Не удалось удалить устройство. Попробуйте ещё раз.'],
        [{ errcode: 'M_RATE_LIMITED' }, 'Слишком много попыток. Попробуйте позже.'],
        [new MatrixError({ errcode: 'M_LIMIT_EXCEEDED' }, 429), 'Слишком много попыток. Попробуйте позже.'],
        [new HTTPError('Too many requests', 429), 'Слишком много попыток. Попробуйте позже.'],
        [new TypeError('fetch failed'), 'Не удалось связаться с сервером. Проверьте соединение.'],
        [new ConnectionError('fetch failed'), 'Не удалось связаться с сервером. Проверьте соединение.'],
    ])('безопасно классифицирует ошибку %#', (error, expected) => {
        expect(deviceTerminationErrorMessage(error)).toBe(expected);
    });

    it('не показывает raw текст неизвестной ошибки', () => {
        const message = deviceTerminationErrorMessage(
            new Error(`password=${PASSWORD} token=secret-token`),
        );

        expect(message).toBe('Не удалось удалить устройство. Попробуйте ещё раз.');
        expect(message).not.toContain(PASSWORD);
        expect(message).not.toContain('secret-token');
    });
});
