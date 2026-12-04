import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EventRequestError } from '@/api/events.ts';
import { presentHistory } from '@/utils/chatPresentation.ts';
import type { ExistingEventUpdate, ScheduleSuggestionEvent } from '@/types/scheduleSuggestion.ts';
import { approveScheduleSuggestion, createScheduleSuggestion, createScheduleSuggestionFromImage, validateScheduleImage } from '@/api/scheduleSuggestions.ts';
import type { ChatHistory } from '@/types/chat.ts';
import { editingEvents, finishDraft, historyKey, makeMessage, MAX_INPUT, mergeSuggestion, pruneHistory, readHistory, writeHistory } from '@/utils/chatHistory.ts';

export type PendingImage = { file: File; url: string };
type UseChatOptions = { userId: number; onEventCreated?: () => void };

export function useChat({ userId, onEventCreated }: UseChatOptions) {
  const [initial] = useState(() => readHistory(userId));
  const [history, setHistory] = useState(initial.history);
  const stateRef = useRef(initial.history);
  const [notice, setNotice] = useState(initial.warning);
  const [storageWarning, setStorageWarning] = useState('');
  const [message, setMessage] = useState('');
  const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  const imageUrls = useRef(new Set<string>());
  const unsaved = useRef(false);

  const commit = useCallback((next: ChatHistory) => {
    const clean = pruneHistory(next);
    const changed = JSON.stringify(stateRef.current) !== JSON.stringify(clean);
    stateRef.current = clean;
    const saved = writeHistory(userId, clean);
    unsaved.current = !saved;
    if (mounted.current) {
      if (changed) setHistory(clean);
      setStorageWarning(saved ? '' : '履歴を保存できません。この画面では続けられますが、再読み込みで失われる場合があります。');
    }
    return saved;
  }, [userId]);

  useEffect(() => {
    mounted.current = true;
    const urls = imageUrls.current;
    const refreshLocked = () => {
      if (busy.current) return;
      // Never replace newer in-memory work with an older disk snapshot after a quota error.
      if (unsaved.current) { commit(stateRef.current); return; }
      const loaded = readHistory(userId);
      if (!loaded.warning) {
        const previews = new Map(stateRef.current.messages.map(m => [m.id, m.imageUrl]));
        commit({ ...loaded.history, messages: loaded.history.messages.map(m => ({ ...m, imageUrl: previews.get(m.id) })) });
      } else commit(stateRef.current);
    };
    const refresh = () => {
      if (navigator.locks) {
        void navigator.locks.request(historyKey(userId), { ifAvailable: true }, lock => {
          if (lock && mounted.current) refreshLocked();
        }).catch(() => { /* The next operation reports storage failures. */ });
      } else refreshLocked();
    };
    // Prune expired records without refreshing their timestamps.
    const timer = window.setInterval(refresh, 30_000);
    const onStorage = (event: StorageEvent) => {
      if ((event.key === historyKey(userId) || event.key === null) && !busy.current && !unsaved.current) {
        const loaded = readHistory(userId);
        stateRef.current = loaded.history;
        setHistory(loaded.history);
        if (loaded.warning) setNotice(loaded.warning);
      }
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibility);
    // Defer the initial sweep and share the operation lock with other tabs.
    const initialSweep = window.setTimeout(refresh, 0);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      clearTimeout(initialSweep);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibility);
      urls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [commit, userId]);

  const runOperation = async (operation: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setIsSending(true);
    setNotice('');
    const execute = async () => {
      // Another tab may have changed a draft. Reload before a write/API request.
      const loaded = readHistory(userId);
      if (!loaded.warning && !unsaved.current) {
        const previews = new Map(stateRef.current.messages.map(m => [m.id, m.imageUrl]));
        commit({ ...loaded.history, messages: loaded.history.messages.map(m => ({ ...m, imageUrl: previews.get(m.id) })) });
      }
      await operation();
    };
    try {
      if (navigator.locks) {
        await navigator.locks.request(historyKey(userId), { ifAvailable: true }, async lock => {
          if (!lock) { setNotice('別のタブで予定を処理中です。処理が終わってから操作してください。'); return; }
          await execute();
        });
      } else await execute();
    } catch (error) {
      if (mounted.current) setNotice(error instanceof Error ? error.message : '処理に失敗しました。');
    } finally {
      busy.current = false;
      if (mounted.current) setIsSending(false);
    }
  };

  const clearPendingImage = () => {
    if (pendingImage) {
      URL.revokeObjectURL(pendingImage.url);
      imageUrls.current.delete(pendingImage.url);
    }
    setPendingImage(null);
  };
  const attachImage = (file: File) => {
    if (busy.current) return;
    const error = validateScheduleImage(file);
    if (error) { setNotice(error); return; }
    clearPendingImage();
    const url = URL.createObjectURL(file);
    imageUrls.current.add(url);
    setPendingImage({ file, url });
  };

  const submit = async (text: string, target: string | null, image: PendingImage | null, retryChoice = false) => {
    const current = pruneHistory(stateRef.current);
    const context = editingEvents(current);
    if (target && !context.some(e => e.draft_id === target)) throw new Error('対象の予定は削除・完了済み、または登録結果の確認待ちです。');
    if (!retryChoice) {
      commit({ ...current, clarification: null, messages: [...current.messages, makeMessage('user', text || '画像を送信しました', Date.now(), image?.url)] });
      setMessage('');
      setPendingImage(null);
    }
    const result = image
      ? await createScheduleSuggestionFromImage(image.file, text, context, target)
      : await createScheduleSuggestion(text, context, target);
    if (!mounted.current) return;
    const latest = pruneHistory(stateRef.current);
    // Never resurrect a draft that expired during the request.
    const sentIds = new Set(context.map(e => e.draft_id));
    const existing = new Set(latest.drafts.map(d => d.event.draft_id));
    result.events = result.events.filter(e => !sentIds.has(e.draft_id) || existing.has(e.draft_id));
    const before = new Set([...latest.drafts.filter(d => d.edit_state === 'editing').map(d => d.event.draft_id), ...result.events.map(e => e.draft_id)]);
    const merged = mergeSuggestion(latest, result);
    commit(merged);
    setTargetId(null);
    if (before.size > 10) setNotice('編集中の予定が10件を超えたため、最終更新が古い候補を削除しました。');
    else if (result.events.length && !result.clarification) setNotice('予定候補を更新しました。');
  };

  const sendMessage = async () => {
    const text = message.trim();
    if ([...text].length > MAX_INPUT) { setNotice('入力は4,000文字以内にしてください。'); return; }
    if (!text && !pendingImage) return;
    await runOperation(() => submit(text, targetId, pendingImage));
  };
  const chooseTarget = async (id: string) => runOperation(async () => {
    const waiting = pruneHistory(stateRef.current).clarification;
    if (!waiting || !waiting.candidateIds.includes(id)) throw new Error('選択待ちの予定が見つかりません。');
    await submit(waiting.request, id, null, true);
  });
  const startEditing = (id: string) => {
    if (busy.current) return;
    const draft = pruneHistory(stateRef.current).drafts.find(d => d.event.draft_id === id);
    if (!draft || draft.edit_state !== 'editing' || ['unknown', 'saving'].includes(draft.registration)) return;
    setTargetId(id);
    setNotice('変更内容を入力してください。');
  };

  const performApproval = async (pending: NonNullable<ChatHistory['pendingApproval']>) => {
    const before = stateRef.current;
    const saving: ChatHistory = { ...before, pendingApproval: pending,
      drafts: before.drafts.map(d => pending.draftIds.includes(d.event.draft_id) ? { ...d, registration: 'saving' } : d) };
    if (!commit(saving)) {
      commit(before);
      throw new Error('登録状態を保存できないため、登録を中断しました。ブラウザの保存領域を確認してください。');
    }
    try {
      await approveScheduleSuggestion({ creates: pending.creates, updates: pending.updates, deletes: pending.deletes });
      let next = stateRef.current;
      for (const id of pending.draftIds) next = finishDraft(next, id, 'approved');
      commit({ ...next, pendingApproval: undefined });
      if (mounted.current) onEventCreated?.();
    } catch (error) {
      const uncertain = !(error instanceof EventRequestError) || error.ambiguous;
      commit({ ...stateRef.current, pendingApproval: uncertain ? pending : undefined,
        drafts: stateRef.current.drafts.map(d => pending.draftIds.includes(d.event.draft_id)
          ? { ...d, registration: uncertain ? 'unknown' : 'failed', updatedAt: new Date().toISOString() } : d) });
      if (mounted.current) setNotice(uncertain ? '登録結果を確認できませんでした。登録結果の再確認を行ってください。'
        : error instanceof Error ? error.message : '予定を登録できませんでした。');
    }
  };

  const approveSuggestion = async (messageId: string, events: ScheduleSuggestionEvent[],
    updates: ExistingEventUpdate[] = [], deletes: number[] = []) => runOperation(async () => {
    const pending = stateRef.current.pendingApproval;
    if (pending) {
      if (!events.some(e => pending.draftIds.includes(e.draft_id))) throw new Error('先に結果不明の予定を「追加する」で再確認してください。');
      await performApproval(pending);
      return;
    }
    const message = presentHistory(stateRef.current).find(m => m.id === messageId);
    const editable = new Set(stateRef.current.drafts.filter(d => d.edit_state === 'editing'
      && !['saving', 'unknown'].includes(d.registration)).map(d => d.event.draft_id));
    const selected = events.filter(e => editable.has(e.draft_id) && message?.draftIds.includes(e.draft_id)
      && e.status === 'ready' && e.start_at && e.end_at);
    if (!selected.length) return;
    // Keep main's atomic approval endpoint: conflict-resolution moves/deletes and creates commit together.
    // Save the exact request so a lost response can be retried after a reload.
    await performApproval({ draftIds: selected.map(e => e.draft_id),
      creates: selected.map(e => ({ client_request_id: e.draft_id, title: e.title,
        description: e.description, location: e.location, category: e.category,
        start_at: e.start_at!, end_at: e.end_at!, all_day: e.all_day })), updates, deletes });
  });
  const retryApproval = () => runOperation(async () => {
    const pending = stateRef.current.pendingApproval;
    if (pending) await performApproval(pending);
  });
  const cancelSuggestion = (messageId: string) => runOperation(async () => {
    const message = presentHistory(stateRef.current).find(m => m.id === messageId);
    let next = stateRef.current;
    for (const id of message?.draftIds ?? []) {
      const draft = next.drafts.find(d => d.event.draft_id === id);
      if (draft?.edit_state === 'editing' && !['saving', 'unknown'].includes(draft.registration)) next = finishDraft(next, id, 'cancelled');
    }
    commit(next);
  });

  const cancelDraft = async (id: string) => runOperation(async () => {
    const draft = pruneHistory(stateRef.current).drafts.find(d => d.event.draft_id === id);
    if (!draft || draft.edit_state !== 'editing' || ['saving', 'unknown'].includes(draft.registration)) return;
    commit(finishDraft(stateRef.current, id, 'cancelled'));
    if (targetId === id) setTargetId(null);
  });
  const dismissClarification = async () => runOperation(async () => { commit({ ...stateRef.current, clarification: null }); });
  const shown = new Set(history.messages.flatMap(m => m.draftIds));
  const hiddenDrafts = history.drafts.filter(d => d.edit_state === 'editing' && !shown.has(d.event.draft_id));
  const target = history.drafts.find(d => d.event.draft_id === targetId && d.edit_state === 'editing');
  const messages = useMemo(() => {
    const presented = presentHistory(history, isSending);
    const warning = storageWarning || (notice === '予定候補を更新しました。' ? '' : notice);
    if (warning) presented.push({ ...makeMessage('assistant', warning), id: 'chat-notice',
      suggestion: { events: [], clarification: null }, confirmationState: 'pending' });
    return presented;
  }, [history, isSending, notice, storageWarning]);

  return { messages, drafts: history.drafts, hiddenDrafts,
    clarification: history.clarification, chooseTarget, dismissClarification, target, startEditing,
    clearTarget: () => setTargetId(null), message, setMessage, pendingImage, attachImage, clearPendingImage,
    sendMessage, approveSuggestion, cancelSuggestion, retryApproval, pendingApproval: history.pendingApproval, cancelDraft, isSending, notice, storageWarning,
    inputTooLong: [...message.trim()].length > MAX_INPUT };
}
