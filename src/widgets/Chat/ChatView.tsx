import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowUp, Users, X } from 'lucide-react';
import { getClient } from '../../shared/lib/matrix';
import { RoomMembersPanel } from '../RoomMembers/RoomMembersPanel';
import { useDmOtherUserId } from '../../shared/lib/presence/useDmOtherUserId';
import { usePresence } from '../../shared/lib/presence/usePresence';
import { formatPresence } from '../../shared/lib/presence/formatPresence';
import { useRoomReady, useIsLoading } from './hooks/useRoomReady';
import { useRoomTimeline } from './hooks/useRoomTimeline';
import { useTypingStatus } from './hooks/useTypingStatus';
import { useScrollPosition } from './hooks/useScrollPosition';
import { useAutoLoadHistory } from './hooks/useAutoLoadHistory';
import { useMessageSend } from './hooks/useMessageSend';
import { useMarkRead } from './hooks/useMarkRead';
import { useRoomDraft } from './hooks/useRoomDraft';
import { useTimelineItems } from './hooks/useTimelineItems';
import { Avatar } from '../../shared/ui/Avatar';
import MessageBubble from './MessageBubble';
import { SCROLL_LOAD_THRESHOLD } from './constants';
import styles from './ChatView.module.css';
import type { MessageView } from './messageView';

interface Props {
    roomId: string;
    backTo?: string;
    backState?: unknown;
}

