import type { useChat } from '@/hooks/useChat.ts';

// History-only controls live outside the main-owned confirmation/ conflict-resolution card.
export function ChatHistoryControls({ chat }: { chat: ReturnType<typeof useChat> }) {
  const editable = chat.drafts.filter(d => d.edit_state === 'editing' && !['saving', 'unknown'].includes(d.registration));
  return <>
    {(chat.notice || chat.storageWarning) && <p role="status" className="text-sm">{chat.storageWarning || chat.notice}</p>}
    {chat.clarification && <div className="text-sm">
      <p>修正する予定を選んでください。</p>
      {chat.clarification.candidateIds.map(id => {
        const draft = editable.find(d => d.event.draft_id === id);
        return draft && <button key={id} type="button" className="btn btn-ghost btn-sm" disabled={chat.isSending}
          onClick={() => void chat.chooseTarget(id)}>{draft.event.title} {draft.event.start_at}</button>;
      })}
      <button type="button" className="btn btn-ghost btn-sm" disabled={chat.isSending} onClick={() => void chat.dismissClarification()}>キャンセル</button>
    </div>}
    {!!editable.length && !chat.clarification && <label className="text-sm">
      修正対象
      <select aria-label="修正する予定" className="select select-sm w-full" value={chat.target?.event.draft_id ?? ''}
        disabled={chat.isSending} onChange={e => e.target.value ? chat.startEditing(e.target.value) : chat.clearTarget()}>
        <option value="">指定なし</option>
        {editable.map(d => <option key={d.event.draft_id} value={d.event.draft_id}>{d.event.title} {d.event.start_at}</option>)}
      </select>
    </label>}
    {chat.pendingApproval && <button type="button" className="btn btn-primary btn-sm" disabled={chat.isSending}
      onClick={() => void chat.retryApproval()}>登録結果を再確認</button>}
  </>;
}
