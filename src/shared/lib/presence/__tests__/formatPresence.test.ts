import { describe, expect, it } from 'vitest';
import { formatPresence } from '../formatPresence';
import type { PresenceSnapshot } from '../PresenceStore';

const NOW = Date.UTC(2026, 10, 9, 12, 0, 0);

const snapshot = (values: Partial<PresenceSnapshot>): PresenceSnapshot => ({
    kind: 'unknown',
    lastActiveTs: null,
    statusMessage: null,
    ...values,
});

describe('formatPresence', () => {
    it('форматирует online', () => {
        expect(formatPresence(snapshot({ kind: 'online' }), NOW)).toBe('онлайн');
    });

    it('форматирует unavailable как отсутствие', () => {
        expect(formatPresence(snapshot({ kind: 'unavailable' }), NOW)).toBe('нет на месте');
    });

    it('не выдумывает last seen для unknown или offline без timestamp', () => {
        expect(formatPresence(snapshot({ kind: 'unknown' }), NOW)).toBe('Статус неизвестен');
        expect(formatPresence(snapshot({ kind: 'offline' }), NOW)).toBe('Статус неизвестен');
    });

    it('форматирует активность меньше минуты назад как только что', () => {
        expect(formatPresence(snapshot({
            kind: 'offline',
            lastActiveTs: NOW - 59_000,
        }), NOW)).toBe('был(а) в сети только что');
    });

    it('форматирует last seen в минутах', () => {
        expect(formatPresence(snapshot({
            kind: 'offline',
            lastActiveTs: NOW - 5 * 60_000,
        }), NOW)).toBe('был(а) в сети 5 мин назад');
    });

    it('форматирует старый last seen абсолютной датой и временем', () => {
        const lastActiveTs = Date.UTC(2026, 10, 8, 9, 5, 0);
        const expectedDate = new Date(lastActiveTs).toLocaleString('ru-RU', {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
        });

        expect(formatPresence(snapshot({ kind: 'offline', lastActiveTs }), NOW))
            .toBe(`был(а) в сети ${expectedDate}`);
    });

    it('использует текущее время по умолчанию', () => {
        const lastActiveTs = Date.now() - 30_000;

        expect(formatPresence(snapshot({ kind: 'offline', lastActiveTs })))
            .toBe('был(а) в сети только что');
    });
});
