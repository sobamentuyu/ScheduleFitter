import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hasPendingConflicts as detectPendingConflicts, mergePresentedMessages, presentHistory, type PresentedMessage } from '@/utils/chatPresentation.ts';
import type { ExistingEventUpdate, ScheduleSuggestionEvent } from '@/types/scheduleSuggestion.ts';
import { approveScheduleSuggestion, createScheduleSuggestion, createScheduleSuggestionFromImage, validateScheduleImage } from '@/api/scheduleSuggestions.ts';
import type { ChatHistory, ChatMessage } from '@/types/chat.ts';
import { completeApproval, editingEvents, finishDraft, makeMessage, mergeSuggestion, pruneHistory, readHistory, summarizeSuggestionUpdate, writeHistory } from '@/utils/chatHistory.ts';

export type PendingImage = { file: File; url: string };
type UseChatOptions = { userId: number; onEventCreated?: () => void };
type CardState = { confirmationState: 'saving' | 'failed'; errorMessage?: string };

export function useChat({ userId, onEventCreated }: UseChatOptions) {
	const [initial] = useState(() => readHistory(userId));
	const [history, setHistory] = useState(initial.history);
	const stateRef = useRef(initial.history);
	const [storageWarning, setStorageWarning] = useState(initial.warning);
	const [message, setMessage] = useState('');
	const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
	const [isSending, setIsSending] = useState(false);
	const sendingRef = useRef(false);
	const approvingIds = useRef(new Map<string, string[]>());
	const [cardStates, setCardStates] = useState<Record<string, CardState>>({});
	const [cardNotices, setCardNotices] = useState<Record<string, string>>({});
	const [transientMessages, setTransientMessages] = useState<ChatMessage[]>([]);
	const mounted = useRef(true);
	const imageUrls = useRef(new Set<string>());

	const commit = useCallback(
		(next: ChatHistory) => {
			const clean = pruneHistory(next);
			stateRef.current = clean;
			const saved = writeHistory(userId, clean);
			if (mounted.current) {
				setHistory(clean);
				setStorageWarning(saved ? '' : '履歴を保存できません。この画面では続けられますが、再読み込みで失われる場合があります。');
			}
		},
		[userId],
	);

	useEffect(() => {
		mounted.current = true;
		const urls = imageUrls.current;
		const refresh = () => {
			if (sendingRef.current || approvingIds.current.size) return;
			const clean = pruneHistory(stateRef.current);
			if (clean !== stateRef.current) commit(clean);
		};
		const timer = window.setInterval(refresh, 30_000);
		const onVisibility = () => {
			if (document.visibilityState === 'visible') refresh();
		};
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			mounted.current = false;
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisibility);
			urls.forEach((url) => URL.revokeObjectURL(url));
		};
	}, [commit]);

	const showError = (error: unknown) => {
		const text = error instanceof Error && error.message.trim() !== '' ? error.message : '予定を読み取れませんでした。もう一度送ってみてください。';
		setTransientMessages((prev) => [...prev, makeMessage('assistant', text)]);
	};
	const clearPendingImage = () => {
		if (pendingImage) {
			URL.revokeObjectURL(pendingImage.url);
			imageUrls.current.delete(pendingImage.url);
		}
		setPendingImage(null);
	};
	const attachImage = (file: File) => {
		if (sendingRef.current) return;
		const error = validateScheduleImage(file);
		if (error) {
			showError(new Error(error));
			return;
		}
		clearPendingImage();
		const url = URL.createObjectURL(file);
		imageUrls.current.add(url);
		setPendingImage({ file, url });
	};

	const sendMessage = async () => {
		const text = message.trim();
		const image = pendingImage;
		if (sendingRef.current || (!text && !image)) return;
		const current = pruneHistory(stateRef.current);
		if (detectPendingConflicts(current)) return;
		sendingRef.current = true;
		setIsSending(true);
		const registering = new Set([...approvingIds.current.values()].flat());
		const context = editingEvents(current).filter((e) => !registering.has(e.draft_id));
		const userMessage = makeMessage('user', text, Date.now(), image?.url);
		setTransientMessages((prev) => [...prev, userMessage]);
		setMessage('');
		setPendingImage(null);
		try {
			const result = image ? await createScheduleSuggestionFromImage(image.file, text, context) : await createScheduleSuggestion(text, context);
			if (!mounted.current) return;
			const latest = pruneHistory(stateRef.current);
			const sentIds = new Set(context.map((e) => e.draft_id));
			const existing = new Set(latest.drafts.map((d) => d.event.draft_id));
			const saving = new Set([...approvingIds.current.values()].flat());
			result.events = result.events.filter((e) => (!sentIds.has(e.draft_id) || existing.has(e.draft_id)) && !saving.has(e.draft_id));
			const { updatedDraftIds, unchangedOnly } = summarizeSuggestionUpdate(latest, result);
			const now = Date.now();
			const merged = mergeSuggestion({ ...latest, messages: [...latest.messages, userMessage] }, result, now);
			if (updatedDraftIds.length > 0) {
				const updatedSet = new Set(updatedDraftIds);
				const notices: Record<string, string> = {};
				for (const item of presentHistory(merged)) {
					if (item.type === 'schedule_confirmation' && item.draftIds.some((id) => updatedSet.has(id))) {
						notices[item.id] = '更新しました';
					}
				}
				setCardNotices(notices);
			} else {
				setCardNotices({});
			}
			setTransientMessages((prev) => {
				const rest = prev.filter((m) => m.id !== userMessage.id);
				return unchangedOnly ? [...rest, makeMessage('assistant', '予定の内容に変更はありませんでした', now)] : rest;
			});
			commit(merged);
		} catch (error) {
			if (mounted.current) showError(error);
		} finally {
			sendingRef.current = false;
			if (mounted.current) setIsSending(false);
		}
	};

	const approveSuggestion = async (messageId: string, events: ScheduleSuggestionEvent[], updates: ExistingEventUpdate[] = [], deletes: number[] = [], droppedDraftIds: string[] = []) => {
		if (approvingIds.current.has(messageId)) return;
		const confirmation = presentHistory(stateRef.current).find((m) => m.id === messageId);
		if (!confirmation || confirmation.confirmationState !== 'pending') return;
		const selected = events.filter((e) => confirmation.draftIds.includes(e.draft_id) && e.status === 'ready' && e.start_at && e.end_at);
		if (!selected.length) return;
		approvingIds.current.set(messageId, confirmation.draftIds);
		setCardStates((prev) => ({ ...prev, [messageId]: { confirmationState: 'saving' } }));
		try {
			await approveScheduleSuggestion({ creates: selected.map((e) => ({ title: e.title, description: e.description, location: e.location, category: e.category, start_at: e.start_at!, end_at: e.end_at!, all_day: e.all_day })), updates, deletes });
			if (!mounted.current) return;
			const approvedIds = selected.map((e) => e.draft_id);
			const dropped = droppedDraftIds.filter((id) => confirmation.draftIds.includes(id));
			commit(completeApproval(stateRef.current, approvedIds, dropped));
			setCardStates((prev) => {
				const next = { ...prev };
				delete next[messageId];
				return next;
			});
			setCardNotices((prev) => {
				if (!(messageId in prev)) return prev;
				const next = { ...prev };
				delete next[messageId];
				return next;
			});
			onEventCreated?.();
		} catch (error) {
			if (mounted.current)
				setCardStates((prev) => ({
					...prev,
					[messageId]: {
						confirmationState: 'failed',
						errorMessage: error instanceof Error && error.message.trim() !== '' ? error.message : '予定を追加できませんでした。もう一度お試しください。',
					},
				}));
		} finally {
			approvingIds.current.delete(messageId);
		}
	};

	const cancelSuggestion = (messageId: string) => {
		if (approvingIds.current.has(messageId)) return;
		const confirmation = presentHistory(stateRef.current).find((m) => m.id === messageId);
		if (!confirmation || confirmation.confirmationState !== 'pending') return;
		let next = stateRef.current;
		for (const id of confirmation.draftIds) next = finishDraft(next, id, 'cancelled');
		commit(next);
		setCardStates((prev) => {
			const next = { ...prev };
			delete next[messageId];
			return next;
		});
		setCardNotices((prev) => {
			if (!(messageId in prev)) return prev;
			const next = { ...prev };
			delete next[messageId];
			return next;
		});
	};

	const messages = useMemo((): PresentedMessage[] => {
		const presented = presentHistory(history).map((m) => {
			if (m.confirmationState !== 'pending') return m;
			const stateOverride = cardStates[m.id];
			const statusNotice = cardNotices[m.id];
			if (!stateOverride && !statusNotice) return m;
			return { ...m, ...stateOverride, ...(statusNotice ? { statusNotice } : {}) };
		});
		const merged = mergePresentedMessages(presented, transientMessages);
		if (storageWarning) return [...merged, { ...makeMessage('assistant', storageWarning), id: 'storage-warning', suggestion: { events: [] }, confirmationState: 'pending' }];
		return merged;
	}, [history, cardStates, cardNotices, transientMessages, storageWarning]);

	const hasPendingConflicts = useMemo(() => detectPendingConflicts(history), [history]);

	return { messages, message, setMessage, pendingImage, attachImage, clearPendingImage, sendMessage, approveSuggestion, cancelSuggestion, isSending, hasPendingConflicts };
}
