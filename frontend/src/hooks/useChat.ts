import { useCallback, useEffect, useRef, useState } from 'react';
import { createEvent, EventRequestError } from '@/api/events.ts';
import { createScheduleSuggestion, createScheduleSuggestionFromImage, validateScheduleImage } from '@/api/scheduleSuggestions.ts';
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
  const [isChatOpen, setIsChatOpen] = useState(true);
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

  const approveDrafts = async (ids: string[]) => runOperation(async () => {
    let failed = 0;
    let succeeded = 0;
    for (const id of ids) {
      if (!mounted.current) break;
      const draft = pruneHistory(stateRef.current).drafts.find(d => d.event.draft_id === id);
      if (!draft || draft.edit_state !== 'editing' || draft.event.status !== 'ready') continue;
      const event = draft.event;
      if (!event.start_at || !event.end_at) continue;
      const saving: ChatHistory = { ...stateRef.current, drafts: stateRef.current.drafts.map(d => d.event.draft_id === id ? { ...d, registration: 'saving' } : d) };
      // Persist before submitting so a reload can retry with the same key.
      if (!commit(saving)) {
        commit({ ...stateRef.current, drafts: stateRef.current.drafts.map(d => d.event.draft_id === id ? draft : d) });
        throw new Error('登録状態を保存できないため、登録を中断しました。ブラウザの保存領域を確認してください。');
      }
      try {
        await createEvent({ title: event.title, description: event.description, location: event.location, category: event.category,
          start_at: event.start_at, end_at: event.end_at, all_day: event.all_day, client_request_id: event.draft_id });
        commit(finishDraft(stateRef.current, id, 'approved'));
        succeeded++;
      } catch (error) {
        const uncertain = !(error instanceof EventRequestError) || error.ambiguous;
        commit({ ...stateRef.current, drafts: stateRef.current.drafts.map(d => d.event.draft_id === id
          ? { ...d, registration: uncertain ? 'unknown' : 'failed', updatedAt: new Date().toISOString() } : d) });
        failed++;
      }
    }
    if (succeeded && mounted.current) onEventCreated?.();
    if (mounted.current) setNotice(failed ? '一部の予定を登録できませんでした。成功した予定は登録済みです。' : '予定を登録しました。');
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

  return { isChatOpen, setIsChatOpen, messages: history.messages, drafts: history.drafts, hiddenDrafts,
    clarification: history.clarification, chooseTarget, dismissClarification, target, startEditing,
    clearTarget: () => setTargetId(null), message, setMessage, pendingImage, attachImage, clearPendingImage,
    sendMessage, approveDrafts, cancelDraft, isSending, notice, storageWarning,
    inputTooLong: [...message.trim()].length > MAX_INPUT };
}
