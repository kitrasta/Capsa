import { useState, type FormEvent } from 'react';
import type { IMyDevice } from 'matrix-js-sdk/lib/client';
import Modal from '../../shared/ui/Modal/Modal';
import styles from './DeviceTerminationModal.module.css';

interface DeviceTerminationModalProps {
    device: IMyDevice;
    busy: boolean;
    error: string | null;
    onClose: () => void;
    onConfirm: (password: string) => void;
}

const DeviceTerminationModal = ({
    device,
    busy,
    error,
    onClose,
    onConfirm,
}: DeviceTerminationModalProps) => {
    const [password, setPassword] = useState('');

    const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!password || busy) return;
        onConfirm(password);
    };

    return (
        <Modal isOpen onClose={onClose} title="Завершить сеанс">
            <form className={styles.form} onSubmit={handleSubmit}>
                <p className={styles.warning}>
                    Устройство потеряет доступ к вашему Matrix-аккаунту. Это действие нельзя отменить.
                </p>
                <div className={styles.device}>
                    <span className={styles.deviceName}>{device.display_name || 'Без названия'}</span>
                    <span className={styles.deviceId}>{device.device_id}</span>
                </div>
                <label className={styles.field}>
                    <span>Пароль</span>
                    <input
                        className={styles.input}
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        autoComplete="current-password"
                        disabled={busy}
                        autoFocus
                    />
                </label>
                {error && <p className={styles.error} role="alert">{error}</p>}
                <div className={styles.actions}>
                    <button
                        className={styles.cancelButton}
                        type="button"
                        onClick={onClose}
                    >
                        Отмена
                    </button>
                    <button
                        className={styles.submitButton}
                        type="submit"
                        disabled={!password || busy}
                    >
                        {busy ? 'Завершение…' : 'Завершить сеанс'}
                    </button>
                </div>
            </form>
        </Modal>
    );
};

export default DeviceTerminationModal;
