import {
    AuthType,
    ConnectionError,
    HTTPError,
    MatrixError,
} from 'matrix-js-sdk';
import { getClient } from '../client';

type DeviceTerminationErrorKind =
    | 'wrong-password'
    | 'unsupported-uia'
    | 'rate-limit'
    | 'network'
    | 'generic';

const ERROR_MESSAGES: Record<DeviceTerminationErrorKind, string> = {
    'wrong-password': 'Неверный пароль.',
    'unsupported-uia': 'Сервер не поддерживает удаление устройства с подтверждением паролем.',
    'rate-limit': 'Слишком много попыток. Попробуйте позже.',
    network: 'Не удалось связаться с сервером. Проверьте соединение.',
    generic: 'Не удалось удалить устройство. Попробуйте ещё раз.',
};

class DeviceTerminationError extends Error {
    readonly kind: DeviceTerminationErrorKind;

    constructor(kind: DeviceTerminationErrorKind) {
        super(ERROR_MESSAGES[kind]);
        this.name = 'DeviceTerminationError';
        this.kind = kind;
    }
}

const hasErrcode = (error: unknown, ...codes: string[]): boolean =>
    error != null &&
    typeof error === 'object' &&
    'errcode' in error &&
    codes.includes((error as { errcode?: unknown }).errcode as string);

const errorKind = (error: unknown): DeviceTerminationErrorKind => {
    if (error instanceof DeviceTerminationError) return error.kind;
    if (
        hasErrcode(error, 'M_RATE_LIMITED', 'M_LIMIT_EXCEEDED') ||
        (error instanceof HTTPError && error.isRateLimitError())
    ) {
        return 'rate-limit';
    }
    if (error instanceof ConnectionError || error instanceof TypeError) return 'network';
    return 'generic';
};

const safeError = (error: unknown): DeviceTerminationError =>
    error instanceof DeviceTerminationError
        ? error
        : new DeviceTerminationError(errorKind(error));

export const deviceTerminationErrorMessage = (error: unknown): string =>
    ERROR_MESSAGES[errorKind(error)];

export const deleteDeviceWithPassword = async (
    deviceId: string,
    password: string,
): Promise<void> => {
    const client = getClient();

    try {
        await client.deleteDevice(deviceId);
        return;
    } catch (error) {
        if (!(error instanceof MatrixError) || error.httpStatus !== 401) {
            throw safeError(error);
        }

        const session: unknown = error.data.session;
        const flows: unknown = error.data.flows;
        const hasPasswordFlow = Array.isArray(flows) && flows.some((flow) =>
            flow != null &&
            typeof flow === 'object' &&
            'stages' in flow &&
            Array.isArray(flow.stages) &&
            flow.stages.includes(AuthType.Password),
        );
        if (typeof session !== 'string' || !session.trim() || !hasPasswordFlow) {
            throw new DeviceTerminationError('unsupported-uia');
        }

        const userId = client.getUserId();
        if (typeof userId !== 'string' || !userId.trim()) {
            throw new DeviceTerminationError('generic');
        }

        try {
            await client.deleteDevice(deviceId, {
                type: AuthType.Password,
                identifier: {
                    type: 'm.id.user',
                    user: userId,
                },
                password,
                session,
            });
        } catch (retryError) {
            if (hasErrcode(retryError, 'M_FORBIDDEN')) {
                throw new DeviceTerminationError('wrong-password');
            }
            throw safeError(retryError);
        }
    }
};