const ChatView = ({ roomId, backTo, backState }: Props) => {
    const navigate = useNavigate();
    const client = getClient();

    // комната может еще не быть в сторе (F5, sync не завершился);
    // isLoading — начальный sync идёт, или комната просто недоступна
    const room = useRoomReady(roomId);
    const isLoading = useIsLoading();
    const [membersRoomId, setMembersRoomId] = useState<string | null>(null);

    const messages = useRoomTimeline(room);
    const typingStatus = useTypingStatus(room);
    const presenceUserId = useDmOtherUserId(room, client);
    const presence = usePresence(presenceUserId);
    const { isAtBottom, bottomRef, updateScrollPosition, forceScrollToBottom } =
        useScrollPosition(messages.length);

    const messagesRef = useRef<HTMLDivElement>(null);
    // позиция до подгрузки истории: {scrollHeight, scrollTop}
    const scrollAnchorRef = useRef<{
        scrollHeight: number;
        scrollTop: number;
        messagesLength: number;
    } | null>(null);

    // захват якоря перед подгрузкой; компенсация — в useLayoutEffect ниже
    const onBeforeLoad = useCallback((keepPosition: boolean) => {
        const el = messagesRef.current;
        if (!el || !keepPosition) return;
        scrollAnchorRef.current = {
            scrollHeight: el.scrollHeight,
            scrollTop: el.scrollTop,
            messagesLength: messages.length,
        };
    }, [messages.length]);
    const isAnchorPending = useCallback(() => scrollAnchorRef.current !== null, []);
    const { loading, loadMore } = useAutoLoadHistory(
        room,
        messages.length,
        messagesRef,
        onBeforeLoad,
        isAnchorPending,
    );

    const { send, edit, toggleReaction, typing } = useMessageSend(roomId);
    // прочтение: при открытии, при новых сообщениях (если внизу) и при доскролле вниз
    useMarkRead(room, isAtBottom, messages);

    // Текст, ответ и правка сохраняются отдельно для этой комнаты.
    const {
        text,
        setText,
        replyDraft,
        setReplyDraft,
        editDraft,
        setEditDraft,
    } = useRoomDraft(roomId, client.getUserId());
    // юзер пишет прямо сейчас — статус печати других показываем в подсказке
    const [inputFocused, setInputFocused] = useState(false);

    // производная лента мемоизирована: ввод/фокус/ответ/правка не
    // пересчитывают все пузыри. Hook до условного return — иначе нарушится
    // порядок хуков при появлении комнаты.
    const timelineItems = useTimelineItems(messages, room, client.getUserId());

    // якорь относится только к комнате, где началась пагинация
    useLayoutEffect(() => {
        scrollAnchorRef.current = null;
    }, [roomId]);

    // компенсация скролла при пагинации: удерживаем ту же точку чтения
    useLayoutEffect(() => {
        const el = messagesRef.current;
        const anchor = scrollAnchorRef.current;
        if (!el || !anchor) return;
        // loading indicator тоже увеличивает scrollHeight, но не является prepend
        const prepended = messages.length > anchor.messagesLength;
        const grew = prepended && el.scrollHeight > anchor.scrollHeight;
        if (grew) {
            el.scrollTo({
                top: anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight),
                behavior: 'instant',
            });
        }
        // failed/no-op scrollback не меняет ленту: pending anchor нельзя
        // оставлять блокировать auto-fill после завершения запроса
        if (grew || !loading) scrollAnchorRef.current = null;
    }, [messages.length, loading]);

    const handleScroll = () => {
        const el = messagesRef.current;
        if (!el) return;
        updateScrollPosition(el);
        // пагинация: дотянули до верха — тянем историю
        if (el.scrollTop <= SCROLL_LOAD_THRESHOLD) loadMore(true);
    };

    const handleScrollToReply = useCallback(
        (messageId: string) => {
            const el = messagesRef.current?.querySelector(`[data-event-id="${messageId}"]`) as HTMLElement | null;
            el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        },
        [],
    );

    const handleReply = useCallback(
        (view: MessageView) => {
            setReplyDraft({
                id: view.id,
                senderId: view.senderId,
                senderName: view.senderName,
                body: view.body,
            });
        },
        [setReplyDraft],
    );

    const handleEdit = useCallback(
        (view: MessageView) => {
            setEditDraft({ id: view.id, body: view.body });
            setText(view.body);
        },
        [setEditDraft, setText],
    );

    // Стабильный callback важен для memo: inline-функция заставляла бы
    // перерисовывать все пузыри при любом рендере ChatView.
    const handleToggleReaction = useCallback(
        (id: string, key: string) => {
            toggleReaction(id, key).catch(console.error);
        },
        [toggleReaction],
    );

    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const value = text.trim();
        if (!value) return;

        // режим правки: content с m.replace, input очищаем после успеха
        if (editDraft) {
            const saved = text;
            try {
                await edit(editDraft.id, value);
                setText('');
                setEditDraft(null);
            } catch {
                setText(saved); // edit уже залогировал ошибку — вернули текст
            }
            return;
        }

        setText('');
        typing('');
        // юзер сам пишет — хочет видеть своё сообщение
        forceScrollToBottom();
        const replyTo = replyDraft
            ? { id: replyDraft.id, senderId: replyDraft.senderId, body: replyDraft.body }
            : undefined;
        setReplyDraft(null);
        try {
            await send(value, replyTo);
        } catch {
            setText(value); // send уже залогировал ошибку — вернули текст
            if (replyDraft) {
                setReplyDraft({
                    id: replyDraft.id,
                    senderId: replyDraft.senderId,
                    senderName: replyDraft.senderName,
                    body: replyDraft.body,
                });
            }
        }
    };

    if (!room) {
        return (
            <div className={styles.wrapper}>
                <div className={styles.empty}>
                    {isLoading ? 'Комната загружается…' : 'Комната недоступна'}
                </div>
            </div>
        );
    }

    const memberCount = room.getJoinedMemberCount();
    const hint = replyDraft
        ? `Ответ на сообщение…`
        : editDraft
          ? `Редактирование…`
          : inputFocused && typingStatus
            ? typingStatus
            : `Написать в ${room.name || room.roomId}…`;

    return (
        <div className={styles.wrapper}>
            <header className={styles.header}>
                <button
                    className={styles.backButton}
                    onClick={() => navigate(backTo ?? '/chats', { state: backState })}
                    aria-label={backTo ? 'Назад к обзору пространства' : 'Назад к списку чатов'}
                >
                    <ArrowLeft size={21} />
                </button>
                <Avatar room={room} size={40} />
                <div className={styles.headerInfo}>
                    <div className={styles.headerName}>
                        {room.name}
                        {room.hasEncryptionStateEvent() && (
                            <span className={styles.encryptionIcon} title="Сквозное шифрование">🔒</span>
                        )}
                    </div>
                    <div className={styles.headerStatus}>
                        {typingStatus ?? (presenceUserId ? formatPresence(presence) : `${memberCount} участник.`)}
                    </div>
                </div>
                {room.getMyMembership() === 'join' && !room.isSpaceRoom() && (
                    <button
                        className={styles.membersButton}
                        type="button"
                        onClick={() => setMembersRoomId(room.roomId)}
                        aria-label="Участники"
                    >
                        <Users size={20} />
                        {!presenceUserId && <span>{memberCount}</span>}
                    </button>
                )}
            </header>

            <div className={styles.messages} ref={messagesRef} onScroll={handleScroll}>
                {loading && <div className={styles.historyLoader}>Загрузка истории…</div>}
                {timelineItems.map((item) =>
                    item.kind === 'date' ? (
                        <div key={item.id} className={styles.dateSeparator}>{item.label}</div>
                    ) : (
                        // снимок видимых данных: пузырь чистовой, memo пропускает
                        // ре-рендеры, кроме изменившихся (например, расшифрованных)
                        <MessageBubble
                            key={item.id}
                            message={item.view}
                            grouped={item.grouped}
                            onReply={handleReply}
                            onEdit={handleEdit}
                            onToggleReaction={handleToggleReaction}
                            onReplyClick={handleScrollToReply}
                        />
                    ),
                )}
                <div ref={bottomRef} />
            </div>

            {/* черновик ответа: цитата над полем ввода */}
            {replyDraft && (
                <div className={styles.contextBar}>
                    <div className={styles.contextBarBody}>
                        <span className={styles.contextBarSender}>{replyDraft.senderName}</span>
                        <span className={styles.contextBarText}>{replyDraft.body}</span>
                    </div>
                    <button
                        className={styles.contextBarCancel}
                        onClick={() => setReplyDraft(null)}
                        aria-label="Отменить ответ"
                    >
                        <X size={16} />
                    </button>
                </div>
            )}

            {/* черновик правки: та же полоска, но с пометкой */}
            {editDraft && (
                <div className={styles.contextBar}>
                    <div className={styles.contextBarBody}>
                        <span className={styles.contextBarLabel}>Правка</span>
                        <span className={styles.contextBarText}>{editDraft.body}</span>
                    </div>
                    <button
                        className={styles.contextBarCancel}
                        onClick={() => {
                            setEditDraft(null);
                            setText('');
                        }}
                        aria-label="Отменить правку"
                    >
                        <X size={16} />
                    </button>
                </div>
            )}

            <form className={styles.inputRow} onSubmit={handleSubmit}>
                <textarea
                    className={styles.input}
                    rows={1}
                    placeholder={hint}
                    aria-label="Сообщение"
                    value={text}
                    onChange={(e) => {
                        setText(e.target.value);
                        // не подаём сигнал печати во время правки
                        if (!editDraft) {
                            typing(e.target.value);
                        }
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            e.currentTarget.form?.requestSubmit();
                        }
                    }}
                    onFocus={() => setInputFocused(true)}
                    onBlur={() => setInputFocused(false)}
                    autoFocus
                />
                <button className={styles.sendButton} type="submit" disabled={!text.trim()} aria-label="Отправить"><ArrowUp size={20} /></button>
            </form>
            {membersRoomId === room.roomId && (
                <RoomMembersPanel room={room} onClose={() => setMembersRoomId(null)} />
            )}
        </div>
    );
};

export default ChatView;
