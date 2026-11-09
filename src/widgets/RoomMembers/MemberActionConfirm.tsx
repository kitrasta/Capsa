import { useEffect, useId, useRef } from 'react';
import styles from './RoomMembersPanel.module.css';

export type MemberModerationAction = 'kick' | 'ban' | 'unban';

interface Props {
    userId: string;
    action: MemberModerationAction;
    pending: boolean;
    error: string | null;
    onConfirm(): void;
    onCancel(): void;
}

const confirmationCopy: Record<MemberModerationAction, { question: (userId: string) => string; confirm: string }> = {
    kick: {
        question: (userId) => `Исключить ${userId} из комнаты?`,
        confirm: 'Подтвердить исключение',
    },
    ban: {
        question: (userId) => `Заблокировать ${userId} в комнате?`,
        confirm: 'Подтвердить блокировку',
    },
    unban: {
        question: (userId) => `Разблокировать ${userId} в комнате?`,
        confirm: 'Подтвердить разблокировку',
    },
};

export const MemberActionConfirm = ({ userId, action, pending, error, onConfirm, onCancel }: Props) => {
    const descriptionId = useId();
    const cancelRef = useRef<HTMLButtonElement | null>(null);
    const previousFocus = useRef<HTMLElement | null>(
        document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );
    const copy = confirmationCopy[action];

    useEffect(() => {
        const target = previousFocus.current;
        cancelRef.current?.focus();
        return () => {
            if (target?.isConnected) target.focus();
        };
    }, []);

    return (
        <div
            className={styles.confirm}
            role="alertdialog"
            aria-label="Подтверждение действия"
            aria-describedby={descriptionId}
        >
            <p className={styles.confirmText} id={descriptionId}>{copy.question(userId)}</p>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <div className={styles.confirmActions}>
                <button
                    ref={cancelRef}
                    className={styles.secondaryButton}
                    type="button"
                    onClick={onCancel}
                    disabled={pending}
                >
                    Отмена
                </button>
                <button
                    className={styles.dangerButton}
                    type="button"
                    onClick={onConfirm}
                    disabled={pending}
                >
                    {copy.confirm}
                </button>
            </div>
        </div>
    );
};
