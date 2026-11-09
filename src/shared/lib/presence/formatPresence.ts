import type { PresenceSnapshot } from './PresenceStore';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const formatPresence = (snapshot: PresenceSnapshot, now = Date.now()): string => {
    if (snapshot.kind === 'online') return 'онлайн';
    if (snapshot.kind === 'unavailable') return 'нет на месте';
    if (snapshot.lastActiveTs === null || !Number.isFinite(snapshot.lastActiveTs)) {
        return 'Статус неизвестен';
    }

    const elapsed = now - snapshot.lastActiveTs;
    if (elapsed < MINUTE_MS) return 'был(а) в сети только что';
    if (elapsed < HOUR_MS) {
        return `был(а) в сети ${Math.floor(elapsed / MINUTE_MS)} мин назад`;
    }

    const formattedDate = new Date(snapshot.lastActiveTs).toLocaleString('ru-RU', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
    });
    return `был(а) в сети ${formattedDate}`;
};
